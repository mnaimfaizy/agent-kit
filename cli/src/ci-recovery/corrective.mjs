// Every effect is an injected step, so a caller that wires none of them can only refuse.

import {
  checkPullRequestBody,
  PR_REVERSIBLE_NOT_ASSESSED,
  renderPullRequestBody,
} from "../pull-request/body.mjs";
import { neutralisePullRequestText } from "../pull-request/structured.mjs";
import { inert, sanitiseStepLog } from "./evidence.mjs";
import { authorise } from "./policy.mjs";
import { sha256 } from "./proposal.mjs";
import { clearStop, emptyRecovery, limitsLeft, startRound } from "./recover.mjs";
import { inspectPatch } from "./verify.mjs";

export const CORRECTIVE_VERSION = 1;
export const CORRECTIVE_PREFIX = "ci-recovery/corrective-";
export const REVERT_PREFIX = "ci-recovery/revert-";

const SHA = /^[0-9a-f]{40}$/;
const PHASES = new Set([
  "none",
  "intended",
  "pushing",
  "pushed",
  "opened",
  "escalated",
  "released",
  "cancelled",
]);
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
// The one repair round a corrective pull request gets, counted by the recovery module's own ledger.
const ROUNDS_ALLOWED = 1;
// A change of these kinds can leave something behind that a revert does not undo; any other
// value, an unknown one included, is treated the same way.
const REVERSIBLE_KINDS = new Set(["code", "test", "docs"]);
// A refusal after the push began says nothing of what landed.
const UNKNOWN_EFFECT = new Set(["push-unconfirmed", "publish-failed"]);

// Cycle 0 keeps the plain name; a later cycle hashes its number in so it cannot meet the old branch.
export const correctiveBranch = (incidentId, cycle = 0) =>
  `${CORRECTIVE_PREFIX}${sha256(cycle === 0 ? String(incidentId) : `${incidentId}|${cycle}`).slice(0, 16)}`;
export const revertBranch = (incidentId, commit) =>
  `${REVERT_PREFIX}${sha256(`${incidentId}|${commit}`).slice(0, 16)}`;
export const isCorrectiveBranch = (name) =>
  typeof name === "string" &&
  (name.startsWith(CORRECTIVE_PREFIX) || name.startsWith(REVERT_PREFIX));

export const emptyCorrective = (incident) => ({
  version: CORRECTIVE_VERSION,
  incident,
  phase: "none",
  cycle: 0,
  claims: 0,
  branch: correctiveBranch(incident),
  base: null,
  commit: null,
  pr: null,
  ownHeads: [],
  recovery: emptyRecovery(),
  stop: null,
  revert: null,
});

export function parseCorrective(state) {
  const ok =
    plain(state) &&
    state.version === CORRECTIVE_VERSION &&
    typeof state.incident === "string" &&
    state.incident !== "" &&
    PHASES.has(state.phase) &&
    Number.isSafeInteger(state.cycle) &&
    state.cycle >= 0 &&
    Number.isSafeInteger(state.claims) &&
    state.branch === correctiveBranch(state.incident, state.cycle) &&
    (state.base === null || SHA.test(state.base)) &&
    (state.commit === null || SHA.test(state.commit)) &&
    (state.pr === null || (Number.isSafeInteger(state.pr) && state.pr > 0)) &&
    Array.isArray(state.ownHeads) &&
    state.ownHeads.every((h) => SHA.test(h)) &&
    (state.stop === null || (plain(state.stop) && typeof state.stop.reason === "string")) &&
    (state.revert === null || (plain(state.revert) && SHA.test(state.revert.commit ?? "")));
  if (!ok) throw new Error("the corrective state is not a version 1 record");
  clearStop(state.recovery);
  return state;
}

/** A person's resume lifts a stop of this module's own; the rounds already spent stay spent. */
export const clearCorrectiveStop = (state) => ({ ...parseCorrective(state), stop: null });

/**
 * The paths an edit may touch, or null. Scope is trusted policy or a plan a person approved for
 * this incident; a missing, empty, unreadable or everything-wide list is no scope.
 */
