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

function run(fn, { args, gh, env = {}, event }) {
  const lines = { out: [], err: [], output: [] };
  const ghCalls = [];
  const code = fn({
    gh: (a) => (ghCalls.push(a), gh ? gh(a) : { status: 0, stdout: "{}", stderr: "" }),
    env: { ...baseEnv, ...env },
    args,
    out: (l) => lines.out.push(l),
    err: (l) => lines.err.push(l),
    appendOutput: (l) => lines.output.push(l),
    readEvent: () => {
      if (event === undefined) throw new Error("no event payload");
      return JSON.stringify(event);
    },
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

test("security-check writes the held text for a valid held result", () => {
  for (const env of [
    { AUDIT_JOB_RESULT: "success", AUDIT_RESULT: "held" },
    { AUDIT_JOB_RESULT: "success", AUDIT_RESULT: "suggest" },
  ]) {
    const r = check(env);
    assert.equal(r.code, 0, r.err.join("\n"));
    assert.deepEqual(written(r), [["failure", "factory/security", "held for a maintainer"]]);
    assert.deepEqual(r.output, ["state=failure"]);
  }
});

test("security-check writes `no audit result` for a run that left no valid result", () => {
  for (const env of [
    { AUDIT_JOB_RESULT: "success", AUDIT_RESULT: "incomplete" },
    { AUDIT_JOB_RESULT: "success", AUDIT_RESULT: "" },
    { AUDIT_JOB_RESULT: "failure", AUDIT_RESULT: "held" },
    { AUDIT_JOB_RESULT: "cancelled", AUDIT_RESULT: "" },
    { AUDIT_JOB_RESULT: "skipped", AUDIT_RESULT: "" },
    {},
  ]) {
    const r = check(env);
    assert.equal(r.code, 0, r.err.join("\n"));
    assert.deepEqual(written(r), [["failure", "factory/security", "no audit result"]]);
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
    ["reporting-eligibility", "needs reporting eligibility"],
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

test("security-check reads an empty or unknown refusal as no refusal (#687)", () => {
  for (const refused of ["", "credential:unknown_key", "7 critical findings"]) {
    const r = run(runSecurityCheck, {
      args: ["--sha", HEAD, "--refused", refused],
      env: { AUDIT_JOB_RESULT: "failure", AUDIT_RESULT: "held" },
    });
    assert.deepEqual(written(r), [["failure", "factory/security", "no audit result"]]);
  }
});

// The check names its Claim: the dispatch's `claim` input as the fragment of
// the run's link, and nothing from a value that is not plain.
const EVENT_ENV = { GITHUB_EVENT_PATH: "/event.json" };
const urlOf = (call) => call.find((x) => x.startsWith("target_url="))?.slice(11);
const RUN = "https://github.com/o/r/actions/runs/4242";

test("the pending status and the answer carry the Claim's nonce in their link", () => {
  const event = { inputs: { claim: "c0ffee.1" } };
  const start = run(runSecurityStart, { args: ["--sha", HEAD], env: EVENT_ENV, event });
  assert.equal(urlOf(start.ghCalls[0]), `${RUN}#c0ffee.1`);
  const answer = run(runSecurityCheck, {
    args: ["--sha", HEAD],
    env: { ...EVENT_ENV, AUDIT_JOB_RESULT: "success", AUDIT_RESULT: "clean" },
    event,
  });
  assert.equal(urlOf(answer.ghCalls.at(-1)), `${RUN}#c0ffee.1`);
});

test("a nonce that is not a plain value, or no payload, leaves the link as the run's", () => {
  for (const event of [{ inputs: { claim: "x y" } }, { inputs: { claim: "a#b" } }, {}, undefined]) {
    const r = run(runSecurityStart, { args: ["--sha", HEAD], env: EVENT_ENV, event });
    assert.equal(urlOf(r.ghCalls[0]), RUN, JSON.stringify(event));
  }
});

test("an Orchestrate `--run-url` naming the Claim is written as given", () => {
  const url = "https://github.com/o/r/pull/12#n1";
  const r = run(runSecurityCheck, {
    args: ["--sha", HEAD, "--run-url", url],
    env: { AUDIT_JOB_RESULT: "success", AUDIT_RESULT: "incomplete" },
  });
  assert.equal(urlOf(r.ghCalls.at(-1)), url);
  assert.deepEqual(written(r).at(-1), ["failure", "factory/security", "no audit result"]);
});

// The write rule: newest first, by status id; the engine is the creator of this run's own `pending`.
const status = (id, state, claim, login = "github-actions[bot]") => ({
  id,
  context: "factory/security",
  state,
  description: state === "pending" ? "security started" : "passed",
  target_url: claim ? `${RUN}#${claim}` : RUN,
  creator: { login },
});
const guarded = (statuses, { read = 0 } = {}) =>
  run(runSecurityCheck, {
    args: ["--sha", HEAD],
    env: { ...EVENT_ENV, AUDIT_JOB_RESULT: "cancelled", AUDIT_RESULT: "" },
    event: { inputs: { claim: "old" } },
    gh: (a) =>
      a[1].includes("/commits/")
        ? { status: read, stdout: JSON.stringify([statuses]), stderr: "" }
        : { status: 0, stdout: "{}", stderr: "" },
  });
const wrote = (r) => r.ghCalls.some((a) => a[1].includes("/statuses/"));

test("security-check writes nothing when another Claim's status is newer than its own pending", () => {
  const r = guarded([status(3, "pending", "new"), status(1, "pending", "old")]);
  assert.equal(r.code, 0);
  assert.equal(wrote(r), false);
  // A newer answer naming another Claim also stops it.
  assert.equal(wrote(guarded([status(4, "success", "new"), status(1, "pending", "old")])), false);
});

test("security-check writes when its own pending is the newer one, or the other names no Claim", () => {
  // A second Claim on one head writes over the first run's answer.
  assert.equal(wrote(guarded([status(2, "pending", "old"), status(1, "success", "new")])), true);
  assert.equal(wrote(guarded([status(3, "pending", ""), status(1, "pending", "old")])), true);
  // Someone else's status naming another Claim is not the engine's.
  assert.equal(
    wrote(guarded([status(3, "pending", "new", "someone"), status(1, "pending", "old")])),
    true,
  );
});

test("security-check writes when its own pending is missing or the read fails", () => {
  assert.equal(wrote(guarded([status(3, "pending", "new")])), true);
  assert.equal(wrote(guarded([], { read: 1 })), true);
});

test("security-check reads a reporting-eligibility refusal before the `incomplete` result (#1172)", () => {
  const r = run(runSecurityCheck, {
    args: ["--sha", HEAD, "--refused", "reporting-eligibility"],
    env: { AUDIT_JOB_RESULT: "failure", AUDIT_RESULT: "incomplete" },
  });
  assert.equal(r.code, 0, r.err.join("\n"));
  assert.deepEqual(written(r), [["error", "factory/security", "needs reporting eligibility"]]);
});
