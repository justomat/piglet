import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderCard, renderChips } from './card.js';
import { DEFAULT_CONFIG, loadConfig, pushFront, readStore, updateStore } from './config.js';
import { Panel, resolveDirectKey, sideRequest, type Shown } from './index.js';
import { parseNote, type Note } from './parse.js';
import { buildDigest, checkPrompt, extractText, variantPrompt } from './prompt.js';

const tempDirs: string[] = [];
const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-heads-up-test-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('parseNote', () => {
  it('parses a Heads up note', () => {
    const raw = [
      'learn: The migration test was skipped because no live database was running.',
      'tag: Heads up',
      'explain:',
      '**Migration test did not run**',
      'The test suite exited 0 only because the DB integration test was skipped.',
    ].join('\n');

    expect(parseNote(raw)).toEqual({
      learn: 'The migration test was skipped because no live database was running.',
      tag: 'Heads up',
      title: 'Migration test did not run',
      body: 'The test suite exited 0 only because the DB integration test was skipped.',
    });
  });

  it('maps You should know to Insights and accepts markdown heading titles', () => {
    const raw = [
      '- **learn**: Prompt caching charges extra on cache writes for one-off queries.',
      '- **tag**: "You should know"',
      'explain:',
      '## Cache writes cost more on single-turn calls',
      'Anthropic bills cache creation at 1.25x input tokens.',
    ].join('\n');

    const note = parseNote(raw);
    expect(note?.tag).toBe('Insights');
    expect(note?.title).toBe('Cache writes cost more on single-turn calls');
  });

  it('returns null for learn: none and incomplete replies', () => {
    expect(parseNote('learn: none')).toBeNull();
    expect(parseNote('learn: Something.\ntag: Heads up\nexplain:\n**Title only**')).toBeNull();
    expect(parseNote('learn: Something.\ntag: Unknown\nexplain:\n**T**\nBody')).toBeNull();
  });
});

describe('extractText', () => {
  it('joins only reply text blocks with newlines and trims the combined text', () => {
    const content = [
      { type: 'text', text: '  **Title**' },
      { type: 'thinking', thinking: 'hidden' },
      { type: 'text', text: '  Body.\n' },
    ];
    expect(extractText(content)).toBe('**Title**\n  Body.');
  });
});

describe('buildDigest and prompts', () => {
  it('formats session entries and truncates oldest sections with marker', () => {
    const entries = [
      { type: 'compaction', summary: 'Earlier summary' },
      { type: 'message', message: { role: 'user', content: 'Fix auth' } },
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Checking config.' },
            { type: 'toolCall', name: 'read', arguments: { path: 'auth.ts' } },
          ],
        },
      },
      {
        type: 'message',
        message: { role: 'toolResult', toolName: 'read', isError: true, content: 'ENOENT' },
      },
    ];

    const full = buildDigest(entries, 10_000);
    expect(full).toContain('[Summary of earlier work]\nEarlier summary');
    expect(full).toContain('Tool call read:');
    expect(full).toContain('Tool result (read) [error]: ENOENT');

    const clipped = buildDigest(entries, 60);
    expect(clipped.startsWith('[Earlier conversation omitted]')).toBe(true);
    expect(clipped).toContain('Tool result (read) [error]: ENOENT');
  });

  it('includes offered and known lists in checkPrompt', () => {
    const p = checkPrompt('User: hi', ['Recent topic.'], ['Known topic.']);
    expect(p).toContain('Recent topic.');
    expect(p).toContain('Known topic.');
  });

  it('builds variant prompts', () => {
    const note: Note = { learn: 'L.', tag: 'Heads up', title: 'T', body: 'B' };
    expect(variantPrompt('User: hi', note, 'simpler')).toContain('in simpler words');
    expect(variantPrompt('User: hi', note, 'less')).toContain('with less detail');
    expect(variantPrompt('User: hi', note, 'more')).toContain('in more detail');
  });
});

