// Reporting eligibility inside both Launchers: `stage audit` and `deep-scan`
// read the reporting policy at the commit they take their trusted files from,
// right after resolving it. A refusal is one fixed line and exit 20, before any
// sandbox, proxy, harness or model, and leaves no transcript or report. With no
// policy or a private one, the run is as before. Integration: it makes
// fixture repositories and answers every runtime CLI with a fake.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runnerFor } from "../cli/src/exec.mjs";
import { runDeepScan } from "../cli/src/deep-scan.mjs";
import { POLICY_PATH } from "../cli/src/security/audit-gate.mjs";
import { runStage as launch } from "../cli/src/stage.mjs";
import {
  fakeTimers,
  git,
  isAgentStep,
  lifecycle,
  makeRepo,
  REAL_KEY,
  reportingHost,
  run,
  spawnAsyncFor,
  spawnFor,
  tmp,
  VALID,
  verb,
  verifyArgs,
  verifyHost,
  verifyRepo,
  writeTree,
} from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, BRIEF, runStage, stageHost } from "./cli-stage-fixtures.mjs";
import {
  DESTINATION,
  OTHER,
  OWNER,
  PRIVATE_TEXT,
  PUBLISHER,
  SOURCE,
  policyText,
} from "./reporting-eligibility-fixtures.mjs";

const ACCOUNT = 7340021;
const PLANTED = [SOURCE, DESTINATION, OTHER, OWNER, PUBLISHER, ACCOUNT].map(String);
const OPERATORS = [{ account: ACCOUNT, from: 1_767_225_600_000 }];
const confidential = (profile = "workflow", extra = {}) =>
  policyText(profile, { operators: OPERATORS, ...extra });
const line = (reason) => `REFUSED  reporting eligibility: ${reason}`;

// Messages name no stream, so a failing assertion prints no planted id either.
function assertRefused(res, reason) {
  assert.equal(res.code, 20);
  assert.ok(res.err === line(reason), `stderr is the one line for ${reason}`);
  const seen = JSON.stringify([res.text, res.calls, res.envs, res.shims]);
  for (const id of PLANTED) assert.ok(!seen.includes(id), "a planted id reached a stream or call");
  assert.ok(
    res.calls.every(([cmd]) => cmd === "git"),
    "only git ran",
  );
  assert.equal(res.shims.length, 0, "no runtime CLI was asked anything");
  for (const key of ["transcript", "result", "errorLog", "bundle"]) {
    assert.equal(res[key] ?? null, null, `no ${key}`);
  }
}

const GITHUB_ENV = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY_ID: String(SOURCE),
  GITHUB_REPOSITORY: "synthetic-owner/synthetic-name",
  GITHUB_WORKFLOW_REF:
    "synthetic-owner/synthetic-name/.github/workflows/security-audit-reusable.yml@refs/heads/main",
  GITHUB_JOB_WORKFLOW_REF: "x",
  GITHUB_EVENT_NAME: "pull_request",
  AGENT_KIT_REPORTING_KIND: "orchestrate",
  AGENT_KIT_REPOSITORY_ID: String(SOURCE),
};

