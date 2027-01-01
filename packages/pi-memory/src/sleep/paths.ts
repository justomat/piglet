import { resolveSleepRoot } from "./settings.js";

export { resolveSleepRoot, runtimePath } from "./settings.js";

/** SLEEP_REPO as it was when this module loaded. New code calls resolveSleepRoot(env). */
export const sleepRoot = resolveSleepRoot();
