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
// The tag the wizard adopts by default: this checkout's CLI release (#802).
const RELEASE_TAG = `v${JSON.parse(readFileSync(join(ROOT, "cli", "package.json"), "utf8")).version}`;
const OLD_TAG = "v1.0.0-beta.16";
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

function run(box, { dry, input, tag = "" }) {
  const env = {
    PATH: [box.bin, "/usr/bin", "/bin"].join(delimiter),
    HOME: box.dir,
    TERM: "dumb",
    ...(dry ? { FACTORY_WIZARD_DRY_RUN: "1" } : {}),
  };
  // The banner's Enter, the answers, then whatever the case feeds every prompt after them.
  // An empty tag accepts the default.
  const answers = ["", "owner/scratch", tag, "", ""].join("\n") + "\n";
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

  it("prints the optional Run Record step in a dry run: both writes planned, none made, and it says skipping leaves both unset", () => {
    const r = run(sandbox(), { dry: true, input: "y\n" });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /OPTIONAL, and you can skip it/);
    assert.match(r.out, /Skipping leaves both unset/);
    assert.match(r.out, /gh secret set AGENT_KIT_RECORDS_TOKEN --repo owner\/scratch/);
    assert.match(r.out, /gh variable set AGENT_KIT_RECORDS_SINK/);
    assert.match(r.out, /docs\/factory\/setup\.md#secrets-and-variables/);
    assert.deepEqual(r.calls, [], "a dry run called a tool");
    // The token goes to gh's own prompt: the stages never read one.
    assert.doesNotMatch(r.out, /AGENT_KIT_RECORDS_TOKEN=|--body .*TOKEN/);
  });

  it("leaves both Run Record settings unset when the maintainer says no", () => {
    const r = run(sandbox({ exit: 0 }), { dry: false, input: "n\n" });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /AGENT_KIT_RECORDS_SINK and AGENT_KIT_RECORDS_TOKEN stay unset/);
    assert.deepEqual(
      r.calls.filter((c) => /AGENT_KIT_RECORDS/.test(c)),
      [],
    );
  });

  it("refuses a Run Record sink that is not an owner/name before it reaches gh, and sets neither value", () => {
    // Every prompt answers "y", so the sink repository is "y".
    const r = run(sandbox({ exit: 0 }), { dry: false, input: "y\n" });
    assert.match(r.out, /y is not an owner\/name\. Nothing was set/);
    assert.deepEqual(
      r.calls.filter((c) => /AGENT_KIT_RECORDS|repo view/.test(c)),
      [],
    );
  });
});

/**
 * The Run Record step, run alone: the functions are lifted out of the script and run against a fake
 * `gh` and the library's helpers, so each refusal and each order can be driven without the 15 stages.
 */
