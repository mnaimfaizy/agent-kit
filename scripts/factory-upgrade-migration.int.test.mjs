// Migration contract for `agent-kit upgrade` and `doctor` across the versioned contracts: a pinned
// Consumer fixture is upgraded end to end, and a restricted upgrade, a mixed-version checkout and a
// rollback to the prior pin each behave as documented. A historical plan keeps its fallback.
// git runs for real against local repositories; no `gh` call is made.

import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { main } from "../cli/src/cli.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { CONTRACT_FILE_CHECKS, contractFileResults } from "../cli/src/factory/doctor/index.mjs";
import { evaluatePlan } from "../cli/src/plan/evaluate.mjs";
import { openKitRepo, openKitTag } from "../cli/src/kit-tag.mjs";
import {
  callerText,
  fakeGh,
  goodRoutes,
  makeConsumer,
  makeKit,
  OLD_TAG,
  ROOT,
  TAG,
} from "./fixtures/doctor/factory-harness.mjs";

let tmp;
let kitUrl;
const openRepo = (opts) => openKitRepo({ ...opts, remoteUrl: kitUrl });
const openTag = (opts) => openKitTag({ ...opts, remoteUrl: kitUrl });

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-upgrade-migration-"));
  kitUrl = makeKit(tmp);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const FIXTURE = join(ROOT, "scripts", "fixtures", "consumer", "pinned");
