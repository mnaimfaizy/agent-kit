// Contract for `agent-kit stage implement` (cli/): the implement Stage through
// the Launcher (ADRs 0024 to 0026). The sandbox's copy of the checkout is a
// one-commit git repository the agent commits in, and two things come out: the
// Stage result (a JSON title and body) and a git bundle of those commits. The
// refusals, the environment allowlist and the limits it shares with the audit
// are held by cli-stage-audit.int.test.mjs; validating and pushing the bundle by
// implement-publish.int.test.mjs.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  BUNDLE_PATH,
  briefPreamble,
  bundleScript,
  invalid,
  MAX_RESULT_BYTES,
  seedFiles,
  seedScript,
  WORKSPACE,
} from "../cli/src/stage/implement.mjs";
import { seedPack } from "../cli/src/stage/workspace.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import {
  briefOf,
  copiedIn,
  fakeTimers,
  fireOn,
  isAgentStep,
  lifecycle,
  MINUTE,
  tmp,
} from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, OPENAI_KEY, runStage, stageHost } from "./cli-stage-fixtures.mjs";

const RESULT = JSON.stringify({ title: "Add the thing", body: "It adds the thing." });
const BUNDLE = "# v2 git bundle\nBUNDLE-MARKER\n";
const CODEX = { PATH: "/usr/bin", OPENAI_API_KEY: OPENAI_KEY };

const host = ({ result = RESULT, bundle = BUNDLE, extra = {} } = {}) =>
  stageHost({
    report: result,
    resultName: "implement.json",
    bundle,
    extra,
  });

/** Run `agent-kit stage implement` (default: a valid result and bundle). */
const implement = (args = [], options = {}) =>
  runStage(auditRepo(), args, {
    command: ["stage", "implement"],
    host: host(),
    provingRun: false,
    bundle: true,
    ...options,
  });

describe("agent-kit stage implement: completion", () => {
  for (const [harness, env] of [
    ["claude-code", undefined],
    ["codex", CODEX],
    ["gemini", { PATH: "/usr/bin", GEMINI_API_KEY: "AIza-TEST-not-a-key-000000000000" }],
    ["antigravity", { PATH: "/usr/bin", GEMINI_API_KEY: "AIza-TEST-not-a-key-000000000000" }],
  ]) {
    it(`runs on ${harness} and writes the result and the bundle`, async () => {
      const res = await implement(["--harness", harness], env ? { env } : {});
      assert.equal(res.code, 0, res.text);
      assert.equal(res.result.toString("utf8"), RESULT);
      assert.equal(res.bundle.toString("utf8"), BUNDLE);
      // Claude Code is at verified, and Codex CLI, Gemini CLI and Antigravity CLI at tried: no warning.
      if (["codex", "claude-code", "gemini", "antigravity"].includes(harness))
        assert.doesNotMatch(res.err, /Support Level documented/);
      else assert.match(res.err, /implement Stage is at Support Level documented/);
      assert.ok(lifecycle(res).some(isAgentStep));
    });
  }

  it("needs --bundle", async () => {
    const res = await implement([], { bundle: false });
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /--bundle <file>/);
  });

  it("refuses --bundle on a Stage that writes none", async () => {
    const res = await runStage(auditRepo(), [], {
      command: ["stage", "plan"],
      bundle: true,
    });
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /takes no --bundle/);
  });

  for (const [why, result, message] of [
    ["no result", null, /no file at \/agent-kit\/out\/implement\.json/],
    ["one that is not JSON", "done\n", /not JSON/],
    ["one over the size cap", `${RESULT}${" ".repeat(MAX_RESULT_BYTES)}`, /over the size cap/],
    ["one with another key", '{"title":"t","body":"b","branch":"main"}', /schema/],
    ["an empty title", '{"title":" ","body":"b"}', /schema/],
    ["a body that is not text", '{"title":"t","body":3}', /schema/],
  ]) {
    it(`fails and writes nothing when the harness leaves ${why}`, async () => {
      const res = await implement([], { host: host({ result }) });
      assert.equal(res.code, 1, res.text);
      assert.equal(res.result, null);
      assert.equal(res.bundle, null);
      assert.match(res.err, /^FAILED {2}no valid Stage result: /m);
      assert.match(res.err, message);
    });
  }

  for (const [why, bundle, message] of [
    ["no bundle", null, /no bundle/],
    ["a file that is no git bundle", "PK\u0003\u0004", /not a git bundle/],
  ]) {
    it(`fails and writes nothing when the run leaves ${why}`, async () => {
      const res = await implement([], { host: host({ bundle }) });
      assert.equal(res.code, 1, res.text);
      assert.equal(res.result, null);
      assert.equal(res.bundle, null);
      assert.match(res.err, message);
    });
  }

  it("names no text of the agent's when it refuses a result", () => {
    const why = invalid(Buffer.from('{"title":"AGENT-TEXT","::error::x":1}'));
    assert.ok(why);
    assert.doesNotMatch(why, /AGENT-TEXT|::error/);
  });

  it("writes no result for a run a limit stopped", async () => {
    const timers = fakeTimers();
    const res = await implement(["--scan-minutes", "7"], {
      host: host({ extra: { "~set -eu": { hang: true } } }),
      timers,
      onSpawn: fireOn(timers, 7 * MINUTE, (cmd, args) => isAgentStep(args)),
    });
    assert.equal(res.code, 3, res.text);
    assert.match(res.out, /^Stopped: wall clock/m);
    assert.equal(res.bundle, null);
    assert.equal(res.result, null);
  });

  it("seeds a git repository in the sandbox and makes the bundle after the agent", async () => {
    const res = await implement();
    const packed = copiedIn(res).find((e) => e.name === "agent-kit/git/base.pack");
    assert.ok(packed, "the base commit's objects are copied in");
    const calls = lifecycle(res).map((a) => a.at(-1));
    const agent = calls.findIndex((c) => c.startsWith("set -eu"));
    const seed = calls.findIndex((c) => c.includes("index-pack"));
    const bundled = calls.findIndex((c) => c.includes("bundle create"));
    assert.ok(seed !== -1 && seed < agent, "seeded before the agent");
    assert.ok(bundled > agent, "bundled after the agent");
    assert.match(briefOf(res), /\/agent-kit\/out\/implement\.json/);
    assert.match(briefOf(res), /commit/i);
  });
});

