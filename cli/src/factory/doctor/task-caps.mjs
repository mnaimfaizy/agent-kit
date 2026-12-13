// The share of the Daily cap that one size-m task's per-run caps take. Each running Stage
// holds its full cap, so a task at half the Daily cap leaves room for about one a day. The
// doctor warning and the dashboard's both read this function, so they never disagree.

import { budgetStageCap } from "../budget/budget.mjs";
import { stageSpendsTokens } from "../limits/limits.mjs";

/** The Stages one size-m task runs, each once: plan, build (size m), review and security. QA holds 0. */
export const TASK_CAP_STAGES = Object.freeze(["plan", "build", "review", "security"]);

/** A task's caps at or over this share of the Daily cap earn the warning. */
export const TASK_CAPS_WARN_SHARE = 0.5;

/**
 * What one size-m task's per-run caps add up to, against the Daily cap.
 * @param {{ limits?: object, dailyTokens?: number | null }} input `limits` is the factory config's `limits`; `dailyTokens` its `budget.daily_tokens`
 * @returns {{ tokens: number, share: number | null, warn: boolean }} `share` is a fraction (1 = the whole cap), null with no Daily cap; `warn` is whether it is at least half
 */
export function taskCapShare({ limits, dailyTokens }) {
  let tokens = 0;
  for (const stage of TASK_CAP_STAGES) {
    if (!stageSpendsTokens(stage)) continue;
    tokens += budgetStageCap({ limits, stage, size: "m" }) ?? 0;
  }
  const capped = Number.isSafeInteger(dailyTokens) && dailyTokens >= 1;
  const share = capped ? tokens / dailyTokens : null;
  return { tokens, share, warn: share !== null && share >= TASK_CAPS_WARN_SHARE };
}
