// The trusted publish of the implement Stage, run from the trusted commit in
// jobs where no agent ran. The result and the bundle are the agent's: both
// are read as data, and none of their text reaches a shell or the log.
//
// A request for more paths stops before the push; a branch an earlier Attempt
// pushed is added to, never forced over.
//
// See ADR 0026.

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { receiveRound } from "../agent-review-response/review-response.mjs";

/** The most the result holds (cli/src/stage/implement.mjs holds the same). */
export const MAX_RESULT_BYTES = 64 * 1024;
const MAX_BUNDLE_BYTES = 100 * 1024 * 1024;
/** The Kit-owned runner, from the same trusted checkout as this script. */
const RUNNER = fileURLToPath(new URL("../agent-factory/sweep.mjs", import.meta.url));
/** Refused along with the protected paths and workflow files. */
export const LOCAL_ACTIONS = ".github/actions";
/**
 * What the other harnesses load from a checkout (each adapter's
 * instructionFiles and checkoutConfig), refused at any depth, on top of the
 * protected paths and workflow files. A contract test holds this list to the
 * adapters.
 */
const HARNESS_NAMES = new Set(
  [
    "AGENTS.override.md",
    "GEMINI.md",
    ".agent",
    ".agents",
    "_agent",
    "_agents",
    ".codex",
    ".cursor",
    ".cursorrules",
    ".env",
    ".gemini",
    ".opencode",
    "opencode.json",
    "opencode.jsonc",
  ].map((name) => name.toLowerCase()),
);

/** Does any segment of `path` name one, as a case-insensitive checkout sees it? */
export const isHarnessPath = (path) =>
  path.split("/").some((segment) => HARNESS_NAMES.has(segment.toLowerCase().replace(/[. ]+$/, "")));

// A copy of cli/src/plan/scope-mode.mjs, because a workflow stages this file alone;
// scripts/scope-mode.static.test.mjs holds the copies equal.
export const SCOPE_MODES = Object.freeze(["restricted", "supervised", "custom"]);
export const DEFAULT_MODE = "restricted";
export const POLICY_PATH = ".github/agent-kit/implementation.json";
export const POLICY_VERSION = 1;

/**
 * Paths whose change needs a person's approval: workflows, instructions, skills and the
 * runtime. Restricted mode refuses them; supervised and custom mode ask for a grant.
 * These globs are matched against a plan's Allowed paths, so they name only folders: a wildcard
 * such as `*` + `/README.md` would otherwise reach `.claude/README.md` and block every plan. A
 * plan that names an instruction file or any other sensitive path outright is caught by
 * `classifyPath`, and so is every changed path at publication, at any depth.
 */
export const SENSITIVE_PATHS = Object.freeze([
  ".github/workflows/**",
  ".github/actions/**",
  ".github/agent-runtime/**",
  ".github/agent-kit/**",
  ".github/agent-factory/**",
  ".github/agent-pipeline/**",
  ".github/agent-review-response/**",
  ".github/security-audit/**",
  ".github/CODEOWNERS",
  ".claude/skills/**",
  ".claude/commands/**",
  ".claude/agents/**",
  ".agents/skills/**",
  ".agent/skills/**",
]);

/** Paths no mode grants, on top of secrets and `.git`: what runs on checkout, fetch or an agent's start. */
export const PRIVILEGED_PATHS = Object.freeze([
  ".gitmodules",
  ".mcp.json",
  ".claude.json",
  ".husky/**",
  ".codex/**",
  ".cursor/**",
  ".gemini/**",
  ".opencode/**",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".claude/hooks/**",
  ".agents/hooks.json",
  ".agents/command-policy.mjs",
  ".agents/permissions*.json",
]);

const MODE_POLICY_KEYS = [
  "version",
  "mode",
  "approval_required_paths",
  "scope_paths",
  "can_push_workflows",
];
const MODE_MAX_PATHS = 50;
const MODE_MAX_PATH_LENGTH = 200;

const MODE_INSTRUCTION_FILES = new Set([
  "claude.md",
  "claude.local.md",
  "agents.md",
  "agents.override.md",
  "gemini.md",
  ".cursorrules",
  ".windsurfrules",
  ".clinerules",
  "codeowners",
]);
/** What the kit and the platform read under `.github/`: the rest of it is ordinary source. */
const MODE_GITHUB_SENSITIVE = new Set([
  "workflows",
  "actions",
  "agent-runtime",
  "agent-kit",
  "agent-factory",
  "agent-pipeline",
  "agent-review-response",
  "security-audit",
  "codeowners",
  "copilot-instructions.md",
  "instructions",
]);
const MODE_INSTRUCTION_DIRS = new Set([".claude", ".agents", ".agent", "_agent", "_agents"]);
const MODE_PRIVILEGED_DIRS = new Set([".husky", ".codex", ".cursor", ".gemini", ".opencode"]);
const MODE_PRIVILEGED_FILES = new Set([
  ".gitmodules",
  ".mcp.json",
  ".claude.json",
  "opencode.json",
  "opencode.jsonc",
]);

/** A name as a case-insensitive checkout sees it: Windows drops trailing dots and spaces. */
const foldName = (segment) => segment.toLowerCase().replace(/[. ]+$/, "");