describe("the wizard's Run Record step", () => {
  const src = readFileSync(WIZARD, "utf8");
  const fn = (name) => {
    const text = src.match(new RegExp(`\\n${name}\\(\\) \\{[\\s\\S]*?\\n\\}\\n`))?.[0];
    assert.ok(text, `${name} is in the wizard`);
    return text;
  };
  const FUNCTIONS = [fn("sink_repo_ok"), fn("sink_visibility"), fn("records_sink_step")].join("\n");

  /** Run the step with `answers` on stdin; `view` is the fake `gh repo view` answer, `secret` whether the token write works. */
  function step({
    answers = "y\nacme/records\n",
    view = "true",
    viewFails = "",
    secret = true,
    variable = true,
    dry = false,
  } = {}) {
    const script = `
      DONE_WRITES=(); SKIPPED=()
      say() { printf '%s\\n' "$*"; }
      note() { printf '%s\\n' "$*"; }
      warn() { printf 'WARN %s\\n' "$*"; }
      is_dry() { [[ "$DRY" == 1 ]]; }
      confirm() { local r=""; read -r r || true; [[ "$r" =~ ^[Yy] ]]; }
      ask() { local v=""; read -r v || return 1; printf -v "$1" '%s' "$v"; }
      run_write() { local what="$1"; shift; echo "WRITE: $*"
        case "$*" in
          *"secret set"*) [[ "$SECRET_OK" == 1 ]] && DONE_WRITES+=("$what") ;;
          *"variable set"*) [[ "$VAR_OK" == 1 ]] && DONE_WRITES+=("$what") ;;
        esac; return 0; }
      gh() { echo "$*" >> "$GHLOG"
        if [[ -n "$VIEW_FAILS" ]]; then echo "$VIEW_FAILS" >&2; return 1; fi
        echo "$VIEW"; }
      ${FUNCTIONS}
      records_sink_step acme/app
    `;
    const ghlog = join(mkdtempSync(join(tmpdir(), "wizard-sink-")), "gh.log");
    roots.push(dirname(ghlog));
    const r = spawnSync("bash", ["-c", script], {
      input: answers,
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        GHLOG: ghlog,
        DRY: dry ? "1" : "0",
        VIEW: view,
        VIEW_FAILS: viewFails,
        SECRET_OK: secret ? "1" : "0",
        VAR_OK: variable ? "1" : "0",
      },
    });
    const lines = `${r.stdout}${r.stderr}`;
    return {
      status: r.status,
      out: lines,
      writes: lines.split("\n").filter((l) => l.startsWith("WRITE:")),
      gh: existsSync(ghlog) ? readFileSync(ghlog, "utf8").trim().split("\n") : [],
    };
  }

  it("sets the token first and the sink second, for a private repository, and passes no token", () => {
    const r = step();
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.writes, [
      "WRITE: gh secret set AGENT_KIT_RECORDS_TOKEN --repo acme/app",
      "WRITE: gh variable set AGENT_KIT_RECORDS_SINK --body acme/records --repo acme/app",
    ]);
  });

  it("refuses a public sink and sets neither", () => {
    const r = step({ view: "false" });
    assert.deepEqual(r.writes, []);
    assert.match(r.out, /acme\/records is public.*Nothing was set/);
  });

  it("refuses a sink that does not exist, saying it may also be one this login cannot see", () => {
    const r = step({
      viewFails: "GraphQL: Could not resolve to a Repository with the name 'acme/records'.",
    });
    assert.deepEqual(r.writes, []);
    assert.match(r.out, /does not exist, or this gh login cannot see it/);
  });

  it("does not call a repository missing or public when gh failed for another reason", () => {
    const r = step({ viewFails: "error connecting to api.github.com" });
    assert.deepEqual(r.writes, []);
    assert.match(r.out, /could not read acme\/records \(error connecting to api\.github\.com\)/);
    assert.doesNotMatch(r.out, /does not exist|is public/);
  });

  it("reads a visibility gh did not give as unreadable, not as private", () => {
    const r = step({ view: "" });
    assert.deepEqual(r.writes, []);
    assert.match(r.out, /could not read acme\/records \(gh gave no visibility\)/);
  });

  it("refuses a name that could be read as a gh flag or a path, before any gh call", () => {
    for (const bad of ["--web", "records", "acme/..", "acme/a/b", "-x/y"]) {
      const r = step({ answers: `y\n${bad}\n` });
      assert.deepEqual(r.writes, [], bad);
      assert.deepEqual(r.gh, [], bad);
      assert.match(r.out, /not an owner\/name/, bad);
    }
  });

  it("sets no sink variable when the token write is declined or fails", () => {
    const r = step({ secret: false });
    assert.deepEqual(r.writes, ["WRITE: gh secret set AGENT_KIT_RECORDS_TOKEN --repo acme/app"]);
    assert.match(r.out, /both settings are unset/);
  });

  it("says the token is set but the sink is not when only the variable write fails", () => {
    const r = step({ variable: false });
    assert.equal(r.writes.length, 2);
    assert.match(r.out, /the token is set, but AGENT_KIT_RECORDS_SINK is not/);
    assert.match(
      r.out,
      /gh variable set AGENT_KIT_RECORDS_SINK --body acme\/records --repo acme\/app/,
    );
  });

  it("asks nothing and writes nothing when declined, or when no repository is given", () => {
    assert.deepEqual(step({ answers: "n\n" }).writes, []);
    const none = step({ answers: "y\n\n" });
    assert.deepEqual(none.writes, []);
    assert.match(none.out, /both settings stay unset/);
  });

  it("in a dry run reads no answer and calls no gh, only prints the two planned writes", () => {
    const r = step({ dry: true, answers: "" });
    assert.deepEqual(r.gh, []);
    assert.equal(r.writes.length, 2);
  });
});

