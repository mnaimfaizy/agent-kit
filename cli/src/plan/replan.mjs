// What an implementation does when its plan stops being enough, and what it keeps when it starts
// again: stop before a path outside the plan, replan on its own at most twice, then ask; reuse
// the one active pull request's branch; recover a checkpoint; never overwrite a person's commit.
// No import, because the runtime scripts hold copies (a workflow stages them alone);
// scripts/replan.static.test.mjs holds them equal over scripts/fixtures/replan/.
//
// See ADR 0064.

export const DEFAULT_REPLAN_LIMIT = 2;
const MAX_REPLAN_LIMIT = 10;
const TIERS = ["low", "medium", "high"];

const isTier = (v) => TIERS.includes(v);
const unique = (list) => [...new Set(list)];
const login = (v) =>
  String(v ?? "")
    .replace(/\[bot\]$/i, "")
    .trim()
    .toLowerCase();

/**
 * The automatic replans a Consumer allows: a whole number from 0 to 10, else the default.
 * @param {unknown} value
 */
export function replanLimit(value) {
  const n = typeof value === "string" && /^[0-9]{1,2}$/.test(value) ? Number(value) : value;
  return Number.isInteger(n) && n >= 0 && n <= MAX_REPLAN_LIMIT ? n : DEFAULT_REPLAN_LIMIT;
}

/**
 * What the implementer's request for more paths does to the run. It stops before the edit
 * whenever a path falls outside the plan. It replans on its own only while the revisions used
 * are under the limit, policy permits, risk has not risen and no approval is needed; anything
 * the evidence does not settle (an unknown risk, a count that is not a number) asks a person.
 * `deferRisk` leaves the risk to the revised plan's own check, for a caller that cannot assess it:
 * the stop still holds, and nothing resumes until that plan's eligibility says so.
 * A path no scope can grant is refused, never replanned.
 * @param {{
 *   requested: string[], isAllowed: (path: string) => boolean, isForbidden: (path: string) => boolean,
 *   revisions: number, limit?: number, riskBefore?: string, riskNow?: string,
 *   approvalNeeded?: boolean, policyPermits?: boolean, deferRisk?: boolean,
 * }} input
 * @returns {{ stop: boolean, action: "continue" | "replan" | "ask" | "refuse", paths: string[], refused: string[], reasons: string[] }}
 */
export function decideScopeStop(input) {
  const requested = unique(Array.isArray(input.requested) ? input.requested : []);
  const outside = requested.filter((path) => !input.isAllowed(path));
  if (outside.length === 0) {
    return { stop: false, action: "continue", paths: [], refused: [], reasons: [] };
  }
  const refused = outside.filter((path) => input.isForbidden(path));
  if (refused.length > 0) {
    return {
      stop: true,
      action: "refuse",
      paths: outside.filter((path) => !refused.includes(path)),
      refused,
      reasons: [`${refused.length} requested path(s) are ones no plan can allow`],
    };
  }
  const limit = replanLimit(input.limit);
  const reasons = [];
  if (!Number.isInteger(input.revisions) || input.revisions < 0) {
    reasons.push("the number of revisions so far is not known");
  } else if (input.revisions >= limit) {
    reasons.push(`${input.revisions} automatic revision(s) are used, and the limit is ${limit}`);
  }
  if (input.policyPermits === false) reasons.push("policy does not permit resuming on its own");
  if (input.approvalNeeded !== false) {
    reasons.push("the revised scope needs a person's approval");
  }
  if (input.deferRisk !== true) {
    if (!isTier(input.riskBefore) || !isTier(input.riskNow)) {
      reasons.push("the risk is not known on both sides");
    } else if (TIERS.indexOf(input.riskNow) > TIERS.indexOf(input.riskBefore)) {
      reasons.push(`risk rose from ${input.riskBefore} to ${input.riskNow}`);
    }
  }
  return {
    stop: true,
    action: reasons.length === 0 ? "replan" : "ask",
    paths: outside,
    refused: [],
    reasons,
  };
}

const ISSUE = /^[1-9][0-9]*$/;

/**
 * The one pull request an issue's work goes on, from the repository's open pull requests. A
 * pull request counts only when its body names the issue the way the kit writes it
 * (`Closes #n` or `Related to #n`, which the agent's own text cannot spell), its head is a
 * branch of this repository and its author is one of `owners`. Another author's pull request
 * for the issue is never reused, and nothing is opened beside it. Several pull requests for the
 * issue resolve to the oldest, with the others listed.
 * @param {{
 *   repo: string, issue: number | string, owners: string[],
 *   pulls: Array<{ number: number, headRef: string, headSha: string, headRepo: string, author: string, body: string }>,
 * }} input
 * @returns {{ status: "none" | "reuse" | "foreign", branch?: string, number?: number, head?: string, duplicates: number[], reasons: string[] }}
 */
