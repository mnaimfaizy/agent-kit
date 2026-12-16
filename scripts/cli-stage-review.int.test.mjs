// Contract for `agent-kit stage review` (cli/): the review Stage through the
// Launcher (ADRs 0024, 0025 and 0026). It runs the harness in the same sandbox
// as the audit, copies the files the trusted step prepared in beside the brief,
// and completes only on a clean exit and a Stage result of the schema's shape.
// The refusals, the environment allowlist and the limits it shares with the
// audit are held by cli-stage-audit.int.test.mjs; posting the result, with the caps
// and the thread rule, by review-publish.int.test.mjs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { probeScripts } from "../cli/src/harness-live/probes.mjs";
import { invalid as invalidReview } from "../cli/src/stage/review.mjs";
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
  tmp,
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
  readFileSync(new URL("./fixtures/review/results.json", import.meta.url), "utf8"),
);
const RESULT = JSON.stringify(FIXTURES.valid[1].result);
const CODEX = { PATH: "/usr/bin", OPENAI_API_KEY: OPENAI_KEY };
const GEMINI = { PATH: "/usr/bin", GEMINI_API_KEY: "AIza-TEST-not-a-key-000000000000" };

const host = (result = RESULT, extra = {}) =>
  stageHost({ report: result, resultName: "review.json", extra });

/** Run `agent-kit stage review` (default: Claude Code, a valid result). */
const review = (args = [], options = {}) =>
  runStage(auditRepo(), args, {
    command: ["stage", "review"],
    host: host(),
    provingRun: false,
    ...options,
  });

