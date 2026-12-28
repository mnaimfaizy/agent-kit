// `stage audit` with a start token: its seven options, the token's file read
// and deleted first, the Start proof for the checked-out head, and one of two
// outcomes, admitted or stopped with nothing started. An admitted run stops too,
// since no run can seal yet. Integration: it makes fixture repositories and
// tokens for the run, and answers every runtime CLI with a fake.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { main } from "../cli/src/cli.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import { createAuditGate, POLICY_PATH } from "../cli/src/security/audit-gate.mjs";
import { createReportingEligibility } from "../cli/src/security/eligibility.mjs";
import { runStage } from "../cli/src/stage.mjs";
import {
  fakeTimers,
  git,
  REAL_KEY,
  shimCalls,
  spawnAsyncFor,
  spawnFor,
  tmp,
  writeTree,
} from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, BRIEF, stageHost } from "./cli-stage-fixtures.mjs";
import {
  COMMIT,
  INSPECTED,
  NOW,
  OTHER,
  PLANTED,
  PREVIEW,
  PRIVATE_TEXT,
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
  trapRealFetch,
} from "./start-proof-fixtures.mjs";

trapRealFetch();
// The Launcher's own private folders land here, so a refusal that leaves one is seen.
const PRIVATE_DIRS = mkdtempSync(join(tmp, "private-"));
process.env.TMPDIR = PRIVATE_DIRS;

const KEY = makeKey();
const TOKEN_JOB = { ...JOB, repositoryId: String(SOURCE) };
const line = (reason) => `REFUSED  reporting eligibility: ${reason}`;
const CONFIDENTIAL = { [POLICY_PATH]: policyText("workflow") };
const REPO = auditRepo(CONFIDENTIAL);
const headOf = (dir) => git(dir, "rev-parse", "HEAD");
const goodToken = (dir, change = {}, subject = {}) => {
  const fields = fieldsAt(Date.now(), {
    job: TOKEN_JOB,
    subject: { ...SUBJECT, head: headOf(dir), ...subject },
  });
  return tokenOf(KEY, { ...fields, job_workflow_sha: COMMIT, ...change });
};