export function findActiveBranch({ repo, issue, owners, pulls }) {
  const id = String(issue);
  if (!ISSUE.test(id)) throw new Error("the issue is not a positive whole number");
  const link = new RegExp(`(?:^|\\n)(?:Closes|Related to) #${id}(?![0-9])`);
  const mine = new Set((owners ?? []).map(login));
  const linked = (Array.isArray(pulls) ? pulls : [])
    .filter((p) => link.test(String(p?.body ?? "")))
    .sort((a, b) => a.number - b.number);
  const ours = linked.filter(
    (p) => p.headRepo === repo && mine.has(login(p.author)) && /^[0-9a-f]{40}$/.test(p.headSha),
  );
  if (ours.length === 0) {
    return linked.length === 0
      ? { status: "none", duplicates: [], reasons: [] }
      : {
          status: "foreign",
          duplicates: [],
          reasons: [
            "an open pull request for the issue is not the kit's: it is not reused and no second one opens",
          ],
        };
  }
  const [first, ...rest] = ours;
  return {
    status: "reuse",
    branch: first.headRef,
    number: first.number,
    head: first.headSha,
    duplicates: rest.map((p) => p.number),
    reasons: [],
  };
}

/**
 * What a new Attempt does with the work already saved. `checkpoint` is the last validated work
 * the kit kept (null when none is found), `branch` the active branch (null when there is none)
 * with whether it still holds the checkpoint, and `humans` the commits on it that are not the
 * kit's, each with its paths. Human commits are preserved, so the work resumes on top of them,
 * unless they touch a path the work changes: that asks a person. A checkpoint that cannot be
 * found restarts from the revised plan, and with a person's commits on the branch it asks.
 * @param {{
 *   checkpoint: { sha: string } | null,
 *   branch: { head: string, holdsCheckpoint: boolean } | null,
 *   humans: Array<{ sha: string, paths: string[] }>,
 *   workPaths: string[],
 * }} input
 * @returns {{ action: "start" | "restore" | "resume" | "restart" | "ask", preserve: string[], conflicts: string[], reasons: string[] }}
 */
export function planRecovery({ checkpoint, branch, humans, workPaths }) {
  const people = Array.isArray(humans) ? humans : [];
  const preserve = people.map((c) => c.sha);
  const mine = new Set(Array.isArray(workPaths) ? workPaths : []);
  const conflicts = unique(people.flatMap((c) => c.paths).filter((p) => mine.has(p)));
  const done = (action, reasons = [], over = {}) => ({
    action,
    preserve,
    conflicts: [],
    reasons,
    ...over,
  });
  if (!branch) {
    return checkpoint
      ? done("restore", ["the branch is gone and the checkpoint holds the validated work"])
      : done("start");
  }
  if (!checkpoint) {
    return people.length > 0
      ? done("ask", ["no checkpoint was found and a person has committed to the branch"])
      : done("restart", ["no checkpoint was found: the work restarts from the revised plan"]);
  }
  if (!branch.holdsCheckpoint) {
    return done("ask", ["the branch no longer holds the checkpoint"], { conflicts });
  }
  if (conflicts.length > 0) {
    return done("ask", [`a person's commits change ${conflicts.length} path(s) the work changes`], {
      conflicts,
    });
  }
  return done("resume", people.length > 0 ? ["a person's commits stay under the new work"] : []);
}

/**
 * The commits on the active branch that the kit did not make: everything after the head the
 * kit last verified whose author is not one of `owners`.
 * @param {{ commits: Array<{ sha: string, author: string, paths: string[] }>, owners: string[] }} input
 */
export function humanCommits({ commits, owners }) {
  const mine = new Set((owners ?? []).map(login));
  return (Array.isArray(commits) ? commits : []).filter((c) => !mine.has(login(c.author)));
}

/**
 * What an Attempt rechecks before it builds on saved work: that the approval still stands for
 * a plan that needs one, that risk has not risen, and that the branch is still where the kit
 * left it (a head that moved is a person's push, kept, and read again by `planRecovery`). An
 * unknown on any of them does not proceed.
 * @param {{
 *   approvalNeeded: boolean, grantValid?: boolean, riskBefore?: string, riskNow?: string,
 *   verifiedHead?: string, head?: string,
 * }} input
 * @returns {{ proceed: boolean, headMoved: boolean, reasons: string[] }}
 */
export function recheckAttempt(input) {
  const reasons = [];
  if (input.approvalNeeded !== false && input.grantValid !== true) {
    reasons.push("the approval no longer stands for this plan");
  }
  if (!isTier(input.riskBefore) || !isTier(input.riskNow)) {
    reasons.push("the risk is not known on both sides");
  } else if (TIERS.indexOf(input.riskNow) > TIERS.indexOf(input.riskBefore)) {
    reasons.push(`risk rose from ${input.riskBefore} to ${input.riskNow}`);
  }
  const known = typeof input.verifiedHead === "string" && typeof input.head === "string";
  if (!known) reasons.push("the branch head is not known on both sides");
  return {
    proceed: reasons.length === 0,
    headMoved: known && input.verifiedHead !== input.head,
    reasons,
  };
}

/**
 * Where the validated work of a run that stopped for more scope is kept: a branch outside every
 * pull request, one per issue, so the revised plan's run finds it under any branch name. A
 * branch, because a run's checkout fetches branches alone.
 * @param {number | string} issue
 */
export const checkpointRef = (issue) => `refs/heads/agent-kit/checkpoints/issue-${issue}`;