export function scopePaths(scope, incident) {
  if (!plain(scope) || !Array.isArray(scope.paths) || scope.paths.length === 0) return null;
  const sound = scope.paths.every(
    (p) =>
      typeof p === "string" &&
      p !== "" &&
      !p.startsWith("/") &&
      !p.split("/").includes("..") &&
      !/^(\*\*?|\*\*\/\*)$/.test(p),
  );
  if (!sound) return null;
  if (scope.source === "trusted-policy") return [...scope.paths];
  if (scope.source === "approved-plan" && scope.approved === true && scope.incident === incident.id)
    return [...scope.paths];
  return null;
}

/**
 * Suspicion kept apart from confirmation: a commit is confirmed only when a reproduction failed
 * on it and passed on its parent. Nearness to the failure, or who wrote it, attributes nothing.
 * @param {{ sha: string, reproduction?: "first-failing" | null }[]} candidates
 */
export function attribute(candidates) {
  const list = Array.isArray(candidates) ? candidates.filter(plain) : [];
  return list
    .filter((c) => SHA.test(c.sha ?? ""))
    .map((c) => ({
      sha: c.sha,
      status: c.reproduction === "first-failing" ? "confirmed" : "suspected",
    }));
}

const result = (action, code, state, extra = {}) => ({
  action,
  code,
  reasons: code ? [code] : [],
  state,
  closes: false,
  ...extra,
});

/**
 * Decide what recovery does next for one branch incident. Every result carries the next `state`
 * for the caller to store conditionally, and none ever closes the incident: the affected check
 * passing on the branch's current commit does that.
 *
 * @param {{
 *   policy: ReturnType<import("./policy.mjs").resolveRecoveryPolicy>, workflow: string,
 *   incident: { id: string, branch: string, status: string, reopened?: number },
 *   live: { tip: string, passed?: boolean, merged?: boolean, correctiveCommits: string[] | null },
 *   evidence?: { tip: string, reproduced: boolean },
 *   scope?: object | null,
 *   observed?: { head: string, pr: number, ci: string },
 *   state?: object,
 * }} input
 */