/** The pinned Consumer fixture's own files, as path → text. */
function fixtureFiles(dir = FIXTURE, prefix = "") {
  const out = {};
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) Object.assign(out, fixtureFiles(full, `${prefix}${name}/`));
    else if (name !== "README.md") out[`${prefix}${name}`] = readFileSync(full, "utf8");
  }
  return out;
}
const MINE = fixtureFiles();
const read = (dir, path) => readFileSync(join(dir, path), "utf8");
const OLD_BUNDLE = "// bundle v1\n";
const pinned = () => makeConsumer(tmp, { tag: OLD_TAG, bundle: OLD_BUNDLE, files: MINE });
const git = (dir, ...args) => {
  const r = systemRunner("git", ["-C", dir, ...args]);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

async function upgrade(dir, args) {
  const out = [];
  const runner = (cmd, argv, opts) => {
    assert.notEqual(cmd, "gh", "upgrade writes local files only: it makes no gh call");
    return systemRunner(cmd, argv, opts);
  };
  const code = await main(["upgrade", ...args], {
    cwd: dir,
    stdout: (s) => out.push(s),
    stderr: (s) => out.push(s),
    runner,
    openRepo,
  });
  return { code, text: out.join("\n") };
}

async function doctorCi(dir) {
  const out = [];
  const code = await main(["doctor", "--ci"], {
    cwd: dir,
    stdout: (s) => out.push(s),
    stderr: (s) => out.push(s),
    runner: fakeGh(goodRoutes()).runner,
    openTag,
  });
  return { code, text: out.join("\n") };
}

describe("the pinned Consumer fixture, upgraded end to end", () => {
  it("moves the pins and keeps every file of the Consumer's own", async () => {
    const dir = pinned();
    const res = await upgrade(dir, ["--tag", TAG, "--yes"]);
    assert.equal(res.code, 0, res.text);
    assert.equal(read(dir, ".github/workflows/factory-plan.yml"), callerText("plan", TAG));
    assert.equal(read(dir, ".github/agent-factory/sweep.mjs"), "// bundle v2\n");
    for (const [path, text] of Object.entries(MINE)) assert.equal(read(dir, path), text, path);
  });

  it("prints a diagnostic and a recovery line for each contract, and the way back", async () => {
    const dir = pinned();
    const res = await upgrade(dir, ["--tag", TAG, "--yes"]);
    for (const [, title] of CONTRACT_FILE_CHECKS) assert.match(res.text, new RegExp(title), title);
    assert.match(res.text, /plan_version 1; a plan with no plan_version is read as legacy/);
    assert.match(
      res.text,
      /implementation.json is valid: mode custom; scope src\/\*\*, docs\/\*\*/,
    );
    assert.match(res.text, /pull-request.yml is valid: 1 label\(s\), 1 irreversible case\(s\)/);
    assert.match(res.text, /To roll back, run `agent-kit upgrade --tag v1\.0\.0-beta\.14`/);
  });

  it("is left diagnosable: doctor --ci passes every contract check on the upgraded checkout", async () => {
    const dir = pinned();
    await upgrade(dir, ["--tag", TAG, "--yes"]);
    const { code, text } = await doctorCi(dir);
    for (const [id, title] of CONTRACT_FILE_CHECKS) {
      // A Factory's rules are checked by factory-risk-rules, so this one is skipped there.
      const status = id === "contract-risk-rules" ? "SKIP" : "PASS";
      assert.match(text, new RegExp(`${status}  ${title}`));
    }
    assert.equal(code, 0, text);
  });

  it("keeps the fallback for historical plans: an unversioned plan reads as version 1", () => {
    const none = evaluatePlan(MINE["plans/historical-no-header.md"], { policy: {} });
    assert.deepEqual([none.outcome, none.replan, none.legacy], ["ineligible", true, true]);
    const old = evaluatePlan(MINE["plans/historical-unversioned.md"], { policy: {} });
    assert.deepEqual([old.outcome, old.replan, old.legacy], ["eligible", false, true]);
    const risky = evaluatePlan(MINE["plans/historical-sensitive.md"], { policy: {} });
    assert.deepEqual([risky.outcome, risky.replan, risky.legacy], ["ineligible", true, true]);
  });

  it("reads the Consumer's policy the way the platform does, not the way the upgrade left it", () => {
    const text = MINE[".github/agent-kit/implementation.json"];
    const plan = MINE["plans/historical-unversioned.md"];
    // An unversioned plan inside the custom scope is still eligible under the fixture's policy.
    assert.equal(evaluatePlan(plan, { policy: {}, policyText: text }).outcome, "eligible");
    // A policy the platform cannot read refuses the plan rather than guessing.
    const bad = evaluatePlan(plan, { policy: {}, policyText: "{" });
    assert.equal(bad.replan, true);
  });
});

describe("a restricted upgrade", () => {
  it("refuses uncommitted changes in a Kit-owned path, and changes nothing", async () => {
    const dir = pinned();
    writeFileSync(join(dir, ".github/agent-factory/sweep.mjs"), "// mine, uncommitted\n");
    const before = git(dir, "status", "--porcelain");
    const res = await upgrade(dir, ["--tag", TAG, "--yes"]);
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /uncommitted changes/);
    assert.equal(read(dir, ".github/agent-factory/sweep.mjs"), "// mine, uncommitted\n");
    assert.equal(read(dir, ".github/workflows/factory-plan.yml"), callerText("plan", OLD_TAG));
    assert.equal(git(dir, "status", "--porcelain"), before);
  });

  it("stops at the prompt without --yes and changes nothing", async () => {
    const dir = pinned();
    const res = await upgrade(dir, ["--tag", TAG]);
    assert.equal(res.code, 2, res.text);
    assert.equal(read(dir, ".github/workflows/factory-plan.yml"), callerText("plan", OLD_TAG));
  });

  it("never rewrites an invalid policy: it is reported as failed, with the recovery, and kept", async () => {
    const bad = '{ "version": 1, "mode": "everything" }\n';
    const dir = makeConsumer(tmp, {
      tag: OLD_TAG,
      bundle: OLD_BUNDLE,
      files: { ...MINE, ".github/agent-kit/implementation.json": bad },
    });
    const res = await upgrade(dir, ["--tag", TAG, "--yes"]);
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /FAIL {2}Implementation policy is valid/);
    assert.match(res.text, /mode must be one of restricted, supervised, custom/);
    assert.match(res.text, /delete it to return to the restricted mode/);
    assert.equal(read(dir, ".github/agent-kit/implementation.json"), bad);
  });
});

describe("mixed versions", () => {
  it("refuses a checkout whose Callers name two tags, and changes nothing", async () => {
    const dir = makeConsumer(tmp, {
      tag: OLD_TAG,
      bundle: OLD_BUNDLE,
      files: { ...MINE, ".github/workflows/factory-qa.yml": callerText("qa", TAG) },
    });
    const res = await upgrade(dir, ["--tag", TAG, "--yes"]);
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /every Agent-kit uses: pin to name the same Release-line tag/);
    assert.equal(read(dir, ".github/workflows/factory-plan.yml"), callerText("plan", OLD_TAG));
    assert.equal(read(dir, ".github/agent-factory/sweep.mjs"), OLD_BUNDLE);
  });

  it("is named by doctor too, before any upgrade is tried", async () => {
    const dir = makeConsumer(tmp, {
      tag: OLD_TAG,
      bundle: OLD_BUNDLE,
      files: { ...MINE, ".github/workflows/factory-qa.yml": callerText("qa", TAG) },
    });
    const { code, text } = await doctorCi(dir);
    assert.equal(code, 1, text);
    assert.match(text, /FAIL {2}uses: pins agree/);
  });
});

