// The sweep core: one tracker read, the config, the Kill switch and the clock
// in; an ordered list of actions out. It does no IO and reads no clock, no
// environment and no randomness of its own: the nonce of a new Claim comes from
// `ctx.nonce`, which the shell supplies (and a test fixes). It judges nothing
// about a Stage's work. The contract suite is
// scripts/factory-sweep-core.static.test.mjs over scripts/fixtures/factory/sweep/.
//
// See ADR 0034.

import { attemptOfBranch, isAttemptBranch } from "../build/attempt-branch.mjs";
import { FINDING_CAP } from "../build/findings.mjs";
import { buildFailureFor, buildQuestionsFor, widerPathsRequestFor } from "../build/notes.mjs";
import { acceptanceCriteria, checkPlanHeader, untrustedText } from "../checks/plan-header.mjs";
import { QA_CONTEXT } from "../checks/qa.mjs";
import { REVIEW_CONTEXT } from "../checks/review.mjs";
import {
  SECURITY_CONTEXT,
  securityFixed,
  securityNoResult,
  securityNotes,
  securityPassed,
  SECURITY_HELD,
  linkedClaim,
} from "../checks/security.mjs";
import { securityOutcome } from "../security/outcome.mjs";
import { engineStageCheck } from "../checks/stage-check.mjs";
import { latestPlan, planFailureFor } from "../plan/comment.mjs";
import {
  evidenceQuestion,
  judgedSecurityClaim,
  lookBeforeStart,
  otherEngineClaims,
  waitedOtherClaim,
  withSecurityComments,
  evidenceRelease,
  evidenceRunFacts,
  renderEndingNote,
  renderUnreadNote,
  securityEndingNote,
  securityUnreadNoted,
} from "./security-evidence.mjs";
import {
  ENDED_REASONS,
  holdRecordsOf,
  newestSecurityStatus,
  parseClaimBase,
  parseClaimHead,
  readdsSince,
  renderHoldRecord,
  withReadds,
  renderSecurityClaimComment,
  securityExecution,
  standingHolds,
  unknownSpending,
} from "./security-hold.mjs";
import {
  conflictHoldNotice,
  conflictNoteActions,
  mergeHeld,
  runsResolve,
  unknownMergeableNotice,
} from "./conflict.mjs";
import { fixingTasks } from "./incident-record.mjs";
import { taskPathsOverlap } from "./overlap.mjs";
import {
  SPEC_ON_TASK_MESSAGE,
  SPEC_ON_TASK_REASON,
  isTendedSpec,
  engineQueued,
  isMarkedSpec,
  queuedByEntry,
  renderSpecOnTaskNote,
  saidSpecOnTask,
  editedList,
  renderSpecIncompleteNote,
  saidSpecIncomplete,
  isSpecPlan,
  needsSpecPlan,
  specEntry,
  specProgress,
} from "./spec.mjs";
import {
  checkRefusal,
  refusalPauseActions,
  refusalReason,
  releaseRefusal,
} from "./refusal-pause.mjs";
import {
  CHILD_LABELS,
  NESTED_SPEC_TITLE,
  SPLIT_TOO_DEEP_TITLE,
  parseChildMarker,
  parseSplitComment,
  renderChildBody,
  splitTooDeepRequest,
} from "./split.mjs";
import {
  answerReading,
  latestDecisionRequest,
  nameAnswers,
  parseAnswers,
  readAnswers,
  readStop,
} from "../decision/answers.mjs";
import {
  budgetFits,
  budgetPercent,
  budgetStageCap,
  budgetDayStart,
  effectiveCap,
  noticeDue,
  renderBudgetNotice,
  todaysReleases,
  tokensSpent,
} from "../budget/budget.mjs";
import { limitKeyOf, stageSpendsTokens, taskSizeOf, TOKEN_STAGES } from "../limits/limits.mjs";
import { decisionForPlan } from "../decision/plan.mjs";
import { renderResolutionsRequest } from "../decision/resolutions.mjs";
import { renderReviewRespondRequest, reviewRespondChoice } from "../decision/review-respond.mjs";
import { parseDecisionRequest, renderDecisionRequest } from "../decision/request.mjs";
import { stoppedRequest } from "../decision/stopped.mjs";
import { gateActions } from "../gate/task.mjs";
import { evidenceOf } from "../labels/evidence.mjs";
import { judgedModifierMove, reconcileIssue } from "../labels/reconcile.mjs";
import { restartsOf } from "../labels/revert.mjs";
import { applyVoid, editedByOther } from "../labels/voided.mjs";
import {
  ciFailedMarker,
  hasNote,
  noteMarker,
  parseClaim,
  renderClaimComment,
  renderRepairSettled,
} from "./markers.mjs";
import { inheritedHold } from "./inherited-hold.mjs";
import { repairHandoffs } from "./repair-handoff.mjs";
import {
  buildAttemptOf,
  repairHandoffPlan,
  repairLabelMove,
  strayRelease,
  strayRepairClaims,
} from "./repair-dispatch.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "./marker-version.mjs";
import { parseReleaseComment } from "../claims/release.mjs";
import {
  hasCallerMissingNote,
  REVIEW_RESPOND_STAGE,
  reviewRespondOutcome,
  reviewResponseNotes,
  reviewResponseRefusals,
  runsReviewRespond,
} from "./review-response-notes.mjs";
import {
  resolutionsRequestOf,
  resolveAsked,
  resolvedNotes,
  resolveFailed,
  successfulResolutions,
} from "./resolve-notes.mjs";
import {
  CLAIM_GRACE_MINUTES,
  CONFIDENTIAL_CLAIM_EXTRA_MINUTES,
  DEFAULT_CONFIG,
  READY_LABEL,
  HELD_STATES,
  RUNNING_STATES,
  STAGE_OF_STATE,
  PAUSED_LABEL,
  SPEC_LABEL,
  buildBranch,
  stateLabel,
  stateOfLabel,
} from "./states.mjs";

const sweepBare = (login) =>
  String(login ?? "")
    .replace(/\[bot\]$/, "")
    .toLowerCase();

/** The highest Attempt number among the Claims of one Stage, or 0. */
const lastAttempt = (claims, stage) =>
  Math.max(0, ...claims.filter((c) => c.stage === stage).map((c) => c.attempt));

/** The open pull request of the task's newest build Attempt, on that Attempt's own branch. */
const buildPullOf = (issue, claims) => {
  const lastBuild = claims.filter((c) => c.stage === "build").at(-1);
  return lastBuild
    ? (issue.pulls ?? []).find(
        (p) => p.state === "OPEN" && p.branch === buildBranch(issue.number, lastBuild.attempt),
      )
    : undefined;
};

/**
 * The open pull request of the build Attempt an originating Claim worked on: its own for a build, else
 * the newest build Attempt before it. A later build Attempt never changes which one an older repair is judged by.
 */
const originPullOf = (issue, claims, origin) => {
  const attempt = buildAttemptOf(claims, origin);
  return attempt === undefined
    ? undefined
    : (issue.pulls ?? []).find(
        (p) => p.state === "OPEN" && p.branch === buildBranch(issue.number, attempt),
      );
};

/** The note reason of the engine's comment on a pull request that a rebuild's pull request replaced. */
const supersededReason = (by) => `superseded-by-${by}`;

/** Whether the engine has already said, on this pull request, that pull request `by` replaced it. */
const supersededBy = (pull, isEngine, by) =>
  (pull.comments ?? []).some((c) => isEngine(c.author) && hasNote(c.body, supersededReason(by)));

/**
 * The closes of a rebuild's superseded pull requests (#685): once the newest Attempt's pull
 * request is open and verified, every other OPEN pull request on an earlier Attempt's branch of
 * this task is closed, with one fixed comment naming the replacement. Only a pull request that is
 * provably the Factory's is closed: its head branch is `factory/<issue>/attempt-<m>` (m lower
 * than the newest Attempt), it is not from a fork (`fork` is read as `false`), and its comments
 * were read. One the engine already commented on for this same replacement is not closed again:
 * a person reopened it. Branches are never deleted.
 */
const supersededClosures = (issue, claims, isEngine, newest) => {
  const attempt = claims.filter((c) => c.stage === "build").at(-1)?.attempt;
  // A replacement from a fork is not the Factory's: it closes nothing.
  if (!attempt || !newest || newest.fork !== false) return [];
  return (issue.pulls ?? [])
    .filter((p) => {
      const own = attemptOfBranch(p.branch, issue.number);
      return (
        own !== null &&
        own < attempt &&
        p.state === "OPEN" &&
        p.fork === false &&
        Array.isArray(p.comments) &&
        !supersededBy(p, isEngine, newest.number)
      );
    })
    .map((p) => ({
      type: "close-superseded",
      issue: issue.number,
      pull: p.number,
      by: newest.number,
      attempt,
      body:
        `${noteMarker(supersededReason(newest.number))}\n` +
        `This pull request was replaced by pull request #${newest.number} (Attempt ${attempt}) ` +
        `and is closed by the Factory. Its branch is kept, and a person can reopen it.`,
    }));
};

/** The most failed checks a `ci-failed` note names, and the most text of each name. */
const CI_FAILED_NAMES = 20;
const CI_FAILED_NAME_CAP = 100;

/**
 * The engine's note that red CI failed a build Attempt: the names of the failed checks
 * (names only, defused and cut: nothing a check printed), or that they could not be read,
 * and a link to the pull request's checks. The next Attempt's brief carries it.
 * `pull.failedChecks` is set by the shell only when the names were read.
 */
const ciFailedNote = (pull) => {
  const names = Array.isArray(pull.failedChecks)
    ? pull.failedChecks
        .map((n) =>
          untrustedText(String(n).replace(/\s+/g, " "), CI_FAILED_NAME_CAP).replaceAll("`", "'"),
        )
        .filter((n) => n !== "")
    : [];
  const url = String(pull.url ?? "");
  const link = /^https:\/\/[^\s()<>]+\/pull\/\d+$/.test(url)
    ? `Its checks: ${url}/checks`
    : `Its checks are on pull request #${pull.number}.`;
  const text = (count) => {
    const shown = names.slice(0, count).map((n) => `\`${n}\``);
    const more = names.length - shown.length;
    const which = names.length
      ? `The failed checks: ${shown.join(", ")}${shown.length && more > 0 ? ", and " : ""}${more > 0 ? `${more} more` : ""}.`
      : "The failed checks could not be read.";
    return `CI failed on pull request #${pull.number}, so this build Attempt failed. ${which}\n${link}`;
  };
  // The brief cuts each note to FINDING_CAP: drop names until the whole note fits, so the
  // link and the count of the names left out are never what is cut.
  let count = Math.min(names.length, CI_FAILED_NAMES);
  while (count > 0 && text(count).length > FINDING_CAP) count -= 1;
  return `${ciFailedMarker(pull.head)}\n${text(count)}`;
};

/** The `ci-failed` note a red head still lacks: one per head, whichever path ends its Attempt. */
const missingCiFailedNote = (issue, isEngine, pull) => {
  if (!/^[0-9a-f]{40}$/.test(String(pull?.head))) return null;
  const marker = ciFailedMarker(pull.head);
  const noted = (issue.comments ?? []).some(
    (c) =>
      isEngine(c.author) &&
      (String(c.body).includes(marker) ||
        String(c.body).includes(marker.replace(VERSION_TOKEN, ""))),
  );
  return noted ? null : ciFailedNote(pull);
};

/** The Stages that run from `checking`, each under its own Claim. */
const CHECK_STAGES = ["qa", "security"];
const CHECK_STAGE_NAMES = { review: "review", qa: "QA", security: "security" };
/** A head the security Stage pushed has had no review, so it gets one beside the checks. */
const FIX_HEAD_STAGES = ["review", ...CHECK_STAGES];
const CHECK_STAGE_CONTEXTS = { review: REVIEW_CONTEXT, qa: QA_CONTEXT, security: SECURITY_CONTEXT };

/** The security fix that made `head`, from the publish step's notes, or undefined. */
const fixThatMade = (issue, isEngine, head) =>
  securityNotes(issue.comments, isEngine).fixes.findLast((fix) => fix.next === head);

/**
 * The Stages of a task in `checking`. Once the security Stage has pushed a fix, a later
 * head may be one `reviewing` never saw (the fix, or a push on top of it), so review runs here too.
 */
const stagesOf = (issue, isEngine) =>
  resolvedNotes(issue.comments, isEngine).length > 0 ||
  securityNotes(issue.comments, isEngine).fixes.length > 0
    ? FIX_HEAD_STAGES
    : CHECK_STAGES;

/** The marker of the engine's note that a Stage check failed on a head. */
const checkFailedMarker = (stage, head) =>
  `<!-- factory:check-failed${VERSION_TOKEN} stage=${stage} head=${head} -->`;

/** The heads the engine has noted a failed review, QA or security check on, in the comments that `counts`. */
const failedCheckHeads = (issue, isEngine, counts) =>
  new Set(
    (issue.comments ?? [])
      .filter((c) => isEngine(c.author) && counts({ commentId: c.id }))
      .flatMap((c) =>
        [
          ...String(c.body).matchAll(
            new RegExp(
              `<!-- factory:check-failed${VERSION_PATTERN} stage=(?:review|qa|security) head=([0-9a-f]{40}) -->`,
              "g",
            ),
          ),
        ].map((m) => m[1]),
      ),
  );

const INHERITED_HOLD_TITLE = "A confirmed inherited CI failure holds this task";

/** The one Decision Request of an inherited CI failure: it rebuilds nothing and charges no Attempt. */
const inheritedHoldRequest = ({ plan, why, hours }) =>
  renderDecisionRequest({
    attempt: 1,
    plan,
    kinds: ["attempts"],
    title: INHERITED_HOLD_TITLE,
    intro:
      why === "disabled"
        ? `The base has a confirmed CI failure this task inherits, and holds are not turned on for this repository. No build started and no Attempt was counted. The task is moved to ${stateLabel("needs-decision")}.`
        : `The task has waited ${hours} hours or more on a confirmed inherited CI failure. No Attempt was counted. The task is moved to ${stateLabel("needs-decision")}.`,
    questions: [
      {
        question:
          "Should the Factory keep waiting, or should the task be investigated or redirected?",
        options: [
          "Keep waiting: queue the task again. It stays held until the failure recovers, then is judged on the current base and head.",
          "Investigate or redirect: leave the task here, or withdraw it.",
        ],
        recommendation: "1, unless the failure on the base is not being fixed.",
        evidence: "The engine's inherited-failure note on this issue.",
      },
    ],
  });

/**
 * What a red head does when a confirmed inherited failure covers its failed checks: the Claims are
 * released free (`question`) and the task goes back to `planned`, where the hold waits and asks, or
 * to `needs-decision` with the one request when that is due. Nothing is charged and nothing rebuilt.
 * Returns null when no note covers the head, which is charged as ever.
 */
const inheritedRedHead = ({ issue, isEngine, nowMs, cfg, pull, plan, from, releases }) => {
  const hold = inheritedHold({
    comments: issue.comments,
    isEngine,
    nowMs,
    enabled: cfg.inherited_holds.enabled === true,
    escalateAfterHours: cfg.inherited_holds.escalate_after_hours,
    failedChecks: Array.isArray(pull.failedChecks) ? pull.failedChecks : [],
  });
  if (hold.kind !== "ask" && hold.kind !== "hold") return null;
  const asked = (issue.comments ?? []).some(
    (c) =>
      isEngine(c.author) &&
      Date.parse(c.createdAt) >= hold.sinceMs &&
      String(c.body).includes(INHERITED_HOLD_TITLE),
  );
  const ask = hold.kind === "ask" && !asked;
  const move = {
    type: "set-state",
    issue: issue.number,
    from,
    to: ask ? "needs-decision" : "planned",
    reason: "inherited-ci-failure",
  };
  return [
    ...(ask
      ? [
          {
            type: "post-decision-request",
            issue: issue.number,
            body: inheritedHoldRequest({
              plan,
              why: hold.why,
              hours: cfg.inherited_holds.escalate_after_hours,
            }),
          },
        ]
      : []),
    ...releases,
    move,
  ];
};

const REPAIR_AWAIT_TITLE = "A finished CI repair has no green check";

/** How long a repair that ended `done` may wait for green CI on its pull request before a person is asked. */
export const REPAIR_CI_WAIT_HOURS = 2;

/** The one Decision Request of a repair that ended `done` with no green CI to show for it: no Attempt is counted. */
const repairAwaitRequest = ({ plan, pull }) =>
  renderDecisionRequest({
    attempt: 1,
    plan,
    kinds: ["attempts"],
    title: REPAIR_AWAIT_TITLE,
    intro: `The CI repair ended, but ${
      pull
        ? `pull request #${pull.number} has no green CI after the wait`
        : "the build Attempt's pull request is missing or closed"
    }. No Attempt was counted for it. The task is moved to ${stateLabel("needs-decision")}.`,
    questions: [
      {
        question: "Should the Factory plan and build this task again, or should it stop?",
        options: [
          "Build again: the task is queued again and judged afresh.",
          "Stop: leave the task here, or withdraw it.",
        ],
        recommendation: "1, after you have looked at the pull request and its checks.",
        evidence: "The engine's handoff note and the repair Claim on this issue.",
      },
    ],
  });

/** The one Decision Request of a security suggestion (ADR 0055). It names no finding. */
const securitySuggestionRequest = ({ attempt, plan, pull }) =>
  renderDecisionRequest({
    attempt,
    plan,
    kinds: ["security"],
    title: "The security Stage has a change a person must apply",
    intro: `The security Stage has a change for pull request #${pull} that the Factory does not push, because it touches a file only a person may change. The task is moved to ${stateLabel("needs-decision")}. No Attempt is counted.`,
    questions: [
      {
        question: "Should the Factory plan and build this task again?",
        options: [
          "Yes: the task is queued again and the plan Stage runs again.",
          "No: I will apply the change to the pull request and merge it myself, or withdraw the task.",
        ],
        recommendation: "2, after you have read the review suggestions on the pull request.",
        evidence: `The review suggestions on pull request #${pull}.`,
      },
    ],
  });

/** The note of a failed check for a delivered report that a person judges. It says nothing of what the report holds. */
const securityDeliveredNote = (pull) =>
  `The security audit of pull request #${pull} delivered a report that a person has to judge.`;

/** The one Decision Request for it. No answer starts an audit of the same head. */
const securityDeliveredRequest = ({ attempt, plan, pull }) =>
  renderDecisionRequest({
    attempt,
    plan,
    kinds: ["security"],
    title: "A delivered security report needs a person",
    intro: `The security audit of pull request #${pull} delivered a report that a person has to judge. The task is moved to ${stateLabel("needs-decision")}.`,
    questions: [
      {
        question: "Should the Factory plan and build this task again?",
        options: [
          "Yes: the task is queued again and the plan Stage runs again.",
          "No: I will deal with the pull request myself, or withdraw the task.",
        ],
        recommendation: "2, after you have read the delivered report.",
        evidence: "The delivered report.",
      },
    ],
  });

/**
 * An expired Claim (or, with `reason` `paused`, a Claim on a task a person
 * paused): the Stage run is cancelled by its nonce, then the Claim is released
 * with that reason. Cancelling first means a run that is still going cannot
 * answer a Claim that is gone; one that already ended is not an error.
 */
const cancelAndRelease = (issue, claim, reason = "expired") => [
  { type: "cancel-stage", issue: issue.number, stage: claim.stage, claim: claim.claim },
  {
    type: "release",
    issue: issue.number,
    commentId: claim.commentId,
    reason,
    // A voided Claim is rewritten, not just edited: its text may already say released.
    ...(claim.voided
      ? {
          voided: true,
          claimData: {
            engine: claim.engine,
            claim: claim.claim,
            stage: claim.stage,
            attempt: claim.attempt,
            run: claim.run,
            expires: claim.originalExpires,
          },
        }
      : {}),
  },
];

const toMs = (clock) => (clock instanceof Date ? clock.getTime() : new Date(clock).getTime());

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

/** The effective config: the defaults, with the Consumer's values laid over them. */
export function effectiveConfig(config = {}) {
  return {
    ...DEFAULT_CONFIG,
    ...config,
    limits: {
      ...DEFAULT_CONFIG.limits,
      ...(config.limits ?? {}),
      // With no row of its own, the resolve Stage lasts as long as an `s` build.
      ...(config.limits?.resolve === undefined && config.limits?.build?.s?.minutes !== undefined
        ? { resolve: { minutes: config.limits.build.s.minutes } }
        : {}),
      // The build row is keyed by Task size: a size the config leaves out keeps its default.
      build: { ...DEFAULT_CONFIG.limits.build, ...(config.limits?.build ?? {}) },
    },
    merge: { ...DEFAULT_CONFIG.merge, ...(config.merge ?? {}) },
    inherited_holds: { ...DEFAULT_CONFIG.inherited_holds, ...(config.inherited_holds ?? {}) },
    ci_repair: { ...(config.ci_repair ?? {}) },
  };
}

/** The Claims in an issue's comments that the engine wrote, oldest first. */
export function claimsOf(issue, engine) {
  const out = [];
  for (const comment of issue.comments ?? []) {
    if (sweepBare(comment.author) !== sweepBare(engine.identity)) continue;
    const claim = parseClaim(comment.body);
    if (!claim || claim.engine !== engine.name) continue;
    // Evidence last edited by someone else is void: a voided Claim is expired.
    if (comment.voided) {
      const { released: _released, ...rest } = claim;
      out.push({
        ...rest,
        originalExpires: claim.expires,
        expires: "1970-01-01T00:00:00Z",
        voided: true,
        commentId: comment.id,
        createdAt: comment.createdAt,
      });
      continue;
    }
    out.push({ ...claim, commentId: comment.id, createdAt: comment.createdAt });
  }
  return out;
}

const stateLabels = (issue) => (issue.labels ?? []).filter((label) => stateOfLabel(label) !== null);

/**
 * A spec issue is never a Factory task: one a person marked that has no Factory state, or one
 * with sub-issues of its own and no Claim of the engine on it.
 */
const isSpecIssue = (issue, engine) =>
  isMarkedSpec(issue) || ((issue.subIssueCount ?? 0) > 0 && claimsOf(issue, engine).length === 0);

const stateOf = (issue) => {
  const names = stateLabels(issue);
  return names.length === 1 ? stateOfLabel(names[0]) : null;
};

/**
 * The issues the sweep works on, spec issues left out. Queued tasks are taken oldest
 * `factory:queued` first: by the time of the latest event that added the label (a restart counts
 * from its own), then by number. They fill the places the queued issues held, so no other state
 * changes its turn. The tasks numbered in `first` go before every other task that may need a free
 * Slot, and behind the ones ahead of those, which hold a Slot already and keep their turn at the
 * Daily cap. The sweep and `budgetOf` walk the same order.
 */
function eligibleIssues(read, engine, first = new Set()) {
  const queuedAt = (issue) => {
    const times = (issue.timeline ?? [])
      .filter((e) => e.kind === "labeled" && e.label === stateLabel("queued"))
      .map((e) => Date.parse(e.at))
      .filter(Number.isFinite);
    return times.length ? Math.max(...times) : Infinity;
  };
  const eligible = [...(read.issues ?? [])]
    .sort((a, b) => a.number - b.number)
    .filter((issue) => !isSpecIssue(issue, engine));
  const queuedOldestFirst = eligible
    .filter((i) => stateOf(i) === "queued")
    .sort((a, b) => queuedAt(a) - queuedAt(b) || a.number - b.number);
  let nextQueued = 0;
  const ordered = eligible.map((i) =>
    stateOf(i) === "queued" ? queuedOldestFirst[nextQueued++] : i,
  );
  if (first.size === 0) return ordered;
  const others = ordered.filter((i) => !first.has(i.number));
  const at = ordered.findIndex((i) => first.has(i.number) || needsSlot(read, i));
  others.splice(at, 0, ...ordered.filter((i) => first.has(i.number)));
  return others;
}

/**
 * Whether the task may need a free Slot now. One at the merge gate does only while the gate sees its
 * head conflict: it can then be resolved, which takes a Slot, but never merged, so the gate's one
 * merge a sweep keeps its order.
 */
const needsSlot = (read, issue) =>
  issue.state !== "CLOSED" &&
  !(issue.labels ?? []).includes(PAUSED_LABEL) &&
  (["queued", "planned"].includes(stateOf(issue)) ||
    (stateOf(issue) === "ready-to-merge" && read.gate?.byIssue?.[issue.number]?.conflict === true));

