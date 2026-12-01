// Contract for `agent-kit stage audit` (cli/): the static security audit as a
// CI Stage through the Launcher (ADRs 0024, 0025 and 0028). It refuses an
// unknown harness, a pair below `tried` outside a Proving run and a missing
// credential before anything runs; runs the harness in the sandbox behind the
// model proxy, its environment the launch plan's alone; judges completion from
// the exit code and a valid Stage result; bounds the run by a wall clock and
// the proxy's token cap; and writes the result and the raw transcript to the
// files it is given, printing nothing the agent shaped in GitHub Actions.
// What is copied in is held by cli-stage-workspace.test.mjs.

import assert from "node:assert/strict";
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { claudeCode } from "../cli/src/harness/claude-code.mjs";
import { readHarnesses } from "../cli/src/harness/facts.mjs";
import {
  agentCall,
  briefOf,
  claudeLine,
  copiedIn,
  docker,
  fakeModelApi,
  fakeTimers,
  fireOn,
  isAgentStep,
  lifecycle,
  makeHost,
  MINUTE,
  nextId,
  REAL_KEY,
  tmp,
} from "./cli-deep-scan-fixtures.mjs";
import {
  AUDIT_REPORT,
  auditRepo,
  BRIEF,
  ERROR_OUTPUT,
  OAUTH_TOKEN,
  OPENAI_KEY,
  runStage,
  stageHost,
  TRANSCRIPT,
} from "./cli-stage-fixtures.mjs";

const CODEX = { PATH: "/usr/bin", OPENAI_API_KEY: OPENAI_KEY };
const shipped = (harness) => readHarnesses().harnesses[harness].supportLevels["security-audit"];

describe("agent-kit stage audit: completion", () => {
  it("runs the Stage in the sandbox and writes the result: exit 0", async () => {
    const res = await runStage(auditRepo());
    assert.equal(res.code, 0, res.text);
    assert.equal(res.result.toString("utf8"), AUDIT_REPORT);
    const calls = lifecycle(res);
    assert.ok(calls.some((a) => a[0] === "run" && a.includes("runsc")));
    assert.ok(calls.some(isAgentStep));
    assert.ok(
      calls.some((a) => a[0] === "rm" && a.includes("--volumes")),
      "torn down",
    );
  });

  for (const [why, report] of [
    ["no result", null],
    ["an empty one", ""],
    ["one that is not an audit report", "audit complete: 0 findings\n"],
  ]) {
    it(`fails when the harness exits 0 with ${why}`, async () => {
      const res = await runStage(auditRepo(), [], { host: stageHost({ report }) });
      assert.equal(res.code, 1, res.text);
      assert.equal(res.result, null);
      assert.match(res.err, /^FAILED {2}.*Stage result/m);
      assert.ok(res.transcript, "the transcript still comes out");
    });
  }

  it("fails when the harness exits with an error, valid result or not", async () => {
    const host = stageHost({ extra: { "~set -eu": { status: 1, stderr: "boom" } } });
    const res = await runStage(auditRepo(), [], { host });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /The agent step exited 1/);
  });

  it("stops at the wall clock: exit 3, the result marked", async () => {
    const timers = fakeTimers();
    const host = stageHost({ extra: { "~set -eu": { hang: true } } });
    const res = await runStage(auditRepo(), ["--scan-minutes", "7"], {
      host,
      timers,
      onSpawn: fireOn(timers, 7 * MINUTE, (cmd, args) => isAgentStep(args)),
    });
    assert.equal(res.code, 3, res.text);
    assert.match(res.out, /^Stopped: wall clock/m);
    assert.match(res.result.toString("utf8"), /^- \*\*Stopped:\*\* wall clock$/m);
  });

  it("reports a turn cap on a harness whose adapter declares it", async () => {
    const marker = "agent-kit-deep-scan: Claude Code reached its turn limit\n";
    const host = stageHost({ extra: { "~set -eu": { status: 1, stdout: marker } } });
    const res = await runStage(auditRepo(), ["--max-turns", "9"], { host });
    assert.equal(res.code, 3, res.text);
    assert.match(res.err, /^Stopped: turns/m);
    assert.match(claudeLine(agentCall(lifecycle(res))), /--max-turns 9/);
  });

  it("names no turn cap on a harness that declares none", async () => {
    const res = await runStage(auditRepo(), ["--harness", "codex"], { env: CODEX });
    assert.equal(res.code, 0, res.text);
    assert.doesNotMatch(res.text, /\d+ turns|turn limit:/);
    assert.match(res.out, /no turn limit/);
    assert.doesNotMatch(agentCall(lifecycle(res)).at(-1), /max-turns/);
  });

  it("is bounded by the model proxy's token cap: exit 3, the result marked", async () => {
    const api = await fakeModelApi();
    try {
      const host = stageHost({ extra: { "~set -eu": { model: 3 } } });
      const res = await runStage(auditRepo(), ["--max-tokens", "1"], { host, modelApi: api.url });
      assert.equal(res.code, 3, res.text);
      assert.match(res.out, /^Limits: .*1 tokens/m);
      assert.match(res.err, /^Stopped: tokens/m);
      assert.match(res.result.toString("utf8"), /^- \*\*Stopped:\*\* tokens$/m);
    } finally {
      await api.close();
    }
  });
});

