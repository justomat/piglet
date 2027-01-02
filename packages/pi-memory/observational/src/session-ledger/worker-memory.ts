import { observationToSummaryLine, reflectionToSummaryLine } from "./render-summary.js";
import { selectWithinBudget } from "./select-within-budget.js";
import type { Observation, Reflection } from "./types.js";

export type WorkerMemorySlice = {
	reflections: Reflection[];
	observations: Observation[];
	omittedReflections: number;
	omittedObservations: number;
};

/**
 * Bound the prior memory a worker prompt carries. The ledger grows without
 * limit on long sessions; sending all of it with every observer, reflector,
 * or dropper call eventually exceeds the memory model's context window.
 * Observations get at least half the budget, reflections the rest (newest
 * first), and each side reclaims what the other leaves unused.
 *
 * `observationsFrom: "oldest"` serves the dropper, whose job is pruning old
 * observations. A non-positive or non-finite budget returns everything.
 */
export function boundWorkerMemory(
	reflections: Reflection[],
	observations: Observation[],
	maxTokens: number,
	options: { observationsFrom?: "newest" | "oldest" } = {},
): WorkerMemorySlice {
	if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
		return { reflections, observations, omittedReflections: 0, omittedObservations: 0 };
	}
	const from = options.observationsFrom ?? "newest";
	const reserved = selectWithinBudget(observations, observationToSummaryLine, Math.floor(maxTokens / 2), from);
	const keptReflections = selectWithinBudget(reflections, reflectionToSummaryLine, maxTokens - reserved.tokens);
	const keptObservations = selectWithinBudget(observations, observationToSummaryLine, maxTokens - keptReflections.tokens, from);
	return {
		reflections: keptReflections.kept,
		observations: keptObservations.kept,
		omittedReflections: reflections.length - keptReflections.kept.length,
		omittedObservations: observations.length - keptObservations.kept.length,
	};
}
