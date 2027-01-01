// The sweep's IO shell: it reads the tracker, hands the read to the pure core,
// and applies the ordered actions through the tracker adapter and the engine.
// All the IO is in the two objects it is given, so the shell's own suite runs
// over fakes (scripts/factory-sweep-shell.test.mjs).
//
// Failure rule: when an action fails, the issue's later actions in this sweep
// are skipped, and the sweep goes on with the next issue. A Claim that is not
// read back as the winner fails the same way, so the issue is never moved.

import { SECURITY_CONTEXT } from "../checks/security.mjs";
import { parseClaimBase, withClaimBase } from "./security-hold.mjs";
import { SECURITY_START_NOTICES } from "./security-starts.mjs";
import { budgetDayStart, effectiveCap } from "../budget/budget.mjs";
import { attemptOfBranch } from "../build/attempt-branch.mjs";
import { parseReviewHeader, REVIEW_CONTEXT } from "../checks/review.mjs";
import { securityNotes } from "../checks/security.mjs";
import { parseAgentCommand } from "../../plan/approval.mjs";
import { latestDecisionRequest } from "../decision/answers.mjs";
import { conflictEvent, renderRunEvent } from "../records/event.mjs";
import { attachGateFacts } from "../gate/reads.mjs";
import { attachTrip } from "../gate/trip-reads.mjs";
import { moverLogins } from "../labels/timeline.mjs";
import { renderVoidedClaim } from "./markers.mjs";
import {
  isTendedSpec,
  needsSpecParent,
  engineQueued,
  queuedByEntry,
  renderSpecEnteredComment,
  renderSpecDoneComment,
} from "./spec.mjs";
import { parseChildMarker, renderCloseComment, renderSplitComment } from "./split.mjs";
import { callerMissingNotice, REVIEW_RESPOND_STAGE } from "./review-response-notes.mjs";
import { stateLabel } from "./states.mjs";
import { claimsOf, sweep } from "./sweep-core.mjs";

class ClaimLost extends Error {}

/**
 * An engine that runs only some Stages (`engine.stages`) never claims the others:
 * a `claim` or `start-stage` of a Stage it lacks is dropped, with the `set-state` and
 * `start-stage` that follow it for the same issue, and one notice says so. The task stays
 * where it is, so no Attempt is spent on a Stage nothing can run.
 */
export function withoutUnsupportedStages(actions, stages) {
  if (!Array.isArray(stages)) return actions;
  const dropped = new Set();
  const kept = [];
  for (const action of actions) {
    const stage = action.type === "claim" ? action.claim.stage : action.stage;
    const lacks =
      (action.type === "claim" || action.type === "start-stage") && !stages.includes(stage);
    if (lacks && !dropped.has(action.issue)) {
      kept.push({
        type: "notice",
        issue: action.issue,
        code: "stage-unsupported",
        message: `this engine does not run the ${stage} Stage: the task waits`,
      });
    }
    if (lacks) {
      dropped.add(action.issue);
      continue;
    }
    if (dropped.has(action.issue) && ["claim", "set-state", "start-stage"].includes(action.type)) {
      continue;
    }
    kept.push(action);
  }
  return kept;
}

/**
 * The heads a security fix replaced on a task in `checking`, from the publish step's notes: the
 * sweep reads `fixed on next head` there to count the Attempt (ADR 0055).
 */
function replacedHeads(issues, engine) {
  const isEngine = (login) =>
    lower(login).replace(/\[bot\]$/, "") === lower(engine.identity).replace(/\[bot\]$/, "");
  return issues
    .filter((i) => (i.labels ?? []).includes("factory:checking"))
    .flatMap((i) => securityNotes(i.comments, isEngine).fixes.map((fix) => fix.head));
}

/**
 * Which Claim stands for an issue's Stage: the oldest one of that Stage that is live and
 * unexpired. Claims of another Stage do not compete (QA and security start together).
 */