describe("stage audit: Reporting eligibility at the trusted commit", () => {
  for (const [profile, args] of [
    ["workflow", []],
    ["orchestrate", []],
    ["workflow", ["--untracked"]],
  ]) {
    it(`refuses a valid confidential ${profile} policy as cli: exit 20, nothing started`, async () => {
      const res = await runStage(auditRepo({ [POLICY_PATH]: confidential(profile) }), args);
      assertRefused(res, "unsupported-profile");
    });
  }

  it("asks the Fix pass and still refuses as cli", async () => {
    const res = await runStage(auditRepo({ [POLICY_PATH]: confidential() }), [], { bundle: true });
    assertRefused(res, "unsupported-profile");
  });

  it("checks as cli whatever the environment holds, GITHUB_* included", async () => {
    const env = { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, ...GITHUB_ENV };
    const res = await runStage(auditRepo({ [POLICY_PATH]: confidential("orchestrate") }), [], {
      env,
    });
    assertRefused(res, "unsupported-profile");
  });

  it("takes no option that names a kind or a repository", async () => {
    for (const flag of ["--reporting-kind", "--kind", "--repository-id"]) {
      const res = await runStage(auditRepo({ [POLICY_PATH]: confidential() }), [flag, "x"]);
      assert.equal(res.code, 2);
      assert.equal(res.shims.length, 0);
    }
  });

  for (const [why, text, reason] of [
    ["an invalid policy", "not json", "settings-invalid"],
    [
      "a policy without operators",
      policyText("workflow", { operators: undefined }),
      "settings-invalid",
    ],
    [
      "a conflicting operator",
      confidential("workflow", { operators: [{ account: PUBLISHER, from: 1 }] }),
      "settings-conflict",
    ],
  ]) {
    it(`refuses ${why}: ${reason}`, async () => {
      assertRefused(await runStage(auditRepo({ [POLICY_PATH]: text })), reason);
    });
  }

  it("refuses a policy that is a link: trusted-settings-unknown", async () => {
    const dir = auditRepo({ "real.json": PRIVATE_TEXT });
    writeTree(dir, { ".github/agent-kit/.keep": "" });
    symlinkSync("../../real.json", join(dir, POLICY_PATH));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "link");
    assertRefused(await runStage(dir), "trusted-settings-unknown");
  });

  it("reads the policy at --trusted-ref, not at the head or in the working tree", async () => {
    const dir = auditRepo();
    const trusted = git(dir, "rev-parse", "HEAD");
    writeTree(dir, { [POLICY_PATH]: confidential() });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "the head adds a policy");
    const res = await runStage(dir, ["--trusted-ref", trusted]);
    assert.equal(res.code, 0);
    assert.ok(lifecycle(res).some(isAgentStep));

    const held = auditRepo({ [POLICY_PATH]: confidential() });
    const policyAt = git(held, "rev-parse", "HEAD");
    git(held, "rm", "-q", POLICY_PATH);
    git(held, "commit", "-qm", "the head removes it");
    assertRefused(await runStage(held, ["--trusted-ref", policyAt]), "unsupported-profile");
  });

  it("ignores a policy in the working tree alone", async () => {
    const dir = auditRepo();
    writeTree(dir, { [POLICY_PATH]: confidential() });
    const res = await runStage(dir, ["--untracked"]);
    assert.equal(res.code, 0);
  });

  it("keeps today's message and exit for a trusted ref that is not a commit", async () => {
    const res = await runStage(auditRepo({ [POLICY_PATH]: confidential() }), [
      "--trusted-ref",
      "no-such-ref",
    ]);
    assert.equal(res.code, 1);
    assert.match(res.err, /^REFUSED {2}The trusted ref no-such-ref is not a commit/m);
    assert.doesNotMatch(res.err, /reporting eligibility/);
  });

  it("keeps the checks before the commit: a usage error stays exit 2", async () => {
    const res = await runStage(auditRepo({ [POLICY_PATH]: confidential() }), ["--max-turns", "x"]);
    assert.equal(res.code, 2);
  });

  it("runs as before with no policy or a valid private one", async () => {
    const runs = [];
    // The same number of files in each, so only the policy's place differs.
    for (const files of [{ "docs/other.json": PRIVATE_TEXT }, { [POLICY_PATH]: PRIVATE_TEXT }]) {
      const res = await runStage(auditRepo(files));
      assert.equal(res.code, 0);
      runs.push({
        steps: lifecycle(res).map(verb),
        result: res.result?.toString("utf8"),
        out: res.out
          .split("\n")
          .filter((l) => !l.includes(tmp))
          .map((l) =>
            l
              .replace(/agent-kit-deep-[0-9a-f]{12}/g, "NAME")
              .replace(/ of [0-9a-f]{12} /, " of COMMIT "),
          ),
        err: res.err,
      });
    }
    assert.deepEqual(runs[1], runs[0]);
  });

  it("gates only the audit: another Stage is not checked", async () => {
    const res = await runStage(auditRepo({ [POLICY_PATH]: confidential() }), [], {
      command: ["stage", "plan"],
      host: stageHost({ resultName: "plan.md", report: "## Agent plan\n\nnothing\n" }),
    });
    assert.notEqual(res.code, 20);
    assert.doesNotMatch(res.err, /reporting eligibility/);
  });
});