/** The tasks that fix a confirmed incident (`read.incidents`) and may need a free Slot now. */
function slotPriority(read, engine, nowMs) {
  const fixing = fixingTasks({
    comments: read.incidents?.comments,
    isEngine: (login) => sweepBare(login) === sweepBare(engine.identity),
    nowMs,
  });
  return new Set(
    (read.issues ?? [])
      .filter((i) => fixing.has(i.number) && needsSlot(read, i))
      .map((i) => i.number),
  );
}

/** The Task size a build would run at: the plan's, raised by any `A<n>: size m|l` after it,
 * or the number of such an option (whoever wrote it, so the reservation is never smaller than
 * the run's cap). Undefined if the plan cannot be read: the reservation takes the largest size. */
function taskSizeFor(issue, isEngine) {
  const plan = latestPlan(issue.comments, isEngine);
  const checked = plan ? checkPlanHeader(plan.data, { trusted: true }) : null;
  if (!checked?.ok) return undefined;
  const comments = issue.comments ?? [];
  const planAt = comments.findIndex((c) => String(c.id) === String(plan.commentId));
  const answers = [];
  let questions = [];
  for (const comment of comments.slice(planAt + 1)) {
    if (isEngine(comment.author)) {
      questions = parseDecisionRequest(comment.body)?.questions ?? questions;
      continue;
    }
    for (const [n, answer] of parseAnswers(comment.body)) {
      const options = questions.find((q) => q.n === n)?.options ?? [];
      answers.push({ n, ...answerReading(answer, options) });
    }
  }
  const sized = taskSizeOf({ header: checked.header, answers });
  return sized.size;
}

/** Whether a Claim has no release mark (a voided Claim lost its mark in `claimsOf`). */
const isUnreleased = (claim) => claim.released === undefined;

/** Whether a Claim is live at `nowMs`: not released, and not expired. The one place that says so. */
const isLiveClaim = (claim, nowMs) => isUnreleased(claim) && Date.parse(claim.expires) > nowMs;

/** The minutes a Stage's Claim lasts: `limits.<stage>.minutes`; for build, the row of the
 * task's Task size (the largest when the plan cannot be read, as the Daily cap does). */
function stageMinutes(cfg, stage, view, isEngine) {
  const key = limitKeyOf(stage);
  const row = cfg.limits[key];
  if (stage !== "build") return row?.minutes ?? DEFAULT_CONFIG.limits[key].minutes;
  const size = view ? taskSizeFor(view, isEngine) : undefined;
  const sizes = size ? [size] : ["s", "m", "l"];
  return Math.max(...sizes.map((z) => row?.[z]?.minutes ?? DEFAULT_CONFIG.limits.build[z].minutes));
}

/**
 * The Daily cap's admission rule (ADR 0042, #719), pure: whether a new Claim of `stage` may start
 * under `budget`, and when it may not, why. The one place that says so: `admit()` in `sweep()`
 * calls it and then reserves; the Factory dashboard calls it per Stage and shows the answer. It
 * reads `budget` and mutates nothing; it reads no tracker and no clock.
 *
 * @param {Budget} budget what `budgetOf()` returned (not null)
 * @param {string} stage the Stage that would start
 * @param {{ issue?: number, keepHeld?: boolean }} [options] `issue`: the task's number (absent for
 *   a new task); `keepHeld`: what the issue already holds is not counted against it (the task's
 *   other Stage check is still running)
 * @returns {{ fits: true, kind: "fits", own: number, held: number, reason: null }
 *   | { fits: false, kind: "blocked" | "unreadable" | "spent" | "does-not-fit", own: number | null, held: number, reason: string }}
 *   `own` is what the Stage would hold; `held` what the issue holds now; `reason` the wait message
 */
export function admissionOf(budget, stage, { issue, keepHeld = false } = {}) {
  const held = issue === undefined ? 0 : (budget.reservedBy?.get(issue) ?? 0);
  if (budget.blocked) {
    return {
      fits: false,
      kind: "blocked",
      own: null,
      held,
      reason: `${budget.blocked}: no new Claim until it can be read`,
    };
  }
  const own = budget.capFor(stage, issue);
  if (own === null) {
    return {
      fits: false,
      kind: "unreadable",
      own,
      held,
      reason: `the ${stage} Stage's token cap is not readable: the task waits`,
    };
  }
  const reserved = budget.reservedTotal - (keepHeld ? 0 : held);
  if (budgetFits({ cap: budget.cap, spent: budget.spent, reserved, own })) {
    return { fits: true, kind: "fits", own, held, reason: null };
  }
  return budget.spent >= budget.cap
    ? {
        fits: false,
        kind: "spent",
        own,
        held,
        reason: `the Daily cap (${budget.cap} tokens, ${budget.source}) is spent: no new Claim until 00:00 UTC`,
      }
    : {
        fits: false,
        kind: "does-not-fit",
        own,
        held,
        reason: `the ${stage} Stage (cap ${own}) does not fit the Daily cap: ${budget.spent} spent + ${reserved} reserved of ${budget.cap} tokens (${budget.source}): the task waits`,
      };
}

/**
 * The Daily cap's reservation (ADR 0042), pure: what is spent today and what the Stages still
 * running hold, from one tracker read. The sweep calls it once and goes on reserving on its own
 * copy; a caller that only reads it (the Factory dashboard) gets the numbers before any new Claim.
 * It reads no tracker, no clock and writes nothing: the `read`, the `config` and `now` are its input.
 *
 * @typedef {object} Budget
 * @property {number} cap the Daily cap, in tokens
 * @property {string} source where the cap came from (`budget.daily_tokens` or the owner's variable)
 * @property {string[]} notify who the notice names
 * @property {string | null} blocked why no new Claim may start (the cap or the spend cannot be read), else null
 * @property {number} spent tokens spent today, a missing total at its full cap
 * @property {number} reservedTotal what the Stages still running hold, the sum of `reservedBy`
 * @property {Map<number, number>} reservedBy tokens held, by issue number
 * @property {Map<number, Map<string, number>>} [heldBy] tokens held, by issue number and Stage (absent while `blocked`)
 * @property {(stage: string, issue: number) => number | null} [capFor] what a Stage of an issue would hold (absent when `blocked` before the Stage caps are read)
 *
 * @param {{ read: object, config?: object, engine: { name: string, identity: string, stages?: string[] }, now: Date | number | string }} input
 * @returns {Budget | null} null when no cap is named
 */
export function budgetOf({ read, config, engine, now }) {
  const nowMs = toMs(now);
  const isEngine = (login) => sweepBare(login) === sweepBare(engine.identity);
  const issues = eligibleIssues(read, engine, slotPriority(read, engine, nowMs));
  const cap = effectiveCap({ budget: config?.budget, override: config?.daily_override });
  if (cap.none) return null;
  const state = {
    cap: cap.cap,
    source: cap.source,
    notify: cap.notify,
    blocked: cap.error ? `the Daily cap is not readable: ${cap.error}` : null,
    spent: 0,
    reservedBy: new Map(),
    reservedTotal: 0,
  };
  if (state.blocked) return state;
  if (!read.spend || read.spend.error || !Array.isArray(read.spend.comments)) {
    state.blocked = `tokens spent today could not be read${read.spend?.error ? ` (${read.spend.error})` : ""}`;
    return state;
  }
  const limits = config?.budget?.limits;
  const views = new Map(issues.map((i) => [i.number, applyVoid(i, isEngine)]));
  const sizes = new Map();
  const sizeFor = (number) => {
    // A release on an issue the sweep did not read (a closed one) has no plan to read: the
    // largest size stands.
    if (!sizes.has(number)) {
      sizes.set(number, views.has(number) ? taskSizeFor(views.get(number), isEngine) : undefined);
    }
    return sizes.get(number);
  };
  // What a Stage run is charged when its total is missing, unknown or edited: its full cap,
  // except a Stage that spends no tokens (QA). A Stage the engine does not run is still
  // charged: it may have run earlier today, and tampering must never save budget.
  const spendCapFor = (stage, number) =>
    !stageSpendsTokens(stage)
      ? 0
      : budgetStageCap({
          limits,
          stage: limitKeyOf(stage),
          size: stage === "build" ? sizeFor(number) : undefined,
        });
  // What a Stage still running holds: also nothing for a Stage the engine does not run (its own
  // list of Stages, `engine.stages`; an engine with no list runs every Stage), which cannot run.
  const engineStages = Array.isArray(engine.stages) ? engine.stages : null;
  const capFor = (stage, number) =>
    engineStages && !engineStages.includes(stage) ? 0 : spendCapFor(stage, number);
  state.capFor = capFor;
  // A voided Claim (edited by someone else) is no evidence of its stage: it counts the largest
  // Stage cap. Null when a cap cannot be read.
  const worstSpendStage = (number) => {
    let worst = { stage: "build", cap: -1 };
    for (const stage of TOKEN_STAGES) {
      const cap = spendCapFor(stage, number);
      if (cap === null) return null;
      if (cap > worst.cap) worst = { stage, cap };
    }
    return worst.stage;
  };
  // What each running Stage of an issue holds: `Map<issue, Map<stage, tokens>>`.
  const heldBy = new Map();
  state.heldBy = heldBy;
  const hold = (number, stage, tokens) => {
    const stages = heldBy.get(number) ?? new Map();
    stages.set(stage, (stages.get(stage) ?? 0) + tokens);
    heldBy.set(number, stages);
    state.reservedBy.set(number, (state.reservedBy.get(number) ?? 0) + tokens);
  };
  const releases = todaysReleases({ comments: read.spend.comments, isEngine, nowMs });
  const dayStart = budgetDayStart(nowMs);
  const missing = [];
  for (const raw of issues) {
    const view = views.get(raw.number);
    const claimsHere = claimsOf(view, engine);
    const paused = (view.labels ?? []).includes(PAUSED_LABEL);
    for (const claim of claimsHere) {
      const key = `${claim.stage}:${claim.claim}`;
      const live = isLiveClaim(claim, nowMs);
      if (live && !paused && !releases.has(key)) {
        const own = capFor(claim.stage, raw.number);
        if (own === null) {
          state.blocked = `the ${claim.stage} Stage's token cap is not readable`;
          return state;
        }
        hold(raw.number, claim.stage, own);
      } else if (claim.voided && Date.parse(claim.createdAt) >= dayStart) {
        // Edited by someone else: void, and what it says of its stage, nonce and release is no
        // evidence, so no release covers it and it counts the largest Stage cap.
        const stage = worstSpendStage(raw.number);
        if (stage === null) {
          state.blocked = "a Stage's token cap is not readable";
          return state;
        }
        missing.push({ stage, issue: raw.number });
      } else if (
        // On a paused task, a Claim whose release waits holds nothing and has no total yet.
        (!live ||
          (paused &&
            claim.stage === "security" &&
            securityEndingNote(view.comments, isEngine, claim.claim))) &&
        claim.released !== "lost-race" &&
        Date.parse(claim.createdAt) >= dayStart &&
        !releases.has(key)
      ) {
        // A run today that left no total counts at its full cap.
        missing.push({ stage: claim.stage, issue: raw.number });
      }
    }
    // A task in `checking` has its QA and security Stages running until their checks answer.
    // The Claim loop above already holds a Stage with a live Claim; with no pull request head,
    // or one that conflicts or may, nothing starts, so nothing is held.
    const pull =
      stateOfLabel(stateLabels(view)[0] ?? "") === "checking" && !paused
        ? buildPullOf(view, claimsHere)
        : null;
    if (pull?.head && !mergeHeld(pull)) {
      const statuses = read.statuses?.[pull.head];
      const stages = stagesOf(view, isEngine);
      for (const stage of stages) {
        const check = engineStageCheck(statuses, CHECK_STAGE_CONTEXTS[stage], isEngine);
        if (check && check.state !== "pending") continue;
        if (heldBy.get(raw.number)?.has(stage)) continue;
        const own = capFor(stage, raw.number);
        if (own === null) {
          state.blocked = `the ${stage} Stage's token cap is not readable`;
          return state;
        }
        hold(raw.number, stage, own);
      }
    }
  }
  // Claims on issues the sweep did not read (closed ones, a split parent that lost its state
  // label): the same rules as above, from the Claim comments the spend read keeps.
  for (const comment of read.spend.comments) {
    if (!isEngine(comment.author) || views.has(comment.issue)) continue;
    const claim = parseClaim(comment.body);
    if (!claim || claim.engine !== engine.name) continue;
    const createdAt = Date.parse(comment.createdAt);
    if (!(createdAt >= dayStart)) continue;
    // A Claim someone else edited is void (the read names the editor of every edited Claim): as
    // `claimsOf` does, it loses its `released` mark, and what it says of its stage and nonce is
    // not trusted, so no release covers it and it counts the largest Stage cap.
    const voided = editedByOther(comment);
    if (!voided && releases.has(`${claim.stage}:${claim.claim}`)) continue;
    if (!voided && claim.released === "lost-race") continue;
    const live = !voided && isLiveClaim(claim, nowMs);
    if (live) {
      // Nothing is watching that run: it holds its full cap while it may be running.
      const own = capFor(claim.stage, comment.issue);
      if (own === null) {
        state.blocked = `the ${claim.stage} Stage's token cap is not readable`;
        return state;
      }
      hold(comment.issue, claim.stage, own);
    } else {
      const stage = voided ? worstSpendStage(comment.issue) : claim.stage;
      if (stage === null) {
        state.blocked = "a Stage's token cap is not readable";
        return state;
      }
      missing.push({ stage, issue: comment.issue });
    }
  }
  const tally = tokensSpent({ releases, missing, capFor: spendCapFor });
  if (tally.error) {
    state.blocked = tally.error;
    return state;
  }
  Object.assign(state, tally);
  state.reservedTotal = [...state.reservedBy.values()].reduce((a, b) => a + b, 0);
  return state;
}

/**
 * What is running now, pure (#717): every live Claim of the engine, and every Stage check still
 * `pending` on a task in `factory:checking`. The sweep decides liveness with the same predicate;
 * the Factory dashboard reads this. It reads no tracker, no clock and writes nothing. `overdue`
 * is a report only: nothing here releases a Claim.
 *
 * @typedef {object} LiveClaim
 * @property {number} issue the issue number
 * @property {string} title the issue title
 * @property {string} stage the Stage the Claim runs
 * @property {number} attempt the Attempt number the Claim carries
 * @property {string} engine the engine named in the Claim
 * @property {string} claim the Claim nonce
 * @property {string} run the run id the Claim names
 * @property {string} claimedAt when the Claim comment was created (its `createdAt`)
 * @property {string} expiresAt the Claim's `expires`
 * @property {boolean} overdue claimed longer ago than the Stage's `minutes`, and not released
 *
 * @typedef {object} PendingCheck
 * @property {number} issue the issue number
 * @property {string} title the issue title
 * @property {"review" | "qa" | "security"} stage the Stage whose engine check is `pending`
 * @property {string} head the pull request head the check is on
 * @property {string | null} pendingSince when the check was written, if the read says
 * @property {boolean} overdue pending longer than the Stage's `minutes`
 *
 * @param {{ read: object, config?: object, engine: { name: string, identity: string, stages?: string[] }, now: Date | number | string }} input
 * @returns {{ claims: LiveClaim[], checks: PendingCheck[] }} in issue-number order
 */
export function liveClaimsOf({ read, config, engine, now }) {
  const nowMs = toMs(now);
  const cfg = effectiveConfig(config);
  const isEngine = (login) => sweepBare(login) === sweepBare(engine.identity);
  const claims = [];
  const checks = [];
  const overdueSince = (since, stage, view) =>
    Number.isFinite(since) && nowMs - since > stageMinutes(cfg, stage, view, isEngine) * 60_000;
  /** A confidential audit has its Claim's own, longer time. */
  const pendingOverdue = (view, all, stage, check) => {
    const claim = all.findLast((c) => c.stage === stage && isUnreleased(c));
    const body = view.comments?.find((c) => c.id === claim?.commentId)?.body;
    return stage === "security" && parseClaimBase(body) !== undefined
      ? nowMs > Date.parse(claim.expires)
      : overdueSince(Date.parse(check.createdAt), stage, view);
  };
  for (const raw of eligibleIssues(read, engine)) {
    const view = applyVoid(raw, isEngine);
    const all = claimsOf(view, engine);
    for (const claim of all.filter((c) => isLiveClaim(c, nowMs))) {
      claims.push({
        issue: raw.number,
        title: raw.title ?? "",
        stage: claim.stage,
        attempt: claim.attempt,
        engine: claim.engine,
        claim: claim.claim,
        run: claim.run,
        claimedAt: claim.createdAt,
        expiresAt: claim.expires,
        // A Claim with the third line has its own, longer time.
        overdue:
          parseClaimBase(view.comments?.find((c) => c.id === claim.commentId)?.body) === undefined
            ? overdueSince(Date.parse(claim.createdAt), claim.stage, view)
            : nowMs > Date.parse(claim.expires),
      });
    }
    const checking = stateOfLabel(stateLabels(view)[0] ?? "") === "checking";
    const pull =
      checking && !(view.labels ?? []).includes(PAUSED_LABEL) ? buildPullOf(view, all) : null;
    if (!pull?.head) continue;
    for (const stage of stagesOf(view, isEngine)) {
      const context = CHECK_STAGE_CONTEXTS[stage];
      const check = engineStageCheck(read.statuses?.[pull.head], context, isEngine);
      if (check?.state !== "pending") continue;
      checks.push({
        issue: raw.number,
        title: raw.title ?? "",
        stage,
        head: pull.head,
        pendingSince: check.createdAt ?? null,
        overdue: pendingOverdue(view, all, stage, check),
      });
    }
  }
  return { claims, checks };
}

// What a sweep does with each task.
//
// It covers `queued`, the first Claim and the plan Stage's result:
//
//   queued + ready-for-agent   -> claim, set-state planning, start-stage plan
//   queued, no ready-for-agent -> comment why, set-state needs-decision
//   a Claim that expired       -> release (expired), back to queued
//                                 (or needs-decision once Attempts run out)
//   planning + a valid plan    -> set-state planned, release (done)
//   planning + a failed or
//     malformed plan           -> release (failed), back to queued: one failed Attempt
//   planned + a valid plan     -> claim, set-state building, start-stage build
//   building + an open PR on this Attempt's branch with green CI
//                              -> set-state reviewing, release (done)
//   building + red CI, or a failure note for the Claim
//                              -> release (failed), back to planned: one failed Attempt
//   building + a wider-paths Decision Request for the Claim
//                              -> release (question), set-state needs-decision
//   a build Claim that expired -> release (expired), back to planned
//                                 (or needs-decision once Attempts run out)
//   reviewing + no review Claim, or one that expired
//                              -> claim review, start-stage review
//   reviewing + the engine's `factory/review` success on the PR's head
//                              -> set-state checking, release (done)
//   reviewing + the engine's `factory/review` failure
//                              -> comment the findings, release (failed),
//                                 claim build, set-state building, start-stage build
//                                 (or needs-decision once Attempts run out)
//   checking + the engine's `factory/qa` success and `factory/security` `passed`
//     on the PR's head       -> set-state ready-to-merge
//   checking + a security fix pushed a new head (the publish step's note, and the old
//     head's `factory/security` `fixed on next head`)
//                              -> release the old head's Claims, and run review, QA and
//                                 security on the new head, still in checking. The fix is
//                                 one failed Attempt (needs-decision once they run out)
//   checking + the publish step's suggestions note on the head, and a security failure
//                              -> post-decision-request (kind `security`), set-state
//                                 needs-decision: no Attempt
//   checking + either the engine's check a failure
//                              -> comment (no findings), claim build,
//                                 set-state building, start-stage build
//                                 (or needs-decision once Attempts run out)
//   A Stage check counts only when its creator is the engine's
//   identity: a status from anyone else is ignored, as if it were not there.
//
//   planning + a valid plan with questions, or held by plan_approval, or for an
//     issue with no acceptance criteria
//                              -> post-decision-request, release (question),
//                                 set-state needs-decision
//   queued + a Decision Request with an empty answer
//                              -> comment naming it, set-state needs-decision
//   queued + an answered Decision Request
//                              -> the Attempt count starts again from it; an approved plan
//                                 goes straight to planned, else the plan Stage runs again
//                                 (the answers reach its brief). Answering alone moves
//                                 nothing: `needs-decision` is left only by a person.
//
// Expiry, `error` and the limit (docs/factory/attempts.md):
//
//   an expired Claim           -> cancel-stage (by its nonce), release (expired)
//   reviewing + an `error` check newer than the live review Claim
//                              -> release (error), claim review again: free the
//                                 first time in a row, one failed Attempt each
//                                 `error` after it
//   max_attempts failed Attempts
//                              -> post-decision-request (kind `attempts`, once),
//                                 set-state needs-decision
//
// A plan that splits (docs/factory/split.md):
//
//   planning (or an approved plan in queued) + a valid plan with `split`
//                              -> split (the shell creates each child as a queued sub-issue, links
//                                 the blockers, lists the children in a comment), release (done),
//                                 remove-label (the parent's Factory state)
//   a sub-issue (the child marker, or a native sub-issue of a spec issue) whose own plan splits
//                              -> post-decision-request, release (question), set-state
//                                 needs-decision: one level only
//   a queued child whose parent is still splitting -> waits
//   a marked spec (enter-spec, close-parent, notes)
//                              -> docs/factory/split.md
//   a child in `merged`, or one the gate records merged now, whose siblings are all merged
//                              -> close-parent (before that child's own set-state merged)
//
// Pause and drain (docs/factory/pause.md):
//
//   factory:paused (a write user's, or the engine's on a refusal)
//                              -> per live Claim: cancel-stage (by its nonce), release
//                                 (paused): never an Attempt; nothing else starts or moves
//   a running review or security Stage whose newest engine check is `error` with a refusal
//   description of the closed list (checks/refusal.mjs), newer than its live Claim; or a
//   running plan, build or repair Stage (no check) whose live Claim has the engine's release comment
//   with a `Refused:` line of the same list (a repair Claim only when a handoff note names it)
//                              -> comment (once per Claim), add-label factory:paused, release
//                                 (paused): never an Attempt, never retried; a plain `error`
//                                 keeps the retry rule above
//   the label removed, the newest Claim released `paused`
//     planning / building      -> set-state queued / planned (resumed); the other states
//                                 pick up from their own evidence
//   a Kill switch that is not exactly `true`
//                              -> one notice and nothing else: no Claim, move, comment or
//                                 merge; a running Stage finishes and is read when it is on
//
// Every other state is observed only: its issue yields no action. The ordered
// list holds, per issue and in ascending issue number, the actions in the order
// the shell must apply them. If one fails, the shell skips that issue's later
// actions (so a Claim that is not read back never moves the issue).
//
//   a task that fixes a confirmed incident (`read.incidents`, sweep/incident-record.mjs) and waits
//   for a Slot                 -> judged before the others that do, and again when a
//                                 later task frees one; every other limit decides as before
//   ready-to-merge             -> the merge gate (gate/task.mjs): gate-comment, gate-update,
//                                 copy-stage-checks, merge (`on` only), set-state merged or checking
//   merge.mode on              -> the trip (gate/trip.mjs), as the shell read it into `read.trip`:
//                                 a new one writes its marker on the control issue (trip-marker)
//
// A conflicted head, on an engine that runs the resolve Stage: docs/factory/resolve.md.
//
// The Daily cap (docs/factory/budget.md), when the config or the owner's
// variable names one (`config.budget`, `config.daily_override`, `read.spend`,
// `read.control`):
//
//   a Claim to write       -> only if spent today + the full cap of every Stage still running
//                             (once per Stage: a live Claim and its pending check are one cap;
//                             QA counts 0, so does a Stage the engine's `stages` list leaves out,
//                             and a `checking` task with no pull request head holds nothing)
//                             + its own cap fit the cap; else the task waits (a notice) and a
//                             smaller, newer one may start before it
//   a Claim with no release -> counts its full cap in spent (open or not, read or not by the
//                             sweep), reserved while unexpired on an issue the sweep did not read
//   spent >= 80%, >= 100%  -> budget-notice on the control issue, once per threshold per day
//   no readable cap or spend -> no new Claim; running Stages and merges go on
//
// A pull request head GitHub says conflicts (`mergeable`, sweep/conflict.mjs):
//
//   in reviewing, checking or ready-to-merge -> conflict-note on the issue, once per head
//   a review, QA or security Stage to start  -> not started while the head conflicts, or while
//                                 `mergeable` is null: a notice, and the next sweep reads it again
//
// With a confidential reporting policy, or one that cannot be read (`capabilities.securityStart`):
//
//   a security Stage to start      -> left out while `stop` names a reason: one notice for the sweep
//   queued + a live security Claim -> never resumed: one notice, and the Claim expires
//
// Actions: conflict-note, claim, release, set-state, add-label, remove-label, comment, post-decision-request, start-stage,
// cancel-stage, split, enter-spec, close-parent, gate-comment, gate-update, copy-stage-checks, merge, trip-marker,
// budget-notice, notice.

