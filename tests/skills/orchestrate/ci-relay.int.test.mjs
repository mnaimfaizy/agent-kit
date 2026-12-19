/**
 * The builder's half of a relayed red head, run through the real `fix-ci` scripts in an isolated git
 * fixture: a correction inside the Delegation's scope fence is applied and left for its own commit
 * route, one outside it is refused, and no model or `gh` write starts on either path.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

const WORLD = new URL("../fix-ci/repo.mjs", import.meta.url);
const { git, makeWorld } = existsSync(WORLD) ? await import(WORLD.href) : {};

const posix = {
  skip:
    (!makeWorld && "fix-ci is not beside this skill") ||
    (process.platform === "win32" && "the checks are shell commands"),
};

const FILES = {
  "src/a.mjs": "export const a = 1;   \n",
  "docs/other.md": "# other   \n",
  "check.mjs": [
    'import { readFileSync } from "node:fs";',
    'const dirty = ["src/a.mjs"].some((f) => /[ \\t]+$/m.test(readFileSync(f, "utf8")));',
    "process.exit(dirty ? 1 : 0);",
    "",
  ].join("\n"),
};
const CHECK = "node check.mjs";
const FENCE = ["src/**"];

function seed(world) {
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(world.repo, path)), { recursive: true });
    writeFileSync(join(world.repo, path), text);
  }
  git(world.repo, "add", "-A");
  git(world.repo, "commit", "-q", "-m", "project");
}

function patchOf(world, edits) {
  for (const [path, text] of Object.entries(edits)) writeFileSync(join(world.repo, path), text);
  const patch = join(dirname(world.dir), "relay.patch");
  writeFileSync(patch, git(world.repo, "diff", "--binary", "HEAD") + "\n");
  git(world.repo, "checkout", "-q", "--", ".");
  return patch;
}

const correct = (world, patch, allow = FENCE) =>
  world.run(
    [
      "correct",
      "--dir",
      world.dir,
      "--check",
      CHECK,
      "--patch",
      patch,
      ...allow.flatMap((g) => ["--allow", g]),
    ],
    "correct.mjs",
  );

test(
  "a correction inside the fence is applied, uncommitted, with no model or gh started",
  posix,
  (t) => {
    const world = makeWorld(t);
    seed(world);
    const head = git(world.repo, "rev-parse", "HEAD");
    const patch = patchOf(world, { "src/a.mjs": "export const a = 1;\n" });

    const result = correct(world, patch);
    assert.equal(result.json.outcome, "applied", result.stderr);
    assert.equal(readFileSync(join(world.repo, "src/a.mjs"), "utf8"), "export const a = 1;\n");
    assert.equal(git(world.repo, "rev-parse", "HEAD"), head);
    assert.equal(git(world.repo, "diff", "--cached", "--name-only"), "");
    assert.deepEqual(world.calls(), []);
  },
);

test("a correction that leaves the fence is refused and changes nothing", posix, (t) => {
  const world = makeWorld(t);
  seed(world);
  const patch = patchOf(world, {
    "src/a.mjs": "export const a = 1;\n",
    "docs/other.md": "# other\n",
  });

  const result = correct(world, patch);
  assert.equal(result.json.outcome, "rejected");
  assert.equal(result.json.applied, false);
  assert.equal(git(world.repo, "status", "--porcelain"), "");
  assert.equal(readFileSync(join(world.repo, "docs/other.md"), "utf8"), "# other   \n");
  assert.deepEqual(world.calls(), []);
});

test("without a fence a patch stays a suggestion", posix, (t) => {
  const world = makeWorld(t);
  seed(world);
  const patch = patchOf(world, { "src/a.mjs": "export const a = 1;\n" });

  const result = correct(world, patch, []);
  assert.equal(result.json.outcome, "no-scope");
  assert.equal(git(world.repo, "status", "--porcelain"), "");
});