describe("the Launcher as the engine calls it", () => {
  async function engine(dir, opts) {
    const host = stageHost();
    const calls = [];
    const envs = [];
    const out = [];
    const files = mkdtempSync(join(tmp, "engine-"));
    writeFileSync(join(files, "brief.md"), BRIEF);
    const code = await launch({
      cwd: dir,
      runner: runnerFor("deep-scan", {
        spawn: spawnFor(host, calls, envs),
        spawnAsync: spawnAsyncFor(host, calls, undefined, envs),
      }),
      stage: "audit",
      briefPath: join(files, "brief.md"),
      resultPath: join(files, "result.md"),
      transcriptPath: join(files, "transcript.log"),
      errorLogPath: join(files, "errors.log"),
      provingRun: true,
      platform: host.platform,
      env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY },
      signals: new EventEmitter(),
      modelApi: "http://127.0.0.1:9",
      timers: fakeTimers(),
      out: (s) => out.push(s),
      err: (s) => out.push(s),
      ...opts,
    });
    return {
      code,
      err: out.filter((l) => l.startsWith("REFUSED")).join("\n"),
      text: out.join("\n"),
      calls,
      envs,
      shims: calls.filter(([cmd]) => cmd !== "git"),
      written: readdirSync(files).filter((f) => f !== "brief.md"),
      host,
    };
  }

  const orchestrate = () => auditRepo({ [POLICY_PATH]: confidential("orchestrate") });

  for (const [why, opts, reason] of [
    ["the engine's own id", { reportingKind: "orchestrate", repositoryId: SOURCE }, "dormant"],
    [
      "another repository's id",
      { reportingKind: "orchestrate", repositoryId: OTHER },
      "source-not-permitted",
    ],
    ["no kind", { repositoryId: SOURCE }, "unsupported-profile"],
  ]) {
    it(`checks the kind and id it is given: ${why} is ${reason}`, async () => {
      const res = await engine(orchestrate(), opts);
      assertRefused(res, reason);
      assert.deepEqual(res.written, []);
    });
  }

  it("asks a Fix pass and refuses unsupported-combination", async () => {
    const dir = orchestrate();
    const folder = mkdtempSync(join(tmp, "bundle-"));
    const res = await engine(dir, {
      reportingKind: "orchestrate",
      repositoryId: SOURCE,
      bundlePath: join(folder, "fix.bundle"),
    });
    assertRefused(res, "unsupported-combination");
    assert.equal(existsSync(join(folder, "fix.bundle")), false);
  });

  it("refuses a workflow profile on the engine: unsupported-profile", async () => {
    const res = await engine(auditRepo({ [POLICY_PATH]: confidential("workflow") }), {
      reportingKind: "orchestrate",
      repositoryId: SOURCE,
    });
    assertRefused(res, "unsupported-profile");
  });

  it("runs as before with no policy, whatever kind and id it is given", async () => {
    const res = await engine(auditRepo(), { reportingKind: "orchestrate", repositoryId: OTHER });
    assert.equal(res.code, 0);
  });

  it("with no usable id from the repository read, refuses a confidential policy and runs without one", async () => {
    const refused = await engine(orchestrate(), {
      reportingKind: "orchestrate",
      repositoryId: null,
    });
    assertRefused(refused, "input-invalid");
    assert.deepEqual(refused.written, []);
    for (const dir of [auditRepo(), auditRepo({ [POLICY_PATH]: PRIVATE_TEXT })]) {
      const res = await engine(dir, { reportingKind: "orchestrate", repositoryId: null });
      assert.equal(res.code, 0);
      assert.doesNotMatch(res.text, /reporting eligibility/);
    }
  });
});