const modeIsText = (v) => typeof v === "string" && v.trim() !== "";

/** Whether `path` is one safe, relative repository path: no empty, `.` or `..` segment. */
export const isSafeChangedPath = (path) =>
  typeof path === "string" &&
  path !== "" &&
  !path.startsWith("/") &&
  // eslint-disable-next-line no-control-regex
  !/[\\\u0000-\u001f\u007f]/.test(path) &&
  path.split("/").every((s) => s !== "" && s !== "." && s !== "..");

/**
 * Which class a changed path is in: `refused` in every mode, `sensitive` (needs a grant, and is
 * refused in restricted mode) or `ordinary`. `extra` holds the policy's own approval-required
 * globs, matched by `match(glob, path)`; they only ever add to the sensitive class.
 * @param {string} path
 * @param {{ extraSensitive?: readonly string[] }} [policy]
 * @param {(glob: string, path: string) => boolean} [match]
 * @returns {"refused" | "sensitive" | "ordinary" | "unsafe"}
 */
export function classifyPath(path, policy, match) {
  if (!isSafeChangedPath(path)) return "unsafe";
  const segments = path.split("/").map(foldName);
  // Any segment, not the last alone: a checkout that makes `.env` a folder still reads what is in it.
  if (segments.some((s) => s === ".git" || s === ".env" || s.startsWith(".env."))) return "refused";
  if (segments.some((s) => MODE_PRIVILEGED_FILES.has(s) || MODE_PRIVILEGED_DIRS.has(s)))
    return "refused";
  // Every occurrence, not the first: a nested `.claude/settings.json` is read by a checkout there too.
  const refusedBelow = (dir, isRefused) =>
    segments.some((s, i) => s === dir && isRefused(segments[i + 1] ?? ""));
  if (
    refusedBelow(
      ".claude",
      (b) => b === "settings.json" || b === "settings.local.json" || b === "hooks",
    ) ||
    refusedBelow(
      ".agents",
      (b) => b === "hooks.json" || b === "command-policy.mjs" || /^permissions.*\.json$/.test(b),
    )
  ) {
    return "refused";
  }
  if (
    (segments[0] === ".github" && MODE_GITHUB_SENSITIVE.has(segments[1])) ||
    segments.some((s) => MODE_INSTRUCTION_FILES.has(s) || MODE_INSTRUCTION_DIRS.has(s))
  ) {
    return "sensitive";
  }
  // Folded like the segments above, so `SECRETS/k` and `secrets./k` are one folder to the policy.
  const folded = segments.join("/");
  if (match && (policy?.extraSensitive ?? []).some((glob) => match(glob.toLowerCase(), folded))) {
    return "sensitive";
  }
  return "ordinary";
}

/** Whether a changed path is a workflow file, which only a token with the `workflows` permission may push. */
export const isWorkflowFile = (path) => {
  const segments = String(path).split("/").map(foldName);
  return segments[0] === ".github" && segments[1] === "workflows";
};

