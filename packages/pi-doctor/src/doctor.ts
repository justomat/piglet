import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	CONFIG_DIR_NAME,
	type ExtensionAPI,
	type ExtensionCommandContext,
	getAgentDir,
	getPackageDir,
	hasTrustRequiringProjectResources,
	loadSkillsFromDir,
	VERSION,
} from "@earendil-works/pi-coding-agent";
import { checkDuplicateCommands, checkToolCollisions } from "./checks/commands.ts";
import { type BinaryFacts, checkBinaries, checkContext, checkTrust } from "./checks/environment.ts";
import { checkMcpServers, describeMcpEntry, type McpServerFacts, mcpServerKey, mcpToolPrefix, mergeMcpServers } from "./checks/mcp.ts";
import { checkModels } from "./checks/models.ts";
import {
	bundledPackageNames,
	checkPackages,
	type ConfiguredPackageFacts,
	expandHome,
	type InstallRoots,
	packageInstallPath,
	parsePackageSource,
} from "./checks/packages.ts";
import { checkSettingsFile, parseSettingsText, readSchemaKeys, type SettingsScope } from "./checks/settings.ts";
import { checkSkills, isExcludedSkill, type SkillCandidate, type SkillDiagnostic, type SkillExclusion } from "./checks/skills.ts";
import { checkSuggestions } from "./checks/suggestions.ts";
import { checkNodeVersion, checkPiVersion, type LatestVersion } from "./checks/version.ts";
import type { CheckDefinition } from "./runner.ts";

const NPM_LATEST_TIMEOUT_MS = 3_000;
const BINARY_VERSION_TIMEOUT_MS = 3_000;
const MCP_CONNECT_WAIT_MS = 6_000;
const BUILTIN_TOOL_NAMES = new Set(["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"]);
const COMMON_BINARIES = ["git", "rg", "fd", "python3"];

