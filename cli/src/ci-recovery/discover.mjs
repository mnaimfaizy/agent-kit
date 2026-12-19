// Finds the workflows CI recovery could safely cover, and proposes a policy for them.
// Pure: it is handed file text and returns data. It writes nothing, enables nothing
// and calls no model, so a dry run can never change an installation.
// See ADR 0072.

import { isMapping, parseYamlSubset } from "../yaml-subset.mjs";
import { APP_SECRET, APP_VARIABLE } from "../checks/github-app.mjs";
import { isRecoveryRun } from "./collect.mjs";
import {
  MONITORING_VARIABLE,
  parsePolicy,
  CI_RECOVERY_POLICY_PATH,
  PRESET_NAMES,
  RECOVERY_VARIABLE,
  renderPreset,
} from "./policy.mjs";

export const DISCOVERY_VERSION = 1;

const CI_EVENTS = ["push", "pull_request"];
// Run with the base repository's secrets while the change under test is untrusted.
const UNTRUSTED_EVENTS = ["pull_request_target", "workflow_run"];

// A retry repeats these, so a job running one must never be repaired or retried.
const SIDE_EFFECT_RUN = [
  /\b(?:npm|pnpm|yarn|bun)\b[^\n;&|]*\bpublish\b/,
  /\b(?:semantic-release|lerna\s+publish|changesets?\s+publish)\b/,
  /\b(?:twine\s+upload|cargo\s+publish|poetry\s+publish|uv\s+publish|gem\s+push|helm\s+push)\b/,
  /\bdocker\s+(?:image\s+)?push\b/,
  /\bgh\s+release\b/,
  /\bgit\s+push\b/,
  /\b(?:kubectl\s+apply|terraform\s+apply|flyctl\s+deploy|netlify\s+deploy|vercel\s+deploy)\b/,
  /\baws\s+s3\s+(?:cp|sync|mv)\b/,
];
const SIDE_EFFECT_USES =
  /(?:action-gh-release|gh-action-pypi-publish|deploy-pages|actions-gh-pages|changesets\/action|upload-release-asset|create-release)(?:@|$)/i;
const BUILD_PUSH = /build-push-action(?:@|$)/i;

// A policy file quotes names with JSON rules its reader only half undoes.
const UNWRITABLE = /[\\\u0000-\u001f]/;
const text = (value) => (typeof value === "string" ? value : "");
// An expression may be true at run time, so only a literal false is a build.
const mayPush = (value) => value !== undefined && !/^false$/i.test(String(value).trim());

