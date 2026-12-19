import {
  REPAIR_CATEGORIES,
  parseClassification,
  parseRepairFailure,
  parseRepairIntent,
} from "../ci-repair/notes.mjs";
import { VERSION_PATTERN } from "../sweep/marker-version.mjs";
import { inheritedHold } from "../sweep/inherited-hold.mjs";
import { parseRepairSettled } from "../sweep/markers.mjs";
import { bare } from "./facts.mjs";
import { ratio, spanOf, unknown } from "./recovery-figure.mjs";

/** The categories the rows are kept for, and the row for a note that names none of them. */
export const OTHER_CATEGORY = "unrecognised";
const CI_FAILED = new RegExp(`^<!-- factory:ci-failed${VERSION_PATTERN} head=([0-9a-f]{40}) -->`);
// The unknown-push note shares its marker with the failure note, so its own words tell them apart.
const UNKNOWN_PUSH = /^CI repair could not tell whether its push reached pull request #/m;
const ms = (iso) => (iso ? Date.parse(iso) : Number.NaN);

/** An edit by anyone but a trusted login voids a note; the closed-issue read names no editor, so there any edit does. */
const voided = (c, isTrusted) =>
  Boolean(c.voided || c.editedAt || (c.editor && !isTrusted(c.editor)));

/** The comments of an issue that count as the kit's: the engine's, unedited. */
function trustedComments(issue, isTrusted) {
  return (issue.comments ?? []).filter((c) => isTrusted(c.author) && !voided(c, isTrusted));
}

/**
 * How each repair run of one task ended, by what its notes prove.
 *   transient         classified as transient: no code change was made
 *   pushed            an intent note names the push, and no note says the CI stayed red
 *   pushed-still-red  the sweep settled the repair as not correcting the failure
 *   push-unknown      the Stage could not tell whether its push landed
 *   nothing-pushed    a failure note says it pushed nothing
 *   unfinished        classified, and no note says more yet
 */
export function repairsOf(issue, isTrusted) {
  const comments = trustedComments(issue, isTrusted);
  const runs = new Map();
  const run = (repair) => {
    if (!runs.has(repair)) runs.set(repair, { repair });
    return runs.get(repair);
  };
  const failedAt = new Map();
  for (const c of comments) {
    const body = String(c.body ?? "");
    const classified = parseClassification(body);
    // The first classification of a run stands: a later note cannot move it to another category.
    if (classified && !run(classified.repair).classified)
      Object.assign(run(classified.repair), { classified, classifiedAt: ms(c.createdAt) });
    const intent = parseRepairIntent(body);
    if (intent) Object.assign(run(intent.repair), { intent, pushedAt: ms(c.createdAt) });
    const failure = parseRepairFailure(body);
    if (failure)
      Object.assign(run(failure), { failure: UNKNOWN_PUSH.test(body) ? "unknown" : "nothing" });
    const settled = parseRepairSettled(body);
    if (settled) run(settled.repair).settled = true;
    const ci = CI_FAILED.exec(body);
    if (ci && !failedAt.has(ci[1])) failedAt.set(ci[1], ms(c.createdAt));
  }
  return [...runs.values()]
    .filter((r) => r.classified || r.intent || r.failure || r.settled)
    .map((r) => {
      let outcome = "unfinished";
      if (r.settled) outcome = "pushed-still-red";
      else if (r.failure === "unknown") outcome = "push-unknown";
      else if (r.intent) outcome = "pushed";
      else if (r.failure) outcome = "nothing-pushed";
      else if (r.classified?.transient) outcome = "transient";
      const seen = r.intent ? failedAt.get(r.intent.from) : undefined;
      const seconds =
        outcome === "pushed" || outcome === "pushed-still-red"
          ? Number.isFinite(seen) && Number.isFinite(r.pushedAt) && r.pushedAt >= seen
            ? Math.round((r.pushedAt - seen) / 1000)
            : null
          : undefined;
      return { category: r.classified?.category ?? null, outcome, seconds };
    });
}

export const OUTCOMES = Object.freeze([
  "transient",
  "pushed",
  "pushed-still-red",
  "push-unknown",
  "nothing-pushed",
  "unfinished",
]);

const blank = () => Object.fromEntries(OUTCOMES.map((o) => [o, 0]));

