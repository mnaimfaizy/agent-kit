// The merge gate's decision core: a pure function from the facts read for one
// `ready-to-merge` task's exact head to one decision. It does no IO. A fact the
// shell could not read arrives as `null` or `undefined`, and an unreadable fact
// holds: the gate fails closed. Contract suite:
// scripts/factory-gate-core.static.test.mjs over scripts/fixtures/factory/gate/.
//
// See ADR 0035.

import { checkAllowedPaths } from "../checks/allowed-paths.mjs";
import { QA_CONTEXT } from "../checks/qa.mjs";
import { REVIEW_CONTEXT } from "../checks/review.mjs";
import { SECURITY_CONTEXT } from "../checks/security.mjs";
import { engineStageCheck } from "../checks/stage-check.mjs";
import { unmetEvidence } from "../../pull-request/refresh.mjs";
import { parseRiskRules, riskTier } from "../plan/risk.mjs";
import { guardedTouched } from "./guarded.mjs";

/**
 * The newest check of `name` among a head's checks. A re-run adds a check of the same name, so the
 * first one found may be an older failure that a newer success has replaced: the one with the
 * latest `at` stands (a check with a time beats one without), and where both lack it or tie the later one in the list does.
 */
export function newestCheck(checks, name) {
  let best;
  for (const check of checks) {
    if (check.name !== name) continue;
    if (best === undefined) best = check;
    else if (Number.isNaN(Date.parse(check.at)))
      best = Number.isNaN(Date.parse(best.at)) ? check : best;
    else if (!(Date.parse(best.at) > Date.parse(check.at))) best = check;
  }
  return best;
}

export const MERGE_MODES = Object.freeze(["off", "shadow", "on"]);
export const RISK_TIERS = Object.freeze(["low", "medium", "high"]);
export const DEFAULT_AUTO_TIERS = Object.freeze(["low"]);

/**
 * The mode the gate acts in. `off` and `shadow` are themselves. `on` needs the trip
 * fact: `none` (no trip on the control issue and none in the evidence), or `cleared`
 * with the shadow bar met again counted from the trip. A trip that stands, a cleared
 * one whose bar is not met, and a trip that could not be read all act as `shadow`.
 * @param {string | null | undefined} mode
 * @param {{ state: string, barMet?: boolean | null } | null | undefined} trip
 * @returns {{ mode: string | null | undefined, why: string | null }}
 */
export function gateMode(mode, trip) {
  if (mode !== "on") return { mode, why: null };
  if (!trip || !["none", "tripped", "cleared"].includes(trip.state)) {
    return { mode: "shadow", why: "trip unreadable" };
  }
  if (trip.state === "none") return { mode: "on", why: null };
  if (trip.state === "tripped") return { mode: "shadow", why: "tripped" };
  if (trip.barMet === true) return { mode: "on", why: null };
  return {
    mode: "shadow",
    why: trip.barMet === false ? "shadow bar not met since the trip" : "shadow bar unreadable",
  };
}

const tierRank = (tier) => RISK_TIERS.indexOf(tier);
const known = (v) => v !== null && v !== undefined;

/** The tiers the gate may merge: `high` is never one, whatever the config says. */
export const autoTiersOf = (tiers) =>
  Array.isArray(tiers)
    ? tiers.filter((t) => t === "low" || t === "medium")
    : [...DEFAULT_AUTO_TIERS];

/**
 * A Stage check's description with one trailing ` (carried from <sha7>)` removed,
 * and only when that sha7 is the head the gate itself updated from (ADR 0035).
 * Any other suffix is left on, so the description then matches nothing.
 */
export function stripCarried(description, carriedFrom) {
  const m = /^(.*) \(carried from ([0-9a-f]{7})\)$/.exec(String(description));
  if (!m) return String(description);
  return carriedFrom && carriedFrom.startsWith(m[2]) && /^[0-9a-f]{40}$/.test(carriedFrom)
    ? m[1]
    : String(description);
}

/**
 * The Risk tier: the highest of the plan's, the risk rules on the final diff (the
 * rules file as the base branch has it) and a person's `risk:<tier>` label. A
 * missing or unreadable rules file, or a plan that cannot be read, is `high`.
 */
export function gateTier({ plan, rulesText, files, lines, labels = [] }) {
  const reasons = [];
  if (!plan || !RISK_TIERS.includes(plan.risk))
    return { tier: "high", reasons: ["plan unreadable"] };
  let tier = plan.risk;
  const raise = (to, why) => {
    if (tierRank(to) > tierRank(tier)) tier = to;
    if (tierRank(to) >= tierRank(plan.risk) && why) reasons.push(why);
  };
  const ruled = riskTier({
    planner: plan.risk,
    parsed: parseRiskRules(rulesText),
    // The final diff's real paths, or the plan's Allowed paths when it was not read.
    allowedPaths: known(files) ? files : (plan.allowed_paths ?? []),
    // The plan's Task size, or `l` when the real diff is over 400 lines (the gate measures it).
    size: known(lines) && lines > 400 ? "l" : plan.size,
    labels,
  });
  raise(ruled.risk, ruled.raisedBy.length ? `rules ${ruled.raisedBy.join(", ")}` : null);
  for (const t of RISK_TIERS) if (labels.includes(`risk:${t}`)) raise(t, `label risk:${t}`);
  if (!known(files)) raise("high", "diff unreadable");
  // Guarded paths are always `high` (spec #500), whatever the rules file says.
  else if (guardedTouched(files).length) raise("high", "Guarded path");
  if (!known(lines)) raise("high", "diff size unreadable");
  return { tier, reasons };
}

