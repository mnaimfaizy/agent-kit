// What the suites of a sealed audit share: a repository with a confidential
// policy, a token for its head, the seven options, and one run of the Launcher
// with every stream, file and command it left. Each token is made for the run,
// each command but git is a fake, and age is a stand-in that keeps what it was
// given to seal.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { runnerFor } from "../cli/src/exec.mjs";
import { createAuditGate, POLICY_PATH } from "../cli/src/security/audit-gate.mjs";
import { createReportingEligibility } from "../cli/src/security/eligibility.mjs";
import { runStage } from "../cli/src/stage.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import { fakeSpawn } from "./audit-transfer-fakes.mjs";
import {
  fakeTimers,
  git,
  REAL_KEY,
  shimCalls,
  spawnAsyncFor,
  spawnFor,
  tmp,
} from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, BRIEF, stageHost } from "./cli-stage-fixtures.mjs";
import {
  COMMIT,
  INSPECTED,
  NOW,
  PREVIEW,
  SOURCE,
  admitting,
  fakeVerifier,
  policyText,
} from "./reporting-eligibility-fixtures.mjs";
import {
  JOB,
  SUBJECT,
  fieldsAt,
  makeKey,
  serving,
  showsToken,
  tokenOf,
} from "./start-proof-fixtures.mjs";

// The Launcher's own private folders land here, so a refusal that leaves one is seen.
export const PRIVATE_DIRS = mkdtempSync(join(tmp, "private-"));
process.env.TMPDIR = PRIVATE_DIRS;

export const KEY = makeKey();
export const TOKEN_JOB = { ...JOB, repositoryId: String(SOURCE) };
const line = (reason) => `REFUSED  reporting eligibility: ${reason}`;
export const CONFIDENTIAL = { [POLICY_PATH]: policyText("workflow") };
export const REPO = auditRepo(CONFIDENTIAL);
export const headOf = (dir) => git(dir, "rev-parse", "HEAD");
export const goodToken = (dir, change = {}, subject = {}) => {
  const fields = fieldsAt(Date.now(), {
    job: TOKEN_JOB,
    subject: { ...SUBJECT, head: headOf(dir), ...subject },
  });
  return tokenOf(KEY, { ...fields, job_workflow_sha: COMMIT, ...change });
};

/** What the seven options and the rest of a sealed audit are, in a folder of the run's own. */
export function prepared(dir, token) {
  const folder = mkdtempSync(join(tmp, "sealed-"));
  const at = (name) => join(folder, name);
  writeFileSync(at("brief.md"), BRIEF);
  writeFileSync(at("age"), "not age\n", { mode: 0o755 });
  writeFileSync(
    at("event.json"),
    JSON.stringify({ repository: { default_branch: JOB.defaultBranch } }),
  );
  if (token !== null) writeFileSync(at("token"), token, { mode: 0o600 });
  return {
    folder,
    opts: {
      startTokenPath: at("token"),
      issue: SUBJECT.issue,
      claim: SUBJECT.claim,
      base: SUBJECT.base,
      agePath: at("age"),
      sealedPath: at("sealed"),
      handoverPath: at("handover.json"),
      briefPath: at("brief.md"),
      trustedRef: headOf(dir),
    },
    env: {
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: REAL_KEY,
      GITHUB_REPOSITORY_ID: TOKEN_JOB.repositoryId,
      GITHUB_RUN_ID: JOB.runId,
      GITHUB_RUN_ATTEMPT: JOB.runAttempt,
      GITHUB_EVENT_PATH: at("event.json"),
      GITHUB_STEP_SUMMARY: at("summary.md"),
    },
  };
}
const GIVEN = ["age", "brief.md", "event.json"];

/**
 * Runs the Launcher on `dir`; `opts` and `env` change what `prepared` gives.
 * `onSpawn(cmd, args, child, at)` sees each command as it starts, and
 * `onSeal(at)` the seal, where `at` names the run's files. `age` answers a
 * seal as `fakeSpawn` takes it.
 */
