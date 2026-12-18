// The Stages that commit set one fixed identity, so the engine's checks (receiveRound, and
// bundleChangedPaths in cli/src/factory/build/command.mjs) can refuse any other.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { fixBundleScript, FIX_COMMIT_MESSAGE } from "../cli/src/stage/audit.mjs";
import { BUNDLE_PATH, IDENTITY, seedScript, WORKSPACE } from "../cli/src/stage/implement.mjs";

// No identity of the host's own: a commit that is not given one would fail or take another.
const env = { PATH: process.env.PATH, HOME: mkdtempSync(join(tmpdir(), "identity-home-")) };
const git = (cwd, ...args) => {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test("the security Fix pass's commit has the implement Stage's identity as author and committer", () => {
  const dir = mkdtempSync(join(tmpdir(), "fix-identity-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git(dir, "add", "a.txt");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-q", "-m", "base");
  const base = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "a.txt"), "two\n");
  const out = join(dir, "out.bundle");
  const script = fixBundleScript(base)
    .replaceAll(`cd ${WORKSPACE}`, `cd ${dir}`)
    .replaceAll(BUNDLE_PATH, out);
  const made = spawnSync("sh", ["-c", script], { env, encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  assert.equal(
    git(dir, "log", "-1", "--format=%an|%ae|%cn|%ce|%s"),
    `${IDENTITY.name}|${IDENTITY.email}|${IDENTITY.name}|${IDENTITY.email}|${FIX_COMMIT_MESSAGE}`,
  );
});

test("the implement sandbox's repository is set to that identity", () => {
  const script = seedScript("a".repeat(40));
  assert.ok(script.includes(`git config user.name '${IDENTITY.name}'`));
  assert.ok(script.includes(`git config user.email '${IDENTITY.email}'`));
});
