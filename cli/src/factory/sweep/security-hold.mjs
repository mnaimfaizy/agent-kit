// What the sweep reads about one security run, and the hold it takes when the
// run leaves no valid result or no known total. Pure: the sweep core reads the
// tracker and passes what it read. Every fact comes from the engine's own
// Claim, release comments and Stage check, never from a label or free text.

import { parseReleaseComment } from "../claims/release.mjs";
import { linkedClaim, SECURITY_CONTEXT, securityNoResult } from "../checks/security.mjs";
import { renderClaimMarker } from "./markers.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "./marker-version.mjs";
import { PAUSED_LABEL } from "./states.mjs";

const SECURITY_HOLD_SHA = "[0-9a-f]{40}";
const SECURITY_HOLD_VALUE = "[A-Za-z0-9._:+-]+";
const CLAIM_HEAD_LINE = new RegExp(
  `^<!-- factory:claim-head${VERSION_PATTERN} head=(${SECURITY_HOLD_SHA}) -->$`,
);
const CLAIM_DELIVERY_LINE = new RegExp(
  `^<!-- factory:claim-delivery${VERSION_PATTERN} confidential base=(${SECURITY_HOLD_SHA}) -->$`,
);
const SECURITY_HOLD_MARKER = new RegExp(
  `^<!-- factory:hold${VERSION_PATTERN} kind=(technical|delivery|unattributed|usage) claim=(${SECURITY_HOLD_VALUE}) head=(${SECURITY_HOLD_SHA}|none) readds=(0|[1-9][0-9]*)( ended=1)? -->`,
);

/** Release reasons that end a run on purpose: never a result, never a hold. */
export const ENDED_REASONS = Object.freeze(["paused", "stopped", "question"]);
const SECURITY_HOLD_ANSWERED = ["success", "failure"];
const SECURITY_HOLD_KNOWN_DESCRIPTIONS = ["passed", "held for a maintainer", "fixed on next head"];

/** The line under a security Claim's marker that records the pull request's head. */
export function renderClaimHead(head) {
  if (!new RegExp(`^${SECURITY_HOLD_SHA}$`).test(String(head)))
    throw new Error("claim head is not a full sha");
  return `<!-- factory:claim-head${VERSION_TOKEN} head=${head} -->`;
}

/** The head on line 2 of a Claim comment, or undefined: a line anywhere else records none. */
export function parseClaimHead(body) {
  return CLAIM_HEAD_LINE.exec(String(body ?? "").split("\n", 3)[1] ?? "")?.[1];
}

/** The base on line 3 of a Claim comment, or undefined: the Claim was started for no confidential audit. */
export function parseClaimBase(body) {
  return CLAIM_DELIVERY_LINE.exec(String(body ?? "").split("\n", 4)[2] ?? "")?.[1];
}

/** `body` with the third line of a Claim started for a confidential audit, under the head line. */
export function withClaimBase(body, base) {
  if (!new RegExp(`^${SECURITY_HOLD_SHA}$`).test(String(base)))
    throw new Error("claim base is not a full sha");
  const [marker, head, ...rest] = String(body).split("\n");
  const line = `<!-- factory:claim-delivery${VERSION_TOKEN} confidential base=${base} -->`;
  return [marker, head, line, ...rest].join("\n");
}

/** A security Claim comment: the marker, the head line, then one line for a person. */
export const renderSecurityClaimComment = (claim, head) =>
  `${renderClaimMarker(claim)}\n${renderClaimHead(head)}\nFactory claim: ${claim.stage} stage, attempt ${claim.attempt}, run ${claim.run}. Expires ${claim.expires}.`;

const SECURITY_HOLD_TEXT = Object.freeze({
  technical: (pull) =>
    `The security Stage on ${pull} ended without a valid result, so the task is paused with \`${PAUSED_LABEL}\` (a Technical hold).`,
  delivery: (pull) =>
    `The security Stage's result on ${pull} has no confirmed delivery, so the task is paused with \`${PAUSED_LABEL}\` (a Delivery hold).`,
  unattributed: (pull) =>
    `The security Stage's result on ${pull} is not attributed to the engine, so the task is paused with \`${PAUSED_LABEL}\` (an Unattributed hold).`,
  usage: (pull) =>
    `A security Stage run on ${pull} ended with a token total the Factory cannot read, so the task is paused with \`${PAUSED_LABEL}\` (a Usage hold). The run stays charged its full cap.`,
});
const LOOKS_AGAIN = (fact) =>
  `The hold ends once ${fact}: the Factory looks again when the label is taken off. A new commit does not end it; it also ends when a person restarts or withdraws the task.`;
