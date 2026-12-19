// The gate for one `ready-to-merge` task, as the sweep core runs it: the facts
// the shell read (`read.gate`), the task's plan and labels and the Stage checks
// on its head go to the decision core, and the decision becomes actions. Pure.
//
// See ADR 0035.

import { checkPlanHeader } from "../checks/plan-header.mjs";
import { QA_CONTEXT } from "../checks/qa.mjs";
import { REVIEW_CONTEXT } from "../checks/review.mjs";
import { SECURITY_CONTEXT } from "../checks/security.mjs";
import { engineStageCheck } from "../checks/stage-check.mjs";
import { readState } from "../../pull-request/refresh.mjs";
import { latestPlan } from "../plan/comment.mjs";
import { resolvedNotes } from "../sweep/resolve-notes.mjs";
import { parseGateComment, renderGateComment } from "./comment.mjs";
import { decideGate, stripCarried } from "./gate-core.mjs";

const CONTEXTS = [REVIEW_CONTEXT, QA_CONTEXT, SECURITY_CONTEXT];

/** The carried copies of the old head's three checks, or null when carrying is not allowed. */
export function carriedChecks({ marker, head, carry, isEngine }) {
  if (!marker?.updating || marker.head === head || !carry) return null;
  if (carry.descends !== true || carry.overlap !== false || !carry.oldStatuses) return null;
  const old7 = marker.head.slice(0, 7);
  const out = [];
  for (const context of CONTEXTS) {
    const check = engineStageCheck(carry.oldStatuses, context, isEngine);
    if (check?.state !== "success") return null;
    const plain = stripCarried(check.description, marker.carriedFrom);
    out.push({ context, state: "success", description: `${plain} (carried from ${old7})` });
  }
  return out;
}

// What each decision becomes:
//
//   merged            -> set-state merged (a person merged it)
//   back-to-checking  -> gate-comment, set-state checking
//   update            -> gate-comment (updating), gate-update   (in `shadow` and `on`, never `off`)
//   hold              -> gate-comment (edited in place; unchanged text is not written)
//   resolve           -> gate-comment; the sweep core moves the task to `resolving`
//   merge             -> gate-comment, then in `on` a `merge` action (the sweep dispatches the
//                        factory-merge job); in `shadow` the comment alone ("would merge")
//
// And before the decision, the carry-over: a head the gate
// itself asked GitHub to update, with no Stage checks of its own, gets the old
// head's three checks copied with ` (carried from <sha7>)`, but only when the
// new head descends from the old one and the base side changed none of this
// pull request's files. Anything else has no checks, so the decision is
// `back-to-checking` and all three Stages run again. A head the resolve Stage
// pushed is never carried to.
//
// `on` merges only while the gate is not tripped: a trip that stands, a cleared one
// whose shadow bar is not met again, or a trip that cannot be read act as `shadow`
// (gate-core `gateMode`). The decision carries the mode it acted in.

/**
 * @returns {{ actions: object[], merges: boolean, resolve?: boolean }} `merges` is true when this
 *   task took the sweep's one merge; `resolve` when its conflicted head is for the resolve Stage
 */
