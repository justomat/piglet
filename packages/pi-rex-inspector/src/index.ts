/**
 * pi-rex-inspector: lets pi-subagents open its inspector in a Rex pane.
 *
 * pi-subagents only ships tmux, Herdr and Ghostty inspectors. This extension registers a Rex
 * inspector through the `pi-subagents:inspector-register:v1` event, so Fleet's Enter/H works in Rex.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createRexInspectorPlugin } from "./plugin.ts";

const INSPECTOR_REGISTER_EVENT = "pi-subagents:inspector-register:v1";

interface Registration {
	dispose(): void;
}
interface RegistrationRequest {
	version: 1;
	plugin: unknown;
	result?: { ok: true; registration: Registration } | { ok: false; error: Error };
}

export default function (pi: ExtensionAPI) {
	let registration: Registration | undefined;

	const register = () => {
		registration?.dispose();
		registration = undefined;
		const request: RegistrationRequest = { version: 1, plugin: createRexInspectorPlugin() };
		pi.events.emit(INSPECTOR_REGISTER_EVENT, request);
		// No result means pi-subagents is not loaded, so there is nothing to register with.
		if (request.result?.ok) registration = request.result.registration;
	};

	pi.on("session_start", register);
	pi.on("session_shutdown", () => {
		registration?.dispose();
		registration = undefined;
	});
}