export async function sealed({
  dir = REPO,
  token = goodToken(dir),
  opts = {},
  env = {},
  before,
  host = stageHost({ report: fixture("pr-clean") }),
  signals = new EventEmitter(),
  timers = fakeTimers(),
  onSpawn = () => {},
  onSeal = () => {},
  age = () => ({ stdout: randomBytes(4000) }),
} = {}) {
  const run = prepared(dir, token);
  before?.(run);
  const given = { ...run.opts, ...(typeof opts === "function" ? opts(run.folder) : opts) };
  const calls = [];
  const envs = [];
  const out = [];
  const err = [];
  // Whether the token's file was still there when each command started.
  const held = [];
  const spawn = spawnFor(host, calls, envs);
  const at = { signals, ...given, folder: () => readdirSync(PRIVATE_DIRS) };
  const seals = fakeSpawn((args, stdin) => {
    onSeal(at);
    return age(args, stdin);
  });
  const direct = [];
  const undo = watchStreams(direct);
  const code = await runStage({
    cwd: dir,
    runner: runnerFor("deep-scan", {
      spawn: (...args) => {
        held.push(existsSync(run.opts.startTokenPath));
        onSpawn(args[0], args[1], null, at);
        return spawn(...args);
      },
      spawnAsync: spawnAsyncFor(host, calls, (...args) => onSpawn(...args, at), envs),
    }),
    stage: "audit",
    provingRun: true,
    platform: host.platform,
    env: { ...run.env, ...env },
    signals,
    modelApi: "http://127.0.0.1:9",
    timers,
    fetch: serving([KEY.jwk]),
    sealSeams: { qualify: () => ({ ok: true }), spawnAsync: seals.spawnAsync },
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    ...given,
  }).finally(undo);
  const written = readdirSync(run.folder).filter((f) => !GIVEN.includes(f));
  const texts = [...out, ...err, JSON.stringify([calls, envs, shimCalls(host)])];
  assert.equal(direct.length, 0, "nothing is written past `out` and `err`");
  for (const name of written.filter((f) => f === "summary.md")) {
    texts.push(readFileSync(join(run.folder, name), "utf8"));
  }
  assert.ok(token === null || !showsToken(texts, token), "no token value");
  assert.ok(!held.includes(true), "the token's file is gone before the first command");
  assert.deepEqual(readdirSync(PRIVATE_DIRS), [], "no private folder is left");
  return {
    code,
    lines: { out, err },
    err: err.join("\n"),
    text: [...out, ...err].join("\n"),
    calls,
    shims: shimCalls(host),
    written: written.filter((f) => f !== "summary.md"),
    folder: run.folder,
    summary: existsSync(join(run.folder, "summary.md"))
      ? readFileSync(join(run.folder, "summary.md"), "utf8")
      : null,
    left: Object.fromEntries(
      ["sealed", "handover.json"]
        .map((name) => join(run.folder, name))
        .filter((path) => existsSync(path))
        .map((path) => [
          path.split("/").at(-1),
          { bytes: readFileSync(path), mode: statSync(path).mode & 0o777 },
        ]),
    ),
    seals: seals.calls,
    texts,
    signals,
    timers,
  };
}

/** Keeps in `seen` what is written to the process's own streams, until the answer is called. */
function watchStreams(seen) {
  const { log, info, warn, error } = console;
  const { write } = process.stderr;
  const keep = () => {
    seen.push("a line");
    return true;
  };
  Object.assign(console, { log: keep, info: keep, warn: keep, error: keep });
  process.stderr.write = keep;
  return () => {
    Object.assign(console, { log, info, warn, error });
    process.stderr.write = write;
  };
}

/** A gate that answers `answer` and keeps what it was asked. */
export function spyGate(answer) {
  const asked = [];
  return { asked, gate: (opts) => (asked.push(opts), answer) };
}
export const admittingGate = () =>
  createAuditGate({
    eligibility: createReportingEligibility({
      stage: PREVIEW,
      verifier: fakeVerifier(admitting("workflow")),
      now: () => NOW,
    }).reportingEligibility,
    facts: INSPECTED.map((id) => ({ id, value: true })),
  });

export const SEVEN = {
  startTokenPath: "--start-token-file",
  issue: "--issue",
  claim: "--claim",
  base: "--base",
  agePath: "--age",
  sealedPath: "--sealed",
  handoverPath: "--handover",
};
