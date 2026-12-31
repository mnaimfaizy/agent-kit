// The bundle's entry: what the Workflow engine's `factory-dispatcher` runs from
// the Consumer's checkout (`node .github/agent-factory/sweep.mjs`). It adds
// the one thing the other modules leave out, the process boundary: `gh` as an
// argument array, never through a shell, and the plan Stage's result file.

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";

import { runStageLimits, runStageRelease } from "../claims/command.mjs";
import { runBuildCheck, runBuildPlan, runBuildPr } from "../build/command.mjs";
import {
  runResolveCheck,
  runResolveFailed,
  runResolvePrepare,
  runResolvePush,
  runResolveTarget,
} from "../build/resolve.mjs";
import {
  runCiRepairCheck,
  runCiRepairNote,
  runCiRepairPrepare,
  runCiRepairPush,
  runCiRepairTarget,
} from "../ci-repair/steps.mjs";
import { runPlanAnswers } from "../decision/command.mjs";
import { runMergeRecord, runMergeRun } from "../merge/command.mjs";
import { runPlanPublish } from "../plan/command.mjs";
import { runOpenPr } from "../../pull-request/command.mjs";
import { runQaCheck, runQaDeclare, runQaStart, runQaTarget } from "../qa/command.mjs";
import { runReviewCheck, runReviewStart, runReviewTarget } from "../review/command.mjs";
import {
  runSecurityCheck,
  runSecurityFixCheck,
  runSecurityFixMark,
  runSecurityFixPush,
  runSecurityStart,
  runSecuritySuggest,
  runSecurityTarget,
} from "../security/command.mjs";
import { securityEvidence } from "../security/evidence.mjs";
import { gitEnvironment } from "../security/publish.mjs";
import { deliveryAt } from "./delivery-policy.mjs";
import { runFromEnvironment } from "./run.mjs";

// A call may carry a time limit: a hung one is killed and returns no status and the spawn error's
// code (`ETIMEDOUT`), so a read of a log can never use up its job's minutes and is told apart from
// a failed read.
const gh = (args, input, options = {}) => {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
    ...(Number.isFinite(options?.timeout)
      ? { timeout: options.timeout, killSignal: "SIGKILL" }
      : {}),
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? String(result.error ?? ""),
    ...(result.error?.code ? { code: result.error.code } : {}),
  };
};

// APP_TOKEN reaches git for a push alone (gitEnvironment).
const git = (args, { push = false } = {}) => {
  const env = gitEnvironment(process.env, { push });
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? String(result.error ?? ""),
  };
};

const node = (args, { cwd, env }) => {
  const result = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8" });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? String(result.error ?? ""),
  };
};

const readFile = (path) => {
  try {
    return statSync(path).isFile() ? readFileSync(path) : null;
  } catch {
    return null;
  }
};

const appendOutput = (line) => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
  else process.stdout.write(`${line}\n`);
};

// What a sweep reads of the reporting policy and the security Caller: Git objects at the checkout's
// HEAD, resolved once, so a file changed in the working tree counts for nothing.
const sweepReporting = () => {
  const root = process.cwd();
  const runner = (command, args, { encoding = "utf8" } = {}) =>
    spawnSync(command, args, {
      encoding,
      maxBuffer: 64 * 1024 * 1024,
      env: gitEnvironment(process.env),
    });
  let head;
  const commit = () => {
    if (head === undefined) {
      const named = runner("git", ["-C", root, "rev-parse", "--verify", "HEAD^{commit}"]);
      const sha = String(named.stdout ?? "").trim();
      head = named.status === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
    }
    return head;
  };
  return {
    delivery: () =>
      commit() === null ? "unreadable" : deliveryAt({ runner, root, commit: commit() }),
    caller: () => {
      const object = `${commit()}:.github/workflows/factory-security.yml`;
      const file = runner("git", ["-C", root, "cat-file", "blob", object], { encoding: "buffer" });
      if (file.status !== 0) return null;
      return new TextDecoder("utf-8", { fatal: true }).decode(file.stdout);
    },
    append: appendOutput,
    evidence: securityEvidence,
  };
};

