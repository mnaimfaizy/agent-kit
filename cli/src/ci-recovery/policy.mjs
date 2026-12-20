// Reads and resolves a Consumer's CI recovery policy. Pure: it is handed file text
// and variables, and reads and writes nothing itself.
// See ADR 0072.

import { pathMatchesGlob } from "../factory/plan/risk.mjs";
import { isMapping, parseYamlSubset } from "../yaml-subset.mjs";

export const CI_RECOVERY_POLICY_PATH = "ci-recovery.config.yml";
export const CI_RECOVERY_POLICY_VERSION = 1;

export const PULL_REQUEST_MODES = ["notify", "suggest", "repair"];
export const BRANCH_MODES = ["issue", "diagnose", "suggest", "draft-pr"];
export const FORK_MODES = ["off", "suggest"];
export const RECOVERY_EVIDENCE_ACCESS = ["metadata", "excerpts"];
export const PRESET_NAMES = ["monitor", "assisted", "supervised", "autonomous"];

export const MONITORING_VARIABLE = "AGENT_KIT_CI_MONITORING_ENABLED";
export const RECOVERY_VARIABLE = "AGENT_KIT_CI_RECOVERY_ENABLED";

export const DEFAULT_MAX_FILES = 5;
export const DEFAULT_MAX_LINES = 150;

export const MANDATORY_PROTECTED_PATHS = Object.freeze([
  ".github/workflows/**",
  ".github/actions/**",
  "**/AGENTS.md",
  "**/CLAUDE.md",
  ".agents/**",
  ".claude/**",
  ".git/**",
  CI_RECOVERY_POLICY_PATH,
]);

const PRESET_MODES = {
  monitor: { pull_requests: "notify", default_branch: "issue" },
  assisted: { pull_requests: "suggest", default_branch: "diagnose" },
  supervised: { pull_requests: "repair", default_branch: "suggest" },
  autonomous: { pull_requests: "repair", default_branch: "draft-pr" },
};

const TOP_KEYS = [
  "version",
  "workflows",
  "branches",
  "pull_requests",
  "default_branch",
  "jobs",
  "evidence",
  "restrictions",
];
const ladderRank = (ladder, mode) => ladder.indexOf(mode);
const lowest = (ladder, modes) =>
  modes.reduce((a, b) => (ladderRank(ladder, b) < ladderRank(ladder, a) ? b : a));

function stringList(value, what, problems, { required = false } = {}) {
  if (value === undefined || value === null || value === "[]") {
    if (required) problems.push(`${what} must list at least one entry`);
    return [];
  }
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && v !== "")) {
    problems.push(`${what} must be a list of strings, one "- " item a line`);
    return [];
  }
  if (required && value.length === 0) problems.push(`${what} must list at least one entry`);
  return value;
}

function oneOf(value, ladder, what, fallback, problems) {
  if (value === undefined) return fallback;
  if (!ladder.includes(value)) {
    problems.push(`${what} must be one of ${ladder.join(", ")}`);
    return fallback;
  }
  return value;
}

function mapping(value, what, keys, problems) {
  if (value === undefined) return {};
  if (!isMapping(value)) {
    problems.push(`${what} must be a mapping`);
    return {};
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) problems.push(`${what}.${key} is not a known key`);
  }
  return value;
}

function positiveInt(value, what, fallback, problems) {
  if (value === undefined) return fallback;
  if (!/^[1-9][0-9]*$/.test(String(value))) {
    problems.push(`${what} must be a positive whole number`);
    return fallback;
  }
  return Number(value);
}

function flag(value, what, fallback, problems) {
  if (value === undefined) return fallback;
  if (value !== "true" && value !== "false") {
    problems.push(`${what} must be true or false`);
    return fallback;
  }
  return value === "true";
}

const hasGlobCharacter = (s) => /[*?]/.test(s);
const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