export function planCorrective(input) {
  if (!plain(input) || !plain(input.policy) || !plain(input.incident) || !plain(input.live))
    return result("refuse", "bad-input", null);
  const { policy, incident, live } = input;
  if (typeof incident.id !== "string" || incident.id === "" || typeof incident.branch !== "string")
    return result("refuse", "bad-input", null);
  const reopenedCount = incident.reopened;
  if (reopenedCount !== undefined && !(Number.isSafeInteger(reopenedCount) && reopenedCount >= 0))
    return result("refuse", "bad-input", null);
  let state;
  try {
    state = parseCorrective(input.state === undefined ? emptyCorrective(incident.id) : input.state);
  } catch {
    return result("refuse", "damaged-state", null);
  }
  if (state.incident !== incident.id) return result("refuse", "wrong-incident", state);
  if (policy.enablement?.recovery !== true) return result("none", "recovery-not-enabled", state);
  if (isCorrectiveBranch(incident.branch)) return result("stop", "no-recursion", state);
  if (!SHA.test(live.tip ?? "")) return result("refuse", "bad-input", state);
  const cycle = incident.reopened ?? 0;
  const reopened = cycle > state.cycle;
  // An escalation or a maintainer's takeover stays with a person even when the incident reopens.
  const withPerson = reopened ? { reopened: "stays-with-a-person" } : {};
  if (state.stop) return result("stop", state.stop.reason, state, withPerson);

  // A reopened incident starts a new cycle on a new branch only when nothing of the old cycle is
  // live: no draft or push is open, or the draft was merged. Two active drafts never exist.
  const finished =
    ["none", "cancelled", "intended"].includes(state.phase) ||
    (state.phase === "opened" && live.merged === true);
  if (reopened && finished)
    state = {
      ...emptyCorrective(incident.id),
      cycle,
      claims: state.claims,
      branch: correctiveBranch(incident.id, cycle),
    };
  const fresh = state.phase === "none";
  const draftExists = ["pushing", "pushed", "opened"].includes(state.phase);

  // Whoever else wrote to the corrective branch owns it from then on, and their commits stay.
  // A branch listing the caller left out cannot show the branch is still ours, so it is refused.
  if (state.phase !== "pushing" && draftExists && !Array.isArray(live.correctiveCommits))
    return result("refuse", "live-state-missing", state);
  if (draftExists && Array.isArray(live.correctiveCommits)) {
    const ours = new Set([...state.ownHeads, state.commit]);
    if (live.correctiveCommits.some((c) => !ours.has(c)))
      return result(
        "release",
        "maintainer-push",
        { ...state, phase: "released" },
        { preserve: "author-commits" },
      );
  }

  if (live.passed === true) {
    if (fresh || state.phase === "intended")
      return result("cancel", "branch-recovered", { ...state, phase: "cancelled" });
    return result("done", "check-passed", state, { owner: "incident" });
  }
  if (incident.status !== "open") return result("none", "incident-not-open", state);
  if (live.merged === true && state.phase === "opened")
    return result("wait", "awaiting-check-on-tip", state);
  // Nothing in the live state says why a person closed it, so recovery repairs, replaces and reopens nothing.
  if (live.closed === true && state.phase === "opened")
    return result("stop", "closed-by-person", state, withPerson);
  if (reopened && draftExists) return result("stop", "reopened-with-draft", state, withPerson);

  if (["escalated", "released"].includes(state.phase))
    return result(
      "stop",
      state.phase === "released" ? "maintainer-push" : "round-failed",
      state,
      withPerson,
    );
  if (state.phase === "cancelled" && !fresh) return result("none", "branch-recovered", state);

  const paths = scopePaths(input.scope, incident);
  const request = {
    workflow: input.workflow,
    target: { kind: "branch", name: incident.branch },
  };
  if (paths === null) {
    const suggest = authorise(policy, { ...request, action: "suggest" });
    return suggest.allowed
      ? result("suggest", "no-scope", state)
      : result("refuse", "not-authorised", state, { reasons: suggest.reasons });
  }
  const repair = authorise(policy, {
    ...request,
    action: "repair-code",
    change: { paths, files: paths.length, lines: 0, created: 0, deleted: 0 },
  });
  if (!repair.allowed) {
    const suggest = authorise(policy, { ...request, action: "suggest" });
    return suggest.allowed
      ? result("suggest", "not-draft-mode", state, { reasons: repair.reasons })
      : result("refuse", "not-authorised", state, { reasons: repair.reasons });
  }

  if (draftExists && state.phase === "pushing") {
    const seen = live.correctiveCommits;
    if (Array.isArray(seen) && seen.includes(state.commit))
      return result(
        "resume",
        "push-confirmed",
        { ...state, phase: "pushed", ownHeads: [state.commit] },
        { allowedPaths: paths },
      );
    return result("needs-person", "push-unconfirmed", state);
  }

  // A branch that was pushed is never forgotten. Its proposal was verified against the old base, so
  // a person decides what happens to it; the state stays `pushed` and the maintainer check stays on.
  if (state.phase === "pushed" && state.base !== live.tip)
    return result("needs-person", "base-moved-after-push", state);

  const evidence = input.evidence;
  if (state.phase !== "opened") {
    if (!plain(evidence) || evidence.tip !== live.tip)
      return result("wait", "stale-evidence", state);
    if (state.phase === "intended" && state.base !== null && state.base !== live.tip)
      return result("wait", "stale-evidence", { ...state, phase: "none", base: null });
    if (evidence.reproduced !== true) return result("suggest", "no-reproduction", state);
  }

  if (fresh || state.phase === "intended") {
    const intent = { ...state, phase: "intended", base: live.tip, claims: state.claims + 1 };
    return result("open-draft", null, intent, { allowedPaths: paths, fresh });
  }
  if (state.phase === "pushed")
    return result("resume", "draft-not-opened", state, { allowedPaths: paths });

  const seen = input.observed;
  const head = state.ownHeads.at(-1);
  if (!plain(seen) || seen.head !== head || seen.pr !== state.pr)
    return result("wait", "stale-ci", state);
  if (seen.ci === "pending") return result("wait", "ci-pending", state);
  if (seen.ci === "passed") return result("wait", "awaiting-check-on-tip", state);
  if (seen.ci !== "failed") return result("wait", "ci-unknown", state);
  if (!plain(evidence) || evidence.tip !== live.tip) return result("wait", "stale-evidence", state);

  const left = limitsLeft(state.recovery, {
    head,
    extra: { "per-corrective": ROUNDS_ALLOWED - state.recovery.rounds.total },
  });
  const spent = Object.entries(left)
    .filter(([, n]) => n <= 0)
    .map(([name]) => `${name}-limit`);
  if (spent.length > 0)
    return result(
      "needs-person",
      "round-failed",
      { ...state, phase: "escalated" },
      { reasons: spent, anotherPullRequest: false },
    );
  return result("repair", null, state, { allowedPaths: paths, head });
}

