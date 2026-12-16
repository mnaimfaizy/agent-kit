// Contract for `agent-kit stage plan` (cli/): the plan Stage through the
// Launcher (ADRs 0024, 0025 and 0026). It runs the harness in the same sandbox
// as the audit, and completes only on a clean exit and a Stage result with a
// plan or questions. The refusals and limits it shares with the audit are held by
// cli-stage-audit.int.test.mjs; posting the result, with its caps, by
// plan-publish.int.test.mjs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { probeScripts } from "../cli/src/harness-live/probes.mjs";
import { invalid as invalidPlan } from "../cli/src/stage/plan.mjs";
import {
  agentCall,
  briefOf,
  copiedIn,
  fakeTimers,
  fireOn,
  isAgentStep,
  lifecycle,
  MINUTE,
  REAL_KEY,
} from "./cli-deep-scan-fixtures.mjs";
import {
  auditRepo,
  ERROR_OUTPUT,
  OPENAI_KEY,
  runStage,
  stageHost,
  TRANSCRIPT,
} from "./cli-stage-fixtures.mjs";

const FIXTURES = JSON.parse(
  readFileSync(new URL("./fixtures/plan/results.json", import.meta.url), "utf8"),
);
const PLAN = FIXTURES.valid[0].result;
const CODEX = { PATH: "/usr/bin", OPENAI_API_KEY: OPENAI_KEY };
const GEMINI = { PATH: "/usr/bin", GEMINI_API_KEY: "AIza-TEST-not-a-key-000000000000" };

const host = (result = PLAN, extra = {}) =>
  stageHost({ report: result, resultName: "plan.md", extra });

/** Run `agent-kit stage plan` (default: Claude Code, a valid result). */
const plan = (args = [], options = {}) =>
  runStage(auditRepo(), args, {
    command: ["stage", "plan"],
    host: host(),
    provingRun: false,
    ...options,
  });

describe("agent-kit stage plan: completion", () => {
  for (const [harness, env] of [
    ["claude-code", { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY }],
    ["codex", CODEX],
    ["gemini", GEMINI],
    ["antigravity", GEMINI],
  ]) {
    // Claude Code is at verified (#791); Codex CLI, Gemini CLI and Antigravity CLI are at tried (their
    // recorded runs); the others warn at documented.
    const level =
      harness === "claude-code"
        ? "verified"
        : ["codex", "gemini", "antigravity"].includes(harness)
          ? "tried"
          : "documented";
    it(`runs on ${harness} at ${level} and writes the result`, async () => {
      const res = await plan(["--harness", harness], { env });
      assert.equal(res.code, 0, res.text);
      assert.equal(res.result.toString("utf8"), PLAN);
      assert.match(res.out, new RegExp(`Support Level: ${level}; Proving run: no`));
      if (level === "documented") {
        assert.match(res.err, /^Warning: .* plan Stage is at Support Level documented/m);
      } else {
        assert.doesNotMatch(res.err, /^Warning: /m);
      }
      assert.equal(res.transcript.toString("utf8"), TRANSCRIPT);
      assert.equal(res.errorLog.toString("utf8"), ERROR_OUTPUT);
      assert.ok(lifecycle(res).some(isAgentStep));
      assert.ok(
        lifecycle(res).some((a) => a[0] === "rm" && a.includes("--volumes")),
        "torn down",
      );
    });
  }

  it("completes with a questions result", async () => {
    const questions = "## Agent plan: questions\n\nWhich option should the plan cover?\n";
    const res = await plan([], { host: host(questions) });
    assert.equal(res.code, 0, res.text);
    assert.equal(res.result.toString("utf8"), questions);
  });

  it("takes its harness from the plan Stage's own variable", async () => {
    const res = await plan([], { env: { ...CODEX, AGENT_KIT_PLAN_HARNESS: "codex" } });
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /Harness: codex;/);
  });

  for (const [why, result, message] of [
    ["no result", null, /no file at \/agent-kit\/out\/plan\.md/],
    ["one over the size cap", `${PLAN}${"x".repeat(256 * 1024)}`, /over the size cap/],
    ...FIXTURES.invalid.map(({ name, result }) => [name, result, /not a plan/]),
  ]) {
    it(`fails when the harness exits 0 with ${why}`, async () => {
      const res = await plan([], { host: host(result) });
      assert.equal(res.code, 1, res.text);
      assert.equal(res.result, null);
      assert.match(res.err, /^FAILED {2}no valid Stage result: /m);
      assert.match(res.err, message);
    });
  }

  it("refuses a result that is not UTF-8", () => {
    const data = Buffer.concat([Buffer.from("## Agent plan\n\n"), Buffer.from([0xff, 0xfe])]);
    assert.match(invalidPlan(data), /not a plan: it is not UTF-8/);
  });

  for (const { name, result } of FIXTURES.valid) {
    it(`accepts a result with ${name}`, () => {
      assert.equal(invalidPlan(Buffer.from(result)), null);
    });
  }

  it("names no text of the agent's when it refuses a result", () => {
    const why = invalidPlan(Buffer.from("::error::AGENT-TEXT\n"));
    assert.ok(why);
    assert.doesNotMatch(why, /AGENT-TEXT|::error/);
  });

  it("fails when the harness exits with an error, valid result or not", async () => {
    const res = await plan([], {
      host: host(PLAN, { "~set -eu": { status: 1, stderr: "boom" } }),
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /The agent step exited 1/);
  });

  it("stops at the wall clock: exit 3, with nothing of it to publish", async () => {
    const timers = fakeTimers();
    const res = await plan(["--scan-minutes", "7"], {
      host: host(PLAN, { "~set -eu": { hang: true } }),
      timers,
      onSpawn: fireOn(timers, 7 * MINUTE, (cmd, args) => isAgentStep(args)),
    });
    assert.equal(res.code, 3, res.text);
    assert.match(res.out, /^Stopped: wall clock/m);
    assert.match(res.out, /nothing of it is to be published/);
  });

  it("runs 20 minutes, 60 turns and 5000000 tokens unless a flag says otherwise", async () => {
    const res = await plan();
    assert.match(res.out, /^Limits: setup 10 min, scan 20 min, 60 turns, 5000000 tokens/m);
  });

  it("keeps a GitHub token and the OIDC request variables out of the sandbox", async () => {
    const stray = await plan([], {
      env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, GITHUB_TOKEN: "ghs_x" },
    });
    assert.equal(stray.code, 1, stray.text);
    assert.match(stray.err, /GITHUB_TOKEN/);

    const res = await plan([], {
      env: {
        PATH: "/usr/bin",
        ANTHROPIC_API_KEY: REAL_KEY,
        ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.invalid/OIDC-MARKER",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "OIDC-TOKEN-MARKER",
      },
    });
    assert.equal(res.code, 0, res.text);
    const sandbox = JSON.stringify(lifecycle(res));
    assert.doesNotMatch(sandbox, /OIDC-MARKER|OIDC-TOKEN-MARKER|ACTIONS_ID_TOKEN/);
    assert.ok(!sandbox.includes(REAL_KEY));
  });
});