export function winningClaim(comments, engine, nowMs, stage) {
  const claims = claimsOf({ comments }, engine)
    .filter((c) => c.stage === stage && c.released === undefined && Date.parse(c.expires) > nowMs)
    .sort((a, b) => Number(a.commentId) - Number(b.commentId));
  return claims[0] ?? null;
}

/**
 * @param {{
 *   tracker: { readState: Function, readHeadStatuses?: Function, readWriters?: Function, setState: Function, claim: Function, readClaim: Function, release: Function, comment: Function },
 *   engine: { name: string, identity: string, startStage: Function, stages?: string[], assignee?: string },
 *   config?: object,
 *   killSwitch?: string | undefined,
 *   clock: () => number,
 *   run: string,
 *   nonce: (issue: number, attempt: number) => string,
 *   dryRun?: boolean,
 *   log?: (line: string) => void,
 *   readTripEvidence?: () => { issues: object[] },
 *   securityStarts?: ReturnType<typeof import("./security-starts.mjs").securityStartsOf>,
 *   evidenceReads?: ReturnType<typeof import("./evidence-reads.mjs").evidenceReadsOf>,
 * }} deps
 * @returns {{ actions: object[], results: Array<{ action: object, status: "done" | "failed" | "skipped" | "planned", error?: string }> }}
 */