function parseBranches(raw, problems) {
  const branches = mapping(raw, "branches", ["default", "additional"], problems);
  let primary = null;
  if (branches.default !== undefined) {
    if (
      typeof branches.default !== "string" ||
      !BRANCH_NAME.test(branches.default) ||
      hasGlobCharacter(branches.default)
    ) {
      problems.push("branches.default must be one plain branch name");
    } else primary = branches.default;
  }
  const additional = [];
  const list = branches.additional;
  if (list !== undefined && list !== null && list !== "[]") {
    if (!Array.isArray(list)) problems.push("branches.additional must be a list of mappings");
    else {
      list.forEach((entry, i) => {
        const where = `branches.additional[${i}]`;
        const e = mapping(entry, where, ["pattern", "mode"], problems);
        if (typeof e.pattern !== "string" || !BRANCH_NAME.test(e.pattern.replace(/[*?]/g, "x"))) {
          problems.push(`${where}.pattern must be a branch name or glob`);
          return;
        }
        additional.push({
          pattern: e.pattern,
          mode: oneOf(e.mode, BRANCH_MODES, `${where}.mode`, "issue", problems),
        });
      });
    }
  }
  return { default: primary, additional };
}

function parseJobs(raw, problems) {
  if (raw === undefined || raw === null || raw === "[]") return [];
  if (!Array.isArray(raw)) {
    problems.push("jobs must be a list of mappings");
    return [];
  }
  const jobs = [];
  raw.forEach((entry, i) => {
    const where = `jobs[${i}]`;
    const e = mapping(entry, where, ["name", "retry", "recover"], problems);
    if (typeof e.name !== "string" || e.name === "") {
      problems.push(`${where}.name must be a non-empty string`);
      return;
    }
    jobs.push({
      name: e.name,
      retry: flag(e.retry, `${where}.retry`, false, problems),
      recover: flag(e.recover, `${where}.recover`, true, problems),
    });
  });
  return jobs;
}

/**
 * Read one policy file's text. Anything unreadable leaves no policy: the
 * caller gets the reasons, never a half-read file.
 * @param {string | null} text
 * @returns {{ status: "absent" | "invalid" | "incompatible" | "valid", problems: string[], policy: object | null }}
 */
export function parsePolicy(text) {
  if (text === null || text === undefined) return { status: "absent", problems: [], policy: null };
  const syntax = [];
  let data;
  try {
    data = parseYamlSubset(text, { problems: syntax });
  } catch (error) {
    return {
      status: "invalid",
      problems: [`${CI_RECOVERY_POLICY_PATH}: ${error.message}`],
      policy: null,
    };
  }
  if (syntax.length) return { status: "invalid", problems: syntax, policy: null };
  if (!isMapping(data) || Object.keys(data).length === 0) {
    return { status: "invalid", problems: ["the file holds no mapping"], policy: null };
  }
  if (data.version !== String(CI_RECOVERY_POLICY_VERSION)) {
    const looksVersion = /^[0-9]+$/.test(String(data.version));
    return {
      status: looksVersion ? "incompatible" : "invalid",
      problems: [
        `version must be ${CI_RECOVERY_POLICY_VERSION}, not ${JSON.stringify(data.version ?? null)}`,
      ],
      policy: null,
    };
  }
  const problems = [];
  for (const key of Object.keys(data)) {
    if (!TOP_KEYS.includes(key)) problems.push(`${key} is not a known key`);
  }
  const pr = mapping(data.pull_requests, "pull_requests", ["mode", "forks"], problems);
  const db = mapping(data.default_branch, "default_branch", ["mode"], problems);
  const ev = mapping(data.evidence, "evidence", ["access"], problems);
  const rs = mapping(
    data.restrictions,
    "restrictions",
    ["protected_paths", "max_files", "max_lines"],
    problems,
  );
  const policy = {
    version: CI_RECOVERY_POLICY_VERSION,
    workflows: stringList(data.workflows, "workflows", problems, { required: true }),
    branches: parseBranches(data.branches, problems),
    pull_requests: {
      mode: oneOf(pr.mode, PULL_REQUEST_MODES, "pull_requests.mode", "notify", problems),
      forks: oneOf(pr.forks, FORK_MODES, "pull_requests.forks", "off", problems),
    },
    default_branch: {
      mode: oneOf(db.mode, BRANCH_MODES, "default_branch.mode", "issue", problems),
    },
    jobs: parseJobs(data.jobs, problems),
    evidence: {
      access: oneOf(ev.access, RECOVERY_EVIDENCE_ACCESS, "evidence.access", "metadata", problems),
    },
    restrictions: {
      protectedPaths: stringList(rs.protected_paths, "restrictions.protected_paths", problems),
      maxFiles: positiveInt(rs.max_files, "restrictions.max_files", DEFAULT_MAX_FILES, problems),
      maxLines: positiveInt(rs.max_lines, "restrictions.max_lines", DEFAULT_MAX_LINES, problems),
    },
  };
  if (problems.length) return { status: "invalid", problems, policy: null };
  return { status: "valid", problems: [], policy };
}