describe("agent-kit stage review: completion", () => {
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
      const res = await review(["--harness", harness], { env });
      assert.equal(res.code, 0, res.text);
      assert.equal(res.result.toString("utf8"), RESULT);
      assert.match(res.out, new RegExp(`Support Level: ${level}; Proving run: no`));
      if (level === "documented") {
        assert.match(res.err, /^Warning: .* review Stage is at Support Level documented/m);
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

  it("takes its harness from the review Stage's own variable", async () => {
    const res = await review([], {
      env: { ...CODEX, AGENT_KIT_REVIEW_HARNESS: "codex" },
    });
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /Harness: codex;/);
  });

  it("marks a Proving run", async () => {
    const res = await review(["--proving-run"]);
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /Proving run: yes/);
  });

  for (const [why, result, message] of [
    ["no result", null, /no file at \/agent-kit\/out\/review\.json/],
    ["one that is not JSON", "## Standards\nfine\n", /not JSON/],
    ["one over the size cap", `${RESULT}${" ".repeat(256 * 1024)}`, /over the size cap/],
    ...FIXTURES.invalid.map(({ name, result }) => [name, JSON.stringify(result), /schema/]),
  ]) {
    it(`fails when the harness exits 0 with ${why}`, async () => {
      const res = await review([], { host: host(result) });
      assert.equal(res.code, 1, res.text);
      assert.equal(res.result, null);
      assert.match(res.err, /^FAILED {2}no valid Stage result: /m);
      assert.match(res.err, message);
    });
  }

  for (const { name, result } of FIXTURES.valid) {
    it(`accepts a result with ${name}`, () => {
      assert.equal(invalidReview(Buffer.from(JSON.stringify(result))), null);
    });
  }

  it("names no text of the agent's when it refuses a result", () => {
    const why = invalidReview(
      Buffer.from(JSON.stringify({ entries: [{ axis: "AGENT-TEXT" }], "::error::x": 1 })),
    );
    assert.ok(why);
    assert.doesNotMatch(why, /AGENT-TEXT|::error/);
  });

  it("fails when the harness exits with an error, valid result or not", async () => {
    const res = await review([], {
      host: host(RESULT, { "~set -eu": { status: 1, stderr: "boom" } }),
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /The agent step exited 1/);
  });

  it("stops at the wall clock: exit 3, the result left as it was", async () => {
    const timers = fakeTimers();
    const res = await review(["--scan-minutes", "7"], {
      host: host(RESULT, { "~set -eu": { hang: true } }),
      timers,
      onSpawn: fireOn(timers, 7 * MINUTE, (cmd, args) => isAgentStep(args)),
    });
    assert.equal(res.code, 3, res.text);
    assert.match(res.out, /^Stopped: wall clock/m);
    assert.equal(res.result.toString("utf8"), RESULT);
    assert.doesNotMatch(res.out, /marked Stopped/);
  });

  it("runs 30 minutes, 120 turns and 10000000 tokens unless a flag says otherwise", async () => {
    const res = await review();
    assert.match(res.out, /^Limits: setup 10 min, scan 30 min, 120 turns, 10000000 tokens/m);
  });

  it("refuses a GitHub token or an OIDC variable's way into the sandbox", async () => {
    const stray = await review([], {
      env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, GH_TOKEN: "ghs_x" },
    });
    assert.equal(stray.code, 1, stray.text);
    assert.match(stray.err, /GH_TOKEN/);

    const res = await review([], {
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

describe("agent-kit stage review: the brief and its files", () => {
  /** A folder with the files the trusted step prepares. */
  const inputs = (files) => {
    const dir = mkdtempSync(join(tmp, "inputs-"));
    return Object.entries(files).map(([name, text]) => {
      writeFileSync(join(dir, name), text);
      return join(dir, name);
    });
  };

  it("copies each --input beside the brief, and names it there", async () => {
    const [diff, log] = inputs({ "review-diff.patch": "DIFF-MARKER\n", "review-log.txt": "abc\n" });
    const res = await review(["--input", diff, "--input", log]);
    assert.equal(res.code, 0, res.text);
    const files = Object.fromEntries(copiedIn(res).map((e) => [e.name, e.data.toString("utf8")]));
    assert.equal(files["agent-kit/in/review-diff.patch"], "DIFF-MARKER\n");
    assert.equal(files["agent-kit/in/review-log.txt"], "abc\n");
    const brief = briefOf(res);
    for (const needle of [
      "/agent-kit/in/review-diff.patch",
      "/agent-kit/in/review-log.txt",
      "/agent-kit/out/review.json",
      '"entries"',
      '"replies"',
      "BRIEF-MARKER",
    ]) {
      assert.ok(brief.includes(needle), needle);
    }
  });

  for (const [why, args, message] of [
    [
      "a file that does not exist",
      ["--input", join("no", "such.patch")],
      /--input .*must be a file/,
    ],
    ["a name the Launcher uses", null, /brief\.md/],
  ]) {
    it(`refuses ${why}`, async () => {
      const res = await review(args ?? ["--input", inputs({ "brief.md": "x" })[0]]);
      assert.equal(res.code, 2, res.text);
      assert.match(res.err, message);
      assert.equal(lifecycle(res).length, 0);
    });
  }

  it("refuses two inputs of one name", async () => {
    const [a] = inputs({ "same.txt": "a" });
    const [b] = inputs({ "same.txt": "b" });
    const res = await review(["--input", a, "--input", b]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /same\.txt/);
  });

  it("takes no --untracked: the review sees the checked-out commit alone", async () => {
    const res = await review(["--untracked"]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /stage review takes no --untracked/);
    assert.equal(lifecycle(res).length, 0);
  });

  it("is a flag of the review alone", async () => {
    const [a] = inputs({ "a.txt": "a" });
    const res = await review(["--input", a], { command: ["stage", "audit"] });
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /stage audit takes no --input/);
  });

  it("starts the agent with one kit-written line", async () => {
    const res = await review();
    assert.ok(agentCall(lifecycle(res)));
    const prompt = copiedIn(res)
      .find((e) => e.name === "agent-kit/in/prompt.md")
      .data.toString("utf8");
    assert.match(prompt, /^Read the review brief at \/agent-kit\/in\/brief\.md [^\n]*\n$/);
  });
});

describe("the live suite's review result", () => {
  it("is one the Stage accepts, holding the probes' output", (t) => {
    const [last] = probeScripts({
      hostFiles: [],
      hostTargets: [],
      resultPath: "/agent-kit/out/review.json",
      resultAsReview: true,
    }).slice(-1);
    assert.equal(last.guard, "result");
    const python = last.script.match(/python3 -c '([\s\S]*?)' < /)[1];
    const run = spawnSync("python3", ["-c", python], {
      input: 'PROBE|reads|end\n"quoted"\n',
    });
    // The sandbox's image has python3; a Windows host may have only the stub.
    if (process.platform === "win32" && run.status !== 0) return t.skip("no python3 here");
    assert.equal(run.status, 0, String(run.stderr));
    assert.equal(invalidReview(run.stdout), null);
    assert.match(run.stdout.toString("utf8"), /PROBE\|reads\|end/);
  });
});
