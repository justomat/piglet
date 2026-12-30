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
import { resolvePython } from "./python.js";
import { registerMemorySearch } from "./search.js";
import { registerT2Context } from "./t2.js";

export default function piMemory(pi: ExtensionAPI) {
	// A nested `pi -p` started by the dream pass must not load memory again.
	if (process.env.SLEEP_LLM_INVOKED === "1") return;
	// Dream model calls go through Pi unless the operator chose another transport.
	process.env.SLEEP_HOST_TRANSPORT ||= "pi";
	// Windows installs usually call it `python`; every Python call reads this.
	process.env.SLEEP_PYTHON ||= resolvePython();

	sleep(pi);
	registerT2Context(pi);
	registerNightly(pi);
	registerMemorySearch(pi);
	const bridge = createSleepBridge(pi);
	observationalMemory(bridge.wrap(pi));
}
