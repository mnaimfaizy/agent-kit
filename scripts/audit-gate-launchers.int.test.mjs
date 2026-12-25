// Reporting eligibility inside both Launchers: `stage audit` and `deep-scan`
// read the reporting policy at the commit they take their trusted files from,
// right after resolving it. A refusal is one fixed line and exit 20, before any
// sandbox, proxy, harness or model, and leaves no transcript or report. With no
// policy or a private one, the run is as before. Integration: it makes
// fixture repositories and answers every runtime CLI with a fake.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runnerFor } from "../cli/src/exec.mjs";
import { runDeepScan } from "../cli/src/deep-scan.mjs";
import { POLICY_PATH } from "../cli/src/security/audit-gate.mjs";
import { runStage as launch } from "../cli/src/stage.mjs";
import {
  AGENT_PLAYS,
  fakeModelApi,
  fakeTimers,
  git,
  isAgentStep,
  lifecycle,
  makeRepo,
  modelProbes,
  REAL_KEY,
  reportingHost,
  run,
  spawnAsyncFor,
  spawnFor,
  tarEntries,
  tmp,
  VALID,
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

// A run with no policy and one with a valid private policy, recorded in full and compared. The
// two repositories differ only in one file's path, `.gh/kit/other.json` against the policy, which
// sorts to the same place in a listing or an archive, its folders too.
const NO_POLICY = { ".gh/kit/other.json": PRIVATE_TEXT };
const AS_POLICY = {
  "workspace/.gh/": "workspace/.github/",
  "workspace/.gh/kit/": "workspace/.github/agent-kit/",
  "workspace/.gh/kit/other.json": `workspace/${POLICY_PATH}`,
};
const PRIVATE_POLICY = { [POLICY_PATH]: PRIVATE_TEXT };
const digest = (bytes) => (bytes ? createHash("sha256").update(bytes).digest("hex") : null);

/** The gate's Git reads at `commit`: one listing with no `.github`; the listings and the blob with a policy. */
function gateReads(dir, commit, policy) {
  const list = (path) => ["git", "-C", dir, "ls-tree", "--full-tree", "-z", commit, "--", path];
  if (!policy) return [list(".github")];
  const blob = git(dir, "rev-parse", `${commit}:${POLICY_PATH}`);
  return [
    ...[".github", ".github/agent-kit", POLICY_PATH].map(list),
    ["git", "-C", dir, "cat-file", "blob", blob],
  ];
}

/**
 * Everything a run did, the gate's reads at `at` taken out after they are checked exactly, and
 * each random value masked in its own form only: the folders and commit of this run, the fake
 * model API's port, the sandbox's random name, its expiry label, the subnet's random octets and
 * the placeholder key's random part.
 */
function recorded(res, { dir, at, policy, folder, api, commit = git(dir, "rev-parse", "HEAD") }) {
  const gate = gateReads(dir, commit, policy);
  // Both lists are cut by the same indices: one call recorded in one list only would shift them.
  assert.equal(res.calls.length, res.envs.length, "an environment for each call");
  assert.deepEqual(res.calls.slice(at, at + gate.length), gate, "the gate's reads, in place");
  const rest = (list) => list.filter((_, i) => i < at || i >= at + gate.length);
  // A tar on stdin as its entries, so the one renamed file and its folders compare by content.
  const stdin = (file) => {
    const bytes = readFileSync(join(res.host.dir, file));
    const entries = tarEntries(bytes);
    if (entries.length === 0) return digest(bytes);
    return entries.map((e) => [
      policy ? e.name : (AS_POLICY[e.name] ?? e.name),
      e.type,
      // The Launcher's own inputs as text, so their commit and paths are masked as the rest.
      e.name.startsWith("agent-kit/in/") ? e.data.toString("utf8") : digest(e.data),
    ]);
  };
  const read = (name) =>
    digest(existsSync(join(folder, name)) ? readFileSync(join(folder, name)) : null);
  const run = {
    code: res.code,
    calls: rest(res.calls),
    envs: rest(res.envs),
    shims: res.shims.map((c) => c.map((a) => (a?.stdin ? { stdin: stdin(a.stdin) } : a))),
    out: res.out,
    err: res.err,
    written: readdirSync(folder)
      .sort()
      .map((name) => [name, read(name)]),
    timers: res.timers.set.map((t) => t.ms),
    model: modelProbes(res.host),
    api: api.seen,
  };
  const text = JSON.stringify(run)
    .replaceAll(dir, "REPO")
    .replaceAll(folder, "FOLDER")
    .replaceAll(commit, "COMMIT")
    .replaceAll(commit.slice(0, 12), "COMMIT12")
    .replaceAll(new URL(api.url).host, "MODEL-API")
    .replace(/\b(agent-kit-deep-|agent-kit\.deep-scan=)[0-9a-f]{12}\b/g, "$1NAME")
    .replace(/\b(agent-kit\.deep-scan\.expires=)\d{10}\b/g, "$1TIME")
    .replace(/\b198\.1[89]\.\d{1,3}\.(?=\d)/g, "198.18.N.")
    .replace(/\b(placeholder)-[0-9a-f]{48}\b/g, "$1-KEY");
  // The host-side proxies' ports, as each relay forwards one: masked wherever they are named.
  const ports = new Set(
    [...text.matchAll(/"forward","(\d+)","127\.0\.0\.1","\1"/g)].map((m) => m[1]),
  );
  return JSON.parse(
    [...ports].reduce(
      (t, port, i) => t.replace(new RegExp(`\\b${port}\\b`, "g"), `PORT${i}`),
      text,
    ),
  );
}

// Names only where the runs differ: an environment holds the host's own variables.
function assertSameRun(none, priv) {
  assert.equal(none.code, 0);
  assert.ok(
    none.calls.some((c) => c[0] === "docker" && isAgentStep(c.slice(1))),
    "the harness started",
  );
  assert.deepEqual(none.model, [
    ["messages", 200],
    ["evil.example", 403],
  ]);
  assert.equal(none.api.length, 1);
  for (const key of Object.keys(none)) {
    const [a, b] = [none[key], priv[key]];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    const items = typeof a === "string" ? [a.split("\n"), String(b).split("\n")] : [a, b];
    const at = items[0].findIndex((v, i) => JSON.stringify(v) !== JSON.stringify(items[1][i]));
    assert.fail(`the runs differ in ${key} at ${at === -1 ? items[0].length : at}`);
  }
}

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

  it("runs as before with no policy or a valid private one: only the gate's reads differ", async () => {
    const runs = [];
    for (const [files, policy] of [
      [NO_POLICY, false],
      [PRIVATE_POLICY, true],
    ]) {
      const dir = auditRepo(files);
      const api = await fakeModelApi();
      const res = await runStage(dir, [], {
        host: stageHost({ extra: AGENT_PLAYS }),
        modelApi: api.url,
      });
      await api.close();
      // Right after `rev-parse --show-toplevel` and the commit's `rev-parse --verify`.
      runs.push(recorded(res, { dir, at: 2, policy, folder: res.outDir, api }));
    }
    assertSameRun(...runs);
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
  async function engine(dir, opts, host = stageHost()) {
    const calls = [];
    const envs = [];
    const out = [];
    const files = mkdtempSync(join(tmp, "engine-"));
    writeFileSync(join(files, "brief.md"), BRIEF);
    const timers = fakeTimers();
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
      timers,
      out: (s) => out.push(s),
      err: (s) => out.push(s),
      ...opts,
    });
    return {
      code,
      out: out.join("\n"),
      err: out.filter((l) => l.startsWith("REFUSED")).join("\n"),
      text: out.join("\n"),
      calls,
      envs,
      shims: calls.filter(([cmd]) => cmd !== "git"),
      written: readdirSync(files).filter((f) => f !== "brief.md"),
      host,
      timers,
      folder: files,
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

  it("runs as before with no policy or a valid private one: only the gate's reads differ", async () => {
    const runs = [];
    for (const [files, policy] of [
      [NO_POLICY, false],
      [PRIVATE_POLICY, true],
    ]) {
      const dir = auditRepo(files);
      const api = await fakeModelApi();
      const res = await engine(
        dir,
        { reportingKind: "orchestrate", repositoryId: SOURCE, modelApi: api.url },
        stageHost({ extra: AGENT_PLAYS }),
      );
      await api.close();
      runs.push(recorded(res, { dir, at: 2, policy, folder: res.folder, api }));
    }
    assertSameRun(...runs);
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

  it("runs as before with no policy or a valid private one: only the gate's reads differ", async () => {
    const runs = [];
    for (const [files, policy] of [
      [NO_POLICY, false],
      [PRIVATE_POLICY, true],
    ]) {
      const dir = makeRepo({ committed: { ".security/scan-recipe.yml": VALID, ...files } });
      const api = await fakeModelApi();
      const res = await run(dir, [], { host: reportingHost(AGENT_PLAYS), modelApi: api.url });
      await api.close();
      // Right after the default branch's tip is resolved.
      runs.push(recorded(res, { dir, at: 3, policy, folder: res.reportDir, api }));
    }
    assertSameRun(...runs);
  });
});