/**
 * What the pull request itself says holds a merge: a draft, work that is not
 * complete, text written for another head, required evidence not met on this
 * head, and a Risk tier above the one the text records. An unreadable draft
 * flag or text holds too. Every one is a person's call, on either engine.
 * `carriedFrom` is the head the gate updated the branch from: text written for
 * it still stands, because the update brought in none of the pull request's files.
 * @param {{ draft: boolean | null | undefined, text: object | null | undefined, head: string, carriedFrom: string | null, tier: string }} input
 * @returns {string[]}
 */
export function pullTextHolds({ draft, text, head, carriedFrom, tier }) {
  const reasons = [];
  if (draft === true) reasons.push("draft pull request");
  else if (!known(draft)) reasons.push("draft state unreadable");
  if (!text) {
    reasons.push("pull request text unreadable: no agent-kit state line");
    return reasons;
  }
  const stale = text.head !== head && !(carriedFrom && text.head === carriedFrom);
  if (stale) reasons.push(`pull request text is for ${text.head.slice(0, 7)}, not this head`);
  if (text.outcome !== "complete") reasons.push(`${text.outcome} work: a person decides`);
  const unmet = unmetEvidence({
    required: text.required,
    records: text.records,
    head: stale ? head : text.head,
  });
  if (unmet.length) {
    reasons.push(
      `required evidence not met: ${unmet.map((u) => `${u.kind} (${u.why})`).join(", ")}`,
    );
  }
  if (text.risk === "unknown") reasons.push("Merge risk was not assessed");
  else if (tierRank(tier) > tierRank(text.risk))
    reasons.push(`risk rose to ${tier} since the text was written`);
  else if (text.risk === "high" && tier !== "high")
    reasons.push("risk high in the pull request text");
  return reasons;
}

// Decisions:
//   { decision: "merge", head }        every fact holds (acted on only in `on`: the sweep dispatches factory-merge)
//   { decision: "update" }             only the branch being behind stands in the way
//   { decision: "resolve" }            the head conflicts with the base, and nothing a Conflict
//                                      resolution can't change stands in the way: not a pause, the
//                                      Kill switch, a red base or the diff's paths. The mode, the
//                                      Risk tier, the review and the head's CI never block it
//   { decision: "hold", reasons }      at least one fact fails or is unreadable
//   { decision: "back-to-checking" }   the head has no passing QA and security checks: it moved
//   { decision: "merged" }             a person merged the pull request
// Every decision also carries `tier` and `tierReasons`, and `mode`: the mode the
// gate acted in, which is `shadow` for a configured `on` while the gate is tripped
// (a revert or regression of one of its merges), or has left the trip by a cleared
// marker but not yet met the shadow bar again, or cannot read the trip.
// A hold or a merge carries `tierOnly` when the Risk tier is the only thing in the way.

/**
 * @param {{
 *   mode: string | null | undefined,
 *   trip?: { state: "none" | "tripped" | "cleared", barMet?: boolean | null } | null,
 *   autoTiers?: string[] | null,
 *   killSwitch?: string,
 *   paused?: boolean,
 *   mergeTaken?: boolean,
 *   pull: { state: string, head: string } | null | undefined,
 *   draft: boolean | null | undefined,
 *   text: { head: string, outcome: string, risk: string, required: string[], records: object[] } | null | undefined,
 *   isEngine: (login: string) => boolean,
 *   statuses: object[] | null | undefined,
 *   carriedFrom?: string | null,
 *   plan: { risk: string, allowed_paths: string[], size?: string } | null | undefined,
 *   rulesText: string | null | undefined,
 *   labels?: string[],
 *   files: string[] | null | undefined,
 *   lines: number | null | undefined,
 *   required: string[] | null | undefined,
 *   headChecks: Array<{ name: string, state: string }> | null | undefined,
 *   baseGreen: boolean | null | undefined,
 *   behind: boolean | null | undefined,
 *   conflict: boolean | null | undefined,
 *   resolves?: boolean,
 * }} facts
 * `resolves` is false on an engine that runs no resolve Stage: a conflict then holds.
 */