const modeStripDot = (glob) => glob.replace(/^\.\//, "").replace(/\/+$/, "");

/** Why one policy glob is not acceptable, or null. */
function modeGlobProblem(glob) {
  if (!modeIsText(glob) || glob.length > MODE_MAX_PATH_LENGTH)
    return "must be text of at most 200 characters";
  const text = modeStripDot(glob);
  return isSafeChangedPath(text) ? null : "must be a safe relative path";
}

/** Whether a scope glob is `**`, a path or a folder as `path/**`, with no wildcard in `path`. */
const MODE_SCOPE_SHAPE = /^(?:\*\*|[^*?[\]]+(?:\/\*\*)?)$/;

function modePathList(value, key, { scope = false } = {}) {
  if (!Array.isArray(value)) return { errors: [`${key} must be a list of paths`] };
  if (value.length > MODE_MAX_PATHS)
    return { errors: [`${key} holds more than ${MODE_MAX_PATHS} paths`] };
  const errors = [];
  const list = [];
  for (const glob of value) {
    const problem = modeGlobProblem(glob);
    if (problem) {
      errors.push(`${key}: an entry ${problem}`);
      continue;
    }
    const text = modeStripDot(glob);
    if (scope && !MODE_SCOPE_SHAPE.test(text)) {
      errors.push(
        `${key}: \`${text.slice(0, 80)}\` must be \`**\`, a path or \`path/**\`, and no other wildcard`,
      );
      continue;
    }
    list.push(text);
  }
  return { errors, list };
}

/**
 * The Consumer's policy, read from the trusted base's `POLICY_PATH`. `undefined` or `null` is a
 * file that does not exist: restricted mode. A file that does exist and is not valid refuses
 * every automated change, rather than guessing what its author meant.
 * @param {string | null | undefined} text
 * @returns {{ ok: true, source: "default" | "file", policy: object } | { ok: false, errors: string[] }}
 */
export function resolvePolicy(text) {
  if (text === undefined || text === null) {
    return { ok: true, source: "default", policy: modeBuildPolicy({}) };
  }
  let data;
  try {
    data = JSON.parse(String(text));
  } catch {
    return { ok: false, errors: [`${POLICY_PATH} is not JSON`] };
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return { ok: false, errors: [`${POLICY_PATH} is not one object`] };
  }
  const errors = [];
  const unknown = Object.keys(data).filter((k) => !MODE_POLICY_KEYS.includes(k));
  if (unknown.length) errors.push(`unknown key: ${unknown.map((k) => k.slice(0, 40)).join(", ")}`);
  if (data.version !== POLICY_VERSION) errors.push(`version must be ${POLICY_VERSION}`);
  const mode = data.mode ?? DEFAULT_MODE;
  if (!SCOPE_MODES.includes(mode)) errors.push(`mode must be one of ${SCOPE_MODES.join(", ")}`);
  let extra = [];
  if ("approval_required_paths" in data) {
    const read = modePathList(data.approval_required_paths, "approval_required_paths");
    errors.push(...read.errors);
    extra = read.list ?? [];
  }
  let scope = null;
  if ("scope_paths" in data) {
    if (mode !== "custom") {
      errors.push("scope_paths applies to the custom mode only");
    } else {
      const read = modePathList(data.scope_paths, "scope_paths", { scope: true });
      errors.push(...read.errors);
      scope = read.list ?? null;
      if (read.list?.length === 0) errors.push("scope_paths must name at least one path");
    }
  } else if (mode === "custom") {
    errors.push("the custom mode needs scope_paths");
  }
  if ("can_push_workflows" in data && typeof data.can_push_workflows !== "boolean") {
    errors.push("can_push_workflows must be true or false");
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    source: "file",
    policy: modeBuildPolicy({
      mode,
      extra,
      scope,
      canPushWorkflows: data.can_push_workflows === true,
    }),
  };
}

function modeBuildPolicy({
  mode = DEFAULT_MODE,
  extra = [],
  scope = null,
  canPushWorkflows = false,
}) {
  const extraSensitive = [...new Set(extra)];
  return {
    mode,
    approvalRequiredPaths: [...SENSITIVE_PATHS, ...extraSensitive],
    extraSensitive,
    scopePaths: scope,
    canPushWorkflows,
    // What a grant is bound to besides the plan: a grant made under one policy is no grant under another.
    identity: JSON.stringify([mode, [...extraSensitive].sort(), [...(scope ?? [])].sort()]),
  };
}

const modePrefixOf = (glob) => {
  const segments = modeStripDot(glob).split("/");
  const at = segments.findIndex((s) => /[*?]/.test(s));
  return at === -1 ? segments : segments.slice(0, at);
};

/**
 * Whether every path the Allowed glob names lies inside the custom scope. Containment is read
 * from the fixed part of the glob, so a wildcard that may name a path outside is outside.
 * @param {string} glob
 * @param {readonly string[]} scopePaths
 */
export function withinScope(glob, scopePaths) {
  const prefix = modePrefixOf(glob);
  return scopePaths.some((scope) => {
    const root = modeStripDot(scope);
    if (root === "**") return true;
    const base = root.replace(/\/\*\*$/, "").split("/");
    if (base.length > prefix.length) return false;
    // The wildcard sits below the scope's own path, which then names a folder.
    return base.every((segment, i) => foldName(segment) === foldName(prefix[i]));
  });
}

const OUTCOMES = ["complete", "partial", "blocked", "failed"];
const EVIDENCE_STATUSES = ["verified", "partial", "pending", "unavailable", "inapplicable"];
const RESULT_KEYS = [
  "version",
  "outcome",
  "title",
  "why",
  "summary",
  "changes",
  "evidence",
  "decisions",
  "tests",
  "risk",
  "outstanding",
  "diagnostic",
];
const isText = (v) => typeof v === "string" && v.trim() !== "";
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const onlyKeys = (value, allowed) => Object.keys(value).every((k) => allowed.includes(k));

/**
 * Why `value` is no Stage result, or null when it is one: the same two shapes
 * as cli/src/stage/result.mjs, which a workflow cannot import here because
 * this file is staged alone. scripts/stage-result.static.test.mjs holds the
 * two equal over scripts/fixtures/stage-result/.
 */
function resultProblem(value) {
  if (!isObject(value)) return "the result is not one object";
  if (!("version" in value)) {
    const legacy =
      Object.keys(value).sort().join(",") === "body,title" &&
      isText(value.title) &&
      isText(value.body);
    return legacy ? null : "the result is not one object with a title and a body";
  }
  if (!onlyKeys(value, RESULT_KEYS)) return "the result has a key it does not define";
  if (value.version !== 1) return "the result's version is not one this publisher knows";
  if (!OUTCOMES.includes(value.outcome)) return "the result's outcome is not known";
  if (!isText(value.title)) return "the result's title is not text";
  for (const key of ["why", "summary", "changes", "decisions", "tests", "risk", "diagnostic"]) {
    if (key in value && !isText(value[key])) return `the result's ${key} is not text`;
  }
  if ("outstanding" in value) {
    const list = value.outstanding;
    if (!Array.isArray(list) || list.length === 0 || list.length > 20 || !list.every(isText)) {
      return "the result's outstanding list is not one to 20 items of text";
    }
  }
  if ("evidence" in value) {
    const e = value.evidence;
    if (!isObject(e) || !onlyKeys(e, ["status", "before", "after", "reason"])) {
      return "the result's evidence is not a known object";
    }
    if (!EVIDENCE_STATUSES.includes(e.status)) return "the result's evidence status is not known";
    for (const key of ["before", "after", "reason"]) {
      if (key in e && !isText(e[key])) return `the result's evidence ${key} is not text`;
    }
    if (["verified", "partial"].includes(e.status) && !(isText(e.before) && isText(e.after))) {
      return "the result's evidence needs a before and an after";
    }
    if (["pending", "unavailable", "inapplicable"].includes(e.status) && !isText(e.reason)) {
      return "the result's evidence needs a reason";
    }
  }
  if (value.outcome === "complete" && !isText(value.changes)) return "complete work has no changes";
  if (["partial", "blocked"].includes(value.outcome) && !("outstanding" in value)) {
    return "the result does not say what is outstanding";
  }
  if (value.outcome === "failed" && !isText(value.diagnostic))
    return "failed work has no diagnostic";
  return null;
}

/** Why `data` is no implement result, or null when it is one. */
export function invalidResult(data) {
  if (data.length > MAX_RESULT_BYTES) return "the result is over the size cap";
  let value;
  try {
    value = JSON.parse(data.toString("utf8"));
  } catch {
    return "the result is not JSON";
  }
  return resultProblem(value);
}

function readResult(file) {
  let data;
  try {
    if (statSync(file).size > MAX_RESULT_BYTES) throw new Error("the result is over the size cap");
    data = readFileSync(file);
  } catch (e) {
    throw new Error(e.code ? "there is no result file" : e.message);
  }
  const why = invalidResult(data);
  if (why !== null) throw new Error(why);
  return JSON.parse(data.toString("utf8"));
}

/**
 * The agent's text made inert on GitHub: no mention notifies, no issue
 * reference or closing keyword links or closes anything, no image or HTML tag
 * renders, and no HTML comment can pass for one of the kit's markers.
 */
export function neutralise(text) {
  const gap = "​";
  return (
    String(text)
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
      // An entity would spell any of the characters below.
      .replace(/&(?=#|commat;|num;)/gi, "&amp;")
      .replace(/@(?=[A-Za-z0-9])/g, `@${gap}`)
      .replace(/#(?=[0-9])/g, `#${gap}`)
      .replace(/\b(GH-)(?=[0-9])/gi, `$1${gap}`)
      .replace(/\/(issues|pull|discussions)\/(?=[0-9])/gi, `/$1/${gap}`)
      .replace(/<!--/g, "&lt;!--")
      // GitHub fetches an image's URL for whoever views the page.
      .replace(/!(?=\[)/g, `!${gap}`)
      // A tag would close the quote the body sits in, or fold away what follows.
      .replace(/<(?=[A-Za-z/!?])/g, `<${gap}`)
  );
}

// A copy of cli/src/plan/replan.mjs, because a workflow stages this file alone;
// scripts/replan.static.test.mjs holds the copies equal over scripts/fixtures/replan/.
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

function git(args, env) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  }).trim();
}

/**
 * `token` (GH_TOKEN by default: the job token, or the App's) as git's authentication for
 * one command's environment alone, never in the URL or `.git/config`. Every runtime publish
 * script takes it from here; scripts/runtime-token-env.static.test.mjs holds the CLI's two copies equal.
 */
export function tokenEnv(token = process.env.GH_TOKEN, env = process.env) {
  if (!token) return {};
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${env.GITHUB_SERVER_URL}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
  };
}

function checkBranch(branch, base) {
  let valid = /^[a-zA-Z0-9@_][a-zA-Z0-9/_.#+,@()-]*$/.test(branch ?? "");
  try {
    git(["check-ref-format", "--branch", branch]);
  } catch {
    valid = false;
  }
  if (!valid) throw new Error("the branch name is not valid");
  if (branch === base) throw new Error("the branch name is the base branch's");
}

function output(values) {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
}

const WIDER_PATHS_TITLE = /^\s*wider-paths:/i;
const WIDER_PATHS_BLOCK = /^```agent-kit-wider-paths[ \t]*\n([\s\S]*?)\n```[ \t]*$/gm;
const MAX_REQUEST_PATHS = 20;

const safeGlob = (p) =>
  typeof p === "string" &&
  p.length > 0 &&
  p.length <= 200 &&
  !p.startsWith("/") &&
  // eslint-disable-next-line no-control-regex
  !/[\\`\u0000-\u001f\u007f]/.test(p) &&
  p.split("/").every((segment) => segment !== ".." && segment !== ".");

/**
 * The implementer's request for more paths, as the Factory's builder makes it
 * (cli/src/factory/build/notes.mjs): a title that starts `wider-paths:` and one
 * fenced `agent-kit-wider-paths` block of JSON. Null when the result is no
 * request; `{ error }` when it claims to be one and cannot be read.
 */
export function widerPathsRequest(value) {
  if (!WIDER_PATHS_TITLE.test(String(value?.title ?? ""))) return null;
  const blocks = [...String(value.body ?? "").matchAll(WIDER_PATHS_BLOCK)];
  if (blocks.length !== 1) return { error: "it needs exactly one agent-kit-wider-paths block" };
  let data;
  try {
    data = JSON.parse(blocks[0][1]);
  } catch {
    return { error: "its block is not JSON" };
  }
  const keys = isObject(data) ? Object.keys(data).sort().join(",") : "";
  if (keys !== "paths,reason") return { error: "its block is one object of paths and reason" };
  if (
    !Array.isArray(data.paths) ||
    data.paths.length === 0 ||
    data.paths.length > MAX_REQUEST_PATHS ||
    !data.paths.every(safeGlob)
  ) {
    return { error: `its paths are one to ${MAX_REQUEST_PATHS} safe relative paths` };
  }
  if (!isText(data.reason)) return { error: "its reason is empty" };
  return { paths: [...new Set(data.paths)] };
}

const slugOf = () => process.env.GITHUB_REPOSITORY ?? "";

/** The branch's head on origin, or null when it is not there. */
function remoteHead(ref) {
  const line = git(["ls-remote", "origin", ref], tokenEnv()).split("\n")[0] ?? "";
  const [sha, name] = line.split("\t");
  return name === ref && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/**
 * The plan revisions made so far for the issue: the latest `**Plan <n>` summary of the trusted
 * author, less the first plan. Undefined when it cannot be read, which reads as a limit reached.
 */
function planRevisions(issue) {
  const author = process.env.TRUSTED_PLAN_AUTHOR;
  if (!/^[1-9][0-9]*$/.test(issue ?? "") || !author) return undefined;
  try {
    const comments = api(`repos/${slugOf()}/issues/${issue}/comments?per_page=100`, {
      paginate: true,
      token: process.env.JOB_TOKEN,
    });
    if (!Array.isArray(comments)) return undefined;
    const numbers = comments
      .filter((c) => c?.user?.login === author)
      .map((c) => /^(?:<!--[^\n]*?-->)?\*\*Plan (\d+)(?: ·|\*\*)/m.exec(String(c.body ?? ""))?.[1])
      .filter(Boolean)
      .map(Number);
    return numbers.length === 0 ? undefined : Math.max(...numbers) - 1;
  } catch {
    return undefined;
  }
}

/**
 * Why `paths` may not be published under the policy of the trusted base, or null. Every mode
 * refuses secrets, `.git` and what runs on checkout. A sensitive path is refused in restricted
 * mode, and otherwise needs a grant for this plan revision and scope (`granted`, set by the
 * trusted approval step before the agent ran), a path inside the custom scope, and, for a
 * workflow file, a token that can push one.
 * @param {{ paths: string[], policy: object, granted?: boolean, token?: string, factory?: boolean, match?: (glob: string, path: string) => boolean }} input
 */
export function scopeRefusal({
  paths,
  policy,
  granted = false,
  token = "job",
  factory = false,
  match,
}) {
  const shown = (path) =>
    String(path)
      .replace(/[^\w./-]/g, "?")
      .slice(0, 80);
  const listed = (list) => `${list.length} path(s), such as ${shown(list[0])}`;
  const classes = new Map(paths.map((path) => [path, classifyPath(path, policy, match)]));
  const named = (kind) => paths.filter((path) => classes.get(path) === kind);
  if (named("unsafe").length) return `the round names a path that is unsafe to check out`;
  if (named("refused").length) {
    return `no scope grants ${listed(named("refused"))}: secrets, .git and what runs on checkout stay refused in every mode`;
  }
  if (policy.mode === "custom") {
    const outside = paths.filter((path) => !withinScope(path, policy.scopePaths ?? []));
    if (outside.length) return `the custom scope does not cover ${listed(outside)}`;
  }
  const sensitive = named("sensitive");
  if (sensitive.length === 0) return null;
  if (policy.mode === "restricted") {
    return `restricted mode cannot publish ${listed(sensitive)}: a maintainer sets supervised or custom mode in the default branch's policy file`;
  }
  if (factory) {
    return `a Factory build does not carry a grant to publication, so ${listed(sensitive)} cannot be published from it`;
  }
  if (granted !== true) {
    return `${listed(sensitive)} needs a grant for this plan revision and scope, and none stands`;
  }
  const workflows = sensitive.filter(isWorkflowFile);
  if (workflows.length && (token !== "app" || policy.canPushWorkflows !== true)) {
    return `the platform cannot publish workflow changes (${listed(workflows)}): the publishing token needs the App's workflows permission, which the policy file's can_push_workflows declares`;
  }
  return null;
}

/** The trusted base's policy file as the workflow wrote it out; a file that is not there is restricted mode. */
function readPolicy(file) {
  let text = null;
  if (file !== undefined) {
    try {
      text = readFileSync(file, "utf8");
    } catch (e) {
      if (e.code !== "ENOENT") throw new Error("the implementation policy could not be read");
    }
  }
  const read = resolvePolicy(text);
  if (!read.ok) throw new Error(`the implementation policy is refused: ${read.errors.join("; ")}`);
  return read.policy;
}

/** What a publication is held to: the base's policy, whether a grant stands, the token and the path. */
async function scopeContext({ policyFile, granted, token, factory }) {
  const policy = readPolicy(policyFile);
  const ctx = {
    policy,
    granted: granted === "true",
    token: token === "app" ? "app" : "job",
    factory: factory === "true",
  };
  if (policy.extraSensitive.length) ctx.match = (await import("./allowed-paths.mjs")).covers;
  return ctx;
}

/** The bundle, validated: its commits, their scope and, when asked, every commit's Allowed paths. */
async function receive({ bundle, baseSha, allowedPaths, scope }) {
  const stat = statSync(bundle, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_BUNDLE_BYTES) {
    throw new Error("there is no bundle file within the size cap");
  }
  try {
    const round = receiveRound({
      cwd: process.cwd(),
      bundle,
      start: baseSha,
      extraProtected: [LOCAL_ACTIONS],
      // Each path the classifier names is judged by `scopeRefusal` just below, with a reason a person can
      // act on; a path it calls ordinary stays under the protected-path refusal of the round's intake.
      permit: (path) =>
        ["sensitive", "refused"].includes(classifyPath(path, scope.policy, scope.match)),
    });
    const refusal = scopeRefusal({ paths: round.commits.flatMap((c) => c.paths), ...scope });
    if (refusal) throw new Error(refusal);
    // Every commit's paths, so a path an earlier commit changed and a later one
    // put back is still checked. A forbidden file fails whatever a wildcard covers.
    if (allowedPaths !== undefined) {
      // Loaded here: a job that stages this file without the check never needs it.
      const { checkAllowedPaths } = await import("./allowed-paths.mjs");
      const allowed = readFileSync(allowedPaths, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      if (allowed.length === 0) throw new Error("the plan names no Allowed paths");
      const verdict = checkAllowedPaths({
        allowedPaths: allowed,
        changedPaths: round.commits.flatMap((c) => c.paths),
      });
      if (!verdict.ok) {
        throw new Error(
          `the round changes ${verdict.outside.length} path(s) outside the plan's Allowed paths`,
        );
      }
    }
    return round;
  } catch (e) {
    // git's own error output can quote the bundle; the script's reasons do not.
    const why = e.stderr === undefined ? e.message : "git refused the bundle";
    throw new Error(`the bundle failed validation: ${why}`);
  }
}

/**
 * An implementer that asked for more paths than the plan allows has stopped before the edit:
 * nothing goes to the branch. Work that already passed every check is kept on a checkpoint
 * branch (never work that failed one, and none when the pull request's own branch is reused),
 * and the run says whether a person may re-run planning within the budget or is asked. It
 * always ends the job, so no later job runs.
 */
async function stopForScope({
  request,
  bundle,
  baseSha,
  allowedPaths,
  issue,
  limit,
  branch,
  scope,
}) {
  if (request.error) throw new Error(`the wider-paths request is not readable: ${request.error}`);
  if (allowedPaths === undefined) {
    throw new Error("the plan names no Allowed paths to compare the request with");
  }
  if (!/^[1-9][0-9]*$/.test(issue ?? "")) {
    throw new Error("the issue the checkpoint is kept for is not named");
  }
  const { covers, checkAllowedPaths } = await import("./allowed-paths.mjs");
  const allowed = readFileSync(allowedPaths, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  // A request names globs, which `classifyPath` reads as literal paths: a wildcard reaches
  // every folder it could stand for, so one that could stand for a sensitive folder asks too.
  const reachesSensitive = (glob) => {
    const folders = SENSITIVE_PATHS.map((g) => g.replace(/\/\*\*$/, "").toLowerCase());
    const segments = glob.toLowerCase().split("/");
    const at = segments.findIndex((s) => /[*?[{]/.test(s));
    if (at === -1) return false;
    const before = segments.slice(0, at).join("/");
    return folders.some((f) => before === "" || f === before || f.startsWith(`${before}/`));
  };
  const sensitive = (path) =>
    classifyPath(path, scope.policy, scope.match) !== "ordinary" || reachesSensitive(path);
  const decision = decideScopeStop({
    requested: request.paths,
    isAllowed: (path) => allowed.some((glob) => covers(glob, path)),
    isForbidden: (path) => !checkAllowedPaths({ allowedPaths: ["**"], changedPaths: [path] }).ok,
    revisions: planRevisions(issue),
    limit: replanLimit(limit === undefined ? undefined : Number(limit)),
    // Judged by the revised plan's own eligibility and risk check before anything resumes.
    deferRisk: true,
    approvalNeeded: request.paths.some(sensitive),
  });
  if (!decision.stop) throw new Error("the request names only paths the plan already allows");
  let kept = "";
  let keptNote = "no checkpoint was kept";
  // Every later run starts from the open pull request's head and never reads a checkpoint, so
  // work kept beside it would only go stale.
  if (remoteHead(`refs/heads/${branch}`) !== null) {
    keptNote = "no checkpoint was kept: the pull request's own branch is reused";
  } else if (existsSync(bundle)) {
    try {
      const round = await receive({ bundle, baseSha, allowedPaths, scope });
      const ref = checkpointRef(issue);
      // A branch, so anyone who can read the repository sees it: replaced only when it still holds what was read.
      const held = remoteHead(ref);
      git(
        [
          "push",
          "--quiet",
          `--force-with-lease=${ref}:${held ?? ""}`,
          "origin",
          `${round.tip}:${ref}`,
        ],
        tokenEnv(),
      );
      kept = round.tip;
      keptNote = "the validated work is kept as a checkpoint";
    } catch {
      keptNote = "no checkpoint was kept: the work did not pass the checks";
    }
  }
  output({ stopped: "scope-request", replan: decision.action, checkpoint: kept });
  const next =
    decision.action === "replan"
      ? "a person may re-run planning within its revision budget"
      : decision.action === "refuse"
        ? "a path it asked for can never be allowed"
        : `a person is asked (${decision.reasons.length} reason(s))`;
  throw new Error(
    `Nothing was pushed: the implementer asked for ${request.paths.length} path(s) outside the plan; ${next}; ${keptNote}`,
  );
}

/**
 * The saved work a new branch starts on, read again: the commits between the base branch and
 * the commit the run started on, which a run that restored a checkpoint inherits and the bundle
 * does not carry. They face the checks the bundle's commits do, against the plan as it is now.
 */
async function checkInherited({ baseSha, baseBranch, allowedPaths, scope }) {
  let paths;
  try {
    const shas = git(["rev-list", "--reverse", `refs/remotes/origin/${baseBranch}..${baseSha}`])
      .split("\n")
      .filter(Boolean);
    paths = shas.flatMap((sha) =>
      git(["diff-tree", "-r", "-z", "--no-renames", "--no-commit-id", "--name-only", "--root", sha])
        .split("\0")
        .filter(Boolean),
    );
  } catch {
    throw new Error("the saved work this run started on could not be read");
  }
  if (paths.length === 0) return;
  // The saved work met the same policy and grant when it was kept, but a grant may have lapsed since.
  const refusal = scopeRefusal({ paths, ...scope });
  if (refusal)
    throw new Error(`the saved work this run started on cannot be published: ${refusal}`);
  if (allowedPaths !== undefined) {
    const { checkAllowedPaths } = await import("./allowed-paths.mjs");
    const allowed = readFileSync(allowedPaths, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (!checkAllowedPaths({ allowedPaths: allowed, changedPaths: paths }).ok) {
      throw new Error(
        "the saved work this run started on changes a path the plan does not allow: restart from the plan",
      );
    }
  }
}

async function push({
  bundle,
  result,
  baseSha,
  branch,
  baseBranch,
  allowedPaths,
  issue,
  replanLimit: limit,
  ...scopeOptions
}) {
  const parsed = readResult(result);
  checkBranch(branch, baseBranch);
  // Read before anything is fetched: a policy that cannot be trusted publishes nothing.
  const scope = await scopeContext(scopeOptions);
  const request = widerPathsRequest(parsed);
  if (request) {
    await stopForScope({ request, bundle, baseSha, allowedPaths, issue, limit, branch, scope });
  }
  const round = await receive({ bundle, baseSha, allowedPaths, scope });
  const ref = `refs/heads/${branch}`;
  const head = remoteHead(ref);
  if (head === null) {
    await checkInherited({ baseSha, baseBranch, allowedPaths, scope });
    // An empty expected value: the push creates the branch or does nothing.
    git(
      ["push", "--quiet", `--force-with-lease=${ref}:`, "origin", `${round.tip}:${ref}`],
      tokenEnv(),
    );
  } else {
    // A branch an earlier Attempt pushed. The bundle sits on the head this run started from, so
    // the push adds to it; a head that moved is a person's push, and a plain push never forces.
    if (head !== baseSha) {
      throw new Error("the branch moved after this run started: a push of a person's is kept");
    }
    git(["push", "--quiet", "origin", `${round.tip}:${ref}`], tokenEnv());
  }
  console.log(`Pushed ${round.commits.length} commit(s), tip ${round.tip}.`);
  dropCheckpoint(issue);
  output({ branch, sha: round.tip });
}

/** The work is on the branch now, so a checkpoint left behind would be built again after the pull request closes. */
function dropCheckpoint(issue) {
  if (!/^[1-9][0-9]*$/.test(issue ?? "")) return;
  const ref = checkpointRef(issue);
  const held = remoteHead(ref);
  if (held === null || held === undefined) return;
  try {
    git(["push", "--quiet", `--force-with-lease=${ref}:${held}`, "origin", `:${ref}`], tokenEnv());
  } catch {
    console.warn(`The checkpoint ${ref} could not be removed: a person deletes it.`);
  }
}

/** `gh api`, with a JSON request body on stdin, on `token` or else GH_TOKEN. */
function api(path, { method, input, paginate, token } = {}) {
  const args = [
    "api",
    ...(method ? ["-X", method] : []),
    ...(paginate ? ["--paginate", "--slurp"] : []),
    path,
  ];
  const options = { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 };
  if (token) options.env = { ...process.env, GH_TOKEN: token };
  if (input) {
    args.push("--input", "-");
    options.input = JSON.stringify(input);
  }
  const data = JSON.parse(execFileSync("gh", args, options) || "null");
  return paginate && Array.isArray(data) ? data.flat() : data;
}

/**
 * Opens the pull request through the runner. Throws with what it said. It
 * writes `number` and `url` to GITHUB_OUTPUT itself.
 */
function openThroughRunner({ slug, baseBranch, branch, sha, issue, result, verified }) {
  if (!existsSync(RUNNER)) {
    throw new Error(
      "Missing kit files: .github/agent-factory/ is not on the default branch; copy it from the same tag as the workflow.",
    );
  }
  let mergeBase;
  try {
    mergeBase = git(["merge-base", `refs/remotes/origin/${baseBranch}`, sha]);
  } catch (e) {
    throw new Error(`git merge-base failed (the checkout needs full history). ${e.stderr}`);
  }
  const run = spawnSync(
    process.execPath,
    [
      RUNNER,
      "open-pr",
      "--draft",
      `--repo=${slug}`,
      `--base=${baseBranch}`,
      `--head=${branch}`,
      `--merge-base=${mergeBase}`,
      // The runner renders the title and body from the result: the agent's text is only ever quoted there.
      `--result-file=${result}`,
      `--issue=${issue}`,
      "--source=normal",
      `--verified=${verified}`,
    ],
    {
      encoding: "utf8",
      // The Consumer's own GitHub App, when it has one: this process alone.
      env: { ...process.env, GH_TOKEN: process.env.APP_TOKEN || process.env.GH_TOKEN },
    },
  );
  if (run.status !== 0) {
    // Its first line is the runner's own reason; what gh said follows, and
    // goes to the issue comment alone.
    const said = run.stderr || String(run.error ?? "the runner failed");
    console.error(said.split("\n")[0]);
    throw new Error(said);
  }
  process.stdout.write(run.stdout);
}

/** The open pull request that already carries the issue, by the kit's own link text. */
function activePullRequest({ slug, issue }) {
  const raw = api(`repos/${slug}/pulls?state=open&per_page=100`, { paginate: true });
  const open = Array.isArray(raw) ? raw : [];
  const pulls = open.map((p) => ({
    number: p.number,
    headRef: p.head?.ref ?? "",
    headSha: p.head?.sha ?? "",
    headRepo: p.head?.repo?.full_name ?? "",
    author: p.user?.login ?? "",
    body: p.body ?? "",
  }));
  // Only the logins the kit publishes as: another bot's pull request is never the kit's.
  const kit = (process.env.KIT_BOTS ?? "github-actions[bot]").split(",").filter(Boolean);
  const owners = open.filter((p) => kit.includes(p.user?.login)).map((p) => p.user.login);
  const found = findActiveBranch({ repo: slug, issue, owners, pulls });
  const url = open.find((p) => p.number === found.number)?.html_url;
  return { status: found.status, number: found.number, url };
}

function openPr({ issue, baseBranch, branch, sha, result, verified }) {
  if (!/^[1-9][0-9]*$/.test(issue ?? "")) throw new Error("the issue number is not valid");
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error("--sha must be a full sha");
  if (!["passed", "none"].includes(verified)) throw new Error("--verified is passed or none");
  checkBranch(branch, baseBranch);
  readResult(result);
  const slug = process.env.GITHUB_REPOSITORY;
  const encoded = branch.split("/").map(encodeURIComponent).join("/");
  if (api(`repos/${slug}/git/ref/heads/${encoded}`).object.sha !== sha) {
    throw new Error("the branch moved after it was verified");
  }
  // The runner would write its text over an open one, and a re-run of this job
  // must not undo what a person changed since.
  const head = encodeURIComponent(`${slug.split("/")[0]}:${branch}`);
  const [existing] = api(`repos/${slug}/pulls?state=open&head=${head}`);
  if (existing) {
    console.log(`A pull request is already open for the branch: ${existing.html_url}`);
    output({ number: existing.number, url: existing.html_url });
    return;
  }
  // One pull request per issue: another branch's open pull request for it, from an earlier or
  // a simultaneous run, is the issue's pull request, and this run opens no second one.
  const found = activePullRequest({ slug, issue });
  if (found.status !== "none") {
    console.log(
      `::notice title=One pull request per issue::An open pull request already carries issue #${issue}, so none opens for ${branch}.`,
    );
    if (found.status === "reuse") output({ number: found.number, url: found.url });
    return;
  }
  try {
    openThroughRunner({ slug, baseBranch, branch, sha, issue, result, verified });
  } catch (e) {
    const compare = `${process.env.GITHUB_SERVER_URL}/${slug}/compare/${encodeURIComponent(baseBranch)}...${encoded}?expand=1`;
    const error = neutralise(String(e.stderr || e.message))
      .replace(/```/g, "'''")
      .slice(0, 2000);
    api(`repos/${slug}/issues/${issue}/comments`, {
      method: "POST",
      input: {
        body: `Agent-kit could not open the draft pull request.\n\nExact error:\n\n\`\`\`\n${error}\n\`\`\`\n\nCompare link: ${compare}\n`,
      },
    });
    throw new Error("the draft pull request could not be opened");
  }
}

/** `--name value` pairs, as camelCase keys. */
function options(args) {
  const found = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!args[i].startsWith("--") || args[i + 1] === undefined) {
      throw new Error("options come as --name value pairs");
    }
    found[args[i].slice(2).replace(/-(.)/g, (_, c) => c.toUpperCase())] = args[i + 1];
  }
  return found;
}

async function main([command, ...args]) {
  const commands = { push, "open-pr": openPr };
  if (!Object.hasOwn(commands, command)) throw new Error("expected push or open-pr");
  await commands[command](options(args));
}

// By the real path: Node names this module by it, and a temp copy may be
// reached through a link.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    const done = process.argv[2] === "push" ? "Nothing was pushed" : "No pull request was opened";
    console.error(
      `::error title=Implement publish refused::${done}: ${String(e.message).split("\n")[0]}.`,
    );
    process.exitCode = 1;
  }
}