/**
 * The editable starting policy of a preset, as the mapping a file holds.
 * Enablement is never in it: variables select that.
 */
export function presetPolicy(name, { workflows = ["CI"], defaultBranch = "main" } = {}) {
  const modes = PRESET_MODES[name];
  if (!modes) throw new Error(`preset must be one of ${PRESET_NAMES.join(", ")}`);
  return {
    version: CI_RECOVERY_POLICY_VERSION,
    workflows: [...workflows],
    branches: { default: defaultBranch, additional: [] },
    pull_requests: { mode: modes.pull_requests, forks: "off" },
    default_branch: { mode: modes.default_branch },
    evidence: { access: "metadata" },
  };
}

export function renderPreset(name, options) {
  const p = presetPolicy(name, options);
  return [
    `version: ${p.version}`,
    "workflows:",
    ...p.workflows.map((w) => `  - ${JSON.stringify(w)}`),
    "branches:",
    `  default: ${p.branches.default}`,
    "pull_requests:",
    `  mode: ${p.pull_requests.mode}`,
    `  forks: ${JSON.stringify(p.pull_requests.forks)}`,
    "default_branch:",
    `  mode: ${p.default_branch.mode}`,
    "evidence:",
    `  access: ${p.evidence.access}`,
    "",
  ].join("\n");
}

const enabled = (value) => /^true$/i.test(String(value ?? "").trim());

function widenings(base, head) {
  const out = [];
  const up = (ladder, was, now, what) => {
    if (ladderRank(ladder, now) > ladderRank(ladder, was))
      out.push(`${what} rises from ${was} to ${now}`);
  };
  up(PULL_REQUEST_MODES, base.pull_requests.mode, head.pull_requests.mode, "pull_requests.mode");
  up(FORK_MODES, base.pull_requests.forks, head.pull_requests.forks, "pull_requests.forks");
  up(BRANCH_MODES, base.default_branch.mode, head.default_branch.mode, "default_branch.mode");
  up(RECOVERY_EVIDENCE_ACCESS, base.evidence.access, head.evidence.access, "evidence.access");
  if (head.restrictions.maxFiles > base.restrictions.maxFiles)
    out.push("restrictions.max_files rises");
  if (head.restrictions.maxLines > base.restrictions.maxLines)
    out.push("restrictions.max_lines rises");
  for (const path of base.restrictions.protectedPaths) {
    if (!head.restrictions.protectedPaths.includes(path))
      out.push(`protected path ${path} is dropped`);
  }
  for (const workflow of head.workflows) {
    if (!base.workflows.includes(workflow)) out.push(`workflow ${workflow} is added`);
  }
  if (head.branches.default !== base.branches.default) out.push("branches.default changes");
  for (const entry of head.branches.additional) {
    const was = base.branches.additional.find((e) => e.pattern === entry.pattern);
    if (!was) out.push(`branch ${entry.pattern} is added`);
    else up(BRANCH_MODES, was.mode, entry.mode, `branch ${entry.pattern} mode`);
  }
  for (const entry of base.branches.additional) {
    if (!head.branches.additional.some((e) => e.pattern === entry.pattern)) {
      out.push(`branch ${entry.pattern} rule is dropped`);
    }
  }
  for (const job of head.jobs) {
    const was = base.jobs.find((j) => j.name === job.name);
    if (job.retry && !was?.retry) out.push(`job ${job.name} gains retry`);
    if (was && !was.recover && job.recover) out.push(`job ${job.name} rejoins recovery`);
  }
  for (const job of base.jobs) {
    if (!job.recover && !head.jobs.some((j) => j.name === job.name)) {
      out.push(`job ${job.name} rejoins recovery`);
    }
  }
  return out;
}