describe("agent-kit stage audit: the sandbox's environment", () => {
  const RUNNER_SECRETS = {
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.example/CANARY-url",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "CANARY-oidc-token",
    ACTIONS_RUNTIME_TOKEN: "CANARY-runtime-token",
    GITHUB_REPOSITORY: "CANARY-owner/repo",
    SOME_OTHER_SECRET: "CANARY-secret",
  };

  it("is the launch plan's alone: nothing of the runner's reaches the sandbox", async () => {
    const res = await runStage(auditRepo(), [], {
      env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, ...RUNNER_SECRETS },
    });
    assert.equal(res.code, 0, res.text);
    const call = agentCall(lifecycle(res));
    const given = call.filter((a, i) => call[i - 1] === "--env");
    const [credential, traffic] = given;
    assert.match(credential, /^ANTHROPIC_API_KEY=agent-kit-deep-scan-placeholder-[0-9a-f]{48}$/);
    assert.equal(traffic, "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1");
    assert.equal(given.length, claudeCode().launch.env.length);
    const everything = JSON.stringify([
      lifecycle(res),
      copiedIn(res).map((e) => e.data.toString("utf8")),
    ]);
    for (const value of [REAL_KEY, ...Object.values(RUNNER_SECRETS)]) {
      assert.ok(!everything.includes(value), `${value.slice(0, 12)} stays outside the sandbox`);
    }
  });

  for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "github_token"]) {
    it(`refuses to start with ${name} in its environment`, async () => {
      const res = await runStage(auditRepo(), [], {
        env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, [name]: "ghs_CANARY" },
      });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, /GitHub token must never reach the sandbox/);
      assert.deepEqual(res.shims, []);
      assert.ok(!res.text.includes("ghs_CANARY"));
    });
  }

  it("gives no command it runs the model credential", async () => {
    const res = await runStage(auditRepo());
    assert.ok(res.envs.length > 0);
    for (const env of res.envs) assert.notEqual(env.ANTHROPIC_API_KEY, REAL_KEY);
  });
});

describe("agent-kit stage audit: the transcript", () => {
  it("goes raw to the file it names, and its error output to the other", async () => {
    const res = await runStage(auditRepo());
    assert.deepEqual(res.transcript, Buffer.from(TRANSCRIPT));
    assert.equal(res.errorLog.toString("utf8"), ERROR_OUTPUT);
    assert.doesNotMatch(res.text, /TRANSCRIPT-MARKER|ERROR-OUTPUT-MARKER/);
  });

  it("never decides the outcome: a stream that claims success saves no run", async () => {
    const res = await runStage(auditRepo(), [], { host: stageHost({ report: null }) });
    assert.equal(res.code, 1, res.text);
  });

  it("comes out when the agent step fails, and nothing of it is printed in CI", async () => {
    const host = stageHost({
      report: null,
      extra: { "~set -eu": { status: 1, stderr: "AGENT-SHAPED-MARKER" } },
    });
    const res = await runStage(auditRepo(), [], {
      host,
      env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, GITHUB_ACTIONS: "true" },
    });
    assert.equal(res.code, 1, res.text);
    assert.deepEqual(res.transcript, Buffer.from(TRANSCRIPT));
    assert.doesNotMatch(res.text, /AGENT-SHAPED-MARKER|TRANSCRIPT-MARKER|ERROR-OUTPUT-MARKER/);
    assert.match(res.out, /^Model proxy: closed/m);
  });
});