describe("the one-commit repository the sandbox gets", () => {
  const git = (cwd, ...args) =>
    execFileSync("git", ["-C", cwd, "-c", "core.autocrlf=false", ...args], {
      encoding: "utf8",
    }).trim();

  it("lets an agent commit on the base and bundle it, changing nothing left out", async () => {
    const files = {
      "README.md": "app\n",
      "src/app.js": "app code\n",
      "src/it's a.js": "a\n",
      "AGENTS.md": "rules\n",
      ".claude/settings.json": "{}\n",
    };
    const dir = auditRepo(files);
    const commit = git(dir, "rev-parse", "HEAD");
    const opts = {
      runner: runnerFor("deep-scan"),
      root: dir,
      commit,
      trusted: commit,
      checkoutConfig: [".claude/settings.json"],
      instructionFiles: ["AGENTS.md"],
    };
    const seed = await seedPack(opts);
    assert.deepEqual(seed.skip, [".claude/settings.json"]);
    assert.deepEqual(seed.added, []);

    // The sandbox: the copy's files, then the Launcher's two scripts, in bash.
    const box = mkdtempSync(join(tmp, "box-")).replaceAll("\\", "/");
    mkdirSync(`${box}/workspace/src`, { recursive: true });
    for (const [path, text] of Object.entries(files)) {
      if (path.startsWith(".claude/")) continue;
      writeFileSync(`${box}/workspace/${path}`, text);
    }
    for (const file of seedFiles(seed)) {
      writeFileSync(`${box}/${file.path.split("/").at(-1)}`, file.data);
    }
    const sh = (script) =>
      execFileSync(
        "bash",
        [
          "-c",
          script
            .replaceAll("/agent-kit/git/", `${box}/`)
            .replaceAll(BUNDLE_PATH, `${box}/branch.bundle`)
            .replaceAll(`cd ${WORKSPACE}`, `cd '${box}/workspace'`),
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
    sh(seedScript(commit));
    const work = `${box}/workspace`;
    assert.equal(git(work, "rev-list", "--count", "HEAD"), "1");
    assert.equal(git(work, "status", "--porcelain"), "");
    assert.throws(
      () => sh(bundleScript(commit)),
      (e) => e.status === 4,
    );
    writeFileSync(`${work}/src/app.js`, "new code\n");
    git(work, "add", "-A");
    git(work, "commit", "-qm", "feat: change");
    sh(bundleScript(commit));
    assert.ok(
      readFileSync(`${box}/branch.bundle`).toString("latin1").startsWith("# v2 git bundle"),
    );
    git(dir, "fetch", "-q", `${box}/branch.bundle`, "+HEAD:refs/test/round");
    assert.equal(git(dir, "diff", "--name-status", commit, "refs/test/round"), "M\tsrc/app.js");
  });
});

describe("the implement brief's scope rules", () => {
  const preamble = briefPreamble({ checkoutConfig: [".claude"], instructionFiles: ["AGENTS.md"] });

  it("names what no mode permits, and leaves the rest to the task's scope mode", () => {
    for (const refused of [".git/", ".env", ".mcp.json", ".gitmodules", ".husky/", ".codex/"]) {
      assert.ok(preamble.includes(`\`${refused}\``), refused);
    }
    assert.match(preamble, /no scope mode permits them/);
    assert.match(preamble, /only where the task below states a scope mode and approval/);
  });

  it("no longer bans workflows, instruction files and skills outright", () => {
    assert.doesNotMatch(preamble, /Change no file under `\.github\/workflows\/`/);
  });
});
