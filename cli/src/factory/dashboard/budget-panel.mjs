// The Factory dashboard's "Today against the Daily cap" panel (#719), pure. The numbers are
// `budgetOf()`'s own (the sweep calls the same function): what spent and held are, and what each
// finished run was charged (`budgetOf().finished`) and each running Stage holds (`heldBy`). Nothing
// here decides what a run costs the cap or parses a Claim or a release again. The one thing this
// file adds is the sweep's answer to "may a new Claim start": `admissionOf()` in `sweep-core.mjs`,
// the same pure function `admit()` calls, so the rule and the wording of a wait live there only.
// The Estimated cost is worked out here from the Price list and never flows back: nothing above
// reads it, so money cannot start, hold or stop a Stage.

import { stageSpendsTokens, TOKEN_STAGES } from "../limits/limits.mjs";
import { priceListAge, priceOf, SHIPPED_PRICE_LIST, withOverrides } from "../prices/prices.mjs";
import { admissionOf, budgetOf } from "../sweep/sweep-core.mjs";
import { typicalUseOf } from "./typical-use.mjs";

/**
 * What the sweep would answer for a new Claim of each Stage: it starts, or why it waits. The
 * answer is `admissionOf()`'s, per Stage; the wait wording is the sweep's, not restated here.
 * @param {import("../sweep/sweep-core.mjs").Budget} budget
 */
export function answerOf(budget) {
  if (budget.blocked) {
    // A blocked budget answers the same for every Stage: any Stage borrows the verdict.
    const { kind, reason } = admissionOf(budget, "plan");
    return { canStart: false, kind, reason, stages: [] };
  }
  // No issue number: a new task's build holds the largest Task size's cap, as the sweep's does
  // for a plan it cannot read.
  const stages = TOKEN_STAGES.map((stage) => {
    const { fits, kind, own, reason } = admissionOf(budget, stage);
    return { stage, own, fits, kind, reason };
  });
  const canStart = stages.some((s) => s.fits);
  return {
    canStart,
    kind: canStart ? "fits" : stages.find((s) => !s.fits).kind,
    reason: canStart ? null : (stages.find((s) => !s.fits)?.reason ?? null),
    stages,
  };
}

/** The Token split's kinds, in the order the ledger shows them. */
export const SPLIT_KINDS = Object.freeze(["input", "cacheWrite", "cacheRead", "output"]);

/**
 * One finished run as a ledger row. `total` is what the Daily cap charged it, never the split's
 * sum; `split` is set only for a split that adds up to the total. `note` is why a row has no split
 * or a total that is not its own (docs/factory/dashboard.md lists them).
 */
function runRowOf(run, titles, list) {
  const noAgent = !stageSpendsTokens(run.stage);
  const note =
    run.claim === null
      ? "no-release"
      : noAgent
        ? "no-agent"
        : run.tokens === "unknown"
          ? "no-total"
          : run.usage === null
            ? "no-split"
            : run.usage.reliable
              ? null
              : "unreliable";
  return {
    issue: run.issue,
    title: titles.get(run.issue) ?? null,
    stage: run.stage,
    endedAt: run.endedAt,
    status: run.claim === null ? "no release" : run.outcome,
    total: run.charged,
    note,
    model: run.usage?.model ?? null,
    credential: run.usage?.credential ?? null,
    split: run.usage?.reliable ? run.usage.split : null,
    // Only a split that adds up is priced; every other row has no figure to show.
    cost: run.usage?.reliable
      ? priceOf({
          split: run.usage.split,
          model: run.usage.model,
          credential: run.usage.credential,
          list,
        })
      : null,
  };
}

/**
 * The section's per-run caps beside typical use, once for both engines: the caps are the factory
 * config's and the runs are the Analytics reader's 30 days. `unread` says why there are no runs.
 */