/**
 * Harness, model and effort for repair and for diagnosis, each key falling
 * back on its own: the variable, then the repository setting, then unset.
 * @param {Record<string, string | undefined>} env
 * @param {{ harness?: string, model?: string, effort?: string }} [settings]
 */
export function resolveModels(env = {}, settings = {}) {
  const pick = (...candidates) => {
    for (const c of candidates) {
      const v = typeof c === "string" ? c.trim() : "";
      if (v !== "") return v;
    }
    return null;
  };
  const harness = pick(env.AGENT_KIT_CI_RECOVERY_HARNESS, settings.harness);
  const model = pick(env.AGENT_KIT_CI_RECOVERY_MODEL, settings.model);
  const effort = pick(env.AGENT_KIT_CI_RECOVERY_EFFORT, settings.effort);
  return {
    repair: { harness, model, effort },
    diagnosis: {
      harness,
      model: pick(env.AGENT_KIT_CI_RECOVERY_DIAGNOSIS_MODEL, model),
      effort: pick(env.AGENT_KIT_CI_RECOVERY_DIAGNOSIS_EFFORT, effort),
    },
  };
}

/**
 * Resolve policy for one run. Only `base` (the file at the trusted base
 * revision) ever grants authority; `head` (the change under test) is judged,
 * never obeyed.
 * @param {{ base: string | null, head?: string | null, repo: { defaultBranch: string, branches: string[] }, env?: Record<string, string | undefined>, settings?: object }} input
 */
export function resolveRecoveryPolicy({ base, head, repo, env = {}, settings = {} }) {
  const parsed = parsePolicy(base);
  const problems = [...parsed.problems];
  const enablement = {
    monitoring: enabled(env[MONITORING_VARIABLE]),
    recovery: enabled(env[RECOVERY_VARIABLE]),
  };
  let status = parsed.status;
  const policy = parsed.policy;
  let protectedBranches = [repo.defaultBranch];

  if (policy) {
    const primary = policy.branches.default;
    if (primary !== null && !repo.branches.includes(primary)) {
      status = "unresolved";
      problems.push(`branches.default ${primary} is not a branch of the repository`);
    } else if (primary !== null) {
      protectedBranches = [...new Set([primary, repo.defaultBranch])];
    }
    for (const entry of policy.branches.additional) {
      if (!hasGlobCharacter(entry.pattern) && !repo.branches.includes(entry.pattern)) {
        status = "unresolved";
        problems.push(`branches.additional ${entry.pattern} is not a branch of the repository`);
      }
    }
  }

  let proposal = null;
  if (head !== undefined && head !== base) {
    const next = parsePolicy(head);
    proposal = { requiresHuman: true, problems: next.problems, relaxations: [] };
    if (next.policy && policy) proposal.relaxations = widenings(policy, next.policy);
    else if (next.policy)
      proposal.relaxations = ["the trusted base has no valid policy; the change adds one"];
  }

  const usable = status === "valid";
  const reasons = [];
  if (!enablement.recovery) reasons.push(`${RECOVERY_VARIABLE} is not true`);
  if (!usable) reasons.push(`policy is ${status}${problems.length ? `: ${problems[0]}` : ""}`);

  return {
    status,
    problems,
    policy: usable ? policy : null,
    declared: policy,
    branches: {
      protected: protectedBranches,
      additional: usable ? policy.branches.additional : [],
    },
    enablement,
    monitoring: {
      allowed: enablement.monitoring,
      branches: protectedBranches,
      additional: usable ? policy.branches.additional.map((e) => e.pattern) : [],
      workflows: policy ? policy.workflows : null,
    },
    automation: { allowed: reasons.length === 0, reasons },
    proposal,
    models: resolveModels(env, settings),
  };
}

const ACTION_NEEDS = {
  investigate: { pull_request: "suggest", branch: "diagnose" },
  suggest: { pull_request: "suggest", branch: "suggest" },
  "retry-job": { pull_request: "suggest", branch: "diagnose" },
  "repair-code": { pull_request: "repair", branch: "draft-pr" },
};

