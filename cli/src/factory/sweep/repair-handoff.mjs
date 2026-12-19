// Only a repair Claim that the deferred Claim's handoff note names, and that links back on the same
// head and Attempt, counts: a Claim anyone could type or edit must not settle a failure or hold a label.
// See ADR 0071.

import { CLAIM_GRACE_MINUTES } from "./states.mjs";
import { parseHandoffNote, parseRepairLink, parseRepairSettled } from "./markers.mjs";

/** The Stages whose failed head a repair may take over. */
export const REPAIRABLE_STAGES = Object.freeze(["build", "review-respond", "resolve"]);

const MINUTE_MS = 60_000;

/**
 * What the originating Claim costs once its repair is read, by the same words the Attempt count
 * uses: `done` (zero), `failed`, `expired`, `error`, or null (no result yet, or none to charge).
 *
 * @typedef {{ origin: object, repair: object | null, head: string | null, status: "pending" | "settled" | "waiting" | "unlinked", outcome: "done" | "failed" | "expired" | "error" | null }} Handoff
 */

const sameHead = (a, b) => typeof a === "string" && a === b;

/**
 * `pullOf(origin)`, passed only while the task is in `repairing-ci`, is the open pull request of the build Attempt the originating Claim worked on. A
 * repair that ended `done` while that pull request's CI is red did not correct the failure: it
 * settles as `failed`. The sweep that moves the task writes the engine's `repair-settled` note, and
 * from then on the note alone says so (`recorded`), whatever the pull request does. Without `pullOf`
 * (the task has left `repairing-ci`) an unrecorded `done` repair costs zero: only a record charges.
 *
 * @param {{ claims: object[], comments: object[], isEngine: (login: string) => boolean, nowMs: number, pullOf?: (origin: object) => ({ ci?: string } | undefined) }} input
 * @returns {Handoff[]}
 */
export function repairHandoffs({ claims, comments, isEngine, nowMs, pullOf }) {
  const byId = new Map((comments ?? []).map((c) => [String(c.id), c]));
  const notes = (comments ?? []).filter((c) => isEngine(c.author) && !c.voided);
  const out = [];
  for (const origin of claims) {
    if (origin.voided || origin.released !== "deferred") continue;
    if (!REPAIRABLE_STAGES.includes(origin.stage)) continue;
    // Several notes for one Claim must agree: a second, different one is no evidence of either.
    const named = notes
      .map((c) => ({ note: parseHandoffNote(c.body), at: c.createdAt }))
      .filter((n) => n.note?.claim === origin.claim);
    const agreed = named.every(
      (n) => n.note.repair === named[0].note.repair && n.note.head === named[0].note.head,
    );
    const note = named.length > 0 && agreed ? named[0].note : null;
    const repair = note
      ? (claims.find((c) => {
          if (c.voided || c.stage !== "ci-repair" || c.claim !== note.repair) return false;
          if (c.attempt !== origin.attempt) return false;
          const link = parseRepairLink(byId.get(String(c.commentId))?.body);
          return link?.origin === origin.claim && sameHead(link.head, note.head);
        }) ?? null)
      : null;
    if (!repair) {
      // An interrupted handoff: the note or the repair Claim was never written. The original
      // failure stands, once, when nothing can still be on its way, so no lock outlives the Claim.
      const writtenAt = Math.max(
        Date.parse(origin.expires),
        ...named.map((n) => Date.parse(n.at)).filter((t) => !Number.isNaN(t)),
      );
      const open = nowMs < writtenAt + CLAIM_GRACE_MINUTES * MINUTE_MS;
      out.push({
        origin,
        repair: null,
        head: note?.head ?? null,
        status: open ? "waiting" : "unlinked",
        outcome: open ? null : "expired",
      });
      continue;
    }
    const base = { origin, repair, head: note.head };
    if (repair.released === undefined) {
      const live = Date.parse(repair.expires) > nowMs;
      out.push({ ...base, status: live ? "pending" : "settled", outcome: live ? null : "expired" });
    } else if (repair.released === "done") {
      const recorded = notes.some((c) => {
        const settled = parseRepairSettled(c.body);
        return settled?.claim === origin.claim && settled.repair === repair.claim;
      });
      const ci = pullOf?.(origin)?.ci;
      const red = ci === "FAILURE" || ci === "ERROR";
      out.push({
        ...base,
        status: "settled",
        outcome: recorded || red ? "failed" : "done",
        recorded,
      });
    } else if (repair.released === "failed" || repair.released === "expired") {
      out.push({ ...base, status: "settled", outcome: repair.released });
    } else if (repair.released === "error" || repair.released === "engine-restart") {
      out.push({ ...base, status: "settled", outcome: "error" });
    } else {
      out.push({ ...base, status: "settled", outcome: null });
    }
  }
  return out;
}

/** The repair Claims a task's label may rest on: a repair Claim that a handoff names, live or settled. */
export const repairClaimsOf = (handoffs) => handoffs.filter((h) => h.repair).map((h) => h.repair);
