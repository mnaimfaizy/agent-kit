/**
 * The builder's half of a relayed red head: its own edit on its branch is checked against its scope
 * fence by the skill's `land` check, in an isolated git fixture. An edit inside the fence lands, one
 * outside it is refused and moves nothing.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CONFIG = fileURLToPath(new URL("../../../skills/orchestrate/config.mjs", import.meta.url));
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.test",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.test",
};
const FENCE = ["src/**", "tests/**"];

const git = (cwd, ...args) => {
  const run = spawnSync("git", args, { cwd, env: ENV, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
};

/** A repository with `main`, an integration branch at the cut, and the builder's branch beside them. */
function fixture(t, edits) {
  const repo = mkdtempSync(join(tmpdir(), "relay-fence-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, "init", "-q", "-b", "main");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src/a.mjs"), "export const a = 1;   \n");
  writeFileSync(join(repo, "README.md"), "# project\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "project");
  const cut = git(repo, "rev-parse", "HEAD");
  git(repo, "branch", "integration");
  git(repo, "switch", "-q", "-c", "builder");
  for (const [path, text] of Object.entries(edits)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git(repo, "commit", "-q", "-am", "the builder's own fix");
  git(repo, "switch", "-q", "main");
  return { repo, cut };
}

const land = ({ repo, cut }) => {
  const run = spawnSync(
    process.execPath,
    [CONFIG, "land", "builder", "--cut", cut, "--onto", "integration", "--repo", repo].concat(
      FENCE.flatMap((glob) => ["--fence", glob]),
    ),
    { env: ENV, encoding: "utf8" },
  );
  return { status: run.status, json: JSON.parse(run.stdout) };
};

const skip = { skip: !existsSync(CONFIG) && "the skill's config.mjs is not here" };

test("the builder's edit inside its fence is accepted", skip, (t) => {
  const world = fixture(t, { "src/a.mjs": "export const a = 1;\n" });
  const result = land(world);
  assert.equal(result.status, 0);
  assert.equal(result.json.landed, true);
  assert.equal(
    git(world.repo, "rev-parse", "integration"),
    git(world.repo, "rev-parse", "builder"),
  );
});

test("an edit that leaves the fence is refused and moves nothing", skip, (t) => {
  const world = fixture(t, { "src/a.mjs": "export const a = 1;\n", "README.md": "# changed\n" });
  const result = land(world);
  assert.equal(result.status, 1);
  assert.equal(result.json.refusal, "outside-fence");
  assert.deepEqual(result.json.paths, ["README.md"]);
  assert.equal(git(world.repo, "rev-parse", "integration"), world.cut);
});
