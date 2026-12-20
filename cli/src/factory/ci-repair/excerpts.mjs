// The failed steps' logs for the ci-repair agent, read only when the Consumer opted in with
// `ci_repair.evidence: "sanitised"`. Log text is hostile input: the one sanitiser
// (cli/src/ci-recovery/evidence.mjs) bounds and cleans it, and what it cannot prove safe is left
// out and stated as a gap. The result is a data file for the agent, never part of its brief or of
// a note. Guide: docs/factory/ci-repair.md.

import { collectEvidence, publicSummary } from "../../ci-recovery/evidence.mjs";
import { STAGE_REPO, STAGE_SHA } from "../checks/stage-check.mjs";

export const EXCERPTS_FILE = "repair-excerpts.json";
export const MAX_EXCERPTS_BYTES = 192 * 1024;

const EXCERPT_ACCESS = "sanitised";
const EXCERPT_FAILING = new Set(["failure", "timed_out"]);
// Reads are bounded in number, in size (the sanitiser's limits) and in time: the target job has 5
// minutes, and a read that fails never fails it.
const EXCERPT_LIMITS = Object.freeze({ jobs: 5, steps: 3 });
const EXCERPT_MAX_RUNS = 10;
const EXCERPT_MAX_READS = 12;
const EXCERPT_BUDGET_MS = 120_000;
const EXCERPT_CALL_MS = 30_000;
const EXCERPT_TEXT =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;
const EXCERPT_WORD = /^[\w.-]+$/;

/**
 * The sanitiser's access mode for a Factory config value. Only `sanitised` asks for excerpts; every
 * other value, the recovery policy's `excerpts` included, is `metadata`, so a word the sanitiser
 * does not know never reaches it.
 * @param {unknown} value
 */
export const evidenceAccess = (value) => (value === EXCERPT_ACCESS ? EXCERPT_ACCESS : "metadata");

/** The data file when no excerpt can be given, and why. */
export function withheldExcerpts(reason) {
  return {
    version: 1,
    untrusted: true,
    access: EXCERPT_ACCESS,
    destination: "model",
    excerpts: [],
    gaps: [{ kind: "excerpts-withheld", reason }],
  };
}

const excerptJson = (result) => {
  if (result.status !== 0) throw new Error(String(result.stderr).slice(0, 200));
  return JSON.parse(result.stdout || "null");
};

/** Why a step's log could not be read, as one of the sanitiser's closed reasons. */
const excerptReason = (stderr) =>
  /\b(?:404|410)\b|not found|gone/i.test(stderr) ? "expired" : "unreadable";

/**
 * Reads the failed steps of the pinned head's failed jobs, and returns the sanitiser's evidence.
 * Never throws: whatever cannot be read is a gap.
 * @param {{
 *   gh: (args: string[], input?: string, options?: { timeout?: number }) => { status: number | null, stdout: string, stderr: string },
 *   repo: string,
 *   head: string,
 *   matches: (jobName: string) => boolean,
 *   now?: () => number,
 * }} input `matches` says which failed jobs the head's `ci-failed` note names
 */
export function readRepairExcerpts({ gh, repo, head, matches, now = Date.now }) {
  const started = now();
  const extra = [];
  const jobs = new Map();
  let reads = 0;
  const api = (path) =>
    gh(["api", "-H", "Accept: application/vnd.github+json", path], undefined, {
      timeout: EXCERPT_CALL_MS,
    });
  const runs = [];
  if (!STAGE_REPO.test(repo) || !STAGE_SHA.test(head)) {
    extra.push({ kind: "log-unavailable", reason: "unreadable" });
  } else {
    try {
      const listed = excerptJson(api(`repos/${repo}/actions/runs?head_sha=${head}&per_page=100`));
      const failed = (listed?.workflow_runs ?? []).filter(
        (run) => EXCERPT_FAILING.has(run?.conclusion) && Number.isSafeInteger(run?.id),
      );
      let refused = 0;
      for (const run of failed.slice(0, EXCERPT_MAX_RUNS)) {
        const found = excerptJson(
          api(`repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`),
        );
        const checks = [];
        for (const item of found?.jobs ?? []) {
          if (!EXCERPT_FAILING.has(item?.conclusion) || !Number.isSafeInteger(item?.id)) continue;
          if (!matches(String(item.name ?? ""))) continue;
          // A job's own head decides, not the run it was listed under.
          if (item.head_sha !== head) {
            refused += 1;
            continue;
          }
          jobs.set(String(item.id), item);
          checks.push({
            name: String(item.name),
            conclusion: item.conclusion,
            job: String(item.id),
          });
        }
        if (checks.length) runs.push({ runId: String(run.id), checks });
      }
      if (refused) extra.push({ kind: "job-refused", reason: "other-head", count: refused });
      if (!runs.length && !refused)
        extra.push({ kind: "log-unavailable", reason: "no-matching-job" });
    } catch {
      extra.push({ kind: "log-unavailable", reason: "unreadable" });
    }
  }

  const readStep = (job, number) => {
    if (now() - started > EXCERPT_BUDGET_MS) return { unavailable: "time-limit" };
    if (reads >= EXCERPT_MAX_READS) return { unavailable: "read-limit" };
    reads += 1;
    const result = api(`repos/${repo}/actions/jobs/${job}/steps/${number}/logs`);
    if (result.status !== 0) return { unavailable: excerptReason(String(result.stderr)) };
    if (typeof result.stdout !== "string" || result.stdout === "") return { unavailable: "empty" };
    return { log: result.stdout };
  };
  const readLogs = ({ job }) => {
    let seen = 0;
    return {
      steps: (jobs.get(job)?.steps ?? []).map((item) => {
        const base = { name: String(item?.name ?? ""), conclusion: item?.conclusion };
        if (!EXCERPT_FAILING.has(item?.conclusion) || !Number.isSafeInteger(item?.number))
          return base;
        seen += 1;
        // The sanitiser looks at the first few failed steps only, so no other is read.
        return seen > EXCERPT_LIMITS.steps ? base : { ...base, ...readStep(job, item.number) };
      }),
    };
  };
  const evidence = collectEvidence(
    { repository: repo, head, verdict: "failed", runs },
    { access: EXCERPT_ACCESS, readLogs, limits: EXCERPT_LIMITS },
  );
  evidence.gaps.push(...extra);
  return evidence;
}