const cleanName = (value) => {
  const out = sanitiseStepLog(String(value ?? ""));
  if (out.excluded || out.lines.length !== 1 || out.lines[0].startsWith("[line withheld"))
    return "[name withheld]";
  const name = inert(out.lines[0]);
  // A name that would close an issue is withheld whole: the invisible gap neutralising adds is not relied on.
  return closesAnIssue(name) ? "[name withheld]" : neutralisePullRequestText(name);
};

/** The closing keywords GitHub acts on, followed by any form of issue reference. */
const CLOSING =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[:\s]+(?:[\w.-]+\/[\w.-]+)?(?:#|GH-)\d|\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[:\s]+\S*\/(?:issues|pull)\/\d/i;
export const closesAnIssue = (text) => CLOSING.test(String(text).replace(/[​\u00ad]/g, ""));

/**
 * The draft's title and body. Names that came from the repository go through the evidence
 * module's withholding, and the incident is linked in words that cannot close it.
 * @returns {{ title: string, body: string }}
 */
export function renderCorrective({
  incident,
  issue,
  paths,
  commands = [],
  risk = "high",
  branch: correctiveName = correctiveBranch(incident.id, incident.reopened ?? 0),
}) {
  const branch = cleanName(incident.branch);
  const check = cleanName(incident.check);
  const workflow = cleanName(incident.workflow);
  const list = (items) => items.map((p) => `- \`${cleanName(p)}\``).join("\n");
  const issues = Number.isSafeInteger(issue)
    ? `Related to #${issue}. This pull request does not resolve the incident: it stays open until the affected check passes on the branch's current commit.`
    : "No tracking issue is recorded for the incident. It stays open until the affected check passes on the branch's current commit.";
  const body = renderPullRequestBody({
    why: `The check \`${check}\` of \`${workflow}\` failed on \`${branch}\`, and recovery reproduced the failure before changing anything.`,
    summary:
      "One corrective draft for the incident, opened by CI recovery. Recovery never approves, marks ready or merges it.",
    changes: list(paths),
    issues,
    testPlan: commands.length
      ? `Verified before this draft opened:\n\n${list(commands)}`
      : "Verified before this draft opened by the failing check's own reproduction.",
    mergeRisk: `Risk tier: ${cleanName(risk)}. Recovery can write one branch, \`${correctiveName}\`, and this draft; it never writes to \`${branch}\`. Closing the draft leaves that branch behind for a person to delete.\n\n${PR_REVERSIBLE_NOT_ASSESSED}`,
  });
  const problems = checkPullRequestBody(body);
  if (problems.length > 0)
    throw new Error(`the corrective body is refused: ${problems.join("; ")}`);
  if (closesAnIssue(body)) throw new Error("the corrective body would close an issue");
  return { title: `Corrective draft for CI incident on ${branch}: ${check}`, body };
}

const writer = (steps) => async (expected, next) => {
  try {
    return (await steps.saveState({ expected, next })) === true;
  } catch {
    return false;
  }
};

/**
 * One step of recovery for a branch incident, through injected steps: `saveState` (a conditional
 * write, true only when it won), `live` (fresh live state), `edit` (the agent, a Stub in tests),
 * `verify`, `push` (the corrective branch only), `openDraft` (the Kit runner, always as a draft)
 * and `publishRepair` (the approved repair onto the same pull request). Nothing here approves,
 * marks ready or merges, and nothing writes to the affected branch.
 */
export async function runCorrective(input, steps) {
  const plan = planCorrective(input);
  const save = writer(steps);
  const stored = input.state === undefined ? null : input.state;
  if (["cancel", "release", "needs-person"].includes(plan.action)) {
    const same = JSON.stringify(plan.state) === JSON.stringify(stored);
    return { ...plan, recorded: same ? true : await save(stored, plan.state) };
  }
  if (
    plan.action === "wait" &&
    stored !== null &&
    JSON.stringify(plan.state) !== JSON.stringify(stored)
  )
    return { ...plan, recorded: await save(stored, plan.state) };
  if (!["open-draft", "resume", "repair"].includes(plan.action)) return plan;
  const ctx = { input, steps, save, plan, incident: input.incident };
  if (plan.action === "repair") return repairRound(ctx, stored);
  return firstDraft(ctx, stored);
}

async function readLive(steps) {
  try {
    const live = await steps.live();
    return plain(live) && SHA.test(live.tip ?? "") ? live : null;
  } catch {
    return null;
  }
}

async function firstDraft(ctx, stored) {
  const { input, steps, save, plan, incident } = ctx;
  let state = plan.state;
  if (plan.action === "open-draft") {
    // The agent only runs on a claim that was saved. A run that finds an intent left by a crashed
    // one takes it over; it cannot tell a crash from a live run, so both may spend the agent, but
    // only the run whose claim is stored can save the push.
    if (JSON.stringify(state) !== JSON.stringify(stored) && !(await save(stored, state)))
      return result("refuse", "duplicate-run", plan.state, { monitoring: "continues" });
    const stopped = (reason, extra = {}) => {
      const next = { ...state, stop: { reason } };
      return save(state, next).then((recorded) => {
        state = next;
        return result("stop", reason, state, { recorded, ...extra });
      });
    };
    const settle = async (during) => {
      const live = await readLive(steps);
      if (live === null || live.tip !== state.base) {
        const reset = { ...state, phase: "none", base: null };
        await save(state, reset);
        return result("wait", "stale-evidence", reset, {
          during,
          discard: "unpublished-correction",
        });
      }
      if (live.passed === true) {
        const gone = { ...state, phase: "cancelled" };
        await save(state, gone);
        return result("cancel", "branch-recovered", gone, { during });
      }
      return null;
    };
    const early = await settle("intent");
    if (early) return early;

    let ran;
    try {
      ran = await steps.edit({ allowedPaths: plan.allowedPaths, base: state.base });
    } catch {
      ran = { status: "error" };
    }
    if (ran?.status !== "done" || !SHA.test(ran.proposed ?? ""))
      return stopped("failed-correction");
    const moved = await settle("edit");
    if (moved) return moved;

    const restrictions = input.policy.policy?.restrictions ?? {};
    const inspection = inspectPatch({
      patch: ran.patch,
      allowedPaths: plan.allowedPaths,
      ...restrictions,
    });
    if (inspection.verdict === "rejected") return stopped("patch-rejected");
    if (inspection.verdict !== "clean") return stopped("needs-approval");
    let verification;
    try {
      verification = await steps.verify(ran);
    } catch {
      verification = { status: "inconclusive" };
    }
    if (verification?.status === "needs-approval") return stopped("needs-approval");
    if (verification?.status !== "verified") return stopped("failed-correction");
    const later = await settle("verification");
    if (later) return later;

    const pushing = { ...state, phase: "pushing", commit: ran.proposed };
    if (!(await save(state, pushing)))
      return result("refuse", "state-not-recorded", state, { monitoring: "continues" });
    state = pushing;
    let pushed;
    try {
      pushed = await steps.push({
        branch: state.branch,
        base: state.base,
        commit: ran.proposed,
        patch: ran.patch,
      });
    } catch {
      return result("needs-person", "push-unconfirmed", state);
    }
    if (pushed?.status !== "pushed") {
      const code = typeof pushed?.code === "string" ? pushed.code : "push-unconfirmed";
      if (pushed?.status === "refused" && !UNKNOWN_EFFECT.has(code)) {
        const back = { ...state, phase: "intended", commit: null, stop: { reason: code } };
        await save(state, back);
        return result("stop", code, back);
      }
      return result("needs-person", "push-unconfirmed", state);
    }
    const landed = { ...state, phase: "pushed", ownHeads: [ran.proposed] };
    if (!(await save(state, landed))) return result("needs-person", "state-not-recorded", state);
    state = landed;
    ctx.paths = plan.allowedPaths;
    ctx.commands = ran.commands;
  } else {
    // The agent already ran and its branch exists: only the draft is missing.
    if (state !== stored && !(await save(stored, state)))
      return result("refuse", "state-not-recorded", stored);
    ctx.paths = plan.allowedPaths;
  }

  const { title, body } = renderCorrective({
    incident,
    issue: incident.issue,
    paths: ctx.paths,
    commands: ctx.commands ?? [],
    branch: state.branch,
  });
  let opened;
  try {
    opened = await steps.openDraft({ branch: state.branch, title, body, draft: true });
  } catch {
    return result("needs-person", "open-unconfirmed", state);
  }
  if (!Number.isSafeInteger(opened?.number) || opened.number <= 0)
    return result("needs-person", "open-unconfirmed", state);
  const done = { ...state, phase: "opened", pr: opened.number };
  if (!(await save(state, done))) return result("needs-person", "state-not-recorded", state);
  return result("opened", null, done, {
    pr: opened.number,
    url: opened.url,
    incident: "stays-open",
  });
}

async function repairRound(ctx, stored) {
  const { input, steps, save, plan, incident } = ctx;
  const head = plan.head;
  const spent = {
    ...plan.state,
    recovery: startRound(plan.state.recovery, { head }),
  };
  if (!(await save(stored, spent)))
    return result("refuse", "round-not-recorded", plan.state, { monitoring: "continues" });
  let state = spent;
  const escalate = async (code = "round-failed", extra = {}) => {
    const next = { ...state, phase: "escalated" };
    const recorded = await save(state, next);
    return result("needs-person", code, next, { recorded, anotherPullRequest: false, ...extra });
  };

  // Looked at again before verification and again before publication: what was true when the
  // round began may not be after the agent and the checks have run.
  const lookAgain = async () => {
    const live = await readLive(steps);
    const discard = { discard: "unpublished-correction" };
    if (live === null || live.tip !== input.live.tip)
      return result("wait", "stale-evidence", state, discard);
    if (!Array.isArray(live.correctiveCommits))
      return result("refuse", "live-state-missing", state, discard);
    if (live.correctiveCommits.some((c) => !state.ownHeads.includes(c))) {
      const released = { ...state, phase: "released" };
      return result("release", "maintainer-push", released, {
        preserve: "author-commits",
        recorded: await save(state, released),
      });
    }
    if (live.passed === true)
      return result("done", "check-passed", state, { owner: "incident", ...discard });
    if (live.merged === true) return result("wait", "awaiting-check-on-tip", state, discard);
    if (live.closed === true) return result("stop", "closed-by-person", state, discard);
    return null;
  };

  let ran;
  try {
    ran = await steps.edit({ allowedPaths: plan.allowedPaths, base: head, pr: state.pr });
  } catch {
    ran = { status: "error" };
  }
  const moved = await lookAgain();
  if (moved) return moved;
  if (ran?.status !== "done" || !SHA.test(ran.proposed ?? "")) return escalate();

  const inspection = inspectPatch({
    patch: ran.patch,
    allowedPaths: plan.allowedPaths,
    ...(input.policy.policy?.restrictions ?? {}),
  });
  if (inspection.verdict !== "clean") return escalate("patch-rejected");
  let verification;
  try {
    verification = await steps.verify(ran);
  } catch {
    verification = { status: "inconclusive" };
  }
  if (verification?.status !== "verified") return escalate();
  const late = await lookAgain();
  if (late) return late;

  let published;
  try {
    published = await steps.publishRepair({ pr: state.pr, branch: state.branch, ran });
  } catch {
    published = { status: "refused", code: "publish-failed" };
  }
  const commit = SHA.test(published?.commit ?? "") ? published.commit : null;
  if (commit) state = { ...state, ownHeads: [...state.ownHeads, commit] };
  const status = published?.status;
  if (status === "published" || status === "already-published") {
    if (!commit) return escalate("unreadable-commit");
    const recorded = await save(spent, state);
    return result("published", null, state, { commit, requiresFreshCi: true, recorded });
  }
  if (status === "in-progress") {
    if (commit) {
      const recorded = await save(spent, state);
      return result("wait", "publication-in-progress", state, { recorded });
    }
    // With no commit named, a commit that lands later cannot be told from a maintainer's, so a person looks.
    const held = { ...state, stop: { reason: "publication-unknown" } };
    const recorded = await save(spent, held);
    return result("needs-person", "publication-unknown", held, {
      recorded,
      anotherPullRequest: false,
    });
  }
  const code = typeof published?.code === "string" ? published.code : "push-unconfirmed";
  if (status === "refused" && !UNKNOWN_EFFECT.has(code)) return escalate(code);
  const next = { ...state, stop: { reason: code } };
  await save(spent, next);
  return result("needs-person", code, next, { anotherPullRequest: false });
}

/**
 * Whether a revert may be prepared for one commit. Recovery recommends with evidence; only a
 * recorded human approval for this incident and commit lets one be prepared, and a change that
 * may have left something a revert does not undo never is.
 * @param {{
 *   incident: { id: string }, commit: string, confirmed?: string | null,
 *   change?: { kinds?: string[] },
 *   approval?: { approved: boolean, incident: string, commit: string, approver: string, at: number } | null,
 *   state?: object,
 * }} input
 */
export function planRevert(input) {
  const { incident, commit, change } = input ?? {};
  if (!plain(incident) || typeof incident.id !== "string" || !SHA.test(commit ?? ""))
    return { action: "refuse", code: "bad-input", reasons: ["bad-input"] };
  if (input.confirmed !== commit)
    return { action: "none", code: "no-evidence", reasons: ["no-evidence"] };
  const kinds = Array.isArray(change?.kinds) ? change.kinds : null;
  if (kinds === null || kinds.length === 0 || !kinds.every((k) => REVERSIBLE_KINDS.has(k)))
    return { action: "refuse", code: "irreversible-change", reasons: ["irreversible-change"] };
  const a = input.approval;
  const approved =
    plain(a) &&
    a.approved === true &&
    a.incident === incident.id &&
    a.commit === commit &&
    typeof a.approver === "string" &&
    a.approver !== "" &&
    Number.isFinite(a.at);
  if (!approved)
    return {
      action: "suggest-revert",
      code: "needs-approval",
      reasons: ["needs-approval"],
      commit,
    };
  if (plain(input.state?.revert) && input.state.revert.commit === commit) {
    // An intent with no draft behind it is a crash: nothing says whether the revert was prepared.
    const code =
      input.state.revert.phase === "intended" ? "revert-unconfirmed" : "already-prepared";
    return {
      action: code === "already-prepared" ? "wait" : "needs-person",
      code,
      reasons: [code],
      commit,
    };
  }
  return {
    action: "prepare-revert",
    reasons: [],
    commit,
    branch: revertBranch(incident.id, commit),
  };
}

/** Prepares an approved revert as a draft through `prepareRevert`, once, behind a conditional intent. */
export async function runRevert(input, steps) {
  const plan = planRevert(input);
  if (plan.action !== "prepare-revert") return plan;
  const save = writer(steps);
  const stored = input.state ?? null;
  const base = stored ?? emptyCorrective(input.incident.id);
  const intent = { ...base, revert: { commit: plan.commit, phase: "intended" } };
  if (!(await save(stored, intent)))
    return { action: "refuse", code: "duplicate-run", reasons: ["duplicate-run"] };
  let prepared;
  try {
    prepared = await steps.prepareRevert({ commit: plan.commit, branch: plan.branch, draft: true });
  } catch {
    return {
      action: "needs-person",
      code: "revert-unconfirmed",
      reasons: ["revert-unconfirmed"],
      state: intent,
    };
  }
  if (!Number.isSafeInteger(prepared?.number))
    return {
      action: "needs-person",
      code: "revert-unconfirmed",
      reasons: ["revert-unconfirmed"],
      state: intent,
    };
  const done = { ...intent, revert: { commit: plan.commit, phase: "opened", pr: prepared.number } };
  await save(intent, done);
  return { action: "prepared", pr: prepared.number, state: done, closes: false };
}
