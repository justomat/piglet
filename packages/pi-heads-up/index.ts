/**
 * @geraldi/pi-heads-up — Pi extension with 1-to-1 Claude Code Heads-Up parity.
 *
 * A background side agent watches long tasks and flags consequential things you
 * might miss:
 * - Actionable **Heads up** warnings appear in a card above the editor with
 *   direct single-keypress actions (1, 2, 3, 0 when collapsed; s, l, m, c, p,
 *   2, n, 0, esc when expanded) whenever the editor is empty, plus an action
 *   panel shortcut (default alt+h) that works even while editing.
 * - Non-urgent **Insights** appear inline in the transcript as UI-only entries.
 */

import {
  type Api,
  type ClassifierApi,
  type ClassifierModel,
  type Model,
  uuidv7,
} from '@earendil-works/pi-ai';
import {
  getMarkdownTheme,
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
} from '@earendil-works/pi-coding-agent';
import {
  type Component,
  Container,
  Key,
  Markdown,
  matchesKey,
  type TUI,
  Text,
  wrapTextWithAnsi,
} from '@earendil-works/pi-tui';
import { innerWidth, renderCard, renderChips } from './card.js';
import {
  type EventKind,
  loadConfig,
  logEvent,
  makeEvent,
  MAX_EVENTS,
  MAX_KNOWN,
  MAX_OFFERED,
  parseModelSpec,
  pushFront,
  readStore,
  updateStore,
} from './config.js';
import { type Note, parseNote, type Tag } from './parse.js';
import {
  buildDigest,
  chatPrompt,
  checkPrompt,
  checkSystem,
  gateQuestion,
  pagePrompt,
  type RewriteVariant,
  variantPrompt,
  variantSystem,
} from './prompt.js';

/**
 * One tool-less request for the side agent. The simple stream API routes virtual models, which
 * `complete()` rejects. Without a level, Pi sends effort `none`, which some Codex workspaces reject;
 * `minimal` is clamped to the cheapest level each model supports.
 */
export async function sideRequest(
  registry: ExtensionContext['modelRegistry'],
  model: Model<Api>,
  systemPrompt: string,
  text: string,
  signal: AbortSignal,
) {
  const reply = await registry
    .streamSimple(
      model,
      { systemPrompt, messages: [{ role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() }] },
      { reasoning: 'minimal', cacheRetention: 'none', sessionId: uuidv7(), signal },
    )
    .result();
  if (reply.stopReason === 'error') throw new Error(reply.errorMessage ?? 'request failed');
  return reply;
}

const WIDGET_KEY = 'heads-up';
const INSIGHT_KEY = 'heads-up-insight';
const TICK_MS = 10_000;

export type View = 'collapsed' | 'expanded' | 'working';

export type PanelAction = 'close' | 'page' | 'chat' | 'known' | 'not_relevant' | 'dismissed';

export type DirectAction =
  | { kind: 'expand' }
  | { kind: 'collapse' }
  | { kind: 'cancel_rewrite' }
  | { kind: 'rewrite'; variant: RewriteVariant }
  | { kind: 'chat' }
  | { kind: 'page' }
  | { kind: 'known' }
  | { kind: 'not_relevant' }
  | { kind: 'dismissed' };

export interface Shown {
  note: Note;
  view: View;
  rewrite: string | null;
  at: number;
}

const TAG_STYLE: Record<Tag, { color: 'warning' | 'accent'; glyph: string }> = {
  'Heads up': { color: 'warning', glyph: '⚑' },
  Insights: { color: 'accent', glyph: '✦' },
};

const tagTitle = (theme: Theme, tag: Tag): string => {
  const { color, glyph } = TAG_STYLE[tag];
  return theme.fg(color, theme.bold(`${glyph} ${tag}`));
};

const borderPainter =
  (theme: Theme, tag: Tag) =>
  (s: string): string =>
    theme.fg(TAG_STYLE[tag].color, s);

const formatAge = (at: number): string => {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return 'just now';
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
};

const styledChips = (
  theme: Theme,
  tag: Tag,
  pairs: readonly (readonly [string, string])[],
  width: number,
): string[] =>
  renderChips(
    pairs,
    width,
    (k) => theme.bg('selectedBg', theme.fg(TAG_STYLE[tag].color, theme.bold(k))),
    (label) => theme.fg('muted', label),
  );

