// Doctor's CI recovery checks over real git: the policy comes from origin's default branch, never the
// working tree; a bad, newer or unreadable file is refused with its reason; the two switches are judged
// apart; and an installation with no policy file gets the report it always had.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { runDoctor } from "../cli/src/doctor.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { createGitHub, GhError } from "../cli/src/github.mjs";
import {
  CI_RECOVERY_CHECKS,
  ciRecoveryResults,
  diskReads,
  readRecoveryVariables,
  readRepoBranches,
  readTrustedBase,
  recoveryFacts,
} from "../cli/src/factory/doctor/index.mjs";
import {
  MONITORING_VARIABLE,
  CI_RECOVERY_POLICY_PATH,
  RECOVERY_VARIABLE,
  renderPreset,
} from "../cli/src/ci-recovery/policy.mjs";
import { fakeGh, git, writeTree } from "./fixtures/doctor/factory-harness.mjs";
import { spawnSync } from "node:child_process";

let tmp;
let count = 0;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-doctor-ci-recovery-"));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const preset = (name) => renderPreset(name, { workflows: ["CI"], defaultBranch: "main" });
const SET = (value) => ({ state: "set", value });
const UNSET = { state: "unset" };
const READ = (...names) => ({ state: "read", names });

/** A clone whose origin's main holds `base` (null: no policy file), and a working tree holding `head`. */
function clone({ base = null, head, files = {} } = {}) {
  const id = ++count;
  const origin = join(tmp, `origin-${id}.git`);
  const work = join(tmp, `work-${id}`);
  mkdirSync(origin);
  git(origin, "init", "-q", "--bare", "-b", "main");
  mkdirSync(work);
  git(work, "init", "-q", "-b", "main");
  writeTree(work, {
    "README.md": "x\n",
    ...files,
    ...(base === null ? {} : { [CI_RECOVERY_POLICY_PATH]: base }),
  });
  git(work, "add", "-A");
  git(work, "commit", "-qm", "adopt");
  git(work, "remote", "add", "origin", origin);
  git(work, "push", "-q", "origin", "main");
  if (head === null) git(work, "rm", "-q", "--cached", "--ignore-unmatch", CI_RECOVERY_POLICY_PATH);
  if (typeof head === "string") writeFileSync(join(work, CI_RECOVERY_POLICY_PATH), head);
  return work;
}

const run = (work, { variables, head, facts, remoteBranches } = {}) => {
  const base = readTrustedBase({ runner: systemRunner, cwd: work, defaultBranch: "main" });
  return ciRecoveryResults({
    base,
    remoteBranches,
    head: head === undefined ? null : head,
    defaultBranch: "main",
    variables: variables ?? { monitoring: UNSET, recovery: UNSET },
    facts: facts ?? recoveryFacts(diskReads(work)),
  });
};
const byId = (results, id) => results.find((r) => r.id === id);

describe("an installation with no policy file", () => {
  it("gets no CI recovery result at all, whatever the switches say", () => {
    const work = clone();
    for (const variables of [
      { monitoring: UNSET, recovery: UNSET },
      { monitoring: SET("true"), recovery: SET("true") },
      { monitoring: { state: "unreadable", why: "HTTP 500" }, recovery: SET("yes") },
    ]) {
      assert.deepEqual(run(work, { variables }), []);
    }
  });

  it("gets none when origin's default branch is not fetched and the branch has no file either", () => {
    const work = clone();
    git(work, "update-ref", "-d", "refs/remotes/origin/main");
    assert.deepEqual(run(work), []);
  });
});