export function decideGate(facts) {
  const { pull } = facts;
  const acting = gateMode(facts.mode, facts.trip);
  const mode = acting.mode;
  const labels = facts.labels ?? [];
  const { tier, reasons: tierReasons } = gateTier({
    plan: facts.plan,
    rulesText: facts.rulesText,
    files: facts.files,
    lines: facts.lines,
    labels,
  });
  // The text records what the diff and the rules give, not the plan's estimate or a person's label.
  const diffTier = facts.plan
    ? gateTier({
        plan: { ...facts.plan, risk: "low" },
        rulesText: facts.rulesText,
        files: facts.files,
        lines: facts.lines,
      }).tier
    : tier;
  const base = { tier, tierReasons, mode, ...(acting.why ? { tripped: acting.why } : {}) };
  if (pull?.state === "MERGED") return { ...base, decision: "merged" };
  const hold = (reasons) => ({ ...base, decision: "hold", reasons });
  if (!pull || pull.state !== "OPEN" || !/^[0-9a-f]{40}$/.test(pull.head ?? "")) {
    return hold(["pull request unreadable"]);
  }
  const head = pull.head;
  if (!known(facts.statuses)) return hold(["Stage checks unreadable"]);

  // The three Stage checks, by creator. A head with none that passes has moved.
  const review = engineStageCheck(facts.statuses, REVIEW_CONTEXT, facts.isEngine);
  const qa = engineStageCheck(facts.statuses, QA_CONTEXT, facts.isEngine);
  const security = engineStageCheck(facts.statuses, SECURITY_CONTEXT, facts.isEngine);
  // QA and security are what take a task out of `checking`, so one that is not a
  // success sends it back there; a review that is not a success only holds (the
  // sweep would otherwise move the task straight out of `checking` again).
  if (qa?.state !== "success" || security?.state !== "success") {
    return { ...base, decision: "back-to-checking" };
  }

  const reasons = [];
  if (review?.state !== "success") reasons.push("review not passed");
  const carriedFrom = facts.carriedFrom ?? null;
  const qaText = stripCarried(qa.description, carriedFrom);
  if (qaText !== "passed") {
    const held = /^passed; held ([0-9]+)$/.exec(qaText);
    reasons.push(held ? `qa held ${held[1]}` : "qa not exactly passed");
  }
  if (stripCarried(security.description, carriedFrom) !== "passed") {
    reasons.push("security not passed");
  }

  reasons.push(
    ...pullTextHolds({
      draft: facts.draft,
      text: facts.text,
      head,
      carriedFrom,
      tier: diffTier,
    }),
  );

  if (!known(facts.required)) reasons.push("required CI unreadable");
  else if (facts.required.length === 0) reasons.push("no required CI in the ruleset");
  else if (!known(facts.headChecks)) reasons.push("CI on the head unreadable");
  else {
    const bad = facts.required.filter(
      (name) => newestCheck(facts.headChecks, name)?.state !== "success",
    );
    if (bad.length) reasons.push(`required CI not green: ${bad.join(", ")}`);
  }
  // What a Conflict resolution cannot change: these keep a conflicted head held.
  const unresolvable = [];
  const standing = (reason) => {
    reasons.push(reason);
    unresolvable.push(reason);
  };
  if (!known(facts.baseGreen)) standing("base CI unreadable");
  else if (!facts.baseGreen) standing("base not green");

  const changed = facts.files;
  if (known(changed)) {
    const allowed = facts.plan?.allowed_paths;
    if (!Array.isArray(allowed)) standing("Allowed paths unreadable");
    else {
      const outside = checkAllowedPaths({ allowedPaths: allowed, changedPaths: changed }).outside;
      if (outside.length) standing(`outside Allowed paths: ${outside.join(", ")}`);
    }
    const guarded = guardedTouched(changed);
    if (guarded.length) standing(`Guarded path: ${guarded.join(", ")}`);
  } else standing("changed files unreadable");

  if (facts.paused) standing("paused");
  if (facts.killSwitch !== undefined && facts.killSwitch !== "true") standing("Kill switch off");

  const tierBlocks =
    mode !== "off" && !autoTiersOf(facts.autoTiers).includes(tier) ? `tier ${tier}` : null;
  const conflicted = facts.conflict === true;
  const behindReason = conflicted
    ? "conflicts with the base"
    : !known(facts.behind)
      ? "up to date unreadable"
      : facts.behind
        ? !known(facts.conflict)
          ? "conflict unreadable"
          : "behind the base"
        : null;
  const modeReason = !MERGE_MODES.includes(mode)
    ? "mode unreadable"
    : mode === "off"
      ? "mode off"
      : null;

  if (conflicted && unresolvable.length === 0 && facts.resolves !== false) {
    return { ...base, decision: "resolve", head };
  }

  const all = [...reasons, ...[tierBlocks, behindReason, modeReason].filter(Boolean)];
  // Only the branch being behind, with no conflict, is mended by an update.
  if (behindReason === "behind the base" && reasons.length === 0 && !tierBlocks && !modeReason) {
    return { ...base, decision: "update", head };
  }
  if (all.length === 0) {
    if (facts.mergeTaken) return hold(["another merge goes first in this sweep"]);
    return { ...base, decision: "merge", head };
  }
  const tierOnly = tierBlocks !== null && all.length === 1;
  return { ...hold(all), head, ...(tierOnly ? { tierOnly: true } : {}) };
}
