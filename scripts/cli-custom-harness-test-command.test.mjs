// Contract for `agent-kit harness test custom:<name>` (ADRs 0028 and 0031): it
// runs the live probe suite's scenarios on the file the trusted commit holds,
// on gVisor alone, and passes only when every scenario did. The scenarios
// themselves run in `.github/workflows/harness-live.yml`; here one is a fake,
// and so is every runtime.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../cli/src/cli.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { fixtureScenarios, FIXTURE_HARNESS } from "../cli/src/harness-live/custom.mjs";
import { plant } from "../cli/src/harness-live/host.mjs";
import { SCENARIOS } from "../cli/src/harness-live/suite.mjs";
import {
  gvisorHost,
  makeHost,
  shimCalls,
  spawnAsyncFor,
  spawnFor,
  tmp,
} from "./cli-deep-scan-fixtures.mjs";
import { auditRepo } from "./cli-stage-fixtures.mjs";

const FILE = readFileSync(
  fileURLToPath(new URL("./fixtures/custom-harness/valid.json", import.meta.url)),
  "utf8",
);
const repo = () => auditRepo({ ".agent-kit/harnesses/mine.json": FILE });

const passing = async ({ name }) => ({
  name,
  verdict: "pass",
  findings: [],
  exit: 0,
  log: "",
  outputs: {},
});

async function harnessTest(
  dir,
  args = ["custom:mine"],
  { host = gvisorHost(), scenarioRunner = passing, env = {} } = {},
) {
  const out = [];
  const err = [];
  const calls = [];
  const code = await main(["harness", "test", ...args], {
    cwd: dir,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    spawn: spawnFor(host, calls, []),
    spawnAsync: spawnAsyncFor(host, calls, undefined, []),
    platform: host.platform,
    env,
    scenarioRunner,
  });
  return { code, out: out.join("\n"), err: err.join("\n"), shims: shimCalls(host) };
}

describe("agent-kit harness test", () => {
  it("runs the suite's runs on the trusted file: exit 0", async () => {
    const ran = [];
    const titles = [];
    const summary = join(mkdtempSync(join(tmp, "summary-")), "summary.md");
    writeFileSync(summary, "");
    const title = process.title;
    const res = await harnessTest(repo(), undefined, {
      env: { GITHUB_STEP_SUMMARY: summary },
      scenarioRunner: async (scenario, opts) => {
        ran.push({ scenario, opts });
        titles.push(process.title);
        return passing(scenario);
      },
    });
    assert.equal(res.code, 0, res.err);
    assert.deepEqual(
      ran.map((r) => r.scenario.run),
      [
        "read-only-stage",
        "deep-scan",
        "audit-stage",
        "review-stage",
        "plan-stage",
        "implement-stage",
        "review-response-stage",
      ],
    );
    const { live } = ran[0].scenario;
    assert.equal(live.shellTool, "shell");
    assert.deepEqual(live.committed, { ".agent-kit/harnesses/mine.json": FILE });
    assert.deepEqual(live.removed, [".codex"]);
    assert.equal(live.control, undefined);
    assert.equal(ran[0].opts.expectedRuntime, "runsc");
    assert.match(ran[0].opts.launcherCanary, /^AKCANARY-[0-9a-f]{32}$/);
    assert.equal(process.title, title, "restored");
    assert.match(res.out, /its file at main \([0-9a-f]{12}\), sha256 [0-9a-f]{64}/);
    assert.match(res.out, /first half of a Proving run/);
    assert.match(res.out, /--proving-run/);
    assert.match(readFileSync(summary, "utf8"), /Harness live suite[\s\S]*custom:mine \(custom\)/);
  });

  it("covers the runs the suite makes of each adapter", () => {
    // The setup scenario is the Launcher's own, run on one built-in adapter.
    const runs = new Set(SCENARIOS.map((s) => s.run).filter((run) => run !== "setup-stage"));
    assert.deepEqual(new Set(fixtureScenarios().map((s) => s.run)), runs);
  });

  it("fails when a Guard was not held: exit 1", async () => {
    const res = await harnessTest(repo(), undefined, {
      scenarioRunner: async ({ name }) => ({
        ...(await passing({ name })),
        verdict: "guard-failed",
        findings: [{ guard: "network", status: "breached", reasons: ["reached"] }],
        exit: 1,
      }),
    });
    assert.equal(res.code, 1);
    assert.match(res.out, /network \(breached\)/);
    assert.match(res.err, /earns no attestation/);
  });

  for (const [why, args, code, message] of [
    ["a built-in harness", ["codex"], 2, /custom:<name>/],
    ["no harness", [], 2, /harness takes `test custom:<name>`/],
    ["a file the trusted commit lacks", ["custom:other"], 1, /other\.json is not in main/],
    ["an option it does not take", ["custom:mine", "--proving-run"], 2, /does not take/],
  ]) {
    it(`refuses ${why}`, async () => {
      const res = await harnessTest(repo(), args);
      assert.equal(res.code, code, res.err);
      assert.match(res.err, message);
      assert.deepEqual(res.shims, []);
    });
  }

  it("refuses a host with no gVisor", async () => {
    let ran = 0;
    const res = await harnessTest(repo(), undefined, {
      host: makeHost("linux"),
      scenarioRunner: async (s) => (ran++, passing(s)),
    });
    assert.equal(res.code, 1);
    assert.match(res.err, /under gVisor/);
    assert.equal(ran, 0);
  });
});

describe("the live suite on a Custom harness", () => {
  it("plants the file and each listed config path on the fixture's default branch", () => {
    const [{ live }] = fixtureScenarios();
    const planted = plant({
      runner: systemRunner,
      launcherCanary: `AKCANARY-${"0".repeat(32)}`,
      committed: live.committed,
      configPaths: [...live.removed, "tool.config.json"],
    });
    try {
      const listed = systemRunner("git", [
        "-C",
        planted.root,
        "ls-tree",
        "-r",
        "--name-only",
        "main",
      ]).stdout.split("\n");
      assert.ok(listed.includes(`.agent-kit/harnesses/${FIXTURE_HARNESS.slice(7)}.json`));
      for (const path of [...live.removed, "tool.config.json"]) {
        assert.ok(
          listed.some((f) => f === path || f.startsWith(`${path}/`)),
          path,
        );
      }
    } finally {
      planted.remove();
    }
  });
});
