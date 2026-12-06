// Label reconciliation for one issue (ADR 0038): the sweep's check that the
// label on an issue is one its evidence supports or a Human move of a person
// with write access. Pure: the issue (with its timeline), its Claims, the
// evidence and the write users in; actions out.
//
//   an `agent:*` Trigger label     -> remove-label, one comment (once)
//   a label the evidence supports  -> nothing
//   an allowed Human move          -> its effects: live Claims older than the
//                                     move are cancelled and released `stopped`;
//                                     enter and restart write the restart marker
//                                     (the Attempts start again)
//   any other move                 -> revert-label (back to the state the evidence
//                                     supports, or off), one comment edited in
//                                     place with a count and the latest actor
//   two state labels               -> an allowed Human move wins (set-state);
//                                     otherwise the evidence-backed label stays
//   `factory:paused`               -> only a write user adds or removes it, except the
//                                     engine's add on a Stage's refusal check (#687:
//                                     evidence.refusal), which stands
//
// A revert is never an Attempt (it releases no Claim as failed) and never a
// Decision Request. Without a `timeline` (an older read) only the Trigger
// labels are checked; without `writers` (permission unread) nothing is judged.

import { PAUSED_LABEL, stateLabel, stateOfLabel } from "../sweep/states.mjs";
import { humanMoveKind } from "./moves.mjs";
import {
  findRevert,
  isTriggerRefused,
  parseRevert,
  plain,
  renderRestart,
  renderRevert,
  renderTriggerRefused,
  restartsOf,
} from "./revert.mjs";
import { pausedMove, stateMoves } from "./timeline.mjs";

const lowerCase = (s) => String(s ?? "").toLowerCase();

export const TRIGGER_PREFIX = "agent:";

/**
 * @param {{
 *   issue: { number: number, labels?: string[], comments?: object[], timeline?: object[] },
 *   claims: Array<{ stage: string, claim: string, commentId: string|number, createdAt?: string, released?: string, voided?: boolean }>,
 *   evidence: ReturnType<typeof import("./evidence.mjs").evidenceOf>,
 *   isEngine: (login: string) => boolean,
 *   writers?: string[],
 * }} input
 * @returns {{ actions: object[], released: Array<string|number>, restartPending: boolean, stop: boolean }}
 */