/** By kind: the way out, and what the record says of the label. */
const SECURITY_HOLD_ENDS = Object.freeze({
  technical:
    "The hold ends on a new head on the pull request, read once the label is off, or when a person restarts or withdraws the task.",
  delivery: LOOKS_AGAIN("delivery is confirmed"),
  unattributed: LOOKS_AGAIN("the result is attributed to the engine"),
  usage: "The hold ends when a person restarts or withdraws the task.",
});
const ENDS_WITH_A_PERSON =
  "The hold ends when a person restarts or withdraws the task. A new commit does not end it.";
// A run of the Workflow engine has ended, and no job is added to it.
const NO_LATER_RECEIPT = "No delivery receipt can be added to this run later.";
const RECEIPT_MAY_COUNT =
  "A receipt that was already there, but could not be read, counts when the label is taken off.";
const LABEL_ALONE = "Removing the label alone does not end it: the Factory adds it back.";
const LABEL_LOOKS = "Unless the hold has then ended, the Factory adds the label back.";
const SECURITY_HOLD_ENDED = "The hold has ended: what it waited for is confirmed.";

/**
 * A standing record with another count of re-adds, every other word as it was written. Null
 * for a text without the sentence that holds the count, which no record of the Factory's is.
 */
export function withReadds(body, readds) {
  const count = /Added back: [0-9]+\.$/;
  if (!count.test(String(body))) return null;
  return String(body)
    .replace(/ readds=[0-9]+/, ` readds=${readds}`)
    .replace(count, `Added back: ${readds}.`);
}

/** A record's way out, and what it says of the label. */
function holdWayOut(kind, engine, looks) {
  if (kind !== "delivery" && kind !== "unattributed") {
    return `${SECURITY_HOLD_ENDS[kind]} ${LABEL_ALONE}`;
  }
  const noReceipt = kind === "delivery" && engine === "workflow";
  const ways = noReceipt
    ? [NO_LATER_RECEIPT, ...(looks ? [RECEIPT_MAY_COUNT] : []), ENDS_WITH_A_PERSON]
    : [looks ? SECURITY_HOLD_ENDS[kind] : ENDS_WITH_A_PERSON];
  return `${ways.join(" ")} ${looks ? LABEL_LOOKS : LABEL_ALONE}`;
}

/**
 * One hold's record: its marker, then fixed text. The only numbers are the pull
 * request's and the count of times the label was added back. `engine` is the
 * Claim's, `looks` whether anything looks at the hold again, and `ended` writes the
 * record of a hold that has ended.
 */
export function renderHoldRecord(hold) {
  const { kind, claim, head, pull, readds = 0, engine, looks = true, ended } = hold;
  if (!SECURITY_HOLD_TEXT[kind]) throw new Error(`not a hold kind: ${kind}`);
  if (!new RegExp(`^${SECURITY_HOLD_VALUE}$`).test(String(claim)))
    throw new Error("hold claim is not plain");
  const at = head ?? "none";
  if (!new RegExp(`^(?:${SECURITY_HOLD_SHA}|none)$`).test(at))
    throw new Error("hold head is not a full sha");
  const where = Number.isInteger(pull) ? `pull request #${pull}` : "the task's pull request";
  return [
    `<!-- factory:hold${VERSION_TOKEN} kind=${kind} claim=${claim} head=${at} readds=${readds}${ended ? " ended=1" : ""} -->`,
    `${SECURITY_HOLD_TEXT[kind](where)} No Attempt was used, and nothing was retried or rebuilt.`,
    "",
    ended ? SECURITY_HOLD_ENDED : `${holdWayOut(kind, engine, looks)} Added back: ${readds}.`,
  ].join("\n");
}

/** `{ kind, claim, head, readds }` of a hold record's first line, `ended` too, or null. */
export function parseHoldRecord(body) {
  const m = SECURITY_HOLD_MARKER.exec(String(body ?? ""));
  return m
    ? {
        kind: m[1],
        claim: m[2],
        head: m[3] === "none" ? undefined : m[3],
        readds: Number(m[4]),
        ...(m[5] ? { ended: true } : {}),
      }
    : null;
}

/**
 * The engine's hold records after `floor` (the latest restart), oldest first. A record of
 * anyone else's is none; one someone else edited is already gone from the voided read.
 */