describe("the first live run wizard, continued", () => {
  it("names whose step each stage is and what proves each fake-only part", () => {
    const r = run(sandbox(), { dry: true, input: "\n" });
    assert.equal((r.out.match(/Whose step:/g) ?? []).length, STAGES);
    assert.match(r.out, /SECOND one/);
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
      new RegExp(
        ` init --factory --yes --tag ${RELEASE_TAG.replaceAll(".", "\\.")} --codeowners @owner`,
      ),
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

  it("proves the S3 Sink and systemd on a second scratch repository on the Orchestrate engine, and reads the gate", () => {
    const box = sandbox({ exit: 0 });
    const r = run(box, { dry: false, input: "y\n" });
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
    // At the current release the gate is read, not deferred: it saves its report as evidence.
    assert.doesNotMatch(r.out, /DEFERRED/);
    assert.ok(
      r.calls.some((c) =>
        / factory report --json --gate --since 30d --repo owner\/scratch/.test(c),
      ),
    );
    // run() feeds no answer for the evidence folder, so the first "y" names it.
    assert.ok(existsSync(join(box.work, "y", "scratch-merge-gate-shadow.json")));
    assert.ok(!r.calls.some((c) => /factory:gate/.test(c)));
    assert.match(r.out, /QA and security both start from factory:checking on this engine/);
    assert.match(r.out, /needs threat pack/);
  });

  it("warns in Stage 12 that the engine has no qa-declare step at v1.0.0-beta.20", () => {
    const r = run(sandbox({ exit: 0 }), { dry: true, input: "\n", tag: "v1.0.0-beta.20" });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /The engine at v1\.0\.0-beta\.20 has no qa-declare step/);
    assert.match(r.out, /moves to factory:needs-decision after the QA retries/);
  });

  it("drops the Stage 12 qa-declare warning at a tag that ships the declare step", () => {
    const r = run(sandbox({ exit: 0 }), { dry: true, input: "\n", tag: "v1.0.0-beta.21" });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /QA and security both start from factory:checking on this engine/);
    assert.doesNotMatch(r.out, /has no qa-declare step/);
  });

  it("defers the gate and keeps the old-tag caveats at a tag before the QA reusable", () => {
    const r = run(sandbox({ exit: 0 }), { dry: true, input: "\n", tag: OLD_TAG });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /has no QA reusable/);
    assert.match(r.out, /QA ending 'error' is expected \(no QA reusable at v1\.0\.0-beta\.16\)/);
    assert.equal((r.out.match(/does not lock/g) ?? []).length, 3, "the lock caveats");
    assert.match(r.out, /does not offer the optional Run Record sink/);
    assert.match(r.out, /DEFERRED until a tag that ships the QA reusable/);
    assert.match(r.out, /QA and security both start from factory:checking on this engine/);
    assert.match(r.out, /needs threat pack/);
    assert.match(r.out, /The engine at v1\.0\.0-beta\.16 has no qa-declare step/);
    assert.doesNotMatch(r.out, /On the Orchestrate engine this task's QA Stage ends 'error'/);
    assert.match(
      r.out,
      new RegExp(`is not this checkout's release \\(${RELEASE_TAG.replaceAll(".", "\\.")}\\)`),
    );
    assert.equal((r.out.match(/Whose step:/g) ?? []).length, STAGES);
    assert.deepEqual(r.calls, []);
  });

  it("adopts the current release by default, in a dry run and in a live run", () => {
    const dry = run(sandbox(), { dry: true, input: "\n" });
    assert.equal(dry.status, 0, dry.out);
    assert.match(
      dry.out,
      new RegExp(`init --factory --yes --tag ${RELEASE_TAG.replaceAll(".", "\\.")} `),
    );
    assert.match(
      dry.out,
      new RegExp(`@mnaimfaizy/agent-kit@${RELEASE_TAG.slice(1).replaceAll(".", "\\.")} `),
    );
    for (const stale of [
      /has no QA reusable/,
      /DEFERRED/,
      /does not lock/,
      /does not offer/,
      /beta\.16/,
    ])
      assert.doesNotMatch(dry.out, stale);
    // The banner promises nothing it does not do (ENV_FILE is /dev/null).
    assert.doesNotMatch(dry.out, /remembers values/);
    assert.match(dry.out, /It keeps no\s+answers: a re-run asks every question again/);
    // Stage 10: setup creates an App only when none is configured.
    assert.match(dry.out, /creates an App only if Agent-kit has none yet/);
    assert.doesNotMatch(dry.out, /a second App|Install the new App/);
    // Lock: setup locks (and asks); the wizard locks only if still unlocked.
    assert.match(dry.out, /locks it only if it is still unlocked/);
    // The engine now runs qa-declare, so no note waves off an Orchestrate QA error.
    assert.doesNotMatch(dry.out, /On the Orchestrate engine this task's QA Stage ends 'error'/);
    assert.match(dry.out, /A QA 'error' on this Workflow repository is a real failure/);
    assert.deepEqual(dry.calls, [], "a dry run reads the version without calling a tool");
    const live = run(sandbox({ exit: 0 }), { dry: false, input: "y\n" });
    assert.ok(
      live.calls.some((c) =>
        c.startsWith(
          `npx --yes @mnaimfaizy/agent-kit@${RELEASE_TAG.slice(1)} init --factory --yes --tag ${RELEASE_TAG} `,
        ),
      ),
      live.calls.join("\n"),
    );
  });

  describe("lock_control_issue", () => {
    const src = readFileSync(WIZARD, "utf8");
    const fns = ["control_issue_of", "lock_control_issue"].map((name) => {
      const f = src.match(new RegExp(`\\n${name}\\(\\) \\{[\\s\\S]*?\\n\\}\\n`))?.[0];
      assert.ok(f, `${name} is in the wizard`);
      return f;
    });
    /** `locked` is what the fake `gh api ... --jq .locked` prints; `readFails` makes that read fail. */
    function lock({ locked = "false", readFails = false } = {}) {
      const dir = mkdtempSync(join(tmpdir(), "wizard-lock-"));
      roots.push(dir);
      const log = join(dir, "gh.log");
      const script = `
        warn() { printf 'WARN %s\\n' "$*"; }
        gh() { echo "$*" >> "$GHLOG"
          case "$*" in
            "issue list"*) echo 7 ;;
            "api --method PUT"*) ;;
            "api repos/"*) [[ "$READ_FAILS" == 1 ]] && return 1; echo "$LOCKED" ;;
          esac; }
        ${fns.join("\n")}
        lock_control_issue owner/r
      `;
      const r = spawnSync("bash", ["-c", script], {
        encoding: "utf8",
        env: {
          PATH: "/usr/bin:/bin",
          GHLOG: log,
          LOCKED: locked,
          READ_FAILS: readFails ? "1" : "0",
        },
      });
      const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
      return { status: r.status, out: r.stdout + r.stderr, calls };
    }

    it("skips the write when the issue is already locked", () => {
      const r = lock({ locked: "true" });
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /already locked; no write/);
      assert.ok(!r.calls.some((c) => c.includes("--method PUT")), r.calls.join("\n"));
    });

    it("locks an unlocked issue with one PUT", () => {
      const r = lock({ locked: "false" });
      assert.equal(r.status, 0, r.out);
      assert.deepEqual(
        r.calls.filter((c) => c.includes("--method PUT")),
        ["api --method PUT repos/owner/r/issues/7/lock"],
      );
    });

    it("does not lock blindly when the read fails", () => {
      const r = lock({ readFails: true });
      assert.notEqual(r.status, 0);
      assert.ok(!r.calls.some((c) => c.includes("--method PUT")), r.calls.join("\n"));
    });
  });

  it("tag_before is true only for a v1.0.0-beta.N older than BETA, compared as numbers", () => {
    const src = readFileSync(WIZARD, "utf8");
    const fn = src.match(/\ntag_before\(\) \{[\s\S]*?\n\}\n/)?.[0];
    assert.ok(fn, "tag_before is in the wizard");
    const before = (tag, beta) =>
      spawnSync("bash", ["-c", `${fn}\ntag_before "$1" "$2"`, "x", tag, String(beta)]).status === 0;
    assert.equal(before("v1.0.0-beta.16", 17), true);
    assert.equal(before("v1.0.0-beta.17", 17), false);
    assert.equal(before("v1.0.0-beta.19", 17), false);
    assert.equal(before("v1.0.0-beta.9", 17), true, "numeric, not lexical");
    assert.equal(before("v1.0.0-beta.17", 18), true);
    assert.equal(before("v1.0.0", 17), false);
    assert.equal(before("v1.2.0", 17), false);
    assert.equal(before("not-a-tag", 17), false);
    assert.equal(before("", 17), false);
  });

  it("kit_release_tag reads this checkout's CLI version, and prints nothing when it cannot", () => {
    const src = readFileSync(WIZARD, "utf8");
    const fn = src.match(/\nkit_release_tag\(\) \{[\s\S]*?\n\}\n/)?.[0];
    assert.ok(fn, "kit_release_tag is in the wizard");
    const read = (root) =>
      spawnSync("bash", ["-c", `KIT_ROOT="$1"\n${fn}\nkit_release_tag`, "x", root], {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin" },
      });
    assert.equal(read(ROOT).stdout.trim(), RELEASE_TAG);
    const empty = read(join(tmpdir(), "no-such-kit"));
    assert.notEqual(empty.status, 0);
    assert.equal(empty.stdout, "");
  });
});