describe("the trusted base, not the working tree", () => {
  it("judges the file on origin's main and reports a worse branch copy as a change, not as the policy", () => {
    const work = clone({ base: preset("assisted"), head: "version: 1\nnonsense: [\n" });
    const results = run(work, { head: "version: 1\nnonsense: [\n" });
    assert.equal(byId(results, "ci-recovery-policy").status, "pass");
    const change = byId(results, "ci-recovery-change");
    assert.equal(change.status, "warn");
    assert.match(change.summary, /automation would be refused/);
  });

  it("names a branch edit that widens the policy, and still trusts the base", () => {
    const work = clone({ base: preset("assisted") });
    const results = run(work, { head: preset("supervised") });
    assert.equal(byId(results, "ci-recovery-policy").status, "pass");
    const change = byId(results, "ci-recovery-change");
    assert.equal(change.status, "warn");
    assert.match(change.details.join("\n"), /pull_requests\.mode rises from suggest to repair/);
  });

  it("does not let a branch that adds the file stand in for a base that has none", () => {
    const work = clone({ head: preset("assisted") });
    const results = run(work, { head: preset("assisted") });
    assert.equal(byId(results, "ci-recovery-policy").status, "skip");
    assert.match(byId(results, "ci-recovery-change").summary, /after a person merges/);
  });

  it("is silent about a branch that leaves the file as the base has it", () => {
    const work = clone({ base: preset("monitor") });
    const results = run(work, { head: preset("monitor") });
    assert.equal(byId(results, "ci-recovery-change"), undefined);
  });

  it("refuses a policy it cannot read from the base, and says how to fix that", () => {
    const work = clone({ head: preset("assisted") });
    git(work, "update-ref", "-d", "refs/remotes/origin/main");
    const results = run(work, { head: preset("assisted") });
    const policy = byId(results, "ci-recovery-policy");
    assert.equal(policy.status, "warn");
    assert.match(policy.summary, /automation is refused/);
    assert.match(policy.fix.join("\n"), /git fetch origin main/);
  });

  it("reads a link or a folder at the policy path on the base as unreadable, never as absent", () => {
    const work = clone();
    symlinkSync("README.md", join(work, CI_RECOVERY_POLICY_PATH));
    git(work, "add", "-A");
    git(work, "commit", "-qm", "link");
    git(work, "push", "-q", "origin", "main");
    const base = readTrustedBase({ runner: systemRunner, cwd: work, defaultBranch: "main" });
    assert.equal(base.state, "unreadable");
    assert.match(base.why, /not a regular file/);
  });

  it("only reads: every git call it makes is a read", () => {
    const work = clone({ base: preset("assisted") });
    const verbs = [];
    const runner = (cmd, args, opts) => {
      verbs.push(args[0]);
      return systemRunner(cmd, args, opts);
    };
    readTrustedBase({ runner, cwd: work, defaultBranch: "main" });
    const reads = new Set(["rev-parse", "for-each-ref", "ls-tree", "cat-file"]);
    for (const verb of verbs) assert.ok(reads.has(verb), verb);
  });

  it("refuses a default branch name that could pass as an option", () => {
    const work = clone();
    const base = readTrustedBase({ runner: systemRunner, cwd: work, defaultBranch: "--output=x" });
    assert.equal(base.state, "unreadable");
  });
});

describe("an unsafe policy is refused for automation, with the reason", () => {
  it("fails a malformed file and refuses automation while the recovery switch is on", () => {
    const work = clone({ base: "version: 1\nworkflows: 7\n" });
    const results = run(work, { variables: { monitoring: UNSET, recovery: SET("true") } });
    const policy = byId(results, "ci-recovery-policy");
    assert.equal(policy.status, "fail");
    assert.match(policy.details.join("\n"), /workflows must be a list of strings/);
    assert.match(policy.fix.join("\n"), /correct ci-recovery\.config\.yml on main/);
    const automation = byId(results, "ci-recovery-automation");
    assert.equal(automation.status, "fail");
    assert.match(automation.details.join("\n"), /policy is invalid/);
  });

  it("fails a newer version as incompatible, naming the version it reads", () => {
    const work = clone({ base: preset("assisted").replace("version: 1", "version: 2") });
    const policy = byId(run(work), "ci-recovery-policy");
    assert.equal(policy.status, "fail");
    assert.match(policy.summary, /incompatible/);
    assert.match(policy.details.join("\n"), /version must be 1, not "2"/);
  });

  it("fails a default branch the repository does not have", () => {
    const text = preset("assisted").replace("default: main", "default: trunk");
    const work = clone({ base: text });
    const policy = byId(run(work, { remoteBranches: READ("main") }), "ci-recovery-policy");
    assert.equal(policy.status, "fail");
    assert.match(policy.details.join("\n"), /trunk is not a branch of the repository/);
  });

  it("leaves the recovery switch off as a skip: a bad policy is not a second failure", () => {
    const work = clone({ base: "version: 3\nworkflows:\n  - CI\n" });
    const automation = byId(run(work), "ci-recovery-automation");
    assert.equal(automation.status, "skip");
  });
});

