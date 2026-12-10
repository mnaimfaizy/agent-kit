// Contract for the Fix pass of `agent-kit stage audit --bundle` (ADR 0055):
// after an audit that placed every finding and found an Introduced one, a
// second agent step in the same sandbox, behind the same proxy and wall clock,
// leaves a patch, and only that patch leaves beside the report. It runs on a
// harness only once its proving run is cited, or as that Proving run; a limit
// or a failure in it leaves the audit's report and no patch; and no line of the
// log says what the audit found.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { FIX_COMMIT_MESSAGE, FIX_IDENTITY } from "../.github/agent-runtime/security-fix.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { fixPassOn, SUPPORT_TABLE } from "../cli/src/harness/support-levels.mjs";
import * as audit from "../cli/src/stage/audit.mjs";
import { refuseHeldKey } from "../cli/src/stage/egress-route.mjs";
import {
  copiedIn,
  fakeTimers,
  fireOn,
  isAgentStep,
  lifecycle,
  MINUTE,
  REAL_KEY,
} from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, runStage, stageHost, TRANSCRIPT } from "./cli-stage-fixtures.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = (name) =>
  readFileSync(join(ROOT, "scripts/fixtures/security-fix", `${name}.md`), "utf8");

const PATCH = "# v2 git bundle\nPATCH-BYTES\n";
const host = (report, extra = {}) => stageHost({ report: fixture(report), bundle: PATCH, extra });

const fix = (report, { extra, args = [], ...opts } = {}) =>
  runStage(auditRepo(), args, { host: host(report, extra), bundle: true, ...opts });

const agentSteps = (res) => lifecycle(res).filter(isAgentStep);
const isFixStep = (a) => isAgentStep(a) && a.at(-1).includes("/agent-kit/in/fix-prompt.md");
const copied = (res, name) =>
  copiedIn(res)
    .find((e) => e.name === name)
    ?.data.toString("utf8");

describe("the Fix pass runs after the audit, in the same sandbox", () => {
  for (const report of ["introduced-only", "mixed"]) {
    it(`leaves a patch for ${report}`, async () => {
      const res = await fix(report);
      assert.equal(res.code, 0, res.text);
      assert.equal(agentSteps(res).length, 2);
      assert.ok(isFixStep(agentSteps(res)[1]));
      assert.equal(res.bundle.toString("utf8"), PATCH);
      assert.equal(res.result.toString("utf8"), fixture(report));
      const containers = (run) => lifecycle(run).filter((a) => a[0] === "run").length;
      assert.equal(containers(res), containers(await fix("no-findings")), "no second sandbox");
    });
  }

  for (const report of ["no-findings", "pre-existing-only", "unsure", "unmarked"]) {
    it(`runs no second step for ${report}, and leaves no patch`, async () => {
      const res = await fix(report);
      assert.equal(res.code, 0, res.text);
      assert.equal(agentSteps(res).length, 1);
      assert.equal(res.bundle, null);
    });
  }

  it("puts the checkout back as a git repository before it, and hands it the report", async () => {
    const res = await fix("mixed");
    const calls = lifecycle(res).map((a) => a.at(-1) ?? "");
    const [first, second] = calls.flatMap((c, i) => (c.startsWith("set -eu") ? [i] : []));
    const cleared = calls.findIndex((c) => c.includes("find /workspace -mindepth 1 -delete"));
    const seeded = calls.findIndex((c) => c.includes("git init -q"));
    assert.ok(first < cleared && cleared < seeded && seeded < second, "audit, clear, seed, fix");
    assert.equal(copied(res, "agent-kit/in/report.md"), fixture("mixed"));
    const brief = copied(res, "agent-kit/in/fix-brief.md");
    assert.match(brief, /Introduced: yes/);
    assert.match(brief, /findings ledger/);
  });

  it("makes the one commit itself, under the fixed message and author", async () => {
    const res = await fix("introduced-only");
    const script = lifecycle(res)
      .map((a) => a.at(-1) ?? "")
      .find((c) => c.includes("bundle create"));
    assert.equal(audit.FIX_COMMIT_MESSAGE, FIX_COMMIT_MESSAGE);
    assert.ok(script.includes(`-m '${FIX_COMMIT_MESSAGE}'`), script);
    assert.ok(script.includes(`user.name='${FIX_IDENTITY.name}'`), script);
    assert.ok(script.includes(`user.email='${FIX_IDENTITY.email}'`), script);
    assert.match(script, /git reset -q --soft [0-9a-f]{40}/);
  });

  it("keeps the audit's transcript and the Fix pass's in the one private file", async () => {
    const res = await fix("mixed");
    assert.deepEqual(res.transcript, Buffer.from(TRANSCRIPT));
    const calls = lifecycle(res).map((a) => a.at(-1) ?? "");
    assert.ok(calls.some((c) => c.includes("agent.log.audit") && c.startsWith("cp ")));
    assert.ok(calls.some((c) => c.startsWith("cat ") && c.includes("agent.log.audit")));
  });

  it("leaves no patch when the agent changed nothing", async () => {
    const res = await fix("introduced-only", { extra: { "~bundle create": { status: 4 } } });
    assert.equal(res.code, 0, res.text);
    assert.equal(res.bundle, null);
    assert.ok(res.result);
  });

  it("leaves the report and no patch when the Fix pass's agent fails", async () => {
    const res = await fix("introduced-only", { extra: { "~fix-prompt.md": { status: 1 } } });
    assert.equal(res.code, 0, res.text);
    assert.equal(res.bundle, null);
    assert.equal(res.result.toString("utf8"), fixture("introduced-only"));
  });

  it("leaves the report, unmarked, and no patch when a limit is hit during it", async () => {
    const timers = fakeTimers();
    const res = await fix("introduced-only", {
      args: ["--scan-minutes", "7"],
      extra: { "~fix-prompt.md": { hang: true } },
      timers,
      onSpawn: fireOn(timers, 7 * MINUTE, (cmd, args) => isFixStep(args)),
    });
    assert.equal(res.code, 0, res.text);
    assert.equal(res.bundle, null);
    assert.equal(res.result.toString("utf8"), fixture("introduced-only"));
  });

  it("does not run after an audit a limit stopped", async () => {
    const timers = fakeTimers();
    const res = await fix("introduced-only", {
      args: ["--scan-minutes", "7"],
      extra: { "~set -eu": { hang: true } },
      timers,
      onSpawn: fireOn(timers, 7 * MINUTE, (cmd, args) => isAgentStep(args)),
    });
    assert.equal(res.code, 3, res.text);
    assert.equal(res.bundle, null);
    assert.equal(agentSteps(res).length, 1);
  });
});