describe('config and store', () => {
  it('returns defaults when config is missing and validates overrides', () => {
    const dir = makeTempDir();
    expect(loadConfig(dir)).toEqual({ config: DEFAULT_CONFIG, warnings: [] });

    mkdirSync(join(dir, 'configs'), { recursive: true });
    writeFileSync(
      join(dir, 'configs', 'heads-up.json'),
      JSON.stringify({
        minTools: 5,
        directKeys: false,
        model: 'openrouter/openai/gpt-4o-mini',
        gateModels: ['typesafe/jev-latest'],
        gateThreshold: 0.7,
        gateEnforce: true,
      }),
    );

    const { config, warnings } = loadConfig(dir);
    expect(warnings).toEqual([]);
    expect(config.minTools).toBe(5);
    expect(config.directKeys).toBe(false);
    expect(config.model).toBe('openrouter/openai/gpt-4o-mini');
    expect(config.gateModels).toEqual(['typesafe/jev-latest']);
    expect(config.gateThreshold).toBe(0.7);
    expect(config.gateEnforce).toBe(true);
  });

  it('persists store atomically and deduplicates pushFront', () => {
    const dir = makeTempDir();
    updateStore((s) => {
      s.known = pushFront(s.known, 'Topic A', 2);
      s.known = pushFront(s.known, 'Topic B', 2);
      s.known = pushFront(s.known, 'Topic A', 2);
      s.disabled = true;
    }, dir);

    const store = readStore(dir);
    expect(store.known).toEqual(['Topic A', 'Topic B']);
    expect(store.disabled).toBe(true);
  });
});

describe('card rendering', () => {
  it('renders bordered card with divider and chips', () => {
    const lines = renderCard(40, (s) => s, {
      title: '⚑ Heads up',
      right: 'alt+h',
      sections: [['Summary line'], renderChips([['1', 'explain'], ['0', 'dismiss']], 36, (k) => `[${k}]`, (l) => l)],
    });
    expect(lines[0]?.startsWith('╭─ ⚑ Heads up')).toBe(true);
    expect(lines.some((l) => l.startsWith('├'))).toBe(true);
    expect(lines.at(-1)?.startsWith('╰')).toBe(true);
  });
});

describe('resolveDirectKey', () => {
  it('handles digits in collapsed view without hijacking normal prompt letters', () => {
    expect(resolveDirectKey('1', 'collapsed', true)).toEqual({ kind: 'expand' });
    expect(resolveDirectKey('2', 'collapsed', true)).toEqual({ kind: 'known' });
    expect(resolveDirectKey('3', 'collapsed', true)).toEqual({ kind: 'chat' });
    expect(resolveDirectKey('0', 'collapsed', true)).toEqual({ kind: 'dismissed' });
    // Letters must pass through to the editor when collapsed
    expect(resolveDirectKey('c', 'collapsed', true)).toBeNull();
    expect(resolveDirectKey('s', 'collapsed', true)).toBeNull();
    expect(resolveDirectKey('h', 'collapsed', true)).toBeNull();
    expect(resolveDirectKey('\x1b', 'collapsed', true)).toBeNull();
  });

  it('handles full single-key actions in expanded view and respects idle state for Esc', () => {
    expect(resolveDirectKey('s', 'expanded', true)).toEqual({ kind: 'rewrite', variant: 'simpler' });
    expect(resolveDirectKey('l', 'expanded', true)).toEqual({ kind: 'rewrite', variant: 'less' });
    expect(resolveDirectKey('m', 'expanded', true)).toEqual({ kind: 'rewrite', variant: 'more' });
    expect(resolveDirectKey('c', 'expanded', true)).toEqual({ kind: 'chat' });
    expect(resolveDirectKey('3', 'expanded', true)).toEqual({ kind: 'chat' });
    expect(resolveDirectKey('p', 'expanded', true)).toEqual({ kind: 'page' });
    expect(resolveDirectKey('2', 'expanded', true)).toEqual({ kind: 'known' });
    expect(resolveDirectKey('n', 'expanded', true)).toEqual({ kind: 'not_relevant' });
    expect(resolveDirectKey('0', 'expanded', true)).toEqual({ kind: 'dismissed' });
    expect(resolveDirectKey('\x1b', 'expanded', true)).toEqual({ kind: 'collapse' });
    // When agent is busy, Esc must pass through to Pi to abort
    expect(resolveDirectKey('\x1b', 'expanded', false)).toBeNull();
  });

  it('cancels rewrite on Esc while working', () => {
    expect(resolveDirectKey('\x1b', 'working', false)).toEqual({ kind: 'cancel_rewrite' });
    expect(resolveDirectKey('0', 'working', false)).toEqual({ kind: 'dismissed' });
  });
});

