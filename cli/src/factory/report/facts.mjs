// What `factory report` knows of one task, from the tracker's evidence alone
// (ADR 0044). Pure: a task is one issue, as the reads hand it over, and a context
// (who the engine is, who may write, what a Stage's cap is, the clock), and the
// answer is a plain object of facts. A restart is the same issue, so it is the
// same task: nothing here counts queued periods.
//
// An issue, as the report reads it (a superset of the sweep's read, so a sweep
// fixture's issue is a valid, if bare, one):
//
//   { number, state, closedAt, labels: [name],
//     comments: [{ id, author, body, createdAt, editedAt? }],
//     events:   [{ type: "labeled" | "unlabeled", label, actor, createdAt }],
//     refs:     [reference],          // things that mention this issue
//     pulls:    [{ number, state, merged, mergedAt, mergedBy, branch, head,
//                  comments: [...], statuses: [{ head, context, state, creator }],
//                  refs: [reference] }] }
//   reference = { kind: "pull" | "issue", number, title, body, merged, mergedAt, createdAt, labels }

import { parseReleaseComment } from "../claims/release.mjs";
import { checkPlanHeader } from "../checks/plan-header.mjs";
import { parseGateComment } from "../gate/comment.mjs";
import { latestPlan } from "../plan/comment.mjs";
import { parseClaim, parseConflictNote } from "../sweep/markers.mjs";
import { successfulResolutions } from "../sweep/resolve-notes.mjs";

export const TIERS = Object.freeze(["low", "medium", "high"]);
/** A task that never had a valid plan has no Risk tier. */
export const UNPLANNED = "unplanned";
export const REVERT_DAYS = 7;
export const DAY = 86_400_000;
/** An ISO time without fractions, from milliseconds. */
export const isoOf = (t) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const STAGE_CHECKS = Object.freeze(["factory/review", "factory/qa", "factory/security"]);

/** A login without its `[bot]` suffix, lower case: how the sweep compares authors. */
export const bare = (login) =>
  String(login ?? "")
    .toLowerCase()
    .replace(/\[bot\]$/, "");

const ms = (iso) => (iso ? Date.parse(iso) : Number.NaN);
const higher = (a, b) => (TIERS.indexOf(b) > TIERS.indexOf(a) ? b : a);

/**
 * The engine's gate comment on a pull request, read as data: the newest comment of
 * the engine's that holds a readable marker.
 * @returns {{ head: string, tier: string | null, kind: string, tierOnly: string | null, mergedAt: string | null, createdAt: string } | null}
 */
export function gateOf(pull, isEngine) {
  const mine = (pull.comments ?? []).filter((c) => isEngine(c.author) && parseGateComment(c.body));
  const comment = mine.at(-1);
  if (!comment) return null;
  const marker = parseGateComment(comment.body);
  const body = String(comment.body);
  const tier = /^Risk tier: (low|medium|high)\b/m.exec(body)?.[1] ?? null;
  const merged = /\bmerged at `([0-9a-f]{7,40})`/.exec(body)?.[1] ?? null;
  const tierOnly = /^Held: tier (low|medium|high) only \(would merge at `[0-9a-f]{40}`\)/m.exec(
    body,
  )?.[1];
  let kind = "hold";
  if (merged) kind = "merged";
  else if (tierOnly) kind = "tier-only-hold";
  else if (/^Would merge at `[0-9a-f]{40}`/m.test(body)) kind = "would-merge";
  return {
    head: marker.head,
    tier,
    kind,
    tierOnly: tierOnly ?? null,
    mergedAt: merged,
    createdAt: comment.createdAt,
  };
}

/** `gate` when the engine's gate comment says it merged this pull request's head, else `person`. */
function mergePathOf(pull, gate) {
  const sha = gate?.kind === "merged" ? gate.mergedAt : null;
  return sha && String(pull.head ?? "").startsWith(sha) ? "gate" : "person";
}