/**
 * @param {{
 *   read: { issues: Array<{ number: number, title?: string, labels: string[], comments: Array<{ id: string|number, author: string, body: string }> }> },
 *   config?: object,
 *   killSwitch?: string | undefined,
 *   now: Date | number | string,
 *   ctx: { engine: { name: string, identity: string }, run: string, nonce: (issue: number, attempt: number) => string, capabilities?: { ciRepair?: boolean, securityStart?: { stop: { code: string, message: string } | null, resume: { code: string, message: string } } } },
 * }} input
 * @returns {object[]} the ordered actions
 */
export function sweep({ read, config, killSwitch, now, ctx }) {
  // The Kill switch is exactly `true`. Anything else, unset included, drains.
  if (killSwitch !== "true") {
    return [
      {
        type: "notice",
        code: "kill-switch-off",
        message: "AGENT_KIT_FACTORY_ENABLED is not exactly `true`: nothing is claimed or moved.",
      },
    ];
  }
  const cfg = effectiveConfig(config);
  const nowMs = toMs(now);
  const actions = [];

  // A spec issue is never a Factory task: a marked one with no state, and one with
  // sub-issues and no Claim, are left out of everything below. It holds no slot, is
  // never claimed or moved, and a Factory state on one with sub-issues gets a notice.
  // The one exception is a marked one with no sub-issues: its Spec plan (`startSpecPlans`)
  // claims it, and it is a task, holding a slot, for as long as the plan Stage runs.
  const numbered = [...(read.issues ?? [])].sort((a, b) => a.number - b.number);
  const specIssues = numbered.filter((i) => isSpecIssue(i, ctx.engine));
  for (const spec of specIssues) {
    if (stateLabels(spec).length === 0) continue;
    actions.push({
      type: "notice",
      issue: spec.number,
      code: "spec-issue-is-not-a-task",
      message: `This issue has ${spec.subIssueCount} sub-issues, so it is a spec issue, not a Factory task: left alone.`,
    });
  }
  const priority = slotPriority(read, ctx.engine, nowMs);
  const issues = eligibleIssues(read, ctx.engine, priority);

  // The minutes a Stage's Claim lasts: `limits.<stage>.minutes`; for build, the row of the
  // task's Task size (the largest when the plan cannot be read, as the Daily cap does).
  const claimMinutes = (stage, view) => stageMinutes(cfg, stage, view, isEngine);
  const claimLasts = (stage, view) => {
    // `securityStart` is set under a confidential policy, and under one that starts nothing.
    if (stage !== "security" || !ctx.capabilities?.securityStart)
      return claimMinutes(stage, view) + CLAIM_GRACE_MINUTES;
    const minutes = Math.max(claimMinutes(stage, view), DEFAULT_CONFIG.limits.security.minutes);
    return minutes + CLAIM_GRACE_MINUTES + CONFIDENTIAL_CLAIM_EXTRA_MINUTES;
  };
  const newClaim = (stage, issue, attempt, view) => ({
    engine: ctx.engine.name,
    claim: ctx.nonce(issue, attempt),
    stage,
    attempt,
    run: String(ctx.run),
    expires: iso(nowMs + claimLasts(stage, view) * 60_000),
  });

  let mergeTaken = false;
  // The gate's trip (merge.mode on): a new one is written on the control issue, and any
  // trip that stands is said once in the log.
  const trip = cfg.merge.mode === "on" ? (read.trip ?? { state: "unreadable" }) : undefined;
  if (trip?.write && trip.controlIssue) {
    actions.push({
      type: "trip-marker",
      issue: trip.controlIssue,
      body: trip.body,
    });
  }
  if (trip && trip.state !== "none") {
    actions.push({
      type: "notice",
      code: "merge-gate-trip",
      message:
        trip.state === "cleared"
          ? `the merge gate's trip is cleared; it acts as ${trip.barMet === true ? "on" : "shadow"} (the shadow bar is ${trip.barMet === true ? "met" : "not met"} since the trip)`
          : `the merge gate is tripped${trip.why ? ` (${trip.why})` : ""}: it acts as shadow`,
    });
  }
  // A paused task is frozen, not running: it holds no `max_running` slot.
  let running = issues.filter(
    (i) => RUNNING_STATES.includes(stateOf(i)) && !(i.labels ?? []).includes(PAUSED_LABEL),
  ).length;
  /**
   * The Slots held once the actions so far are applied. `running` can be lower: it also drops when a
   * task moves from one running state to the next, which frees nothing.
   */
  const slotsHeld = () => {
    const labels = new Map(issues.map((i) => [i.number, new Set(i.labels ?? [])]));
    for (const action of actions) {
      const on = labels.get(action.issue);
      if (!on) continue;
      const { add, remove } =
        {
          "set-state": { add: [stateLabel(action.to)], remove: [stateLabel(action.from)] },
          "add-label": { add: [action.label], remove: [] },
          "remove-label": { add: [], remove: [action.label] },
          "revert-label": action,
        }[action.type] ?? {};
      for (const label of remove ?? []) on.delete(label);
      for (const label of add ?? []) on.add(label);
    }
    return [...labels.values()].filter(
      (on) => !on.has(PAUSED_LABEL) && RUNNING_STATES.includes(stateOf({ labels: [...on] })),
    ).length;
  };
  const trulyFree = () => Math.max(running, slotsHeld()) < cfg.max_running;
  /** The fixing tasks that found every Slot taken. */
  const waiting = [];
  let fixingRefused = false;
  let judged;
  let slotRefused = false;
  /**
   * Whether a new Claim may take a Slot now. Every check of `max_running` on a task asks here. The
   * exact count decides for a fixing task, and for any other while a fixing task waits or once one
   * was refused: that other would else start on a Slot the fixing task was rightly refused.
   */
  const slotFree = () => {
    const exact = waiting.length > 0 || fixingRefused || priority.has(judged);
    if (exact ? trulyFree() : running < cfg.max_running) return true;
    slotRefused = true;
    return false;
  };
  /**
   * The tasks in their order. One with priority that found every Slot taken is judged again, as if
   * for the first time, as soon as a later task frees one and before any other task can take it; if
   * none frees, at the end. So no Slot is ever held back for a task that cannot start.
   */
  function* turns() {
    for (const issue of issues) {
      const before = actions.length;
      slotRefused = false;
      judged = issue.number;
      yield issue;
      if (slotRefused && priority.has(issue.number)) {
        actions.length = before;
        waiting.push(issue);
      }
      while (waiting.length && trulyFree()) {
        judged = waiting[0].number;
        yield waiting.shift();
      }
    }
    while (waiting.length) {
      slotRefused = false;
      judged = waiting[0].number;
      yield waiting.shift();
      fixingRefused ||= slotRefused;
    }
    judged = undefined;
  }

  const isEngine = (login) => sweepBare(login) === sweepBare(ctx.engine.identity);

  // A plan's split (#508). A child is an issue whose body carries the child marker: a person
  // can add it, which only stops a split there (one level), never starts one.
  const childOf = (issue) => (typeof issue.body === "string" ? parseChildMarker(issue.body) : null);
  const readByNumber = new Map(numbered.map((i) => [i.number, i]));
  /**
   * What holds an issue to one level: `{ parent, fromSplit }`, `{ parent, error }` when the
   * parent could not be read, or null when the issue may split.
   */
  const subIssueOf = (issue) => {
    const mark = childOf(issue);
    if (mark) return { parent: mark.parent, fromSplit: true };
    if (issue.parent === undefined) return null;
    const parent = parentOf(issue);
    if (!parent || parent.error) {
      return { parent: issue.parent, error: parent?.error ?? "it was not read" };
    }
    const isSpec =
      (parent.labels ?? []).includes(SPEC_LABEL) || claimsOf(parent, ctx.engine).length === 0;
    return isSpec ? { parent: issue.parent, fromSplit: false } : null;
  };
  const parentUnreadable = (issue, { parent, error }) => ({
    type: "notice",
    issue: issue.number,
    code: "spec-parent-unreadable",
    message: `Its parent #${parent} could not be read (${error}), so the Factory cannot tell whether it is a sub-issue of a spec: left as it is this sweep.`,
  });
  /** Whether `parent` is still splitting: read in `queued` or `planning`, with a plan that splits. */
  const stillSplitting = (parent) => {
    const raw = readByNumber.get(parent);
    if (!raw || !["queued", "planning"].includes(stateOf(raw))) return false;
    const plan = latestPlan(applyVoid(raw, isEngine).comments, isEngine);
    const checked = plan ? checkPlanHeader(plan.data, { trusted: true }) : null;
    return Boolean(checked?.ok && checked.header.split?.length);
  };
  /** The engine's own list of the children of plan `n`, when it is on the issue (an edited one is gone). */
  const splitListed = (issue, n) =>
    (issue.comments ?? []).some((c) => isEngine(c.author) && parseSplitComment(c.body)?.plan === n);
  /** The actions that split `issue` by `split`, idempotent: a child the read already holds and a list already posted are not made again. */
  const splitActions = (issue, plan, split, { from, release }) => {
    const out = [];
    if (!splitListed(issue, plan.n)) {
      const existing = new Map();
      for (const other of numbered) {
        const mark = childOf(other);
        // Only an issue the engine made: a person can type the marker, but not be the author.
        if (
          mark &&
          mark.parent === issue.number &&
          mark.plan === plan.n &&
          (other.author === undefined || isEngine(other.author))
        ) {
          existing.set(mark.index, other.number);
        }
      }
      out.push({
        type: "split",
        issue: issue.number,
        plan: plan.n,
        entries: split.map((entry, index) => ({
          index,
          title: entry.title,
          body: renderChildBody({
            summary: entry.summary,
            allowed_paths: entry.allowed_paths,
            parent: issue.number,
            plan: plan.n,
            index,
          }),
          labels: [...CHILD_LABELS],
          blocked_by: entry.blocked_by ?? [],
          ...(existing.has(index) ? { existing: existing.get(index) } : {}),
        })),
      });
    }
    if (release !== undefined) {
      out.push({ type: "release", issue: issue.number, commentId: release, reason: "done" });
    }
    out.push({
      type: "remove-label",
      issue: issue.number,
      label: stateLabel(from),
      reason: "split",
    });
    return out;
  };
  /** Whether `answered` approves the plan still on the issue, so that plan stands and is not planned again. */
  const planApproved = (issue, answered, onSpecPlan) => {
    const plan = latestPlan(issue.comments, isEngine);
    const kinds = answered.request.kinds;
    return (
      answered.affirmative &&
      kinds.length > 0 &&
      !kinds.includes("questions") &&
      // A "try again" after failed Attempts, or after a security suggestion, approves no
      // plan: the plan Stage runs again.
      !kinds.includes("attempts") &&
      !kinds.includes("security") &&
      !kinds.includes("conflict") &&
      !kinds.includes("resolutions") &&
      !kinds.includes("review-respond") &&
      plan !== null &&
      plan.n === answered.request.plan &&
      checkPlanHeader(plan.data, { trusted: true, specPlan: onSpecPlan }).ok
    );
  };
  /**
   * The actions of an approved plan, from the task's state `from`: its live Claims released, then
   * a split made once (or held when a sub-issue's plan splits again), else the move to `planned`.
   */
  const approvedActions = (issue, from, live, lastRequest) => {
    const out = [];
    for (const claim of live) {
      out.push({
        type: "release",
        issue: issue.number,
        commentId: claim.commentId,
        reason: "stopped",
      });
    }
    // An approved plan that splits is not built: it is split (a sub-issue's, stopped).
    const approvedPlan = latestPlan(issue.comments, isEngine);
    const split = checkPlanHeader(approvedPlan.data, { trusted: true }).header.split;
    if (split?.length) {
      const child = subIssueOf(issue);
      if (child?.error) {
        out.push(parentUnreadable(issue, child));
        return out;
      }
      if (child) {
        out.push(
          ...splitTooDeepActions(
            issue,
            { n: approvedPlan.n, split },
            child,
            lastRequest?.attempt ?? 1,
          ),
        );
        out.push({
          type: "set-state",
          issue: issue.number,
          from,
          to: "needs-decision",
          reason: "split-too-deep",
        });
      } else {
        out.push(...splitActions(issue, approvedPlan, split, { from }));
      }
      return out;
    }
    out.push({
      type: "set-state",
      issue: issue.number,
      from,
      to: "planned",
      reason: "plan-approved",
    });
    return out;
  };
  /** The Decision Request that stops a sub-issue whose plan splits, posted once per plan. */
  const splitTooDeepActions = (issue, plan, child, attempt) => {
    const asked = (issue.comments ?? []).some(
      (c) =>
        isEngine(c.author) &&
        parseDecisionRequest(c.body)?.plan === plan.n &&
        String(c.body).includes(`## Decision Request: plan ${plan.n} ${SPLIT_TOO_DEEP_TITLE}`),
    );
    return asked
      ? []
      : [
          {
            type: "post-decision-request",
            issue: issue.number,
            body: renderDecisionRequest(
              splitTooDeepRequest({
                issue: issue.number,
                plan: plan.n,
                count: plan.split.length,
                attempt,
                parent: child.parent,
                fromSplit: child.fromSplit,
              }),
            ),
          },
        ];
  };

  /**
   * The actions that hold a sub-issue marked as a spec, none once it was asked and the label
   * landed. A request without its label means a sweep stopped between the two writes.
   */
  const nestedSpecActions = (issue, child, claims) => {
    const queued = stateOf(issue) === "queued";
    const request = (issue.comments ?? []).find(
      (c) =>
        isEngine(c.author) &&
        parseDecisionRequest(c.body) !== null &&
        String(c.body).includes(`## Decision Request: ${NESTED_SPEC_TITLE}`),
    );
    const landed =
      request &&
      (!Array.isArray(issue.timeline) ||
        issue.timeline.some(
          (e) =>
            e.kind === "labeled" &&
            e.label === stateLabel("needs-decision") &&
            Date.parse(e.at) >= Date.parse(request.createdAt),
        ));
    if (landed) return [];
    const out = claims
      .filter((c) => isUnreleased(c) && !c.voided)
      .flatMap((c) => cancelAndRelease(issue, c, "question"));
    if (!request) {
      out.push({
        type: "post-decision-request",
        issue: issue.number,
        body: renderDecisionRequest(
          splitTooDeepRequest({
            issue: issue.number,
            plan: latestPlan(issue.comments, isEngine)?.n ?? 1,
            attempt: 1,
            parent: child.parent,
            fromSplit: child.fromSplit,
            spec: true,
          }),
        ),
      });
    }
    out.push(
      queued
        ? {
            type: "set-state",
            issue: issue.number,
            from: "queued",
            to: "needs-decision",
            reason: "nested-spec",
          }
        : {
            type: "add-label",
            issue: issue.number,
            label: stateLabel("needs-decision"),
            reason: "nested-spec",
          },
    );
    return out;
  };

  const canResolve = runsResolve(ctx.engine);
  // Without the review-respond Stage (an engine that does not run it), a failed review rebuilds.
  const canRespond = runsReviewRespond(ctx.engine);

  /** A conflicted head in review or checks: noted once, and said each sweep. */
  const recordConflict = (issue, pull) => {
    if (pull.mergeable !== false) return;
    actions.push(
      ...conflictNoteActions(issue, pull, isEngine, canResolve),
      conflictHoldNotice(issue, pull),
    );
  };
  /** Whether no Stage may start on this head: it conflicts, or GitHub has not said. */
  const headHeld = (issue, pull) => {
    if (pull.mergeable === null) actions.push(unknownMergeableNotice(issue, pull));
    return mergeHeld(pull);
  };

  // The Allowed paths of every task that holds a build (#507): `building` through
  // `ready-to-merge`, a merged one aside. `paths` is null when the plan cannot be read,
  // which blocks, because nothing is known about what that task touches.
  const heldPaths = [];
  for (const raw of issues) {
    if (!HELD_STATES.includes(stateOf(raw)) || raw.state === "CLOSED") continue;
    if (
      (raw.pulls ?? []).some((p) => p.state === "MERGED" && isAttemptBranch(p.branch, raw.number))
    )
      continue;
    const plan = latestPlan(applyVoid(raw, isEngine).comments, isEngine);
    const checked = plan ? checkPlanHeader(plan.data, { trusted: true }) : null;
    heldPaths.push({
      number: raw.number,
      paths: checked?.ok ? checked.header.allowed_paths : null,
    });
  }

  // The Daily cap. `budget` stays null when no cap is named, so nothing below changes.
  const budget = budgetOf({ read, config, engine: ctx.engine, now });

  /**
   * Whether `stage` may start for `issue` under the Daily cap, and if it may, reserved for it
   * (replacing what the task held, unless `keepHeld`).
   */
  const admit = (issue, stage, { keepHeld = false } = {}) => {
    if (!budget) return true;
    const wait = (message) => {
      actions.push({
        type: "notice",
        issue: issue.number,
        code: "daily-cap-wait",
        message,
      });
      return false;
    };
    const verdict = admissionOf(budget, stage, { issue: issue.number, keepHeld });
    if (!verdict.fits) return wait(verdict.reason);
    const { own, held } = verdict;
    // The reservation a Claim reaches here replaces is the one its release ended; in `checking`
    // the other Stage check may still be running, so its reservation stays.
    const next = keepHeld ? held + own : own;
    if (!keepHeld) budget.heldBy.set(issue.number, new Map());
    const stages = budget.heldBy.get(issue.number) ?? new Map();
    stages.set(stage, (stages.get(stage) ?? 0) + own);
    budget.heldBy.set(issue.number, stages);
    budget.reservedBy.set(issue.number, next);
    budget.reservedTotal += next - held;
    return true;
  };

  /**
   * Whether a Stage of `checking` may start under the Daily cap. Admitting one Stage replaces
   * the task's reservation with its own cap, and what each other Stage holds (its live Claim's
   * cap, or its check's while it has not answered: one cap, never two) is put back at once.
   */
  const admitCheckStage = (issue, stage) => {
    if (!budget) return true;
    const others = FIX_HEAD_STAGES.filter((other) => other !== stage).map((other) => [
      other,
      budget.heldBy.get(issue.number)?.get(other) ?? 0,
    ]);
    if (!admit(issue, stage)) return false;
    for (const [other, back] of others) {
      if (back <= 0) continue;
      budget.heldBy.get(issue.number).set(other, back);
      budget.reservedBy.set(issue.number, (budget.reservedBy.get(issue.number) ?? 0) + back);
      budget.reservedTotal += back;
    }
    return true;
  };

  // Set only under a confidential reporting policy, or one that cannot be read.
  const securityStart = ctx.capabilities?.securityStart;
  // The policy, the Claims with a Host run record and, in a second run, the answers by issue.
  const asking = ctx.capabilities?.securityEvidence;
  const saidSecurityNotices = new Set();
  /** One notice for the sweep, not one for each task it holds. */
  const saySecurityNotice = ({ code, message }) => {
    if (saidSecurityNotices.has(code)) return;
    saidSecurityNotices.add(code);
    actions.push({ type: "notice", code: `security-start-${code}`, message });
  };
  /** A task that waits says so where the policy cannot be read: today's notice for it. */
  const sayUnreadPolicy = () => {
    if (asking?.policy === "unreadable" && securityStart?.stop) {
      saySecurityNotice(securityStart.stop);
    }
  };

  // The notice at 80% and 100% of the cap, once per threshold per day, on the control issue.
  if (budget && !budget.blocked) {
    const due = noticeDue({
      cap: budget.cap,
      spent: budget.spent,
      nowMs,
      comments: read.control?.comments ?? [],
      isEngine,
    });
    if (due !== null && read.control?.error === undefined && read.control?.number) {
      actions.push({
        type: "budget-notice",
        issue: read.control.number,
        threshold: due,
        body: renderBudgetNotice({
          nowMs,
          threshold: due,
          cap: budget.cap,
          spent: budget.spent,
          source: budget.source,
          notify: budget.notify,
        }),
      });
    } else if (due !== null) {
      actions.push({
        type: "notice",
        code: "daily-cap-no-control-issue",
        message: `the Daily cap is ${budgetPercent({ cap: budget.cap, spent: budget.spent })}% spent, but there is no Factory control issue to post the ${due}% notice on`,
      });
    }
  }

  const enteredSpecs = [];
  const specPlans = [];
  for (const spec of specIssues.filter((i) => (i.labels ?? []).includes(SPEC_LABEL))) {
    const child = subIssueOf(spec);
    if (child) holdNestedSpec(spec, child);
    else if (isMarkedSpec(spec)) tendSpec(spec);
  }

  for (const rawIssue of turns()) {
    const answer = asking?.answers?.[rawIssue.number];
    // With all comments read, the older ones that a security judgement rests on are added.
    const extended = answer?.comments
      ? withSecurityComments(rawIssue.comments, answer.comments, isEngine)
      : null;
    const source = extended ? { ...rawIssue, comments: extended.comments } : rawIssue;
    // Only the 100 comments of the read count an Attempt or a token total.
    const isOlder = (claim) => extended?.older.has(String(claim.commentId)) ?? false;
    // Evidence last edited by someone other than its writer is void.
    const issue = applyVoid(source, isEngine);
    const labels = issue.labels ?? [];
    const states = stateLabels(issue);
    if (states.length === 0) continue;
    // Label ownership by evidence (docs/factory/labels.md): Trigger labels, Human
    // moves, reverts, two state labels. Without a timeline only Trigger labels.
    const claimsRead = claimsOf(issue, ctx.engine);
    const labelEvidence = evidenceOf({
      issue,
      rawComments: source.comments,
      claims: claimsRead,
      statuses: read.statuses,
      isEngine,
      nowMs,
      securityPause: (claim, statusRefuses) => securityPause(issue, claim, statusRefuses, answer),
    });
    const unread = Boolean(rawIssue.commentsTruncated) && !extended;
    const reconciled = reconcileIssue({
      issue,
      claims: claimsRead,
      evidence: labelEvidence,
      // An older comment may support the engine's own pause, so it stands until all are read.
      keepPaused:
        unread &&
        asking?.policy === "confidential" &&
        rawIssue.state !== "CLOSED" &&
        !states.includes(stateLabel("merged")),
      isEngine,
      writers: read.writers,
      specEntered: queuedByEntry(issue, { parent: parentOf(issue), isEngine }),
    });
    actions.push(...reconciled.actions);
    // Without who moved its labels, the task is not judged, so nothing is asked about it.
    const facts =
      asking &&
      !reconciled.actions.some((a) => a.code === "mover-unreadable") &&
      taskFacts(rawIssue, issue, claimsRead, reconciled, labelEvidence, unread);
    if (facts) {
      const question = evidenceQuestion({
        task: facts,
        comments: issue.comments ?? [],
        rawComments: source.comments ?? [],
        claims: releasedBy(reconciled, claimsRead),
        isEngine,
      });
      if (question) {
        actions.push({ type: "ask-evidence", issue: issue.number, task: facts, ...question });
      }
    }
    if (reconciled.stop) continue;
    const nested = labels.includes(SPEC_LABEL) ? subIssueOf(issue) : null;
    // A Spec plan is the label doing its work: it is no task the label was put on.
    const onSpecPlan = isSpecPlan(issue, isEngine);
    if (labels.includes(SPEC_LABEL) && !onSpecPlan) {
      actions.push({
        type: "notice",
        issue: issue.number,
        code: SPEC_ON_TASK_REASON,
        message: SPEC_ON_TASK_MESSAGE,
      });
      // The note says how to make the task a spec, which a sub-issue can never be.
      if (!nested && !saidSpecOnTask(issue.comments, isEngine)) {
        actions.push({ type: "comment", issue: issue.number, body: renderSpecOnTaskNote() });
      }
    }
    if (states.length > 1) {
      actions.push({
        type: "notice",
        issue: issue.number,
        code: "two-states",
        message: `Issue carries ${states.join(" and ")}: left alone until a person keeps one.`,
      });
      continue;
    }
    const state = stateOfLabel(states[0]);
    let claims = releasedBy(reconciled, claimsRead);
    let live = claims.filter(isUnreleased);
    // A restart (a Human move) starts the Attempts again: only Claims written
    // after its comment count, and after every comment already read when the
    // restart is taken in this very sweep.
    const restartFloor = reconciled.restartPending
      ? Math.max(0, ...(issue.comments ?? []).map((c) => Number(c.id)))
      : Math.max(0, ...restartsOf(issue.comments, isEngine).map((r) => Number(r.commentId)));
    const paused = labels.includes(PAUSED_LABEL);
    const bodyOf = new Map((issue.comments ?? []).map((c) => [String(c.id), c.body]));
    const claimHeadOf = (claim) => parseClaimHead(bodyOf.get(String(claim.commentId)));
    // A security hold: the engine's record of it, after the latest restart, which ends every hold.
    const holdRecords = holdRecordsOf(issue.comments, isEngine, restartFloor);
    const heldClaims = new Set(holdRecords.map((r) => r.claim));
    const open = state !== "merged" && issue.state !== "CLOSED";
    const endingOf = (claim) =>
      claim.stage === "security" ? securityEndingNote(issue.comments, isEngine, claim.claim) : null;
    // The one Claim whose release the evidence decides; every other is released as today.
    const judgedRun =
      asking && open
        ? judgedSecurityClaim({
            claims,
            comments: issue.comments,
            holds: holdRecords,
            floor: restartFloor,
            head: buildPullOf(issue, claimsRead)?.head,
          })
        : null;
    /** The Claims whose release waits and whose run this sweep has cancelled already. */
    const cancelled = new Set();
    const releaseAs = (claim, reason, cancel = reason !== "done") =>
      cancel
        ? cancelAndRelease(issue, claim, reason)
        : [{ type: "release", issue: issue.number, commentId: claim.commentId, reason }];
    /**
     * The one place that releases a security Claim in force. `today` is the reason
     * without evidence. A release that has to wait leaves the Claim live; where the run was
     * ended on purpose, a note keeps why and the run is cancelled all the same.
     */
    const releaseOf = (claim, today) => {
      if (cancelled.has(claim.commentId)) return [];
      const why = endingOf(claim);
      if (
        claim.commentId !== judgedRun?.commentId ||
        claim.voided ||
        !evidenceInForce(issue, claim) ||
        // The comment says that this refusal was checked: its release waits for no evidence.
        refusalSaid(issue, claim)
      ) {
        return releaseAs(claim, today);
      }
      const given = evidenceRelease(answer?.claim === claim.claim ? answer.evidence : undefined, {
        as: today,
        ended: ["paused", "stopped"].includes(why),
        unreadNoted: securityUnreadNoted(issue.comments, isEngine, claim.claim),
      });
      if (given) return releaseAs(claim, given.reason, given.cancel);
      if (!why && !["paused", "stopped"].includes(today)) return [];
      cancelled.add(claim.commentId);
      return [
        ...(why
          ? []
          : [
              {
                type: "comment",
                issue: issue.number,
                body: renderEndingNote(today, claim.claim),
              },
            ]),
        { type: "cancel-stage", issue: issue.number, stage: claim.stage, claim: claim.claim },
      ];
    };
    // Once, past the end of the wait: a later sweep that finds it takes the hold.
    if (
      open &&
      answer?.evidence?.state === "wait" &&
      answer.evidence.overdue &&
      !securityUnreadNoted(issue.comments, isEngine, answer.claim)
    ) {
      actions.push({ type: "comment", issue: issue.number, body: renderUnreadNote(answer.claim) });
    }
    // The engine's comment says that the task is paused, so the pause is finished on it,
    // even where the Claim has expired. An edited Claim is not paused for: it has no release
    // mark, and no release of it is written.
    const saidToPause = (claim) =>
      claim.stage === "security" &&
      !claim.voided &&
      evidenceInForce(issue, claim) &&
      refusalSaid(issue, claim);
    // A refused audit of the current head, still to be paused for: `checking` does that.
    const toPause = (claim) =>
      state === "checking" &&
      (saidToPause(claim) ||
        (isLiveClaim(claim, nowMs) &&
          evidenceInForce(issue, claim) &&
          claimHeadOf(claim) === buildPullOf(issue, claimsRead)?.head &&
          refusalCounts(
            issue,
            claim,
            newestSecurityStatus(read.statuses?.[claimHeadOf(claim)], isEngine),
            answer,
          )));
    // A release that waited is asked again in every open state, before the state's own rules.
    for (const claim of open ? live.filter((c) => endingOf(c) && !toPause(c)) : []) {
      const today = evidenceInForce(issue, claim) && refusalSaid(issue, claim);
      const out = releaseOf(claim, today ? "paused" : endingOf(claim));
      actions.push(...out);
      const released = out.find((a) => a.type === "release");
      if (released) {
        claims = claims.map((c) => (c === claim ? { ...c, released: released.reason } : c));
      }
    }
    live = claims.filter(isUnreleased);
    // In order: the held run's Claim released `held`, each hold's record unless this Claim's is
    // on the issue, then the label, so a sweep that stops part way is finished by the next.
    // While the label is on, every other live Claim is released `paused`, as by any pause.
    // A hold is looked at only for this engine's Claim of the head that the record names.
    const holdRecordBody = (hold, pull, readds, ended = false) => {
      const own = claims.find((c) => c.claim === hold.claim);
      return renderHoldRecord({
        ...hold,
        pull: pull?.number,
        readds,
        engine: own?.engine,
        looks: Boolean(own && hold.head && (claimHeadOf(own) ?? hold.head) === hold.head),
        ended,
      });
    };
    // `released` holds the Claims that this sweep has released already.
    const holdActions = (holds, pull, released = new Set()) => {
      const out = [];
      const named = new Set(holds.map((h) => h.claim));
      for (const claim of live.filter((c) => !released.has(c))) {
        if (claim.stage === "security" && named.has(claim.claim)) {
          out.push(...releaseOf(claim, "held"));
        } else if (paused) {
          out.push(...releaseOf(claim, "paused"));
        }
      }
      for (const hold of holds) {
        const record = holdRecords.find((r) => r.kind === hold.kind && r.claim === hold.claim);
        const readds = record ? readdsSince(issue.timeline, record.createdAt) : 0;
        if (!record) {
          const body = holdRecordBody(hold, pull, readds);
          out.push({ type: "comment", issue: issue.number, body });
        }
        // A hold taken again is written back to its standing form, before the label.
        else if (record.ended || record.readds !== readds) {
          // Only a standing Delivery or Unattributed record keeps its text.
          const keeps = !record.ended && (hold.kind === "delivery" || hold.kind === "unattributed");
          out.push({
            type: "edit-comment",
            issue: issue.number,
            commentId: record.commentId,
            body:
              (keeps
                ? withReadds(issue.comments.find((c) => c.id === record.commentId).body, readds)
                : null) ?? holdRecordBody(hold, pull, readds),
          });
        }
      }
      if (!paused) {
        out.push({ type: "add-label", issue: issue.number, label: PAUSED_LABEL, reason: "held" });
      }
      return out;
    };
    // The pause that the comment of `claim` says. Where a writer has taken the label off
    // since that comment, or it is on, only the release is written.
    const saidPause = (claim) => {
      const reason = refusalReason("security", claim.claim);
      const said = issue.comments.find((c) => isEngine(c.author) && hasNote(c.body, reason));
      const lifted = (issue.timeline ?? []).some(
        (e) =>
          e.kind === "unlabeled" &&
          e.label === PAUSED_LABEL &&
          // Who moved a label is in `read.writers`, as label reconciliation reads it.
          (read.writers ?? []).some((w) => w.toLowerCase() === String(e.actor).toLowerCase()) &&
          Date.parse(e.at) >= Date.parse(said.createdAt),
      );
      const value = refusalSaidValue(issue, claim);
      return refusalPauseActions({ issue, claim, value, isEngine }).filter(
        (a) => !((paused || lifted) && a.type === "add-label"),
      );
    };
    const stopped = () => readStop(issue.comments, { isEngine, writers: issue.writers }) !== null;
    const answerStop = () => {
      for (const claim of live) actions.push(...releaseOf(claim, "stopped"));
      actions.push(
        {
          type: "post-decision-request",
          issue: issue.number,
          body: stoppedRequest({ plan: latestPlan(issue.comments, isEngine)?.n ?? 1 }),
        },
        {
          type: "set-state",
          issue: issue.number,
          from: state,
          to: "needs-decision",
          reason: "stopped",
        },
      );
    };
    // An expired Claim is paused for before any hold is looked at: only a person takes the
    // label off.
    const saidExpired =
      open && state === "checking"
        ? live.find((c) => saidToPause(c) && !isLiveClaim(c, nowMs))
        : undefined;
    // As for an unexpired one, the label goes before an unanswered stop, and the stop before
    // the pause.
    if (saidExpired) {
      if (!paused && stopped()) answerStop();
      else {
        actions.push(...saidPause(saidExpired));
        for (const claim of paused ? live.filter((c) => c !== saidExpired) : []) {
          actions.push(...releaseOf(claim, "paused"));
        }
      }
      if (!paused) running -= 1;
      continue;
    }
    // A hold stands until its way out (docs/factory/pause.md), whatever the label says, and so
    // does a run whose total is unknown: no move, start or merge waits behind it but a restart.
    if (state !== "merged" && issue.state !== "CLOSED") {
      const holdPull = buildPullOf(issue, claims);
      const holds = standingHolds(holdRecords, { head: holdPull?.head, paused }).map((r) => ({
        kind: r.kind,
        claim: r.claim,
        head: r.head,
      }));
      // With the label off, a Delivery and an Unattributed hold of the current head are looked
      // at again before anything else is judged.
      const lookedAt =
        !paused && state === "checking" && holdPull?.head
          ? standingHolds(holdRecords, { head: holdPull?.head, paused }).filter(
              (r) =>
                (r.kind === "delivery" || r.kind === "unattributed") &&
                r.head === holdPull?.head &&
                r.claim === judgedRun?.claim,
            )
          : [];
      let looksLater = false;
      if (lookedAt.length && evidenceInForce(issue, judgedRun)) {
        const found = answer?.claim === judgedRun.claim ? answer.evidence : undefined;
        const unread =
          found?.state === "wait" &&
          found.overdue &&
          securityUnreadNoted(issue.comments, isEngine, judgedRun.claim);
        looksLater =
          (!found || (found.state === "wait" && !unread)) &&
          readStop(issue.comments, { isEngine, writers: issue.writers }) === null;
        if (looksLater) sayUnreadPolicy();
        // By rule 6's facts: they attribute no run that did not complete.
        const facts =
          found?.state === "judged" ? evidenceFacts(issue, judgedRun, answer, null) : null;
        for (const record of facts ? lookedAt : []) {
          const confirmed =
            record.kind === "delivery"
              ? facts.delivery === "confirmed"
              : facts.authority === "attributed";
          if (!confirmed) continue;
          const { kind, claim, head } = record;
          actions.push({
            type: "edit-comment",
            issue: issue.number,
            commentId: record.commentId,
            body: holdRecordBody({ kind, claim, head }, holdPull, record.readds, true),
          });
          holds.splice(
            holds.findIndex((h) => h.kind === kind && h.claim === claim),
            1,
          );
        }
      }
      // A Claim noted as ended on purpose is charged its full cap when its total is unknown.
      const endedByNote = (c) => {
        const why = c.voided ? null : endingOf(c);
        return ["paused", "stopped"].includes(why) ? { ...c, released: why } : c;
      };
      const unknown = unknownSpending({
        claims: claims.filter((c) => !isOlder(c)).map(endedByNote),
        comments: rawIssue.comments,
        isEngine,
        nowMs,
        floor: restartFloor,
      });
      const runHead = unknown ? (claimHeadOf(unknown) ?? holdPull?.head) : undefined;
      const newest = claims.filter((c) => c.stage === "security").at(-1);
      // The holds that the evidence of `claim`'s run names, or null where none is needed.
      const ofEvidence = (claim, head, spending) => {
        if (!evidenceInForce(issue, claim)) return null;
        const status = newestSecurityStatus(read.statuses?.[head], isEngine);
        // A refusal of a Claim that is live and unexpired stays a refusal, and names no hold.
        if (isLiveClaim(claim, nowMs) && refusalCounts(issue, claim, status, answer)) return [];
        const run = securityExecution({ claim, status, nowMs });
        const facts = evidenceFacts(issue, claim, answer, run.check);
        if (!facts) return null;
        const qaFailed =
          engineStageCheck(read.statuses?.[head], QA_CONTEXT, isEngine)?.state === "failure";
        return securityOutcome({ ...facts, spending, qaFailed }).holds;
      };
      // The newest run, ended with no valid result as well, is held for both.
      // A genuine refusal beside its Usage hold stays one after the label is taken off,
      // when its Claim is no longer live: the answer names no hold beside it.
      const refusedForUsage = (claim, head) => {
        const own = holdRecords.filter((r) => r.claim === claim.claim);
        return (
          own.length > 0 &&
          own.every((r) => r.kind === "usage") &&
          refusalCounts(issue, claim, newestSecurityStatus(read.statuses?.[head], isEngine), answer)
        );
      };
      const besideUsage = () => {
        if (!unknown || unknown.commentId !== newest.commentId) return [];
        if (refusedForUsage(unknown, runHead)) return [];
        const status = newestSecurityStatus(read.statuses?.[runHead], isEngine);
        // In force, a refusal status on an expired Claim says nothing: the answer decides.
        if (checkRefusal(status, unknown) && !evidenceInForce(issue, unknown)) return [];
        const named = ofEvidence(unknown, runHead, "unknown");
        if (named) return named.filter((kind) => kind !== "usage");
        const qaFailed =
          engineStageCheck(read.statuses?.[runHead], QA_CONTEXT, isEngine)?.state === "failure";
        const run = securityExecution({ claim: unknown, status, nowMs });
        return !qaFailed && run.execution === "incomplete" ? ["technical"] : [];
      };
      // The label goes on after the last record, so without it a sweep may have stopped
      // between two: the answer names them all again.
      if (
        !paused &&
        state === "checking" &&
        holds.some((h) => h.claim === judgedRun?.claim) &&
        !refusedForUsage(judgedRun, holdPull?.head)
      ) {
        for (const kind of ofEvidence(judgedRun, holdPull?.head, "known") ?? []) {
          if (!holds.some((h) => h.kind === kind && h.claim === judgedRun.claim)) {
            holds.push({ kind, claim: judgedRun.claim, head: holdPull?.head });
          }
        }
      }
      for (const kind of [...besideUsage(), ...(unknown ? ["usage"] : [])]) {
        if (!holds.some((h) => h.kind === kind && h.claim === unknown.claim)) {
          holds.push({ kind, claim: unknown.claim, head: runHead });
        }
      }
      // While the evidence may still come the label stays off and nothing of the task moves.
      // A hold that has no record yet is taken at once all the same.
      if (
        looksLater &&
        holds.every((h) => holdRecords.some((r) => r.kind === h.kind && r.claim === h.claim))
      ) {
        for (const claim of live.filter((c) => holds.some((h) => h.claim === c.claim))) {
          actions.push(...releaseOf(claim, "held"));
        }
        running -= 1;
        continue;
      }
      if (holds.length) {
        actions.push(...holdActions(holds, holdPull));
        if (!paused && RUNNING_STATES.includes(state)) running -= 1;
        continue;
      }
    }
    // `factory:paused` (only a write user's label, or the engine's own add backed by
    // refusal evidence or a security hold's record, gets this far:
    // labels/reconcile.mjs): the Stage run of each live Claim is cancelled by
    // its nonce and the Claim is released `paused`. That is never an Attempt (only `expired`, `failed` and `error`
    // are), whatever the Claim's expiry says. Nothing else starts or moves.
    if (paused) {
      // The engine's own label on a refusal that is not checked yet ends nothing: anybody
      // who can write a status could have said it.
      const unchecked = (claim) =>
        claim.stage === "security" &&
        facts?.pausedByEngine &&
        labelEvidence.refusal?.stage === "security" &&
        evidenceInForce(issue, claim) &&
        !refusalCounts(
          issue,
          claim,
          newestSecurityStatus(read.statuses?.[claimHeadOf(claim)], isEngine),
          answer,
        );
      for (const claim of live.filter((c) => !unchecked(c))) {
        actions.push(...releaseOf(claim, "paused"));
      }
      continue;
    }
    // A write user's `/agent stop` after the latest request ends automated progression: a running
    // Stage is cancelled, its Claim released `stopped` (no Attempt), and the task asks once, which
    // moves it to `needs-decision`. The request is newer than the stop, so it is judged once.
    if (
      !["needs-decision", "merged"].includes(state) &&
      readStop(issue.comments, { isEngine, writers: issue.writers }) !== null
    ) {
      answerStop();
      continue;
    }
    // In every other state, and in `checking` without a pull request head, an expired Claim in
    // force is released here and the state's own rules do not ask for it again. One left waiting
    // is still released as today by a move.
    const ownExpired =
      state === "checking" && buildPullOf(issue, claims)?.head
        ? undefined
        : live.find(
            (c) =>
              c.commentId === judgedRun?.commentId &&
              Date.parse(c.expires) <= nowMs &&
              evidenceInForce(issue, c),
          );
    if (ownExpired) {
      const out = releaseOf(ownExpired, "expired");
      actions.push(...out);
      const released = out.find((a) => a.type === "release");
      if (released) {
        claims = claims.map((c) => (c === ownExpired ? { ...c, released: released.reason } : c));
        live = live.filter((c) => c !== ownExpired);
      }
    }
    const expiredNow = live.filter((c) => c !== ownExpired && Date.parse(c.expires) <= nowMs);
    const unexpired = live.filter((c) => isLiveClaim(c, nowMs));
    // Failed Attempts of one Stage: its Claims released `expired` or `failed`,
    // and those that have expired since.
    // A Decision Request starts the Attempt count again: only Claims written
    // after the latest one count, so an answered task gets a fresh set.
    const lastRequest = latestDecisionRequest(issue.comments, isEngine);
    // An `attempts` request resets the count once a person re-queues the task
    // (it is queued, or a Claim was written after the request). Only while its
    // request is posted and the move to `needs-decision` has not landed do the
    // failed Attempts still stand.
    const resets =
      lastRequest &&
      (state === "queued" ||
        !lastRequest.kinds.includes("attempts") ||
        claims.some((c) => Number(c.commentId) > Number(lastRequest.commentId)));
    const afterRequest = (c) =>
      Number(c.commentId) > restartFloor &&
      (!resets || Number(c.commentId) > Number(lastRequest.commentId));
    // A Claim whose Stage check said `error` in this sweep (it is released below).
    const erroredNow = new Set();
    // A Claim whose Stage ended `failed` in this sweep (released below).
    const failedNow = new Set();
    const outcomeOf = (c) =>
      c.released ??
      (expiredNow.includes(c)
        ? "expired"
        : erroredNow.has(c)
          ? "error"
          : failedNow.has(c)
            ? "failed"
            : null);
    // Failed Attempts of one Stage, after the latest Decision Request. A Claim
    // that expired or was released `failed` is one. An `error` (no valid result)
    // is free the first time in a row; each `error` that follows one counts.
    // A Claim whose release comment says a limit stopped the run (`stopped:turns`,
    // `stopped:minutes`, `stopped:tokens`) is one failed Attempt whatever else
    // ended it, and never a free `error`.
    const stoppedRuns = new Set(
      (issue.comments ?? [])
        .filter((comment) => isEngine(comment.author))
        .map((comment) => parseReleaseComment(comment.body))
        .filter((release) => release?.outcome.startsWith("stopped:"))
        .map((release) => `${release.stage}:${release.claim}`),
    );
    // A Claim released `deferred` costs what its repair Claim's release says, never the repair
    // Claim itself: `done` is zero, `failed` is one against the originating Attempt.
    const handoffOf = new Map(
      repairHandoffs({
        claims,
        comments: issue.comments,
        isEngine,
        nowMs,
        // Only a task still in `repairing-ci` is judged by its pull request's CI: once it leaves, the
        // repair is settled and a later red head must not turn a free repair into a charge.
        pullOf:
          state === "repairing-ci" ? (origin) => originPullOf(issue, claims, origin) : undefined,
      }).map((h) => [h.origin.claim, h]),
    );
    const failedOf = (stage) => {
      let count = 0;
      let streak = 0;
      for (const c of claims) {
        if (c.stage !== stage || !afterRequest(c) || isOlder(c)) continue;
        // A held run counts nothing: a hold waits for a person, and is no Attempt.
        if (c.released === "held" || (stage === "security" && heldClaims.has(c.claim))) continue;
        // An engine restart that released the Claim is an `error` (docs/factory/engine.md).
        const handoff = c.released === "deferred" ? handoffOf.get(c.claim) : undefined;
        const raw = c.released === "deferred" ? (handoff?.outcome ?? null) : outcomeOf(c);
        const outcome = raw === "engine-restart" ? "error" : raw;
        const ranAs = handoff?.repair
          ? `ci-repair:${handoff.repair.claim}`
          : `${c.stage}:${c.claim}`;
        if (["error", "expired", "failed"].includes(outcome) && stoppedRuns.has(ranAs)) {
          streak = 0;
          count += 1;
          continue;
        }
        if (outcome === "error") {
          streak += 1;
          if (streak >= 2) count += 1;
          continue;
        }
        streak = 0;
        if (outcome === "expired" || outcome === "failed") count += 1;
      }
      return count;
    };
    const failed = failedOf("plan");
    // The Attempts the work on a head has used: builds, reviews, resolutions and failed checks.
    const failedRuns = () =>
      failedOf("build") + failedOf("review") + failedOf(REVIEW_RESPOND_STAGE) + failedOf("resolve");
    const failedWork = () => failedRuns() + failedCheckHeads(issue, isEngine, afterRequest).size;
    // A task whose Caller was found missing is rebuilt from then on: nothing dispatches the Stage again.
    // Only a note after the latest Decision Request counts: an answer and a re-queue start the task afresh.
    const callerMissing = hasCallerMissingNote(
      (issue.comments ?? []).filter((c) => afterRequest({ commentId: c.id })),
      isEngine,
    );
    const responds = canRespond && !callerMissing;

    // `max_attempts` failed Attempts: one Decision Request through the shared
    // renderer, posted once (a sweep that ended after the comment finds it
    // again and only moves the task). Answering it re-queues the task and the
    // Attempt count starts again; the plan Stage runs again.
    const askAfterAttempts = (target, what, count) => {
      const newestClaim = Math.max(0, ...claims.map((c) => Number(c.commentId)));
      if (lastRequest && Number(lastRequest.commentId) > newestClaim) return [];
      return [
        {
          type: "post-decision-request",
          issue: target.number,
          body: renderDecisionRequest({
            attempt: count,
            plan: latestPlan(target.comments, isEngine)?.n ?? 1,
            kinds: ["attempts"],
            title: "The Factory stopped after repeated failed Attempts",
            intro: `${what}, the limit (max_attempts is ${cfg.max_attempts}). The task is moved to ${stateLabel("needs-decision")} so that it does not loop.`,
            questions: [
              {
                question: "Should the Factory plan and build this task again?",
                options: [
                  "Yes: the task is queued again, its Attempts start again and the plan Stage runs again.",
                  "No: leave the task here, or withdraw it.",
                ],
                recommendation:
                  "1, after you have looked at why the Attempts failed: the Stage notes and runs on this issue name each one.",
                evidence: `${what}. Failed Attempts in this round: ${count}.`,
              },
            ],
          }),
        },
      ];
    };

    // A failed review that no round can answer: one `review-respond` request, posted once. A
    // request newer than every Claim is the one this task is still waiting on.
    const askAboutReview = (pull, reason, held) => {
      const newestClaim = Math.max(0, ...claims.map((c) => Number(c.commentId)));
      if (
        lastRequest?.kinds.includes("review-respond") &&
        Number(lastRequest.commentId) > newestClaim
      ) {
        return [];
      }
      return [
        {
          type: "post-decision-request",
          issue: issue.number,
          body: renderReviewRespondRequest({
            attempt: Math.max(1, failedWork()),
            plan: latestPlan(issue.comments, isEngine)?.n ?? 1,
            pull: pull.number,
            head: pull.head,
            reason,
            held,
          }),
        },
      ];
    };

    // The successful resolutions that count against `max_resolutions`: those after a restart,
    // and after the latest `resolutions` request once a person has re-queued the task: it is
    // queued, the timeline shows it was, or a plan or resolve Claim was written since, which
    // a standing request allows only after a re-queue. A check on the head proves nothing.
    const limitRequest = resolutionsRequestOf(issue.comments, isEngine);
    const limitAnswered =
      limitRequest !== null &&
      (state === "queued" ||
        claims.some(
          (c) =>
            ["plan", "resolve"].includes(c.stage) && Number(c.commentId) > Number(limitRequest.id),
        ) ||
        (issue.timeline ?? []).some(
          (e) =>
            e.kind === "labeled" &&
            e.label === stateLabel("queued") &&
            Date.parse(e.at) > Date.parse(limitRequest.createdAt),
        ));
    const resolutionsUsed = () => {
      const floor = Math.max(restartFloor, limitAnswered ? Number(limitRequest.id) : 0);
      return successfulResolutions(claims, issue.comments, isEngine).filter(
        (c) => Number(c.commentId) > floor,
      ).length;
    };

    // `max_resolutions` successful resolutions and the head conflicts again: one Decision
    // Request, posted once, instead of another resolve Stage. It is asked again when a
    // Claim is newer than the unanswered request: only a request newer than every Claim
    // supports the move to `needs-decision` (labels/evidence.mjs).
    const askAfterResolutions = (pull, used) =>
      limitRequest !== null &&
      !limitAnswered &&
      claims.every((c) => Number(c.commentId) < Number(limitRequest.id))
        ? []
        : [
            {
              type: "post-decision-request",
              issue: issue.number,
              body: renderResolutionsRequest({
                attempt: used,
                plan: latestPlan(issue.comments, isEngine)?.n ?? 1,
                pull: pull.number,
                head: pull.head,
                used,
                max: cfg.max_resolutions,
              }),
            },
          ];

    const startResolveStage = () => {
      const attempt = failedOf("resolve") + 1;
      const claim = newClaim("resolve", issue.number, attempt);
      return {
        claim: {
          type: "claim",
          issue: issue.number,
          claim,
          body: renderClaimComment(claim),
        },
        start: {
          type: "start-stage",
          issue: issue.number,
          stage: "resolve",
          attempt,
          claim: claim.claim,
        },
      };
    };

    // A conflicted head in `from` moves to `resolving` under a new Claim, once `closing` has
    // ended the Stages running on it. False when it has to wait (no Slot, or the Daily cap).
    const toResolving = (from, closing) => {
      const held = RUNNING_STATES.includes(from);
      // A resolve Claim this engine wrote on a task that has not moved yet: a sweep ended
      // between the Claim and the move. Carry on with it. One with a resolved note ran and
      // pushed: it is released `done`, never resumed.
      const pushed = new Set(resolvedNotes(issue.comments, isEngine).map((r) => r.claim));
      const resumable = unexpired.find((c) => c.stage === "resolve" && !pushed.has(c.claim));
      if (resumable) {
        actions.push(
          { type: "set-state", issue: issue.number, from, to: "resolving", reason: "resume-claim" },
          {
            type: "start-stage",
            issue: issue.number,
            stage: "resolve",
            attempt: resumable.attempt,
            claim: resumable.claim,
          },
        );
        if (!held) running += 1;
        return true;
      }
      const spent = failedWork();
      if (spent >= cfg.max_attempts) {
        actions.push(
          ...askAfterAttempts(issue, `The Stages on this task failed ${spent} times`, spent),
          ...closing(),
          {
            type: "set-state",
            issue: issue.number,
            from,
            to: "needs-decision",
            reason: "attempts-exhausted",
          },
        );
        if (held) running -= 1;
        return true;
      }
      const used = resolutionsUsed();
      if (used >= cfg.max_resolutions) {
        actions.push(
          ...askAfterResolutions(buildPullOf(issue, claims), used),
          // The Stages on the head end for the question, not as stopped runs.
          ...closing().map((a) => (a.reason === "stopped" ? { ...a, reason: "question" } : a)),
          {
            type: "set-state",
            issue: issue.number,
            from,
            to: "needs-decision",
            reason: "resolutions-exhausted",
          },
        );
        if (held) running -= 1;
        return true;
      }
      if (!held && !slotFree()) return false;
      if (!admit(issue, "resolve")) return false;
      const stage = startResolveStage();
      actions.push(
        ...closing(),
        stage.claim,
        { type: "set-state", issue: issue.number, from, to: "resolving", reason: "conflict" },
        stage.start,
      );
      if (!held) running += 1;
      return true;
    };

    // A failed review in `from` moves to `review-responding` under a review-respond Claim: the
    // round answers the open threads in the pull request. A Claim this engine wrote on a task
    // that has not moved yet (a sweep ended between the Claim and the move) is carried on.
    const toReviewResponding = (from, reason = "review-failed") => {
      const resumable = unexpired.find((c) => c.stage === REVIEW_RESPOND_STAGE);
      const attempt = resumable?.attempt ?? failedOf(REVIEW_RESPOND_STAGE) + 1;
      const claim = resumable ?? newClaim(REVIEW_RESPOND_STAGE, issue.number, attempt);
      if (!resumable) {
        actions.push({
          type: "claim",
          issue: issue.number,
          claim,
          body: renderClaimComment(claim),
        });
      }
      actions.push(
        {
          type: "set-state",
          issue: issue.number,
          from,
          to: "review-responding",
          reason: resumable ? "resume-claim" : reason,
        },
        {
          type: "start-stage",
          issue: issue.number,
          stage: REVIEW_RESPOND_STAGE,
          attempt,
          claim: claim.claim,
        },
      );
    };

    // The pause was lifted: the task's newest Claim was released `paused`, with
    // no Claim live. A Stage that is no longer running goes back one state, as
    // an expired one does, but no Attempt was spent.
    const resumed = live.length === 0 && claims.at(-1)?.released === "paused";

    // A Stage with no Stage check refused before its Launcher started,
    // so the engine's release comment for its live Claim carries the refusal. Only a maintainer
    // can fix it: the task is paused, the Claim released `paused`, no Attempt.
    if (
      state === "planning" ||
      state === "building" ||
      state === "resolving" ||
      state === "review-responding"
    ) {
      const stage = STAGE_OF_STATE[state];
      const liveStage = unexpired.filter((c) => c.stage === stage).at(-1);
      const refusal = liveStage ? releaseRefusal(issue, liveStage, isEngine) : null;
      if (refusal) {
        actions.push(...refusalPauseActions({ issue, claim: liveStage, value: refusal, isEngine }));
        running -= 1;
        continue;
      }
    }

    // The engine's refusal comment for a live audit: a sweep stopped between it and the
    // release, and the status may since be gone. The pause is finished on the comment.
    if (state === "checking") {
      const said = unexpired.find(saidToPause);
      if (said) {
        actions.push(...saidPause(said));
        running -= 1;
        continue;
      }
    }

    if (state === "planning") {
      if (resumed) {
        actions.push({
          type: "set-state",
          issue: issue.number,
          from: "planning",
          to: "queued",
          reason: "resumed",
        });
        continue;
      }
      if (live.length === 0) {
        // A split whose Claim was released but whose state label is still on: finish the removal.
        const latest = latestPlan(issue.comments, isEngine);
        const header = latest ? checkPlanHeader(latest.data, { trusted: true }) : null;
        if (header?.ok && header.header.split?.length && splitListed(issue, latest.n)) {
          actions.push(...splitActions(issue, latest, header.header.split, { from: "planning" }));
          continue;
        }
        actions.push({
          type: "notice",
          issue: issue.number,
          code: "planning-without-claim",
          message: "In factory:planning with no Claim of this engine: left alone.",
        });
        continue;
      }
      // The plan Stage's result, for the newest Claim that has not expired. Only
      // the engine's own comments count, and only the highest plan number is read.
      const current = unexpired.at(-1);
      if (current) {
        const plan = latestPlan(issue.comments, isEngine);
        const answered = plan && plan.claim === current.claim;
        const checked = answered
          ? checkPlanHeader(plan.data, { trusted: true, specPlan: onSpecPlan })
          : null;
        if (checked?.ok) {
          const { split } = checked.header;
          const want = decisionForPlan({
            header: checked.header,
            planNumber: plan.n,
            planApproval: cfg.plan_approval,
            specPlan: onSpecPlan,
            // null when this read did not carry the issue's text: no criteria rule then.
            // Nor once criteria were asked: an answer settles it, so it is not asked again.
            criteria:
              typeof issue.body === "string" &&
              !(issue.comments ?? []).some(
                (c) =>
                  isEngine(c.author) && parseDecisionRequest(c.body)?.kinds.includes("criteria"),
              )
                ? acceptanceCriteria(issue.body)
                : null,
          });
          if (want) {
            // One request for the plan, posted once: a sweep that ended after
            // the comment finds it again and only moves the task.
            const posted = (issue.comments ?? []).slice(
              (issue.comments ?? []).findIndex((c) => c.id === plan.commentId) + 1,
            );
            const already = posted.some(
              (c) => isEngine(c.author) && parseDecisionRequest(c.body)?.plan === plan.n,
            );
            if (!already) {
              actions.push({
                type: "post-decision-request",
                issue: issue.number,
                body: renderDecisionRequest({
                  attempt: current.attempt,
                  plan: plan.n,
                  kinds: want.kinds,
                  title: want.title,
                  intro: want.intro,
                  questions: want.questions,
                }),
              });
            }
            actions.push({
              type: "set-state",
              issue: issue.number,
              from: "planning",
              to: "needs-decision",
              reason: `decision-request:${want.kinds.join("+")}`,
            });
            actions.push({
              type: "release",
              issue: issue.number,
              commentId: current.commentId,
              reason: "question",
            });
            running -= 1;
            continue;
          }
          if (split?.length) {
            const child = subIssueOf(issue);
            if (child?.error) {
              actions.push(parentUnreadable(issue, child));
              continue;
            }
            if (child) {
              // One level only: a sub-issue whose own plan splits waits for a person.
              actions.push(
                ...splitTooDeepActions(issue, { n: plan.n, split }, child, current.attempt),
              );
              actions.push({
                type: "set-state",
                issue: issue.number,
                from: "planning",
                to: "needs-decision",
                reason: "split-too-deep",
              });
              actions.push({
                type: "release",
                issue: issue.number,
                commentId: current.commentId,
                reason: "question",
              });
            } else {
              actions.push(
                ...splitActions(issue, plan, split, {
                  from: "planning",
                  release: current.commentId,
                }),
              );
            }
            running -= 1;
            continue;
          }
          // The move first, then the release: a release that fails afterwards
          // leaves a planned issue with a live plan Claim, which is released below.
          actions.push({
            type: "set-state",
            issue: issue.number,
            from: "planning",
            to: "planned",
            reason: "plan-valid",
          });
          actions.push({
            type: "release",
            issue: issue.number,
            commentId: current.commentId,
            reason: "done",
          });
          running -= 1;
          continue;
        }
        const failure = planFailureFor(issue.comments, isEngine, current.claim);
        if (answered || failure) {
          // A plan the sweep cannot read, or a Stage that left none: one failed Attempt.
          actions.push({
            type: "release",
            issue: issue.number,
            commentId: current.commentId,
            reason: "failed",
          });
          actions.push({
            type: "set-state",
            issue: issue.number,
            from: "planning",
            to: "queued",
            reason: answered ? "plan-malformed" : "plan-failed",
          });
          running -= 1;
          continue;
        }
      }
      for (const claim of expiredNow) {
        actions.push(...cancelAndRelease(issue, claim));
      }
      if (expiredNow.length && unexpired.length === 0) {
        actions.push({
          type: "set-state",
          issue: issue.number,
          from: "planning",
          to: "queued",
          reason: "claim-expired",
        });
        running -= 1;
      }
      continue;
    }

    if (state === "planned") {
      // A plan Claim still live on a planned issue: the release after the move did not land.
      const stale = live.filter((c) => c.stage === "plan");
      if (stale.length) {
        for (const claim of stale) {
          actions.push({
            type: "release",
            issue: issue.number,
            commentId: claim.commentId,
            reason: "done",
          });
        }
        continue;
      }
      for (const claim of expiredNow) {
        actions.push(...cancelAndRelease(issue, claim));
      }
      // A build Claim this engine wrote, still live, on an issue that is still
      // planned: a sweep ended between the Claim and the move. Carry on with it.
      const resumable = unexpired.find((c) => c.stage === "build");
      if (resumable) {
        actions.push({
          type: "set-state",
          issue: issue.number,
          from: "planned",
          to: "building",
          reason: "resume-claim",
        });
        actions.push({
          type: "start-stage",
          issue: issue.number,
          stage: "build",
          attempt: resumable.attempt,
          claim: resumable.claim,
        });
        running += 1;
        continue;
      }
      const plan = latestPlan(issue.comments, isEngine);
      if (!plan || !checkPlanHeader(plan.data, { trusted: true }).ok) {
        actions.push({
          type: "notice",
          issue: issue.number,
          code: "planned-without-a-plan",
          message: "In factory:planned with no valid plan of this engine: left alone.",
        });
        continue;
      }
      // A review that asked for changes is a failed Attempt too, and every
      // build Attempt has its own branch, so the next number follows the last.
      const failedBuilds = failedWork();
      const lastBuild = lastAttempt(claims, "build");
      if (failedBuilds >= cfg.max_attempts) {
        actions.push(
          ...askAfterAttempts(
            issue,
            `The build Stage ran ${failedBuilds} times without a verified head`,
            failedBuilds,
          ),
        );
        actions.push({
          type: "set-state",
          issue: issue.number,
          from: "planned",
          to: "needs-decision",
          reason: "attempts-exhausted",
        });
        continue;
      }
      // A deferred Claim whose repair is still on its way (or whose handoff is not finished) leaves the
      // failure unsettled: a rebuild now would be a second writer on the head.
      const unsettled = [...handoffOf.values()].find(
        (h) => h.status === "pending" || h.status === "waiting",
      );
      if (unsettled) {
        actions.push({
          type: "notice",
          issue: issue.number,
          code: "repair-handoff-unsettled",
          message:
            "Waiting to build: a deferred Claim's repair has not ended, so its failure is not settled.",
        });
        continue;
      }
      // A confirmed inherited CI failure holds the build: no Claim, no Attempt, no rebuild. A person is
      // asked once when holds are off or the wait is overdue. `factory:paused` is judged apart, above.
      const hold = inheritedHold({
        comments: issue.comments,
        isEngine,
        nowMs,
        enabled: cfg.inherited_holds.enabled === true,
        escalateAfterHours: cfg.inherited_holds.escalate_after_hours,
      });
      if (hold.kind === "ask" || hold.kind === "hold") {
        const asked = (issue.comments ?? []).some(
          (c) =>
            isEngine(c.author) &&
            Date.parse(c.createdAt) >= hold.sinceMs &&
            String(c.body).includes(INHERITED_HOLD_TITLE),
        );
        if (hold.kind === "ask" && !asked) {
          actions.push(
            {
              type: "post-decision-request",
              issue: issue.number,
              body: inheritedHoldRequest({
                plan: plan.n,
                why: hold.why,
                hours: cfg.inherited_holds.escalate_after_hours,
              }),
            },
            {
              type: "set-state",
              issue: issue.number,
              from: "planned",
              to: "needs-decision",
              reason: "inherited-ci-failure",
            },
          );
          continue;
        }
        actions.push({
          type: "notice",
          issue: issue.number,
          code: "inherited-ci-failure-hold",
          message: "Waiting to build: a confirmed inherited CI failure holds new builds.",
        });
        continue;
      }
      if (!slotFree()) continue;
      // Two builds never collide: wait while a task that holds a build overlaps.
      const mine = checkPlanHeader(plan.data, { trusted: true }).header.allowed_paths;
      const holder = heldPaths.find(
        (h) => h.number !== issue.number && (h.paths === null || taskPathsOverlap(mine, h.paths)),
      );
      if (holder) {
        actions.push({
          type: "notice",
          issue: issue.number,
          code: "waiting-on-overlap",
          message:
            holder.paths === null
              ? `Waiting to build: #${holder.number} holds a build and its Allowed paths cannot be read.`
              : `Waiting to build: its Allowed paths overlap #${holder.number}, which holds a build.`,
        });
        continue;
      }
      if (!admit(issue, "build")) continue;
      heldPaths.push({ number: issue.number, paths: mine });
      const attempt = Math.max(failedBuilds, lastBuild) + 1;
      const claim = newClaim("build", issue.number, attempt, applyVoid(issue, isEngine));
      actions.push({ type: "claim", issue: issue.number, claim, body: renderClaimComment(claim) });
      actions.push({ type: "set-state", issue: issue.number, from: "planned", to: "building" });
      actions.push({
        type: "start-stage",
        issue: issue.number,
        stage: "build",
        attempt,
        claim: claim.claim,
      });
      running += 1;
      continue;
    }

    if (state === "building") {
      if (resumed) {
        actions.push({
          type: "set-state",
          issue: issue.number,
          from: "building",
          to: "planned",
          reason: "resumed",
        });
        continue;
      }
      // A release `deferred` that landed before the move left the label behind: the writer moves it.
      const stuck = repairLabelMove({
        issue,
        state: "building",
        handoffs: [...handoffOf.values()],
        claims,
      });
      if (stuck.length && live.every((c) => c.stage === "ci-repair")) {
        actions.push(...stuck);
        continue;
      }
      if (live.length === 0) {
        actions.push({
          type: "notice",
          issue: issue.number,
          code: "building-without-claim",
          message: "In factory:building with no Claim of this engine: left alone.",
        });
        continue;
      }
      // The build Stage's result, for the newest Claim that has not expired.
      const current = unexpired.filter((c) => c.stage === "build").at(-1);
      if (current) {
        // A repair Claim written for this Claim whose handoff never finished ran nothing: whichever
        // way the task goes on, it is released with no round and no Attempt (the handoff keeps its own).
        const strays = strayRepairClaims({
          claims,
          comments: issue.comments,
          origin: current,
          nowMs,
        }).flatMap((claim) => strayRelease(issue, claim));
        const release = (reason) => ({
          type: "release",
          issue: issue.number,
          commentId: current.commentId,
          reason,
        });
        const move = (to, reason) => ({
          type: "set-state",
          issue: issue.number,
          from: "building",
          to,
          reason,
        });
        if (widerPathsRequestFor(issue.comments, isEngine, current.claim)) {
          // The builder asked for wider Allowed paths: a Decision Request is
          // posted, and the choice is a person's.
          actions.push(...strays, move("needs-decision", "wider-paths"), release("question"));
          running -= 1;
          continue;
        }
        if (buildQuestionsFor(issue.comments, isEngine, current.claim)) {
          // A factory-mode Chief of Staff ended on questions it cannot rule on
          // (ADR 0040): not a failed Attempt. Re-queuing re-plans with the answers.
          actions.push(...strays, move("needs-decision", "build-questions"), release("question"));
          running -= 1;
          continue;
        }
        if (buildFailureFor(issue.comments, isEngine, current.claim)) {
          actions.push(...strays, release("failed"), move("planned", "build-failed"));
          running -= 1;
          continue;
        }
        // Only the pull request on this Attempt's own branch answers this Claim.
        const pull = (issue.pulls ?? []).find(
          (p) => p.state === "OPEN" && p.branch === buildBranch(issue.number, current.attempt),
        );
        if (pull?.ci === "SUCCESS") {
          // A verified head: pushed, a pull request that closes the issue, CI green.
          actions.push(...strays, move("reviewing", "head-verified"), release("done"));
          // After the move: a close that fails never holds it (the shell lets it fail alone).
          actions.push(...supersededClosures(issue, claims, isEngine, pull));
          running -= 1;
          continue;
        }
        if (pull?.ci === "FAILURE" || pull?.ci === "ERROR") {
          const inherited = inheritedRedHead({
            issue,
            isEngine,
            nowMs,
            cfg,
            pull,
            plan: latestPlan(issue.comments, isEngine)?.n ?? 1,
            from: "building",
            releases: [release("question")],
          });
          if (inherited) {
            actions.push(...strays, ...inherited);
            running -= 1;
            continue;
          }
          const failedNote = missingCiFailedNote(issue, isEngine, pull);
          // An opted-in installation hands the red head to one repair first; every other case
          // leaves the failure to the rule below (one failed Attempt, back to `planned`).
          const handoff = repairHandoffPlan({
            issue,
            origin: current,
            pull,
            claims,
            comments: issue.comments,
            isEngine,
            cfg,
            supported: ctx.capabilities?.ciRepair === true,
            fromState: "building",
            newRepairClaim: () =>
              newClaim("ci-repair", issue.number, current.attempt, applyVoid(issue, isEngine)),
            failedNote,
            admit: () => admit(issue, "ci-repair"),
            nowMs,
          });
          if (handoff.kind === "handoff") {
            actions.push(...handoff.actions);
            continue;
          }
          // One note per head says which checks failed, for the next Attempt's brief.
          if (failedNote) actions.push({ type: "comment", issue: issue.number, body: failedNote });
          actions.push(...strays, release("failed"), move("planned", "ci-failed"));
          running -= 1;
          continue;
        }
      }
      for (const claim of expiredNow) {
        actions.push(...cancelAndRelease(issue, claim));
        // A repair Claim written for an expired Claim never started (its handoff did not finish).
        if (claim.stage === "build") {
          for (const stray of strayRepairClaims({
            claims,
            comments: issue.comments,
            origin: claim,
            nowMs,
          }))
            if (!expiredNow.includes(stray)) actions.push(...strayRelease(issue, stray));
        }
      }
      if (expiredNow.length && unexpired.length === 0) {
        actions.push({
          type: "set-state",
          issue: issue.number,
          from: "building",
          to: "planned",
          reason: "claim-expired",
        });
        running -= 1;
      }
      continue;
    }

    // `factory:repairing-ci`: read, never started here. Only a repair Claim that a
    // deferred Claim's handoff names holds the label (labels/evidence.mjs), so with none the label is
    // a person's mistake and reconciliation has already put it back.
    if (state === "repairing-ci") {
      const current = [...handoffOf.values()].filter((h) => h.repair).at(-1);
      if (!current) {
        actions.push({
          type: "notice",
          issue: issue.number,
          code: "repairing-ci-without-repair",
          message: "In factory:repairing-ci with no repair Claim of this engine: left alone.",
        });
        continue;
      }
      // An expired repair Claim keeps its failed Attempt, so only an unexpired one is paused.
      const liveRepair = unexpired.find((c) => c.claim === current.repair.claim);
      const refusal = liveRepair ? releaseRefusal(issue, liveRepair, isEngine) : null;
      if (refusal) {
        actions.push(
          ...refusalPauseActions({ issue, claim: liveRepair, value: refusal, isEngine }),
        );
        running -= 1;
        continue;
      }
      if (current.status === "pending") continue;
      const move = (to, reason) => ({
        type: "set-state",
        issue: issue.number,
        from: "repairing-ci",
        to,
        reason,
      });
      // The repair's own Claim, expired with no release: released here, and the original failure
      // is charged once through its deferred Claim (`failedOf`), never through this one.
      if (live.some((c) => c.claim === current.repair.claim)) {
        actions.push(...cancelAndRelease(issue, current.repair));
      }
      if (current.outcome === "done") {
        const pull = originPullOf(issue, claims, current.origin);
        if (pull?.ci === "SUCCESS") {
          actions.push(move("reviewing", "repair-verified"));
          running -= 1;
        } else if (nowMs >= Date.parse(current.repair.expires) + REPAIR_CI_WAIT_HOURS * 3_600_000) {
          // Pending CI, or no open pull request, for good: the label would hold a Slot and the path
          // locks for ever, and no Attempt is counted (red CI never gets here: it settles as `failed`).
          actions.push(
            {
              type: "post-decision-request",
              issue: issue.number,
              body: repairAwaitRequest({
                plan: latestPlan(issue.comments, isEngine)?.n ?? 1,
                pull,
              }),
            },
            move("needs-decision", "repair-ci-unconfirmed"),
          );
          running -= 1;
        } else {
          actions.push({
            type: "notice",
            issue: issue.number,
            code: "repairing-ci-awaiting-ci",
            message: "The repair ended done; waiting for green CI on the pull request's head.",
          });
        }
        continue;
      }
      if (current.outcome === null) {
        // Paused or stopped: no result, no Attempt. Back one state once nothing is live, as a pause is lifted.
        if (live.length === 0 && resumed) {
          actions.push(move("planned", "resumed"));
          running -= 1;
        }
        continue;
      }
      const redPull = originPullOf(issue, claims, current.origin);
      const failedNote = redPull ? missingCiFailedNote(issue, isEngine, redPull) : null;
      if (failedNote) actions.push({ type: "comment", issue: issue.number, body: failedNote });
      // A `done` repair read as failed by its pull request's red CI: the note is written first, in the
      // sweep that moves the task, so the charge is durable and a sweep that ends between them
      // finds it and writes nothing twice.
      if (current.repair.released === "done" && !current.recorded) {
        actions.push({
          type: "comment",
          issue: issue.number,
          body: renderRepairSettled({ claim: current.origin.claim, repair: current.repair.claim }),
        });
      }
      actions.push(move("planned", current.outcome === "error" ? "repair-error" : "repair-failed"));
      running -= 1;
      continue;
    }

    if (state === "reviewing") {
      // The pull request the build Attempt opened, on that Attempt's own branch.
      const pull = buildPullOf(issue, claims);
      if (!pull?.head) {
        actions.push({
          type: "notice",
          issue: issue.number,
          code: "reviewing-without-a-pull-request",
          message:
            "In factory:reviewing with no open pull request on the build Attempt's branch: left alone.",
        });
        continue;
      }
      // A close that failed after the move is retried here, while the task is still in review.
      actions.push(...supersededClosures(issue, claims, isEngine, pull));
      recordConflict(issue, pull);
      const reviewClaims = live.filter((c) => c.stage === "review");
      const releaseReviews = (reason) =>
        reviewClaims.map((claim) => ({
          type: "release",
          issue: issue.number,
          commentId: claim.commentId,
          reason,
        }));
      // The head's Stage check, read only when the engine wrote it. A new head
      // has none, so a fix push is always reviewed again.
      const latestCheck = engineStageCheck(read.statuses?.[pull.head], REVIEW_CONTEXT, isEngine);
      // A failure older than a live review Claim is the review before it: a re-review on the same
      // head is running, and its own check replaces that one.
      const rerunning = unexpired.filter((c) => c.stage === "review").at(-1);
      const check =
        latestCheck?.state === "failure" &&
        rerunning &&
        Date.parse(latestCheck.createdAt) < Date.parse(rerunning.createdAt)
          ? null
          : latestCheck;
      if (check?.state === "success") {
        actions.push(
          {
            type: "set-state",
            issue: issue.number,
            from: "reviewing",
            to: "checking",
            reason: "review-passed",
          },
          ...releaseReviews("done"),
        );
        running -= 1;
        continue;
      }
      if (check?.state === "failure") {
        // One failed Attempt, whoever the Claim was: a Response round answers it, or with no
        // such Stage on the engine, back to building with the findings.
        const failedAttempts = failedRuns() + 1;
        // Only declined Blocking threads fail the review: another round would answer nothing new,
        // so a person decides. No Stage starts, so the Daily cap does not hold it.
        if (responds && failedAttempts < cfg.max_attempts && pull.reviewHeld > 0) {
          actions.push(
            ...releaseReviews("failed"),
            ...askAboutReview(pull, "held", pull.reviewHeld),
            {
              type: "set-state",
              issue: issue.number,
              from: "reviewing",
              to: "needs-decision",
              reason: "review-held",
            },
          );
          running -= 1;
          continue;
        }
        // Under the Daily cap a task that cannot start its next Stage waits as it is: nothing
        // is released or noted yet, so the Attempt is counted once, when the Stage starts.
        if (
          failedAttempts < cfg.max_attempts &&
          !admit(issue, responds ? REVIEW_RESPOND_STAGE : "build")
        )
          continue;
        const note = `<!-- factory:review-findings${VERSION_TOKEN} head=${pull.head} -->`;
        const previousNote = note.replace(VERSION_TOKEN, "");
        const last = (issue.comments ?? []).filter(
          (c) => isEngine(c.author) && (c.body.includes(note) || c.body.includes(previousNote)),
        );
        // A round answers the open threads in the pull request: no note for a build to read.
        if (last.length === 0 && !responds) {
          actions.push({
            type: "comment",
            issue: issue.number,
            body:
              `${note}\nThe review Stage asked for changes on pull request #${pull.number} ` +
              `(${untrustedText(check.description, 140)}). The findings are its open review threads, ` +
              `which the next build Attempt works from.`,
          });
        }
        actions.push(...releaseReviews("failed"));
        if (failedAttempts >= cfg.max_attempts) {
          actions.push(
            ...askAfterAttempts(
              issue,
              `The build and review Stages ran ${failedAttempts} times without a passing review`,
              failedAttempts,
            ),
          );
          actions.push({
            type: "set-state",
            issue: issue.number,
            from: "reviewing",
            to: "needs-decision",
            reason: "attempts-exhausted",
          });
          running -= 1;
          continue;
        }
        if (responds) {
          toReviewResponding("reviewing");
          continue;
        }
        const attempt = lastAttempt(claims, "build") + 1;
        const claim = newClaim("build", issue.number, attempt, applyVoid(issue, isEngine));
        actions.push({
          type: "claim",
          issue: issue.number,
          claim,
          body: renderClaimComment(claim),
        });
        actions.push({
          type: "set-state",
          issue: issue.number,
          from: "reviewing",
          to: "building",
          reason: "review-failed",
        });
        actions.push({
          type: "start-stage",
          issue: issue.number,
          stage: "build",
          attempt,
          claim: claim.claim,
        });
        continue;
      }
      // A conflicted head is resolved before anything else judges it.
      if (
        pull.mergeable === false &&
        canResolve &&
        toResolving("reviewing", () =>
          live.flatMap((claim) =>
            cancelAndRelease(issue, claim, expiredNow.includes(claim) ? "expired" : "stopped"),
          ),
        )
      ) {
        continue;
      }
      // No check yet, `pending`, or `error`: the Stage is running or has ended
      // without a result. A Claim that is still live is waited for; the Claim's
      // expiry is what retries an `error` (a stale `error` stays on the head
      // until the next run writes `pending`, so it is not read as an answer).
      // An `error` newer than the live review Claim's own comment is that run's
      // answer (an older one is a leftover of an earlier run): the Claim is
      // released `error` and the review starts again, free the first time.
      const liveReview = unexpired.filter((c) => c.stage === "review").at(-1);
      // A refusal before the Launcher started (#687): the engine's own `error` check, newer than
      // the live Claim, whose description is a refusal of the closed list. Only a maintainer can
      // fix it, so the task is paused (comment, `factory:paused`, Claim released `paused`): never
      // an Attempt, never retried.
      const refusal = checkRefusal(check, liveReview);
      if (refusal) {
        actions.push(
          ...refusalPauseActions({ issue, claim: liveReview, value: refusal, isEngine }),
        );
        running -= 1;
        continue;
      }
      if (
        check?.state === "error" &&
        liveReview &&
        Date.parse(check.createdAt) >= Date.parse(liveReview.createdAt)
      ) {
        erroredNow.add(liveReview);
        actions.push({
          type: "release",
          issue: issue.number,
          commentId: liveReview.commentId,
          reason: "error",
        });
      }
      const reviewExpired = expiredNow.filter((c) => c.stage === "review");
      for (const claim of reviewExpired) {
        actions.push(...cancelAndRelease(issue, claim));
      }
      if (unexpired.some((c) => c.stage === "review" && !erroredNow.has(c))) continue;
      const failedReviews = failedOf("review");
      if (failedReviews >= cfg.max_attempts) {
        actions.push(
          ...askAfterAttempts(
            issue,
            `The review Stage ran ${failedReviews} times without a result`,
            failedReviews,
          ),
        );
        actions.push({
          type: "set-state",
          issue: issue.number,
          from: "reviewing",
          to: "needs-decision",
          reason: "attempts-exhausted",
        });
        running -= 1;
        continue;
      }
      if (headHeld(issue, pull)) continue;
      if (!admit(issue, "review")) continue;
      const attempt = failedReviews + 1;
      const claim = newClaim("review", issue.number, attempt);
      actions.push({ type: "claim", issue: issue.number, claim, body: renderClaimComment(claim) });
      actions.push({
        type: "start-stage",
        issue: issue.number,
        stage: "review",
        attempt,
        claim: claim.claim,
      });
      continue;
    }

    if (state === "review-responding") {
      // A release `deferred` that landed before the move left the label behind: the writer moves it.
      const stuckRound = repairLabelMove({
        issue,
        state: "review-responding",
        handoffs: [...handoffOf.values()],
        claims,
      });
      if (stuckRound.length && live.every((c) => c.stage === "ci-repair")) {
        actions.push(...stuckRound);
        continue;
      }
      const pull = buildPullOf(issue, claims);
      const roundClaims = live.filter((c) => c.stage === REVIEW_RESPOND_STAGE);
      // A repair Claim written for a round whose handoff never finished ran nothing: whichever way
      // the task leaves this state, it is released with no round and no Attempt.
      const strays = roundClaims.flatMap((claim) =>
        strayRepairClaims({ claims, comments: issue.comments, origin: claim, nowMs }).flatMap(
          (stray) => strayRelease(issue, stray),
        ),
      );
      const move = (to, reason) => ({
        type: "set-state",
        issue: issue.number,
        from: "review-responding",
        to,
        reason,
      });
      // A round that cannot run is answered the way a failed review is without the Stage: a build
      // Attempt from `main`. The failed review was counted when the round started, and the round
      // itself ran nothing, so its Claim is released with no Attempt of its own.
      const rebuildInstead = (reason, failure) => {
        const spent = failedWork();
        if (spent >= cfg.max_attempts) {
          actions.push(
            ...askAfterAttempts(issue, `The Stages on this task failed ${spent} times`, spent),
            ...strays,
            ...roundClaims.flatMap((claim) => cancelAndRelease(issue, claim, "stopped")),
            move("needs-decision", "attempts-exhausted"),
          );
          running -= 1;
          return;
        }
        if (!admit(issue, "build")) return;
        // The next build reads the failed head's findings from the note, once per head.
        if (pull?.head) {
          const note = `<!-- factory:review-findings${VERSION_TOKEN} head=${pull.head} -->`;
          const noted = (issue.comments ?? []).some(
            (c) =>
              isEngine(c.author) &&
              (c.body.includes(note) || c.body.includes(note.replace(VERSION_TOKEN, ""))),
          );
          if (!noted) {
            actions.push({
              type: "comment",
              issue: issue.number,
              body:
                `${note}\nThe review Stage asked for changes on pull request #${pull.number} ` +
                `(${untrustedText(failure?.description, 140)}). The findings are its open review threads, ` +
                `which the next build Attempt works from.`,
            });
          }
        }
        actions.push(
          ...strays,
          ...roundClaims.flatMap((claim) => cancelAndRelease(issue, claim, "stopped")),
        );
        const attempt = lastAttempt(claims, "build") + 1;
        const claim = newClaim("build", issue.number, attempt, applyVoid(issue, isEngine));
        actions.push(
          { type: "claim", issue: issue.number, claim, body: renderClaimComment(claim) },
          move("building", reason),
          {
            type: "start-stage",
            issue: issue.number,
            stage: "build",
            attempt,
            claim: claim.claim,
          },
        );
      };
      if (!pull?.head) {
        // A merged pull request is the task's result, not a round that cannot run.
        const merged = (issue.pulls ?? []).some(
          (p) =>
            p.state === "MERGED" &&
            p.branch === buildBranch(issue.number, lastAttempt(claims, "build")),
        );
        if (merged) {
          actions.push({
            type: "notice",
            issue: issue.number,
            code: "review-responding-without-a-pull-request",
            message:
              "In factory:review-responding with no open pull request on the build Attempt's branch: left alone.",
          });
        } else {
          rebuildInstead("no-pull-request", null);
        }
        continue;
      }
      // The round answers the failure on one head. When the engine's failed review is no longer
      // on the pull request's head, the head moved: the round pushed it (its note names it), or
      // someone else did. Either way it is a new head, and the review starts on it as on any head.
      const failure = engineStageCheck(read.statuses?.[pull.head], REVIEW_CONTEXT, isEngine);
      // A note counts only after the newest round's Claim: an earlier round's note on this same
      // head answered an earlier failure.
      const newestRound = claims.filter((c) => c.stage === REVIEW_RESPOND_STAGE).at(-1);
      const response = reviewResponseNotes(issue.comments, isEngine).some(
        (n) => n.next === pull.head && n.commentId > Number(newestRound?.commentId ?? 0),
      );
      // A review check that has not ended (a person re-ran it) or ended in an error is on the
      // failed head only when an engine failure of the review stands under it: a re-run reads the
      // pull request's head when it starts, so on a head someone else pushed it shows no failure
      // and the head moved. A pending check is waited for only while the round's Claim is live.
      const failedBefore = (read.statuses?.[pull.head] ?? []).some(
        (s) => s?.context === REVIEW_CONTEXT && isEngine(s.creator) && s.state === "failure",
      );
      const unsettled = !response && failedBefore && ["pending", "error"].includes(failure?.state);
      if (
        unsettled &&
        failure.state === "pending" &&
        roundClaims.some((c) => unexpired.includes(c))
      )
        continue;
      if (failure?.state !== "failure" && !unsettled) {
        // The round pushed a head and its CI is red: the same plan as a build head, from this round's Claim.
        const roundOrigin = unexpired.filter((c) => c.stage === REVIEW_RESPOND_STAGE).at(-1);
        // CI is normally still running at the first sweep after the push: a repair can only be
        // handed a result, so the round's Claim is waited on while it lasts. Its expiry ends the wait.
        if (
          response &&
          roundOrigin &&
          cfg.ci_repair?.enabled === true &&
          ctx.capabilities?.ciRepair === true &&
          !["SUCCESS", "FAILURE", "ERROR"].includes(pull.ci)
        )
          continue;
        if (response && roundOrigin && (pull.ci === "FAILURE" || pull.ci === "ERROR")) {
          const failedNote = missingCiFailedNote(issue, isEngine, pull);
          const handoff = repairHandoffPlan({
            issue,
            origin: roundOrigin,
            pull,
            claims,
            comments: issue.comments,
            isEngine,
            cfg,
            supported: ctx.capabilities?.ciRepair === true,
            fromState: "review-responding",
            newRepairClaim: () =>
              newClaim("ci-repair", issue.number, roundOrigin.attempt, applyVoid(issue, isEngine)),
            failedNote,
            admit: () => admit(issue, "ci-repair"),
            nowMs,
          });
          if (handoff.kind === "handoff") {
            actions.push(...handoff.actions);
            continue;
          }
        }
        actions.push(...strays);
        for (const claim of roundClaims) {
          actions.push(
            ...(response
              ? [
                  {
                    type: "release",
                    issue: issue.number,
                    commentId: claim.commentId,
                    reason: "done",
                  },
                ]
              : cancelAndRelease(issue, claim, expiredNow.includes(claim) ? "expired" : "stopped")),
          );
        }
        actions.push(move("reviewing", response ? "response-pushed" : "head-moved"));
        continue;
      }
      // The round cannot run on this pull request: the Caller's own gate check refused it for this
      // round's Claim, or the Caller was not there to dispatch.
      const refused = newestRound
        ? reviewResponseRefusals(issue.comments, isEngine).has(newestRound.claim)
        : false;
      if (refused || callerMissing) {
        rebuildInstead(refused ? "gate-refused" : "caller-missing", failure);
        continue;
      }
      // The head still carries the failed review. The Stage has no check of its own: a run that
      // ended says so in its release comment, and one that did not is waited for until it expires.
      const current = unexpired.filter((c) => c.stage === REVIEW_RESPOND_STAGE).at(-1);
      // A round that counted as an Attempt and left no new head: another round would meet the
      // same threads, so a person decides. The first `error` in a row is free and retries.
      let leftNoHead = false;
      if (current) {
        const ended = reviewRespondOutcome(issue.comments, isEngine, current.claim);
        if (ended === null) continue;
        const roundsBefore = failedOf(REVIEW_RESPOND_STAGE);
        if (ended === "error") erroredNow.add(current);
        else failedNow.add(current);
        leftNoHead = failedOf(REVIEW_RESPOND_STAGE) > roundsBefore;
        actions.push({
          type: "release",
          issue: issue.number,
          commentId: current.commentId,
          reason: ended === "error" ? "error" : "failed",
        });
      }
      for (const claim of expiredNow.filter((c) => c.stage === REVIEW_RESPOND_STAGE)) {
        actions.push(...cancelAndRelease(issue, claim));
        leftNoHead = true;
      }
      actions.push(...strays);
      // A round that ended without a head is another Attempt, on the same failed review.
      const spent = failedWork();
      if (spent >= cfg.max_attempts) {
        actions.push(
          ...askAfterAttempts(issue, `The Stages on this task failed ${spent} times`, spent),
          move("needs-decision", "attempts-exhausted"),
        );
        running -= 1;
        continue;
      }
      // A request already posted for this round, whose move did not land, is waited on, not answered by another round.
      const newestClaimId = Math.max(0, ...claims.map((c) => Number(c.commentId)));
      if (
        leftNoHead ||
        (lastRequest?.kinds.includes("review-respond") &&
          Number(lastRequest.commentId) > newestClaimId)
      ) {
        actions.push(
          ...askAboutReview(pull, "no-head", 0),
          move("needs-decision", "round-no-head"),
        );
        running -= 1;
        continue;
      }
      if (!admit(issue, REVIEW_RESPOND_STAGE)) continue;
      const attempt = failedOf(REVIEW_RESPOND_STAGE) + 1;
      const claim = newClaim(REVIEW_RESPOND_STAGE, issue.number, attempt);
      actions.push(
        { type: "claim", issue: issue.number, claim, body: renderClaimComment(claim) },
        {
          type: "start-stage",
          issue: issue.number,
          stage: REVIEW_RESPOND_STAGE,
          attempt,
          claim: claim.claim,
        },
      );
      continue;
    }

    if (state === "checking") {
      const pull = buildPullOf(issue, claims);
      if (!pull?.head) {
        actions.push({
          type: "notice",
          issue: issue.number,
          code: "checking-without-a-pull-request",
          message:
            "In factory:checking with no open pull request on the build Attempt's branch: left alone.",
        });
        continue;
      }
      actions.push(...supersededClosures(issue, claims, isEngine, pull));
      recordConflict(issue, pull);
      // A resolve Claim still live after its push: the release after the move here did not land.
      const resolved = new Set(resolvedNotes(issue.comments, isEngine).map((r) => r.claim));
      for (const claim of live.filter((c) => c.stage === "resolve" && resolved.has(c.claim))) {
        actions.push({
          type: "release",
          issue: issue.number,
          commentId: claim.commentId,
          reason: "done",
        });
      }
      // The Stage checks on the pull request's current head, read only when
      // the engine wrote them. A new head has none, so it is checked again.
      const statuses = read.statuses?.[pull.head];
      // A head the security Stage pushed (ADR 0055) is a new head, not a build.
      const notes = securityNotes(issue.comments, isEngine);
      const madeBy = fixThatMade(issue, isEngine, pull.head);
      const stages = stagesOf(issue, isEngine);
      const checkOf = Object.fromEntries(
        stages.map((stage) => [
          stage,
          engineStageCheck(statuses, CHECK_STAGE_CONTEXTS[stage], isEngine),
        ]),
      );
      const { qa } = checkOf;
      let { security } = checkOf;
      // `fixed on next head` is written only on a replaced head. Read on the current one,
      // the pull request's new head has not reached this read yet: no result, and no failure.
      if (securityFixed(security)) checkOf.security = null;
      let failedStages = stages.filter((stage) => checkOf[stage]?.state === "failure");
      // Each Stage runs under its own Claim, as the review Stage does. A check that answered
      // (`success` or `failure`) ends its Stage; every other state (none, `pending`,
      // `error`) means the Stage is running or ended without a result.
      const answered = (stage) =>
        checkOf[stage]?.state === "success" || checkOf[stage]?.state === "failure";
      // The heads a fix replaced: noted by the publish step, held as such by the engine.
      const inForceOn = (head) =>
        claims.some(
          (c) =>
            c.stage === "security" &&
            Number(c.commentId) > restartFloor &&
            (claimHeadOf(c) ?? holdRecords.find((r) => r.claim === c.claim)?.head) === head &&
            evidenceInForce(issue, c),
        );
      const fixedHeads = notes.fixes
        .filter(afterRequest)
        // In force, a status and a note alone count no Attempt.
        .filter((fix) => !inForceOn(fix.head))
        .filter((fix) =>
          securityFixed(engineStageCheck(read.statuses?.[fix.head], SECURITY_CONTEXT, isEngine)),
        )
        .map((fix) => fix.head);
      // A Claim written before the fix's note ran on the replaced head: it holds nothing here.
      const replaced = new Set(
        madeBy
          ? live.filter(
              (c) => FIX_HEAD_STAGES.includes(c.stage) && Number(c.commentId) < madeBy.commentId,
            )
          : [],
      );
      const standing = live.filter((c) => !replaced.has(c));
      const stageClaims = (stage) => standing.filter((c) => c.stage === stage);
      // Claims already released in this pass (an `error`, an expiry, or an answered Stage's Claim
      // released `done`): never released twice.
      const handled = new Set();
      // Close the Claims of both Stages as the task leaves `checking`, or when a Stage's check
      // answered: an answered Stage's Claim is always `done`; one still running is
      // cancelled by its nonce and released `stopped` (never an Attempt), or `expired`.
      const closeStageClaims = () =>
        stages.flatMap((stage) =>
          stageClaims(stage).flatMap((claim) => {
            if (handled.has(claim)) return [];
            // An answered Stage ran to a result (a `failure` is that result, counted through the
            // failed head, not as a Stage run without one): its Claim is `done`.
            if (answered(stage)) return releaseOf(claim, "done");
            // A Claim that was ended on purpose keeps why, so it counts no Attempt.
            const why = endingOf(claim);
            const out = cancelAndRelease(
              issue,
              claim,
              ["paused", "stopped"].includes(why)
                ? why
                : expiredNow.includes(claim)
                  ? "expired"
                  : "stopped",
            );
            // One cancel for a Claim in one sweep.
            return cancelled.has(claim.commentId)
              ? out.filter((a) => a.type !== "cancel-stage")
              : out;
          }),
        );
      for (const claim of replaced) {
        handled.add(claim);
        // The security run is the one that pushed, and is ending on its own.
        const ran =
          claim.stage === "security" ||
          ["success", "failure"].includes(
            engineStageCheck(
              read.statuses?.[madeBy.head],
              CHECK_STAGE_CONTEXTS[claim.stage],
              isEngine,
            )?.state,
          );
        actions.push(
          ...(ran
            ? [{ type: "release", issue: issue.number, commentId: claim.commentId, reason: "done" }]
            : cancelAndRelease(issue, claim, "stopped")),
        );
      }
      // The security run judged: the newest security Claim since the latest restart that no
      // fix head replaced, leaving out one that lost its race.
      const judged = stages.includes("security")
        ? claims
            .filter(
              (c) =>
                c.stage === "security" &&
                c.released !== "lost-race" &&
                Number(c.commentId) > restartFloor &&
                !(madeBy && Number(c.commentId) < madeBy.commentId),
            )
            .at(-1)
        : undefined;
      // The judged Claim on the current head: a head that comes back keeps its old answer.
      const onHead = judgedSecurityClaim({
        claims: claims.filter((c) => !(madeBy && Number(c.commentId) < madeBy.commentId)),
        comments: issue.comments,
        holds: holdRecords,
        floor: restartFloor,
        head: pull.head,
      });
      // Without one, a carried head is judged by the Claim of the head it came from.
      const carried = onHead
        ? undefined
        : claims.find((c) => c.stage === "security" && c.claim === answer?.carried);
      const ownJudged = onHead ?? carried ?? null;
      const ownCheck =
        ownJudged &&
        securityExecution({
          claim: ownJudged,
          status: newestSecurityStatus(statuses, isEngine),
          nowMs,
        }).check;
      // A refusal is judged as a refusal: by its status while the Claim is live and unexpired,
      // and by the engine's comment once the Claim was ended for it. A carried head was
      // never refused.
      const refusedOwn =
        onHead &&
        ((onHead.released === undefined &&
          Date.parse(onHead.expires) > nowMs &&
          refusalCounts(issue, onHead, security, answer)) ||
          (ENDED_REASONS.includes(onHead.released) && refusalSaid(issue, onHead)));
      const inForce = stages.includes("security") && evidenceInForce(issue, ownJudged);
      const evidence =
        inForce && !refusedOwn
          ? ownJudged
            ? evidenceFacts(issue, ownJudged, answer, ownCheck, Boolean(carried))
            : "no-claim"
          : null;
      let securityWaits = false;
      let passedByEvidence = false;
      // A Claim with no head line (an earlier sweep's) is on the head its hold record names.
      const recordedHead = judged
        ? (claimHeadOf(judged) ?? holdRecords.find((r) => r.claim === judged.claim)?.head)
        : undefined;
      if (judged && recordedHead && recordedHead !== pull.head && recordedHead !== madeBy?.head) {
        // A new head arrived: a live run on the old one is cancelled, and none is judged again.
        if (judged.released === undefined && !handled.has(judged)) {
          handled.add(judged);
          actions.push(...cancelAndRelease(issue, judged, "stopped"));
        }
      } else if (
        !evidence &&
        judged &&
        !(judged.released === undefined && checkRefusal(security, judged))
      ) {
        const run = securityExecution({
          claim: judged,
          status: newestSecurityStatus(statuses, isEngine),
          nowMs,
          limitStopped: stoppedRuns.has(`security:${judged.claim}`),
        });
        const suggested = notes.suggestions.some((s) => s.head === pull.head);
        const policy =
          run.execution !== "completed"
            ? "none"
            : securityPassed(run.check)
              ? "pass"
              : securityFixed(run.check)
                ? "fixed"
                : run.check.state === "failure"
                  ? suggested
                    ? "suggest"
                    : "held"
                  : "none";
        const outcome = securityOutcome({
          execution: run.execution,
          policy,
          delivery: "not-required",
          authority: "creator",
          spending: "known",
          disagree: run.disagree,
          qaFailed: qa?.state === "failure",
        });
        if (outcome.holds.length) {
          actions.push(
            ...holdActions(
              outcome.holds.map((kind) => ({ kind, claim: judged.claim, head: pull.head })),
              pull,
              handled,
            ),
          );
          running -= 1;
          continue;
        }
        // A run ended on purpose, or one QA's failure ended, adds no result, note or Attempt; and a
        // check that is not this run's own (another Claim's, or one older than it) is no result.
        if ((outcome.action === "release-ended" && run.check) || !run.check) {
          checkOf.security = null;
        }
        if (outcome.action === "qa-failed-check") {
          failedStages = failedStages.filter((stage) => stage !== "security");
        }
      }
      if (evidence === "no-claim") {
        // A status that somebody wrote on a head without a Claim neither passes nor fails it.
        checkOf.security = null;
      } else if (evidence) {
        const outcome = securityOutcome({
          ...evidence,
          spending: "known",
          qaFailed: qa?.state === "failure",
        });
        if (outcome.holds.length) {
          actions.push(
            ...holdActions(
              outcome.holds.map((kind) => ({ kind, claim: ownJudged.claim, head: pull.head })),
              pull,
              handled,
            ),
          );
          running -= 1;
          continue;
        }
        if (outcome.action === "needs-decision") {
          const marker = checkFailedMarker("security", pull.head);
          const noted = (issue.comments ?? []).some(
            (c) =>
              isEngine(c.author) &&
              (c.body.includes(marker) || c.body.includes(marker.replace(VERSION_TOKEN, ""))),
          );
          if (!noted) {
            actions.push({
              type: "comment",
              issue: issue.number,
              body: `${marker}\n${securityDeliveredNote(pull.number)}`,
            });
          }
          // As after repeated Attempts: one newer than every Claim is this one's.
          const newestClaim = Math.max(0, ...claims.map((c) => Number(c.commentId)));
          const asked =
            lastRequest?.kinds.includes("security") && Number(lastRequest.commentId) > newestClaim;
          if (!asked) {
            actions.push({
              type: "post-decision-request",
              issue: issue.number,
              body: securityDeliveredRequest({
                attempt: lastAttempt(claims, "build") || 1,
                plan: latestPlan(issue.comments, isEngine)?.n ?? 1,
                pull: pull.number,
              }),
            });
          }
          // Its run is over and judged, so its Claim is `done`.
          checkOf.security = { state: "failure" };
          actions.push(...closeStageClaims(), {
            type: "set-state",
            issue: issue.number,
            from: "checking",
            to: "needs-decision",
            reason: "security-report",
          });
          running -= 1;
          continue;
        }
        if (outcome.action === "progress") {
          if (!(ownCheck && securityPassed(ownCheck) && linkedClaim(ownCheck.targetUrl))) {
            actions.push({
              type: "write-security-pass",
              issue: issue.number,
              head: pull.head,
              claim: ownJudged.claim,
            });
          }
          checkOf.security = { context: SECURITY_CONTEXT, state: "success", description: "passed" };
          passedByEvidence = true;
        } else {
          // While the evidence may still come, the Stage counts as going on.
          // No audit starts on a carried head.
          securityWaits = outcome.action === "wait" || Boolean(carried);
          if (outcome.action === "wait") sayUnreadPolicy();
          checkOf.security = null;
        }
      }
      // In force, a status alone passes nothing and fails nothing, whatever path led here. The
      // `error` of a live refusal stays.
      if (
        inForce &&
        !(evidence && passedByEvidence) &&
        (securityPassed(checkOf.security) || checkOf.security?.state === "failure")
      ) {
        checkOf.security = null;
      }
      // A `no audit result` with no run of its own to judge (one held before a restart) is no
      // result: the Stage runs again.
      if (!evidence && !judged && securityNoResult(checkOf.security)) checkOf.security = null;
      // A security Claim of the other engine on this head is waited for, then held.
      let otherWaits = false;
      if (asking) {
        const others = otherEngineClaims({
          comments: issue.comments,
          engine: ctx.engine,
          head: pull.head,
          holds: holdRecords,
          floor: restartFloor,
          confidential: asking.policy === "confidential",
        });
        const waited = waitedOtherClaim(others, {
          engine: ctx.engine,
          writers: answer?.writers,
          nowMs,
        });
        // The other Claim holds the task only where the engine has no judged Claim of its own
        // on this head; beside one, it does no more than keep a new audit from starting.
        // A Claim that was ended on purpose has no result, so it holds nothing back.
        const ownStands = ownJudged && !ENDED_REASONS.includes(ownJudged.released);
        // Comments not all read can hold an own result, so no hold is taken before them.
        const unseen = unread && asking.policy === "confidential";
        if (waited.overdue && !ownStands && !unseen && asking.policy !== "unreadable") {
          const hold = { kind: "unattributed", claim: waited.claim.claim, head: pull.head };
          actions.push(...holdActions([hold], pull, handled));
          running -= 1;
          continue;
        }
        otherWaits = waited.unknown || waited.claim !== null;
        if (otherWaits) {
          if (!ownStands) checkOf.security = null;
          // Where write access could not be read, the shell has said so already.
          if (answer?.writers !== null && !answer?.failed) {
            actions.push({
              type: "notice",
              issue: issue.number,
              code: "security-other-engine",
              message:
                "A security Claim of the other engine may stand on this head: no security Stage starts.",
            });
          }
        }
      }
      security = checkOf.security;
      failedStages = failedStages.filter((stage) => checkOf[stage]?.state === "failure");
      // The fix counts one Attempt, with the failed builds, reviews and checks.
      const noted = new Set([...failedCheckHeads(issue, isEngine, afterRequest), ...fixedHeads]);
      if (madeBy && fixedHeads.includes(madeBy.head)) {
        const spent = failedRuns() + noted.size;
        if (spent >= cfg.max_attempts) {
          actions.push(
            ...askAfterAttempts(
              issue,
              `The build, review and check Stages ran ${spent} times without passing every check`,
              spent,
            ),
            ...closeStageClaims(),
            {
              type: "set-state",
              issue: issue.number,
              from: "checking",
              to: "needs-decision",
              reason: "attempts-exhausted",
            },
          );
          running -= 1;
          continue;
        }
      }
      // A patch only a person may apply: ask them, and count no Attempt.
      const suggestion = notes.suggestions.findLast((s) => s.head === pull.head);
      if (suggestion && security?.state === "failure") {
        if (!(lastRequest && Number(lastRequest.commentId) > suggestion.commentId)) {
          actions.push({
            type: "post-decision-request",
            issue: issue.number,
            body: securitySuggestionRequest({
              attempt: lastAttempt(claims, "build") || 1,
              plan: latestPlan(issue.comments, isEngine)?.n ?? 1,
              pull: pull.number,
            }),
          });
        }
        actions.push(...closeStageClaims(), {
          type: "set-state",
          issue: issue.number,
          from: "checking",
          to: "needs-decision",
          reason: "security-suggestions",
        });
        running -= 1;
        continue;
      }
      if (
        failedStages.length === 0 &&
        pull.mergeable === false &&
        canResolve &&
        toResolving("checking", closeStageClaims)
      ) {
        continue;
      }
      if (failedStages.length === 0) {
        if (
          qa?.state === "success" &&
          securityPassed(security) &&
          (!stages.includes("review") || checkOf.review?.state === "success")
        ) {
          actions.push(...closeStageClaims(), {
            type: "set-state",
            issue: issue.number,
            from: "checking",
            to: "ready-to-merge",
            reason: "checks-passed",
          });
          running -= 1;
          continue;
        }
        // Each Stage that has not answered: a live Claim is waited for; an `error` newer than it
        // releases it `error`, and an expired one is cancelled and released `expired`; then the
        // Stage starts again under a new Claim, or the task goes to needs-decision once the Stage
        // has run `max_attempts` times without a result.
        const starts = [];
        let exhausted = false;
        let refused = false;
        for (const stage of stages) {
          if (answered(stage)) {
            // A Claim an answered Stage left live (its own release not yet written).
            for (const claim of stageClaims(stage)) {
              if (handled.has(claim) && evidenceInForce(issue, claim)) continue;
              handled.add(claim);
              actions.push(...releaseOf(claim, "done"));
            }
            continue;
          }
          const liveStage = unexpired.filter((c) => c.stage === stage && !replaced.has(c)).at(-1);
          // A refusal before the Launcher started (#687): the same pause as the review Stage's.
          const audit = stage === "security" && liveStage && evidenceInForce(issue, liveStage);
          // In force, a refusal is never said for a Claim released already, and counts
          // only by the evidence.
          const refusal =
            stage === "qa" ||
            (audit &&
              (handled.has(liveStage) || !refusalCounts(issue, liveStage, checkOf[stage], answer)))
              ? null
              : checkRefusal(checkOf[stage], liveStage);
          if (refusal) {
            actions.push(
              ...refusalPauseActions({ issue, claim: liveStage, value: refusal, isEngine }),
            );
            refused = true;
            break;
          }
          if (
            checkOf[stage]?.state === "error" &&
            liveStage &&
            !(audit && handled.has(liveStage)) &&
            Date.parse(checkOf[stage].createdAt) >= Date.parse(liveStage.createdAt)
          ) {
            erroredNow.add(liveStage);
            handled.add(liveStage);
            actions.push({
              type: "release",
              issue: issue.number,
              commentId: liveStage.commentId,
              reason: "error",
            });
          }
          for (const claim of expiredNow.filter((c) => c.stage === stage && !replaced.has(c))) {
            // Once for a Claim in force; any other is released as it always was.
            if (handled.has(claim) && evidenceInForce(issue, claim)) continue;
            const out = releaseOf(claim, "expired");
            // One left live is still released as today by a move out of `checking`.
            if (out.some((a) => a.type === "release")) handled.add(claim);
            actions.push(...out);
          }
          if (
            unexpired.some(
              (c) => c.stage === stage && !erroredNow.has(c) && !replaced.has(c) && !handled.has(c),
            )
          ) {
            continue;
          }
          if (stage === "security" && (otherWaits || securityWaits)) continue;
          const failedRuns = failedOf(stage);
          if (failedRuns >= cfg.max_attempts) {
            actions.push(
              ...askAfterAttempts(
                issue,
                `The ${CHECK_STAGE_NAMES[stage]} Stage ran ${failedRuns} times without a result`,
                failedRuns,
              ),
              ...closeStageClaims(),
              {
                type: "set-state",
                issue: issue.number,
                from: "checking",
                to: "needs-decision",
                reason: "attempts-exhausted",
              },
            );
            running -= 1;
            exhausted = true;
            break;
          }
          starts.push({ stage, attempt: failedRuns + 1 });
        }
        if (exhausted) continue;
        if (refused) {
          running -= 1;
          continue;
        }
        if (starts.length && headHeld(issue, pull)) continue;
        // The Daily cap: a Stage's own cap is reserved with the other Stage's cap still held.
        for (const { stage, attempt } of starts) {
          if (stage === "security" && securityStart?.stop) {
            // Said only where the Stage would have started: not where the Daily cap holds it too.
            if (!budget || admissionOf(budget, stage, { issue: issue.number }).fits)
              saySecurityNotice(securityStart.stop);
            continue;
          }
          if (
            stage === "security" &&
            facts &&
            !(answer?.looked && !answer.failed) &&
            startsInForce(issue, claims, holdRecords, restartFloor, pull.head) &&
            (!budget || admissionOf(budget, stage, { issue: issue.number }).fits)
          ) {
            // The look before a start: the first run asks it, and nothing is reserved. Where
            // the comments could not be read, the shell has said so already.
            if (answer?.failed) continue;
            actions.push(
              asking.answers
                ? {
                    type: "notice",
                    issue: issue.number,
                    code: "security-evidence-wait",
                    message:
                      "What must be looked at before a security audit starts was not read this sweep: no security Stage starts.",
                  }
                : {
                    type: "ask-evidence",
                    issue: issue.number,
                    task: facts,
                    ...lookBeforeStart(facts),
                  },
            );
            continue;
          }
          if (!admitCheckStage(issue, stage)) continue;
          const claim = newClaim(stage, issue.number, attempt);
          actions.push({
            type: "claim",
            issue: issue.number,
            claim,
            // What the shell reads again right before it writes a confidential run's Claim.
            ...(stage === "security" && securityStart
              ? { pull: pull.number, head: pull.head }
              : {}),
            // A security Claim records the head it runs on, so a later head does not read its check.
            body:
              stage === "security"
                ? renderSecurityClaimComment(claim, pull.head)
                : renderClaimComment(claim),
          });
          actions.push({
            type: "start-stage",
            issue: issue.number,
            stage,
            attempt,
            claim: claim.claim,
          });
        }
        continue;
      }
      // A failed check sends the task back to building. The note names the Stage
      // and never what it found: a security hold's findings are in the private
      // draft advisory only.
      const pushedBy = resolvedNotes(issue.comments, isEngine).some((r) => r.head === pull.head)
        ? "the resolve Stage"
        : "the security fix";
      // A review that failed alone is answered by a Response round on the same pull request;
      // a QA or security failure, with or without it, keeps the rebuild.
      const respondsInChecking =
        responds && failedStages.length === 1 && failedStages[0] === "review";
      const failureNotes = {
        review: `The review Stage asked for changes on pull request #${pull.number}, on the head ${pushedBy} pushed. The findings are on the pull request.`,
        qa: `The QA Stage failed on pull request #${pull.number}.`,
        security: `The security Stage held pull request #${pull.number} for a maintainer. If it found anything, that is in the private draft advisory only.`,
      };
      for (const stage of failedStages) {
        const marker = checkFailedMarker(stage, pull.head);
        if (
          (issue.comments ?? []).some(
            (c) =>
              isEngine(c.author) &&
              (c.body.includes(marker) || c.body.includes(marker.replace(VERSION_TOKEN, ""))),
          )
        ) {
          continue;
        }
        // The note says nothing of what follows for a review that may yet be answered by a round:
        // the QA or security Stage can still fail, and then the build reads it.
        const text =
          respondsInChecking && stage === "review"
            ? failureNotes[stage]
            : `${failureNotes[stage]} The next build Attempt works on a new head.`;
        actions.push({
          type: "comment",
          issue: issue.number,
          // A review's note opens as `reviewing` writes it, so the next build's brief carries it
          // whichever way the task goes on, and a round ignores it.
          body:
            stage === "review"
              ? `<!-- factory:review-findings${VERSION_TOKEN} head=${pull.head} -->\n${text}\n${marker}`
              : `${marker}\n${text}`,
        });
      }
      // One failed Attempt: the earlier failed builds and reviews, the heads
      // noted failed or fixed before this one, and this head.
      const earlier = [...noted].filter((h) => h !== pull.head).length;
      const failedAttempts = failedRuns() + earlier + 1;
      if (failedAttempts >= cfg.max_attempts) {
        actions.push(
          ...askAfterAttempts(
            issue,
            `The build, review and check Stages ran ${failedAttempts} times without passing every check`,
            failedAttempts,
          ),
        );
        actions.push(...closeStageClaims());
        actions.push({
          type: "set-state",
          issue: issue.number,
          from: "checking",
          to: "needs-decision",
          reason: "attempts-exhausted",
        });
        running -= 1;
        continue;
      }
      if (respondsInChecking && pull.reviewHeld > 0) {
        actions.push(...closeStageClaims(), ...askAboutReview(pull, "held", pull.reviewHeld), {
          type: "set-state",
          issue: issue.number,
          from: "checking",
          to: "needs-decision",
          reason: "review-held",
        });
        running -= 1;
        continue;
      }
      if (!admit(issue, respondsInChecking ? REVIEW_RESPOND_STAGE : "build", { keepHeld: true })) {
        continue;
      }
      actions.push(...closeStageClaims());
      if (respondsInChecking) {
        toReviewResponding("checking");
        continue;
      }
      const attempt = lastAttempt(claims, "build") + 1;
      const claim = newClaim("build", issue.number, attempt, applyVoid(issue, isEngine));
      actions.push({ type: "claim", issue: issue.number, claim, body: renderClaimComment(claim) });
      actions.push({
        type: "set-state",
        issue: issue.number,
        from: "checking",
        to: "building",
        reason: "checks-failed",
      });
      actions.push({
        type: "start-stage",
        issue: issue.number,
        stage: "build",
        attempt,
        claim: claim.claim,
      });
      continue;
    }

    if (state === "resolving") {
      // A release `deferred` that landed before the move left the label behind: the writer moves it.
      const stuckResolve = repairLabelMove({
        issue,
        state: "resolving",
        handoffs: [...handoffOf.values()],
        claims,
      });
      if (stuckResolve.length && live.every((c) => c.stage === "ci-repair")) {
        actions.push(...stuckResolve);
        continue;
      }
      const pull = buildPullOf(issue, claims);
      if (!pull?.head) {
        actions.push({
          type: "notice",
          issue: issue.number,
          code: "resolving-without-a-pull-request",
          message:
            "In factory:resolving with no open pull request on the build Attempt's branch: left alone.",
        });
        continue;
      }
      // The base can move again while the Stage runs: each conflicted head is noted once.
      if (pull.mergeable === false) {
        actions.push(...conflictNoteActions(issue, pull, isEngine, canResolve));
      }
      const resolveClaims = live.filter((c) => c.stage === "resolve");
      const release = (claim, reason) => ({
        type: "release",
        issue: issue.number,
        commentId: claim.commentId,
        reason,
      });
      const move = (to, reason) => ({
        type: "set-state",
        issue: issue.number,
        from: "resolving",
        to,
        reason,
      });
      // A repair Claim written for a resolve Claim whose handoff never finished ran nothing: released free.
      const strays = resolveClaims.flatMap((claim) =>
        strayRepairClaims({ claims, comments: issue.comments, origin: claim, nowMs }).flatMap(
          (stray) => strayRelease(issue, stray),
        ),
      );
      // Whether the newest resolve Claim's publish job pushed the head the pull request has
      // now. An earlier resolution's note says nothing about this run: its head can conflict again.
      const newest = claims.filter((c) => c.stage === "resolve").at(-1);
      // The publish job asked a person instead of pushing: the choice is theirs, no Attempt.
      // A pause that landed before a sweep read the question does not discard it.
      const asked =
        newest && [undefined, "paused"].includes(newest.released)
          ? resolveAsked(issue.comments, isEngine, newest.claim)
          : null;
      if (asked) {
        actions.push(...strays, move("needs-decision", asked));
        actions.push(...resolveClaims.map((claim) => release(claim, "question")));
        running -= 1;
        continue;
      }
      const pushed = resolvedNotes(issue.comments, isEngine).some(
        (r) => r.claim === newest?.claim && r.head === pull.head,
      );
      if (pushed && pull.ci === "SUCCESS") {
        // A verified resolved head. No Stage check is carried over: checking earns them all.
        actions.push(...strays, move("checking", "head-verified"));
        actions.push(...resolveClaims.map((claim) => release(claim, "done")));
        continue;
      }
      if (pushed && (pull.ci === "FAILURE" || pull.ci === "ERROR")) {
        const inherited = inheritedRedHead({
          issue,
          isEngine,
          nowMs,
          cfg,
          pull,
          plan: latestPlan(issue.comments, isEngine)?.n ?? 1,
          from: "resolving",
          releases: resolveClaims.map((claim) => release(claim, "question")),
        });
        if (inherited) {
          actions.push(...strays, ...inherited);
          running -= 1;
          continue;
        }
        const resolveOrigin = unexpired.filter((c) => c.stage === "resolve").at(-1);
        const failedNote = missingCiFailedNote(issue, isEngine, pull);
        // The same plan as a build head: a repair is a round of the build Attempt whose pull request this is.
        const handoff = resolveOrigin
          ? repairHandoffPlan({
              issue,
              origin: resolveOrigin,
              pull,
              claims,
              comments: issue.comments,
              isEngine,
              cfg,
              supported: ctx.capabilities?.ciRepair === true,
              fromState: "resolving",
              newRepairClaim: () =>
                newClaim(
                  "ci-repair",
                  issue.number,
                  resolveOrigin.attempt,
                  applyVoid(issue, isEngine),
                ),
              failedNote,
              admit: () => admit(issue, "ci-repair"),
              nowMs,
            })
          : null;
        if (handoff?.kind === "handoff") {
          actions.push(...handoff.actions);
          continue;
        }
        if (failedNote) actions.push({ type: "comment", issue: issue.number, body: failedNote });
        actions.push(...strays);
        actions.push(...resolveClaims.map((claim) => release(claim, "failed")));
        actions.push(move("planned", "ci-failed"));
        running -= 1;
        continue;
      }
      const current = unexpired.filter((c) => c.stage === "resolve").at(-1);
      if (current) {
        if (!pushed && resolveFailed(issue.comments, isEngine, current.claim)) {
          actions.push(...strays, release(current, "failed"));
        }
        continue;
      }
      for (const claim of expiredNow) {
        actions.push(...cancelAndRelease(issue, claim));
      }
      actions.push(...strays);
      if (pushed) {
        // Pushed, and CI never answered inside the Claim: the head is not verified.
        if (expiredNow.length) {
          actions.push(move("planned", "claim-expired"));
          running -= 1;
        }
        continue;
      }
      if (pull.mergeable === true) {
        actions.push(move("reviewing", "conflict-gone"));
        continue;
      }
      if (pull.mergeable !== false) {
        actions.push(unknownMergeableNotice(issue, pull));
        continue;
      }
      const spent = failedWork();
      if (spent >= cfg.max_attempts) {
        actions.push(
          ...askAfterAttempts(issue, `The Stages on this task failed ${spent} times`, spent),
          move("needs-decision", "attempts-exhausted"),
        );
        running -= 1;
        continue;
      }
      const used = resolutionsUsed();
      if (used >= cfg.max_resolutions) {
        actions.push(
          ...askAfterResolutions(pull, used),
          move("needs-decision", "resolutions-exhausted"),
        );
        running -= 1;
        continue;
      }
      if (!canResolve || !admit(issue, "resolve")) continue;
      const stage = startResolveStage();
      actions.push(stage.claim, stage.start);
      continue;
    }

    if (state === "ready-to-merge") {
      // The merge gate (docs/factory/merge-gate.md). A hand merge shows as a
      // merged pull request on the build Attempt's branch, on an issue that
      // GitHub has closed, so that is read here whatever the pull's state was.
      const lastBuild = claims.filter((c) => c.stage === "build").at(-1);
      const onBranch = (issue.pulls ?? []).filter(
        (p) => lastBuild && p.branch === buildBranch(issue.number, lastBuild.attempt),
      );
      // Any merged pull request of this task's own branches counts, whichever Attempt wrote it.
      const mergedPull = (issue.pulls ?? []).some(
        (p) => p.state === "MERGED" && isAttemptBranch(p.branch, issue.number),
      );
      const pull = onBranch.find((p) => p.state === "OPEN") ?? onBranch[0];
      if (!mergedPull && pull?.state === "OPEN" && issue.state !== "CLOSED") {
        // The gate reads the pull request again; a conflict it saw on this head counts too.
        const facts = read.gate?.byIssue?.[issue.number];
        const atGate = facts?.conflict === true && facts.pull?.head === pull.head;
        recordConflict(issue, atGate ? { ...pull, mergeable: false } : pull);
      }
      const gate = gateActions({
        issue,
        pull,
        mergedPull,
        read,
        cfg,
        ctx,
        isEngine,
        mergeTaken,
        trip,
        resolves: canResolve,
      });
      actions.push(...gate.actions);
      if (gate.merges) mergeTaken = true;
      if (gate.resolve) toResolving("ready-to-merge", () => []);
      continue;
    }

    // A write user's `/agent approve` on a task that waits for a decision resumes it, as the
    // swap to `queued` does for an `A<n>:` answer: the plan stands and goes on to `planned`.
    // A stop newer than the approval, a missing triage label, an unreadable write list and a
    // sub-issue whose plan splits again leave it waiting. Pauses were judged above; the move to
    // `planned` takes no slot, and the build that follows is admitted by the same limits as any.
    if (state === "needs-decision") {
      if (!lastRequest || !Array.isArray(issue.writers)) continue;
      const answered = readAnswers(issue.comments, {
        isEngine,
        writers: issue.writers,
        now: nowMs,
      });
      const stop = readStop(issue.comments, { isEngine, writers: issue.writers });
      if (
        answered.status !== "answered" ||
        answered.commandId === null ||
        (stop !== null && Number(stop) > Number(answered.commandId)) ||
        (!labels.includes(READY_LABEL) && !onSpecPlan) ||
        !planApproved(issue, answered, onSpecPlan)
      ) {
        continue;
      }
      const plan = latestPlan(issue.comments, isEngine);
      const splits = checkPlanHeader(plan.data, { trusted: true }).header.split?.length > 0;
      if (splits && subIssueOf(issue)) continue;
      actions.push(...approvedActions(issue, "needs-decision", live, lastRequest));
      continue;
    }

    if (state !== "queued") continue;

    if (nested?.error) {
      actions.push(parentUnreadable(issue, nested));
      continue;
    }
    if (nested) {
      const held = nestedSpecActions(issue, nested, live);
      if (held.length) {
        actions.push(...held);
        continue;
      }
    }

    // A spec is marked by a person with write access: that mark is its triage.
    if (!labels.includes(READY_LABEL) && !onSpecPlan) {
      // A live Claim on an issue that will not run is released, never left to hold a slot.
      for (const claim of live) {
        actions.push({
          type: "release",
          issue: issue.number,
          commentId: claim.commentId,
          reason: "stopped",
        });
      }
      const last = (issue.comments ?? []).at(-1);
      const marker = noteMarker("not-ready");
      // Only the engine's own note counts: anyone can type the marker.
      const noted =
        last &&
        sweepBare(last.author) === sweepBare(ctx.engine.identity) &&
        hasNote(last.body, "not-ready");
      if (!noted) {
        actions.push({
          type: "comment",
          issue: issue.number,
          body:
            `${marker}\nThis issue was queued without \`${READY_LABEL}\`, so the Factory moved it to ` +
            `\`${stateLabel("needs-decision")}\`. Once it is triaged and carries \`${READY_LABEL}\`, ` +
            `a person can set \`${stateLabel("queued")}\` again.`,
        });
      }
      actions.push({
        type: "set-state",
        issue: issue.number,
        from: "queued",
        to: "needs-decision",
        reason: "missing-ready-for-agent",
      });
      continue;
    }

    // A person swapped `needs-decision` for `queued` after a Decision Request:
    // the swap is the re-queue, and it needs the answer to be there.
    let approved = false;
    if (lastRequest) {
      const answered = readAnswers(issue.comments, { isEngine, writers: issue.writers });
      if (answered.status === "unknown") {
        actions.push({
          type: "notice",
          issue: issue.number,
          code: "answer-unreadable",
          message:
            "The Decision Request's replies cannot be judged: who has write access could not be read. Left queued until the next sweep.",
        });
        continue;
      }
      if (answered.status === "empty") {
        const marker = noteMarker("empty-answer");
        const body =
          `${marker}\nThis task was set to \`${stateLabel("queued")}\`, but ${nameAnswers(answered.empty)} ` +
          `${answered.empty.length === 1 ? "is" : "are"} empty in the replies from people with write access, ` +
          `so the Factory moved it back to \`${stateLabel("needs-decision")}\`. ` +
          "Reply to the Decision Request with every `A<n>:` filled in, then set `" +
          `${stateLabel("queued")}\` again.`;
        const last = (issue.comments ?? []).at(-1);
        // The same note written by the previous version (no `v` in its marker) is the same note.
        const sameBody = (text) => text === body || text === body.replace(VERSION_TOKEN, "");
        if (!(last && isEngine(last.author) && sameBody(last.body))) {
          actions.push({ type: "comment", issue: issue.number, body });
        }
        actions.push({
          type: "set-state",
          issue: issue.number,
          from: "queued",
          to: "needs-decision",
          reason: "empty-answer",
        });
        continue;
      }
      // An answered `conflict` request, and a `resolutions` request answered yes, go back to
      // the resolve Stage, not to planning, while the only Claims written since the question are that Stage's, with no result.
      const since = claims.filter((c) => Number(c.commentId) > Number(lastRequest.commentId));
      const noResult = [undefined, "expired", "paused", "stopped"];
      const pull = buildPullOf(issue, claims);
      if (
        canResolve &&
        pull &&
        (answered.request?.kinds.includes("conflict") ||
          (answered.request?.kinds.includes("resolutions") && answered.affirmative)) &&
        Number(lastRequest.commentId) > restartFloor &&
        since.every((c) => c.stage === "resolve" && noResult.includes(c.released))
      ) {
        for (const claim of expiredNow) {
          actions.push(...cancelAndRelease(issue, claim));
        }
        if (pull.mergeable === false) {
          actions.push(...conflictNoteActions(issue, pull, isEngine, canResolve));
          toResolving("queued", () => []);
        } else if (pull.mergeable !== true) {
          actions.push(unknownMergeableNotice(issue, pull));
        } else if (slotFree()) {
          actions.push({
            type: "set-state",
            issue: issue.number,
            from: "queued",
            to: "reviewing",
            reason: "conflict-gone",
          });
          running += 1;
        }
        continue;
      }
      // An answered `review-respond` request keeps the pull request unless it says rebuild: a new
      // review on the same head, or one more round. The answer starts the Attempts again.
      // Only while no Claim and no restart came after the request: the answer is used once.
      if (
        answered.request?.kinds.includes("review-respond") &&
        Number(lastRequest.commentId) > restartFloor &&
        since.length === 0
      ) {
        const choice = reviewRespondChoice(answered);
        if (choice === null) {
          const marker = noteMarker("unclear-answer");
          const last = (issue.comments ?? []).at(-1);
          const body =
            `${marker}\nThis task was set to \`${stateLabel("queued")}\`, but A1 names none of the three options, ` +
            `so the Factory moved it back to \`${stateLabel("needs-decision")}\`. ` +
            "Reply with the number of an option (`1`, `2` or `3`), then set `" +
            `${stateLabel("queued")}\` again.`;
          if (!(last && isEngine(last.author) && last.body === body)) {
            actions.push({ type: "comment", issue: issue.number, body });
          }
          actions.push({
            type: "set-state",
            issue: issue.number,
            from: "queued",
            to: "needs-decision",
            reason: "unclear-answer",
          });
          continue;
        }
        const pull = buildPullOf(issue, claims);
        if (choice !== "rebuild" && pull?.head && (choice === "re-review" || responds)) {
          for (const claim of expiredNow) {
            actions.push(...cancelAndRelease(issue, claim));
          }
          if (!slotFree()) continue;
          const stage = choice === "round" ? REVIEW_RESPOND_STAGE : "review";
          if (!admit(issue, stage)) continue;
          running += 1;
          if (choice === "round") {
            toReviewResponding("queued", "round-answered");
            continue;
          }
          const attempt = failedOf("review") + 1;
          const claim = newClaim("review", issue.number, attempt);
          actions.push(
            { type: "claim", issue: issue.number, claim, body: renderClaimComment(claim) },
            {
              type: "set-state",
              issue: issue.number,
              from: "queued",
              to: "reviewing",
              reason: "re-review",
            },
            {
              type: "start-stage",
              issue: issue.number,
              stage: "review",
              attempt,
              claim: claim.claim,
            },
          );
          continue;
        }
      }
      // Approval or drafted criteria, answered yes for the plan still on the issue:
      // that plan stands, so the task goes on to build without planning again.
      approved = planApproved(issue, answered, onSpecPlan);
    }
    if (approved) {
      actions.push(...approvedActions(issue, "queued", live, lastRequest));
      continue;
    }

    for (const claim of expiredNow) {
      actions.push(...cancelAndRelease(issue, claim));
    }

    // A Claim this engine wrote, still live, on an issue that is still queued:
    // a sweep ended between the Claim and the move. Carry on with that Claim,
    // never write a second one. The start follows the move, so no Stage runs yet.
    if (unexpired.length) {
      const claim = unexpired[0];
      if (claim.stage === "security" && securityStart) {
        saySecurityNotice(securityStart.resume);
        continue;
      }
      actions.push({
        type: "set-state",
        issue: issue.number,
        from: "queued",
        to: "planning",
        reason: "resume-claim",
      });
      actions.push({
        type: "start-stage",
        issue: issue.number,
        stage: claim.stage,
        attempt: claim.attempt,
        claim: claim.claim,
      });
      running += 1;
      continue;
    }

    if (failed >= cfg.max_attempts) {
      actions.push(
        ...askAfterAttempts(issue, `The plan Stage ran ${failed} times without a result`, failed),
      );
      actions.push({
        type: "set-state",
        issue: issue.number,
        from: "queued",
        to: "needs-decision",
        reason: "attempts-exhausted",
      });
      continue;
    }

    // A task an open issue blocks (GitHub's native "blocked by") is not planned.
    const blockers = (issue.blockedBy ?? []).filter((b) => b.state !== "CLOSED");
    if (blockers.length > 0 || issue.blockedByTruncated) {
      actions.push({
        type: "notice",
        issue: issue.number,
        code: "blocked",
        message: blockers.length
          ? `Waiting to plan: blocked by open ${blockers.map((b) => `#${b.number}`).join(", ")}.`
          : "Waiting to plan: it has more blockers than the sweep reads, so it cannot tell that none is open.",
      });
      continue;
    }
    // A child waits while its parent is still splitting: its blockers may not exist yet.
    const parentOfChild = childOf(issue)?.parent;
    if (parentOfChild !== undefined && stillSplitting(parentOfChild)) {
      actions.push({
        type: "notice",
        issue: issue.number,
        code: "split-pending",
        message: `Waiting to plan: #${parentOfChild} is still splitting, so this sub-issue's blockers may not exist yet.`,
      });
      continue;
    }
    if (!slotFree()) continue;
    if (!admit(issue, "plan")) continue;

    const attempt = failed + 1;
    const stage = "plan";
    const claim = newClaim(stage, issue.number, attempt);
    actions.push({ type: "claim", issue: issue.number, claim, body: renderClaimComment(claim) });
    actions.push({ type: "set-state", issue: issue.number, from: "queued", to: "planning" });
    actions.push({
      type: "start-stage",
      issue: issue.number,
      stage,
      attempt,
      claim: claim.claim,
    });
    running += 1;
  }
  startSpecPlans();
  closeParents();
  closeSpecs();
  return actions;

  /** Claims a Human move released in this sweep are released for the rest of it. */
  function releasedBy(reconciled, claimsRead) {
    return claimsRead.map((c) =>
      reconciled.released.includes(c.commentId) ? { ...c, released: "stopped" } : c,
    );
  }

  /** What `evidenceQuestion` needs of one task beside its comments and Claims. */
  function taskFacts(rawIssue, issue, claimsRead, reconciled, labelEvidence, unread) {
    const labels = issue.labels ?? [];
    const states = stateLabels(issue);
    const state = states.length === 1 ? stateOfLabel(states[0]) : null;
    const paused = labels.includes(PAUSED_LABEL);
    // The move that label reconciliation judges: its own put-back of the label is none.
    const move = paused ? judgedModifierMove(issue, PAUSED_LABEL, isEngine) : null;
    return {
      number: issue.number,
      state,
      open: rawIssue.state !== "CLOSED" && state !== "merged",
      paused,
      // An engine that runs as a person has that login, which label reconciliation
      // judges as a writer's.
      pausedByEngine:
        move?.kind === "labeled" &&
        isEngine(move.actor) &&
        !(read.writers ?? []).some((w) => w.toLowerCase() === move.actor.toLowerCase()),
      stopped:
        !["needs-decision", "merged"].includes(state) &&
        readStop(issue.comments, { isEngine, writers: issue.writers }) !== null,
      truncated: unread,
      unsupported: !labelEvidence.refusal && !labelEvidence.hold,
      head: buildPullOf(issue, claimsRead)?.head,
      pull: buildPullOf(issue, claimsRead)?.number,
      floor: reconciled.restartPending
        ? Math.max(0, ...(issue.comments ?? []).map((c) => Number(c.id)))
        : 0,
      nowMs,
      policy: asking.policy,
      records: asking.records,
      statuses: read.statuses,
      engine: ctx.engine,
    };
  }

  /** The refusal that the engine's comment for `claim` names. */
  function refusalSaidValue(issue, claim) {
    const reason = refusalReason("security", claim.claim);
    const said = (issue.comments ?? []).find((c) => isEngine(c.author) && hasNote(c.body, reason));
    return /refused before it started \(`([^`]+)`\)/.exec(said.body)?.[1] ?? null;
  }

  /** Whether the engine's own comment says that `claim`'s Stage was refused. */
  function refusalSaid(issue, claim) {
    const reason = refusalReason("security", claim.claim);
    return (issue.comments ?? []).some((c) => isEngine(c.author) && hasNote(c.body, reason));
  }

  /**
   * Whether the refusal that `status` says for `claim` counts. In force it counts only
   * where the audit was not executed; the comment is written after that was seen.
   */
  function refusalCounts(issue, claim, status, answer) {
    if (claim && evidenceInForce(issue, claim) && refusalSaid(issue, claim)) return true;
    if (!checkRefusal(status, claim)) return false;
    if (!evidenceInForce(issue, claim)) return true;
    const evidence = answer?.claim === claim.claim ? answer.evidence : undefined;
    return (
      evidence?.state === "not-in-force" ||
      (evidence?.state === "judged" && evidence.executed === false)
    );
  }

  /**
   * Whether the engine's `factory:paused` stands for a security Claim in force: on the
   * engine's refusal comment, or on a refusal status until an answer says that the audit
   * ran. Null leaves it to the status, as without confidential delivery.
   */
  function securityPause(issue, claim, statusRefuses, answer) {
    if (!evidenceInForce(issue, claim)) return null;
    if (refusalSaid(issue, claim)) return true;
    if (!statusRefuses) return null;
    const evidence = answer?.claim === claim.claim ? answer.evidence : undefined;
    return !(evidence?.state === "judged" && evidence.executed === true);
  }

  /** Whether the security result of `claim` needs evidence; without a Claim, by the policy alone. */
  function evidenceInForce(issue, claim) {
    if (!asking) return false;
    // A policy that cannot be read is no "no".
    if (!["absent", "private"].includes(asking.policy)) return true;
    if (!claim) return false;
    const body = (issue.comments ?? []).find((c) => c.id === claim.commentId)?.body;
    return parseClaimBase(body) !== undefined || asking.records.includes(claim.claim);
  }

  /** The facts of `claim`'s run from its answer, or null when the function says none is needed. */
  function evidenceFacts(issue, claim, answer, check, carried = false) {
    const note = securityEndingNote(issue.comments, isEngine, claim.claim);
    return evidenceRunFacts(answer?.claim === claim.claim ? answer.evidence : undefined, {
      // A carried head is always held, however the source's run ended.
      ended:
        !carried &&
        (ENDED_REASONS.includes(claim.released) || ["paused", "stopped"].includes(note)),
      heldStatus: check?.description === SECURITY_HELD,
      unreadNoted: securityUnreadNoted(issue.comments, isEngine, claim.claim),
    });
  }

  /**
   * Whether a security Stage that would start on `head` starts in force: the policy
   * is confidential, or the judged Claim there says so.
   */
  function startsInForce(issue, claims, holds, floor, head) {
    if (asking.policy === "confidential") return true;
    const judged = judgedSecurityClaim({ claims, comments: issue.comments, holds, floor, head });
    if (!judged) return false;
    const body = (issue.comments ?? []).find((c) => c.id === judged.commentId)?.body;
    return parseClaimBase(body) !== undefined || asking.records.includes(judged.claim);
  }

  /** A sub-issue's parent: as the sweep read it, else as the shell read it for this. */
  function parentOf(issue) {
    if (issue.parent === undefined) return undefined;
    return readByNumber.get(issue.parent) ?? read.specParents?.[issue.parent];
  }

  /**
   * A sub-issue marked as a spec that the rules for tasks skip: one with no state, or a queued
   * one with sub-issues of its own. It is never entered.
   */
  function holdNestedSpec(raw, child) {
    const issue = applyVoid(raw, isEngine);
    if (stateLabels(issue).length && stateOf(issue) !== "queued") return;
    const claims = claimsOf(issue, ctx.engine);
    const reconciled = reconcileIssue({
      issue,
      claims,
      evidence: evidenceOf({
        issue,
        rawComments: raw.comments,
        claims,
        statuses: read.statuses,
        isEngine,
        nowMs,
      }),
      isEngine,
      writers: read.writers,
      specEntered: queuedByEntry(issue, { parent: parentOf(issue), isEngine }),
    });
    actions.push(...reconciled.actions);
    const labels = issue.labels ?? [];
    if (reconciled.stop || issue.state === "CLOSED" || labels.includes(PAUSED_LABEL)) return;
    if (child.error) {
      actions.push(parentUnreadable(issue, child));
      return;
    }
    const open = claims.filter((c) => !reconciled.released.includes(c.commentId));
    actions.push(...nestedSpecActions(issue, child, open));
  }

  /**
   * A marked spec, read with its sub-issues, is entered once or, once entered, kept for the
   * close-out, which follows every gate decision of this sweep.
   */
  function tendSpec(raw) {
    const spec = applyVoid(raw, isEngine);
    const claims = claimsOf(spec, ctx.engine);
    const reconciled = reconcileIssue({
      issue: spec,
      claims,
      evidence: evidenceOf({
        issue: spec,
        rawComments: raw.comments,
        claims,
        statuses: read.statuses,
        isEngine,
        nowMs,
      }),
      isEngine,
      writers: read.writers,
    });
    actions.push(...reconciled.actions);
    if (reconciled.stop) return;
    // A marked issue with no sub-issues is split, never built: its Spec plan starts after the tasks.
    if (needsSpecPlan(spec, isEngine)) {
      specPlans.push({ spec, claims, released: reconciled.released });
      return;
    }
    if (!isTendedSpec(spec)) return;
    const info = read.specParents?.[spec.number];
    if (!info) return;
    const entered = specEntry(spec.comments, isEngine) !== null;
    if (info.error) {
      actions.push({
        type: "notice",
        issue: spec.number,
        code: "spec-unreadable",
        message: `Its sub-issues could not be read (${info.error}): the spec is not ${entered ? "closed" : "entered"} this sweep.`,
      });
      return;
    }
    // A busy parent's list can be older than the comments the sweep reads.
    if (entered || specEntry(info.comments, isEngine)) {
      enteredSpecs.push({ spec, info, read: raw.comments ?? [] });
      return;
    }
    enterSpec(spec, claims, info);
  }

  /**
   * Enters a marked spec: every open sub-issue with no Factory state is queued, and one list
   * on the parent names them. The list is what says it was done, so it also names the sub-issues
   * an earlier sweep queued before it stopped.
   */
  function enterSpec(spec, claims, info) {
    // A task withdrawn while a Stage ran left its Claim: entering the issue ends it.
    for (const claim of claims.filter((c) => isUnreleased(c) && !c.voided)) {
      actions.push(...cancelAndRelease(spec, claim, "stopped"));
    }
    const open = (info.children ?? []).filter((c) => c.state !== "CLOSED");
    const queue = open
      .filter((c) => stateLabels(c).length === 0 && !(c.labels ?? []).includes(SPEC_LABEL))
      .map((c) => c.number);
    const earlier = open
      .map((c) => readByNumber.get(c.number))
      .filter((c) => c && engineQueued(c, isEngine))
      .map((c) => c.number);
    actions.push({
      type: "enter-spec",
      issue: spec.number,
      queue,
      children: [...new Set([...earlier, ...queue])].sort((a, b) => a - b),
    });
  }

  /**
   * Claims each marked issue with no sub-issues for a Spec plan: the plan Stage under the same
   * Slot, Daily cap and Attempt rules as any plan, its brief told to split and never build. The
   * issue has no state yet, so the move to `planning` follows the Claim and adds the label.
   */
  function startSpecPlans() {
    for (const { spec, claims, released } of specPlans) {
      // A task withdrawn while a Stage ran left its Claim: a Spec plan ends it first.
      const leftover = claims.filter(
        (c) => isUnreleased(c) && !c.voided && !released.includes(c.commentId),
      );
      if (!slotFree()) continue;
      if (!admit(spec, "plan")) continue;
      for (const claim of leftover) actions.push(...cancelAndRelease(spec, claim, "stopped"));
      // Every Claim of the issue holds its nonce: the next plan Attempt takes the next number.
      const attempt =
        Math.max(0, ...claims.filter((c) => c.stage === "plan").map((c) => Number(c.attempt))) + 1;
      const claim = newClaim("plan", spec.number, attempt);
      actions.push({ type: "claim", issue: spec.number, claim, body: renderClaimComment(claim) });
      actions.push({ type: "set-state", issue: spec.number, from: null, to: "planning" });
      actions.push({
        type: "start-stage",
        issue: spec.number,
        stage: "plan",
        attempt,
        claim: claim.claim,
      });
      running += 1;
    }
  }

  /** Closes each entered spec that is complete, or says once why it stays open. */
  function closeSpecs() {
    const recorded = new Set(
      actions.filter((a) => a.type === "set-state" && a.to === "merged").map((a) => a.issue),
    );
    for (const { spec, info, read: unvoided } of enteredSpecs) {
      if (info.state === "CLOSED") continue;
      const comments = [...(spec.comments ?? []), ...(info.comments ?? [])];
      const progress = specProgress({
        children: info.children ?? [],
        comments,
        isEngine,
        recorded,
        readByNumber,
      });
      if (progress.unmerged.length && !saidSpecIncomplete(comments, isEngine)) {
        actions.push({
          type: "comment",
          issue: spec.number,
          body: renderSpecIncompleteNote(progress.unmerged),
        });
      }
      if (!progress.complete) continue;
      if (editedList([...unvoided, ...(info.comments ?? [])], isEngine)) continue;
      closeBeforeRecord(
        { parent: spec.number, children: progress.merged, spec: true },
        progress.merged.filter((n) => recorded.has(n)).at(-1),
        spec.number,
      );
    }
  }

  /**
   * Puts a `close-parent` ahead of the `set-state merged` of the sub-issue that completed it, so a
   * close that fails leaves that sub-issue where the next sweep finds it again.
   */
  function closeBeforeRecord(fields, completedBy, fallbackIssue) {
    const close = { type: "close-parent", issue: completedBy ?? fallbackIssue, ...fields };
    const at = actions.findIndex(
      (a) => a.type === "set-state" && a.issue === completedBy && a.to === "merged",
    );
    if (at === -1) actions.push(close);
    else actions.splice(at, 0, close);
  }

  /**
   * A parent closes once every child its list names is merged (#508). A child counts when it is
   * in `merged`, or the gate records it merged in this very sweep; a sibling the sweep no longer
   * reads counts when the shell read it closed with `factory:merged`. The close goes before the
   * child's own `set-state merged`, so a close that fails leaves that child where the next sweep
   * finds it again.
   */
  function closeParents() {
    const triggers = new Map();
    for (const raw of numbered) {
      const mark = childOf(raw);
      if (!mark) continue;
      const at = actions.findIndex(
        (a) => a.type === "set-state" && a.issue === raw.number && a.to === "merged",
      );
      if (at === -1 && stateOf(raw) !== "merged") continue;
      if (!triggers.has(mark.parent)) triggers.set(mark.parent, []);
      triggers.get(mark.parent).push({ number: raw.number, at });
    }
    for (const [parent, merging] of triggers) {
      // A marked spec closes by its sub-issues, which may be more than a split's list.
      const marked = readByNumber.get(parent);
      if (marked && isMarkedSpec(marked)) continue;
      const info = read.splitParents?.[parent];
      if (!info) continue;
      if (info.error) {
        actions.push({
          type: "notice",
          issue: merging[0].number,
          code: "split-parent-unreadable",
          message: `#${parent} could not be read (${info.error}): it is not closed this sweep.`,
        });
        continue;
      }
      if (info.state === "CLOSED") continue;
      const listed = applyVoid({ comments: info.comments ?? [] }, isEngine)
        .comments.filter((c) => isEngine(c.author))
        .map((c) => parseSplitComment(c.body))
        .filter(Boolean)
        .at(-1);
      if (!listed) continue;
      const done = (n) =>
        merging.some((m) => m.number === n) ||
        (info.children ?? []).some((c) => c.number === n && c.merged === true);
      if (!listed.children.every(done)) continue;
      closeBeforeRecord(
        { parent, children: listed.children },
        merging.filter((m) => m.at !== -1).at(-1)?.number,
        merging[0].number,
      );
    }
  }
}