describe('Panel interaction', () => {
  const sampleNote: Note = {
    learn: 'Tests skipped DB check.',
    tag: 'Heads up',
    title: 'DB check skipped',
    body: 'No live database was running.',
  };

  const fakeTheme = {
    fg: (_c: string, s: string) => s,
    bg: (_c: string, s: string) => s,
    bold: (s: string) => s,
  } as unknown as Parameters<typeof Panel.prototype.render>[0] extends never ? never : any;

  it('expands on 1, supports c/n/2/0/p actions, and closes on Esc', () => {
    const actions: string[] = [];
    const explained = vi.fn();
    const state: Shown = { note: sampleNote, view: 'collapsed', rewrite: null, at: Date.now() };
    const panel = new Panel(
      { requestRender: vi.fn() },
      fakeTheme,
      state,
      async () => 'Rewritten',
      explained,
      (action) => actions.push(action),
    );

    panel.handleInput('1');
    expect(state.view).toBe('expanded');
    expect(explained).toHaveBeenCalledTimes(1);

    panel.handleInput('c');
    expect(actions).toEqual(['chat']);

    panel.handleInput('n');
    expect(actions).toEqual(['chat', 'not_relevant']);

    panel.handleInput('2');
    expect(actions).toEqual(['chat', 'not_relevant', 'known']);

    panel.handleInput('0');
    expect(actions).toEqual(['chat', 'not_relevant', 'known', 'dismissed']);

    panel.handleInput('\x1b');
    expect(actions).toEqual(['chat', 'not_relevant', 'known', 'dismissed', 'close']);
  });
});

describe('sideRequest', () => {
  const reply = (stopReason = 'stop') => ({
    role: 'assistant',
    content: [{ type: 'text', text: 'ok' }],
    stopReason,
    errorMessage: stopReason === 'error' ? 'boom' : undefined,
  });

  it('uses the simple stream API with the lowest thinking level', async () => {
    const streamSimple = vi.fn(() => ({ result: async () => reply() }));
    const model = { provider: '~latest', id: 'claude-opus', api: 'pi-virtual' };
    const signal = new AbortController().signal;

    const result = await sideRequest({ streamSimple } as never, model as never, 'system', 'digest', signal);

    expect(result.stopReason).toBe('stop');
    expect(streamSimple).toHaveBeenCalledTimes(1);
    const [calledModel, context, options] = streamSimple.mock.calls[0] as unknown as [
      unknown,
      { systemPrompt: string; messages: Array<{ role: string }> },
      Record<string, unknown>,
    ];
    expect(calledModel).toBe(model);
    expect(context.systemPrompt).toBe('system');
    expect(context.messages[0]?.role).toBe('user');
    expect(options).toMatchObject({ reasoning: 'minimal', cacheRetention: 'none', signal });
    expect(typeof options.sessionId).toBe('string');
  });

  it('throws the provider error message', async () => {
    const streamSimple = vi.fn(() => ({ result: async () => reply('error') }));
    await expect(
      sideRequest({ streamSimple } as never, {} as never, 's', 't', new AbortController().signal),
    ).rejects.toThrow('boom');
  });
});