/** What the seven options and the rest of a sealed audit are, in a folder of the run's own. */
function prepared(dir, token) {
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

/** Runs the Launcher on `dir`; `opts` and `env` change what `prepared` gives. */
async function sealed({ dir = REPO, token = goodToken(dir), opts = {}, env = {}, before } = {}) {
  const run = prepared(dir, token);
  before?.(run);
  const given = { ...run.opts, ...(typeof opts === "function" ? opts(run.folder) : opts) };
  const host = stageHost();
  const calls = [];
  const envs = [];
  const out = [];
  const err = [];
  // Whether the token's file was still there when each command started.
  const held = [];
  const spawn = spawnFor(host, calls, envs);
  const code = await runStage({
    cwd: dir,
    runner: runnerFor("deep-scan", {
      spawn: (...args) => {
        held.push(existsSync(run.opts.startTokenPath));
        return spawn(...args);
      },
      spawnAsync: spawnAsyncFor(host, calls, undefined, envs),
    }),
    stage: "audit",
    provingRun: true,
    platform: host.platform,
    env: { ...run.env, ...env },
    signals: new EventEmitter(),
    modelApi: "http://127.0.0.1:9",
    timers: fakeTimers(),
    fetch: serving([KEY.jwk]),
    sealSeams: { qualify: () => ({ ok: true }) },
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    ...given,
  });
  const written = readdirSync(run.folder).filter((f) => !GIVEN.includes(f));
  const texts = [...out, ...err, JSON.stringify([calls, envs, shimCalls(host)])];
  for (const name of written.filter((f) => f === "summary.md")) {
    texts.push(readFileSync(join(run.folder, name), "utf8"));
  }
  assert.ok(token === null || !showsToken(texts, token), "no token value");
  assert.ok(!held.includes(true), "the token's file is gone before the first command");
  assert.deepEqual(readdirSync(PRIVATE_DIRS), [], "no private folder is left");
  return {
    code,
    err: err.join("\n"),
    text: [...out, ...err].join("\n"),
    calls,
    shims: shimCalls(host),
    written: written.filter((f) => f !== "summary.md"),
    folder: run.folder,
  };
}

function assertNothingStarted(res) {
  assert.ok(
    res.calls.every(([cmd]) => cmd === "git"),
    "only git ran",
  );
  assert.equal(res.shims.length, 0, "no runtime CLI was asked anything");
  assert.deepEqual(res.written, [], "the token's file is gone and nothing is written");
}
function assertStopped(res, reason) {
  assert.equal(res.code, 20);
  assert.ok(res.err === line(reason), `stderr is the one line for ${reason}`);
  assertNothingStarted(res);
  for (const id of PLANTED.filter((id) => id !== COMMIT)) {
    assert.ok(!res.text.includes(id), "a planted id reached a stream");
  }
}
function assertUsage(res, pattern) {
  assert.equal(res.code, 2);
  assert.ok(pattern.test(res.err), `the usage line fits ${pattern}`);
  assert.equal(res.calls.length, 0, "no command ran");
  assertNothingStarted(res);
}

/** A gate that answers `answer` and keeps what it was asked. */
function spyGate(answer) {
  const asked = [];
  return { asked, gate: (opts) => (asked.push(opts), answer) };
}
const admittingGate = () =>
  createAuditGate({
    eligibility: createReportingEligibility({
      stage: PREVIEW,
      verifier: fakeVerifier(admitting("workflow")),
      now: () => NOW,
    }).reportingEligibility,
    facts: INSPECTED.map((id) => ({ id, value: true })),
  });

const SEVEN = {
  startTokenPath: "--start-token-file",
  issue: "--issue",
  claim: "--claim",
  base: "--base",
  agePath: "--age",
  sealedPath: "--sealed",
  handoverPath: "--handover",
};

describe("the seven options go together", () => {
  for (const [name, flag] of Object.entries(SEVEN)) {
    it(`without ${flag} alone it is a usage error`, async () => {
      const res = await sealed({
        opts: { [name]: undefined },
        ...(name === "startTokenPath" ? { token: null } : {}),
      });
      assertUsage(res, new RegExp(`needs ${flag} too`));
    });

    it(`${flag} alone is a usage error, also beside --result`, async () => {
      const only = Object.fromEntries(Object.keys(SEVEN).map((k) => [k, undefined]));
      for (const resultPath of [undefined, "result.md"]) {
        const res = await sealed({
          token: name === "startTokenPath" ? "x" : null,
          opts: (folder) => ({
            ...only,
            [name]: name === "startTokenPath" ? join(folder, "token") : "x",
            resultPath,
          }),
        });
        assertUsage(res, new RegExp(`^${flag} needs --`));
      }
    });

    it(`${flag} is no option of another Stage`, async () => {
      const only = Object.fromEntries(Object.keys(SEVEN).map((k) => [k, undefined]));
      const res = await sealed({
        token: name === "startTokenPath" ? "x" : null,
        opts: (folder) => ({
          ...only,
          stage: "plan",
          resultPath: join(folder, "plan.md"),
          [name]: name === "startTokenPath" ? join(folder, "token") : "x",
        }),
      });
      assertUsage(res, new RegExp(`^stage plan takes no ${flag}\\.$`));
    });
  }

  it("needs --trusted-ref and --brief", async () => {
    assertUsage(await sealed({ opts: { trustedRef: undefined } }), /--trusted-ref/);
    assertUsage(await sealed({ opts: { briefPath: undefined } }), /needs --brief <file>\.$/);
  });

  for (const [name, flag] of [
    ["resultPath", "--result"],
    ["transcriptPath", "--transcript"],
    ["errorLogPath", "--error-log"],
    ["bundlePath", "--bundle"],
    ["usagePath", "--usage"],
  ]) {
    it(`takes no ${flag}`, async () => {
      const res = await sealed({ opts: (folder) => ({ [name]: join(folder, "other") }) });
      assertUsage(res, new RegExp(`takes no ${flag}:`));
    });
  }

  it("refuses a malformed issue, Claim or base, and repeats none", async () => {
    for (const opts of [
      { issue: "MARK-1" },
      { issue: "0" },
      { claim: "MARK 1" },
      { claim: "" },
      { base: "MARK" },
      { base: SUBJECT.base.slice(1) },
    ]) {
      const res = await sealed({ opts });
      assertUsage(res, /^--issue must be a number/);
      assert.ok(!res.err.includes("MARK"), "the value is not repeated");
    }
  });
});

describe("a usage error stays one, whatever the token's file held", () => {
  const late = {
    "an output that exists": [(f) => ({ sealedPath: join(f, "brief.md") }), /^--sealed .*exists/],
    "a hand-over that exists": [(f) => ({ handoverPath: join(f, "age") }), /^--handover .*exists/],
    "a folder that is not there": [
      (f) => ({ handoverPath: join(f, "no", "file") }),
      /^--handover .*does not exist/,
    ],
    "one file for both": [
      (f) => ({ handoverPath: join(f, "sealed") }),
      /^--sealed and --handover name the same file/,
    ],
    "a limit that is no number": [{ limitFlags: { "max-turns": "x" } }, /max-turns/],
    "a model that is no id": [{ model: "a b" }, /^--model/],
    "a brief that is not there": [(f) => ({ briefPath: join(f, "none") }), /^--brief/],
  };
  for (const [why, [opts, pattern]] of Object.entries(late)) {
    it(`${why}: exit 2, and the token's file is gone`, async () => {
      for (const token of [goodToken(REPO), "not a token", null]) {
        assertUsage(await sealed({ token, opts }), pattern);
      }
    });
  }
});

describe("the token's file", () => {
  it("that is missing, or cannot be read or deleted, is a failed proof", async (t) => {
    assertStopped(await sealed({ token: null }), "start-unproven");
    const folder = mkdtempSync(join(tmp, "folder-"));
    assertStopped(
      await sealed({ token: null, opts: { startTokenPath: folder } }),
      "start-unproven",
    );
    if (process.getuid?.() === 0) return t.diagnostic("root reads and deletes every file");
    const unreadable = await sealed({
      before: ({ opts }) => chmodSync(opts.startTokenPath, 0o000),
    });
    assertStopped(unreadable, "start-unproven");
  });

  it("that cannot be deleted is a failed proof, though the token would pass", async (t) => {
    if (process.getuid?.() === 0) return t.skip("root deletes every file");
    const locked = mkdtempSync(join(tmp, "locked-"));
    const path = join(locked, "token");
    writeFileSync(path, goodToken(REPO), { mode: 0o600 });
    chmodSync(locked, 0o500);
    const spy = spyGate({ refused: null });
    try {
      const res = await sealed({ token: null, opts: { startTokenPath: path, gate: spy.gate } });
      assertStopped(res, "start-unproven");
      assert.ok(existsSync(path), "the file could not be deleted");
      assert.equal(spy.asked.length, 0);
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it("is named from the folder the command runs in", async () => {
    const dir = auditRepo(CONFIDENTIAL);
    writeFileSync(join(dir, "token"), goodToken(dir), { mode: 0o600 });
    const res = await sealed({ dir, token: null, opts: { startTokenPath: "token" } });
    assertStopped(res, "dormant");
    assert.ok(!existsSync(join(dir, "token")));
  });
});

describe("the Start proof in the Launcher", () => {
  const now = Math.floor(Date.now() / 1000);
  const failing = {
    "another run": { token: () => goodToken(REPO, { run_id: "8800900101" }) },
    "a second attempt": {
      token: () => goodToken(REPO, { run_attempt: "2" }),
      env: { GITHUB_RUN_ATTEMPT: "2" },
    },
    "another head": { token: () => goodToken(REPO, {}, { head: "ab".repeat(20) }) },
    "another base": { opts: { base: "ab".repeat(20) } },
    "another issue": { opts: { issue: "4322" } },
    "another Claim": { opts: { claim: "another-claim" } },
    "a token issued over 15 minutes ago": {
      token: () => goodToken(REPO, { iat: now - 960, exp: now - 660 }),
    },
    "another key": { opts: { fetch: serving([makeKey().jwk]) } },
    "no key list": {
      opts: {
        fetch: async () => {
          throw new Error("no network");
        },
      },
    },
    "no job values": { env: { GITHUB_RUN_ID: undefined } },
    "a file that holds no token": { token: () => "not a token" },
  };
  for (const [why, { token, ...rest }] of Object.entries(failing)) {
    it(`fails for ${why}, and the gate is never asked`, async () => {
      const spy = spyGate({ refused: null });
      const opts = { gate: spy.gate, ...rest.opts };
      const res = await sealed({ ...rest, opts, ...(token ? { token: token() } : {}) });
      assertStopped(res, "start-unproven");
      assert.equal(spy.asked.length, 0);
    });
  }

  it("passes a token that expired, issued under 15 minutes ago", async () => {
    const token = goodToken(REPO, { iat: now - 840, exp: now - 540 });
    assertStopped(await sealed({ token }), "dormant");
  });

  it("is for the checked-out commit, and the policy is read at the trusted one", async () => {
    const dir = auditRepo();
    const trustedRef = headOf(dir);
    writeTree(dir, CONFIDENTIAL);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "the head adds a policy");
    assertStopped(await sealed({ dir, opts: { trustedRef } }), "not-in-force");
    assertStopped(await sealed({ dir }), "dormant");
    const token = goodToken(dir, {}, { head: trustedRef });
    assertStopped(await sealed({ dir, token, opts: { trustedRef } }), "start-unproven");
  });

  it("gives the gate the token's repository and commit, and no kind", async () => {
    const spy = spyGate({ refused: "dormant" });
    assertStopped(await sealed({ opts: { gate: spy.gate } }), "dormant");
    assert.equal(spy.asked.length, 1);
    const [asked] = spy.asked;
    assert.ok(asked.proof.source === SOURCE && asked.proof.commit === COMMIT, "the proof's values");
    assert.equal(asked.kind, "cli");
    assert.equal(asked.repositoryId, undefined);
    assert.equal(asked.commit, headOf(REPO));
    assert.deepEqual([asked.deepScan, asked.fixPass], [false, false]);
  });
});

describe("with a start token there are two outcomes only", () => {
  const cases = [
    ["no policy", {}, "not-in-force"],
    ["a private policy", { [POLICY_PATH]: PRIVATE_TEXT }, "not-in-force"],
    ["a confidential policy", CONFIDENTIAL, "dormant"],
    ["an engine's policy", { [POLICY_PATH]: policyText("orchestrate") }, "unsupported-profile"],
    [
      "another source's policy",
      { [POLICY_PATH]: policyText("workflow", { source: OTHER }) },
      "source-not-permitted",
    ],
    ["an invalid policy", { [POLICY_PATH]: "not json" }, "settings-invalid"],
  ];
  for (const [why, files, reason] of cases) {
    it(`${why} stops the run: ${reason}, exit 20, nothing started`, async () => {
      assertStopped(await sealed({ dir: auditRepo(files) }), reason);
    });
  }

  it("an admitted run stops as well, before anything starts, and never goes on as an audit", async () => {
    assertStopped(await sealed({ opts: { gate: admittingGate() } }), "admitted");
  });

  it("the admitting gate stops a run with no policy or a private one too", async () => {
    for (const files of [{}, { [POLICY_PATH]: PRIVATE_TEXT }]) {
      const res = await sealed({ dir: auditRepo(files), opts: { gate: admittingGate() } });
      assertStopped(res, "not-in-force");
    }
  });

  it("a binary that is not the pinned age stops it before any command: exit 1", async () => {
    for (const opts of [
      { sealSeams: undefined },
      { sealSeams: {} },
      { sealSeams: undefined, agePath: "/nowhere/age" },
      { sealSeams: { qualify: () => ({ ok: false }) } },
    ]) {
      const res = await sealed({ opts });
      assert.equal(res.code, 1);
      assert.match(res.err, /^REFUSED {2}--age does not name the pinned age binary\./);
      assert.equal(res.calls.length, 0);
      assertNothingStarted(res);
    }
  });

  it("a checkout with no trusted commit, or no credential, is refused as today: exit 1", async () => {
    for (const change of [
      { opts: { trustedRef: "no-such-ref" } },
      { env: { ANTHROPIC_API_KEY: undefined } },
      { env: { GH_TOKEN: "x" } },
    ]) {
      const res = await sealed(change);
      assert.equal(res.code, 1);
      assertNothingStarted(res);
    }
  });
});

describe("nothing but a token that passes makes the kind workflow", () => {
  const none = Object.fromEntries(Object.keys(SEVEN).map((k) => [k, undefined]));
  const plain = (folder) => ({
    ...none,
    resultPath: join(folder, "result.md"),
    transcriptPath: join(folder, "transcript.log"),
    errorLogPath: join(folder, "errors.log"),
  });

  it("a run without the options is a person's, whatever its environment holds", async () => {
    const env = {
      GITHUB_ACTIONS: "true",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_WORKFLOW_REF: `x/y/.github/workflows/factory-security.yml@refs/heads/trunk`,
      AGENT_KIT_REPORTING_KIND: "workflow",
      AGENT_KIT_START_TOKEN_FILE: "token",
      START_TOKEN_FILE: "token",
      AGENT_KIT_REPOSITORY_ID: String(SOURCE),
    };
    for (const gate of [undefined, admittingGate()]) {
      const opts = (folder) => ({ ...plain(folder), gate });
      assertStopped(await sealed({ token: null, opts, env }), "unsupported-profile");
    }
  });

  it("neither Launcher argument takes it, and an engine's run takes no token", async () => {
    await assert.rejects(
      sealed({ token: null, opts: (f) => ({ ...plain(f), reportingKind: "workflow" }) }),
      TypeError,
    );
    await assert.rejects(sealed({ opts: { reportingKind: "orchestrate" } }), TypeError);
  });

  it("no option names a kind, a source or a commit, beside the seven or alone", async () => {
    const { opts, env, folder } = prepared(REPO, goodToken(REPO));
    const seven = Object.entries(SEVEN).flatMap(([name, flag]) => [flag, opts[name]]);
    for (const flag of ["--kind", "--reporting-kind", "--source", "--commit", "--proof"]) {
      for (const args of [seven, []]) {
        const code = await main(["stage", "audit", ...args, flag, "workflow"], {
          cwd: REPO,
          env,
          stdout: () => {},
          stderr: () => {},
          spawn: () => assert.fail("a command ran"),
        });
        assert.equal(code, 2);
      }
    }
    assert.ok(existsSync(join(folder, "token")), "the Launcher was never reached");
  });
});

describe("the command line", () => {
  /** Runs the whole command with the options of `prepared`, changed by `change`. */
  async function command(change = {}, args = []) {
    const run = prepared(REPO, goodToken(REPO));
    const values = { ...run.opts, ...change(run.folder) };
    const flags = { ...SEVEN, briefPath: "--brief", trustedRef: "--trusted-ref" };
    const err = [];
    const ran = [];
    const code = await main(
      [
        "stage",
        "audit",
        "--proving-run",
        ...Object.entries(flags).flatMap(([name, flag]) => [flag, values[name]]),
        ...args,
      ],
      {
        cwd: REPO,
        env: run.env,
        platform: "linux",
        stdout: () => {},
        stderr: (s) => err.push(s),
        spawn: (cmd) => {
          ran.push(cmd);
          return { status: 1, stdout: "", stderr: "" };
        },
      },
    );
    assert.equal(ran.length, 0, "no command ran");
    assert.ok(!existsSync(run.opts.startTokenPath), "the token's file is gone");
    return { code, err: err.join("\n") };
  }

  it("hands each option to its own place", async () => {
    const cases = [
      [() => ({ issue: "x" }), 2, /^--issue must be/],
      [() => ({ claim: "a b" }), 2, /^--issue must be/],
      [() => ({ base: "main" }), 2, /^--issue must be/],
      [(f) => ({ sealedPath: join(f, "brief.md") }), 2, /^--sealed .*brief\.md already exists/],
      [(f) => ({ handoverPath: join(f, "age") }), 2, /^--handover .*age already exists/],
      // With all in place, the stand-in for age is what stops the real check.
      [() => ({}), 1, /^REFUSED {2}--age does not name the pinned age binary/],
    ];
    for (const [i, [change, code, pattern]] of cases.entries()) {
      const res = await command(change);
      assert.equal(res.code, code, `case ${i}`);
      assert.ok(pattern.test(res.err), `case ${i}: the line fits`);
    }
  });

  it("refuses each forbidden option beside the seven", async () => {
    for (const flag of ["--result", "--transcript", "--error-log", "--bundle", "--usage"]) {
      const res = await command(() => ({}), [flag, "other"]);
      assert.equal(res.code, 2);
      assert.ok(res.err.includes(`takes no ${flag}:`), flag);
    }
  });

  it("deep-scan takes none of the seven", async () => {
    for (const flag of Object.values(SEVEN)) {
      const err = [];
      const io = { cwd: REPO, env: {}, stdout: () => {}, stderr: (s) => err.push(s) };
      assert.equal(await main(["deep-scan", flag, "x"], io), 2);
      assert.ok(err.join("\n").startsWith(`deep-scan does not take ${flag}`), flag);
    }
  });
});