export function gateActions(input) {
  const { issue, pull, mergedPull, read, cfg, ctx, isEngine, mergeTaken, trip, resolves } = input;
  const n = issue.number;
  const actions = [];
  if (mergedPull || pull?.state === "MERGED") {
    actions.push({
      type: "set-state",
      issue: n,
      from: "ready-to-merge",
      to: "merged",
      reason: "merged-by-a-person",
    });
    return { actions, merges: false };
  }
  // A closed issue with no merged pull request is not a task to judge.
  if (issue.state === "CLOSED") return { actions, merges: false };
  if (!pull) {
    actions.push({
      type: "notice",
      issue: n,
      code: "ready-to-merge-without-a-pull-request",
      message:
        "In factory:ready-to-merge with no pull request on the build Attempt's branch: left alone.",
    });
    return { actions, merges: false };
  }

  const g = read.gate?.byIssue?.[n] ?? {};
  // The facts must be of the pull request the sweep is judging; otherwise they are unread.
  const facts = g.pull && g.pull.number === pull.number ? g.pull : null;
  const head = facts?.head ?? null;
  const marker = g.gateComment ? parseGateComment(g.gateComment.body) : null;

  let statuses = head ? (read.statuses?.[head] ?? null) : null;
  let carriedFrom = marker && marker.head === head ? marker.carriedFrom : null;
  if (head && statuses) {
    const bare = CONTEXTS.every((c) => engineStageCheck(statuses, c, isEngine) === null);
    const resolved = resolvedNotes(issue.comments, isEngine).some((r) => r.head === head);
    const copies =
      bare && !resolved ? carriedChecks({ marker, head, carry: g.carry, isEngine }) : null;
    if (copies) {
      actions.push({
        type: "copy-stage-checks",
        issue: n,
        head,
        from: marker.head,
        checks: copies,
      });
      statuses = [...copies.map((c) => ({ ...c, creator: ctx.engine.identity })), ...statuses];
      carriedFrom = marker.head;
    }
  }

  const plan = latestPlan(issue.comments, isEngine);
  const checked = plan ? checkPlanHeader(plan.data, { trusted: true }) : null;
  const decision = decideGate({
    mode: cfg.merge.mode,
    trip: cfg.merge.mode === "on" ? trip : undefined,
    autoTiers: cfg.merge.auto_tiers,
    killSwitch: "true",
    paused: false,
    mergeTaken,
    pull: facts ? { state: facts.state, head } : null,
    isEngine,
    statuses,
    carriedFrom,
    draft: typeof facts?.draft === "boolean" ? facts.draft : null,
    text: typeof facts?.body === "string" ? readState(facts.body) : null,
    plan: checked?.ok
      ? {
          risk: checked.header.risk,
          allowed_paths: checked.header.allowed_paths,
          size: checked.header.size,
        }
      : null,
    rulesText: g.rulesText,
    labels: issue.labels ?? [],
    files: facts?.files ?? null,
    lines: facts?.lines ?? null,
    required: g.required ?? null,
    headChecks: g.headChecks ?? null,
    baseGreen: g.baseGreen ?? null,
    behind: g.behind ?? null,
    conflict: g.conflict ?? null,
    resolves,
  });

  if (decision.decision === "merged") {
    actions.push({
      type: "set-state",
      issue: n,
      from: "ready-to-merge",
      to: "merged",
      reason: "merged-by-a-person",
    });
    return { actions, merges: false };
  }
  if (!head) {
    actions.push({
      type: "notice",
      issue: n,
      code: "gate-pull-unreadable",
      message:
        "The pull request's head could not be read: the merge gate holds and writes no comment.",
    });
    return { actions, merges: false };
  }
  const updating = decision.decision === "update";
  const body = renderGateComment({
    mode: decision.mode === "shadow" || decision.mode === "on" ? decision.mode : "off",
    decision,
    head,
    updating,
    carriedFrom: updating ? null : carriedFrom,
  });
  if (g.gateComment?.body !== body) {
    actions.push({
      type: "gate-comment",
      issue: n,
      pull: facts.number ?? pull.number,
      commentId: g.gateComment?.id ?? null,
      body,
    });
  }
  if (decision.decision === "back-to-checking") {
    actions.push({
      type: "set-state",
      issue: n,
      from: "ready-to-merge",
      to: "checking",
      reason: "head-moved",
    });
  } else if (updating) {
    actions.push({ type: "gate-update", issue: n, pull: facts.number ?? pull.number, head });
  }
  const merges = decision.decision === "merge" && decision.mode === "on";
  if (merges) {
    actions.push({
      type: "merge",
      issue: n,
      pull: facts.number ?? pull.number,
      head,
      method: cfg.merge.method,
    });
  }
  return { actions, merges, resolve: decision.decision === "resolve" };
}