describe("deep-scan: Reporting eligibility at the default branch's tip", () => {
  it("refuses a valid confidential policy as cli: exit 20, nothing started, no report", async () => {
    for (const profile of ["workflow", "orchestrate"]) {
      const dir = makeRepo({
        committed: { ".security/scan-recipe.yml": VALID, [POLICY_PATH]: confidential(profile) },
      });
      const res = await run(dir, [], { host: reportingHost() });
      assertRefused(res, "unsupported-profile");
      assert.deepEqual(readdirSync(res.reportDir), []);
    }
  });

  it("checks as cli whatever the environment holds, GITHUB_* included", async () => {
    const dir = makeRepo({
      committed: { ".security/scan-recipe.yml": VALID, [POLICY_PATH]: confidential("orchestrate") },
    });
    const env = { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, ...GITHUB_ENV };
    const res = await run(dir, [], { host: reportingHost(), env });
    assertRefused(res, "unsupported-profile");
  });

  it("asks as a Deep scan: called as the engine would, it is refused `deep-scan`", async () => {
    const dir = makeRepo({
      committed: { ".security/scan-recipe.yml": VALID, [POLICY_PATH]: confidential("orchestrate") },
    });
    const host = reportingHost();
    const calls = [];
    const envs = [];
    const out = [];
    const errs = [];
    const reportDir = mkdtempSync(join(tmp, "report-"));
    const code = await runDeepScan({
      cwd: dir,
      runner: runnerFor("deep-scan", {
        spawn: spawnFor(host, calls, envs),
        spawnAsync: spawnAsyncFor(host, calls, undefined, envs),
      }),
      provingRun: true,
      reportingKind: "orchestrate",
      repositoryId: SOURCE,
      platform: host.platform,
      env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY },
      signals: new EventEmitter(),
      modelApi: "http://127.0.0.1:9",
      timers: fakeTimers(),
      reportDir,
      out: (s) => out.push(s),
      err: (s) => errs.push(s),
    });
    assertRefused(
      {
        code,
        err: errs.join("\n"),
        text: [...out, ...errs].join("\n"),
        calls,
        envs,
        shims: calls.filter(([cmd]) => cmd !== "git"),
      },
      "deep-scan",
    );
    assert.deepEqual(readdirSync(reportDir), []);
  });

  it("refuses a Verification run too", async () => {
    const dir = verifyRepo({ committed: { [POLICY_PATH]: confidential() } });
    const res = await run(dir, verifyArgs(), { host: verifyHost() });
    assertRefused(res, "unsupported-profile");
  });

  it("refuses before reading the recipe, but after the commit is resolved", async () => {
    const dir = makeRepo({ committed: { [POLICY_PATH]: "not json" }, adopted: false });
    assertRefused(await run(dir), "settings-invalid");
    const none = makeRepo({ committed: { [POLICY_PATH]: confidential() } });
    const res = await run(none, ["--default-branch", "trunk"]);
    assert.equal(res.code, 1);
    assert.match(res.err, /^REFUSED {2}No local branch trunk/m);
  });

  it("ignores a policy in the working tree, or on a branch it does not read", async () => {
    const dir = makeRepo({
      committed: { ".security/scan-recipe.yml": VALID },
      working: { [POLICY_PATH]: confidential() },
    });
    assert.equal((await run(dir, [], { host: reportingHost() })).code, 0);
    const fix = verifyRepo({ fix: { [POLICY_PATH]: confidential() } });
    assert.equal((await run(fix, verifyArgs(), { host: verifyHost() })).code, 0);
  });

  it("runs as before with no policy or a valid private one", async () => {
    const runs = [];
    for (const files of [{}, { [POLICY_PATH]: PRIVATE_TEXT }]) {
      const dir = makeRepo({ committed: { ".security/scan-recipe.yml": VALID, ...files } });
      const res = await run(dir, [], { host: reportingHost() });
      assert.equal(res.code, 0);
      runs.push(lifecycle(res).map(verb));
    }
    assert.deepEqual(runs[1], runs[0]);
  });
});