const excerptString = (value, max) =>
  typeof value === "string" && value.length <= max && !EXCERPT_TEXT.test(value);
const excerptCount = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 100_000;

function excerptGap(gap) {
  if (
    gap === null ||
    typeof gap !== "object" ||
    !excerptString(gap.kind, 60) ||
    !EXCERPT_WORD.test(gap.kind)
  ) {
    return null;
  }
  const out = { kind: gap.kind };
  for (const key of ["reason", "check", "step"]) {
    if (gap[key] === undefined) continue;
    if (!excerptString(gap[key], 200)) return null;
    out[key] = gap[key];
  }
  if (gap.count !== undefined) {
    if (!excerptCount(gap.count)) return null;
    out.count = gap.count;
  }
  return out;
}

/**
 * The data file as the agent gets it: rebuilt from the fields this step knows, each checked, so
 * nothing else in the file reaches the agent. A file over its size limit or of another shape is
 * replaced by one that says it was withheld.
 * @param {Buffer | string | null | undefined} data
 */
export function checkExcerptsFile(data) {
  const withheld = withheldExcerpts("unreadable-file");
  if (data === null || data === undefined) return withheld;
  const bytes = Buffer.from(data);
  if (bytes.length > MAX_EXCERPTS_BYTES) return withheld;
  let value;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    return withheld;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return withheld;
  if (!Array.isArray(value.excerpts) || !Array.isArray(value.gaps ?? [])) return withheld;
  const excerpts = [];
  for (const item of value.excerpts) {
    if (item === null || typeof item !== "object") return withheld;
    if (!excerptString(item.check, 200) || !excerptString(item.step, 200)) return withheld;
    if (!Array.isArray(item.lines) || !item.lines.every((line) => excerptString(line, 8000))) {
      return withheld;
    }
    excerpts.push({
      check: item.check,
      step: item.step,
      lines: [...item.lines],
      truncated: item.truncated === true,
    });
  }
  const gaps = [];
  for (const gap of value.gaps ?? []) {
    const kept = excerptGap(gap);
    if (!kept) return withheld;
    gaps.push(kept);
  }
  const checks = [];
  for (const check of Array.isArray(value.checks) ? value.checks : []) {
    if (check === null || typeof check !== "object") return withheld;
    if (!excerptString(check.name, 200) || !excerptString(check.conclusion, 200)) return withheld;
    const link =
      typeof check.link === "string" &&
      /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+\/job\/\d+$/.test(check.link);
    checks.push({
      name: check.name,
      conclusion: check.conclusion,
      ...(link ? { link: check.link } : {}),
    });
  }
  return {
    version: 1,
    untrusted: true,
    access: EXCERPT_ACCESS,
    destination: "model",
    ...(typeof value.repository === "string" && STAGE_REPO.test(value.repository)
      ? { repository: value.repository }
      : {}),
    ...(typeof value.head === "string" && STAGE_SHA.test(value.head) ? { head: value.head } : {}),
    checks,
    excerpts,
    gaps,
  };
}

/** One line for the job's log: counts and reasons, never an excerpt. */
export const excerptSummary = (evidence) => publicSummary(evidence);