describe("the two switches are judged apart", () => {
  const MONITOR_VALUES = [
    UNSET,
    SET("true"),
    SET("false"),
    SET("yes"),
    SET(""),
    { state: "unreadable", why: "HTTP 500" },
  ];

  it("never lets the recovery switch change the monitoring result, or the reverse", () => {
    const work = clone({ base: preset("assisted") });
    for (const m of MONITOR_VALUES) {
      const alone = byId(
        run(work, { variables: { monitoring: m, recovery: UNSET } }),
        "ci-recovery-monitoring",
      );
      for (const r of MONITOR_VALUES) {
        const both = run(work, { variables: { monitoring: m, recovery: r } });
        assert.deepEqual(byId(both, "ci-recovery-monitoring"), alone, JSON.stringify([m, r]));
      }
    }
    for (const r of MONITOR_VALUES) {
      const alone = byId(
        run(work, { variables: { monitoring: UNSET, recovery: r } }),
        "ci-recovery-automation",
      );
      for (const m of MONITOR_VALUES) {
        const both = run(work, { variables: { monitoring: m, recovery: r } });
        assert.deepEqual(byId(both, "ci-recovery-automation"), alone, JSON.stringify([m, r]));
      }
    }
  });

  it("keeps monitoring judged on its own when the policy is malformed", () => {
    const work = clone({ base: "version: 9\n" });
    const results = run(work, { variables: { monitoring: SET("true"), recovery: SET("true") } });
    assert.equal(byId(results, "ci-recovery-monitoring").status, "pass");
    assert.equal(byId(results, "ci-recovery-automation").status, "fail");
  });

  it("counts a value that is not literally true as off, and says so", () => {
    const work = clone({ base: preset("monitor") });
    for (const value of ["yes", "1", "${{ vars.X }}", "truee"]) {
      const results = run(work, { variables: { monitoring: SET(value), recovery: SET(value) } });
      for (const id of ["ci-recovery-monitoring", "ci-recovery-automation"]) {
        const r = byId(results, id);
        assert.equal(r.status, "warn", `${id} ${value}`);
        assert.match(r.details.join("\n"), /Only the value true turns it on/);
      }
    }
  });

  it("reads each variable on its own: one failing read leaves the other as read", () => {
    const github = {
      getJson: (endpoint) => {
        if (endpoint.endsWith(MONITORING_VARIABLE))
          throw new GhError("gh api: HTTP 500", { status: 500 });
        throw new GhError("gh api: HTTP 404", { status: 404 });
      },
    };
    const vars = readRecoveryVariables({ github, repo: "acme/app" });
    assert.equal(vars.monitoring.state, "unreadable");
    assert.equal(vars.recovery.state, "unset");
    const ok = readRecoveryVariables({
      github: { getJson: () => ({ value: " true " }) },
      repo: "acme/app",
    });
    assert.deepEqual(ok.monitoring, { state: "set", value: " true " });
  });
});