/** The "still to set" list (#681): the wizard asks the CLI for it, in the scratch repository's folder. */
describe("the wizard's still-to-set list", () => {
  const src = readFileSync(WIZARD, "utf8");
  const fn = src.match(/\nstill_to_set\(\) \{[\s\S]*?\n\}\n/)?.[0];

  it("is printed in a dry run as a planned read, and nothing runs or is written", () => {
    const box = sandbox();
    const r = run(box, { dry: true, input: "y\n" });
    assert.match(r.out, /Still to set: each Factory Stage/);
    assert.match(r.out, /read-only: still_to_set .*owner\/scratch/);
    assert.match(r.out, /dry run: would run this \(the still-to-set list for owner\/scratch\)/);
    assert.deepEqual(r.calls, [], `a dry run called: ${r.calls.join("; ")}`);
    assert.deepEqual(readdirSync(box.work), []);
  });

  it("names the Threat pack where the wizard checks init's files, and where it lists what is still to set (#804)", () => {
    const stage3 = src.slice(
      src.indexOf('stage "Scratch repository: clone it'),
      src.indexOf("# ── Stage 4"),
    );
    assert.match(
      stage3,
      /Check after it[\s\S]*security\/threat-model\.md and security\/findings-ledger\.md/,
    );
    const stage7 = src.slice(
      src.indexOf('stage "Scratch repository: a model key'),
      src.indexOf("# ── Stage 8"),
    );
    assert.match(
      stage7,
      /Threat pack \(security\/threat-model\.md and security\/findings-ledger\.md\)/,
    );
    assert.match(stage7, /needs threat pack/);
  });

  it("is the CLI's own entry file run in that folder, not a second implementation", () => {
    assert.ok(fn, "still_to_set is in the wizard");
    const dir = mkdtempSync(join(tmpdir(), "wizard-still-"));
    roots.push(dir);
    mkdirSync(join(dir, "bin"));
    mkdirSync(join(dir, "repo"));
    writeFileSync(
      join(dir, "bin", "node"),
      `#!/bin/sh\necho "$PWD :: node $*" >> "${join(dir, "calls.log")}"\n`,
    );
    chmodSync(join(dir, "bin", "node"), 0o755);
    const script = `
      warn() { printf 'WARN %s\\n' "$*"; }
      KIT_ROOT=/kit
      ${fn}
      still_to_set "${join(dir, "repo")}" acme/app
      still_to_set "${join(dir, "missing")}" acme/app
    `;
    const r = spawnSync("bash", ["-c", script], {
      encoding: "utf8",
      env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin` },
    });
    assert.equal(r.status, 0, r.stderr);
    const calls = readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n");
    // Run once, inside the repository's folder, with the repository named.
    assert.equal(calls.length, 1);
    assert.match(
      calls[0],
      /\/repo :: node \/kit\/cli\/src\/factory\/setup\/still-to-set\.mjs --repo acme\/app$/,
    );
    assert.match(r.stdout, /WARN no folder .*missing yet, so there are no Callers to read/);
  });

  it("is a read: it is not among the writes a no-to-everything run refuses", () => {
    const r = run(sandbox({ exit: 0 }), { dry: false, input: "n\n" });
    const writes = r.calls.filter((c) => WRITES.some((w) => w.test(c)));
    assert.deepEqual(writes, []);
  });
});