/**
 * Map a raw terminal keypress to a direct inline action when the editor is empty.
 *
 * - Collapsed: digits only (`1`, `2`, `3`, `0`) so typing a normal English prompt
 *   starting with `c`, `s`, `m`, `n`, `p`, or `l` never collides.
 * - Expanded: full single-key controls (`s`, `l`, `m`, `c`, `p`, `2`, `3`, `n`, `0`)
 *   plus `Esc` (only when idle, so `Esc` still aborts a running agent).
 * - Working (rewriting): `Esc` cancels the rewrite; `2`/`n`/`0` still resolve the card.
 */
export function resolveDirectKey(data: string, view: View, isIdle: boolean): DirectAction | null {
  if (view === 'collapsed') {
    if (data === '1') return { kind: 'expand' };
    if (data === '2') return { kind: 'known' };
    if (data === '3') return { kind: 'chat' };
    if (data === '0') return { kind: 'dismissed' };
    return null;
  }

  if (view === 'working') {
    if (matchesKey(data, Key.escape)) return { kind: 'cancel_rewrite' };
    if (data === '2') return { kind: 'known' };
    if (data === 'n') return { kind: 'not_relevant' };
    if (data === '0') return { kind: 'dismissed' };
    return null;
  }

  // Expanded view
  if (matchesKey(data, Key.escape)) return isIdle ? { kind: 'collapse' } : null;
  if (data === 's') return { kind: 'rewrite', variant: 'simpler' };
  if (data === 'l') return { kind: 'rewrite', variant: 'less' };
  if (data === 'm') return { kind: 'rewrite', variant: 'more' };
  if (data === 'c' || data === '3') return { kind: 'chat' };
  if (data === 'p') return { kind: 'page' };
  if (data === '2') return { kind: 'known' };
  if (data === 'n') return { kind: 'not_relevant' };
  if (data === '0') return { kind: 'dismissed' };
  return null;
}

/** Above-editor card supporting both collapsed and inline-expanded views. */
export class Band implements Component {
  constructor(
    private readonly theme: Theme,
    private readonly state: Shown,
    private readonly shortcut: string,
    private readonly directKeys: boolean,
  ) {}

  invalidate(): void {}

  render(width: number): string[] {
    const { theme, state, shortcut, directKeys } = this;
    const { note, view } = state;
    const inner = innerWidth(width);

    if (view === 'collapsed') {
      const keyRow = directKeys
        ? styledChips(
            theme,
            note.tag,
            [
              ['1', 'explain more'],
              ['2', 'knew this'],
              ['3', 'ask in chat'],
              ['0', 'dismiss'],
            ],
            inner,
          )
        : [theme.fg('dim', `Press ${shortcut} for actions: explain more · knew this · ask in chat · dismiss`)];

      return renderCard(width, borderPainter(theme, note.tag), {
        title: tagTitle(theme, note.tag),
        right: theme.fg('dim', `${formatAge(state.at)} · ${shortcut}`),
        sections: [wrapTextWithAnsi(note.learn, inner), keyRow],
      });
    }

    const body =
      view === 'working'
        ? [theme.fg('dim', 'Rewriting…')]
        : new Markdown(state.rewrite ?? `**${note.title}**\n\n${note.body}`, 0, 0, getMarkdownTheme()).render(inner);

    const chips =
      view === 'working'
        ? styledChips(
            theme,
            note.tag,
            [
              ['esc', 'cancel'],
              ['2', 'knew this'],
              ['0', 'dismiss'],
            ],
            inner,
          )
        : styledChips(
            theme,
            note.tag,
            [
              ['s', 'simpler'],
              ['l', 'shorter'],
              ['m', 'more detail'],
              ['c', 'ask in chat'],
              ['p', 'make a page'],
              ['2', 'knew this'],
              ['n', 'not relevant'],
              ['0', 'dismiss'],
              ['esc', 'collapse'],
            ],
            inner,
          );

    return renderCard(width, borderPainter(theme, note.tag), {
      title: tagTitle(theme, note.tag),
      right: theme.fg('dim', `${formatAge(state.at)} · ${shortcut}`),
      sections: [['', ...body, ''], chips],
    });
  }
}

