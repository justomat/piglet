import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getAgentDir } from '@earendil-works/pi-coding-agent';

export interface HeadsUpConfig {
  /** A turn with at least this many tool calls counts as long. */
  minTools: number;
  /** A turn running at least this long counts as long. */
  minSeconds: number;
  /** Minimum gap between two automatic checks. */
  cooldownSeconds: number;
  /** Side-agent model as provider/model-id. Defaults to the session model. */
  model?: string;
  /** Shortcut that opens the focused action panel. */
  shortcut: string;
  /** Handle single keypresses directly on the above-editor card when the editor is empty. */
  directKeys: boolean;
  /** Transcript digest budget in characters (most recent kept). */
  maxDigestChars: number;
  /** Optional classifier models (provider/model-id) that score each automatic check first. */
  gateModels: string[];
  /** With gateEnforce, checks scoring below this skip the side request (0–1). */
  gateThreshold: number;
  /** false (shadow): score and log only. true: skip checks below gateThreshold. */
  gateEnforce: boolean;
}

export const DEFAULT_CONFIG: HeadsUpConfig = {
  minTools: 8,
  minSeconds: 120,
  cooldownSeconds: 300,
  shortcut: 'alt+h',
  directKeys: true,
  maxDigestChars: 120_000,
  gateModels: [],
  gateThreshold: 0.5,
  gateEnforce: false,
};

export const configPath = (agentDir = getAgentDir()): string => join(agentDir, 'configs', 'heads-up.json');

export const storePath = (agentDir = getAgentDir()): string => join(agentDir, 'heads-up', 'store.json');

export function parseModelSpec(value: string): { provider: string; id: string } | undefined {
  const spec = value.trim();
  const slash = spec.indexOf('/');
  if (slash <= 0 || slash === spec.length - 1) return undefined;
  return { provider: spec.slice(0, slash), id: spec.slice(slash + 1) };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
};

const positive = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;

const parseGateModels = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const specs: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !parseModelSpec(item)) return undefined;
    specs.push(item.trim());
  }
  return specs;
};

export function loadConfig(agentDir = getAgentDir()): { config: HeadsUpConfig; warnings: string[] } {
  const path = configPath(agentDir);
  let raw: unknown;
  try {
    raw = readJson(path);
  } catch (error) {
    return {
      config: { ...DEFAULT_CONFIG },
      warnings: [`heads-up: invalid config at ${path}: ${error instanceof Error ? error.message : String(error)}`],
    };
  }

  const o: Record<string, unknown> = isRecord(raw) ? raw : {};
  const warnings: string[] = [];

  const config: HeadsUpConfig = {
    minTools: positive(o.minTools, DEFAULT_CONFIG.minTools),
    minSeconds: positive(o.minSeconds, DEFAULT_CONFIG.minSeconds),
    cooldownSeconds: positive(o.cooldownSeconds, DEFAULT_CONFIG.cooldownSeconds),
    shortcut: typeof o.shortcut === 'string' && o.shortcut.trim() ? o.shortcut.trim() : DEFAULT_CONFIG.shortcut,
    directKeys: typeof o.directKeys === 'boolean' ? o.directKeys : DEFAULT_CONFIG.directKeys,
    maxDigestChars: positive(o.maxDigestChars, DEFAULT_CONFIG.maxDigestChars),
    gateModels: [...DEFAULT_CONFIG.gateModels],
    gateThreshold:
      typeof o.gateThreshold === 'number' && Number.isFinite(o.gateThreshold) && o.gateThreshold >= 0 && o.gateThreshold <= 1
        ? o.gateThreshold
        : DEFAULT_CONFIG.gateThreshold,
    gateEnforce: o.gateEnforce === true,
  };

  if (o.gateModels !== undefined) {
    const parsed = parseGateModels(o.gateModels);
    if (parsed !== undefined) {
      config.gateModels = parsed;
    } else {
      warnings.push('heads-up: config gateModels must be an array of provider/model-id strings; disabling gate');
    }
  }

  if (o.model !== undefined) {
    if (typeof o.model === 'string' && parseModelSpec(o.model)) {
      config.model = o.model.trim();
    } else {
      warnings.push('heads-up: config model must be a provider/model-id string; using the session model');
    }
  }

  return { config, warnings };
}

// ── Persistent store (shared across sessions on this machine) ────────────

export type EventKind =
  | 'proposed'
  | 'insight'
  | 'explained'
  | 'page'
  | 'chat'
  | 'known'
  | 'not_relevant'
  | 'dismissed'
  | 'ignored_submit'
  | 'none'
  | 'gated';

export interface HeadsUpEvent {
  ts: number;
  kind: EventKind;
  learn: string;
  score?: number;
  cost?: number;
}

export interface EventExtra {
  score?: number;
  cost?: number;
}

export const makeEvent = (kind: EventKind, learn: string, extra: EventExtra = {}): HeadsUpEvent => {
  const event: HeadsUpEvent = { ts: Date.now(), kind, learn };
  if (extra.score !== undefined) event.score = extra.score;
  if (extra.cost !== undefined) event.cost = extra.cost;
  return event;
};

export interface Store {
  /** Topics marked understood; excluded from future checks. */
  known: string[];
  /** Recent suggestions so the next check skips them. */
  offered: string[];
  /** Set by `/heads-up off`. */
  disabled: boolean;
  /** Feedback log for tuning thresholds. */
  events: HeadsUpEvent[];
}

export const MAX_KNOWN = 50;
export const MAX_OFFERED = 5;
export const MAX_EVENTS = 2000;

const stringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

const VALID_KINDS = new Set<string>([
  'proposed',
  'insight',
  'explained',
  'page',
  'chat',
  'known',
  'not_relevant',
  'dismissed',
  'ignored_submit',
  'none',
  'gated',
]);

const isHeadsUpEvent = (value: unknown): value is HeadsUpEvent =>
  isRecord(value) &&
  typeof value.ts === 'number' &&
  typeof value.kind === 'string' &&
  VALID_KINDS.has(value.kind) &&
  typeof value.learn === 'string';

export function readStore(agentDir = getAgentDir()): Store {
  let raw: unknown;
  try {
    raw = readJson(storePath(agentDir));
  } catch {
    raw = undefined;
  }
  const o: Record<string, unknown> = isRecord(raw) ? raw : {};
  return {
    known: stringArray(o.known),
    offered: stringArray(o.offered),
    disabled: o.disabled === true,
    events: Array.isArray(o.events) ? o.events.filter(isHeadsUpEvent) : [],
  };
}

/** Read-modify-write the store file atomically so concurrent sessions stay safe. */
export function updateStore(change: (store: Store) => void, agentDir = getAgentDir()): Store {
  const store = readStore(agentDir);
  change(store);
  const path = storePath(agentDir);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2));
  renameSync(tmp, path);
  return store;
}

export const pushFront = (list: string[], item: string, max: number): string[] =>
  [item, ...list.filter((entry) => entry !== item)].slice(0, max);

export const logEvent = (kind: EventKind, learn: string, extra?: EventExtra, agentDir = getAgentDir()): void => {
  const event = makeEvent(kind, learn, extra);
  updateStore((store) => {
    store.events = [...store.events, event].slice(-MAX_EVENTS);
  }, agentDir);
};