describe("rollback to the prior pin", () => {
  it("restores the pins and the Kit-owned paths of the prior tag, and keeps the Consumer's files", async () => {
    const dir = pinned();
    const before = Object.fromEntries(
      [".github/workflows/factory-plan.yml", ".github/agent-factory/sweep.mjs"].map((p) => [
        p,
        read(dir, p),
      ]),
    );
    assert.equal((await upgrade(dir, ["--tag", TAG, "--yes"])).code, 0);
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "upgrade");
    const back = await upgrade(dir, ["--tag", OLD_TAG, "--yes"]);
    assert.equal(back.code, 0, back.text);
    assert.match(back.text, new RegExp(`Note: ${OLD_TAG.replaceAll(".", "\\.")} is older`));
    for (const [path, text] of Object.entries(before)) assert.equal(read(dir, path), text, path);
    for (const [path, text] of Object.entries(MINE)) assert.equal(read(dir, path), text, path);
    assert.equal(git(dir, "diff", "--stat", "HEAD~1", "--", ".github/workflows"), "");
  });

  it("is checked by doctor after the rollback: the contract checks still pass", async () => {
    const dir = pinned();
    await upgrade(dir, ["--tag", TAG, "--yes"]);
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "upgrade");
    await upgrade(dir, ["--tag", OLD_TAG, "--yes"]);
    const { code, text } = await doctorCi(dir);
    assert.equal(code, 0, text);
  });
});

describe("repeated and unusual runs", () => {
  it("prints no rollback line when the pins already name the tag, and changes nothing the second time", async () => {
    const dir = pinned();
    await upgrade(dir, ["--tag", TAG, "--yes"]);
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "upgrade");
    const again = await upgrade(dir, ["--tag", TAG, "--yes"]);
    assert.equal(again.code, 0, again.text);
    assert.doesNotMatch(again.text, /To roll back/);
    assert.equal(read(dir, ".github/workflows/factory-plan.yml"), callerText("plan", TAG));
  });

  it("fails a policy with a byte-order mark: the platform parses the raw text and refuses it", () => {
    const dir = makeConsumer(tmp, {
      tag: OLD_TAG,
      bundle: OLD_BUNDLE,
      files: {
        ...MINE,
        ".github/agent-kit/implementation.json": `\ufeff${MINE[".github/agent-kit/implementation.json"]}`,
      },
    });
    const policy = contractFileResults({ root: dir }).find(
      (r) => r.id === "contract-implementation-policy",
    );
    assert.equal(policy.status, "fail", policy.summary);
    assert.match(policy.details.join("\n"), /is not JSON/);
  });

  it("fails a folder or a link at a contract path, as the platform refuses both", () => {
    const dir = makeConsumer(tmp, { tag: OLD_TAG, bundle: OLD_BUNDLE, files: MINE });
    const policy = join(dir, ".github/agent-kit/implementation.json");
    rmSync(policy);
    mkdirSync(policy);
    rmSync(join(dir, ".github/agent-kit/pull-request.yml"));
    symlinkSync("implementation.json", join(dir, ".github/agent-kit/pull-request.yml"));
    const results = contractFileResults({ root: dir });
    for (const id of ["contract-implementation-policy", "contract-pull-request-config"]) {
      const r = results.find((x) => x.id === id);
      assert.equal(r.status, "fail", id);
      assert.match(r.summary, /is not a regular file/);
    }
  });

  it("leaves a Factory's rules to factory-risk-rules in the upgrade output", async () => {
    const res = await upgrade(pinned(), ["--tag", TAG, "--yes"]);
    assert.match(res.text, /SKIP {2}Risk rules assess pull requests/);
    assert.match(res.text, /PASS {2}Risk rules make every Guarded path high/);
  });
});
