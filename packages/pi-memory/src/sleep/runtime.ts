// The seam between the Sleep extension (event policy) and the store it drives. The extension
// decides when to capture, publish and wake; a SleepRuntime does the work. nodeSleep (host.ts)
// is the production runtime; tests pass a fake.

export type SleepInvokeResult = { ok: boolean; stdout?: string; stderr?: string; reason?: string };

/** What the human typed, in the Claude UserPromptSubmit shape. `pi_source` is Pi's input source; the runtime decides its trust. */
export type SleepPromptHook = {
	hook_event_name: "UserPromptSubmit";
	prompt: string;
	session_id: string;
	cwd: string;
	pi_source: string;
};

/** A successful tool call that carried a path, in the Claude PostToolUse shape. */
export type SleepToolHook = {
	hook_event_name: "PostToolUse";
	tool_name: string;
	tool_input: Record<string, string>;
	session_id: string;
	cwd: string;
};

export type SleepHook = { mode: "capture"; payload: SleepPromptHook } | { mode: "capture-tool"; payload: SleepToolHook };

export interface SleepRuntime {
	/** Sleep runtime directory (prompts, replay tasks). Exported as SLEEP_REPO. */
	repo: string;
	/** sleepctl entry point a shell can run with `node`. Exported as SLEEPCTL for the packaged skill. */
	cliPath: string;
	/** Runs one sleepctl command and waits. Never throws. */
	invoke(args: string[]): Promise<SleepInvokeResult>;
	/** Writes one captured event into the T0 buffer. Never throws. */
	hook(hook: SleepHook): Promise<void>;
	/** Starts a sleepctl command in the background (a model call must never block a session). Never throws. */
	detach(args: string[], log?: string): void;
}