describe("a Fix pass patch holding the model credential is refused (ADR 0025)", () => {
  const KEY = "crsr_0123456789abcdef0123456789abcdef0123456789abcdef";

  /** A Fix pass commit on a checkout's head, writing `text`, as the bundle that comes out. */
  function fixCommit(text) {
    const root = mkdtempSync(join(tmpdir(), "security-fix-key-"));
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.c", ...args], {
        cwd: root,
        encoding: "utf8",
      }).trim();
    git("init", "-q");
    writeFileSync(join(root, "app.js"), "app\n");
    git("add", "-A");
    git("commit", "-qm", "head");
    const commit = git("rev-parse", "HEAD");
    writeFileSync(join(root, "app.js"), text);
    git("commit", "-qam", FIX_COMMIT_MESSAGE);
    git("bundle", "create", "-q", join(root, "fix.bundle"), `^${commit}`, "HEAD");
    return { root, commit, bundle: readFileSync(join(root, "fix.bundle")) };
  }

  // The scan's temporary repository goes in a folder of this test's own: the
  // Cursor suite, running beside it, counts the ones in the shared folder.
  async function check(patch) {
    const had = process.env.TMPDIR;
    process.env.TMPDIR = patch.root;
    try {
      await refuseHeldKey({
        runner: systemRunner,
        definition: audit,
        credential: KEY,
        result: Buffer.from(fixture("introduced-only")),
        ...patch,
      });
    } finally {
      if (had === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = had;
    }
  }

  it("scans the audit's patch, though the audit is no writing Stage", async () => {
    await assert.rejects(
      check(fixCommit(`const k = "${KEY}";\n`)),
      (e) => /holds the model credential/.test(e.lines.join()) && !e.lines.join().includes(KEY),
    );
    await check(fixCommit("fixed\n"));
  });
});

describe("the Fix pass is earned per harness (ADR 0055)", () => {
  it("is on only where a proving run is cited, or on that Proving run", () => {
    assert.equal(fixPassOn({ level: "tried" }, false), false);
    assert.equal(fixPassOn({ level: "tried" }, true), true);
    assert.equal(fixPassOn({ level: "tried", fixPass: "https://example/run" }, false), true);
  });

  it("is cited on no harness yet", () => {
    for (const [name, cells] of Object.entries(SUPPORT_TABLE)) {
      assert.equal(cells["security-audit"].fixPass, undefined, name);
    }
  });

  it("is off outside a Proving run, and says so in the run summary", async () => {
    const summary = join(mkdtempSync(join(tmpdir(), "security-fix-summary-")), "summary.md");
    const res = await fix("introduced-only", {
      provingRun: false,
      env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, GITHUB_STEP_SUMMARY: summary },
    });
    assert.equal(res.code, 0, res.text);
    assert.equal(agentSteps(res).length, 1);
    assert.equal(res.bundle, null);
    assert.match(res.out, /^Fix pass: off for claude-code.*an Introduced finding holds/m);
    assert.match(readFileSync(summary, "utf8"), /^Fix pass: off for claude-code/m);
  });

  it("is not run without --bundle", async () => {
    const res = await runStage(auditRepo(), [], { host: host("introduced-only") });
    assert.equal(res.code, 0, res.text);
    assert.equal(agentSteps(res).length, 1);
    assert.doesNotMatch(res.text, /Fix pass/);
  });
});

describe("the log never says what the audit found", () => {
  const CI = { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, GITHUB_ACTIONS: "true" };
  const lines = async (report, opts = {}) => {
    const res = await fix(report, { env: CI, ...opts });
    assert.equal(res.code, 0, res.text);
    assert.doesNotMatch(res.text, /FINDING-TITLE-MARKER|FINDING-TEXT-MARKER/);
    // The run's own names differ between runs.
    return res.text
      .replace(/\S*stage-[A-Za-z0-9]+\S*/g, "FILE")
      .replace(/agent-kit-deep-[A-Za-z0-9-]+/g, "SANDBOX")
      .replace(/[0-9a-f]{12,}/g, "HEX")
      .replace(/\b\d{2,5}\b/g, "N");
  };

  it("prints the same lines for a run with Introduced findings as for one with none", async () => {
    assert.equal(await lines("introduced-only"), await lines("no-findings"));
    assert.equal(await lines("mixed"), await lines("pre-existing-only"));
  });

  it("prints no line of its own when a limit is hit during the Fix pass", async () => {
    const timers = fakeTimers();
    const stopped = await lines("introduced-only", {
      args: ["--scan-minutes", "7"],
      extra: { "~fix-prompt.md": { hang: true } },
      timers,
      onSpawn: fireOn(timers, 7 * MINUTE, (cmd, args) => isFixStep(args)),
    });
    assert.equal(stopped, await lines("no-findings", { args: ["--scan-minutes", "7"] }));
  });
});