function eventNames(on) {
  if (Array.isArray(on)) return on.map((v) => String(v));
  if (isMapping(on)) return Object.keys(on);
  if (typeof on === "string") return on.split(/[\s,[\]"']+/).filter(Boolean);
  return [];
}

function reason(code, detail) {
  return { code, detail };
}

function stepsOf(job) {
  return Array.isArray(job.steps) ? job.steps.filter(isMapping) : [];
}

function sideEffect(step) {
  const run = text(step.run).replace(/\\\r?\n/g, " ");
  if (SIDE_EFFECT_RUN.some((pattern) => pattern.test(run)))
    return "a publishing or deploying command";
  const uses = text(step.uses);
  if (SIDE_EFFECT_USES.test(uses)) return `the publishing action ${uses}`;
  if (BUILD_PUSH.test(uses) && isMapping(step.with) && mayPush(step.with.push)) {
    return "an image push";
  }
  return null;
}

// Stringified so a list, a flow list and a mapping of labels are all read alike.
const selfHosted = (value) => /self-hosted/i.test(JSON.stringify(value ?? ""));
const writeAll = (value) => typeof value === "string" && value.trim() === "write-all";

function neededIds(job) {
  const needs = job.needs;
  if (Array.isArray(needs)) return needs.map(String);
  if (typeof needs === "string") return needs.split(/[\s,[\]"']+/).filter(Boolean);
  return [];
}

function readJobs(doc) {
  const jobs = [];
  if (!isMapping(doc.jobs)) return jobs;
  for (const [id, job] of Object.entries(doc.jobs)) {
    if (!isMapping(job)) continue;
    jobs.push({ id, name: text(job.name) || id, job });
  }
  return jobs;
}

function ownReasons({ job }) {
  const out = [];
  if (typeof job.uses === "string") {
    out.push(reason("calls-workflow", `calls ${job.uses}, which discovery does not read`));
  }
  if (job.environment !== undefined)
    out.push(reason("deploys", "targets a deployment environment"));
  for (const step of stepsOf(job)) {
    const found = sideEffect(step);
    if (found) out.push(reason("publishes", `runs ${found}`));
  }
  return out;
}

function settingReasons(doc, jobEntry) {
  const out = [];
  const sources = jobEntry ? [jobEntry.job] : [doc];
  for (const source of sources) {
    if (writeAll(source.permissions)) {
      out.push(reason("untrusted-setting", "permissions: write-all grants every scope"));
    }
    if (selfHosted(source["runs-on"])) {
      out.push(reason("untrusted-setting", "runs on a self-hosted runner"));
    }
  }
  return out;
}

function analyseJobs(doc) {
  const entries = readJobs(doc);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const reasons = new Map();
  for (const entry of entries) {
    reasons.set(entry.id, [...ownReasons(entry), ...settingReasons(doc, entry)]);
  }
  const effectful = (id) =>
    reasons
      .get(id)
      .some((r) =>
        ["publishes", "deploys", "calls-workflow", "depends-on-side-effect"].includes(r.code),
      );
  // Repeat until stable: a dependant of a dependant is as unsafe to retry.
  let grew = true;
  while (grew) {
    grew = false;
    for (const entry of entries) {
      const list = reasons.get(entry.id);
      for (const need of neededIds(entry.job)) {
        if (!byId.has(need) || !effectful(need)) continue;
        if (
          list.some((r) => r.code === "depends-on-side-effect" && r.detail.includes(`"${need}"`))
        ) {
          continue;
        }
        list.push(
          reason("depends-on-side-effect", `needs "${need}", which repeats a side effect on retry`),
        );
        grew = true;
      }
    }
  }
  return entries.map((entry) => ({
    id: entry.id,
    name: entry.name,
    // The Actions name differs from the YAML name for these, so a policy entry would never match.
    nameVaries:
      entry.job.strategy !== undefined ||
      typeof entry.job.uses === "string" ||
      entry.name.includes("${{"),
    recover: reasons.get(entry.id).length === 0,
    reasons: reasons.get(entry.id),
  }));
}

function workflowReasons(doc, events, path) {
  const out = [];
  if (isRecoveryRun({ path })) {
    out.push(reason("recovery-own", "is CI recovery's own workflow, which recovery ignores"));
  }
  const untrusted = events.filter((e) => UNTRUSTED_EVENTS.includes(e));
  for (const event of untrusted) {
    out.push(
      reason("untrusted-setting", `triggers on ${event}, with the base repository's secrets`),
    );
  }
  if (!events.some((e) => CI_EVENTS.includes(e))) {
    out.push(reason("no-ci-trigger", "has no push or pull_request trigger"));
  }
  out.push(...settingReasons(doc, null));
  return out;
}

/**
 * @param {Array<{ path: string, text: string }>} files  the workflow files, by repository path.
 * @returns {{ version: number, workflows: Array<object>, recommended: string[] }}
 */
export function discover(files) {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  const analysed = sorted.map((file) => {
    let doc = null;
    let failure = "the file holds no mapping";
    try {
      doc = parseYamlSubset(file.text);
    } catch (error) {
      failure = error.message;
    }
    if (!isMapping(doc) || Object.keys(doc).length === 0) {
      return {
        path: file.path,
        name: file.path,
        reasons: [reason("unreadable", failure)],
        jobs: [],
      };
    }
    const events = eventNames(doc.on ?? doc["'on'"] ?? doc['"on"']);
    const name = text(doc.name).trim() || file.path;
    const reasons = workflowReasons(doc, events, file.path);
    if (name.includes("${{")) reasons.push(reason("unreadable", "its name is an expression"));
    const jobs = analyseJobs(doc);
    // The reader assigns a `__proto__` key as a prototype, which hides that job entirely.
    if (isMapping(doc.jobs) && Object.getPrototypeOf(doc.jobs) !== Object.prototype) {
      reasons.push(reason("unreadable", "a job id would hide that job from discovery"));
    }
    if ([name, ...jobs.map((j) => j.name)].some((n) => UNWRITABLE.test(n))) {
      reasons.push(reason("unreadable", "a name holds a character a policy file cannot carry"));
    }
    return { path: file.path, name, reasons, jobs };
  });

  // Policy selects a workflow by name, so a shared name would select both files.
  const owners = new Map();
  for (const w of analysed) owners.set(w.name, [...(owners.get(w.name) ?? []), w.path]);
  const workflows = analysed.map((w) => {
    const sharing = owners.get(w.name).filter((p) => p !== w.path);
    const reasons = sharing.length
      ? [
          ...w.reasons,
          reason(
            "shared-name",
            `its name is also used by ${sharing.join(", ")}, so a policy cannot pick one`,
          ),
        ]
      : w.reasons;
    const recoverable = w.jobs.some((j) => j.recover);
    for (const j of w.jobs) {
      if (!j.recover && j.nameVaries) {
        reasons.push(
          reason(
            "unmatchable-job-name",
            `excluded job "${j.name}" has a matrix, an expression name or a called workflow, so no policy entry can name it`,
          ),
        );
      }
    }
    if (reasons.length === 0 && !recoverable) {
      reasons.push(reason("no-recoverable-job", "every job is excluded"));
    }
    return { ...w, reasons, status: reasons.length === 0 ? "recommended" : "excluded" };
  });
  return {
    version: DISCOVERY_VERSION,
    workflows,
    recommended: workflows.filter((w) => w.status === "recommended").map((w) => w.name),
  };
}

const MODEL_NEEDS = ["diagnose", "suggest", "repair", "draft-pr"];

function requirements(policy) {
  const modes = [policy.pull_requests.mode, policy.default_branch.mode];
  const permissions = new Set(["actions: read", "contents: read"]);
  const credentials = [];
  if (modes.includes("issue") || policy.branches.additional.some((b) => b.mode === "issue")) {
    permissions.add("issues: write");
  }
  if (modes.some((m) => m !== "notify" && m !== "issue" && m !== "diagnose")) {
    permissions.add("pull-requests: write");
  }
  if (modes.includes("repair") || modes.includes("draft-pr")) {
    permissions.add("contents: write");
    credentials.push(
      `${APP_SECRET} (secret) with ${APP_VARIABLE} (variable): the GitHub App whose push starts CI`,
    );
  }
  if (modes.some((m) => MODEL_NEEDS.includes(m))) {
    credentials.push("the model credential of your Harness, in the secret store");
  }
  return { permissions: [...permissions].sort(), credentials };
}

/**
 * The policy this discovery recommends, shown and never written or switched on.
 * @param {ReturnType<typeof discover>} discovery
 * @param {{ preset?: string, defaultBranch?: string }} [options]
 */
export function proposeConfiguration(
  discovery,
  { preset = "assisted", defaultBranch = "main" } = {},
) {
  if (!PRESET_NAMES.includes(preset)) {
    throw new Error(`preset must be one of ${PRESET_NAMES.join(", ")}`);
  }
  const variables = [
    { name: MONITORING_VARIABLE, current: "unset", proposed: "unset until you opt in" },
    { name: RECOVERY_VARIABLE, current: "unset", proposed: "unset until you opt in" },
  ];
  const base = { path: CI_RECOVERY_POLICY_PATH, preset, enabled: false, written: false, variables };
  if (discovery.recommended.length === 0) {
    return { ...base, text: null, permissions: [], credentials: [], excludedJobs: [] };
  }
  const excludedJobs = discovery.workflows
    .filter((w) => w.status === "recommended")
    .flatMap((w) =>
      w.jobs.filter((j) => !j.recover).map((j) => ({ workflow: w.name, job: j.name })),
    );
  const lines = [renderPreset(preset, { workflows: discovery.recommended, defaultBranch })];
  if (excludedJobs.length) {
    lines.push("jobs:");
    for (const job of new Set(excludedJobs.map((e) => e.job)))
      lines.push(`  - name: ${JSON.stringify(job)}`, "    recover: false");
    lines.push("");
  }
  const rendered = lines.join("\n");
  const parsed = parsePolicy(rendered);
  if (parsed.status !== "valid") {
    throw new Error(`the proposed policy does not parse: ${parsed.problems.join("; ")}`);
  }
  return { ...base, text: rendered, excludedJobs, ...requirements(parsed.policy) };
}
