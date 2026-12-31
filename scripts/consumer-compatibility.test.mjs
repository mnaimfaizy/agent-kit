// The comparison with a Consumer, on two small repositories: each refusal with
// its reason, its detail and the side at fault, one wrong point at a time.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { git, head, makeRepo } from "./candidate-manifest-fixtures.mjs";
import { checkConsumer } from "./consumer-compatibility.mjs";

const SOURCE = {
  "kit-owned-paths.txt": "format-3: update first\n\nskills/demo/ -> .agents/skills/demo/\n",
  "skills/demo/SKILL.md": "# Demo\n",
};
const KIT = { ".agents/skills/demo/SKILL.md": "# Demo\n" };
const VERSION = "1.2.3";
const TAG = `v${VERSION}`;
const WORKFLOW = ".github/workflows/demo.yml";
const pinned = (tag) =>
  `on: push\njobs:\n  demo:\n    uses: mnaimfaizy/agent-kit/.github/workflows/demo-reusable.yml@${tag}\n`;

let root;
let home;
let checkout;
let repository;
let count = 0;

const run = (cwd, args) => {
  const done = spawnSync("git", args, {
    cwd,
    env: { PATH: process.env.PATH, HOME: home },
  });
  return done.status === 0 ? done.stdout : null;
};

const repo = (files) => {
  const at = makeRepo(root, files, `repo-${++count}`);
  return { at, commit: head(root, at) };
};

before(() => {
  root = mkdtempSync(join(tmpdir(), "consumer-compatibility-"));
  home = join(root, "home");
  checkout = repo(SOURCE);
  repository = {
    object_format: "sha1",
    commit: checkout.commit,
    tree: git(checkout.at, ["rev-parse", "HEAD^{tree}"], { home }).trim(),
  };
});
after(() => root && rmSync(root, { recursive: true, force: true }));

class Refused extends Error {}

function compare(consumer, extra = {}, runner = run) {
  let found = null;
  try {
    checkConsumer(runner, {
      checkout: checkout.at,
      refuse(reason, detail, side) {
        found = [reason, detail, side];
        throw new Refused();
      },
      repository,
      tag: TAG,
      version: VERSION,
      consumer: consumer.at,
      consumerCommit: consumer.commit,
      ...extra,
    });
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
  }
  return found;
}

// `run`, but null for the calls in `cwd` that `when` picks.
const failing = (cwd, when) => (at, args) => (at === cwd && when(args) ? null : run(at, args));

const theirs = (reason, detail) => [reason, detail, "consumer"];
const ours = (reason, detail) => [reason, detail, "clone"];
const incompatible = (detail) => theirs("consumer-incompatible", detail);

test("a Consumer with the trees and no pin, or the right pin, fits", () => {
  assert.equal(compare(repo(KIT)), null);
  assert.equal(compare(repo({ ...KIT, [WORKFLOW]: pinned(TAG) })), null);
});

test("what is wrong with the Consumer's clone, commit, trees or pins is the Consumer's", () => {
  const fits = repo(KIT);
  assert.deepEqual(compare({ at: home, commit: fits.commit }), incompatible("--consumer"));
  assert.deepEqual(
    compare({ at: join(root, "absent"), commit: fits.commit }),
    incompatible("--consumer"),
  );

  // A folder inside a clone is a repository to git, and still not the clone.
  assert.deepEqual(
    compare({ at: join(fits.at, ".agents"), commit: fits.commit }),
    incompatible("--consumer"),
  );

  const partial = repo(KIT);
  git(partial.at, ["config", "extensions.partialclone", "origin"], { home });
  assert.deepEqual(compare(partial), incompatible("--consumer"));

  const format = (args) => args.includes("--show-object-format");
  assert.deepEqual(compare(fits, {}, failing(fits.at, format)), incompatible("--consumer"));
  const other = (at, args) =>
    at === fits.at && format(args) ? Buffer.from("sha256\n") : run(at, args);
  assert.deepEqual(compare(fits, {}, other), theirs("object-format-differs", "--consumer"));

  assert.deepEqual(
    compare({ at: fits.at, commit: "f".repeat(40) }),
    incompatible("--consumer-commit"),
  );
  assert.deepEqual(compare(repo({ other: "x" })), incompatible(".agents/skills/demo/"));
  assert.deepEqual(
    compare(repo({ ".agents/skills/demo/SKILL.md": "# Other\n" })),
    incompatible(".agents/skills/demo/"),
  );
  assert.deepEqual(
    compare(repo({ ...KIT, ".github/workflows": "a file\n" })),
    incompatible(".github/workflows"),
  );
  assert.deepEqual(
    compare(repo({ ...KIT, [WORKFLOW]: pinned("v1.2.2") })),
    incompatible(".github/workflows"),
  );
  assert.deepEqual(
    compare(repo({ ...KIT, [WORKFLOW]: "run: npx @mnaimfaizy/agent-kit@1.2.2 doctor\n" })),
    incompatible(WORKFLOW),
  );
  const withWorkflow = repo({ ...KIT, [WORKFLOW]: pinned(TAG) });
  const blob = (args) => args[0] === "cat-file" && args[1] === "blob";
  assert.deepEqual(
    compare(withWorkflow, {}, failing(withWorkflow.at, blob)),
    incompatible(WORKFLOW),
  );
});

test("what is wrong with our own checkout is the clone's", () => {
  const fits = repo(KIT);
  const format = (args) => args.includes("--show-object-format");
  const config = (args) => args[0] === "config";
  assert.deepEqual(
    compare(fits, {}, failing(checkout.at, config)),
    ours("release-commit-missing", "checkout"),
  );
  assert.deepEqual(
    compare(fits, {}, failing(checkout.at, format)),
    ours("release-commit-missing", "checkout"),
  );
  const other = (at, args) =>
    at === checkout.at && format(args) ? Buffer.from("sha256\n") : run(at, args);
  assert.deepEqual(compare(fits, {}, other), ours("object-format-differs", "checkout"));

  const gone = "e".repeat(40);
  assert.deepEqual(
    compare(fits, { repository: { ...repository, commit: gone } }),
    ours("release-commit-missing", gone),
  );
  assert.deepEqual(
    compare(fits, { repository: { ...repository, tree: gone } }),
    ours("release-commit-missing", "repository.tree"),
  );
  // A source tree that is not there, in the clone, though the Consumer is fine.
  const source = (args) => args[0] === "ls-tree" && args.at(-1) === "skills/demo";
  assert.deepEqual(
    compare(fits, {}, failing(checkout.at, source)),
    ours("consumer-incompatible", ".agents/skills/demo/"),
  );
});

test("a missing or refused kit-owned-paths.txt at the package's commit is the clone's", () => {
  const fits = repo(KIT);
  const at = checkout;
  const manifest = ours("consumer-incompatible", "kit-owned-paths.txt");
  try {
    for (const files of [
      { "skills/demo/SKILL.md": "# Demo\n" },
      { ...SOURCE, "kit-owned-paths.txt": "../x y\n" },
    ]) {
      checkout = repo(files);
      const tree = git(checkout.at, ["rev-parse", "HEAD^{tree}"], { home }).trim();
      assert.deepEqual(
        compare(fits, { repository: { ...repository, commit: checkout.commit, tree } }),
        manifest,
      );
    }
  } finally {
    checkout = at;
  }
});

test("git that throws is not turned into a refusal", () => {
  assert.throws(
    () =>
      compare(repo(KIT), {}, () => {
        throw new Error("no git");
      }),
    /no git/,
  );
});
