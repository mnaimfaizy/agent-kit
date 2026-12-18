// Translates completed GitHub Actions runs into observations. Every fact is re-read through the
// injected reader; the event payload supplies only the run id, so a forged payload names no
// repository, branch, pull request or commit that this module then believes.

export const PROVIDER = "github-actions";
export const DEFAULT_WAIT_MS = 10 * 60 * 1000;
export const SUPPORTED_EVENTS = ["pull_request", "push"];

const SHA = /^[0-9a-f]{40}$/;
const RECOVERY_PATH = /(^|\/)ci-recovery[^/@]*/;
const sameRepo = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const FAILING = new Set(["failure", "timed_out", "startup_failure"]);

const excluded = (reason, detail) => ({
  status: "excluded",
  reason,
  ...(detail ? { detail } : {}),
});

export function isRecoveryRun(run, recoveryPaths = []) {
  const path = run.path ?? "";
  if (path === "") return true;
  return RECOVERY_PATH.test(path) || recoveryPaths.includes(path);
}

function latestPerWorkflow(runs) {
  const best = new Map();
  for (const run of runs) {
    const seen = best.get(run.path);
    const newer =
      !seen ||
      run.run_number > seen.run_number ||
      (run.run_number === seen.run_number && run.run_attempt > seen.run_attempt);
    if (newer) best.set(run.path, run);
  }
  return best;
}

function toRunRecord(repository, run, jobs) {
  return {
    provider: PROVIDER,
    repository,
    runId: String(run.id),
    attempt: run.run_attempt ?? 1,
    workflow: run.name,
    head: { sha: run.head_sha, ...(run.head_branch ? { ref: run.head_branch } : {}) },
    conclusion: run.conclusion ?? run.status,
    checks: jobs.map((job) => ({
      name: `${run.name} / ${job.name}`,
      job: String(job.id),
      conclusion: job.conclusion ?? job.status,
    })),
  };
}

function resolveSubject({ repository, run, reader }) {
  if (run.event === "push") {
    if (!run.head_branch) return excluded("no-branch");
    const tip = reader.branchTip(run.head_branch);
    if (tip === null) return excluded("branch-gone");
    if (tip !== run.head_sha) return excluded("superseded-head", `branch tip is ${tip}`);
    return { branch: run.head_branch, head: tip, tested: { sha: run.head_sha, kind: "head" } };
  }

  const numbers = new Set((run.pull_requests ?? []).map((p) => p.number));
  for (const pr of reader.pullsForCommit(run.head_sha))
    if (pr.head?.sha === run.head_sha || pr.merge_commit_sha === run.head_sha)
      numbers.add(pr.number);
  const open = [];
  let closed = false;
  for (const number of numbers) {
    const pr = reader.pull(number);
    if (!pr) continue;
    if (pr.state === "open") open.push(pr);
    else closed = true;
  }
  if (open.length === 0) return excluded(closed ? "pull-request-closed" : "no-pull-request");
  if (open.length > 1) return excluded("ambiguous-pull-request");

  const pr = open[0];
  let kind = "head";
  if (run.head_sha !== pr.head.sha) {
    const isMergeTest =
      pr.merge_commit_sha === run.head_sha && reader.parents(run.head_sha).includes(pr.head.sha);
    if (!isMergeTest) return excluded("superseded-head", `pull request head is ${pr.head.sha}`);
    kind = "merge-test";
  }
  const headRepo = pr.head.repo?.full_name ?? null;
  return {
    branch: pr.head.ref,
    head: pr.head.sha,
    tested: { sha: run.head_sha, kind },
    pullRequest: {
      number: pr.number,
      draft: pr.draft === true,
      fork: headRepo === null || !sameRepo(headRepo, repository),
      base: pr.base.ref,
    },
  };
}

/**
 * @param {{ runId: number | string }} event a completed `workflow_run` event
 * @param {object} reader what `collect-github.mjs` provides, or a fake
 * @param {{ repository: string, workflows?: string[], recoveryPaths?: string[], now: number, waitMs?: number }} options
 */
export function collect(event, reader, options) {
  const { repository, workflows, recoveryPaths = [], now, waitMs = DEFAULT_WAIT_MS } = options;
  const run = reader.run(event.runId);

  if (!sameRepo(run.repository?.full_name, repository))
    return excluded("repository-mismatch", String(run.repository?.full_name));
  if (!SHA.test(run.head_sha ?? "")) return excluded("no-commit");
  if (isRecoveryRun(run, recoveryPaths)) return excluded("recovery-run");
  if (!SUPPORTED_EVENTS.includes(run.event)) return excluded("unsupported-event", run.event);
  if (run.status !== "completed") return excluded("not-completed");

  const siblings = reader
    .runsForCommit(run.head_sha)
    .filter((r) => r.event === run.event && !isRecoveryRun(r, recoveryPaths));
  const latest = latestPerWorkflow(siblings);
  const mine = latest.get(run.path);
  if (!mine || mine.id !== run.id || mine.run_attempt !== run.run_attempt)
    return excluded("superseded-run");

  const subject = resolveSubject({ repository, run, reader });
  if (subject.status === "excluded") return subject;

  const all = [...latest.values()];
  const expected = workflows ?? [...new Set(all.map((r) => r.name))];
  const missing = expected.filter((name) => !all.some((r) => r.name === name));
  const present = all.filter((r) => expected.includes(r.name));
  const pending = present.filter((r) => r.status !== "completed").map((r) => r.name);
  const done = present.filter((r) => r.status === "completed");

  const stamps = done.map((r) => Date.parse(r.updated_at)).filter(Number.isFinite);
  const earliest = Math.min(...stamps);
  const group = { expected, missing, pending };
  const failing = done.some((r) => FAILING.has(r.conclusion));
  const incomplete = Boolean(missing.length || pending.length);
  if (stamps.length && !failing && incomplete && now - earliest < waitMs)
    return { status: "waiting", retryAt: earliest + waitMs, ...group };

  const runs = done.map((r) => toRunRecord(repository, r, reader.jobs(r.id, r.run_attempt ?? 1)));
  const conclusions = done.map((r) => r.conclusion);
  let verdict = "unproven";
  if (conclusions.some((c) => FAILING.has(c))) verdict = "failed";
  else if (!missing.length && !pending.length && conclusions.every((c) => c === "success"))
    verdict = "passed";

  const { branch, head, tested, pullRequest = null } = subject;
  return {
    status: "observed",
    observation: {
      provider: PROVIDER,
      repository,
      event: run.event,
      branch,
      head,
      tested,
      pullRequest,
      runs,
      ...group,
      timedOut: incomplete && stamps.length > 0 && now - earliest >= waitMs,
      verdict,
    },
  };
}