/** The pull request that merged the task, newest merge first, or null. */
function mergedPull(issue) {
  return (
    (issue.pulls ?? [])
      .filter((p) => p.merged === true || p.state === "MERGED")
      .sort((a, b) => ms(b.mergedAt) - ms(a.mergedAt))[0] ?? null
  );
}

/** The first time a revert or a regression names this merge, within 7 days of it, or null. */
function revertOf(issue, pull) {
  const merged = ms(pull.mergedAt);
  if (Number.isNaN(merged)) return null;
  const within = (t) => t >= merged && t <= merged + REVERT_DAYS * DAY;
  const times = [];
  for (const ref of [...(pull.refs ?? []), ...(issue.refs ?? [])]) {
    if (ref.kind === "pull") {
      const revert =
        /^revert\b/i.test(String(ref.title ?? "")) || /^Reverts\s/m.test(String(ref.body ?? ""));
      const at = ms(ref.mergedAt);
      if (revert && ref.merged === true && within(at)) times.push(at);
    } else if (ref.kind === "issue" && (ref.labels ?? []).includes("regression")) {
      const at = ms(ref.createdAt);
      if (within(at)) times.push(at);
    }
  }
  return times.length ? Math.min(...times) : null;
}

/**
 * The Stage runs of a task and their tokens: one run per Claim of the engine's,
 * whatever its `engine=` (`workflow` or `orchestrate`: its author is what makes
 * it trusted), except a lost race, which ran nothing. Its tokens come from the
 * engine's unedited release comment for that Claim. A run with no release, an
 * edited one or `tokens=unknown` is charged at the Stage's cap, as the Daily cap
 * does (ADR 0042).
 */
function runsOf(issue, ctx, size) {
  const comments = issue.comments ?? [];
  const claims = comments
    .filter((c) => ctx.isEngine(c.author))
    .map((c) => ({ comment: c, claim: parseClaim(c.body) }))
    .filter((x) => x.claim && x.claim.released !== "lost-race")
    .map((x) => x.claim);
  const releases = new Map();
  for (const c of comments) {
    if (!ctx.isEngine(c.author)) continue;
    const release = parseReleaseComment(c.body);
    if (release && !releases.has(release.claim)) releases.set(release.claim, { release, c });
  }
  let total = 0;
  let missing = 0;
  let edited = 0;
  const list = [];
  for (const claim of claims) {
    const found = releases.get(claim.claim);
    if (found && !found.c.editedAt && found.release.stage === claim.stage) {
      if (found.release.tokens !== "unknown") {
        total += found.release.tokens;
        list.push({ stage: claim.stage, tokens: found.release.tokens });
        continue;
      }
      missing += 1;
    } else if (found?.c.editedAt) edited += 1;
    else missing += 1;
    total += ctx.cap(claim.stage, size);
    list.push({ stage: claim.stage, tokens: "unknown" });
  }
  return {
    list,
    builds: claims.filter((c) => c.stage === "build").length,
    runs: claims.length,
    tokens: total,
    missing,
    edited,
  };
}

/**
 * Each Stage run of a task with its total as the tokens figure counts it, except that a run
 * charged at its cap for an unknown total (no release, an edited one or `tokens=unknown`) says
 * `"unknown"` instead of the cap, and the task's planned size (null when no plan can be read).
 * The dashboard's typical use reads this, so it trusts a release exactly as `taskFacts` does.
 * @param {object} issue
 * @param {{ isEngine: (login: string) => boolean, cap: (stage: string, size: string) => number }} ctx
 * @returns {{ size: string | null, runs: { stage: string, tokens: number | "unknown" }[] }}
 */
export function stageRunsOf(issue, ctx) {
  const plan = latestPlan(issue.comments ?? [], ctx.isEngine);
  const header = plan ? checkPlanHeader(plan.data, { trusted: true }) : null;
  const size = header?.ok ? header.header.size : null;
  return { size, runs: runsOf(issue, ctx, size ?? "l").list };
}