export function holdRecordsOf(comments, isEngine, floor = 0) {
  const out = [];
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author) || Number(comment.id) <= floor) continue;
    const record = parseHoldRecord(comment.body);
    if (record) out.push({ ...record, commentId: comment.id, createdAt: comment.createdAt });
  }
  return out;
}

/**
 * The records whose hold stands: not those written as ended. A Technical hold ends on a new
 * head, read once the label is off; every hold ends on a restart, which `holdRecordsOf`'s floor
 * has applied already.
 */
export const standingHolds = (records, { head, paused }) =>
  records.filter((r) => !r.ended && (r.kind !== "technical" || paused || !head || r.head === head));

/** Times `factory:paused` was removed after `since`: the record's count of re-adds. */
export const readdsSince = (timeline, since) =>
  (timeline ?? []).filter(
    (e) =>
      e.kind === "unlabeled" &&
      e.label === PAUSED_LABEL &&
      !(Date.parse(e.at) < Date.parse(since ?? "")),
  ).length;

/**
 * Spending of the security Claims that ended after `floor`: the first whose total is unknown, or
 * null. A Claim ended on purpose is charged its full cap when its total is unknown, and is known.
 * @param {{ claims: object[], comments: object[], isEngine: (l: string) => boolean, nowMs: number, floor: number }} input
 */
export function unknownSpending({ claims, comments, isEngine, nowMs, floor }) {
  const releases = new Map();
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const release = parseReleaseComment(comment.body);
    if (release?.stage !== "security") continue;
    const edited = Boolean(comment.editor) && comment.editor !== comment.author;
    const unknown = edited || release.tokens === "unknown";
    releases.set(release.claim, (releases.get(release.claim) ?? false) || unknown);
  }
  for (const claim of claims) {
    if (claim.stage !== "security" || Number(claim.commentId) <= floor) continue;
    if (ENDED_REASONS.includes(claim.released)) continue;
    if (claim.voided) return claim;
    // A Claim that lost its race never dispatched a run, so it spent nothing.
    if (claim.released === "lost-race") continue;
    const expired = Date.parse(claim.originalExpires ?? claim.expires) <= nowMs;
    if (releases.has(claim.claim) ? releases.get(claim.claim) : expired) return claim;
  }
  return null;
}

/** The engine's newest `factory/security` status on a head, as written, or null. */
export function newestSecurityStatus(statuses, isEngine) {
  return (
    (statuses ?? []).find((s) => s?.context === SECURITY_CONTEXT && isEngine(s.creator)) ?? null
  );
}

/**
 * The Execution of the judged security Claim, and whether two trusted records of it disagree.
 * `status` is the engine's newest security status on the head the Claim is judged on. A status
 * that names no Claim (an earlier bundle) belongs to the Claim when it is not older than it.
 * @returns {{ execution: "running" | "ended" | "completed" | "incomplete", disagree: boolean, check: object | null }}
 *   `check` is the status read as this Claim's own, or null.
 */
export function securityExecution({ claim, status, nowMs, limitStopped = false }) {
  const named = linkedClaim(status?.targetUrl);
  const notOlder = !(Date.parse(status?.createdAt) < Date.parse(claim.createdAt));
  const own = status && (named === claim.claim || (named === undefined && notOlder));
  const check = own ? status : null;
  const disagree =
    claim.released === "deferred" || Boolean(status && named && named !== claim.claim && notOlder);
  if (ENDED_REASONS.includes(claim.released)) return { execution: "ended", disagree, check };
  if (claim.voided || limitStopped) return { execution: "incomplete", disagree, check };
  if (check && SECURITY_HOLD_ANSWERED.includes(check.state)) {
    if (securityNoResult(check)) return { execution: "incomplete", disagree, check };
    // A description no trusted step writes is waited on, as before.
    if (SECURITY_HOLD_KNOWN_DESCRIPTIONS.includes(check.description))
      return { execution: "completed", disagree, check };
    return { execution: "running", disagree, check };
  }
  if (check?.state === "error") return { execution: "incomplete", disagree, check };
  // The sweep released `done` only on an answer: one with none here answered on an earlier head.
  // A newer status naming another Claim after it is a disagreement, never a reason to run again.
  if (claim.released === "done")
    return { execution: disagree ? "incomplete" : "running", disagree, check };
  const expired = Date.parse(claim.originalExpires ?? claim.expires) <= nowMs;
  if (expired || claim.released !== undefined) return { execution: "incomplete", disagree, check };
  return { execution: "running", disagree, check };
}