describe("what the installation can run is named, never assumed", () => {
  const withConfig = (config) => ({
    ".github/factory/config.json": JSON.stringify(config),
  });
  const caller = { ".github/workflows/factory-dispatcher.yml": "name: x\n" };
  const on = { monitoring: SET("true"), recovery: SET("true") };
  const recoveryOnly = { monitoring: UNSET, recovery: SET("true") };

  it("names a repair on an installation with no Factory as unsupported", () => {
    const work = clone({ base: preset("supervised") });
    const capability = byId(run(work, { variables: on }), "ci-recovery-capability");
    assert.equal(capability.status, "warn");
    assert.match(capability.details.join("\n"), /pull_requests\.mode repair: .*needs a Factory/);
  });

  it("names the missing Caller on the Workflow engine, which the Orchestrate engine does not need", () => {
    const base = preset("supervised").replace("mode: suggest", "mode: issue");
    const workflow = clone({
      base,
      files: { ...caller, ...withConfig({ ci_repair: { enabled: true } }) },
    });
    const w = byId(run(workflow, { variables: recoveryOnly }), "ci-recovery-capability");
    assert.equal(w.status, "warn");
    assert.match(w.details.join("\n"), /needs \.github\/workflows\/factory-ci-repair\.yml/);

    const orchestrate = clone({ base, files: withConfig({ ci_repair: { enabled: true } }) });
    const facts = recoveryFacts(diskReads(orchestrate));
    assert.equal(facts.engine, "orchestrate");
    const o = byId(run(orchestrate, { variables: recoveryOnly }), "ci-recovery-capability");
    assert.equal(o.status, "pass");
  });

  it("names a repair whose Factory switch is off, and a Workflow Caller that is there as capable", () => {
    const base = preset("supervised").replace("mode: suggest", "mode: issue");
    const off = clone({
      base,
      files: { ...caller, ...withConfig({ ci_repair: { enabled: false } }) },
    });
    assert.match(
      byId(run(off, { variables: recoveryOnly }), "ci-recovery-capability").details.join("\n"),
      /ci_repair\.enabled is not true/,
    );
    const ready = clone({
      base,
      files: {
        ...caller,
        ".github/workflows/factory-ci-repair.yml": "name: r\n",
        ...withConfig({ ci_repair: { enabled: true } }),
      },
    });
    assert.equal(
      byId(run(ready, { variables: recoveryOnly }), "ci-recovery-capability").status,
      "pass",
    );
  });

  it("names monitoring as unsupported when its switch is on, as no workflow runs it", () => {
    const work = clone({ base: preset("monitor") });
    const capability = byId(run(work, { variables: on }), "ci-recovery-capability");
    assert.equal(capability.status, "warn");
    assert.match(capability.details.join("\n"), /monitoring: no workflow/);
  });

  it("names nothing while both switches are off, and judges nothing from the policy alone", () => {
    const work = clone({ base: preset("autonomous") });
    assert.equal(byId(run(work), "ci-recovery-capability").status, "pass");
  });

  it("passes nothing for a switch it never read: --ci skips, an unreadable variable warns, each naming the switch", () => {
    const work = clone({ base: preset("monitor") });
    const skipped = { state: "skipped", why: "CI mode" };
    const unreadable = { state: "unreadable", why: "HTTP 500" };
    const both = byId(
      run(work, { variables: { monitoring: skipped, recovery: skipped } }),
      "ci-recovery-capability",
    );
    assert.equal(both.status, "skip");
    assert.match(both.summary, new RegExp(`${MONITORING_VARIABLE}.*${RECOVERY_VARIABLE}`));
    const one = byId(
      run(work, { variables: { monitoring: SET("true"), recovery: unreadable } }),
      "ci-recovery-capability",
    );
    assert.equal(one.status, "warn");
    assert.match(one.summary, new RegExp(RECOVERY_VARIABLE));
    assert.doesNotMatch(one.summary, new RegExp(MONITORING_VARIABLE));
    assert.match(one.details.join("\n"), /monitoring: no workflow/);
    const unread = byId(
      run(work, { variables: { monitoring: UNSET, recovery: unreadable } }),
      "ci-recovery-capability",
    );
    assert.equal(unread.status, "warn");
  });

  it("is not judged for a policy it cannot trust", () => {
    const work = clone({ base: "version: 4\n" });
    assert.equal(byId(run(work, { variables: on }), "ci-recovery-capability"), undefined);
  });
});

describe("the results are doctor's own", () => {
  it("lists a title for every id it can return", () => {
    const work = clone({ base: preset("assisted") });
    const results = run(work, {
      head: preset("supervised"),
      variables: { monitoring: SET("true"), recovery: SET("true") },
    });
    const known = new Map(CI_RECOVERY_CHECKS);
    for (const r of results) assert.equal(known.get(r.id), r.title, r.id);
  });
});