/** Reads a text file; undefined when it does not exist. Other errors propagate to the check. */
function readText(file: string): string | undefined {
	try {
		return readFileSync(file, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw err;
	}
}

function readJson(file: string): unknown {
	const text = readText(file);
	if (text === undefined) return undefined;
	try {
		return JSON.parse(text.replace(/^\uFEFF/, ""));
	} catch {
		return undefined;
	}
}

function stringArray(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function safeRealpath(file: string): string {
	try {
		return realpathSync(file);
	} catch {
		return file;
	}
}

function isExecutable(file: string): boolean {
	try {
		accessSync(file, constants.X_OK);
		return statSync(file).isFile();
	} catch {
		return false;
	}
}

export function findOnPath(command: string, homeDir: string, envPath = process.env.PATH ?? ""): string | undefined {
	const expanded = expandHome(command, homeDir);
	if (expanded.includes("/") || expanded.includes(path.sep)) return isExecutable(expanded) ? expanded : undefined;
	const extensions = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
	for (const dir of envPath.split(path.delimiter)) {
		if (!dir) continue;
		for (const extension of extensions) {
			const candidate = path.join(dir, command + extension);
			if (isExecutable(candidate)) return candidate;
		}
	}
	return undefined;
}

interface SettingsSource {
	scope: SettingsScope;
	path: string;
	/** Relative resource paths in this file resolve from here. */
	baseDir: string;
	text: string | undefined;
	value: Record<string, unknown> | undefined;
}

interface DoctorContext {
	homeDir: string;
	agentDir: string;
	cwd: string;
	trusted: boolean;
	roots: InstallRoots;
	settings: SettingsSource[];
	/** Settings files Pi actually applies (project settings only when trusted). */
	activeSettings: SettingsSource[];
}

function loadSettingsSource(scope: SettingsScope, file: string, baseDir: string): SettingsSource {
	const text = readText(file);
	const parsed = text === undefined ? undefined : parseSettingsText(text);
	return { scope, path: file, baseDir, text, value: parsed?.ok ? parsed.value : undefined };
}

function createDoctorContext(ctx: ExtensionCommandContext): DoctorContext {
	const homeDir = os.homedir();
	const agentDir = getAgentDir();
	const cwd = ctx.cwd;
	const projectConfigDir = path.join(cwd, CONFIG_DIR_NAME);
	const trusted = ctx.isProjectTrusted();
	const settings = [
		loadSettingsSource("user", path.join(agentDir, "settings.json"), agentDir),
		loadSettingsSource("project", path.join(projectConfigDir, "settings.json"), projectConfigDir),
	];
	return {
		homeDir,
		agentDir,
		cwd,
		trusted,
		roots: { homeDir, agentDir, projectConfigDir },
		settings,
		activeSettings: settings.filter((source) => source.scope === "user" || trusted),
	};
}

function piPackageJson(): Record<string, unknown> | undefined {
	const manifest = readJson(path.join(getPackageDir(), "package.json"));
	return manifest && typeof manifest === "object" ? (manifest as Record<string, unknown>) : undefined;
}

async function fetchLatestVersion(packageName: string): Promise<LatestVersion> {
	if (process.env.PI_OFFLINE) return { kind: "offline" };
	try {
		const response = await fetch(`https://registry.npmjs.org/${packageName.replace("/", "%2F")}/latest`, {
			signal: AbortSignal.timeout(NPM_LATEST_TIMEOUT_MS),
			headers: { accept: "application/json" },
		});
		if (!response.ok) return { kind: "failed", reason: `HTTP ${response.status}` };
		const body = (await response.json()) as { version?: unknown };
		return typeof body.version === "string" ? { kind: "found", version: body.version } : { kind: "failed", reason: "no version in response" };
	} catch (err) {
		return { kind: "failed", reason: err instanceof Error ? err.message : String(err) };
	}
}

async function gatherBinary(pi: ExtensionAPI, dc: DoctorContext, name: string): Promise<BinaryFacts> {
	let binaryPath = findOnPath(name, dc.homeDir);
	let piManaged = false;
	if (!binaryPath && (name === "rg" || name === "fd")) {
		const managed = path.join(dc.agentDir, "bin", name);
		if (isExecutable(managed)) {
			binaryPath = managed;
			piManaged = true;
		}
	}
	if (!binaryPath) return { name };
	const result = await pi.exec(binaryPath, ["--version"], { timeout: BINARY_VERSION_TIMEOUT_MS });
	const firstLine = `${result.stdout}\n${result.stderr}`.split("\n").find((line) => line.trim())?.trim();
	return { name, path: binaryPath, version: result.code === 0 ? firstLine : undefined, piManaged };
}

function packageEntries(dc: DoctorContext): { source: string; scope: SettingsScope; filter?: Record<string, unknown> }[] {
	const entries: { source: string; scope: SettingsScope; filter?: Record<string, unknown> }[] = [];
	for (const settings of dc.activeSettings) {
		const list = settings.value?.packages;
		if (!Array.isArray(list)) continue;
		for (const item of list) {
			if (typeof item === "string") entries.push({ source: item, scope: settings.scope });
			else if (item && typeof item === "object" && typeof (item as { source?: unknown }).source === "string") {
				entries.push({ source: (item as { source: string }).source, scope: settings.scope, filter: item as Record<string, unknown> });
			}
		}
	}
	return entries;
}

function gatherPackages(dc: DoctorContext): (ConfiguredPackageFacts & { filter?: Record<string, unknown>; manifest?: unknown })[] {
	return packageEntries(dc).map(({ source, scope, filter }) => {
		const parsed = parsePackageSource(source);
		const installPath = packageInstallPath(parsed, scope, dc.roots);
		const exists = existsSync(installPath);
		const manifest = exists ? readJson(path.join(installPath, "package.json")) : undefined;
		const manifestName = manifest && typeof manifest === "object" ? (manifest as { name?: unknown }).name : undefined;
		const bundled = bundledPackageNames(manifest, (dir) => {
			const child = readJson(path.join(installPath, "packages", dir, "package.json"));
			const name = child && typeof child === "object" ? (child as { name?: unknown }).name : undefined;
			return typeof name === "string" ? name : undefined;
		});
		return {
			source,
			scope,
			parsed,
			installPath,
			exists,
			manifestName: typeof manifestName === "string" ? manifestName : undefined,
			bundledPackageNames: bundled,
			filter,
			manifest,
		};
	});
}

/** `.agents/skills` from cwd up to the repository root (or home / filesystem root). */
function projectAgentsSkillDirs(dc: DoctorContext): string[] {
	const dirs: string[] = [];
	let dir = path.resolve(dc.cwd);
	while (true) {
		dirs.push(path.join(dir, ".agents", "skills"));
		if (existsSync(path.join(dir, ".git")) || dir === dc.homeDir) break;
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return dirs;
}

function gatherSkillRoots(dc: DoctorContext): { roots: string[]; exclusions: SkillExclusion[] } {
	const roots = [path.join(dc.agentDir, "skills"), path.join(dc.homeDir, ".agents", "skills")];
	if (dc.trusted) roots.push(path.join(dc.roots.projectConfigDir, "skills"), ...projectAgentsSkillDirs(dc));
	const exclusions: SkillExclusion[] = [];
	for (const settings of dc.activeSettings) {
		for (const entry of stringArray(settings.value?.skills)) {
			if (entry.startsWith("!")) continue;
			const isExclusion = entry.startsWith("-");
			const raw = entry.startsWith("-") || entry.startsWith("+") ? entry.slice(1) : entry;
			const resolvedPath = path.resolve(settings.baseDir, expandHome(raw, dc.homeDir));
			if (isExclusion) exclusions.push({ entry, scope: settings.scope, resolvedPath, exists: existsSync(resolvedPath) });
			else if (!raw.includes("*")) roots.push(resolvedPath);
		}
	}
	for (const pkg of gatherPackages(dc)) {
		if (!pkg.exists || (pkg.filter && "skills" in pkg.filter)) continue;
		const pi = pkg.manifest && typeof pkg.manifest === "object" ? (pkg.manifest as { pi?: { skills?: unknown } }).pi : undefined;
		const declared = pi ? stringArray(pi.skills) : ["skills"];
		for (const entry of declared) {
			if (entry.includes("*") || entry.startsWith("!") || entry.startsWith("-")) continue;
			roots.push(path.resolve(pkg.installPath, entry.replace(/^\+/, "")));
		}
	}
	return { roots, exclusions };
}

function gatherSkills(ctx: ExtensionCommandContext, dc: DoctorContext) {
	const { roots, exclusions } = gatherSkillRoots(dc);
	const seenRoots = new Set<string>();
	const candidates: SkillCandidate[] = [];
	const diagnostics: SkillDiagnostic[] = [];
	const seenDiagnostics = new Set<string>();
	for (const root of roots) {
		if (!existsSync(root) || !statSync(root).isDirectory()) continue;
		const key = safeRealpath(root);
		if (seenRoots.has(key)) continue;
		seenRoots.add(key);
		const result = loadSkillsFromDir({ dir: root, source: "doctor" });
		for (const skill of result.skills) candidates.push({ name: skill.name, filePath: skill.filePath, realPath: safeRealpath(skill.filePath) });
		for (const diagnostic of result.diagnostics) {
			if (diagnostic.type === "collision") continue;
			if (diagnostic.path && isExcludedSkill(diagnostic.path, exclusions)) continue;
			const id = `${diagnostic.path ? safeRealpath(diagnostic.path) : ""}\0${diagnostic.message}`;
			if (seenDiagnostics.has(id)) continue;
			seenDiagnostics.add(id);
			diagnostics.push({ message: diagnostic.message, path: diagnostic.path });
		}
	}
	const loaded = (ctx.getSystemPromptOptions().skills ?? []).map((skill) => ({ name: skill.name, filePath: skill.filePath }));
	return { loaded, candidates, diagnostics, exclusions };
}

function readMcpServers(file: string, fileErrors: { path: string; reason: string }[]): Record<string, unknown> | undefined {
	const text = readText(file);
	if (text === undefined) return undefined;
	try {
		const value = JSON.parse(text.replace(/^\uFEFF/, "")) as { mcpServers?: unknown };
		const servers = value?.mcpServers;
		return servers && typeof servers === "object" ? (servers as Record<string, unknown>) : {};
	} catch (err) {
		fileErrors.push({ path: file, reason: err instanceof Error ? err.message : String(err) });
		return undefined;
	}
}

function isBuiltinMcpDisabled(dc: DoctorContext): boolean {
	let disabled = false;
	for (const settings of dc.activeSettings) {
		for (const entry of stringArray(settings.value?.extensions)) {
			if (entry === "-builtin:mcp") disabled = true;
			if (entry === "+builtin:mcp") disabled = false;
		}
	}
	return disabled;
}

/** Servers connect in the background at startup; give pending ones a moment before reporting them. */
async function waitForMcpTools(pi: ExtensionAPI, servers: readonly McpServerFacts[]): Promise<string[]> {
	const started = Date.now();
	while (true) {
		const toolNames = pi.getAllTools().map((tool) => tool.name);
		const pending = servers.some(
			(server) => server.enabled && server.transport !== "invalid" && server.commandFound !== false && !toolNames.some((name) => name.startsWith(mcpToolPrefix(server.name))),
		);
		if (!pending || Date.now() - started >= MCP_CONNECT_WAIT_MS) return toolNames;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
}

async function gatherMcp(pi: ExtensionAPI, dc: DoctorContext) {
	const fileErrors: { path: string; reason: string }[] = [];
	const user = readMcpServers(path.join(dc.agentDir, "mcp.json"), fileErrors) ?? {};
	const project = dc.trusted ? readMcpServers(path.join(dc.roots.projectConfigDir, "mcp.json"), fileErrors) : undefined;
	const servers: McpServerFacts[] = mergeMcpServers(user, project);
	const fileKeys = new Set(servers.map((server) => mcpServerKey(server.name)));
	for (const registered of pi.getMcpServers()) {
		if (fileKeys.has(mcpServerKey(registered.name))) continue;
		servers.push(describeMcpEntry(registered.name, registered.config, "extension"));
	}
	for (const server of servers) {
		if (server.transport === "stdio" && server.command) server.commandFound = findOnPath(server.command, dc.homeDir) !== undefined;
	}
	const mcpCommand = pi.getCommands().find((command) => command.name === "mcp" && command.source === "extension");
	return {
		servers,
		fileErrors,
		toolNames: mcpCommand ? await waitForMcpTools(pi, servers) : [],
		builtinDisabled: isBuiltinMcpDisabled(dc),
		mcpCommandSource: mcpCommand?.sourceInfo.source,
	};
}

function gatherModels(pi: ExtensionAPI, ctx: ExtensionCommandContext) {
	const settings = pi.getSettings();
	const registry = ctx.modelRegistry;
	return {
		defaultProvider: settings.defaultProvider,
		defaultModel: settings.defaultModel,
		enabledModels: settings.enabledModels,
		models: registry.getAll().map((model) => ({ provider: model.provider, id: model.id, hasAuth: registry.hasConfiguredAuth(model) })),
		registryError: registry.getError(),
	};
}

export function buildChecks(pi: ExtensionAPI, ctx: ExtensionCommandContext): CheckDefinition[] {
	let doctorContext: DoctorContext | undefined;
	const dc = () => (doctorContext ??= createDoctorContext(ctx));
	const settingsSchema = () => readSchemaKeys(readJson(path.join(getPackageDir(), "schemas", "settings.schema.json")));

	return [
		{
			id: "pi-version",
			group: "Install",
			title: "Pi version",
			timeoutMs: NPM_LATEST_TIMEOUT_MS + 1_000,
			run: async () => {
				const name = piPackageJson()?.name;
				const packageName = typeof name === "string" ? name : "@earendil-works/pi-coding-agent";
				return checkPiVersion(VERSION, await fetchLatestVersion(packageName), packageName);
			},
		},
		{
			id: "node-version",
			group: "Install",
			title: "Runtime",
			run: () => {
				const engines = piPackageJson()?.engines as { node?: unknown } | undefined;
				return checkNodeVersion({
					nodeVersion: process.versions.node,
					bunVersion: process.versions.bun,
					enginesNode: typeof engines?.node === "string" ? engines.node : undefined,
				});
			},
		},
		{
			id: "binaries",
			group: "Install",
			title: "Binaries",
			run: async () => checkBinaries(await Promise.all(COMMON_BINARIES.map((name) => gatherBinary(pi, dc(), name)))),
		},
		{
			id: "settings-user",
			group: "Settings",
			title: "Global settings",
			run: () => {
				const source = dc().settings[0]!;
				return checkSettingsFile({ scope: "user", path: source.path, text: source.text }, settingsSchema());
			},
		},
		{
			id: "settings-project",
			group: "Settings",
			title: "Project settings",
			run: () => {
				const source = dc().settings[1]!;
				return checkSettingsFile({ scope: "project", path: source.path, text: source.text }, settingsSchema());
			},
		},
		{
			id: "project-trust",
			group: "Settings",
			title: "Project trust",
			run: () => checkTrust({ cwd: ctx.cwd, trusted: ctx.isProjectTrusted(), needsTrust: hasTrustRequiringProjectResources(ctx.cwd) }),
		},
		{
			id: "packages",
			group: "Extensions",
			title: "Packages",
			run: () => checkPackages(gatherPackages(dc())),
		},
		{
			id: "commands",
			group: "Extensions",
			title: "Commands",
			run: () =>
				checkDuplicateCommands(
					pi.getCommands().map((command) => ({ name: command.name, origin: command.sourceInfo.source })),
				),
		},
		{
			id: "tools",
			group: "Extensions",
			title: "Tools",
			run: () =>
				checkToolCollisions(
					pi.getAllTools().map((tool) => ({ name: tool.name, source: tool.sourceInfo.source })),
					BUILTIN_TOOL_NAMES,
				),
		},
		{ id: "skills", group: "Skills", title: "Skills", run: () => checkSkills(gatherSkills(ctx, dc())) },
		{ id: "mcp", group: "MCP", title: "MCP", timeoutMs: MCP_CONNECT_WAIT_MS + 2_000, run: async () => checkMcpServers(await gatherMcp(pi, dc())) },
		{ id: "models", group: "Models", title: "Models", run: () => checkModels(gatherModels(pi, ctx)) },
		{
			id: "context",
			group: "Context",
			title: "Context",
			run: () =>
				checkContext({
					contextFiles: (ctx.getSystemPromptOptions().contextFiles ?? []).map((file) => ({ path: file.path, chars: file.content.length })),
					systemPromptChars: ctx.getSystemPrompt().length,
					contextWindow: ctx.model?.contextWindow,
				}),
		},
		{ id: "suggestions", group: "Suggestions", title: "Package", run: () => checkSuggestions(gatherPackages(dc())) },
	];
}
