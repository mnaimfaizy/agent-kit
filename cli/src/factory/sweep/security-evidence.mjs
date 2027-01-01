// What the sweep asks of the security evidence for one task, and which comments
// and Claims that question rests on. Pure: the core and the shell's reads call
// it over comments that are voided already, and nothing here reads anything.
// See ADR 0035

import { QA_REPORT_MARKER } from "../checks/qa.mjs";
import { parseReleaseComment } from "../claims/release.mjs";
import { parseGateComment } from "../gate/comment.mjs";
import { WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { restartsOf } from "../labels/revert.mjs";
import { hasNote, noteMarker, parseClaim, ENGINE_REPORT_TITLE } from "./markers.mjs";
import { VERSION_PATTERN } from "./marker-version.mjs";
import { checkRefusal, refusalReason } from "./refusal-pause.mjs";
import {
  ENDED_REASONS,
  holdRecordsOf,
  newestSecurityStatus,
  parseClaimBase,
  parseClaimHead,
  parseHoldRecord,
  securityExecution,
  standingHolds,
  unknownSpending,
} from "./security-hold.mjs";

/** How long past its `expires` a Claim of the other engine is waited for. */
const OTHER_ENGINE_WAIT_MS = 2 * 3_600_000;
const ENDING_WHY = ["paused", "stopped", "engine-restart"];
const ANSWERED_STATES = ["success", "failure", "error"];
const EVIDENCE_NOTE_LINE = new RegExp(
  `^<!-- factory:note${VERSION_PATTERN} reason=(?:refused-security|security-ending|security-unread)-`,
);

const evidenceLogin = (login) =>
  String(login ?? "")
    .replace(/\[bot\]$/, "")
    .toLowerCase();

/** Why the engine's note says that this Claim's run is ending, or null. */
export function securityEndingNote(comments, isEngine, claim) {
  const noted = (comments ?? []).filter((c) => isEngine(c.author));
  return (
    ENDING_WHY.find((why) =>
      noted.some((c) => hasNote(c.body, `security-ending-${why}-${claim}`)),
    ) ?? null
  );
}

/** The note that keeps why a release of `claim` waits, so that the later release can say it. */
export const renderEndingNote = (why, claim) =>
  `${noteMarker(`security-ending-${why}-${claim}`)}\nThe security audit of this task was ended before its result was read, and its Claim is released once it is known whether the audit completed.`;

/** The note that the evidence of `claim` could not be read past its time. */
export const renderUnreadNote = (claim) =>
  `${noteMarker(`security-unread-${claim}`)}\nThe evidence of the security audit could not be read in time, and a later sweep that cannot read it either holds the task.`;

/** Whether the engine's note says that the evidence of `claim` could not be read. */
export const securityUnreadNoted = (comments, isEngine, claim) =>
  (comments ?? []).some((c) => isEngine(c.author) && hasNote(c.body, `security-unread-${claim}`));

const securityRelated = (comment, isEngine) =>
  parseClaim(comment.body)?.stage === "security" ||
  (isEngine(comment.author) &&
    (parseHoldRecord(comment.body) !== null ||
      restartsOf([comment], isEngine).length > 0 ||
      EVIDENCE_NOTE_LINE.test(String(comment.body))));

/**
 * The comments the state's read holds, with the older ones that a security
 * judgement rests on: security Claims, hold records, refusal comments, restarts
 * and the notes. `older` names what was added, so that nothing else counts it.
 */
export function withSecurityComments(comments, full, isEngine) {
  const held = new Set((comments ?? []).map((c) => String(c.id)));
  const added = full.filter((c) => !held.has(String(c.id)) && securityRelated(c, isEngine));
  return {
    comments: [...added, ...(comments ?? [])].sort((a, b) => Number(a.id) - Number(b.id)),
    older: new Set(added.map((c) => String(c.id))),
  };
}

/**
 * The head a Claim is on: its head line, else the one its hold record names,
 * else the current head.
 */
const headOfClaim = (claim, body, holds, current) =>
  parseClaimHead(body) ?? holds.find((r) => r.claim === claim.claim)?.head ?? current;

/**
 * The judged Claim: of the security Claims since `floor`, the newest one on the
 * current head that did not lose its race. Without a current head, the newest.
 */
export function judgedSecurityClaim({ claims, comments, holds, floor, head }) {
  const bodyOf = new Map((comments ?? []).map((c) => [String(c.id), c.body]));
  return (
    claims
      .filter(
        (c) => c.stage === "security" && c.released !== "lost-race" && Number(c.commentId) > floor,
      )
      .filter((c) => {
        const on = headOfClaim(c, bodyOf.get(String(c.commentId)), holds, head);
        return head === undefined || on === head;
      })
      .at(-1) ?? null
  );
}

/**
 * The security Claims of the other engine that would stand on `head`, their
 * author's right to write not yet judged. Only under a confidential policy, or
 * for a Claim that carries the third line.
 */
export function otherEngineClaims({ comments, engine, head, holds, floor, confidential }) {
  return (comments ?? []).flatMap((comment) => {
    const claim = parseClaim(comment.body);
    if (!claim || claim.stage !== "security" || claim.engine === engine.name) return [];
    if (!confidential && parseClaimBase(comment.body) === undefined) return [];
    if (!(Number(comment.id) > floor)) return [];
    if (comment.editor && evidenceLogin(comment.editor) !== evidenceLogin(comment.author))
      return [];
    if (claim.released === "lost-race" || ENDED_REASONS.includes(claim.released)) return [];
    if (headOfClaim(claim, comment.body, holds, head) !== head) return [];
    // The Workflow engine writes as one fixed identity; a person's engine as whoever runs it.
    if (
      engine.name === "orchestrate" &&
      evidenceLogin(comment.author) !== evidenceLogin(WORKFLOW_IDENTITY)
    ) {
      return [];
    }
    return [{ ...claim, commentId: comment.id, author: comment.author }];
  });
}

/**
 * The newest Claim of the other engine that is waited for. On the Workflow
 * engine its author needs write access; without `writers` that is `unknown`.
 */
export function waitedOtherClaim(candidates, { engine, writers, nowMs }) {
  let counting = candidates;
  if (engine.name !== "orchestrate" && candidates.length) {
    if (!Array.isArray(writers)) return { unknown: true, claim: null, overdue: false };
    const may = new Set(writers.map(evidenceLogin));
    counting = candidates.filter((c) => may.has(evidenceLogin(c.author)));
  }
  const claim = counting.at(-1) ?? null;
  const overdue = claim !== null && nowMs >= Date.parse(claim.expires) + OTHER_ENGINE_WAIT_MS;
  return { unknown: false, claim, overdue };
}

/**
 * The security Claims that a head without a judged Claim of its own could have been
 * carried from: those since the latest restart whose head line names another head.
 */
export function carrySources({ task, comments, claims, isEngine }) {
  const floor = Math.max(
    task.floor,
    ...restartsOf(comments, isEngine).map((r) => Number(r.commentId)),
  );
  const holds = holdRecordsOf(comments, isEngine, floor);
  if (!task.head || judgedSecurityClaim({ claims, comments, holds, floor, head: task.head }))
    return [];
  const bodyOf = new Map(comments.map((c) => [String(c.id), c.body]));
  return claims.flatMap((value) => {
    const body = bodyOf.get(String(value.commentId));
    const on = parseClaimHead(body);
    const counts =
      value.stage === "security" &&
      value.released !== "lost-race" &&
      Number(value.commentId) > floor &&
      on !== undefined &&
      on !== task.head;
    return counts ? [{ value, body, on }] : [];
  });
}

/**
 * Whether a comment of the engine's still shows the form of another comment that it posts
 * on a pull request: its Review report, its QA report, or its note on a replaced one.
 */
const showsAnotherForm = (body) =>
  String(body ?? "").startsWith(ENGINE_REPORT_TITLE) ||
  String(body ?? "").startsWith(QA_REPORT_MARKER) ||
  String(body ?? "").startsWith("<!-- factory:note ");

/**
 * The head that the engine's gate comment shows `head` as carried from, or null. Throws when
 * someone else edited the comment, or a newer one of the engine's that may have been it.
 */
export function carriedHead(comments, isEngine, head) {
  const edited = (c) => Boolean(c.editor) && evidenceLogin(c.editor) !== evidenceLogin(c.author);
  const mine = (comments ?? []).findLast(
    (c) =>
      isEngine(c.author) && (parseGateComment(c.body) || (edited(c) && !showsAnotherForm(c.body))),
  );
  if (mine && edited(mine)) {
    throw Object.assign(new Error("the gate comment was edited"), { edited: true });
  }
  const marker = mine ? parseGateComment(mine.body) : null;
  return marker?.head === head ? marker.carriedFrom : null;
}

/** What the function is asked for the Claim of the head that the task's head was carried from. */
export const carriedQuestion = ({ task, source, isEngine }) => ({
  value: source.value,
  claim: source.value.claim,
  body: source.body,
  head: task.head,
  status: newestSecurityStatus(task.statuses?.[task.head], isEngine),
  local: parseClaimBase(source.body) === undefined,
});

/** What the function is asked for the judged Claim, or null when nothing depends on it. */
function claimQuestion({ task, comments, rawComments, claim, holds, isEngine }) {
  const body = comments.find((c) => c.id === claim.commentId)?.body;
  const inForce =
    task.policy === "confidential" ||
    parseClaimBase(body) !== undefined ||
    task.records.includes(claim.claim);
  if (!inForce) return null;
  const head = task.head ?? parseClaimHead(body);
  const status = newestSecurityStatus(task.statuses?.[head], isEngine);
  const { check } = securityExecution({ claim, status, nowMs: task.nowMs });
  const ending = securityEndingNote(comments, isEngine, claim.claim);
  const own = holds.filter((h) => h.claim === claim.claim);
  const live = claim.released === undefined;
  const refused = checkRefusal(status, claim) !== null;
  // A release comment that will put a hold on a live Claim in this sweep.
  // The raw comments: an edited release is what brings that hold.
  const spent =
    unknownSpending({
      claims: [claim],
      comments: rawComments,
      isEngine,
      nowMs: task.nowMs,
      floor: 0,
    }) !== null;
  const limited = comments.some((c) => {
    const release = isEngine(c.author) ? parseReleaseComment(c.body) : null;
    return (
      release?.stage === "security" &&
      release.claim === claim.claim &&
      release.outcome.startsWith("stopped:")
    );
  });
  const reason = refusalReason("security", claim.claim);
  const saidRefusal = comments.some((c) => isEngine(c.author) && hasNote(c.body, reason));
  const asked =
    (live &&
      (ANSWERED_STATES.includes(check?.state) ||
        Date.parse(claim.expires) <= task.nowMs ||
        task.paused ||
        task.stopped ||
        spent ||
        limited ||
        own.length > 0 ||
        ending !== null ||
        securityUnreadNoted(comments, isEngine, claim.claim))) ||
    (!live && task.state === "checking" && !task.paused) ||
    (task.paused && task.pausedByEngine && refused && !saidRefusal && own.length === 0);
  if (!asked) return null;
  return {
    claim: {
      value: claim,
      claim: claim.claim,
      body,
      head,
      status,
      // Without these the function answers from the body alone, so this takes no read.
      local:
        Boolean(claim.voided) ||
        parseClaimHead(body) === undefined ||
        parseClaimBase(body) === undefined,
    },
    // A Claim that was ended on purpose, or refused, can be followed by a new audit.
    startFollows:
      task.state === "checking" &&
      (ENDED_REASONS.includes(claim.released) || ["paused", "stopped"].includes(ending) || refused),
  };
}

/**
 * What one task asks of the evidence: the judged Claim, the look before a start,
 * the older comments and the authors whose write access counts. Null when no
 * next step depends on any of them, and under a policy that cannot be read.
 * @param {{ task: { state: string | null, open: boolean, paused: boolean, pausedByEngine: boolean,
 *     stopped: boolean, truncated: boolean, unsupported: boolean, head: string | undefined,
 *     floor: number, nowMs: number, policy: string, records: string[],
 *     statuses: object | undefined, engine: { name: string, identity: string } },
 *   comments: object[], rawComments?: object[], claims: object[],
 *   isEngine: (login: string) => boolean }} input
 *   `comments` are voided already and `claims` are the engine's own from them.
 */
export function evidenceQuestion({ task, comments, rawComments = comments, claims, isEngine }) {
  if (!task.open || !["absent", "private", "confidential"].includes(task.policy)) return null;
  const confidential = task.policy === "confidential";
  const floor = Math.max(
    task.floor,
    ...restartsOf(comments, isEngine).map((r) => Number(r.commentId)),
  );
  const holds = holdRecordsOf(comments, isEngine, floor);
  const judged = judgedSecurityClaim({ claims, comments, holds, floor, head: task.head });
  // A task that is paused, stopped or held starts nothing, so nothing is asked for a start.
  const halted =
    task.paused ||
    task.stopped ||
    standingHolds(holds, { head: task.head, paused: task.paused }).length > 0;
  // Without a head nothing follows from a Claim that is released.
  const asked =
    judged &&
    (task.head !== undefined || judged.released === undefined) &&
    claimQuestion({ task, comments, rawComments, claim: judged, holds, isEngine });
  const others =
    !halted &&
    task.state === "checking" &&
    task.head !== undefined &&
    task.engine.name !== "orchestrate"
      ? otherEngineClaims({
          comments,
          engine: task.engine,
          head: task.head,
          holds,
          floor,
          confidential,
        })
      : [];
  const look = !halted && (Boolean(asked?.startFollows) || others.length > 0);
  // The Orchestrate engine holds for an overdue Claim of the other engine, but not before it
  // has read every comment.
  const holdsOther =
    !halted &&
    task.state === "checking" &&
    task.head !== undefined &&
    task.engine.name === "orchestrate" &&
    waitedOtherClaim(
      otherEngineClaims({
        comments,
        engine: task.engine,
        head: task.head,
        holds,
        floor,
        confidential,
      }),
      { engine: task.engine, nowMs: task.nowMs },
    ).overdue;
  const older =
    confidential &&
    task.truncated &&
    (look || holdsOther || (task.paused && task.pausedByEngine && task.unsupported));
  if (!asked && !look && !older) return null;
  return {
    claim: asked?.claim ?? null,
    look,
    older,
    authors: [...new Set(others.map((c) => c.author))],
  };
}

/**
 * The look before a security Stage starts in force: older comments, a Claim of
 * the other engine, and what a found Claim's evidence says.
 */
export const lookBeforeStart = (task) => ({
  claim: null,
  look: true,
  older: task.policy === "confidential" && task.truncated,
  authors: [],
});

/**
 * An answer as the two tables below read it: none is a wait that was not reached,
 * and a wait past its time whose note is written is final, with nothing known.
 */
const settledAnswer = (answer, unreadNoted) => {
  if (!answer) return { state: "wait", running: false };
  if (answer.state !== "wait" || !answer.overdue || !unreadNoted) return answer;
  return {
    state: "judged",
    authority: "unattributed",
    delivery: "unconfirmed",
    completed: null,
    result: "no-pass",
  };
};

/**
 * The facts of `securityOutcome` from an answer, or null where no evidence is
 * needed. `ended`: the Claim was ended on purpose, by its release or its note.
 * `heldStatus`: this Claim's status says `held for a maintainer`. `unreadNoted`:
 * the note that the evidence could not be read is on the issue. `disagree` is
 * false, because Execution authority has judged it.
 */
export function evidenceRunFacts(answer, context = {}) {
  const { ended = false, heldStatus = false, unreadNoted = false } = context;
  const a = settledAnswer(answer, unreadNoted);
  if (a.state === "not-in-force") return null;
  const facts = (execution, policy, authority = a.authority) => ({
    execution,
    policy,
    delivery: a.delivery,
    authority,
    disagree: false,
  });
  if (a.state === "wait") {
    return { ...facts("running", "none", "unattributed"), delivery: "unconfirmed" };
  }
  const completed = ended && a.completed === null ? false : a.completed;
  const confirmed = a.delivery === "confirmed" && a.authority === "attributed";
  if (completed === true && confirmed && a.result === "pass") return facts("completed", "pass");
  if (completed !== false && !confirmed) return facts("completed", "held");
  if (completed === true && (a.result === "held" || heldStatus)) return facts("completed", "held");
  if (ended && completed !== true) return facts("ended", "none");
  // A run that did not complete is never attributed to the engine.
  if (completed === false) return facts("incomplete", "none", "unattributed");
  return facts("incomplete", "none");
}

/**
 * How a security Claim is released: null leaves it for a later sweep, else the
 * reason and whether its run is cancelled first. `as` is the reason of today.
 */
export function evidenceRelease(answer, { as, ended = false, unreadNoted = false }) {
  const a = settledAnswer(answer, unreadNoted);
  if (a.state === "wait" && !a.running) return null;
  // On the host a Claim without a record never had an audit, so one that ends on purpose is as today.
  const never = a.executed === false && ENDED_REASONS.includes(as);
  const done =
    a.state === "judged" && (a.completed === true || (a.completed === null && !ended && !never));
  // A `null` does not say that the run has ended, so only a result that answered cancels none.
  return done
    ? { reason: "done", cancel: a.completed !== true && as !== "done" }
    : { reason: as, cancel: true };
}