/** How many heads of a task conflicted: the engine's unedited conflict notes, once per head. */
function conflictsOf(issue, ctx) {
  const heads = (issue.comments ?? [])
    .filter((c) => ctx.isEngine(c.author) && !c.editedAt)
    .map((c) => parseConflictNote(c.body)?.head)
    .filter(Boolean);
  return new Set(heads).size;
}

/** How many times a task's conflict was resolved: its successful resolve Claims, by the sweep's rule. */
function resolutionsOf(issue, ctx) {
  const claims = (issue.comments ?? [])
    .filter((c) => ctx.isEngine(c.author))
    .map((c) => parseClaim(c.body))
    .filter(Boolean);
  return successfulResolutions(claims, issue.comments, ctx.isEngine).length;
}

/**
 * The facts of one terminal task.
 * @param {object} issue
 * @param {{ isEngine: (login: string) => boolean, writers: Set<string>, cap: (stage: string, size: string) => number }} ctx
 */
export function taskFacts(issue, ctx) {
  const pull = mergedPull(issue);
  const plan = latestPlan(issue.comments ?? [], ctx.isEngine);
  const header = plan ? checkPlanHeader(plan.data, { trusted: true }) : null;
  const planned = header?.ok ? header.header : null;

  const gates = (issue.pulls ?? []).map((p) => ({ p, gate: gateOf(p, ctx.isEngine) }));
  const gate = (pull ? gates.find((g) => g.p === pull)?.gate : null) ?? null;

  // The tier is the highest of the plan's, a person's `risk:<tier>` label and the gate's.
  let tier = planned ? planned.risk : null;
  for (const label of issue.labels ?? []) {
    const m = /^risk:(low|medium|high)$/.exec(label);
    if (m && tier) tier = higher(tier, m[1]);
  }
  if (gate?.tier) tier = tier ? higher(tier, gate.tier) : gate.tier;

  // A label move counts when the engine or someone with write access made it.
  const trusted = (e) => ctx.isEngine(e.actor) || ctx.writers.has(String(e.actor).toLowerCase());
  const events = (issue.events ?? []).filter((e) => e.type === "labeled" && trusted(e));
  const first = (label) =>
    events
      .filter((e) => e.label === label)
      .map((e) => ms(e.createdAt))
      .sort((a, b) => a - b)[0] ?? null;

  const runs = runsOf(issue, ctx, planned?.size ?? "l");
  const failedCheck = (issue.pulls ?? []).some((p) =>
    (p.statuses ?? []).some(
      (s) => STAGE_CHECKS.includes(s.context) && s.state === "failure" && ctx.isEngine(s.creator),
    ),
  );
  const revertAt = pull ? revertOf(issue, pull) : null;
  return {
    number: issue.number,
    closedAt: ms(issue.closedAt),
    tier: tier ?? UNPLANNED,
    merged: Boolean(pull),
    mergedAt: pull ? ms(pull.mergedAt) : null,
    mergePath: pull ? mergePathOf(pull, gate) : null,
    queuedAt: first("factory:queued"),
    escalated: first("factory:needs-decision") !== null,
    firstPass: runs.builds === 1 && !failedCheck,
    builds: runs.builds,
    failedCheck,
    revertedAt: revertAt,
    reverted: revertAt !== null,
    tokens: runs.tokens,
    stageRuns: runs.runs,
    tokensMissing: runs.missing,
    tokensEdited: runs.edited,
    conflicts: conflictsOf(issue, ctx),
    resolutions: resolutionsOf(issue, ctx),
  };
}

/** The gate's view of every pull request of a task, for the gate section. */
export function gateDecisions(issue, ctx) {
  return (issue.pulls ?? []).map((p) => {
    const gate = gateOf(p, ctx.isEngine);
    const merged = p.merged === true || p.state === "MERGED";
    return {
      task: issue.number,
      pull: p.number,
      gate,
      state: merged ? "merged" : p.state === "OPEN" ? "open" : "closed",
      mergedAt: merged ? ms(p.mergedAt) : null,
      head: p.head ?? null,
      mergePath: merged ? mergePathOf(p, gate) : null,
      revertedAt: merged ? revertOf(issue, p) : null,
    };
  });
}