export function reconcileIssue({ issue, claims, evidence, isEngine, writers }) {
  const n = issue.number;
  const labels = issue.labels ?? [];
  const actions = [];
  const released = [];
  const out = { actions, released, restartPending: false, stop: false };

  // Trigger labels: consumed and refused, once.
  const triggers = labels.filter((l) => l.startsWith(TRIGGER_PREFIX));
  if (triggers.length) {
    for (const label of triggers)
      actions.push({ type: "remove-label", issue: n, label, reason: "trigger-label" });
    const said = (issue.comments ?? []).some((c) => isEngine(c.author) && isTriggerRefused(c.body));
    if (!said) actions.push({ type: "comment", issue: n, body: renderTriggerRefused(triggers) });
  }

  if (!Array.isArray(issue.timeline)) return out;
  if (!Array.isArray(writers)) {
    actions.push({
      type: "notice",
      issue: n,
      code: "mover-unreadable",
      message:
        "Who moved this issue's labels, or their write access, could not be read: its labels are not judged this sweep.",
    });
    out.stop = true;
    return out;
  }
  const isWriter = (login) => writers.map(lowerCase).includes(lowerCase(login));

  const wrong = ({ label, actor, at, add, remove, target }) => {
    const existing = findRevert(issue.comments, isEngine, label);
    if (!(existing && existing.at === at)) {
      const count = (existing?.count ?? 0) + 1;
      const body = renderRevert({ label, count, actor, at, target });
      actions.push(
        existing
          ? { type: "edit-comment", issue: n, commentId: existing.commentId, body }
          : { type: "comment", issue: n, body },
      );
    }
    actions.push({
      type: "revert-label",
      issue: n,
      add,
      remove,
      label,
      target: target ?? null,
      actor: plain(actor),
      reason: "wrong-move",
    });
  };

  const effects = ({ kind, at, actor }) => {
    for (const c of claims) {
      if (c.released !== undefined || c.voided) continue;
      if (c.createdAt && Date.parse(c.createdAt) > Date.parse(at)) continue;
      actions.push(
        { type: "cancel-stage", issue: n, stage: c.stage, claim: c.claim },
        { type: "release", issue: n, commentId: c.commentId, reason: "stopped" },
      );
      released.push(c.commentId);
    }
    if (kind === "enter" || kind === "restart") {
      out.restartPending = true;
      if (!restartsOf(issue.comments, isEngine).some((r) => r.at === at)) {
        actions.push({ type: "comment", issue: n, body: renderRestart({ at, kind, actor }) });
      }
    }
  };

  // `factory:paused`: only a write user adds or removes it. The sweep's own
  // reversal of a pause move is the next paused event after a recorded revert.
  const reverted = new Set(
    (issue.comments ?? [])
      .filter((c) => isEngine(c.author))
      .map((c) => parseRevert(c.body))
      .filter((r) => r?.label === PAUSED_LABEL)
      .map((r) => Date.parse(r.at)),
  );
  const skip = new Set(
    [...reverted].map(
      (t) =>
        (issue.timeline ?? [])
          .filter((e) => e.label === PAUSED_LABEL && Date.parse(e.at) > t)
          .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0],
    ),
  );
  const pm = pausedMove((issue.timeline ?? []).filter((e) => !skip.has(e)));
  if (pm && !isWriter(pm.actor)) {
    const present = labels.includes(PAUSED_LABEL);
    // The engine's own add, on the evidence of a Stage it saw refused (#687): the one case
    // where a label that is not a write user's stands. Without it the engine's add is
    // reverted like anyone's. Only a person removes it.
    const refusalPause =
      present && pm.kind === "labeled" && isEngine(pm.actor) && Boolean(evidence.refusal);
    if (refusalPause) {
      // Left as it is: the revert path below is for a label the evidence does not support.
    } else if (present && pm.kind === "labeled") {
      wrong({ label: PAUSED_LABEL, actor: pm.actor, at: pm.at, add: [], remove: [PAUSED_LABEL] });
      out.stop = true;
    } else if (!present && pm.kind === "unlabeled") {
      wrong({
        label: PAUSED_LABEL,
        actor: pm.actor,
        at: pm.at,
        add: [PAUSED_LABEL],
        remove: [],
        target: PAUSED_LABEL,
      });
      out.stop = true;
    }
  }
  if (out.stop || evidence.voided) return out;

  // State labels.
  const stateLabels = labels.filter((l) => stateOfLabel(l) !== null);
  const moves = stateMoves(issue.timeline);
  const state = (label) => stateOfLabel(label);
  const supported = (label) => evidence.supports(state(label), moves.get(label)?.at);
  const kindOf = (label) => {
    const move = moves.get(label);
    if (!move || !isWriter(move.actor)) return null;
    return humanMoveKind({
      from: move.from ? state(move.from) : null,
      to: state(label),
      terminal: evidence.rank === 8,
    });
  };
  const targetLabel = evidence.target ? stateLabel(evidence.target) : null;

  if (stateLabels.length === 1) {
    const label = stateLabels[0];
    const move = moves.get(label);
    if (!move || supported(label)) return out;
    const kind = kindOf(label);
    if (kind) {
      effects({ kind, at: move.at, actor: move.actor });
      return out;
    }
    wrong({
      label,
      actor: move.actor,
      at: move.at,
      add: targetLabel ? [targetLabel] : [],
      remove: [label],
      target: targetLabel,
    });
    out.stop = true;
    return out;
  }

  if (stateLabels.length > 1) {
    out.stop = true;
    const known = stateLabels.filter((l) => moves.has(l));
    const newest = [...known]
      .sort((a, b) => Date.parse(moves.get(a).at) - Date.parse(moves.get(b).at))
      .at(-1);
    if (!newest) {
      actions.push({
        type: "notice",
        issue: n,
        code: "two-states",
        message: `Issue carries ${stateLabels.join(" and ")} and the timeline does not show who added them: left alone until a person keeps one.`,
      });
      return out;
    }
    const others = stateLabels.filter((l) => l !== newest);
    const kind = !supported(newest) ? kindOf(newest) : null;
    if (kind) {
      const move = moves.get(newest);
      actions.push({
        type: "set-state",
        issue: n,
        from: state(others[0]),
        to: state(newest),
        reason: `human-move:${kind}`,
      });
      effects({ kind, at: move.at, actor: move.actor });
      for (const label of others.slice(1)) {
        actions.push({
          type: "revert-label",
          issue: n,
          add: [],
          remove: [label],
          label,
          target: newest,
          actor: "unknown",
          reason: "heal",
        });
      }
      return out;
    }
    const keepers = stateLabels.filter(supported);
    const at = (l) => (moves.has(l) ? Date.parse(moves.get(l).at) : 0);
    const kept = keepers.length ? [...keepers].sort((a, b) => at(a) - at(b)).at(-1) : targetLabel;
    const dropped = stateLabels.filter((l) => l !== kept);
    for (const label of dropped) {
      const move = moves.get(label);
      if (keepers.length > 1 || !move) {
        actions.push({
          type: "revert-label",
          issue: n,
          add: [],
          remove: [label],
          label,
          target: kept,
          actor: "unknown",
          reason: "heal",
        });
      } else {
        wrong({
          label,
          actor: move.actor,
          at: move.at,
          add: kept && !labels.includes(kept) ? [kept] : [],
          remove: [label],
          target: kept,
        });
      }
    }
  }
  return out;
}