function branchMode(resolved, name) {
  const { policy } = resolved;
  const modes = [];
  if (resolved.branches.protected.includes(name)) modes.push(policy.default_branch.mode);
  for (const entry of policy.branches.additional) {
    if (pathMatchesGlob(entry.pattern, name)) modes.push(entry.mode);
  }
  return modes.length ? lowest(BRANCH_MODES, modes) : null;
}

/**
 * Whether one action is permitted, beneath every mandatory restriction, with
 * every reason it is not.
 * @param {ReturnType<typeof resolveRecoveryPolicy>} resolved
 * @param {{ action: string, workflow: string, job?: string, target: { kind: "pull-request", fork?: boolean } | { kind: "branch", name: string }, change?: { paths: string[], files: number, lines: number, created: number, deleted: number } }} request
 */
export function authorise(resolved, request) {
  const reasons = [];
  const { action, workflow, target } = request;
  if (action === "monitor" || action === "notify") {
    if (!resolved.enablement.monitoring) reasons.push(`${MONITORING_VARIABLE} is not true`);
    const known = resolved.monitoring.workflows;
    if (known && !known.includes(workflow)) reasons.push(`workflow ${workflow} is not selected`);
    if (target.kind === "branch") {
      const covered =
        resolved.monitoring.branches.includes(target.name) ||
        resolved.monitoring.additional.some((p) => pathMatchesGlob(p, target.name));
      if (!covered) reasons.push(`branch ${target.name} is not monitored`);
    }
    return { allowed: reasons.length === 0, reasons };
  }
  if (!(action in ACTION_NEEDS)) return { allowed: false, reasons: [`unknown action ${action}`] };
  reasons.push(...resolved.automation.reasons);
  const { policy } = resolved;
  if (!policy) return { allowed: false, reasons };

  if (!policy.workflows.includes(workflow)) reasons.push(`workflow ${workflow} is not selected`);
  const job = policy.jobs.find((j) => j.name === request.job);
  if (job && !job.recover) reasons.push(`job ${job.name} is excluded from recovery`);
  if (action === "retry-job" && !job?.retry)
    reasons.push(`job ${request.job ?? ""} has no retry permission`);

  let need;
  let mode = null;
  if (target.kind === "pull-request") {
    need = ACTION_NEEDS[action].pull_request;
    mode = policy.pull_requests.mode;
    if (target.fork) {
      if (policy.pull_requests.forks === "off") reasons.push("fork recovery is off");
      else if (action !== "investigate" && action !== "suggest") {
        reasons.push("a fork allows only investigation and suggestions");
      }
    }
    if (ladderRank(PULL_REQUEST_MODES, mode) < ladderRank(PULL_REQUEST_MODES, need)) {
      reasons.push(`pull_requests.mode ${mode} does not permit ${action}`);
    }
  } else {
    need = ACTION_NEEDS[action].branch;
    mode = branchMode(resolved, target.name);
    if (mode === null) reasons.push(`branch ${target.name} is not monitored`);
    else if (ladderRank(BRANCH_MODES, mode) < ladderRank(BRANCH_MODES, need)) {
      reasons.push(`branch ${target.name} mode ${mode} does not permit ${action}`);
    }
  }

  if (action === "repair-code") {
    const change = request.change;
    if (!change) reasons.push("a repair needs its change to be checked");
    else {
      const globs = [...MANDATORY_PROTECTED_PATHS, ...policy.restrictions.protectedPaths];
      for (const path of change.paths) {
        if (globs.some((g) => pathMatchesGlob(g, path)))
          reasons.push(`${path} is a protected path`);
      }
      if (change.created > 0 || change.deleted > 0)
        reasons.push("a repair creates and deletes no file");
      if (change.files > policy.restrictions.maxFiles)
        reasons.push(`more than ${policy.restrictions.maxFiles} files`);
      if (change.lines > policy.restrictions.maxLines)
        reasons.push(`more than ${policy.restrictions.maxLines} lines`);
    }
  }
  const allowed = reasons.length === 0;
  const result = { allowed, reasons };
  if (allowed && action === "repair-code") {
    result.destination =
      target.kind === "branch" ? "new-corrective-pull-request" : "existing-pull-request";
  }
  return result;
}
