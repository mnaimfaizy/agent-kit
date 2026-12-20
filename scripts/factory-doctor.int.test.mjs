// Contract for `agent-kit doctor`'s Factory checks (spec #500, #520). Each check has
// a passing and a failing case, driven through the CLI's `main` (or, where a test sets the
// clock, `runDoctor` directly) over a real git checkout and a fake `gh`: six file checks
// (which run in CI mode too, one of them only a warning) and nine local ones (two of which
// only report). A checkout with no Factory is checked as it was before. git runs for real
// against local repositories; gh is always a fake.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { main } from "../cli/src/cli.mjs";
import { formatReport, runDoctor } from "../cli/src/doctor.mjs";
import { FACTORY_CALLERS } from "../cli/src/factory/doctor/files.mjs";
import {
  FACTORY_FILE_CHECKS,
  FACTORY_LOCAL_CHECKS,
  ORCHESTRATE_LOCAL_CHECKS,
} from "../cli/src/factory/doctor/index.mjs";
import { readsFor } from "../cli/src/factory/doctor/orchestrate.mjs";
import { PAT_PERMISSIONS, patPermissionsSummary } from "../cli/src/factory/setup/command.mjs";
import { SETUP_LABELS } from "../cli/src/factory/setup/labels.mjs";
import { openKitTag } from "../cli/src/kit-tag.mjs";
import {
  callerText,
  fakeGh,
  factoryFiles,
  goodRoutes,
  jsonLine,
  makeConsumer,
  makeKit,
  ROOT,
  TAG,
} from "./fixtures/doctor/factory-harness.mjs";
import { readFileSync } from "node:fs";

let tmp;
let kitUrl;
const openTag = (opts) => openKitTag({ ...opts, remoteUrl: kitUrl });
const NOW = Date.parse("2026-12-03T10:00:00Z");

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-factory-doctor-"));
  kitUrl = makeKit(tmp);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const example = (name) => readFileSync(join(ROOT, "examples", "factory", name), "utf8");
const config = (edit) => {
  const c = JSON.parse(example("factory-config.json"));
  edit?.(c);
  return `${JSON.stringify(c, null, 2)}\n`;
};

/**
 * Run doctor through `main`; the report's text and exit code, and the fake's calls. A call that
 * passes `now` runs `runDoctor` directly instead, skipping `main`'s argument parsing and wiring.
 */
async function doctor(dir, { routes = goodRoutes(), ci = false, strict = false, now } = {}) {
  const gh = fakeGh(routes);
  const out = [];
  if (now) {
    // `main` does not take a clock; `runDoctor` does, so a test that sets one calls it directly.
    const report = runDoctor({ cwd: dir, runner: gh.runner, ci, strict, openTag, now });
    return {
      code: report.exitCode,
      text: formatReport(report, { version: "test" }),
      calls: gh.calls,
    };
  }
  const code = await main(["doctor", ...(ci ? ["--ci"] : []), ...(strict ? ["--strict"] : [])], {
    cwd: dir,
    stdout: (s) => out.push(s),
    stderr: (s) => out.push(s),
    runner: gh.runner,
    openTag,
  });
  return { code, text: out.join("\n"), calls: gh.calls };
}
/** The status the report gives the check titled `title`. */
const statusOf = (text, title) => {
  const line = text
    .split("\n")
    .find((l) => /^(PASS|WARN|FAIL|SKIP) {2}/.test(l) && l.includes(`${title}:`));
  assert.ok(line, `no line for "${title}" in:\n${text}`);
  return line.slice(0, 4);
};
const titleOf = (id) =>
  Object.fromEntries([
    ...FACTORY_FILE_CHECKS,
    ...FACTORY_LOCAL_CHECKS,
    ...ORCHESTRATE_LOCAL_CHECKS,
  ])[id];
const check = async (id, opts, dir) => {
  const { text, code } = await doctor(dir, opts);
  return { status: statusOf(text, titleOf(id)), text, code };
};

describe("a checkout with no Factory", () => {
  it("is checked exactly as before: no Factory check at all, in either mode", () => {
    // The Kit-owned bundle is in every Consumer: it is no sign of a Factory.
    const dir = makeConsumer(tmp, {
      base: {
        ".github/workflows/caller.yml": callerText("plan"),
        ".github/agent-factory/sweep.mjs": "// bundle v2\n",
      },
    });
    for (const ci of [true, false]) {
      const gh = fakeGh(goodRoutes());
      const report = runDoctor({ cwd: dir, runner: gh.runner, ci, openTag });
      assert.deepEqual(
        report.results.filter((r) => r.id.startsWith("factory-")),
        [],
      );
    }
  });
});