/** The holds of the open tasks: the sweep's own reading of the engine's inherited-failure notes. */
function holdsOf(open, isTrusted, now, hours) {
  let waiting = 0;
  let overdue = 0;
  const since = [];
  for (const issue of open) {
    const hold = inheritedHold({
      comments: (issue.comments ?? []).map((c) => ({
        ...c,
        voided: voided(c, isTrusted),
      })),
      isEngine: isTrusted,
      nowMs: now,
      enabled: true,
      // With no readable escalation time no hold may be called late, so none can pass this limit.
      escalateAfterHours: hours ?? Number.MAX_SAFE_INTEGER,
    });
    if (hold.kind === "hold") waiting += 1;
    else if (hold.kind === "ask") overdue += 1;
    else continue;
    since.push({
      issue: issue.number,
      since: new Date(hold.sinceMs).toISOString().replace(/\.\d+Z$/, "Z"),
    });
  }
  return {
    state: "known",
    active: waiting + overdue,
    waiting,
    overdue: hours === null ? null : overdue,
    escalate_after_hours: hours,
    tasks: ratio(waiting + overdue, open.length),
    held: since.sort((a, b) => a.issue - b.issue),
  };
}

/**
 * @param {{ issues: object[], open: object[] | null, isTrusted: (login: string) => boolean, now: number, escalateAfterHours?: number | null }} input
 *   `issues` are the tasks whose repairs are counted; `open` is the open tasks the holds are read
 *   from, or null when the read never looked at them. `escalateAfterHours` is the sweep's own
 *   `inherited_holds.escalate_after_hours`, or null when the config could not be read.
 * @returns {object | null} null when the tracker holds no recovery note at all (and `force` is off), so nothing is added
 */
/** The one rule for whose notes count, so the report and the dashboard cannot disagree on it. */
export const trustedBy =
  ({ engine, recoveryIdentity }) =>
  (login) =>
    bare(login) === bare(engine) ||
    (recoveryIdentity ? bare(login) === bare(recoveryIdentity) : false);

export function recoveryFactsOf({
  issues,
  open,
  isTrusted,
  now,
  escalateAfterHours = null,
  openProblem = null,
  force = false,
}) {
  const hours =
    Number.isSafeInteger(escalateAfterHours) && escalateAfterHours >= 1 ? escalateAfterHours : null;
  const all = [...issues, ...(open ?? [])].filter(
    (issue, i, list) => list.findIndex((o) => o.number === issue.number) === i,
  );
  const runs = all.flatMap((issue) => repairsOf(issue, isTrusted));
  const holds =
    open === null
      ? unknown(openProblem ?? "the open tasks were not read")
      : holdsOf(open, isTrusted, now, hours);
  if (!force && !runs.length && !hasAnyHold(all, isTrusted)) return null;

  const byCategory = new Map(REPAIR_CATEGORIES.map((c) => [c, blank()]));
  byCategory.set(OTHER_CATEGORY, blank());
  const unclassified = blank();
  const totals = blank();
  for (const r of runs) {
    totals[r.outcome] += 1;
    const row =
      r.category === null
        ? unclassified
        : (byCategory.get(r.category) ?? byCategory.get(OTHER_CATEGORY));
    row[r.outcome] += 1;
  }
  const categories = Object.fromEntries(
    [...byCategory].map(([name, outcomes]) => [name, rowOf(outcomes)]),
  );
  // Repair runs on tasks still open are missing when the open read is, so no count or rate over the
  // closed tasks alone may stand in for them.
  const noOpen = unknown(openProblem ?? "the open tasks were not read");
  if (open === null) return { holds, repairs: noOpen, push_seconds: noOpen };
  return {
    holds,
    repairs: {
      state: "known",
      runs: runs.length,
      outcomes: totals,
      categories,
      unclassified: rowOf(unclassified),
      // A push is not a correction, and no note says CI went green after it: no success rate is shown.
      pushed: ratio(totals.pushed + totals["pushed-still-red"], runs.length),
      still_red: ratio(totals["pushed-still-red"], totals.pushed + totals["pushed-still-red"]),
      correction: unknown("no tracker note records that CI passed after a repair"),
    },
    push_seconds: spanOf(
      runs.map((r) => r.seconds).filter(Number.isFinite),
      runs.filter((r) => r.seconds === null).length,
    ),
  };
}

const rowOf = (outcomes) => ({
  runs: Object.values(outcomes).reduce((a, b) => a + b, 0),
  outcomes,
});

const hasAnyHold = (issues, isTrusted) =>
  issues.some((i) =>
    trustedComments(i, isTrusted).some((c) =>
      /^<!-- factory:inherited-(failure|recovered)\b/.test(String(c.body ?? "")),
    ),
  );
