#!/usr/bin/env node
// Reads GitHub with GET requests only and writes one file in --dir, so a diagnosis cannot change
// anything and has no model to escalate to.
//
// Usage: node diagnose.mjs collect --dir <dir> [--target <pull request number or URL, run URL>]
// Prints JSON and exits 0; a refusal is on stderr with exit 1, a usage error exit 2.

import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const EVIDENCE_VERSION = 1;

class Refusal extends Error {}
class Usage extends Error {}

const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const FAILING = new Set(["failure", "timed_out", "startup_failure"]);
const PAGE = 100;

// A person pastes what GitHub shows them, so every spelling of a target is accepted here and nothing else is.
export function parseTarget(text) {
  const value = String(text).trim();
  const run =
    /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/actions\/runs\/([1-9][0-9]*)(?:[/?#]\S*)?$/.exec(
      value,
    );
  if (run && REPO.test(run[1])) return { kind: "run", repository: run[1], runId: run[2] };
  const pull =
    /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/([1-9][0-9]*)(?:[/?#]\S*)?$/.exec(value) ??
    /^([^/\s#]+\/[^/\s#]+)#([1-9][0-9]*)$/.exec(value);
  if (pull && REPO.test(pull[1]))
    return { kind: "pull-request", repository: pull[1], number: pull[2] };
  if (/^[1-9][0-9]*$/.test(value)) return { kind: "pull-request", number: value };
  throw new Refusal(`not a pull request number or URL, or a run URL: ${JSON.stringify(value)}`);
}

const sameRepo = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

function check(run, job) {
  return {
    name: `${run.name} / ${job.name}`,
    conclusion: job.conclusion ?? job.status,
    ...(job.html_url ? { link: job.html_url } : {}),
    failedSteps: (job.steps ?? [])
      .filter((step) => FAILING.has(step.conclusion))
      .map((step) => step.name),
  };
}

/**
 * @param {{ get: (path: string) => any, git: (...args: string[]) => string | null }} io
 *   `get` is a GitHub GET; `git` answers from the local checkout, or null.
 * @param {{ target?: string }} options
 */
export function collect(io, { target } = {}) {
  const unavailable = [
    { kind: "logs-not-read", reason: "metadata-only" },
    { kind: "other-ci-not-read", reason: "only GitHub Actions runs were read" },
  ];
  const parsed = target === undefined ? undefined : parseTarget(target);
  let repository = parsed?.repository ?? null;
  if (!repository) {
    const remote = io.git("remote", "get-url", "origin") ?? "";
    repository = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(remote)?.[1] ?? null;
    if (!repository || !REPO.test(repository))
      return {
        status: "no-repository",
        reason: "no GitHub repository named by the target or by origin",
      };
  }
  const base = `/repos/${repository}`;

  let pull = null;
  let head;
  let runs;
  let subject;
  if (parsed?.kind === "run") {
    const run = io.get(`${base}/actions/runs/${parsed.runId}`);
    head = run.head_sha;
    runs = [run];
    const fork = Boolean(
      run.head_repository && !sameRepo(run.head_repository.full_name, repository),
    );
    subject = { kind: "run", runId: parsed.runId, branch: run.head_branch ?? null, fork };
    if (!run.pull_requests?.length) unavailable.push({ kind: "no-pull-request", reason: "run" });
  } else {
    if (parsed?.kind === "pull-request") {
      pull = io.get(`${base}/pulls/${parsed.number}`);
    } else {
      const branch = io.git("rev-parse", "--abbrev-ref", "HEAD");
      if (!branch || branch === "HEAD")
        return {
          status: "no-branch",
          reason: "the checkout is not on a branch; name a pull request or run",
        };
      const [owner] = repository.split("/");
      const open = io
        .get(
          `${base}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=${PAGE}`,
        )
        .filter((p) => p.head?.ref === branch && sameRepo(p.head.repo?.full_name, repository));
      if (open.length > 1)
        return {
          status: "ambiguous",
          reason: `${open.length} open pull requests have head branch ${branch}`,
          candidates: open.map((p) => ({
            number: p.number,
            head: `${p.head.repo?.full_name ?? "unknown"}:${p.head.ref}`,
          })),
        };
      pull = open[0] ?? null;
      if (!pull) {
        head = io.git("rev-parse", "HEAD");
        if (!head) return { status: "no-branch", reason: "no commit to look up" };
        subject = { kind: "branch", branch, fork: false };
        unavailable.push({ kind: "no-pull-request", reason: "branch" });
      }
    }
    if (pull) {
      head = pull.head.sha;
      const headRepo = pull.head.repo?.full_name ?? null;
      subject = {
        kind: "pull-request",
        number: pull.number,
        branch: pull.head.ref,
        base: pull.base?.ref ?? null,
        draft: pull.draft === true,
        fork: headRepo === null || !sameRepo(headRepo, repository),
        state: pull.state,
      };
    }
    const listed = io.get(`${base}/actions/runs?head_sha=${head}&per_page=${PAGE}`);
    runs = listed.workflow_runs ?? [];
    if ((listed.total_count ?? runs.length) > runs.length)
      unavailable.push({ kind: "truncated", reason: "runs" });
    if (runs.length === 0) unavailable.push({ kind: "no-runs", reason: head });
  }
  if (subject.fork)
    unavailable.push({ kind: "fork", reason: "logs and secrets of a fork are never read" });

  const checks = [];
  for (const run of runs) {
    if (run.status !== "completed") {
      checks.push({ name: run.name, conclusion: run.status, failedSteps: [] });
      continue;
    }
    const jobs = io.get(
      `${base}/actions/runs/${run.id}/attempts/${run.run_attempt ?? 1}/jobs?per_page=${PAGE}`,
    );
    if ((jobs.total_count ?? jobs.jobs.length) > jobs.jobs.length)
      unavailable.push({ kind: "truncated", reason: `jobs of ${run.name}` });
    const own = jobs.jobs.map((job) => check(run, job));
    checks.push(...own);
    if (FAILING.has(run.conclusion) && !own.some((c) => FAILING.has(c.conclusion)))
      checks.push({ name: run.name, conclusion: run.conclusion, failedSteps: [] });
  }
  const failed = checks.filter((c) => FAILING.has(c.conclusion));
  return {
    status: "resolved",
    evidence: {
      version: EVIDENCE_VERSION,
      untrusted: true,
      access: "metadata",
      repository,
      subject,
      head,
      checks,
      failed: failed.map((c) => c.name),
      unavailable,
    },
  };
}

const MAX_BUFFER = 64 * 1024 * 1024;

const systemIo = () => ({
  get(path) {
    const run = spawnSync("gh", ["api", path], { encoding: "utf8", maxBuffer: MAX_BUFFER });
    if (run.error || run.status !== 0)
      throw new Refusal(`GET ${path} failed: ${(run.error?.message ?? run.stderr).trim()}`);
    return JSON.parse(run.stdout);
  },
  git(...args) {
    const run = spawnSync("git", args, { encoding: "utf8" });
    return run.status === 0 ? run.stdout.trim() : null;
  },
});

function main(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i];
    if (!["--dir", "--target"].includes(name) || rest[i + 1] === undefined)
      throw new Usage(`unexpected argument ${name}`);
    flags[name.slice(2)] = rest[i + 1];
  }
  if (command !== "collect" || !flags.dir)
    throw new Usage("usage: diagnose.mjs collect --dir <dir> [--target <target>]");
  const result = collect(systemIo(), { target: flags.target });
  mkdirSync(flags.dir, { recursive: true });
  if (result.status === "resolved")
    writeFileSync(
      join(flags.dir, "evidence.json"),
      `${JSON.stringify(result.evidence, null, 2)}\n`,
    );
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof Refusal || error instanceof Usage)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(error instanceof Usage ? 2 : 1);
  }
}
