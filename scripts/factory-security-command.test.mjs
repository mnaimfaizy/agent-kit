// The security Stage's trusted steps (#511): security-target, security-start and
// security-check, over a fake `gh`. Nothing here reaches GitHub.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  runSecurityCheck,
  runSecurityStart,
  runSecurityTarget,
} from "../cli/src/factory/security/command.mjs";

const REPO = "o/r";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const baseEnv = {
  GITHUB_REPOSITORY: REPO,
  GITHUB_RUN_ID: "4242",
  GITHUB_SERVER_URL: "https://github.com",
};

const pull = (attempt) => ({
  number: 10 + attempt,
  state: "open",
  head: { ref: `factory/7/attempt-${attempt}`, sha: HEAD, repo: { full_name: REPO } },
  base: { ref: "main", sha: BASE },
});

function run(fn, { args, gh, env = {} }) {
  const lines = { out: [], err: [], output: [] };
  const ghCalls = [];
  const code = fn({
    gh: (a) => (ghCalls.push(a), gh ? gh(a) : { status: 0, stdout: "{}", stderr: "" }),
    env: { ...baseEnv, ...env },
    args,
    out: (l) => lines.out.push(l),
    err: (l) => lines.err.push(l),
    appendOutput: (l) => lines.output.push(l),
  });
  return { code, ...lines, ghCalls };
}

const written = (r) =>
  r.ghCalls.map((a) => [
    a.find((x) => x.startsWith("state="))?.slice(6),
    a.find((x) => x.startsWith("context="))?.slice(8),
    a.find((x) => x.startsWith("description="))?.slice(12),
  ]);

test("security-target prints the newest build Attempt's pull request, head and base", () => {
  const r = run(runSecurityTarget, {
    args: ["--issue", "7"],
    gh: () => ({ status: 0, stdout: JSON.stringify([[pull(1), pull(2)]]), stderr: "" }),
  });
  assert.equal(r.code, 0, r.err.join("\n"));
  assert.deepEqual(r.output, [
    "pr_number=12",
    `head_sha=${HEAD}`,
    `base_sha=${BASE}`,
    "base_ref=main",
    "branch=factory/7/attempt-2",
  ]);
});

test("security-target fails with no pull request, and refuses a bad usage", () => {
  const none = run(runSecurityTarget, {
    args: ["--issue", "7"],
    gh: () => ({ status: 0, stdout: "[[]]", stderr: "" }),
  });
  assert.equal(none.code, 1);
  assert.deepEqual(none.output, []);
  assert.equal(run(runSecurityTarget, { args: [] }).code, 2);
  assert.equal(run(runSecurityTarget, { args: ["--issue", "x; rm"] }).code, 2);
});

test("security-start writes the pending Stage check on the head, with the run's link", () => {
  const r = run(runSecurityStart, { args: ["--sha", HEAD] });
  assert.equal(r.code, 0, r.err.join("\n"));
  assert.deepEqual(r.ghCalls[0], [
    "api",
    `repos/${REPO}/statuses/${HEAD}`,
    "-f",
    "state=pending",
    "-f",
    "context=factory/security",
    "-f",
    "description=security started",
    "-f",
    "target_url=https://github.com/o/r/actions/runs/4242",
  ]);
  assert.equal(run(runSecurityStart, { args: ["--sha", "main"] }).code, 2);
});

const check = (env) => run(runSecurityCheck, { args: ["--sha", HEAD], env });

test("security-check writes `passed` only for a successful audit whose result is clean", () => {
  const ok = check({ AUDIT_JOB_RESULT: "success", AUDIT_RESULT: "clean" });
  assert.equal(ok.code, 0, ok.err.join("\n"));
  assert.deepEqual(written(ok), [["success", "factory/security", "passed"]]);
  assert.deepEqual(ok.output, ["state=success"]);
});

test("security-check writes the held text for findings and for an audit that could not run", () => {
  for (const env of [
    { AUDIT_JOB_RESULT: "success", AUDIT_RESULT: "held" },
    { AUDIT_JOB_RESULT: "failure", AUDIT_RESULT: "" },
    { AUDIT_JOB_RESULT: "cancelled", AUDIT_RESULT: "" },
    { AUDIT_JOB_RESULT: "skipped", AUDIT_RESULT: "" },
    {},
  ]) {
    const r = check(env);
    assert.equal(r.code, 0, r.err.join("\n"));
    assert.deepEqual(written(r), [["failure", "factory/security", "held for a maintainer"]]);
    assert.deepEqual(r.output, ["state=failure"]);
  }
});

test("security-check says nothing about the audit beyond the bare state", () => {
  const hostile = "7 findings, critical: https://github.com/o/r/security/advisories/GHSA-x";
  const r = check({ AUDIT_JOB_RESULT: "success", AUDIT_RESULT: hostile });
  const everything = [...r.out, ...r.err, ...r.output, JSON.stringify(r.ghCalls)].join("\n");
  assert.doesNotMatch(everything, /findings|critical|GHSA|advisories/);
});

test("security-check fails when the status cannot be written, and refuses bad usage", () => {
  const r = run(runSecurityCheck, {
    args: ["--sha", HEAD],
    env: { AUDIT_JOB_RESULT: "success", AUDIT_RESULT: "clean" },
    gh: () => ({ status: 1, stdout: "", stderr: "HTTP 403" }),
  });
  assert.equal(r.code, 1);
  assert.match(r.err.join("\n"), /HTTP 403/);
  assert.equal(run(runSecurityCheck, { args: [] }).code, 2);
  assert.equal(run(runSecurityCheck, { args: ["--sha", "main"] }).code, 2);
});

test("security-check writes the refusal description, as an error, for a refused audit (#687)", () => {
  for (const [refused, description] of [
    ["advisories-token", "needs advisories token"],
    ["threat-pack", "needs threat pack"],
    ["credential:openai_api_key", "needs secret openai_api_key"],
    ["harness:gemini", "harness gemini not wired"],
  ]) {
    const r = run(runSecurityCheck, {
      args: ["--sha", HEAD, "--refused", refused],
      env: { AUDIT_JOB_RESULT: "failure", AUDIT_RESULT: "" },
    });
    assert.equal(r.code, 0, r.err.join("\n"));
    assert.deepEqual(written(r), [["error", "factory/security", description]]);
    assert.deepEqual(r.output, ["state=error"]);
  }
});

test("security-check holds as before for an empty or unknown refusal (#687)", () => {
  for (const refused of ["", "credential:unknown_key", "7 critical findings"]) {
    const r = run(runSecurityCheck, {
      args: ["--sha", HEAD, "--refused", refused],
      env: { AUDIT_JOB_RESULT: "failure", AUDIT_RESULT: "held" },
    });
    assert.deepEqual(written(r), [["failure", "factory/security", "held for a maintainer"]]);
  }
});