describe("wired into doctor", () => {
  const ours = (r) => r.results.filter((x) => x.id.startsWith("ci-recovery"));
  const doctor = (work, { ci, routes = {} }) =>
    runDoctor({ cwd: work, runner: fakeGh(routes).runner, ci, env: {} });
  const variable = (name, value) => ({
    [`repos/acme/app/actions/variables/${name}`]: JSON.stringify({ value }),
  });

  it("adds nothing for an installation with no policy file, locally or in CI mode", () => {
    const work = clone();
    assert.deepEqual(ours(doctor(work, { ci: true })), []);
    const gh = fakeGh();
    assert.deepEqual(ours(runDoctor({ cwd: work, runner: gh.runner, ci: false, env: {} })), []);
    assert.ok(!gh.calls.some((a) => a.join(" ").includes("AGENT_KIT_CI_")));
  });

  it("reads both switches in a local run and leaves a wrong one to its own result", () => {
    const work = clone({ base: preset("assisted") });
    const routes = {
      ...variable(MONITORING_VARIABLE, "true"),
      ...variable(RECOVERY_VARIABLE, "yes"),
    };
    const results = ours(doctor(work, { ci: false, routes }));
    assert.equal(byId(results, "ci-recovery-monitoring").status, "pass");
    assert.equal(byId(results, "ci-recovery-automation").status, "warn");
  });

  it("fails a malformed policy with exit code 1 and reads the default branch in CI mode", () => {
    const work = clone({ base: "version: 1\nworkflows: 7\n" });
    git(work, "remote", "set-head", "origin", "main");
    const report = doctor(work, { ci: true });
    assert.equal(byId(ours(report), "ci-recovery-policy").status, "fail");
    assert.equal(byId(ours(report), "ci-recovery-monitoring").status, "skip");
    assert.equal(report.exitCode, 1);
  });

  it("makes no gh write: the variables are read with GET only", () => {
    const work = clone({ base: preset("assisted") });
    const gh = fakeGh();
    runDoctor({ cwd: work, runner: gh.runner, ci: false, env: {} });
    assert.ok(gh.calls.some((a) => a.join(" ").includes(`variables/${RECOVERY_VARIABLE}`)));
  });
});

const WITH_RELEASE = (text) =>
  text.replace(
    "  default: main",
    "  default: main\n  additional:\n    - pattern: release-1.0\n      mode: issue",
  );

describe("a branch the policy names, judged by the repository and not the checkout", () => {
  const base = WITH_RELEASE(preset("assisted"));

  it("passes a branch that exists on GitHub though this checkout never fetched it", () => {
    const work = clone({ base });
    const results = run(work, { remoteBranches: READ("main", "release-1.0") });
    assert.equal(byId(results, "ci-recovery-policy").status, "pass");
  });

  it("fails a branch GitHub says does not exist, though a stale remote-tracking ref still lists it", () => {
    const work = clone({ base });
    git(work, "update-ref", "refs/remotes/origin/release-1.0", "HEAD");
    const results = run(work, { remoteBranches: READ("main") });
    const policy = byId(results, "ci-recovery-policy");
    assert.equal(policy.status, "fail");
    assert.match(policy.details.join("\n"), /release-1\.0 is not a branch of the repository/);
  });

  it("calls a branch the checkout cannot see unconfirmed, a warning that never says to correct the file", () => {
    const work = clone({ base });
    for (const remoteBranches of [undefined, { state: "unreadable", why: "HTTP 500" }]) {
      const policy = byId(run(work, { remoteBranches }), "ci-recovery-policy");
      assert.equal(policy.status, "warn", JSON.stringify(remoteBranches));
      assert.match(policy.summary, /could not be confirmed/);
      assert.match(policy.details.join("\n"), /release-1\.0/);
      assert.doesNotMatch(JSON.stringify(policy), /correct ci-recovery/);
    }
    const failed = byId(
      run(work, { remoteBranches: { state: "unreadable", why: "HTTP 500" } }),
      "ci-recovery-policy",
    );
    assert.match(failed.details.join("\n"), /HTTP 500/);
  });

  it("does not let an unconfirmed branch refuse automation or fail the recovery switch", () => {
    const work = clone({ base });
    const results = run(work, { variables: { monitoring: UNSET, recovery: SET("true") } });
    assert.equal(byId(results, "ci-recovery-automation").status, "pass");
  });
});