/** Focused interactive panel opened via shortcut or `/heads-up show`. */
export class Panel implements Component {
  private disposed = false;
  private abort: AbortController | undefined;

  constructor(
    private readonly tui: Pick<TUI, 'requestRender'>,
    private readonly theme: Theme,
    private readonly state: Shown,
    private readonly rewrite: (variant: RewriteVariant, signal: AbortSignal) => Promise<string | null>,
    private readonly onExplain: () => void,
    private readonly done: (action: PanelAction) => void,
  ) {
    if (state.view === 'working') state.view = 'expanded';
  }

  dispose(): void {
    this.disposed = true;
    this.abort?.abort();
  }

  invalidate(): void {}

  private finish(action: PanelAction): void {
    this.abort?.abort();
    this.done(action);
  }

  private runRewrite(variant: RewriteVariant): void {
    this.state.view = 'working';
    this.abort?.abort();
    this.abort = new AbortController();
    const { signal } = this.abort;
    this.tui.requestRender();
    void this.rewrite(variant, signal)
      .then((text) => {
        if (text) this.state.rewrite = text;
      })
      .catch(() => {})
      .finally(() => {
        if (this.abort?.signal !== signal) return;
        this.state.view = 'expanded';
        if (!this.disposed) this.tui.requestRender();
      });
  }

  handleInput(data: string): void {
    const { view } = this.state;
    if (matchesKey(data, Key.escape)) {
      if (view === 'working') {
        this.abort?.abort();
        return;
      }
      this.finish('close');
      return;
    }
    if (data === '2') return this.finish('known');
    if (data === '3' || data === 'c') return this.finish('chat');
    if (data === 'p') return this.finish('page');
    if (data === 'n') return this.finish('not_relevant');
    if (data === '0') return this.finish('dismissed');

    if (view === 'collapsed') {
      if (data === '1') {
        this.state.view = 'expanded';
        this.onExplain();
        this.tui.requestRender();
      }
      return;
    }

    if (view === 'working') return;
    if (data === 's') this.runRewrite('simpler');
    else if (data === 'l') this.runRewrite('less');
    else if (data === 'm') this.runRewrite('more');
  }

  render(width: number): string[] {
    const { theme, state } = this;
    const { note, view } = state;
    const inner = innerWidth(width);
    const back: readonly [string, string] = ['esc', view === 'working' ? 'cancel' : 'back'];

    const frame = (sections: string[][]) =>
      renderCard(width, borderPainter(theme, note.tag), {
        title: tagTitle(theme, note.tag),
        right: theme.fg('dim', formatAge(state.at)),
        sections,
      });

    if (view === 'collapsed') {
      return frame([
        wrapTextWithAnsi(note.learn, inner),
        styledChips(
          theme,
          note.tag,
          [
            ['1', 'explain more'],
            ['2', 'knew this'],
            ['3', 'ask in chat'],
            ['p', 'make a page'],
            ['n', 'not relevant'],
            ['0', 'dismiss'],
            back,
          ],
          inner,
        ),
      ]);
    }

    const body =
      view === 'working'
        ? [theme.fg('dim', 'Rewriting…')]
        : new Markdown(state.rewrite ?? `**${note.title}**\n\n${note.body}`, 0, 0, getMarkdownTheme()).render(inner);

    return frame([
      ['', ...body, ''],
      styledChips(
        theme,
        note.tag,
        [
          ['s', 'simpler'],
          ['l', 'shorter'],
          ['m', 'more detail'],
          ['c', 'ask in chat'],
          ['p', 'make a page'],
          ['2', 'knew this'],
          ['n', 'not relevant'],
          ['0', 'dismiss'],
          back,
        ],
        inner,
      ),
    ]);
  }
}

