// @geraldi/pi-memory: tiered observational memory with a dream cycle.
//
//   in session      raw entries -> observations -> reflections   (observational/, compaction)
//   across sessions T0 buffer -> T1 provisional -> T2 permanent  (sleep/, dream + promote)
//
// The bridge sends selected observations and all reflections into the T0 buffer, so the
// dream pass learns from the same notes that keep the current session small.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import observationalMemory from "../observational/src/index.js";
import sleep from "../sleep/extension/index.ts";
import { createSleepBridge } from "./bridge.js";
import { registerNightly } from "./nightly.js";
import { nodeSleep } from "./sleep/host.js";
import { memoryDisabled, resolveSleepRoot, runtimePath } from "./sleep/settings.js";
import { registerMemorySearch } from "./search.js";
import { registerT2Context } from "./t2.js";

export default function piMemory(pi: ExtensionAPI) {
	// A nested `pi -p` started by the dream pass must not load memory again.
	if (memoryDisabled()) return;
	sleep(pi, { ...nodeSleep, repo: resolveSleepRoot(), cliPath: runtimePath("sleepctl") });
	registerT2Context(pi);
	registerNightly(pi);
	registerMemorySearch(pi);
	const bridge = createSleepBridge(pi);
	observationalMemory(bridge.wrap(pi));
}