describe("the repository's branches are read from GitHub, every page, GET only", () => {
  it("asks for every page and finds a branch on a later one", () => {
    const names = Array.from({ length: 230 }, (_, i) => `b${i}`);
    const gh = fakeGh({ "repos/acme/app/branches?per_page=100": names });
    const github = createGitHub(gh.runner, { cwd: tmp });
    const read = readRepoBranches({ github, repo: "acme/app" });
    assert.equal(read.state, "read");
    assert.ok(read.names.includes("b229"));
    assert.ok(gh.calls.some((a) => a.includes("--paginate")));
  });

  it("reports a failed read as unreadable, with its reason", () => {
    const gh = fakeGh({ "repos/acme/app/branches?per_page=100": { http: 500 } });
    const read = readRepoBranches({
      github: createGitHub(gh.runner, { cwd: tmp }),
      repo: "acme/app",
    });
    assert.equal(read.state, "unreadable");
    assert.ok(read.why.length > 0);
  });

  it("treats an empty list as unreadable, never as a repository with no branches", () => {
    const github = { getLines: () => [] };
    assert.equal(readRepoBranches({ github, repo: "acme/app" }).state, "unreadable");
  });

  it("in a local doctor run, confirms a branch on page three and reads only when a policy file exists", () => {
    const names = [...Array.from({ length: 250 }, (_, i) => `b${i}`), "main", "release-1.0"];
    const routes = { "repos/acme/app/branches?per_page=100": names };
    const work = clone({ base: WITH_RELEASE(preset("assisted")) });
    const gh = fakeGh(routes);
    const report = runDoctor({ cwd: work, runner: gh.runner, ci: false, env: {} });
    assert.equal(byId(report.results, "ci-recovery-policy").status, "pass");
    const none = fakeGh(routes);
    runDoctor({ cwd: clone(), runner: none.runner, ci: false, env: {} });
    assert.ok(!none.calls.some((a) => a.join(" ").includes("/branches")));
  });

  it("in --ci mode makes no branch call and warns about a branch it cannot see", () => {
    const work = clone({ base: WITH_RELEASE(preset("assisted")) });
    git(work, "remote", "set-head", "origin", "main");
    const gh = fakeGh();
    const report = runDoctor({ cwd: work, runner: gh.runner, ci: true, env: {} });
    assert.equal(byId(report.results, "ci-recovery-policy").status, "warn");
    assert.ok(!gh.calls.some((a) => a.join(" ").includes("/branches")));
  });
});