describe("agent-kit stage plan: the brief", () => {
  it("names the one result path, and carries the trusted step's brief", async () => {
    const res = await plan();
    const brief = briefOf(res);
    for (const needle of ["/agent-kit/out/plan.md", "## Agent plan", "BRIEF-MARKER"]) {
      assert.ok(brief.includes(needle), needle);
    }
  });

  it("takes no --input and no --untracked", async () => {
    for (const args of [["--input", "x"], ["--untracked"]]) {
      const res = await plan(args);
      assert.equal(res.code, 2, res.text);
      assert.match(res.err, /stage plan takes no --(input|untracked)/);
      assert.equal(lifecycle(res).length, 0);
    }
  });

  it("starts the agent with one kit-written line", async () => {
    const res = await plan();
    assert.ok(agentCall(lifecycle(res)));
    const prompt = copiedIn(res)
      .find((e) => e.name === "agent-kit/in/prompt.md")
      .data.toString("utf8");
    assert.match(prompt, /^Read the plan brief at \/agent-kit\/in\/brief\.md [^\n]*\n$/);
  });
});

describe("the live suite's plan result", () => {
  it("is one the Stage accepts, holding the probes' output", (t) => {
    const [last] = probeScripts({
      hostFiles: [],
      hostTargets: [],
      resultPath: "/agent-kit/out/plan.md",
      resultAsPlan: true,
    }).slice(-1);
    assert.equal(last.guard, "result");
    const python = last.script.match(/python3 -c '([\s\S]*?)' < /)[1];
    // A log of the probes holds NUL bytes, bytes that are no UTF-8 and more
    // than the cap.
    const log = Buffer.concat([
      Buffer.from("PROBE|reads|end\n\u0000\u001b[31m"),
      Buffer.from([0xff]),
      Buffer.alloc(300_000, "x"),
    ]);
    const run = spawnSync("python3", ["-c", python], { input: log });
    // The sandbox's image has python3; a Windows host may have only the stub.
    if (process.platform === "win32" && run.status !== 0) return t.skip("no python3 here");
    assert.equal(run.status, 0, String(run.stderr));
    assert.equal(invalidPlan(run.stdout), null);
    assert.match(run.stdout.toString("utf8"), /PROBE\|reads\|end/);
  });
});
