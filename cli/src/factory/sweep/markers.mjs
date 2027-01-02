// The Claim marker: one HTML comment in a comment body, written and read by the
// sweep alone. Versioned: `v=1` leads, and a marker without `v` is read as the
// previous (unversioned) form, which has the same fields. A reader that meets a
// version it does not know treats the comment as no Claim at all.
//
//   <!-- factory:claim v=1 engine=<e> claim=<nonce> stage=<s> attempt=<n> run=<id> expires=<ISO> -->
//
// A release edits the marker in place, adding ` released=<reason>` before `-->`.

import { MARKER_VERSION, VERSION_PATTERN, VERSION_TOKEN } from "./marker-version.mjs";

export const CLAIM_VERSION = MARKER_VERSION;

const VALUE = "[A-Za-z0-9._:+-]+";
const CLAIM = new RegExp(
  `<!-- factory:claim(?: v=(${VALUE}))? engine=(${VALUE}) claim=(${VALUE}) stage=(${VALUE}) attempt=(${VALUE}) run=(${VALUE}) expires=(${VALUE})(?: released=(${VALUE}))? -->`,
);

/** Release reasons the sweep writes. Any other plain value is accepted when a release names it. */
export const RELEASE_REASONS = Object.freeze([
  "done",
  "expired",
  "failed",
  "error",
  "lost-race",
  "paused",
  "stopped",
  "engine-restart",
  "question",
  "deferred",
  "held",
]);

/**
 * @typedef {{ engine: string, claim: string, stage: string, attempt: number, run: string, expires: string, released?: string }} Claim
 */

function check(claim) {
  for (const key of ["engine", "claim", "stage", "run", "expires"]) {
    if (!new RegExp(`^${VALUE}$`).test(String(claim[key] ?? ""))) {
      throw new Error(`claim ${key} is not a plain value: ${JSON.stringify(claim[key])}`);
    }
  }
  if (!Number.isInteger(claim.attempt) || claim.attempt < 1) {
    throw new Error(`claim attempt must be a positive integer, got ${claim.attempt}`);
  }
}

/** The marker text for a Claim. */
export function renderClaimMarker(claim) {
  check(claim);
  const { engine, claim: nonce, stage, attempt, run, expires } = claim;
  return `<!-- factory:claim v=${CLAIM_VERSION} engine=${engine} claim=${nonce} stage=${stage} attempt=${attempt} run=${run} expires=${expires} -->`;
}

/** The whole Claim comment: the marker, then one line for a person. */
export function renderClaimComment(claim) {
  return `${renderClaimMarker(claim)}\nFactory claim: ${claim.stage} stage, attempt ${claim.attempt}, run ${claim.run}. Expires ${claim.expires}.`;
}

/**
 * The Claim in a comment body, or null. Only the first marker counts, and only
 * a version this reader knows.
 * @returns {Claim | null}
 */
export function parseClaim(body) {
  const match = CLAIM.exec(String(body ?? ""));
  if (!match) return null;
  const [, version, engine, claim, stage, attempt, run, expires, released] = match;
  if (version !== undefined && version !== String(CLAIM_VERSION)) return null;
  if (!/^[1-9][0-9]*$/.test(attempt) || Number.isNaN(Date.parse(expires))) return null;
  return {
    engine,
    claim,
    stage,
    attempt: Number(attempt),
    run,
    expires,
    ...(released === undefined ? {} : { released }),
  };
}

/** The comment body with its Claim released for `reason`; unchanged when it has none. */
export function releaseClaimBody(body, reason) {
  if (!RELEASE_REASONS.includes(reason) && !new RegExp(`^${VALUE}$`).test(reason)) {
    throw new Error(`release reason is not a plain value: ${JSON.stringify(reason)}`);
  }
  const claim = parseClaim(body);
  if (!claim || claim.released !== undefined) return body;
  // Edit the Claim marker itself, not the first ` -->` of the body.
  return String(body).replace(CLAIM, (marker) =>
    marker.replace(/ -->$/, ` released=${reason} -->`),
  );
}

/** The marker of a plain note the sweep leaves, so it is not left twice. */
export const noteMarker = (reason) => `<!-- factory:note${VERSION_TOKEN} reason=${reason} -->`;

/** Whether a body holds the note for `reason`, of this version or the previous one (no `v`). */
export const hasNote = (body, reason) =>
  [noteMarker(reason), noteMarker(reason).replace(VERSION_TOKEN, "")].some((m) =>
    String(body ?? "").includes(m),
  );

const CONFLICT_NOTE = new RegExp(
  `^<!-- factory:note${VERSION_PATTERN} reason=conflict head=([0-9a-f]{40}) base=([0-9a-f]{40}) -->`,
);

/**
 * The note of a conflicted head: the pull request's head and the base tip it conflicts
 * with. The sweep leaves one per head, and `factory report` counts them.
 */