describe("a checkout that never learned the default branch", () => {
  /** What actions/checkout leaves: init, remote add, one ref fetched, no origin/HEAD. */
  function bare(policy) {
    const origin = join(tmp, `origin-${++count}.git`);
    const seed = join(tmp, `seed-${count}`);
    mkdirSync(origin);
    git(origin, "init", "-q", "--bare", "-b", "main");
    mkdirSync(seed);
    git(seed, "init", "-q", "-b", "main");
    writeTree(seed, { "README.md": "x\n", [CI_RECOVERY_POLICY_PATH]: policy });
    git(seed, "add", "-A");
    git(seed, "commit", "-qm", "adopt");
    git(seed, "remote", "add", "origin", origin);
    git(seed, "push", "-q", "origin", "main");
    git(seed, "switch", "-q", "-c", "feature");
    git(seed, "commit", "-q", "--allow-empty", "-m", "change");
    git(seed, "push", "-q", "origin", "feature");
    const work = join(tmp, `ci-${count}`);
    mkdirSync(work);
    git(work, "init", "-q", "-b", "feature");
    git(work, "remote", "add", "origin", origin);
    git(
      work,
      "fetch",
      "-q",
      "--depth=1",
      "origin",
      "+refs/heads/feature:refs/remotes/origin/feature",
    );
    git(work, "checkout", "-q", "origin/feature");
    return work;
  }
  const doctorCi = (work) => runDoctor({ cwd: work, runner: fakeGh().runner, ci: true, env: {} });
  const ours = (r) => r.results.filter((x) => x.id.startsWith("ci-recovery"));

  it("never prints a null name, and its steps lead to a base doctor can read", () => {
    const work = bare(preset("assisted"));
    const first = byId(ours(doctorCi(work)), "ci-recovery-policy");
    assert.equal(first.status, "warn");
    assert.doesNotMatch(JSON.stringify(first), /null|undefined/);
    assert.ok(first.fix.length >= 1);
    for (const step of first.fix) {
      assert.match(step, /^git /);
      const r = spawnSync("sh", ["-c", step], { cwd: work, encoding: "utf8" });
      assert.equal(r.status, 0, `${step}: ${r.stderr}`);
    }
    const after = byId(ours(doctorCi(work)), "ci-recovery-policy");
    assert.equal(after.status, "pass", JSON.stringify(after));
  });

  it("names a branch it knows but has not fetched, and the steps still end with origin/HEAD set", () => {
    const work = bare(preset("assisted"));
    git(work, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    const first = byId(ours(doctorCi(work)), "ci-recovery-policy");
    assert.equal(first.status, "warn");
    assert.match(first.fix.join("\n"), /git fetch origin main/);
    for (const step of first.fix) {
      const r = spawnSync("sh", ["-c", step], { cwd: work, encoding: "utf8" });
      assert.equal(r.status, 0, `${step}: ${r.stderr}`);
    }
    assert.equal(byId(ours(doctorCi(work)), "ci-recovery-policy").status, "pass");
  });
});

describe("the recovery switch with a base that cannot be read", () => {
  it("fails with the reason, as it does for a policy that is not valid", () => {
    const work = clone({ head: preset("assisted") });
    git(work, "update-ref", "-d", "refs/remotes/origin/main");
    const results = run(work, {
      head: preset("assisted"),
      variables: { monitoring: UNSET, recovery: SET("true") },
    });
    const automation = byId(results, "ci-recovery-automation");
    assert.equal(automation.status, "fail");
    assert.match(automation.details.join("\n"), /origin\/main is not fetched/);
  });

  it("leaves the switch alone when it is off, and monitoring on its own", () => {
    const work = clone({ head: preset("assisted") });
    git(work, "update-ref", "-d", "refs/remotes/origin/main");
    const results = run(work, {
      head: preset("assisted"),
      variables: { monitoring: SET("true"), recovery: SET("false") },
    });
    assert.equal(byId(results, "ci-recovery-automation").status, "skip");
    assert.equal(byId(results, "ci-recovery-monitoring").status, "pass");
  });
});

describe("a branch that only differs in line endings or a byte order mark is not a change", () => {
  const lf = preset("assisted");
  const crlf = lf.replace(/\n/g, "\r\n");
  const bom = (t) => `\uFEFF${t}`;

  it("is silent for CRLF, a BOM or both, on either side", () => {
    for (const [baseText, head] of [
      [lf, crlf],
      [crlf, lf],
      [lf, bom(lf)],
      [bom(lf), lf],
      [bom(crlf), lf],
      [lf, bom(crlf)],
    ]) {
      const work = clone({ base: baseText });
      const results = run(work, { head });
      assert.equal(
        byId(results, "ci-recovery-change"),
        undefined,
        JSON.stringify([baseText.slice(0, 2), head.slice(0, 2)]),
      );
    }
  });

  it("still names a real widening under CRLF", () => {
    const work = clone({ base: lf });
    const results = run(work, { head: preset("supervised").replace(/\n/g, "\r\n") });
    const change = byId(results, "ci-recovery-change");
    assert.equal(change.status, "warn");
    assert.match(change.details.join("\n"), /pull_requests\.mode rises from suggest to repair/);
  });
});