export function runSweep({
  tracker,
  engine,
  config,
  killSwitch,
  capabilities,
  clock,
  run,
  nonce,
  dryRun = false,
  log = () => {},
  readTripEvidence,
  securityStarts = null,
  evidenceReads = null,
  repo,
}) {
  // The Kill switch drains before any read: a sweep that is off reads nothing.
  const off = killSwitch !== "true";
  const read = off ? { issues: [] } : tracker.readState();
  if (!off && read.truncated?.length) {
    log(
      `notice: more than 100 open issues in ${read.truncated.join(", ")}; the rest wait for a later sweep`,
    );
  }
  for (const issue of read.issues ?? []) {
    if (issue.commentsTruncated) {
      log(`notice #${issue.number}: more than 100 comments; only the newest 100 are read`);
    }
  }
  if (!off && tracker.readHeadStatuses) {
    const heads = read.issues
      .flatMap((i) =>
        (i.pulls ?? [])
          .filter((p) => p.state !== "CLOSED" && p.state !== "MERGED")
          .map((p) => p.head),
      )
      .concat(replacedHeads(read.issues, engine))
      .filter(Boolean);
    if (heads.length) read.statuses = tracker.readHeadStatuses(heads);
  }
  if (!off && tracker.readPull) attachGateFacts(read, tracker, engine, log);
  const readControl = controlReader(tracker);
  // The gate's trip, only where the gate can merge (`on`); elsewhere nothing is read.
  if (!off && config?.merge?.mode === "on") {
    if (readControl && readTripEvidence) {
      attachTrip(read, {
        tracker: { readControl, readWriters: (logins) => tracker.readWriters(logins) },
        engine,
        readEvidence: readTripEvidence,
        autoTiers: config.merge.auto_tiers ?? ["low"],
        now: clock(),
        log,
      });
    }
  }
  if (!off) attachSpend(read, { tracker, readControl, engine, config, now: clock(), log });
  if (!off) attachIncidents(read, readControl, log);
  if (!off) attachSplitParents(read, tracker, log);
  if (!off) attachSpecParents(read, tracker, engine, log);
  if (!off) attachPullComments(read, tracker, log);
  if (!off) attachReviewHolds(read, tracker, engine, log);
  if (!off) attachFailedChecks(read, tracker, engine, log);
  if (!off && tracker.readWriters) attachWriters(read, tracker, engine, log);
  if (!off && tracker.readWriters) attachMovers(read, tracker, log);
  const now = clock();
  const nonces = sameNonces(nonce);
  const sweepWith = (securityEvidence) =>
    sweep({
      read,
      config,
      killSwitch,
      now,
      ctx: {
        engine: { name: engine.name, identity: engine.identity },
        run,
        nonce: nonces(),
        capabilities: {
          ...capabilities,
          ...(securityStarts ? { securityStart: securityStarts.capability } : {}),
          ...(securityEvidence ? { securityEvidence } : {}),
        },
      },
    });
  const capability = off ? undefined : evidenceReads?.capability(read);
  let planned = sweepWith(capability);
  const asks = planned.filter((a) => a.type === "ask-evidence");
  // What the first run named is read, and the second run's plan alone is carried out.
  if (asks.length && capability) {
    planned = sweepWith(evidenceReads.answered(capability, { asks, read, now }));
  }
  const actions = withoutUnsupportedStages(
    planned.filter((a) => a.type !== "ask-evidence"),
    engine.stages,
  );

  const results = [];
  const failed = new Set();
  // The security Claims that were not written: their starts are left out, and nothing else is.
  const unclaimed = new Set();
  const unresumed = resumesForABase(actions, read.issues ?? [], engine);
  for (const action of actions) {
    if (action.type === "notice") {
      log(`notice${action.issue ? ` #${action.issue}` : ""}: ${action.message}`);
      results.push({ action, status: "done" });
      continue;
    }
    if (failed.has(action.issue)) {
      results.push({ action, status: "skipped" });
      continue;
    }
    const unresumedClaim = unresumed.get(action.issue);
    const isStartOfIt = action.type === "start-stage" && action.claim === unresumedClaim;
    if (isStartOfIt) log(`notice #${action.issue}: ${SECURITY_START_NOTICES["claim-base"]}`);
    if (
      unresumedClaim !== undefined &&
      (isStartOfIt || (action.type === "set-state" && action.reason === "resume-claim"))
    ) {
      results.push({ action, status: "skipped" });
      continue;
    }
    if (dryRun) {
      results.push({ action, status: "planned" });
      continue;
    }
    if (securityStarts && action.type === "claim" && action.claim.stage === "security") {
      const refusal = securityStarts.refusal(action);
      if (refusal) {
        if (refusal.message) log(`notice #${action.issue}: ${refusal.message}`);
        unclaimed.add(action.claim.claim);
        results.push({ action, status: "skipped" });
        continue;
      }
    }
    if (
      action.type === "start-stage" &&
      action.stage === "security" &&
      unclaimed.has(action.claim)
    ) {
      results.push({ action, status: "skipped" });
      continue;
    }
    try {
      apply(action, { tracker, engine, clock, log, securityStarts, repo });
      results.push({ action, status: "done" });
    } catch (err) {
      // A cancel that fails does not hold the Claim: the run may already be
      // gone, and a result it still posts is ignored by its nonce.
      // Nor does a close of a superseded pull request: it never holds the task's move.
      // Nor a conflict note: no Stage starts on the head either way, and it is tried again.
      if (!["cancel-stage", "close-superseded", "conflict-note"].includes(action.type))
        failed.add(action.issue);
      const message = err instanceof Error ? err.message : String(err);
      log(`#${action.issue} ${action.type} failed: ${message}`);
      results.push({ action, status: "failed", error: message });
    }
  }
  return { actions, results };
}

/**
 * One source of nonces for both runs of a sweep: a run that asks for the same
 * task's next Claim as the run before it gets the same nonce.
 */
function sameNonces(nonce) {
  const made = new Map();
  return () => {
    const asked = new Map();
    return (issue, attempt) => {
      const key = `${issue}#${attempt}`;
      const nth = asked.get(key) ?? 0;
      asked.set(key, nth + 1);
      const at = `${key}#${nth}`;
      if (!made.has(at)) made.set(at, nonce(issue, attempt));
      return made.get(at);
    };
  };
}

/**
 * The security Claims that would be started again although they were written for a
 * confidential audit, by issue. Such a start would have no head and base, so neither
 * it nor the move that goes with it is carried out, and the Claim expires.
 */
function resumesForABase(actions, issues, engine) {
  const written = new Set(actions.filter((a) => a.type === "claim").map((a) => a.claim.claim));
  const found = new Map();
  for (const { type, stage, claim, issue: number } of actions) {
    if (type !== "start-stage" || stage !== "security" || written.has(claim)) continue;
    const issue = issues.find((i) => i.number === number);
    const hasBase = claimsOf(issue, engine).some(
      (c) =>
        c.stage === "security" &&
        c.claim === claim &&
        parseClaimBase(issue.comments.find((one) => one.id === c.commentId)?.body) !== undefined,
    );
    if (hasBase) found.set(number, claim);
  }
  return found;
}

function apply(action, { tracker, engine, clock, log, securityStarts, repo }) {
  switch (action.type) {
    case "claim": {
      // Only a confidential start has a revision, checked right before this write.
      const revision = securityStarts?.revisionOf(action.claim.claim);
      const id = tracker.claim(
        action.issue,
        revision ? withClaimBase(action.body, revision.base) : action.body,
      );
      // Read it back, fresh: a Claim stands only if ours is the oldest live one of its Stage.
      const winner = winningClaim(
        tracker.readClaim(action.issue),
        engine,
        clock(),
        action.claim.stage,
      );
      if (!winner || winner.claim !== action.claim.claim) {
        tracker.release(id, "lost-race");
        throw new ClaimLost(`Claim ${action.claim.claim} was not read back as the winner`);
      }
      // An engine that works as a person (the Orchestrate engine) also assigns the
      // task to them. Best effort: a refused assignment does not undo the Claim.
      if (engine.assignee && tracker.addAssignee) {
        try {
          tracker.addAssignee(action.issue, engine.assignee);
        } catch (error) {
          log(
            `notice #${action.issue}: could not assign ${engine.assignee} (${error instanceof Error ? error.message : error})`,
          );
        }
      }
      return;
    }
    case "release":
      // A voided Claim is rewritten whole, so the engine is its last editor again.
      return action.voided
        ? tracker.editComment(action.commentId, renderVoidedClaim(action.claimData, action.reason))
        : tracker.release(action.commentId, action.reason);
    case "edit-comment":
      return tracker.editComment(action.commentId, action.body);
    case "revert-label":
      return tracker.revertLabels(action.issue, { add: action.add, remove: action.remove });
    case "remove-label":
      return tracker.removeLabel(action.issue, action.label);
    case "add-label":
      // A label the engine adds with its evidence beside it: `factory:paused` on a refusal check,
      // `factory:needs-decision` on a sub-issue with no state, after its Decision Request.
      return tracker.revertLabels(action.issue, { add: [action.label], remove: [] });
    case "set-state":
      return tracker.setState(action.issue, action.from, action.to);
    case "comment":
    case "post-decision-request":
      return tracker.comment(action.issue, action.body);
    case "conflict-note": {
      tracker.comment(action.issue, action.body);
      // The Run Event is written once the note is: both say the same detection.
      const { issue: task, pull: pr, head, base } = action;
      log(renderRunEvent(conflictEvent({ at: clock(), task, pr, head, base })));
      return;
    }
    case "gate-comment":
      return action.commentId
        ? tracker.editComment(action.commentId, action.body)
        : tracker.postComment(action.pull, action.body);
    case "gate-update":
      return tracker.updateBranch(action.pull, action.head);
    case "write-security-pass":
      // The link names the Claim, so the next sweep reads the status as this Claim's.
      return tracker.writeStageCheck(
        action.head,
        { context: SECURITY_CONTEXT, state: "success", description: "passed" },
        `https://github.com/${repo}/issues/${action.issue}#${action.claim}`,
      );
    case "copy-stage-checks":
      for (const check of action.checks) tracker.writeStageCheck(action.head, check);
      return;
    case "split":
      return applySplit(action, tracker);
    case "enter-spec":
      // The list goes last: until it is there, the next sweep enters the spec again.
      for (const child of action.queue) {
        tracker.revertLabels(child, { add: [stateLabel("queued")], remove: [] });
      }
      return tracker.postComment(action.issue, renderSpecEnteredComment(action.children));
    case "close-superseded":
      return tracker.closePull(action.pull, action.body);
    case "close-parent":
      return tracker.closeIssue(
        action.parent,
        (action.spec ? renderSpecDoneComment : renderCloseComment)(action.children),
      );
    case "merge":
      return engine.startMerge(action);
    case "trip-marker":
    case "budget-notice":
      return tracker.postComment(action.issue, action.body);
    case "start-stage":
      try {
        if (securityStarts && action.stage === "security") {
          const revision = securityStarts.revisionOf(action.claim);
          const started = engine.startStage({ ...action, ...revision, confidential: true });
          const problem = securityStarts.record(action.claim, started?.run);
          if (problem) log(`notice #${action.issue}: ${problem}`);
          return;
        }
        return engine.startStage(action);
      } catch (error) {
        // The sweep after this one reads the notice and rebuilds, so no Attempt waits on a run that never started.
        if (error?.name === "CallerMissingError" && action.stage === REVIEW_RESPOND_STAGE) {
          return tracker.comment(action.issue, callerMissingNotice(error.file));
        }
        // The Caller went between the capability check and the dispatch: nothing ran, so the repair Claim
        // ends as a Stage infrastructure error (the first in a row is free) and the task is rebuilt.
        if (error?.name === "CallerMissingError" && action.stage === "ci-repair") {
          const repair = claimsOf({ comments: tracker.readClaim(action.issue) }, engine).find(
            (c) => c.stage === "ci-repair" && c.claim === action.claim && c.released === undefined,
          );
          if (repair) return tracker.release(repair.commentId, "error");
        }
        throw error;
      }
    case "cancel-stage":
      return engine.cancelStage(action);
    default:
      throw new Error(`unknown action type ${JSON.stringify(action.type)}`);
  }
}

const lower = (login) => String(login ?? "").toLowerCase();

/**
 * A plan's split (#508): each child not yet made is created as a queued sub-issue, every child is
 * attached to the parent, `blocked_by` (sibling titles) becomes native blocking edges, and one
 * comment lists the children. Each step is safe to run again, so a sweep that stopped half way
 * finishes the rest the next time, and no child is made twice (the core hands over the children
 * the read already holds as `existing`).
 */
function applySplit(action, tracker) {
  const numbers = new Map();
  for (const entry of action.entries) {
    numbers.set(
      entry.index,
      entry.existing ??
        tracker.createSubIssue(action.issue, {
          title: entry.title,
          body: entry.body,
          labels: entry.labels,
        }).number,
    );
  }
  for (const entry of action.entries) {
    // A child made by an earlier sweep may not be attached yet.
    if (entry.existing !== undefined) tracker.addSubIssue(action.issue, entry.existing);
  }
  // Siblings can share a title (the plan header does not forbid it), so a title names every
  // sibling that carries it: an entry that is blocked by that title waits on all of them, and
  // none is dropped. An entry never waits on itself.
  const byTitle = new Map();
  for (const entry of action.entries) {
    byTitle.set(entry.title, [...(byTitle.get(entry.title) ?? []), numbers.get(entry.index)]);
  }
  for (const entry of action.entries) {
    for (const title of entry.blocked_by) {
      const blockers = byTitle.get(title);
      if (blockers === undefined)
        throw new Error(`blocked_by names no sibling titled ${JSON.stringify(title)}`);
      for (const blocker of blockers) {
        if (blocker !== numbers.get(entry.index))
          tracker.addBlockedBy(numbers.get(entry.index), blocker);
      }
    }
  }
  tracker.postComment(
    action.issue,
    renderSplitComment({
      plan: action.plan,
      children: action.entries.map((e) => ({ number: numbers.get(e.index), title: e.title })),
    }),
  );
}

/**
 * The comments of each pull request that could be closed as superseded (#685): an open pull
 * request of the task on an earlier Attempt's branch, while a later Attempt's pull request is
 * open too. The core closes one only when it has read its comments, so a failed read leaves
 * `comments` unset and the pull request is left alone this sweep.
 */
function attachPullComments(read, tracker, log) {
  if (typeof tracker.readComments !== "function") return;
  for (const issue of read.issues ?? []) {
    const labels = issue.labels ?? [];
    const attemptOf = (p) => attemptOfBranch(p.branch, issue.number);
    const open = (issue.pulls ?? []).filter((p) => p.state === "OPEN" && attemptOf(p) !== null);
    if (open.length < 2) continue;
    const newest = open.reduce((a, b) => (attemptOf(b) > attemptOf(a) ? b : a));
    // Only where the core can plan a close: a verified head in building, or review and checking.
    const planned =
      labels.includes("factory:reviewing") ||
      labels.includes("factory:checking") ||
      (labels.includes("factory:building") && newest.ci === "SUCCESS");
    if (!planned || newest.fork !== false) continue;
    for (const p of open) {
      if (p === newest || p.fork !== false) continue;
      try {
        p.comments = tracker.readComments(p.number);
      } catch (error) {
        log(
          `notice #${issue.number}: the comments of pull request #${p.number} could not be read (${error instanceof Error ? error.message : error}); it is not closed this sweep`,
        );
      }
    }
  }
}

const ENGINE_REPORT_TITLE = "**Agent-kit review report**";

/**
 * Whether the declined Blocking threads are all that fails a review: for each open pull request
 * of a task in review or checks whose head carries the engine's failed `factory/review`, the
 * newest Review report the engine wrote for that head, read by its strict header. The count
 * lands on the pull request as `reviewHeld`; a head with no such report, an unreadable one, or
 * a failed read leaves it unset, so the task is answered as any failed review is.
 */
function attachReviewHolds(read, tracker, engine, log) {
  if (typeof tracker.readComments !== "function") return;
  const bare = (login) => lower(login).replace(/\[bot\]$/, "");
  for (const issue of read.issues ?? []) {
    const labels = issue.labels ?? [];
    if (!labels.includes("factory:reviewing") && !labels.includes("factory:checking")) continue;
    for (const pull of issue.pulls ?? []) {
      if (pull.state !== "OPEN" || !pull.head) continue;
      const failed = (read.statuses?.[pull.head] ?? []).some(
        (s) =>
          s?.context === REVIEW_CONTEXT &&
          s.state === "failure" &&
          bare(s.creator) === bare(engine.identity),
      );
      if (!failed) continue;
      try {
        const report = tracker
          .readComments(pull.number)
          .filter(
            (c) =>
              bare(c.author) === bare(engine.identity) &&
              String(c.body ?? "").startsWith(ENGINE_REPORT_TITLE) &&
              parseReviewHeader(c.body)?.head === pull.head,
          )
          .at(-1);
        const held = parseReviewHeader(report?.body)?.held;
        if (held > 0) pull.reviewHeld = held;
      } catch (error) {
        log(
          `notice #${issue.number}: the Review report of pull request #${pull.number} could not be read (${error instanceof Error ? error.message : error}); its failed review is answered as any is`,
        );
      }
    }
  }
}

/**
 * The names of the failed checks on each red build head (#707), for the core's `ci-failed`
 * note: only the open pull request of a `building` task on its live build Claim's Attempt branch, whose rollup is
 * `FAILURE` or `ERROR`, so the main read stays narrow. Names are read, never what a check
 * printed. A failed read, or a red head with no failed check named, leaves `failedChecks`
 * unset: the note says the names could not be read, and the move is never held up.
 */
function attachFailedChecks(read, tracker, engine, log) {
  if (typeof tracker.readFailedChecks !== "function") return;
  for (const issue of read.issues ?? []) {
    if (!(issue.labels ?? []).includes("factory:building")) continue;
    // Only the live build Claim's Attempt: an earlier Attempt's red pull request stays open
    // while the rebuild runs, and the core never answers a Claim with it.
    const live = claimsOf(issue, engine)
      .filter((c) => c.stage === "build" && c.released === undefined)
      .at(-1);
    if (!live) continue;
    const branch = `factory/${issue.number}/attempt-${live.attempt}`;
    for (const p of issue.pulls ?? []) {
      if (p.state !== "OPEN" || p.fork !== false || p.branch !== branch) continue;
      if (p.ci !== "FAILURE" && p.ci !== "ERROR") continue;
      try {
        const names = tracker.readFailedChecks(p.head);
        if (Array.isArray(names) && names.length) p.failedChecks = names;
        else throw new Error("no failed check is named");
      } catch (error) {
        log(
          `notice #${issue.number}: the failed checks of pull request #${p.number} could not be read (${error instanceof Error ? error.message : error})`,
        );
      }
    }
  }
}

/**
 * The parents of the children that may close them (#508): for each child in `ready-to-merge` or
 * `merged`, its parent's state, comments and sub-issues (`read.splitParents`). A failed read is
 * carried as `{ error }`: that parent is not closed this sweep.
 */
function attachSplitParents(read, tracker, log) {
  if (typeof tracker.readSplitParent !== "function") return;
  const parents = new Set();
  for (const issue of read.issues ?? []) {
    const labels = issue.labels ?? [];
    if (!labels.includes("factory:ready-to-merge") && !labels.includes("factory:merged")) continue;
    const mark = typeof issue.body === "string" ? parseChildMarker(issue.body) : null;
    if (mark) parents.add(mark.parent);
  }
  if (parents.size === 0) return;
  read.splitParents = {};
  for (const parent of [...parents].sort((a, b) => a - b)) {
    try {
      read.splitParents[parent] = tracker.readSplitParent(parent);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      read.splitParents[parent] = { error: message };
      log(`notice #${parent}: the parent of a split could not be read (${message})`);
    }
  }
}

/**
 * The parents a spec is judged by (`read.specParents`): each open marked spec with sub-issues, to
 * enter or close it; the parent of a sub-issue the engine queued that no earlier sweep has
 * taken as an entry; and the parent of a sub-issue that may have to be held to one level. A
 * failed read is carried as `{ error }`.
 */
function attachSpecParents(read, tracker, engine, log) {
  if (typeof tracker.readSplitParent !== "function") return;
  const isEngine = (login) =>
    lower(login).replace(/\[bot\]$/, "") === lower(engine.identity).replace(/\[bot\]$/, "");
  const issues = read.issues ?? [];
  const numbers = new Set(issues.map((i) => i.number));
  const specs = issues.filter(isTendedSpec).map((i) => i.number);
  const asked = issues
    .filter(
      (i) => engineQueued(i, isEngine) && !numbers.has(i.parent) && !queuedByEntry(i, { isEngine }),
    )
    .map((i) => i.parent);
  const nested = issues
    .filter((i) => needsSpecParent(i, isEngine) && !numbers.has(i.parent))
    .map((i) => i.parent);
  for (const parent of [...new Set([...specs, ...asked, ...nested])].sort((a, b) => a - b)) {
    read.specParents ??= {};
    try {
      read.specParents[parent] = tracker.readSplitParent(parent);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      read.specParents[parent] = { error: message };
      log(`notice #${parent}: its sub-issues could not be read (${message})`);
    }
  }
}

/**
 * Who has write access, for each queued issue that holds a Decision Request:
 * the sweep counts a reply only from them. A queued issue is the one a person
 * just re-queued, so its replies are judged; so are those of a task that waits for a
 * decision or has a command comment, which `/agent approve` and `/agent stop` act on. A failed
 * read leaves `writers` unset, which the core reads as "cannot judge yet".
 */
function attachWriters(read, tracker, engine, log) {
  const isEngine = (login) =>
    lower(login).replace(/\[bot\]$/, "") === lower(engine.identity).replace(/\[bot\]$/, "");
  const cache = new Map();
  for (const issue of read.issues ?? []) {
    const labels = issue.labels ?? [];
    const waiting = labels.includes("factory:queued") || labels.includes("factory:needs-decision");
    const commanded = (issue.comments ?? []).some(
      (c) => !isEngine(c.author) && parseAgentCommand(c.body) !== null,
    );
    if (!waiting && !commanded) continue;
    if (!latestDecisionRequest(issue.comments, isEngine)) continue;
    const logins = [
      ...new Set((issue.comments ?? []).map((c) => c.author).filter((a) => a && !isEngine(a))),
    ];
    try {
      const unknown = logins.filter((l) => !cache.has(lower(l)));
      const writers = new Set(tracker.readWriters(unknown).map(lower));
      for (const login of unknown) cache.set(lower(login), writers.has(lower(login)));
      issue.writers = logins.filter((l) => cache.get(lower(l)));
    } catch (error) {
      log(
        `notice #${issue.number}: write access could not be read (${error instanceof Error ? error.message : error}); its Decision Request is not judged this sweep`,
      );
    }
  }
}

/**
 * Who has write access, among the people who moved the labels now on each issue
 * (read from its timeline): a label move is a Human move only by one of them
 * (ADR 0038). A failed read leaves `writers` unset, which the core reads as
 * "cannot judge yet".
 */
function attachMovers(read, tracker, log) {
  const timed = (read.issues ?? []).filter((i) => Array.isArray(i.timeline));
  if (timed.length === 0) return;
  const logins = [...new Set(timed.flatMap(moverLogins))];
  try {
    read.writers = logins.length ? tracker.readWriters(logins) : [];
  } catch (error) {
    log(
      `notice: write access of the people who moved labels could not be read (${error instanceof Error ? error.message : error}); labels are not judged this sweep`,
    );
  }
}

/**
 * The Daily cap's reads, only when a cap is named: the release comments posted since 00:00 UTC
 * (`read.spend`) and the Factory control issue with its comments (`read.control`, where the
 * notices go). A read that fails is carried as `{ error }`, which the core reads as "no new
 * Claim this sweep".
 */
function attachSpend(read, { tracker, readControl, engine, config, now, log }) {
  const cap = effectiveCap({ budget: config?.budget, override: config?.daily_override });
  if (cap.none || cap.error) {
    if (cap.error) log(`notice: the Daily cap is not readable (${cap.error}): no new Claim`);
    return;
  }
  const since = new Date(budgetDayStart(now)).toISOString().replace(/\.\d+Z$/, "Z");
  try {
    if (typeof tracker.readReleases !== "function")
      throw new Error("the tracker cannot read releases");
    // Only the engine's own comments have their editor read (an outsider's cannot be trusted
    // evidence anyway, and must not be able to stop the read).
    const isEngine = (login) =>
      lower(login).replace(/\[bot\]$/, "") === lower(engine.identity).replace(/\[bot\]$/, "");
    read.spend = { comments: tracker.readReleases(since, { isEngine }) };
  } catch (error) {
    read.spend = { error: error instanceof Error ? error.message : String(error) };
    log(`notice: tokens spent today could not be read (${read.spend.error}): no new Claim`);
  }
  try {
    read.control = readControl ? readControl() : null;
  } catch (error) {
    read.control = { error: error instanceof Error ? error.message : String(error) };
    log(
      `notice: the Factory control issue could not be read (${read.control.error}): no Daily cap notice`,
    );
  }
}

/**
 * One sweep's read of the Factory control issue, shared by all that need it, or null when the tracker
 * has none. A failed read is not kept: the next reader tries again, so one failure reaches one reader.
 */
function controlReader(tracker) {
  if (typeof tracker.readControl !== "function") return null;
  let kept;
  return () => (kept ??= { control: tracker.readControl() }).control;
}

/**
 * The control issue's comments, for the incident records among them (`read.incidents`). They have
 * their own field: `read.control` is the Daily cap's, and stays unset when no cap is named. A failed
 * read is carried as `{ error }`, which the core reads as no priority.
 */
function attachIncidents(read, readControl, log) {
  if (!readControl || !read.issues?.length) return;
  try {
    read.incidents = { comments: readControl()?.comments ?? [] };
  } catch (error) {
    read.incidents = { error: error instanceof Error ? error.message : String(error) };
    log(
      `notice: the Factory control issue could not be read (${read.incidents.error}): no confirmed incident gives its task priority this sweep`,
    );
  }
}