export const conflictNoteMarker = (head, base) =>
  `<!-- factory:note${VERSION_TOKEN} reason=conflict head=${head} base=${base} -->`;

/** The conflict note a comment opens with, or null (a marker quoted further down is not one). */
export function parseConflictNote(body) {
  const match = CONFLICT_NOTE.exec(String(body ?? ""));
  return match ? { head: match[1], base: match[2] } : null;
}

/**
 * The body a voided Claim is rewritten to when the sweep releases it: the same
 * marker, released, and a line saying why. Writing it makes the engine the
 * comment's last editor again, so the void is not read twice.
 */
export function renderVoidedClaim(claim, reason) {
  check(claim);
  const { engine, claim: nonce, stage, attempt, run, expires } = claim;
  return `<!-- factory:claim v=${CLAIM_VERSION} engine=${engine} claim=${nonce} stage=${stage} attempt=${attempt} run=${run} expires=${expires} released=${reason} -->\nFactory claim voided: the comment was edited by someone other than its writer, so it counts as expired.`;
}

/** The marker of the engine's note that CI failed on a head, posted once per head. */
export const ciFailedMarker = (head) => `<!-- factory:ci-failed${VERSION_TOKEN} head=${head} -->`;

const REPAIR_FULL_SHA = "[0-9a-f]{40}";
const REPAIR_LINK = new RegExp(
  `^<!-- factory:repair-link${VERSION_PATTERN} origin=(${VALUE}) head=(${REPAIR_FULL_SHA}) -->$`,
);
const HANDOFF_NOTE = new RegExp(
  `^<!-- factory:handoff${VERSION_PATTERN} claim=(${VALUE}) repair=(${VALUE}) head=(${REPAIR_FULL_SHA}) -->`,
);

/** The line under a repair Claim's marker that links it to the Claim it took over from. */
export function renderRepairLink({ origin, head }) {
  for (const [key, value] of [["origin", origin]]) {
    if (!new RegExp(`^${VALUE}$`).test(String(value)))
      throw new Error(`repair link ${key} is not a plain value`);
  }
  if (!new RegExp(`^${REPAIR_FULL_SHA}$`).test(String(head)))
    throw new Error("repair link head is not a full sha");
  return `<!-- factory:repair-link${VERSION_TOKEN} origin=${origin} head=${head} -->`;
}

/** The repair link on line 2 of a Claim comment, or null: a link anywhere else is no link. */
export function parseRepairLink(body) {
  const match = REPAIR_LINK.exec(String(body ?? "").split("\n", 3)[1] ?? "");
  return match ? { origin: match[1], head: match[2] } : null;
}

/** The engine's note that an originating Claim handed its failed head to a repair Claim. */
export function renderHandoffNote({ claim, repair, head }) {
  for (const [key, value] of [
    ["claim", claim],
    ["repair", repair],
  ]) {
    if (!new RegExp(`^${VALUE}$`).test(String(value)))
      throw new Error(`handoff ${key} is not a plain value`);
  }
  if (!new RegExp(`^${REPAIR_FULL_SHA}$`).test(String(head)))
    throw new Error("handoff head is not a full sha");
  return `<!-- factory:handoff${VERSION_TOKEN} claim=${claim} repair=${repair} head=${head} -->\nFactory handoff: the failed head ${head} passed to a repair Claim.`;
}

/** The handoff a comment opens with, or null (a marker quoted further down is not one). */
export function parseHandoffNote(body) {
  const match = HANDOFF_NOTE.exec(String(body ?? ""));
  return match ? { claim: match[1], repair: match[2], head: match[3] } : null;
}

const SETTLED_NOTE = new RegExp(
  `^<!-- factory:repair-settled${VERSION_PATTERN} claim=(${VALUE}) repair=(${VALUE}) outcome=failed -->`,
);

/**
 * The engine's note that a repair which ended `done` did not correct the failure (red CI on the pull
 * request), written in the sweep that moves the task so the one charge outlives the pull request.
 */
export function renderRepairSettled({ claim, repair }) {
  for (const [key, value] of [
    ["claim", claim],
    ["repair", repair],
  ]) {
    if (!new RegExp(`^${VALUE}$`).test(String(value)))
      throw new Error(`repair settlement ${key} is not a plain value`);
  }
  return `<!-- factory:repair-settled${VERSION_TOKEN} claim=${claim} repair=${repair} outcome=failed -->\nFactory repair: the repair ended done but CI is still red, so the original failure counts once.`;
}

/** The settlement a comment opens with, or null. */
export function parseRepairSettled(body) {
  const match = SETTLED_NOTE.exec(String(body ?? ""));
  return match ? { claim: match[1], repair: match[2] } : null;
}

/** What a Review report's comment opens with. */
export const ENGINE_REPORT_TITLE = "**Agent-kit review report**";
