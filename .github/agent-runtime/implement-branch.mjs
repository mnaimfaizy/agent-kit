// A trusted step names the implement Stage's branch from the Caller's prefix
// and template before any agent runs, so the agent has no say in it. The
// issue title and label are untrusted, so only their ASCII letters, digits
// and hyphens reach a name. An issue with an open pull request of the kit's
// has one branch: the run builds on its head, so a retry adds to the pull
// request and opens no second one.
//
// See ADR 0026.

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const NAME = /^[a-zA-Z0-9@_][a-zA-Z0-9/_.#+,@()-]*$/;
const DEFAULT_MAX = 50;
const TRIES = 20;

const kebab = (text) =>
  String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** `YYYYMMDD-HHMM`, in UTC. */
const stamp = (now) =>
  `${now.toISOString().slice(0, 10).replaceAll("-", "")}-${now.toISOString().slice(11, 16).replace(":", "")}`;

/** Whether git and the naming rules accept `name` as a branch name. */
export function validName(name) {
  if (!NAME.test(name)) return false;
  try {
    execFileSync("git", ["check-ref-format", "--branch", name], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * The first free name.
 * @param {{
 *   prefix: string, template: string, issue: string, title: string,
 *   label: string | null, sha: string, base: string, now: Date,
 *   taken: (name: string) => boolean,
 * }} opts
 */
export function branchName({ prefix, template, issue, title, label, sha, base, now, taken }) {
  const free = (name) => validName(name) && name !== base && !taken(name);
  if (template) {
    const values = {
      prefix,
      entityType: "issue",
      entityNumber: issue,
      timestamp: stamp(now),
      sha: sha.slice(0, 8),
      label: kebab(label) || "issue",
      description: String(title ?? "")
        .split(/\s+/)
        .map(kebab)
        .filter(Boolean)
        .slice(0, 5)
        .join("-"),
    };
    const name = template
      .replace(/\{\{(\w+)\}\}/g, (all, key) => (Object.hasOwn(values, key) ? values[key] : all))
      .replace(/\/{2,}/g, "/")
      .replace(/^\/|\/$/g, "");
    if (free(name)) return name;
  }
  const plain = `${prefix}issue-${issue}-${stamp(now)}`.toLowerCase().slice(0, DEFAULT_MAX);
  if (free(plain)) return plain;
  for (let n = 2; n <= TRIES; n++) {
    const numbered = `${plain.slice(0, DEFAULT_MAX - 3)}-${n}`;
    if (free(numbered)) return numbered;
  }
  throw new Error("no free branch name could be made from branch_prefix and the issue number");
}

// A copy of cli/src/plan/replan.mjs, because a workflow stages this file alone;
// scripts/replan.static.test.mjs holds the two equal over scripts/fixtures/replan/.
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

/**
 * The saved work a new run starts on when the issue has no active branch: the checkpoint a run
 * kept when it stopped for more scope, read from the checkout's own refs. Each commit on it is read again against the plan as it
 * is now, so work the revised plan no longer allows (or a commit that is no straight line, or
 * adds a link or a submodule) is not built on: the run restarts from the plan instead. A
 * checkpoint that cannot be read is no checkpoint.
 * @param {{
 *   git: (args: string[]) => string, issue: string, base: string, allowed: string[],
 *   covers: (glob: string, path: string) => boolean, isForbidden: (path: string) => boolean,
 * }} input
 * @returns {{ action: string, preserve: string[], conflicts: string[], reasons: string[], start?: string }}
 */
export function restorePoint({ git, issue, base, allowed, covers, isForbidden }) {
  const none = planRecovery({ checkpoint: null, branch: null, humans: [], workPaths: [] });
  let tip;
  try {
    // The checkout fetched every branch, the checkpoint's among them.
    const ref = checkpointRef(issue).replace("refs/heads/", "refs/remotes/origin/");
    tip = git(["rev-parse", "--verify", `${ref}^{commit}`]).trim();
  } catch {
    return none;
  }
  const restart = (reason) => ({
    ...planRecovery({
      checkpoint: null,
      branch: { head: tip, holdsCheckpoint: false },
      humans: [],
      workPaths: [],
    }),
    reasons: [reason],
  });
  try {
    const lines = git(["rev-list", "--reverse", "--parents", `refs/remotes/origin/${base}..${tip}`])
      .split("\n")
      .filter(Boolean);
    if (lines.length === 0) return restart("the checkpoint holds no work the base lacks");
    let previous = null;
    for (const line of lines) {
      const [sha, ...parents] = line.split(" ");
      if (parents.length !== 1 || (previous !== null && parents[0] !== previous)) {
        return restart("the checkpoint is not a straight line of commits");
      }
      const fields = git([
        "diff-tree",
        "-r",
        "-z",
        "--no-renames",
        "--no-commit-id",
        "--root",
        sha,
      ]).split("\0");
      for (let at = 0; at + 1 < fields.length; at += 2) {
        const mode = fields[at].split(" ")[1];
        const path = fields[at + 1];
        if (mode === "120000" || mode === "160000") return restart("the checkpoint adds a link");
        if (isForbidden(path) || !allowed.some((glob) => covers(glob, path))) {
          return restart("the checkpoint changes a path the revised plan does not allow");
        }
      }
      previous = sha;
    }
    return {
      ...planRecovery({ checkpoint: { sha: tip }, branch: null, humans: [], workPaths: [] }),
      start: tip,
    };
  } catch {
    return restart("the checkpoint could not be read");
  }
}

const gh = (path, flags = []) =>
  JSON.parse(
    execFileSync("gh", ["api", ...flags, path], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }),
  );
const api = (path) => gh(path);
/** Every page of a list, as one array. */
const apiAll = (path) => gh(path, ["--paginate", "--slurp"]).flat();

const encodeRef = (name) => name.split("/").map(encodeURIComponent).join("/");

/**
 * The open pull requests, as `findActiveBranch` reads them. The kit's own authors are the
 * logins in `kit` (the job token's bot and the Consumer's App's bot); any other bot is foreign.
 */
function openPulls(read, slug, kit) {
  const pulls = read(`repos/${slug}/pulls?state=open&per_page=100`).map((p) => ({
    number: p.number,
    headRef: p.head?.ref ?? "",
    headSha: p.head?.sha ?? "",
    headRepo: p.head?.repo?.full_name ?? "",
    author: p.user?.login ?? "",
    body: p.body ?? "",
  }));
  return { pulls, owners: pulls.map((p) => p.author).filter((a) => kit.includes(a)) };
}

/**
 * The branch this run builds on: the head of the issue's one active pull request when there is
 * one (so a retry adds to it and no second pull request opens), else a new name. The Factory
 * names each Attempt's branch itself, so it never reuses one. A reused branch is checked
 * against the live ref, so a head that moved between the read and the check stops the run.
 * @param {{ env: Record<string, string | undefined>, api: Function, apiAll: Function, now?: Date }} input
 * @returns {{ name: string, reused: boolean, start?: string, duplicates: number[] }}
 */
export function chooseBranch({ env, api, apiAll, now = new Date() }) {
  const issue = env.ISSUE ?? "";
  if (!/^[1-9][0-9]*$/.test(issue)) throw new Error("the issue number is not valid");
  if (!/^[0-9a-f]{40}$/.test(env.BASE_SHA ?? "")) throw new Error("BASE_SHA must be a full sha");
  const slug = env.GITHUB_REPOSITORY;
  if (env.FACTORY !== "true") {
    const kit = (env.KIT_BOTS ?? "github-actions[bot]").split(",").filter(Boolean);
    const { pulls, owners } = openPulls(apiAll, slug, kit);
    const found = findActiveBranch({ repo: slug, issue, owners, pulls });
    if (found.status === "foreign") {
      throw new Error(
        "an open pull request for the issue is not the kit's, so no second one opens: close it or continue there",
      );
    }
    if (found.status === "reuse") {
      if (!validName(found.branch) || found.branch === env.BASE_BRANCH) {
        throw new Error("the active pull request's branch is not one the kit may build on");
      }
      const live = api(`repos/${slug}/git/ref/heads/${encodeRef(found.branch)}`).object?.sha;
      if (live !== found.head) {
        throw new Error("the active branch moved while it was read: nothing builds on it");
      }
      return { name: found.branch, reused: true, start: found.head, duplicates: found.duplicates };
    }
  }
  const { title, labels = [] } = api(`repos/${slug}/issues/${issue}`);
  const name = branchName({
    prefix: env.BRANCH_PREFIX ?? "",
    template: env.BRANCH_NAME_TEMPLATE ?? "",
    issue,
    title,
    label: labels.map((l) => l.name).find((l) => l !== env.TRIGGER_LABEL) ?? null,
    sha: env.BASE_SHA,
    base: env.BASE_BRANCH,
    now,
    taken: (name) =>
      api(`repos/${slug}/git/matching-refs/heads/${encodeRef(name)}`).some(
        (found) => found.ref === `refs/heads/${name}`,
      ),
  });
  return { name, reused: false, duplicates: [] };
}

/** `recover --paths <file>`: the checkpoint to start on, if the revised plan still allows it. */
async function recover(args) {
  const env = process.env;
  const file = args[args.indexOf("--paths") + 1];
  if (!file) throw new Error("recover takes --paths <the plan's Allowed paths>");
  const issue = env.ISSUE ?? "";
  if (!/^[1-9][0-9]*$/.test(issue)) throw new Error("the issue number is not valid");
  const { covers, checkAllowedPaths } = await import("./allowed-paths.mjs");
  const allowed = readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const found = restorePoint({
    git: (args) =>
      execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    issue,
    base: env.BASE_BRANCH ?? "",
    allowed,
    covers,
    isForbidden: (path) => !checkAllowedPaths({ allowedPaths: ["**"], changedPaths: [path] }).ok,
  });
  console.log(
    found.start
      ? `The saved work of an earlier run is the start: ${found.start}`
      : `No saved work is used${found.reasons.length ? `: ${found.reasons[0]}` : ""}.`,
  );
  if (found.start && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `start=${found.start}\n`);
}

function main() {
  const env = process.env;
  const chosen = chooseBranch({ env, api, apiAll });
  console.log(`Branch: ${chosen.name}${chosen.reused ? " (the active pull request's)" : ""}`);
  if (chosen.duplicates.length > 0) {
    console.log(
      `::warning title=More than one pull request::The issue has other open pull requests: ${chosen.duplicates.map((n) => `#${n}`).join(", ")}. This run builds on the oldest.`,
    );
  }
  if (env.GITHUB_OUTPUT) {
    // `start` is the commit the run builds on: the branch's head when it is reused.
    appendFileSync(
      env.GITHUB_OUTPUT,
      `branch=${chosen.name}\nreused=${chosen.reused}\n${chosen.start ? `start=${chosen.start}\n` : ""}`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === "recover") await recover(process.argv.slice(3));
    else main();
  } catch (e) {
    const title = process.argv[2] === "recover" ? "Saved work" : "Branch name";
    console.error(`::error title=${title}::${String(e.message).split("\n")[0]}.`);
    process.exitCode = 1;
  }
}
