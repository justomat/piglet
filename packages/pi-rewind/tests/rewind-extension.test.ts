import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rewindExtension, {
	CANCEL,
	FORK_FILES_ONLY,
	TREE_KEEP_FILES,
	TREE_RESTORE,
	UNDO_RESTORE,
} from "../extensions/rewind.ts";
import { LEDGER_ENTRY_TYPE } from "../extensions/rewind-ledger.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

const cleanups: string[] = [];
let previousAgentDir: string | undefined;

beforeEach(() => {
	previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = tempDir("pi-rewind-agent-");
});

afterEach(() => {
	if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
	for (const dir of cleanups.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
	const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
	cleanups.push(dir);
	return dir;
}

function setup(cwd: string, sessionManager: SessionManager, options: { hasUI?: boolean } = {}) {
	const handlers = new Map<string, Handler[]>();
	let command: ((args: string, ctx: unknown) => Promise<void>) | undefined;
	const pi = {
		on: (event: string, handler: Handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
		registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => {
			if (name === "rewind") command = options.handler;
		},
		appendEntry: (customType: string, data: unknown) => sessionManager.appendCustomEntry(customType, data),
	} as unknown as ExtensionAPI;
	rewindExtension(pi);

	const select = vi.fn<(title: string, options: string[]) => Promise<string | undefined>>();
	const notify = vi.fn();
	const ctx = {
		cwd,
		hasUI: options.hasUI ?? true,
		ui: { select, notify },
		sessionManager,
		isIdle: () => true,
	};
	async function emit(event: string, payload: Record<string, unknown> = {}): Promise<unknown> {
		let result: unknown;
		for (const handler of handlers.get(event) ?? []) result = (await handler({ type: event, ...payload }, ctx)) ?? result;
		return result;
	}
	return {
		select,
		notify,
		emit,
		rewind: (args: string) => command?.(args, ctx),
		/** One prompt + one assistant turn; `work` changes files the way the agent's tools would. */
		async run(prompt: string, work: () => void): Promise<{ userId: string; assistantId: string }> {
			await emit("turn_start", { turnIndex: 0, timestamp: Date.now() });
			const userId = sessionManager.appendMessage({ role: "user", content: prompt, timestamp: Date.now() });
			work();
			const assistantId = sessionManager.appendMessage(assistantMessage(prompt));
			await emit("turn_end", { turnIndex: 0, messageEntryId: assistantId, toolResults: [] });
			await emit("agent_end", { messages: [] });
			return { userId, assistantId };
		},
	};
}

function assistantMessage(text: string) {
	return {
		role: "assistant" as const,
		content: [{ type: "text" as const, text: `done: ${text}` }],
		api: "anthropic-messages" as const,
		provider: "anthropic",
		model: "test",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop" as const,
		timestamp: Date.now(),
	};
}

function write(root: string, file: string, content: string): void {
	mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	writeFileSync(path.join(root, file), content);
}

function read(root: string, file: string): string | undefined {
	const full = path.join(root, file);
	return existsSync(full) ? readFileSync(full, "utf8") : undefined;
}

describe("pi-rewind extension", () => {
	it("restores files from /tree, marks outside edits, and undoes the restore", async () => {
		const cwd = tempDir("pi-rewind-ext-");
		write(cwd, "app.ts", "v0");
		const sessionManager = SessionManager.inMemory(cwd);
		const pi = setup(cwd, sessionManager);
		await pi.emit("session_start", { reason: "startup" });

		const first = await pi.run("first", () => write(cwd, "app.ts", "v1"));
		await pi.run("second", () => {
			write(cwd, "app.ts", "v2");
			write(cwd, "extra.ts", "new");
		});
		write(cwd, "notes.md", "typed by the user");

		pi.select.mockResolvedValueOnce(TREE_RESTORE);
		const result = await pi.emit("session_before_tree", { preparation: { targetId: first.userId } });
		expect(result).toBeUndefined();
		const title = pi.select.mock.calls[0]?.[0] ?? "";
		expect(title).toContain("3 files change");
		expect(title).toMatch(/delete\s+notes\.md {2}! changed outside Pi/);
		expect(title).toMatch(/overwrite app\.ts$/m);
		expect(pi.select.mock.calls[0]?.[1]).toEqual([TREE_RESTORE, TREE_KEEP_FILES, CANCEL]);
		expect(read(cwd, "app.ts")).toBe("v0");
		expect(read(cwd, "extra.ts")).toBeUndefined();
		expect(read(cwd, "notes.md")).toBeUndefined();

		await pi.emit("session_tree", { newLeafId: null, oldLeafId: null });
		const ledgerEntries = sessionManager
			.getEntries()
			.filter((entry) => entry.type === "custom" && entry.customType === LEDGER_ENTRY_TYPE);
		expect(ledgerEntries).toHaveLength(3);

		pi.select.mockResolvedValueOnce(UNDO_RESTORE);
		await pi.rewind("undo");
		expect(read(cwd, "app.ts")).toBe("v2");
		expect(read(cwd, "extra.ts")).toBe("new");
		expect(read(cwd, "notes.md")).toBe("typed by the user");
	});

	it("goes to the assistant entry's post-turn snapshot and asks nothing when files already match", async () => {
		const cwd = tempDir("pi-rewind-ext-");
		const sessionManager = SessionManager.inMemory(cwd);
		const pi = setup(cwd, sessionManager);
		await pi.emit("session_start", { reason: "startup" });
		const first = await pi.run("first", () => write(cwd, "a.txt", "1"));
		expect(await pi.emit("session_before_tree", { preparation: { targetId: first.assistantId } })).toBeUndefined();
		expect(pi.select).not.toHaveBeenCalled();

		await pi.run("second", () => write(cwd, "a.txt", "2"));
		pi.select.mockResolvedValueOnce(CANCEL);
		expect(await pi.emit("session_before_tree", { preparation: { targetId: first.assistantId } })).toEqual({
			cancel: true,
		});
		expect(read(cwd, "a.txt")).toBe("2");

		pi.select.mockResolvedValueOnce(TREE_KEEP_FILES);
		expect(await pi.emit("session_before_tree", { preparation: { targetId: first.assistantId } })).toBeUndefined();
		expect(read(cwd, "a.txt")).toBe("2");

		pi.select.mockResolvedValueOnce(TREE_RESTORE);
		await pi.emit("session_before_tree", { preparation: { targetId: first.assistantId } });
		expect(read(cwd, "a.txt")).toBe("1");
	});

	it("skips the dialog without a UI", async () => {
		const cwd = tempDir("pi-rewind-ext-");
		const sessionManager = SessionManager.inMemory(cwd);
		const pi = setup(cwd, sessionManager, { hasUI: false });
		await pi.emit("session_start", { reason: "startup" });
		const first = await pi.run("first", () => write(cwd, "a.txt", "1"));
		await pi.run("second", () => write(cwd, "a.txt", "2"));
		expect(await pi.emit("session_before_tree", { preparation: { targetId: first.userId } })).toBeUndefined();
		expect(pi.select).not.toHaveBeenCalled();
		expect(read(cwd, "a.txt")).toBe("2");
	});

	it("restores files only on /fork and cancels the fork", async () => {
		const cwd = tempDir("pi-rewind-ext-");
		write(cwd, "a.txt", "0");
		const sessionManager = SessionManager.inMemory(cwd);
		const pi = setup(cwd, sessionManager);
		await pi.emit("session_start", { reason: "startup" });
		const first = await pi.run("first", () => write(cwd, "a.txt", "1"));
		pi.select.mockResolvedValueOnce(FORK_FILES_ONLY);
		expect(await pi.emit("session_before_fork", { entryId: first.userId, position: "before" })).toEqual({
			cancel: true,
		});
		expect(pi.select.mock.calls[0]?.[1]).toEqual(["Restore files + fork", "Fork, keep files", FORK_FILES_ONLY, CANCEL]);
		expect(read(cwd, "a.txt")).toBe("0");
	});

	it("rebuilds the ledger in a forked session from the parent session file", async () => {
		const cwd = tempDir("pi-rewind-ext-");
		const sessionDir = tempDir("pi-rewind-sessions-");
		write(cwd, "a.txt", "0");
		const parent = SessionManager.create(cwd, sessionDir);
		const parentPi = setup(cwd, parent);
		await parentPi.emit("session_start", { reason: "startup" });
		const first = await parentPi.run("first", () => write(cwd, "a.txt", "1"));
		await parentPi.run("second", () => write(cwd, "a.txt", "2"));
		const parentFile = parent.getSessionFile();
		expect(parentFile).toBeDefined();

		// /clone at the first assistant entry: the child file holds only that branch, and the
		// ledger entries (written after it) stay in the parent file.
		const childFile = parent.createBranchedSession(first.assistantId);
		expect(childFile).toBeDefined();
		const child = SessionManager.open(childFile as string, sessionDir);
		expect(child.getEntries().some((e) => e.type === "custom")).toBe(false);
		const childPi = setup(cwd, child);
		await childPi.emit("session_start", { reason: "fork", previousSessionFile: parentFile });

		childPi.select.mockResolvedValueOnce(TREE_RESTORE);
		await childPi.emit("session_before_tree", { preparation: { targetId: first.userId } });
		expect(read(cwd, "a.txt")).toBe("0");
	});
});
