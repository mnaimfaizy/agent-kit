/**
 * Contract test for scripts/factory-live-run-wizard.sh (#656, part of #643).
 *
 * The wizard walks the maintainer through the Factory's first live run. Every
 * command it runs goes through a stub on PATH that records the call, so no case
 * here touches GitHub, npm, git or a browser:
 * - in dry mode the whole wizard runs on scripted input, every stage prints, and no
 *   external command is called at all (any call to a stub fails the test);
 * - in a live run where the maintainer says no to everything, no write command runs;
 * - in a live run where the maintainer says yes, each write runs, in order, and no
 *   command is given a private key (the wizard never asks for one).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WIZARD = join(ROOT, "scripts", "factory-live-run-wizard.sh");
const STAGES = 15;
const roots = [];
after(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Every tool the wizard might call, as a stub that logs its call and exits `exit`. */
function sandbox({ exit = 99 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wizard-"));
  roots.push(dir);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const log = join(dir, "calls.log");
  for (const tool of [
    "gh",
    "git",
    "npx",
    "npm",
    "node",
    "open",
    "xdg-open",
    "wslview",
    "explorer.exe",
    "systemctl",
    "aws",
  ]) {
    writeFileSync(
      join(bin, tool),
      `#!/bin/sh\necho "${tool} $*" | tr "\\n" " " >> "${log}"\necho >> "${log}"\necho "$PWD" >> "${log}.cwd"\n` +
        // A clone makes its folder, as the real one does.
        (tool === "gh" ? `[ "$1 $2" = "repo clone" ] && mkdir -p "$4"\n` : "") +
        `exit ${exit}\n`,
    );
    chmodSync(join(bin, tool), 0o755);
  }
  const work = join(dir, "work");
  mkdirSync(work);
  return { dir, bin, log, work };
}

function run(box, { dry, input }) {
  const env = {
    PATH: [box.bin, "/usr/bin", "/bin"].join(delimiter),
    HOME: box.dir,
    TERM: "dumb",
    ...(dry ? { FACTORY_WIZARD_DRY_RUN: "1" } : {}),
  };
  // The banner's Enter, the answers, then whatever the case feeds every prompt after them.
  const answers = ["", "owner/scratch", "v1.0.0-beta.16", "", ""].join("\n") + "\n";
  const stdin = answers + input.repeat(200);
  const r = spawnSync("bash", [WIZARD], { cwd: box.work, env, input: stdin, encoding: "utf8" });
  const cwds = existsSync(`${box.log}.cwd`)
    ? readFileSync(`${box.log}.cwd`, "utf8").trim().split("\n")
    : [];
  const calls = existsSync(box.log)
    ? readFileSync(box.log, "utf8").trim().split("\n").filter(Boolean)
    : [];
  return { ...r, calls, cwds, out: `${r.stdout}${r.stderr}` };
}

const stagesRun = (out) => [...out.matchAll(/Stage (\d+)\/(\d+) /g)].map((m) => Number(m[1]));
const WRITES = [
  /^gh repo create/,
  /^gh repo clone/,
  /^gh secret set/,
  /^gh variable set/,
  /^gh issue create/,
  /^git (add|commit|push)/,
  / init --factory/,
  / factory setup/,
  /^npx/,
];

describe("the first live run wizard", () => {
  it("is valid bash and executable", () => {
    assert.equal(spawnSync("bash", ["-n", WIZARD]).status, 0);
    assert.ok(statSync(WIZARD).mode & 0o111, "the wizard is not executable");
  });

  it("runs all its stages in dry mode, calls nothing, and writes nothing", () => {
    const box = sandbox();
    const r = run(box, { dry: true, input: "y\n" });
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(
      stagesRun(r.out),
      Array.from({ length: STAGES }, (_, i) => i + 1),
    );
    assert.match(r.out, /DRY RUN: nothing ran/);
    // Not one stub was called: no gh, git, npx, node or browser.
    assert.deepEqual(r.calls, [], `a dry run called: ${r.calls.join("; ")}`);
    // No folder or file appeared in the working directory.
    assert.deepEqual(readdirSync(box.work), []);
  });

  it("warns before Agent-kit's setup that the GITHUB_TOKEN lock check is not confirmed", () => {
    const r = run(sandbox(), { dry: true, input: "\n" });
    assert.match(r.out, /did not confirm that GITHUB_TOKEN can comment on a locked control issue/);
    assert.match(r.out, /answer NO to/);
  });

  it("the lock-check log filter drops the echoed script and keeps only error lines", () => {
    const src = readFileSync(WIZARD, "utf8");
    const fn = src.match(/lock_check_errors\(\) \{[\s\S]*?\n\}\n/)?.[0];
    assert.ok(fn, "lock_check_errors is in the wizard");
    const log = [
      'comment\tRun gh issue comment\t2026-01-01T00:00:00Z ##[group]Run gh issue comment "$ISSUE" --body "lock-check: GITHUB_TOKEN can comment on the locked control issue"',
      "comment\tRun gh issue comment\t2026-01-01T00:00:00Z lock-check: the locked control issue",
      "comment\tRun gh issue comment\t2026-01-01T00:00:01Z GraphQL: Unable to create comment because issue is locked. (addComment)",
      "comment\tRun gh issue comment\t2026-01-01T00:00:01Z gh: HTTP 403: Forbidden",
    ].join("\n");
    const r = spawnSync("bash", ["-c", `${fn}\nlock_check_errors`], {
      input: log,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split("\n");
    assert.equal(lines.length, 2, r.stdout);
    assert.match(lines[0], /issue is locked/);
    assert.match(lines[1], /HTTP 403/);
    const echoed = spawnSync("bash", ["-c", `${fn}\nlock_check_errors`], {
      input: log.split("\n").slice(0, 2).join("\n"),
      encoding: "utf8",
    });
    assert.equal(echoed.stdout.trim(), "", "the echoed script alone matches nothing");
  });

  it("add_lock_check_workflow writes a workflow that parses as YAML and keeps its trigger, permission and comment", (t) => {
    if (spawnSync("uv", ["--version"]).error) {
      t.skip("uv is not installed: the YAML parse runs PyYAML through uv");
      return;
    }
    const src = readFileSync(WIZARD, "utf8");
    const fn = src.match(/add_lock_check_workflow\(\) \{[\s\S]*?\n\}\n/)?.[0];
    assert.ok(fn, "add_lock_check_workflow is in the wizard");
    const dir = mkdtempSync(join(tmpdir(), "wizard-lock-"));
    roots.push(dir);
    const w = spawnSync("bash", ["-c", `${fn}\nadd_lock_check_workflow`], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(w.status, 0, w.stderr);
    // PyYAML is the repo's YAML parser (pyproject.toml); the node side has none.
    const p = spawnSync(
      "uv",
      [
        "run",
        "--project",
        ROOT,
        "python",
        "-I",
        "-c",
        "import json,sys,yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))",
        join(dir, ".github", "workflows", "lock-check.yml"),
      ],
      { encoding: "utf8" },
    );
    assert.ifError(p.error);
    assert.equal(p.status, 0, `the workflow does not parse as YAML: ${p.stderr}`);
    const wf = JSON.parse(p.stdout);
    const trigger = wf.on ?? wf.true;
    assert.equal(trigger.workflow_dispatch.inputs.issue.required, true);
    assert.equal(wf.permissions.issues, "write");
    const run = wf.jobs.comment.steps[0].run;
    assert.match(run, /gh issue comment/);
    assert.match(run, /--body "lock-check: /);
    assert.equal(wf.jobs.comment.steps[0].env.GH_TOKEN, "${{ github.token }}");
  });

  it("the lock-check run guard compares run ids, not clocks, and tells a failed read from no new run", () => {
    const src = readFileSync(WIZARD, "utf8");
    const helper = (n) => {
      const fn = src.match(new RegExp(`${n}\\(\\) \\{[\\s\\S]*?\\n\\}\\n`))?.[0];
      assert.ok(fn, `${n} is in the wizard`);
      return fn;
    };
    const fns = [helper("lock_check_latest_id"), helper("lock_check_started_after")].join("\n");
    const rc = (latest, before) =>
      spawnSync(
        "bash",
        ["-c", `gh() { ${latest}; }\n${fns}\nlock_check_started_after repo "$1"`, "x", before],
        { encoding: "utf8" },
      ).status;
    assert.equal(rc("echo 105", "104"), 0, "a newer run id is this dispatch's run");
    assert.equal(rc("echo 105", ""), 0, "no run before the dispatch, one now");
    assert.equal(rc("echo 104", "104"), 1, "the same latest run: the dispatch started none");
    assert.equal(rc("true", "104"), 1, "no run at all");
    assert.equal(rc("return 1", "104"), 2, "a failed read is not 'no new run'");
    assert.equal(rc("echo 105", "unknown"), 2, "an unreadable 'before' decides nothing");
  });

  it("the no-run advice blames the workflow file only when the dispatch ran", () => {
    const src = readFileSync(WIZARD, "utf8");
    const fn = src.match(/lock_check_no_run_advice\(\) \{[\s\S]*?\n\}\n/)?.[0];
    assert.ok(fn, "lock_check_no_run_advice is in the wizard");
    const advice = (dispatched) =>
      spawnSync(
        "bash",
        ["-c", `warn() { echo "$*"; }\n${fn}\nlock_check_no_run_advice o/r "$1"`, "x", dispatched],
        { encoding: "utf8" },
      ).stdout;
    const ran = advice("1");
    assert.match(ran, /started no new run/);
    assert.match(ran, /lock-check\.yml on o\/r is the suspect/);
    assert.doesNotMatch(ran, /gh workflow run/);
    const notRan = advice("0");
    assert.match(notRan, /started no new run/);
    assert.match(notRan, /declined or failed/);
    assert.match(notRan, /gh workflow run lock-check\.yml --repo o\/r -f issue=/);
    assert.doesNotMatch(notRan, /is the suspect/);
  });

  it("Stage 5 tells a declined or failed dispatch from one that ran (the unit case above covers the one that ran)", () => {
    const declined = run(sandbox({ exit: 0 }), { dry: false, input: "n\n" });
    assert.equal(declined.status, 0, declined.out);
    assert.match(declined.out, /started no new run/);
    assert.match(declined.out, /declined or failed/);
    assert.doesNotMatch(declined.out, /is the suspect/);
    // With every answer yes the stubbed gh finds no control issue, so the dispatch itself fails: still not the file's fault.
    const failed = run(sandbox({ exit: 0 }), { dry: false, input: "y\n" });
    assert.equal(failed.status, 0, failed.out);
    assert.match(failed.out, /declined or failed/);
    assert.doesNotMatch(failed.out, /is the suspect/);
  });

  it("the lease check counts an edit (expires moved forward, by comment id), not only a new comment", () => {
    const src = readFileSync(WIZARD, "utf8");
    const fn = src.match(/lock_check_lease_moved\(\) \{[\s\S]*?\n\}\n/)?.[0];
    assert.ok(fn, "lock_check_lease_moved is in the wizard");
    const row = (id, exp) => `${id}\t2026-01-01T00:00:00Z\t${exp}\tfalse`;
    const check = (before, after) =>
      spawnSync("bash", ["-c", `${fn}\nlock_check_lease_moved "$1" "$2"`, "x", before, after], {
        encoding: "utf8",
      });
    const moved = check(row(5, "2026-01-01T00:01:00Z"), row(5, "2026-01-01T00:02:00Z"));
    assert.equal(moved.status, 0, moved.stdout);
    assert.match(moved.stdout, /moved forward/);
    const same = check(row(5, "2026-01-01T00:01:00Z"), row(5, "2026-01-01T00:01:00Z"));
    assert.notEqual(same.status, 0);
    assert.match(same.stdout, /did NOT move/);
    const fresh = check("", row(9, "2026-01-01T00:01:00Z"));
    assert.notEqual(fresh.status, 0, "a new comment alone is only a post");
    assert.match(fresh.stdout, /only a post/);
  });

  it("names whose step each stage is and what proves each fake-only part", () => {
    const r = run(sandbox(), { dry: true, input: "\n" });
    assert.equal((r.out.match(/Whose step:/g) ?? []).length, STAGES);
    assert.match(r.out, /SECOND one/);
    assert.match(r.out, /has no QA reusable/);
    for (const part of ["S3 raw-folder Sink", "systemd unit", "merge gate in shadow"])
      assert.match(r.out, new RegExp(part));
    assert.match(r.out, /proves it live/);
  });

  it("runs no write when the maintainer says no to every question", () => {
    const box = sandbox({ exit: 0 });
    const r = run(box, { dry: false, input: "n\n" });
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(
      stagesRun(r.out),
      Array.from({ length: STAGES }, (_, i) => i + 1),
    );
    const writes = r.calls.filter((c) => WRITES.some((w) => w.test(c)));
    assert.deepEqual(writes, [], `a write ran without a yes: ${writes.join("; ")}`);
    assert.match(r.out, /still to do by hand/);
  });

  it("runs each write only after a yes, in order, and never handles a private key", () => {
    const box = sandbox({ exit: 0 });
    const r = run(box, { dry: false, input: "y\n" });
    assert.equal(r.status, 0, r.out);
    const at = (re) => r.calls.findIndex((c) => re.test(c));
    const order = [
      /^gh repo create owner\/scratch --private/,
      /^gh repo clone owner\/scratch/,
      / init --factory --yes --tag v1\.0\.0-beta\.16 --codeowners @owner/,
      /^git push/,
      / factory setup --repo owner\/scratch/,
      /^gh variable set AGENT_KIT_FACTORY_ENABLED --body true --repo owner\/scratch/,
      /^gh issue create --repo owner\/scratch/,
    ];
    const idx = order.map(at);
    assert.ok(
      idx.every((i) => i >= 0),
      `missing a step: ${JSON.stringify(idx)}\n${r.calls.join("\n")}`,
    );
    assert.deepEqual(
      [...idx].sort((a, b) => a - b),
      idx,
      "the writes ran out of order",
    );
    // The Kill switch comes after setup, and the model key comes from gh's own prompt.
    assert.ok(at(/^gh secret set CLAUDE_CODE_OAUTH_TOKEN/) >= 0);
    assert.ok(!r.calls.some((c) => /AGENT_KIT_APP_PRIVATE_KEY|BEGIN .*PRIVATE KEY/.test(c)));
    // The stages (below the library's marker) never read a secret or write an env file.
    const stages = readFileSync(WIZARD, "utf8").split("STAGES: the first live run")[1];
    assert.doesNotMatch(stages, /ask_secret|write_env|set_secret|read -rs/);
  });

  it("runs each doctor in its own repository's folder, with --repo", () => {
    const r = run(sandbox({ exit: 0 }), { dry: false, input: "y\n" });
    const scratch = r.calls.findIndex((c) => /doctor --repo owner\/scratch\s*$/.test(c));
    assert.ok(scratch >= 0, r.calls.join("\n"));
    assert.match(r.cwds[scratch], /\/factory-live-run\/scratch$/);
    const kit = r.calls.findIndex((c) => /doctor --repo mnaimfaizy\/agent-kit\s*$/.test(c));
    assert.ok(kit >= 0);
    assert.equal(r.cwds[kit], ROOT);
  });

  it("adds the 'test' check the scratch ruleset requires before the first push", () => {
    const box = sandbox({ exit: 0 });
    const r = run(box, { dry: false, input: "y\n" });
    const yml = join(box.work, "factory-live-run", "scratch", ".github", "workflows", "test.yml");
    assert.match(readFileSync(yml, "utf8"), /^name: test$/m);
    assert.match(readFileSync(yml, "utf8"), /^ {2}test:$/m);
    const push = r.calls.findIndex((c) => /^git push/.test(c));
    assert.ok(push >= 0);
  });

  it("proves the S3 Sink and systemd on a second scratch repository on the Orchestrate engine, and defers the gate", () => {
    const r = run(sandbox({ exit: 0 }), { dry: false, input: "y\n" });
    assert.ok(r.calls.some((c) => / init --factory --engine orchestrate /.test(c)));
    assert.ok(
      r.calls.some((c) =>
        / factory setup --engine orchestrate --repo owner\/factory-scratch-orchestrate/.test(c),
      ),
    );
    assert.ok(
      r.calls.some((c) =>
        /^gh variable set AGENT_KIT_FACTORY_ENABLED --body true --repo owner\/factory-scratch-orchestrate/.test(
          c,
        ),
      ),
    );
    assert.match(r.out, /AGENT_KIT_GITHUB_TOKEN/);
    assert.match(r.out, /DEFERRED until a tag that ships the QA reusable/);
    // The deferred gate stage saves no evidence and reads nothing.
    assert.ok(!r.calls.some((c) => /factory:gate/.test(c)));
  });
});
