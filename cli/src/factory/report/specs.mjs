// What `factory report` counts of specs, from the tracker's evidence alone and never the Sink:
// the issues carrying `factory:spec`, read apart from the terminal tasks, since a spec parent holds
// no Factory state and is no task. Pure: specs and a context in, counts out. A spec is entered at
// the engine's first unedited `spec-entered` list, `split` list or plan Claim on it. A Spec plan
// run is each of its plan Claims (a lost race aside). A spec closed has an entry and closed in the
// window; `closed_by_factory` is those the engine's own `split-done` note closed. An issue is a
// spec by the sweep's own predicates, so a task labelled mid-life or a held sub-issue is none.

import { isMarkedSpec, isSpecPlan, parseSpecEntered } from "../sweep/spec.mjs";
import { hasNote, parseClaim } from "../sweep/markers.mjs";
import { parseSplitComment } from "../sweep/split.mjs";

const ms = (iso) => (iso ? Date.parse(iso) : Number.NaN);
const within = (t, since, until) => t >= since && t <= until;

/** The engine's own, unedited comments of a spec. */
const ownComments = (spec, ctx) =>
  (spec.comments ?? []).filter((c) => ctx.isEngine(c.author) && !c.editedAt);

/**
 * The facts of one spec: when it was entered (null when it never was) and when each Spec plan
 * ran, as milliseconds.
 */
function specFacts(spec, ctx) {
  const own = ownComments(spec, ctx);
  const entries = own
    .filter((c) => parseSpecEntered(c.body) !== null || parseSplitComment(c.body) !== null)
    .map((c) => ms(c.createdAt));
  const plans = (spec.comments ?? [])
    .filter((c) => ctx.isEngine(c.author))
    .map((c) => ({ at: ms(c.createdAt), claim: parseClaim(c.body) }))
    .filter((x) => x.claim?.stage === "plan" && x.claim.released !== "lost-race")
    .map((x) => x.at);
  const enteredAt = [...entries, ...plans].filter((t) => !Number.isNaN(t));
  return {
    enteredAt: enteredAt.length ? Math.min(...enteredAt) : null,
    planRuns: plans,
    closedAt: spec.state === "CLOSED" ? ms(spec.closedAt) : Number.NaN,
    closedByFactory: own.some((c) => hasNote(c.body, "split-done")),
  };
}

/**
 * @param {object[]} specs the issues carrying `factory:spec`, open or closed
 * @param {{ isEngine: (login: string) => boolean }} ctx
 * @param {{ since: number, until: number }} window
 */
export function countSpecs(specs, ctx, { since, until }) {
  const out = { entered: 0, spec_plans: 0, closed: 0, closed_by_factory: 0 };
  for (const spec of specs) {
    if (spec.parent !== undefined || !(isMarkedSpec(spec) || isSpecPlan(spec, ctx.isEngine))) {
      continue;
    }
    const facts = specFacts(spec, ctx);
    if (facts.enteredAt === null) continue;
    if (within(facts.enteredAt, since, until)) out.entered += 1;
    out.spec_plans += facts.planRuns.filter((t) => within(t, since, until)).length;
    if (within(facts.closedAt, since, until)) {
      out.closed += 1;
      if (facts.closedByFactory) out.closed_by_factory += 1;
    }
  }
  return out;
}