describe("agent-kit stage audit: the brief", () => {
  it("hands the trusted step's brief in as a file, and one kit-written line to read it", async () => {
    const res = await runStage(auditRepo());
    const brief = briefOf(res);
    assert.ok(brief.endsWith(BRIEF), "the brief as given, after the Launcher's own lines");
    assert.match(brief, /`\/workspace`/);
    assert.match(brief, /`\/agent-kit\/out\/report\.md`/);
    const prompt = copiedIn(res).find((e) => e.name === "agent-kit/in/prompt.md");
    const line = prompt.data.toString("utf8");
    assert.match(line, /\/agent-kit\/in\/brief\.md/);
    assert.equal(line.trim().split("\n").length, 1);
    assert.doesNotMatch(line, /BRIEF-MARKER/);
    assert.match(agentCall(lifecycle(res)).at(-1), /< \/agent-kit\/in\/prompt\.md/);
  });

  it("refuses a brief that is missing or empty", async () => {
    const res = await runStage(auditRepo(), [], { brief: "" });
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /--brief/);
    assert.deepEqual(res.shims, []);
  });
});

describe("agent-kit stage audit: refusals before anything runs", () => {
  for (const [harness, env, secrets] of [
    ["claude-code", { PATH: "/usr/bin" }, /claude_code_oauth_token.*anthropic_api_key/],
    ["claude-code", { PATH: "/usr/bin", OPENAI_API_KEY: OPENAI_KEY }, /anthropic_api_key/],
    ["codex", { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY }, /openai_api_key/],
  ]) {
    it(`fails a ${harness} run with no credential for it, before the agent starts`, async () => {
      const res = await runStage(auditRepo(), ["--harness", harness], { env });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, /^REFUSED {2}No model credential/m);
      assert.match(res.err, secrets);
      assert.deepEqual(res.shims, [], "no runtime command");
      assert.equal(res.result, null);
    });
  }

  it("takes a Claude subscription token over an API key, as the workflow passes them", async () => {
    const res = await runStage(auditRepo(), [], {
      env: { PATH: "/usr/bin", CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN },
    });
    assert.equal(res.code, 0, res.text);
    const call = agentCall(lifecycle(res));
    const { subscription } = claudeCode().credentials.accepted;
    const held = `${subscription.env}=${subscription.placeholder}-`;
    assert.ok(call.some((a) => a.startsWith(held)));
    assert.ok(!JSON.stringify(lifecycle(res)).includes(OAUTH_TOKEN));
  });

  for (const harness of ["claude-code", "codex"]) {
    const below = shipped(harness).level === "documented";
    it(
      `refuses ${harness} below tried without --proving-run`,
      { skip: !below && "the shipped cell is no longer below tried" },
      async () => {
        const summary = join(tmp, `summary-${nextId()}`);
        writeFileSync(summary, "");
        const res = await runStage(auditRepo(), ["--harness", harness], {
          provingRun: false,
          env: { ...CODEX, ANTHROPIC_API_KEY: REAL_KEY, GITHUB_STEP_SUMMARY: summary },
        });
        assert.equal(res.code, 1, res.text);
        assert.match(res.err, /below tried, and a security Stage runs there only as a Proving run/);
        assert.deepEqual(res.calls, []);
        assert.equal(
          readFileSync(summary, "utf8"),
          `Harness: \`${harness}\` · Support Level: \`documented\` · Proving run: no\n`,
        );
      },
    );
  }

  it("marks a Proving run in the log and the run summary", async () => {
    const summary = join(tmp, `summary-${nextId()}`);
    writeFileSync(summary, "");
    const res = await runStage(auditRepo(), ["--harness", "codex"], {
      env: { ...CODEX, GITHUB_STEP_SUMMARY: summary },
    });
    assert.equal(res.code, 0, res.text);
    const { level } = shipped("codex");
    assert.match(
      res.out,
      new RegExp(`^Harness: codex; Support Level: ${level}; Proving run: yes$`, "m"),
    );
    assert.match(readFileSync(summary, "utf8"), /Proving run: yes/);
  });

  for (const [why, args, code, message] of [
    ["an unknown harness", ["--harness", "claude"], 2, /no known harness/],
    ["Cursor CLI", ["--harness", "cursor"], 1, /model proxy cannot front/],
    [
      "a Custom harness the trusted commit lacks",
      ["--harness", "custom:mine"],
      1,
      /mine\.json is not in main/,
    ],
    [
      "an effort on a harness that has none",
      ["--harness", "gemini", "--effort", "high"],
      2,
      /Gemini CLI has no effort setting: leave --effort out/,
    ],
    ["another harness's effort", ["--effort", "ultra"], 2, /--effort must be one of/],
    ["a model that is no plain id", ["--model", "a b"], 2, /--model must be a plain model id/],
    ["a wall clock of nothing", ["--scan-minutes", "0"], 2, /--scan-minutes/],
  ]) {
    it(`refuses ${why}`, async () => {
      const res = await runStage(auditRepo(), args);
      assert.equal(res.code, code, res.text);
      assert.match(res.err, message);
      assert.deepEqual(res.shims, []);
    });
  }

  it("reads the harness from the Stage's variable", async () => {
    const res = await runStage(auditRepo(), [], {
      env: { ...CODEX, AGENT_KIT_SECURITY_AUDIT_HARNESS: "codex" },
    });
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /^Harness: codex;/m);
  });

  it("takes only the Stages it runs, and needs its brief and result paths", async () => {
    for (const [command, message] of [
      [["stage"], /stage needs a Stage name: audit, plan, review/],
      [["stage", "review-response"], /only audit, plan, review/],
      [["stage", "audit", "more"], /takes one Stage/],
    ]) {
      const res = await runStage(auditRepo(), [], { command });
      assert.equal(res.code, 2, res.text);
      assert.match(res.err, message);
    }
    const res = await runStage(auditRepo(), [], { paths: false });
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /--brief <file> and --result <file>/);
  });

  it("refuses to overwrite a result file", async () => {
    const taken = join(tmp, `taken-${nextId()}`);
    writeFileSync(taken, "x");
    const res = await runStage(auditRepo(), ["--result", taken]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /already exists/);
  });

  for (const [one, other] of [
    ["--result", "--transcript"],
    ["--result", "--error-log"],
    ["--transcript", "--error-log"],
  ]) {
    it(`refuses ${one} and ${other} naming one file, before anything runs`, async () => {
      const name = `same-${nextId()}`;
      // Two spellings of one path.
      const res = await runStage(auditRepo(), [one, join(tmp, name), other, `${tmp}/./${name}`]);
      assert.equal(res.code, 2, res.text);
      assert.match(res.err, new RegExp(`^${one} and ${other} name the same file`, "m"));
      assert.deepEqual(res.shims, []);
    });
  }

  for (const flag of ["--result", "--transcript", "--error-log"]) {
    it(`refuses a dangling link at ${flag}, before anything runs`, async (t) => {
      const link = join(tmp, `dangling-${nextId()}`);
      try {
        symlinkSync(join(tmp, `missing-${nextId()}`), link, "file");
      } catch {
        return t.skip("this host cannot make a symbolic link");
      }
      const res = await runStage(auditRepo(), [flag, link]);
      assert.equal(res.code, 2, res.text);
      assert.match(res.err, /already exists/);
      assert.deepEqual(res.shims, []);
    });
  }

  it("refuses a host with no accepted sandbox runtime", async () => {
    const res = await runStage(auditRepo(), [], {
      host: makeHost("linux", { docker: docker() }),
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /not an accepted sandbox runtime/);
  });
});