const io = {
  gh,
  env: process.env,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

// With no argument it runs one sweep. `open-pr` opens or updates a pull request
// through the Kit-owned runner (cli/src/pull-request/command.mjs). `plan-publish ...` runs the plan Stage's
// trusted step instead (agent-plan-reusable.yml's publish job, when its
// `factory` input is on): see cli/src/factory/plan/command.mjs. `build-plan`,
// `build-check` and `build-pr` are the build Stage's trusted steps
// (agent-implement-reusable.yml, when its `factory` input is on): see
// cli/src/factory/build/command.mjs. `review-target`, `review-start` and
// `review-check` are the review Stage's trusted steps (the `factory-review`
// Caller's own jobs): see cli/src/factory/review/command.mjs. `qa-target`,
// `qa-start`, `qa-declare` and `qa-check` are the QA Stage's (the `factory-qa` Caller's own
// jobs): see cli/src/factory/qa/command.mjs. `security-target`, `security-start`
// and `security-check` are the security Stage's (the `factory-security` Caller's
// own jobs): see cli/src/factory/security/command.mjs. `resolve-target`,
// `resolve-prepare`, `resolve-check`, `resolve-push` and `resolve-failed` are the
// resolve Stage's (factory-resolve-reusable.yml): see
// cli/src/factory/build/resolve.mjs. `ci-repair-target`, `ci-repair-prepare`,
// `ci-repair-check`, `ci-repair-push` and `ci-repair-note` are the ci-repair
// Stage's: see cli/src/factory/ci-repair/steps.mjs. `stage-limits` and
// `stage-release` bound and measure every Stage run: see
// cli/src/factory/claims/command.mjs. `merge-run` and `merge-record` are the merge
// gate's two steps (the `factory-merge` Caller): see cli/src/factory/merge/command.mjs.

const [command, ...rest] = process.argv.slice(2);
if (command === undefined) {
  process.exitCode = runFromEnvironment({ ...io, reporting: sweepReporting() });
} else if (command === "open-pr") {
  process.exitCode = runOpenPr({ ...io, args: rest, git, readFile, appendOutput });
} else if (command === "plan-publish") {
  process.exitCode = runPlanPublish({ ...io, args: rest, readResult: readFile });
} else if (command === "plan-answers") {
  process.exitCode = runPlanAnswers({ ...io, args: rest });
} else if (command === "build-plan") {
  process.exitCode = runBuildPlan({ ...io, args: rest, writeFile: writeFileSync });
} else if (command === "build-check") {
  process.exitCode = runBuildCheck({ ...io, args: rest, git, readFile, appendOutput });
} else if (command === "build-pr") {
  process.exitCode = runBuildPr({ ...io, args: rest, git, readFile, appendOutput });
} else if (command === "review-target") {
  process.exitCode = runReviewTarget({ ...io, args: rest, appendOutput });
} else if (command === "review-start") {
  process.exitCode = runReviewStart({ ...io, args: rest });
} else if (command === "review-check") {
  process.exitCode = runReviewCheck({ ...io, args: rest, appendOutput });
} else if (command === "qa-target") {
  process.exitCode = runQaTarget({ ...io, args: rest, appendOutput });
} else if (command === "qa-start") {
  process.exitCode = runQaStart({ ...io, args: rest });
} else if (command === "qa-declare") {
  process.exitCode = runQaDeclare({ ...io, args: rest });
} else if (command === "qa-check") {
  process.exitCode = runQaCheck({ ...io, args: rest, appendOutput });
} else if (command === "security-target") {
  process.exitCode = runSecurityTarget({ ...io, args: rest, appendOutput });
} else if (command === "security-start") {
  process.exitCode = runSecurityStart({ ...io, args: rest });
} else if (command === "security-check") {
  process.exitCode = runSecurityCheck({ ...io, args: rest, appendOutput });
} else if (command === "security-fix-check") {
  process.exitCode = runSecurityFixCheck({ ...io, args: rest, node, appendOutput });
} else if (command === "security-fix-push") {
  process.exitCode = runSecurityFixPush({ ...io, args: rest, git, appendOutput });
} else if (command === "security-fix-mark") {
  process.exitCode = runSecurityFixMark({ ...io, args: rest });
} else if (command === "security-suggest") {
  process.exitCode = runSecuritySuggest({ ...io, args: rest, git });
} else if (command === "resolve-target") {
  process.exitCode = runResolveTarget({
    ...io,
    args: rest,
    writeFile: writeFileSync,
    appendOutput,
  });
} else if (command === "resolve-prepare") {
  const makeDir = (path) => mkdirSync(path, { recursive: true });
  process.exitCode = runResolvePrepare({
    ...io,
    args: rest,
    readFile,
    writeFile: writeFileSync,
    makeDir,
  });
} else if (command === "resolve-check") {
  process.exitCode = runResolveCheck({
    ...io,
    args: rest,
    git,
    node,
    readFile,
    writeFile: writeFileSync,
    appendOutput,
  });
} else if (command === "resolve-push") {
  process.exitCode = runResolvePush({ ...io, args: rest, git, readFile });
} else if (command === "resolve-failed") {
  process.exitCode = runResolveFailed({ ...io, args: rest });
} else if (command === "ci-repair-target") {
  process.exitCode = runCiRepairTarget({
    ...io,
    args: rest,
    writeFile: writeFileSync,
    appendOutput,
  });
} else if (command === "ci-repair-prepare") {
  const makeDir = (path) => mkdirSync(path, { recursive: true });
  process.exitCode = runCiRepairPrepare({
    ...io,
    args: rest,
    readFile,
    writeFile: writeFileSync,
    makeDir,
  });
} else if (command === "ci-repair-check") {
  process.exitCode = runCiRepairCheck({ ...io, args: rest, git, readFile, appendOutput });
} else if (command === "ci-repair-push") {
  process.exitCode = runCiRepairPush({ ...io, args: rest, git });
} else if (command === "ci-repair-note") {
  process.exitCode = runCiRepairNote({ ...io, args: rest });
} else if (command === "stage-limits") {
  process.exitCode = runStageLimits({ ...io, args: rest, appendOutput });
} else if (command === "stage-release") {
  process.exitCode = runStageRelease({ ...io, args: rest, readFile });
} else if (command === "merge-run") {
  process.exitCode = runMergeRun({ ...io, args: rest });
} else if (command === "merge-record") {
  process.exitCode = runMergeRecord({ ...io, args: rest });
} else {
  io.err(
    `unknown command ${JSON.stringify(command)}: run with no argument to sweep, or open-pr, plan-publish, plan-answers, build-plan, build-check, build-pr, review-target, review-start, review-check, qa-target, qa-start, qa-declare, qa-check, security-target, security-start, security-fix-check, security-fix-push, security-fix-mark, security-suggest, security-check, resolve-target, resolve-prepare, resolve-check, resolve-push, resolve-failed, ci-repair-target, ci-repair-prepare, ci-repair-check, ci-repair-push, ci-repair-note, stage-limits, stage-release, merge-run or merge-record`,
  );
  process.exitCode = 2;
}