describe("file checks (run in CI mode too)", () => {
  const cases = {
    "factory-config": {
      pass: {},
      fail: { ".github/factory/config.json": config((c) => (c.plan_approval = "sometimes")) },
      failText: /plan_approval is "sometimes"/,
    },
    "factory-caps": {
      pass: { ".github/factory/config.json": config((c) => (c.budget.daily_tokens = 8_000_000)) },
      fail: { ".github/factory/config.json": config((c) => (c.budget.daily_tokens = 1_000_000)) },
      failText: /limits\.build\.l\.tokens is 8000000, over budget\.daily_tokens 1000000/,
    },
    "factory-auto-tiers": {
      pass: {
        ".github/factory/config.json": config((c) => (c.merge.auto_tiers = ["low", "medium"])),
      },
      fail: {
        ".github/factory/config.json": config((c) => (c.merge.auto_tiers = ["low", "high"])),
      },
      failText: /merge\.auto_tiers lists `high`/,
    },
    "factory-risk-rules": {
      pass: {},
      fail: {
        ".github/factory/risk-rules.json": JSON.stringify({
          rules: [{ id: "deps", tier: "medium", when: { paths: ["package.json"] } }],
        }),
      },
      failText: /\.github\/workflows\/\*\* is judged below `high`/,
    },
    "factory-callers": {
      pass: {},
      fail: { ".github/workflows/factory-merge.yml": null },
      failText: /factory-merge\.yml is not there/,
    },
  };
  for (const [id, c] of Object.entries(cases)) {
    for (const ci of [true, false]) {
      it(`${id} passes on a good checkout (${ci ? "CI" : "local"} mode)`, async () => {
        const dir = makeConsumer(tmp, { files: c.pass });
        const r = await check(id, { ci }, dir);
        assert.equal(r.status, "PASS", r.text);
      });
      it(`${id} fails on a bad one (${ci ? "CI" : "local"} mode), with a nonzero exit`, async () => {
        const dir = makeConsumer(tmp, { files: c.fail });
        const r = await check(id, { ci }, dir);
        assert.equal(r.status, "FAIL", r.text);
        assert.match(r.text, c.failText);
        assert.equal(r.code, 1);
      });
    }
  }

  it("a good Factory checkout in CI mode passes every file check and exits 0", async () => {
    const dir = makeConsumer(tmp, {
      files: { ".github/factory/config.json": config((c) => (c.budget.daily_tokens = 40_000_000)) },
    });
    const { text, code } = await doctor(dir, { ci: true });
    for (const [id] of FACTORY_FILE_CHECKS) assert.equal(statusOf(text, titleOf(id)), "PASS", id);
    assert.equal(code, 0, text);
  });

  describe("factory-task-caps: one size-m task's caps against the Daily cap", () => {
    const withDaily = (daily) => ({
      ".github/factory/config.json": config((c) => {
        if (daily === undefined) delete c.budget.daily_tokens;
        else c.budget.daily_tokens = daily;
      }),
    });

    it("warns, and still passes, when plan + build m + review + security take the whole 8M Daily cap", async () => {
      const dir = makeConsumer(tmp, { files: withDaily(8_000_000) });
      const { text, code } = await doctor(dir, { ci: true });
      assert.equal(statusOf(text, titleOf("factory-task-caps")), "WARN", text);
      assert.match(text, /8000000 tokens, 100% of budget\.daily_tokens 8000000/);
      assert.match(text, /raising budget\.daily_tokens or lowering the per-run caps/);
      assert.equal(code, 0, text);
    });

    it("warns at exactly half the Daily cap", async () => {
      const dir = makeConsumer(tmp, { files: withDaily(16_000_000) });
      const r = await check("factory-task-caps", { ci: true }, dir);
      assert.equal(r.status, "WARN", r.text);
      assert.match(r.text, /50% of budget\.daily_tokens 16000000/);
    });

    it("passes under a 40M Daily cap, naming the share", async () => {
      const dir = makeConsumer(tmp, { files: withDaily(40_000_000) });
      const r = await check("factory-task-caps", { ci: true }, dir);
      assert.equal(r.status, "PASS", r.text);
      assert.match(r.text, /20%/);
    });

    it("passes under --strict for the shipped example config, so a copy of it is not refused", async () => {
      const dir = makeConsumer(tmp, {
        files: { ".github/factory/config.json": example("factory-config.json") },
      });
      const r = await check("factory-task-caps", { ci: true, strict: true }, dir);
      assert.equal(r.status, "PASS", r.text);
    });

    it("passes with no Daily cap configured", async () => {
      const dir = makeConsumer(tmp, { files: withDaily(undefined) });
      const r = await check("factory-task-caps", { ci: true }, dir);
      assert.equal(r.status, "PASS", r.text);
    });

    it("is skipped while the factory config is not valid", async () => {
      const dir = makeConsumer(tmp, { files: { ".github/factory/config.json": null } });
      const r = await check("factory-task-caps", { ci: true }, dir);
      assert.equal(r.status, "SKIP", r.text);
    });

    it("--strict fails the warning like any other", async () => {
      const dir = makeConsumer(tmp, { files: withDaily(8_000_000) });
      const { text, code } = await doctor(dir, { ci: true, strict: true });
      assert.match(text, /FAIL {2}One task's caps leave room for more than one a day/);
      assert.equal(code, 1);
    });
  });

  it("factory-risk-rules warns, and still passes, when the rules leave a trust anchor below high", async () => {
    const rules = JSON.parse(example("risk-rules.json"));
    rules.rules = rules.rules.filter((r) => r.id !== "trust-anchors");
    const dir = makeConsumer(tmp, {
      files: { ".github/factory/risk-rules.json": JSON.stringify(rules) },
    });
    const r = await check("factory-risk-rules", { ci: true }, dir);
    assert.equal(r.status, "WARN", r.text);
    assert.match(r.text, /\.security\/\*\* is judged below `high`/);
    assert.match(r.text, /security\/threat-model\.md is judged below `high`/);
    assert.equal(r.code, 0, r.text);
  });

  it("the config schema refuses an unknown key, a bad limit and a bad merge value", async () => {
    for (const edit of [
      (c) => (c.surprise = 1),
      (c) => (c.limits.review.tokens = 0),
      (c) => (c.limits.build.xl = {}),
      (c) => (c.budget.daily_tokens = "5"),
      (c) => (c.merge.mode = "auto"),
      (c) => (c.max_running = 0),
      (c) => (c.max_resolutions = 0),
      // The QA path rule (#646): a list of non-empty globs, or nothing.
      (c) => (c.qa = { app_paths: "src/**" }),
      (c) => (c.qa = { app_paths: [""] }),
      (c) => (c.qa = {}),
      (c) => (c.qa = { app_paths: ["src/**"], app_path: ["x"] }),
      (c) => (c.resolve = null),
      (c) => (c.resolve = { setup_command: "npm ci" }),
      (c) => (c.resolve = { setup_paths: ["/opt/cache"] }),
    ]) {
      const dir = makeConsumer(tmp, { files: { ".github/factory/config.json": config(edit) } });
      const r = await check("factory-config", { ci: true }, dir);
      assert.equal(r.status, "FAIL", String(edit));
    }
  });

  it("the config schema names an invalid ci_repair.evidence and accepts the two it knows", async () => {
    for (const evidence of ["metadata", "sanitised"]) {
      const dir = makeConsumer(tmp, {
        files: { ".github/factory/config.json": config((c) => (c.ci_repair = { evidence })) },
      });
      const r = await check("factory-config", { ci: true }, dir);
      assert.equal(r.status, "PASS", `${evidence}: ${JSON.stringify(r)}`);
    }
    for (const evidence of ["excerpts", "local-only", "Sanitised", "", 1, true, null]) {
      const dir = makeConsumer(tmp, {
        files: { ".github/factory/config.json": config((c) => (c.ci_repair = { evidence })) },
      });
      const r = await check("factory-config", { ci: true }, dir);
      assert.equal(r.status, "FAIL", String(evidence));
      assert.match(JSON.stringify(r), /ci_repair\.evidence is .*, not metadata or sanitised/);
    }
  });

  it("the config schema accepts the Orchestrate engine's resolve settings", async () => {
    const dir = makeConsumer(tmp, {
      files: {
        ".github/factory/config.json": config((c) => {
          c.resolve = {
            test_command: "npm test",
            setup_commands: "npm ci",
            setup_registries: "registry.npmjs.org",
            setup_paths: "/opt/cache",
          };
        }),
      },
    });
    const r = await check("factory-config", { ci: true }, dir);
    assert.equal(r.status, "PASS", r.text);
  });

  describe("the repair Stage's label and Caller (ci_repair.enabled)", () => {
    const REPAIR_CALLER = ".github/workflows/factory-ci-repair.yml";
    const configFile = (value) => config((c) => (value === undefined ? c : (c.ci_repair = value)));

    it("an installation that never opted in passes factory-callers with or without the Caller", async () => {
      for (const enabled of [undefined, { enabled: false }, { enabled: "true" }]) {
        const without = makeConsumer(tmp, {
          files: { ".github/factory/config.json": configFile(enabled) },
        });
        assert.equal((await check("factory-callers", { ci: true }, without)).status, "PASS");
        const withIt = makeConsumer(tmp, {
          files: {
            ".github/factory/config.json": configFile(enabled),
            [REPAIR_CALLER]: callerText("ci-repair"),
          },
        });
        const r = await check("factory-callers", { ci: true }, withIt);
        assert.equal(r.status, "PASS", r.text);
      }
    });

    it("an opted-in installation without the Caller fails factory-callers and names it", async () => {
      const dir = makeConsumer(tmp, {
        files: { ".github/factory/config.json": configFile({ enabled: true }) },
      });
      const r = await check("factory-callers", { ci: true }, dir);
      assert.equal(r.status, "FAIL", r.text);
      assert.match(r.text, /factory-ci-repair\.yml is not there/);
    });

    it("an opted-in installation with the Caller passes, and a Caller on another tag is not a pass", async () => {
      const dir = makeConsumer(tmp, {
        files: {
          ".github/factory/config.json": configFile({ enabled: true }),
          [REPAIR_CALLER]: callerText("ci-repair"),
        },
      });
      assert.equal((await check("factory-callers", { ci: true }, dir)).status, "PASS");
      const stale = makeConsumer(tmp, {
        files: {
          ".github/factory/config.json": configFile({ enabled: true }),
          [REPAIR_CALLER]: callerText("ci-repair", "v0.0.1"),
        },
      });
      assert.notEqual((await check("factory-callers", { ci: true }, stale)).status, "PASS");
    });

    const configRoute = (value) => ({
      "repos/acme/app/contents/.github/factory/config.json?ref=main": (
        Buffer.from(JSON.stringify(value))
          .toString("base64")
          .match(/.{1,16}/g) ?? []
      ).map((line) => line),
    });
    const labels = SETUP_LABELS.map((l) => l.name);

    it("factory-labels requires factory:repairing-ci only once the config on the default branch turns repairs on", async () => {
      const dir = makeConsumer(tmp);
      for (const off of [
        {},
        { ci_repair: { enabled: false } },
        { ci_repair: { enabled: "true" } },
      ]) {
        const routes = { ...goodRoutes(), ...configRoute(off) };
        assert.equal((await check("factory-labels", { routes }, dir)).status, "PASS");
        const present = { ...routes, "repos/acme/app/labels": [...labels, "factory:repairing-ci"] };
        assert.equal((await check("factory-labels", { routes: present }, dir)).status, "PASS");
      }
      const on = { ...goodRoutes(), ...configRoute({ ci_repair: { enabled: true } }) };
      const missing = await check("factory-labels", { routes: on }, dir);
      assert.equal(missing.status, "FAIL", missing.text);
      assert.match(missing.text, /factory:repairing-ci/);
      const present = { ...on, "repos/acme/app/labels": [...labels, "factory:repairing-ci"] };
      assert.equal((await check("factory-labels", { routes: present }, dir)).status, "PASS");
    });
  });

  it("a missing review-respond Caller fails factory-callers and names it", async () => {
    const dir = makeConsumer(tmp, {
      files: { ".github/workflows/factory-review-respond.yml": null },
    });
    const r = await check("factory-callers", { ci: true }, dir);
    assert.equal(r.status, "FAIL", r.text);
    assert.match(r.text, /factory-review-respond\.yml is not there/);
    assert.equal(r.code, 1);
  });

  it("the config schema takes review_respond.findings of blocking or all, and nothing else", async () => {
    for (const findings of ["blocking", "all"]) {
      const dir = makeConsumer(tmp, {
        files: { ".github/factory/config.json": config((c) => (c.review_respond = { findings })) },
      });
      const r = await check("factory-config", { ci: true }, dir);
      assert.equal(r.status, "PASS", r.text);
    }
    for (const bad of [{ findings: "some" }, { findings: 1 }, { finding: "all" }, "all"]) {
      const dir = makeConsumer(tmp, {
        files: { ".github/factory/config.json": config((c) => (c.review_respond = bad)) },
      });
      const r = await check("factory-config", { ci: true }, dir);
      assert.equal(r.status, "FAIL", JSON.stringify(bad));
    }
  });

  it("the doctor page names every blueprint Caller and counts them", () => {
    const row = readFileSync(join(ROOT, "docs", "factory", "doctor.md"), "utf8")
      .split("\n")
      .find((l) => l.startsWith("| `factory-callers`"));
    assert.ok(row, "the page has a factory-callers row");
    const words = [
      "zero",
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
      "seven",
      "eight",
      "nine",
      "ten",
      "eleven",
      "twelve",
    ];
    assert.ok(row.includes(`All ${words[FACTORY_CALLERS.length]} blueprint Callers`), "the count");
    for (const name of FACTORY_CALLERS) {
      const short = name === "factory-dispatcher" ? name : name.replace("factory", "");
      assert.ok(row.includes(`\`${short}\``), name);
    }
  });

  it("the example config shows review_respond.findings and limits.review_respond", () => {
    const c = JSON.parse(example("factory-config.json"));
    assert.equal(c.review_respond.findings, "blocking");
    assert.ok(c.limits.review_respond.tokens > 0);
  });

  it("Callers pinned to different tags fail the pins check and leave factory-callers skipped", async () => {
    const stale = callerText("plan").replaceAll(TAG, "v1.0.0-beta.14");
    const dir = makeConsumer(tmp, { files: { ".github/workflows/factory-plan.yml": stale } });
    const { text } = await doctor(dir, { ci: true });
    assert.equal(statusOf(text, "uses: pins agree"), "FAIL");
    assert.equal(statusOf(text, titleOf("factory-callers")), "SKIP");
  });

  it("a CLI pin of another version than the tag fails factory-callers", async () => {
    const cli = callerText("plan").replace(`agent-kit@${TAG.slice(1)}`, "agent-kit@1.0.0-beta.1");
    const dir = makeConsumer(tmp, { files: { ".github/workflows/factory-plan.yml": cli } });
    const r = await check("factory-callers", { ci: true }, dir);
    assert.equal(r.status, "FAIL");
    assert.match(r.text, /installs the CLI at 1\.0\.0-beta\.1, not 1\.0\.0-beta\.15/);
  });

  it("a missing config and missing risk rules are failures, not crashes", async () => {
    const dir = makeConsumer(tmp, {
      files: { ".github/factory/config.json": null, ".github/factory/risk-rules.json": null },
    });
    const { text } = await doctor(dir, { ci: true });
    assert.equal(statusOf(text, titleOf("factory-config")), "FAIL");
    assert.equal(statusOf(text, titleOf("factory-risk-rules")), "FAIL");
    assert.equal(statusOf(text, titleOf("factory-caps")), "SKIP");
  });

  it("the Orchestrate engine has no Callers and no bundle: the Callers check is skipped", async () => {
    const dir = makeConsumer(tmp, {
      base: {
        ".github/factory/config.json": example("factory-config.json"),
        ".github/factory/risk-rules.json": example("risk-rules.json"),
        ".github/workflows/caller.yml": callerText("plan"),
      },
    });
    const r = await check("factory-callers", { ci: true }, dir);
    assert.equal(r.status, "SKIP");
  });

  it("CI mode lists every local Factory check as skipped, never as passed", async () => {
    const dir = makeConsumer(tmp);
    const { text } = await doctor(dir, { ci: true });
    for (const [id] of FACTORY_LOCAL_CHECKS) assert.equal(statusOf(text, titleOf(id)), "SKIP", id);
  });
});

const without = (routes, ...keys) =>
  Object.fromEntries(Object.entries(routes).filter(([k]) => !keys.includes(k)));
const app = (over) => [
  jsonLine(["123", "Iv1.abc", "selected", { contents: "write", pull_requests: "write", ...over }]),
];
const rulesetWith = (edit) => {
  const base = JSON.parse(goodRoutes()["repos/acme/app/rulesets/1"]);
  edit(base);
  return JSON.stringify(base);
};

const PACK = (name, ref = "main") => `repos/acme/app/contents/security/${name}.md?ref=${ref}`;

describe("the Threat pack check (#804)", () => {
  it("fails and names both files when neither is on the trusted branch, with the way out", async () => {
    const dir = makeConsumer(tmp);
    const routes = {
      ...goodRoutes(),
      [PACK("threat-model")]: { http: 404 },
      [PACK("findings-ledger")]: { http: 404 },
    };
    const r = await check("factory-threat-pack", { routes }, dir);
    assert.equal(r.status, "FAIL", r.text);
    assert.equal(r.code, 1);
    assert.match(r.text, /security\/threat-model\.md/);
    assert.match(r.text, /security\/findings-ledger\.md/);
    assert.match(r.text, /needs threat pack/);
    assert.match(r.text, /agent-kit init --factory writes starters/);
  });

  it("fails when only the findings ledger is missing, and names only it", async () => {
    const dir = makeConsumer(tmp);
    const routes = { ...goodRoutes(), [PACK("findings-ledger")]: { http: 404 } };
    const r = await check("factory-threat-pack", { routes }, dir);
    assert.equal(r.status, "FAIL", r.text);
    assert.match(r.text, /findings-ledger\.md/);
    assert.doesNotMatch(r.text.replace(/.*Threat pack is on.*/g, ""), /threat-model\.md\n/);
  });

  it("fails on a folder where a file should be", async () => {
    const dir = makeConsumer(tmp);
    const routes = { ...goodRoutes(), [PACK("threat-model")]: JSON.stringify([{ type: "file" }]) };
    const r = await check("factory-threat-pack", { routes }, dir);
    assert.equal(r.status, "FAIL", r.text);
  });

  it("skips, and does not fail, when the read is refused (a 403 is not 'missing')", async () => {
    const dir = makeConsumer(tmp);
    const routes = { ...goodRoutes(), [PACK("threat-model")]: { http: 403 } };
    const r = await check("factory-threat-pack", { routes }, dir);
    assert.equal(r.status, "SKIP", r.text);
    assert.match(r.text, /Could not read the Threat pack on main/);
  });

  it("is not needed when no Caller job runs the security Stage with factory: true", async () => {
    const dir = makeConsumer(tmp, {
      files: {
        ".github/workflows/factory-security.yml": callerText("security").replace(
          /^(\s+)factory: true/m,
          "$1factory: false",
        ),
      },
    });
    const r = await doctor(dir, {
      routes: { ...goodRoutes(), [PACK("threat-model")]: { http: 404 } },
    });
    assert.equal(statusOf(r.text, titleOf("factory-threat-pack")), "SKIP", r.text);
  });

  it("reads the Caller's trusted_branch, not the default branch", async () => {
    const dir = makeConsumer(tmp, {
      files: {
        ".github/workflows/factory-security.yml": callerText("security").replace(
          /(\n\s*)findings_ledger_path:([^\n]*)/,
          "$1findings_ledger_path:$2$1trusted_branch: release",
        ),
      },
    });
    // On main both are there; on release the ledger is not.
    const routes = {
      ...goodRoutes(),
      [PACK("threat-model", "release")]: JSON.stringify({ type: "file" }),
    };
    const r = await check("factory-threat-pack", { routes }, dir);
    assert.equal(r.status, "FAIL", r.text);
    assert.match(r.text, /not on release/);
  });

  it("is listed as skipped in CI mode, with the other local checks", async () => {
    const dir = makeConsumer(tmp);
    const { text } = await doctor(dir, { ci: true });
    assert.equal(statusOf(text, titleOf("factory-threat-pack")), "SKIP");
  });
});

describe("local checks (an admin gh login)", () => {
  const cases = {
    "factory-labels": {
      fail: { "repos/acme/app/labels": ["factory:queued", "bug"] },
      failText: /Factory label\(s\) do not exist/,
    },
    "factory-control": {
      fail: {
        graphql: JSON.stringify({ data: { repository: { pinnedIssues: { nodes: [] } } } }),
      },
      failText: /control issue #12 is not pinned/,
    },
    "factory-app": {
      fail: { "orgs/acme/installations": app({ workflows: "write" }) },
      failText: /permissions are .*workflows: write/,
    },
    "factory-environment": {
      fail: {
        "repos/acme/app/environments/factory-publish/secrets": [],
      },
      failText: /AGENT_KIT_APP_PRIVATE_KEY is not set in factory-publish/,
    },
    "factory-client-id": {
      fail: { "repos/acme/app/actions/variables": ["AGENT_KIT_FACTORY_ENABLED"] },
      failText: /AGENT_KIT_APP_ID is not set/,
    },
    "factory-ruleset": {
      fail: {
        "repos/acme/app/rulesets/1": rulesetWith(
          (r) => (r.bypass_actors = [{ actor_type: "Integration", actor_id: 9 }]),
        ),
      },
      failText: /lists an App \(Integration\) as a bypass actor/,
    },
    "factory-required-context": {
      fail: {
        "repos/acme/app/rulesets/1": rulesetWith((r) =>
          r.rules.push({
            type: "required_status_checks",
            parameters: { required_status_checks: [{ context: "factory/qa" }] },
          }),
        ),
      },
      failText: /requires factory\/qa/,
    },
    "factory-threat-pack": {
      fail: { "repos/acme/app/contents/security/threat-model.md?ref=main": { http: 404 } },
      failText: /Threat pack is not on main[^\n]*\n[^\n]*security\/threat-model\.md/,
    },
  };
  it("factory-labels names a missing factory:review-responding and passes once it exists", async () => {
    const dir = makeConsumer(tmp);
    const without = SETUP_LABELS.map((l) => l.name).filter(
      (n) => n !== "factory:review-responding",
    );
    const bad = await check(
      "factory-labels",
      { routes: { ...goodRoutes(), "repos/acme/app/labels": without } },
      dir,
    );
    assert.equal(bad.status, "FAIL", bad.text);
    assert.match(bad.text, /factory:review-responding/);
    assert.equal(bad.code, 1);
    const good = await check("factory-labels", {}, dir);
    assert.equal(good.status, "PASS", good.text);
  });

  for (const [id, c] of Object.entries(cases)) {
    it(`${id} passes on a good repository`, async () => {
      const dir = makeConsumer(tmp);
      const r = await check(id, {}, dir);
      assert.equal(r.status, "PASS", r.text);
    });
    it(`${id} fails on a bad one, with a nonzero exit`, async () => {
      const dir = makeConsumer(tmp);
      const r = await check(id, { routes: { ...goodRoutes(), ...c.fail } }, dir);
      assert.equal(r.status, "FAIL", r.text);
      assert.match(r.text, c.failText);
      assert.equal(r.code, 1);
    });
  }

  it("the control issue shows a live Engine lease, and says so when there is none", async () => {
    const dir = makeConsumer(tmp);
    const expires = new Date(NOW + 3_600_000).toISOString().replace(".000Z", "Z");
    const lease = `<!-- factory:engine v=1 id=e1 host=laptop expires=${expires} -->\nlease`;
    const now = () => NOW;
    const live = await doctor(dir, {
      now,
      routes: {
        ...goodRoutes(),
        "repos/acme/app/issues/12/comments?per_page=100": [jsonLine([5, "alice", lease])],
        "repos/acme/app/collaborators/alice/permission": "write\n",
      },
    });
    assert.match(live.text, new RegExp(`Engine lease live: laptop until ${expires}`));
    assert.match(live.text, /written by alice/);
    // The same lease, read by a clock past its expiry, is not live: doctor uses the clock it is given.
    const expired = await doctor(dir, {
      now: () => NOW + 2 * 3_600_000,
      routes: {
        ...goodRoutes(),
        "repos/acme/app/issues/12/comments?per_page=100": [jsonLine([5, "alice", lease])],
        "repos/acme/app/collaborators/alice/permission": "write\n",
      },
    });
    assert.match(expired.text, /No live Engine lease/);
    assert.doesNotMatch(expired.text, /Engine lease live/);
    // A lease from someone without write access (or whose access cannot be read) is not shown.
    const planted = await doctor(dir, {
      now,
      routes: {
        ...goodRoutes(),
        "repos/acme/app/issues/12/comments?per_page=100": [
          jsonLine([5, "mallory", lease]),
          jsonLine([6, "bob", lease]),
        ],
        "repos/acme/app/collaborators/mallory/permission": "read\n",
      },
    });
    assert.match(planted.text, /No live Engine lease/);
    const none = await doctor(dir, {
      now,
      routes: { ...goodRoutes(), "repos/acme/app/issues/12/comments?per_page=100": [] },
    });
    assert.match(none.text, /No live Engine lease/);
  });

  describe("the control issue's lock", () => {
    const ISSUES = "repos/acme/app/issues?state=open&per_page=100";
    const body = "<!-- factory:control v=1 -->\nFactory control";
    const withLock = (locked) => ({
      ...goodRoutes(),
      [ISSUES]: [jsonLine([12, body, locked])],
    });

    it("warns when the control issue is unlocked, with the fix, and --strict fails it", async () => {
      const dir = makeConsumer(tmp);
      const r = await check("factory-control", { routes: withLock(false) }, dir);
      assert.equal(r.status, "WARN", r.text);
      assert.match(r.text, /control issue #12 is not locked/);
      assert.match(r.text, /agent-kit factory setup/);
      assert.match(r.text, /gh api --method PUT repos\/acme\/app\/issues\/12\/lock/);
      const strict = await doctor(dir, { routes: withLock(false), strict: true });
      assert.match(
        strict.text,
        /FAIL {2}Factory control issue is pinned: .*\(warning; failed by --strict\)/,
      );
    });

    it("says nothing about the lock when the issue is locked", async () => {
      const dir = makeConsumer(tmp);
      const r = await check("factory-control", { routes: withLock(true) }, dir);
      assert.equal(r.status, "PASS", r.text);
      assert.doesNotMatch(r.text, /locked/i);
    });

    it("says nothing about the lock when there is no control issue (that check reports it)", async () => {
      const dir = makeConsumer(tmp);
      const r = await check("factory-control", { routes: { ...goodRoutes(), [ISSUES]: [] } }, dir);
      assert.equal(r.status, "FAIL");
      assert.doesNotMatch(r.text, /locked/i);
    });

    it("an unpinned, unlocked issue still fails, and names both", async () => {
      const dir = makeConsumer(tmp);
      const r = await check(
        "factory-control",
        {
          routes: {
            ...withLock(false),
            graphql: JSON.stringify({ data: { repository: { pinnedIssues: { nodes: [] } } } }),
          },
        },
        dir,
      );
      assert.equal(r.status, "FAIL");
      assert.match(r.text, /not pinned/);
      assert.match(r.text, /not locked/);
    });
  });

  it("a missing control issue fails factory-control", async () => {
    const dir = makeConsumer(tmp);
    const r = await check(
      "factory-control",
      { routes: { ...goodRoutes(), "repos/acme/app/issues?state=open&per_page=100": [] } },
      dir,
    );
    assert.equal(r.status, "FAIL");
  });

  it("the App fails when installed on all repositories, and a personal account's is skipped", async () => {
    const dir = makeConsumer(tmp);
    const all = [
      jsonLine(["123", "Iv1.abc", "all", { contents: "write", pull_requests: "write" }]),
    ];
    const r = await check(
      "factory-app",
      { routes: { ...goodRoutes(), "orgs/acme/installations": all } },
      dir,
    );
    assert.equal(r.status, "FAIL");
    assert.match(r.text, /not on acme\/app only/);
    const personal = await check(
      "factory-app",
      {
        routes: {
          ...goodRoutes(),
          repo: {
            nameWithOwner: "me/app",
            isInOrganization: false,
            viewerPermission: "ADMIN",
            defaultBranchRef: { name: "main" },
          },
        },
      },
      dir,
    );
    assert.equal(personal.status, "SKIP");
  });

  it("the key may be a repository secret (a private Free repository); neither place fails", async () => {
    const dir = makeConsumer(tmp);
    const repoSecret = {
      ...goodRoutes(),
      "repos/acme/app/environments/factory-publish": { http: 404 },
      "repos/acme/app/actions/secrets": ["AGENT_KIT_APP_PRIVATE_KEY"],
    };
    assert.equal((await check("factory-environment", { routes: repoSecret }, dir)).status, "PASS");
    const neither = {
      ...goodRoutes(),
      "repos/acme/app/environments/factory-publish": { http: 404 },
    };
    assert.equal((await check("factory-environment", { routes: neither }, dir)).status, "FAIL");
  });

  it("skips an environment it cannot read, never calling the key missing", async () => {
    const dir = makeConsumer(tmp);
    const env = "repos/acme/app/environments/factory-publish";
    for (const over of [
      { [env]: { http: 403 } },
      { [`${env}/secrets`]: { http: 403 } },
      { [`${env}/secrets`]: { http: 404 } },
    ]) {
      const routes = { ...goodRoutes(), ...over };
      const r = await check("factory-environment", { routes }, dir);
      assert.equal(r.status, "SKIP", r.text);
      assert.match(r.text, /factory-publish environment could not be read/);
    }
  });

  it("warns when the environment's branch policies do not list the default branch", async () => {
    const dir = makeConsumer(tmp);
    const policies = "repos/acme/app/environments/factory-publish/deployment-branch-policies";
    for (const listed of [[], ["release/*"]]) {
      const routes = { ...goodRoutes(), [policies]: listed };
      const r = await check("factory-environment", { routes }, dir);
      assert.equal(r.status, "WARN", r.text);
      assert.match(r.text, /factory-publish does not let main deploy/);
      assert.match(r.text, /add main to its deployment branches/);
    }
    // Listed by name or by pattern; and a list that cannot be read is no fault.
    for (const listed of [["main"], ["*"], { http: 403 }]) {
      const routes = { ...goodRoutes(), [policies]: listed };
      const r = await check("factory-environment", { routes }, dir);
      assert.equal(r.status, "PASS", r.text);
    }
  });

  it("an environment open to every branch is a warning, and --strict fails it", async () => {
    const dir = makeConsumer(tmp);
    const routes = {
      ...goodRoutes(),
      "repos/acme/app/environments/factory-publish": JSON.stringify({
        name: "factory-publish",
        deployment_branch_policy: null,
      }),
    };
    const r = await check("factory-environment", { routes }, dir);
    assert.equal(r.status, "WARN");
    // A Factory run creates `factory-publish` the first time a job names it, with no branch policy.
    assert.match(r.text, /a Factory run may have created factory-publish/);
    assert.match(r.text, /limit its deployment branches to the default branch/);
    const strict = await doctor(dir, { routes, strict: true });
    assert.match(
      strict.text,
      /FAIL {2}Factory environment and key secret are set: .*\(warning; failed by --strict\)/,
    );
  });

  it("no default-branch ruleset fails factory-ruleset", async () => {
    const dir = makeConsumer(tmp);
    const routes = { ...goodRoutes(), "repos/acme/app/rulesets?includes_parents=true": [] };
    assert.equal((await check("factory-ruleset", { routes }, dir)).status, "FAIL");
  });

  it("a required factory/* check in branch protection fails factory-required-context", async () => {
    const dir = makeConsumer(tmp);
    const routes = {
      ...goodRoutes(),
      "repos/acme/app/branches/main/protection/required_status_checks": JSON.stringify({
        contexts: ["factory/review"],
        checks: [],
      }),
    };
    const r = await check("factory-required-context", { routes }, dir);
    assert.equal(r.status, "FAIL");
    assert.match(r.text, /branch protection on main requires factory\/review/);
  });

  it("the Orchestrate engine has no App, environment or client ID: those checks are skipped", async () => {
    delete process.env.AGENT_KIT_GITHUB_TOKEN;
    const dir = makeConsumer(tmp, {
      base: {
        ".github/factory/config.json": example("factory-config.json"),
        ".github/factory/risk-rules.json": example("risk-rules.json"),
        ".github/workflows/caller.yml": callerText("plan"),
      },
    });
    const { text } = await doctor(dir);
    for (const id of ["factory-app", "factory-environment", "factory-client-id"]) {
      assert.equal(statusOf(text, titleOf(id)), "SKIP", id);
    }
  });
});

describe("what doctor reports and never fails on", () => {
  it("reports the Kill switch on, off and unset, each as a pass", async () => {
    const dir = makeConsumer(tmp);
    const set = (value) => ({
      ...goodRoutes(),
      "repos/acme/app/actions/variables/AGENT_KIT_FACTORY_ENABLED":
        value === null ? { http: 404 } : JSON.stringify({ value }),
    });
    for (const [value, said] of [
      ["true", /AGENT_KIT_FACTORY_ENABLED is true: the Factory is on/],
      ["TRUE", /not exactly true: the Factory is drained/],
      [null, /is not set: the Factory is drained/],
    ]) {
      const r = await check("factory-kill-switch", { routes: set(value) }, dir);
      assert.equal(r.status, "PASS");
      assert.match(r.text, said);
    }
  });

  it("reports a Daily cap override as a pass, and an unset one as a pass", async () => {
    const dir = makeConsumer(tmp);
    const unset = await check("factory-cap-override", {}, dir);
    assert.equal(unset.status, "PASS");
    assert.match(unset.text, /AGENT_KIT_FACTORY_DAILY_TOKENS is not set/);
    const routes = {
      ...goodRoutes(),
      "repos/acme/app/actions/variables/AGENT_KIT_FACTORY_DAILY_TOKENS": JSON.stringify({
        value: "9000000",
      }),
    };
    const set = await check("factory-cap-override", { routes }, dir);
    assert.equal(set.status, "PASS");
    assert.match(set.text, /"9000000": it overrides budget\.daily_tokens/);
  });

  it("a drained Factory with an override still exits 0, even with --strict", async () => {
    const dir = makeConsumer(tmp);
    const routes = {
      ...goodRoutes(),
      "repos/acme/app/actions/variables/AGENT_KIT_FACTORY_ENABLED": JSON.stringify({
        value: "false",
      }),
      "repos/acme/app/actions/variables/AGENT_KIT_FACTORY_DAILY_TOKENS": JSON.stringify({
        value: "1",
      }),
    };
    const { text } = await doctor(dir, { routes, strict: true });
    for (const id of ["factory-kill-switch", "factory-cap-override"]) {
      assert.equal(statusOf(text, titleOf(id)), "PASS");
    }
  });
});

describe("doctor.md's 'Reports, never failures' table", () => {
  const page = readFileSync(join(ROOT, "docs", "factory", "doctor.md"), "utf8");
  const section = page.slice(
    page.indexOf("## Reports, never failures"),
    page.indexOf("## Exit code"),
  );
  const documented = [...section.matchAll(/^\| `(factory-[a-z-]+)`/gm)].map((m) => m[1]);

  it("lists exactly the checks whose title says 'reported, never failed', each a real local check", () => {
    const ids = new Set(FACTORY_LOCAL_CHECKS.map(([id]) => id));
    const reported = FACTORY_LOCAL_CHECKS.filter(([, title]) =>
      /reported, never failed/.test(title),
    ).map(([id]) => id);
    assert.ok(reported.length >= 3);
    for (const id of documented) assert.ok(ids.has(id), `${id} is not in FACTORY_LOCAL_CHECKS`);
    assert.deepEqual([...documented].sort(), [...reported].sort());
  });
});

describe("the Run Record sink check (reported, never failed)", () => {
  const VAR = "repos/acme/app/actions/variables/AGENT_KIT_RECORDS_SINK";
  const SECRETS = "repos/acme/app/actions/secrets";
  const sinkRoutes = ({ sink, token, repo, secrets, over = {} } = {}) => ({
    ...goodRoutes(),
    ...(sink === undefined ? {} : { [VAR]: JSON.stringify({ value: sink }) }),
    [SECRETS]: secrets ?? (token ? ["AGENT_KIT_RECORDS_TOKEN"] : []),
    ...(repo === undefined ? {} : { "repos/acme/records": JSON.stringify({ private: repo }) }),
    ...over,
  });
  const sink = async (routes, opts = {}) => {
    const dir = makeConsumer(tmp);
    const r = await check("factory-sink", { routes, ...opts }, dir);
    return { ...r, calls: undefined };
  };

  it("reports where records are kept when both settings are set and the sink is private", async () => {
    const r = await sink(sinkRoutes({ sink: "acme/records", token: true, repo: true }));
    assert.equal(r.status, "PASS");
    assert.match(r.text, /records: kept in acme\/records \(private\)/);
  });

  it("reports 'not kept' with a pointer to the docs when neither is set", async () => {
    const r = await sink(sinkRoutes());
    assert.equal(r.status, "PASS");
    assert.match(r.text, /records: not kept/);
    assert.match(r.text, /docs\/factory\/setup\.md/);
  });

  it("warns, naming the missing one, when only one is set", async () => {
    const noToken = await sink(sinkRoutes({ sink: "acme/records", token: false }));
    assert.equal(noToken.status, "WARN");
    assert.match(noToken.text, /AGENT_KIT_RECORDS_TOKEN is not set/);
    const noSink = await sink(sinkRoutes({ token: true }));
    assert.equal(noSink.status, "WARN");
    assert.match(noSink.text, /AGENT_KIT_RECORDS_SINK is not set/);
  });

  it("warns, never fails, when the sink is public, because every record write would be refused", async () => {
    const r = await sink(sinkRoutes({ sink: "acme/records", token: true, repo: false }));
    assert.equal(r.status, "WARN");
    assert.match(r.text, /acme\/records is public/);
    assert.match(r.text, /refuse/);
  });

  it("says the privacy was not checked when doctor cannot read the sink repository", async () => {
    const r = await sink(sinkRoutes({ sink: "acme/records", token: true }));
    assert.equal(r.status, "PASS");
    assert.match(r.text, /could not read acme\/records/);
    assert.match(r.text, /not checked/);
  });

  it("warns on a sink that is not owner/name, and never reads a path built from it", async () => {
    const dir = makeConsumer(tmp);
    const routes = sinkRoutes({ sink: "../orgs/x", token: true });
    const { text, calls } = await doctor(dir, { routes });
    assert.equal(statusOf(text, titleOf("factory-sink")), "WARN");
    assert.match(text, /not owner\/name/);
    assert.ok(!calls.some((a) => a.some((x) => String(x).includes("orgs/x"))));
  });

  it("says the token was not checked, and does not call it unset, when the secrets cannot be read", async () => {
    const denied = { [SECRETS]: { http: 403 } };
    const withSink = await sink(sinkRoutes({ sink: "acme/records", repo: true, over: denied }));
    assert.equal(withSink.status, "PASS");
    assert.match(withSink.text, /AGENT_KIT_RECORDS_TOKEN was not checked/);
    assert.doesNotMatch(withSink.text, /AGENT_KIT_RECORDS_TOKEN is not set/);
    const none = await sink(sinkRoutes({ over: denied }));
    assert.equal(none.status, "PASS");
    assert.match(none.text, /records: not kept/);
    assert.match(none.text, /AGENT_KIT_RECORDS_TOKEN was not checked/);
  });

  it("does not call an organization's token unset when the organization's secrets cannot be read", async () => {
    // goodRoutes() is an Organization repository; its organization-secrets read is refused.
    const r = await sink(
      sinkRoutes({
        sink: "acme/records",
        token: false,
        repo: true,
        over: { "repos/acme/app/actions/organization-secrets": { http: 403 } },
      }),
    );
    assert.equal(r.status, "PASS");
    assert.match(r.text, /AGENT_KIT_RECORDS_TOKEN was not checked/);
  });

  it("is listed as skipped in CI mode, and names the token in its title", async () => {
    const dir = makeConsumer(tmp);
    const { text } = await doctor(dir, { ci: true });
    assert.equal(statusOf(text, titleOf("factory-sink")), "SKIP");
    assert.match(titleOf("factory-sink"), /token/);
  });

  it("reports a sink read that fails for any other reason as skipped, never a failure", async () => {
    const r = await sink(sinkRoutes({ over: { [VAR]: { http: 500 } }, token: true }));
    assert.equal(r.status, "SKIP");
    assert.match(r.text, /could not read AGENT_KIT_RECORDS_SINK/);
  });
});

describe("the Orchestrate engine's own checks", () => {
  const TOKEN = "github_pat_FAKE0123456789";
  const ORC_FILES = {
    ".github/factory/config.json": example("factory-config.json"),
    ".github/factory/risk-rules.json": example("risk-rules.json"),
  };
  let saved;
  before(() => {
    saved = process.env.AGENT_KIT_GITHUB_TOKEN;
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENT_KIT_GITHUB_TOKEN;
    else process.env.AGENT_KIT_GITHUB_TOKEN = saved;
  });

  /** doctor over an Orchestrate checkout whose environment holds `token`; a fake GitHub behind the token. */
  async function orchestrate(opts = {}) {
    const {
      repos = ["acme/app"],
      probe = {},
      scopes = false,
      denied = [],
      rateLimited = [],
      unreadable = false,
    } = opts;
    const token = "token" in opts ? opts.token : TOKEN;
    if (token === undefined) delete process.env.AGENT_KIT_GITHUB_TOKEN;
    else process.env.AGENT_KIT_GITHUB_TOKEN = token;
    const dir = makeConsumer(tmp, { base: ORC_FILES });
    const base = fakeGh(goodRoutes());
    const asToken = [];
    const runner = (cmd, args, opts) => {
      if (cmd !== "gh" || opts?.env?.GH_TOKEN === undefined) return base.runner(cmd, args, opts);
      asToken.push({ args, env: opts.env });
      const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
      if (args.join(" ") === "api -i user") {
        const head = scopes ? "x-oauth-scopes: repo\r\n" : "";
        return ok(`HTTP/2 200\r\n${head}\r\n${JSON.stringify({ login: "factory-bot" })}`);
      }
      if (args[1]?.startsWith("user/repos") && unreadable) {
        return { status: 1, stdout: "", stderr: "gh: Resource not accessible (HTTP 403)" };
      }
      if (args[1]?.startsWith("user/repos")) {
        return ok(
          JSON.stringify([
            repos.map((r) =>
              typeof r === "string"
                ? { full_name: r, permissions: { admin: true, push: true, pull: true } }
                : r,
            ),
          ]),
        );
      }
      const endpoint = args.at(-1);
      const varsMatch = endpoint.match(/^repos\/([^/]+\/[^/]+)\/actions\/variables\?per_page=1$/);
      if (varsMatch && probe[varsMatch[1]]) return probe[varsMatch[1]];
      if (rateLimited.some((d) => endpoint.includes(d))) {
        return { status: 1, stdout: "", stderr: "gh: API rate limit exceeded (HTTP 403)" };
      }
      if (denied.some((d) => endpoint.includes(d))) {
        return { status: 1, stdout: "", stderr: "gh: Resource not accessible (HTTP 403)" };
      }
      if (varsMatch) return ok(JSON.stringify({ total_count: 0, variables: [] }));
      return ok("[]");
    };
    const out = [];
    const code = await main(["doctor"], {
      cwd: dir,
      stdout: (s) => out.push(s),
      stderr: (s) => out.push(s),
      runner,
      openTag,
    });
    return { text: out.join("\n"), code, asToken, calls: base.calls };
  }

  it("checks the Threat pack on the Orchestrate engine, which has no security Caller (#804)", async () => {
    const { text } = await orchestrate();
    assert.equal(statusOf(text, titleOf("factory-threat-pack")), "PASS", text);
  });

  it("passes a fine-grained token that reaches this repository only and reads what the engine reads", async () => {
    const { text, asToken } = await orchestrate();
    assert.equal(statusOf(text, titleOf("factory-token")), "PASS");
    assert.equal(statusOf(text, titleOf("factory-token-reads")), "PASS");
    assert.match(text, /factory-bot's token is fine-grained and reaches acme\/app only/);
    assert.ok(asToken.length >= 7);
    // The token travels in the call's environment, never an argument, and every read is a GET.
    for (const { args, env } of asToken) {
      assert.equal(env.GH_TOKEN, TOKEN);
      assert.ok(!args.join(" ").includes(TOKEN));
    }
    assert.ok(!text.includes(TOKEN));
    for (const { args } of asToken.filter((c) => c.args.includes("--method"))) {
      assert.deepEqual(args.slice(args.indexOf("--method"), args.indexOf("--method") + 2), [
        "--method",
        "GET",
      ]);
    }
  });

  it("fails a classic token and a token that reaches another repository, and reads nothing through them", async () => {
    for (const opts of [
      { scopes: true },
      { token: `ghp_${"a".repeat(20)}` },
      { repos: ["acme/app", "acme/other"] },
    ]) {
      const { text, code } = await orchestrate(opts);
      assert.equal(statusOf(text, titleOf("factory-token")), "FAIL", JSON.stringify(opts));
      assert.equal(statusOf(text, titleOf("factory-token-reads")), "SKIP", JSON.stringify(opts));
      assert.equal(code, 1);
    }
  });

  it("reads one endpoint per permission of the list, so a new permission adds a read", () => {
    const reads = readsFor("acme/app", "main");
    assert.deepEqual(
      reads.map(([name]) => name),
      PAT_PERMISSIONS.map(([name]) => name),
    );
    assert.deepEqual(reads[0], ["Contents", "repos/acme/app/commits/main"]);
    const more = [...PAT_PERMISSIONS, ["Widgets", "Read and write", "repos/{repo}/widgets"]];
    assert.deepEqual(readsFor("acme/app", "main", more).at(-1), [
      "Widgets",
      "repos/acme/app/widgets",
    ]);
  });

  it("says what the token needs from the one list when a read is refused", async () => {
    const { text } = await orchestrate({ denied: ["actions/variables"] });
    assert.ok(text.includes(`It needs ${patPermissionsSummary()}.`), text);
  });

  it("fails a token that cannot read the Variables, and names the permission", async () => {
    const { text, code } = await orchestrate({ denied: ["actions/variables"] });
    assert.equal(statusOf(text, titleOf("factory-token")), "WARN");
    assert.equal(statusOf(text, titleOf("factory-token-reads")), "FAIL");
    assert.match(text, /cannot read Variables on acme\/app/);
    assert.equal(code, 1);

    const multi = await orchestrate({
      repos: ["acme/app", "acme/other"],
      denied: ["actions/variables"],
    });
    assert.equal(statusOf(multi.text, titleOf("factory-token")), "FAIL");
    assert.match(multi.text, /Give the token Variables: Read-only on acme\/app/);
    assert.equal(statusOf(multi.text, titleOf("factory-token-reads")), "SKIP");
    assert.equal(multi.code, 1);
  });

  it("warns instead of failing factory-token-reads when a read returns a rate-limited 403", async () => {
    const { text } = await orchestrate({
      rateLimited: [
        "actions/variables",
        "commits/main",
        "issues",
        "pulls",
        "statuses",
        "security-advisories",
      ],
    });
    assert.equal(statusOf(text, titleOf("factory-token")), "WARN");
    assert.equal(statusOf(text, titleOf("factory-token-reads")), "WARN");
    assert.match(text, /due to rate limiting, so permissions were not checked/);
    assert.doesNotMatch(text, /cannot read Contents|It needs/);
  });

  it("passes when listed public repos probe 403 and skips probing push: false repos, matching factory run", async () => {
    const denied = { status: 1, stdout: "", stderr: "gh: Resource not accessible (HTTP 403)" };
    const { text, asToken } = await orchestrate({
      repos: [
        { full_name: "acme/app", permissions: { admin: true, push: true, pull: true } },
        { full_name: "acme/public", permissions: { admin: true, push: true, pull: true } },
        { full_name: "acme/readonly", permissions: { admin: false, push: false, pull: true } },
      ],
      probe: { "acme/public": denied },
    });
    assert.equal(statusOf(text, titleOf("factory-token")), "PASS");
    assert.equal(statusOf(text, titleOf("factory-token-reads")), "PASS");
    assert.ok(
      !asToken.some(({ args }) => args.join(" ").includes("acme/readonly")),
      "push: false repo must never be probed",
    );
    const errProbe = await orchestrate({
      repos: ["acme/app", "acme/flaky"],
      probe: { "acme/flaky": { status: 1, stdout: "", stderr: "gh: Bad Gateway (HTTP 502)" } },
    });
    assert.equal(statusOf(errProbe.text, titleOf("factory-token")), "WARN");
    assert.match(errProbe.text, /acme\/flaky/);
  });

  it("fails a token that cannot read the repository's security advisories, and names the permission", async () => {
    const { text, code, asToken } = await orchestrate({ denied: ["security-advisories"] });
    assert.equal(statusOf(text, titleOf("factory-token-reads")), "FAIL");
    assert.match(text, /cannot read Repository security advisories on acme\/app/);
    assert.equal(code, 1);
    assert.ok(
      asToken.some(({ args }) => args.at(-1) === "repos/acme/app/security-advisories?per_page=1"),
    );
  });

  it("warns when the token's reach cannot be read, and fails a value that is not a token", async () => {
    const warned = await orchestrate({ unreadable: true });
    assert.equal(statusOf(warned.text, titleOf("factory-token")), "WARN");
    assert.match(warned.text, /reach could not be read/);
    const bad = await orchestrate({ token: "not a token" });
    assert.equal(statusOf(bad.text, titleOf("factory-token")), "FAIL");
    assert.equal(statusOf(bad.text, titleOf("factory-token-reads")), "SKIP");
    assert.equal(bad.asToken.length, 0);
  });

  it("skips, and says why, where it cannot read the token: unset, or an op:// reference", async () => {
    for (const [token, why] of [
      [undefined, /AGENT_KIT_GITHUB_TOKEN is not set in this environment/],
      ["op://vault/factory/token", /an op:\/\/ reference: doctor runs no op/],
    ]) {
      const { text, asToken } = await orchestrate({ token });
      assert.equal(statusOf(text, titleOf("factory-token")), "SKIP");
      assert.equal(statusOf(text, titleOf("factory-token-reads")), "SKIP");
      assert.match(text, why);
      assert.equal(asToken.length, 0);
    }
  });

  it("lists nothing of its own on a Workflow checkout", async () => {
    process.env.AGENT_KIT_GITHUB_TOKEN = TOKEN;
    const dir = makeConsumer(tmp);
    const { text } = await doctor(dir);
    assert.doesNotMatch(text, /Orchestrate token/);
  });
});

describe("doctor only reads GitHub", () => {
  it("every Factory call is a GET, plus the one GraphQL query for the pinned issues", async () => {
    const dir = makeConsumer(tmp);
    const { calls } = await doctor(dir);
    const api = calls.filter((a) => a[0] === "api");
    assert.ok(api.length > 10);
    for (const args of api) {
      const rest = args[1] === "--hostname" ? args.slice(3) : args.slice(1);
      if (rest[0] === "graphql") {
        assert.match(rest.join(" "), /query=query\(\$o:String!,\$n:String!\)\{repository/);
        assert.doesNotMatch(rest.join(" "), /mutation/);
      } else assert.deepEqual(rest.slice(0, 2), ["--method", "GET"]);
    }
    assert.ok(calls.every((a) => !a.includes("-X")));
  });

  it("runDoctor takes a clock, so a lease that has expired is not shown as live", () => {
    const dir = makeConsumer(tmp);
    const gh = fakeGh(goodRoutes());
    const report = runDoctor({ cwd: dir, runner: gh.runner, openTag, now: () => NOW + 86_400_000 });
    const control = report.results.find((r) => r.id === "factory-control");
    assert.match(control.details.join("\n"), /No live Engine lease/);
  });
});