function typicalOf({ analytics, config, dailyTokens: cap }) {
  const found = analytics?.typical;
  if (!found) {
    // The warning needs the caps and the Daily cap only, so it shows without the runs.
    const { warning, dailyTokens } = typicalUseOf({
      runs: [],
      limits: config?.budget?.limits,
      dailyTokens: cap,
    });
    return {
      status: "unread",
      warning,
      dailyTokens,
      reason: !analytics
        ? "the report has not been read"
        : (analytics.error ?? "the report has not been read yet"),
    };
  }
  return {
    status: "ok",
    days: found.days,
    stale: Boolean(analytics.error),
    ...typicalUseOf({ runs: found.runs, limits: config?.budget?.limits, dailyTokens: cap }),
  };
}

/**
 * @param {{ read: object, config?: object, engines: { name: string, identity: string }[], now: number }} input
 * @returns {{ status: "none", priceList: object } | { status: "ok", engines: object[], priceList: object }}
 */
export function budgetPanelOf({
  read,
  config,
  engines,
  now,
  priceList = SHIPPED_PRICE_LIST,
  analytics,
}) {
  const list = withOverrides(priceList, config?.prices);
  const age = priceListAge({ list: priceList, now });
  const titles = new Map((read.issues ?? []).map((i) => [i.number, i.title ?? null]));
  const out = [];
  for (const engine of engines) {
    const budget = budgetOf({ read, config, engine, now });
    if (!budget) return { status: "none", priceList: age };
    const running = [];
    for (const [issue, stages] of budget.heldBy ?? []) {
      for (const [stage, held] of stages) {
        if (held > 0) running.push({ issue, title: titles.get(issue) ?? null, stage, held });
      }
    }
    running.sort((a, b) => a.issue - b.issue || a.stage.localeCompare(b.stage));
    // Newest first; a run with no release comment has no end time and goes last.
    const runs = (budget.finished ?? [])
      .map((run) => runRowOf(run, titles, list))
      .sort((a, b) => Date.parse(b.endedAt ?? 0) - Date.parse(a.endedAt ?? 0) || a.issue - b.issue);
    const kinds = Object.fromEntries(
      SPLIT_KINDS.map((k) => [k, runs.reduce((sum, r) => sum + (r.split?.[k] ?? 0), 0)]),
    );
    const readable = !budget.blocked;
    const estimates = runs.filter((r) => r.cost?.kind === "estimate");
    const estimate = {
      usd: estimates.reduce((sum, r) => sum + r.cost.usd, 0),
      priced: estimates.length,
      notBilled: runs.filter((r) => r.cost?.kind === "not-billed").length,
      // Finished runs with no figure: no price, or no credential kind. Not counted in `usd`.
      unpriced: runs.filter((r) => r.cost?.kind === "no-price").length,
      stale: age.stale,
    };
    out.push({
      engine: engine.name,
      cap: Number.isFinite(budget.cap) ? budget.cap : null,
      source: budget.source ?? null,
      blocked: budget.blocked,
      // A cap or a spend that could not be read is a message, never a zero.
      spent: readable ? budget.spent : null,
      reserved: readable ? budget.reservedTotal : null,
      free: readable ? Math.max(budget.cap - budget.spent - budget.reservedTotal, 0) : null,
      // What spent has beyond the kinds of the split runs: runs with no split, charged at their
      // total or at their Stage's cap. The kinds and this add up to `spent`.
      kinds: readable ? kinds : null,
      noSplit: readable ? budget.spent - SPLIT_KINDS.reduce((sum, k) => sum + kinds[k], 0) : null,
      estimate: readable ? estimate : null,
      runs: readable ? runs : [],
      running: readable ? running : [],
      answer: answerOf(budget),
    });
  }
  // Both engines read one config and one variable, so their caps are the same: the first stands.
  const dailyTokens = out.find((e) => e.cap !== null)?.cap ?? null;
  return out.length
    ? {
        status: "ok",
        engines: out,
        priceList: age,
        typical: typicalOf({ analytics, config, dailyTokens }),
      }
    : { status: "none", priceList: age };
}