export default function headsUp(pi: ExtensionAPI) {
  const { config, warnings } = loadConfig();
  const minMs = config.minSeconds * 1000;
  const cooldownMs = config.cooldownSeconds * 1000;

  pi.registerEntryRenderer<string>(INSIGHT_KEY, (entry, _options, theme) => {
    if (typeof entry.data !== 'string') return;
    const content = new Container();
    content.addChild(new Text(theme.fg('accent', theme.bold('✦ Insights')), 0, 1));
    content.addChild(new Markdown(entry.data, 0, 0, getMarkdownTheme()));
    return content;
  });

  let shown: Shown | null = null;
  let panelOpen = false;

  const turn = { running: false, startedAt: 0, tools: 0 };
  let checkWanted = false;
  let lastCheckAt = -Infinity;
  let checking = false;
  let warnedError = false;
  let warnedModel = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let inflightCheck: AbortController | undefined;
  let inflightRewrite: AbortController | undefined;
  let unsubTerminalInput: (() => void) | undefined;
  let gatePromise: Promise<ClassifierModel<ClassifierApi> | undefined> | undefined;
  let disabledUntil = 0;

  const isLong = (now: number) => turn.tools >= config.minTools || now - turn.startedAt >= minMs;

  const renderBand = (ctx: ExtensionContext) => {
    if (ctx.mode !== 'tui') return;
    const current = shown;
    if (!current || panelOpen) {
      ctx.ui.setWidget(WIDGET_KEY, undefined);
      return;
    }
    ctx.ui.setWidget(WIDGET_KEY, (_tui, theme) => new Band(theme, current, config.shortcut, config.directKeys), {
      placement: 'aboveEditor',
    });
  };

  const clearNote = (ctx: ExtensionContext, kind?: EventKind) => {
    inflightRewrite?.abort();
    inflightRewrite = undefined;
    const note = shown?.note;
    shown = null;
    renderBand(ctx);
    if (note && kind) logEvent(kind, note.learn);
  };

  const sendToChat = (ctx: ExtensionContext, text: string) =>
    pi.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: 'followUp' });

  const resolveModel = async (ctx: ExtensionContext): Promise<Model<Api> | undefined> => {
    if (config.model) {
      const spec = parseModelSpec(config.model);
      if (spec) {
        const candidate = ctx.modelRegistry.find(spec.provider, spec.id);
        if (candidate) {
          const auth = await ctx.modelRegistry.getApiKeyAndHeaders(candidate);
          if (auth.ok) return candidate;
        }
      }
      if (!warnedModel) {
        warnedModel = true;
        ctx.ui.notify(`heads-up: model ${config.model} unavailable; using the session model`, 'warning');
      }
    }
    return ctx.model;
  };

  const completeWithModel = async (
    ctx: ExtensionContext,
    model: Model<Api>,
    systemPrompt: string,
    text: string,
    signal: AbortSignal,
  ) => sideRequest(ctx.modelRegistry, model, systemPrompt, text, signal);

  /** One tool-less side request over a digest of the session, with automatic session-model fallback. */
  const ask = async (ctx: ExtensionContext, systemPrompt: string, text: string, signal: AbortSignal) => {
    const primary = await resolveModel(ctx);
    if (signal.aborted) return null;
    if (!primary) throw new Error('no model available');

    let reply;
    try {
      reply = await completeWithModel(ctx, primary, systemPrompt, text, signal);
    } catch (error) {
      if (signal.aborted) return null;
      const fallback = ctx.model;
      const sameModel = fallback && fallback.provider === primary.provider && fallback.id === primary.id;
      if (!fallback || sameModel) throw error;
      if (!warnedModel) {
        warnedModel = true;
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(
          `heads-up: model ${primary.provider}/${primary.id} failed (${message}); using the session model`,
          'warning',
        );
      }
      reply = await completeWithModel(ctx, fallback, systemPrompt, text, signal);
    }

    if (reply.stopReason === 'aborted') return null;
    const replyText = reply.content
      .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
      .map((c) => c.text)
      .join('\n')
      .trim();
    return { text: replyText, cost: reply.usage?.cost.total };
  };

  const sessionDigest = (ctx: ExtensionContext) =>
    buildDigest(ctx.sessionManager.buildContextEntries(), config.maxDigestChars);

  const resolveGate = (ctx: ExtensionContext): Promise<ClassifierModel<ClassifierApi> | undefined> => {
    if (gatePromise) return gatePromise;
    gatePromise = (async () => {
      if (config.gateModels.length === 0) return undefined;
      let available: readonly ClassifierModel<ClassifierApi>[];
      try {
        available = await ctx.modelRegistry.getAvailableOfType('classifier');
      } catch {
        return undefined;
      }
      for (const specStr of config.gateModels) {
        const spec = parseModelSpec(specStr);
        if (!spec) continue;
        const found = available.find((m) => m.provider === spec.provider && m.id === spec.id);
        if (found) return found;
      }
      return undefined;
    })();
    return gatePromise;
  };

  const gateScore = async (
    ctx: ExtensionContext,
    transcript: string,
    store: { offered: string[]; known: string[] },
    signal: AbortSignal,
  ): Promise<number | undefined> => {
    const model = await resolveGate(ctx);
    if (!model) return undefined;
    try {
      const result = await ctx.modelRegistry.classify(
        model,
        {
          state: { session: transcript, alreadyOffered: store.offered, alreadyKnown: store.known },
          questions: {
            flag: {
              type: 'bool',
              instructions: gateQuestion.instructions,
              criteria: gateQuestion.criteria,
            },
          },
        },
        { signal },
      );
      if (result.stopReason !== 'stop') return undefined;
      const answer = result.answers.flag;
      return answer?.type === 'bool' ? answer.probability : undefined;
    } catch {
      return undefined;
    }
  };

  const requestRewrite = async (
    ctx: ExtensionContext,
    note: Note,
    variant: RewriteVariant,
    signal: AbortSignal,
  ): Promise<string | null> => {
    try {
      const reply = await ask(ctx, variantSystem, variantPrompt(sessionDigest(ctx), note, variant), signal);
      return reply?.text || null;
    } catch (error) {
      if (signal.aborted) return null;
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(`heads-up: rewrite failed: ${message}`, 'warning');
      return null;
    }
  };

  const applyResolvedAction = (ctx: ExtensionContext, current: Shown, action: Exclude<PanelAction, 'close'>) => {
    const { note } = current;
    switch (action) {
      case 'known':
        updateStore((s) => {
          s.known = pushFront(s.known, note.learn, MAX_KNOWN);
        });
        clearNote(ctx, 'known');
        return;
      case 'not_relevant':
        clearNote(ctx, 'not_relevant');
        return;
      case 'dismissed':
        clearNote(ctx, 'dismissed');
        return;
      case 'page':
        clearNote(ctx, 'page');
        void sendToChat(ctx, pagePrompt(note));
        return;
      case 'chat':
        clearNote(ctx, 'chat');
        void sendToChat(ctx, chatPrompt(note));
        return;
      default: {
        const _exhaustive: never = action;
        return _exhaustive;
      }
    }
  };

  const runInlineRewrite = (ctx: ExtensionContext, current: Shown, variant: RewriteVariant) => {
    inflightRewrite?.abort();
    const controller = new AbortController();
    inflightRewrite = controller;
    current.view = 'working';
    renderBand(ctx);
    void requestRewrite(ctx, current.note, variant, controller.signal)
      .then((text) => {
        if (shown !== current || controller.signal.aborted) return;
        if (text) current.rewrite = text;
      })
      .finally(() => {
        if (inflightRewrite === controller) inflightRewrite = undefined;
        if (shown !== current) return;
        current.view = 'expanded';
        renderBand(ctx);
      });
  };

  const runCheck = async (
    ctx: ExtensionContext,
    manual = false,
  ): Promise<{ note?: Note; error?: string } | undefined> => {
    checking = true;
    lastCheckAt = Date.now();
    const controller = new AbortController();
    inflightCheck = controller;
    const { signal } = controller;
    try {
      const transcript = sessionDigest(ctx);
      if (!transcript.trim()) return;
      const store = readStore();
      const score = manual ? undefined : await gateScore(ctx, transcript, store, signal);
      if (signal.aborted) return;
      if (score !== undefined && config.gateEnforce && score < config.gateThreshold) {
        logEvent('gated', '', { score });
        return;
      }

      const reply = await ask(ctx, checkSystem, checkPrompt(transcript, store.offered, store.known), signal);
      if (!reply || signal.aborted) return;
      warnedError = false;
      const extra = { score, cost: reply.cost };
      const note = reply.text ? parseNote(reply.text) : null;
      if (!note) {
        logEvent('none', '', extra);
        return;
      }
      if (shown || readStore().disabled) return;
      updateStore((s) => {
        s.offered = pushFront(s.offered, note.learn, MAX_OFFERED);
        s.events = [...s.events, makeEvent(note.tag === 'Insights' ? 'insight' : 'proposed', note.learn, extra)].slice(
          -MAX_EVENTS,
        );
      });
      if (note.tag === 'Insights') {
        pi.appendEntry(INSIGHT_KEY, `**${note.title}**\n\n${note.body}`);
      } else {
        shown = { note, view: 'collapsed', rewrite: null, at: Date.now() };
        renderBand(ctx);
      }
      return { note };
    } catch (error) {
      if (signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      if (!manual && !warnedError) ctx.ui.notify(`heads-up: check failed: ${message}`, 'warning');
      warnedError = true;
      return { error: message };
    } finally {
      checking = false;
      if (inflightCheck === controller) inflightCheck = undefined;
    }
  };

  const tick = (ctx: ExtensionContext) => {
    const now = Date.now();
    const due = checkWanted || (turn.running && isLong(now));
    if (!due || checking || now - lastCheckAt < cooldownMs || now < disabledUntil) return;
    checkWanted = false;
    if (shown) return;
    if (readStore().disabled) {
      disabledUntil = now + cooldownMs;
      return;
    }
    void runCheck(ctx);
  };

  const attachDirectKeys = (ctx: ExtensionContext) => {
    unsubTerminalInput?.();
    unsubTerminalInput = undefined;
    if (!config.directKeys || ctx.mode !== 'tui') return;

    unsubTerminalInput = ctx.ui.onTerminalInput((data) => {
      const current = shown;
      if (!current || panelOpen) return undefined;
      if (ctx.ui.getEditorText().length > 0) return undefined;

      const action = resolveDirectKey(data, current.view, ctx.isIdle());
      if (!action) return undefined;

      switch (action.kind) {
        case 'expand':
          current.view = 'expanded';
          logEvent('explained', current.note.learn);
          renderBand(ctx);
          return { consume: true };
        case 'collapse':
          current.view = 'collapsed';
          renderBand(ctx);
          return { consume: true };
        case 'cancel_rewrite':
          inflightRewrite?.abort();
          current.view = 'expanded';
          renderBand(ctx);
          return { consume: true };
        case 'rewrite':
          runInlineRewrite(ctx, current, action.variant);
          return { consume: true };
        case 'chat':
        case 'page':
        case 'known':
        case 'not_relevant':
        case 'dismissed':
          applyResolvedAction(ctx, current, action.kind);
          return { consume: true };
        default: {
          const _exhaustive: never = action;
          return _exhaustive;
        }
      }
    });
  };

  pi.on('session_start', async (_event, ctx) => {
    gatePromise = undefined;
    disabledUntil = 0;
    for (const warning of warnings) ctx.ui.notify(warning, 'warning');
    if (ctx.mode !== 'tui') return;
    attachDirectKeys(ctx);
    if (timer) clearInterval(timer);
    timer = setInterval(() => tick(ctx), TICK_MS);
  });

  pi.on('session_tree', (_event, ctx) => {
    inflightCheck?.abort();
    checkWanted = false;
    clearNote(ctx);
  });

  pi.on('session_shutdown', async () => {
    if (timer) clearInterval(timer);
    timer = undefined;
    unsubTerminalInput?.();
    unsubTerminalInput = undefined;
    inflightCheck?.abort();
    inflightRewrite?.abort();
    shown = null;
    turn.running = false;
    checkWanted = false;
  });

  pi.on('input', async (event, ctx) => {
    if (event.source !== 'extension' && shown) clearNote(ctx, 'ignored_submit');
    return { action: 'continue' } as const;
  });

  pi.on('before_agent_start', async () => {
    turn.running = true;
    turn.startedAt = Date.now();
    turn.tools = 0;
    checkWanted = false;
  });

  pi.on('tool_execution_start', async () => {
    turn.tools += 1;
  });

  pi.on('agent_end', async (event) => {
    const last = [...event.messages].reverse().find((m) => m.role === 'assistant');
    const answered = !!last && 'stopReason' in last && last.stopReason !== 'aborted' && last.stopReason !== 'error';
    if (answered && isLong(Date.now())) checkWanted = true;
    turn.running = false;
  });

  const openPanel = async (ctx: ExtensionContext) => {
    const current = shown;
    if (ctx.mode !== 'tui' || panelOpen) return;
    if (!current) {
      ctx.ui.notify('heads-up: nothing to show', 'info');
      return;
    }
    inflightRewrite?.abort();
    inflightRewrite = undefined;
    panelOpen = true;
    renderBand(ctx);
    let action: PanelAction = 'close';
    try {
      action = await ctx.ui.custom<PanelAction>(
        (tui, theme, _kb, done) =>
          new Panel(
            tui,
            theme,
            current,
            (variant, signal) => requestRewrite(ctx, current.note, variant, signal),
            () => logEvent('explained', current.note.learn),
            done,
          ),
      );
    } finally {
      panelOpen = false;
    }
    if (shown !== current) {
      renderBand(ctx);
      return;
    }
    if (action === 'close') {
      renderBand(ctx);
      return;
    }
    applyResolvedAction(ctx, current, action);
  };

  pi.registerShortcut(config.shortcut as Parameters<ExtensionAPI['registerShortcut']>[0], {
    description: 'Open the heads-up action panel',
    handler: openPanel,
  });

  pi.registerCommand('heads-up', {
    description: 'heads-up side agent: status, on, off, check, show, or known',
    getArgumentCompletions: (prefix) =>
      ['on', 'off', 'check', 'show', 'known', 'known clear']
        .filter((arg) => arg.startsWith(prefix.trim()))
        .map((arg) => ({ value: arg, label: arg })),
    handler: async (args, ctx) => {
      const arg = args.trim();
      if (arg === 'on' || arg === 'off') {
        updateStore((s) => {
          s.disabled = arg === 'off';
        });
        disabledUntil = 0;
        if (arg === 'off') clearNote(ctx);
        ctx.ui.notify(`heads-up is ${arg}.`, 'info');
        return;
      }
      if (arg === 'known clear') {
        updateStore((s) => {
          s.known = [];
        });
        ctx.ui.notify('heads-up: cleared all known topics.', 'info');
        return;
      }
      if (arg === 'known') {
        const { known } = readStore();
        if (known.length === 0) {
          ctx.ui.notify('heads-up: no known topics recorded.', 'info');
          return;
        }
        ctx.ui.notify(`heads-up known topics (${known.length}):\n${known.map((k, i) => `${i + 1}. ${k}`).join('\n')}`, 'info');
        return;
      }
      if ((arg === 'show' || arg === 'check') && ctx.mode !== 'tui') {
        ctx.ui.notify('heads-up only runs in the TUI', 'info');
        return;
      }
      if (arg === 'show') {
        await openPanel(ctx);
        return;
      }
      if (arg === 'check') {
        if (readStore().disabled) {
          ctx.ui.notify('heads-up is off; /heads-up on to resume', 'info');
          return;
        }
        if (checking) {
          ctx.ui.notify('heads-up: a check is already running', 'info');
          return;
        }
        if (shown) {
          ctx.ui.notify(`heads-up: a note is already showing (${config.shortcut})`, 'info');
          return;
        }
        ctx.ui.notify('heads-up: checking…', 'info');
        const result = await runCheck(ctx, true);
        if (result?.error) ctx.ui.notify(`heads-up: check failed: ${result.error}`, 'warning');
        else if (!result?.note) ctx.ui.notify('heads-up: nothing worth flagging', 'info');
        return;
      }

      const store = readStore();
      const counts = new Map<string, number>();
      let spent = 0;
      for (const e of store.events) {
        counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
        spent += e.cost ?? 0;
      }
      const tally = [...counts].map(([kind, n]) => `${kind} ${n}`).join(', ');
      const gateModel = await resolveGate(ctx);
      const gateMode = config.gateEnforce ? `skips checks below ${config.gateThreshold}` : 'shadow, scores only';
      ctx.ui.notify(
        [
          `heads-up is ${store.disabled ? 'off' : 'on'}. Long turn: ${config.minTools} tools or ${config.minSeconds}s; cooldown ${config.cooldownSeconds}s.`,
          `Model: ${config.model ?? 'session model'}. Direct keys: ${config.directKeys ? 'on' : 'off'}. ${store.known.length} known topics.`,
          `Gate: ${gateModel ? `${gateModel.provider}/${gateModel.id} (${gateMode})` : 'off'}.`,
          tally ? `Events: ${tally}.` : '',
          spent > 0 ? `Logged check cost: $${spent.toFixed(2)}.` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        'info',
      );
    },
  });
}
