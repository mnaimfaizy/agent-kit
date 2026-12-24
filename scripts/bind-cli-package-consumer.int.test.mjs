// Rule 4, read only from Git objects: object formats, the release's own
// commit, the Consumer's commit, the Kit-owned trees and the pins. Then each
// row of rule 7, with pins and without, and two releases whose Kit-owned trees
// are equal.

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test as nodeTest } from "node:test";

import { commitAll, writeFiles } from "./candidate-manifest-fixtures.mjs";
import {
  CLI,
  KIT_FILES,
  SKIP,
  bind,
  caller,
  checkout,
  consumer,
  discardArgs,
  expectRefused,
  freshPath,
  git,
  head,
  prepareArgs,
  readRecord,
  release,
  runArgs,
  store,
  suiteRoot,
} from "./bind-cli-package-fixtures.mjs";
import { buildCandidate, releaseOf, writeExpected } from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

const NEW_RUNTIME = { ".github/agent-runtime/run.mjs": "export const v = 2;\n" };

let root;
let remove;
let co;
let old;
let next;
let same;
let at;

before(() => {
  if (SKIP) return;
  ({ root, remove } = suiteRoot("bcp-consumer-"));
  co = checkout(root);
  old = release(root, co.at);
  next = release(root, co.at, { version: "0.0.2", files: NEW_RUNTIME });
  same = release(root, co.at, { version: "0.0.3" });
  at = store(root);
  for (const r of [old, next, same]) {
    const run = bind(co.script, prepareArgs(r, at));
    assert.equal(run.status, 0, run.stderr);
  }
});

after(() => remove?.());

function attempt(r, target, extra = {}) {
  const o = {
    release: r,
    verifierCommit: co.commit,
    store: at,
    consumer: target,
    record: freshPath(root, "record.json"),
    ...extra,
  };
  const note = freshPath(root, "note.json");
  return { run: bind(co.script, runArgs(o, ["note", note])), record: o.record, note };
}

function ran(r, target, extra) {
  const { run, record } = attempt(r, target, extra);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readRecord(record).outcome, "ran");
}

function refused(reason, r, target, extra, detail) {
  const { run, record, note } = attempt(r, target, extra);
  if (detail !== undefined) assert.equal(run.stderr, `refused: ${reason}: ${detail}\n`);
  return expectRefused(run, reason, { record, note });
}

const incompatible = (r, target, detail) =>
  refused("consumer-incompatible", r, target, undefined, detail);

const pinnedFiles = (tag, files = KIT_FILES) => ({
  ...files,
  ".github/workflows/agent.yml": caller(tag),
});

test("formats: a Consumer in another object format refuses object-format-differs", () => {
  const repo = join(root, "consumer-sha256");
  const home = join(root, "home");
  mkdirSync(repo);
  git(repo, ["init", "-q", "--object-format=sha256"], { home });
  writeFiles(repo, KIT_FILES);
  commitAll(root, repo);
  refused("object-format-differs", old, { path: repo, commit: head(root, repo) });
});

test("formats: a release commit absent here, or with another tree, refuses release-commit-missing", () => {
  const elsewhere = buildCandidate(root, {
    pkg: { version: "0.0.9", bin: { "agent-kit": "bin/x.mjs" } },
    files: { "cli/bin/x.mjs": CLI },
  });
  const absent = { ...elsewhere, ...writeExpected(root, releaseOf(elsewhere.manifest)) };
  assert.equal(bind(co.script, prepareArgs(absent, at)).status, 0);
  refused("release-commit-missing", absent, consumer(root));

  const otherTree = releaseOf(old.manifest, (r) => ({
    ...r,
    repository: { ...r.repository, tree: "e".repeat(40) },
  }));
  const wrongTree = { ...old, ...writeExpected(root, otherTree) };
  assert.equal(bind(co.script, prepareArgs(wrongTree, at)).status, 0);
  refused("release-commit-missing", wrongTree, consumer(root));
});

test("the Consumer's commit: absent from the clone refuses consumer-incompatible", () => {
  const target = consumer(root);
  incompatible(old, { ...target, commit: "e".repeat(40) }, "--consumer-commit");
});

test("the Consumer: a folder below the clone's top, or a partial clone, refuses", () => {
  const target = consumer(root, { ...KIT_FILES, "sub/keep.txt": "x\n" });
  incompatible(old, { ...target, path: join(target.path, "sub") }, "--consumer");
  const partial = consumer(root);
  const home = join(root, "home");
  git(partial.path, ["config", "core.repositoryformatversion", "1"], { home });
  git(partial.path, ["config", "extensions.partialClone", "origin"], { home });
  incompatible(old, partial, "--consumer");
});

test("Kit-owned trees: a missing tree, a changed tree and a filter attribute refuse", () => {
  incompatible(
    old,
    consumer(root, { ".agents/skills/demo/SKILL.md": "# Demo\n" }),
    ".github/agent-runtime/",
  );
  incompatible(
    old,
    consumer(root, { ...KIT_FILES, ".github/agent-runtime/extra.txt": "x\n" }),
    ".github/agent-runtime/",
  );
  incompatible(
    old,
    consumer(root, { ...KIT_FILES, ".agents/skills/demo/SKILL.md": "# Other\n" }),
    ".agents/skills/demo/",
  );

  const markers = join(root, "filter-markers");
  mkdirSync(markers);
  const filter = join(root, "clean.sh");
  writeFileSync(filter, `#!/bin/sh\ntouch "${markers}/clean.$$"\nsed 's/export/EXPORT/'\n`, {
    mode: 0o755,
  });
  const repo = join(root, "consumer-filter");
  const home = join(root, "home");
  mkdirSync(repo);
  git(repo, ["init", "-q"], { home });
  git(repo, ["config", "filter.swap.clean", filter], { home });
  git(repo, ["config", "filter.swap.smudge", filter], { home });
  writeFiles(repo, { ...KIT_FILES, ".gitattributes": ".github/agent-runtime/** filter=swap\n" });
  commitAll(root, repo);
  for (const name of readdirSync(markers)) rmSync(join(markers, name));
  incompatible(old, { path: repo, commit: head(root, repo) }, ".github/agent-runtime/");
  assert.deepEqual(readdirSync(markers), [], "a filter ran during run");
});

test("Kit-owned trees: a mapped skill passes, and a Harness skill link is not compared", () => {
  ran(old, consumer(root));
  ran(
    old,
    consumer(root, { ...KIT_FILES, ".claude/skills/demo": { link: "../../.agents/skills/demo" } }),
  );
  ran(old, consumer(root, { ...KIT_FILES, ".claude/skills/demo/SKILL.md": "# Not compared\n" }));
});

test("Kit-owned trees: a release with no manifest, or one parse refuses, is consumer-incompatible", () => {
  // The builder refuses both, so the release file names another commit, made
  // here and fetched into the checkout, with the same archive.
  const target = consumer(root);
  const home = join(root, "home");
  for (const [i, text] of [null, "format-3: x\n../evil/\n"].entries()) {
    const repo = consumer(root, { ...KIT_FILES, "kit-owned-paths.txt": text });
    git(co.at, ["fetch", "-q", repo.path, `HEAD:refs/releases/manifest-${i}`], { home });
    const tree = git(repo.path, ["rev-parse", "HEAD^{tree}"], { home }).trim();
    const value = releaseOf(old.manifest, (r) => ({
      ...r,
      repository: { ...r.repository, commit: repo.commit, tree },
    }));
    const r = { ...old, ...writeExpected(root, value) };
    assert.equal(bind(co.script, prepareArgs(r, at)).status, 0);
    incompatible(r, target, "kit-owned-paths.txt");
  }
});

for (const replaced of ["commit", "root tree"]) {
  test(`replace refs: a replaced ${replaced} in the Consumer's clone is not applied`, () => {
    const home = join(root, "home");
    const repo = consumer(root, { ...KIT_FILES, ...NEW_RUNTIME });
    const differs = repo.commit;
    writeFiles(repo.path, KIT_FILES);
    commitAll(root, repo.path, "matching");
    const matching = head(root, repo.path);
    const [from, to] =
      replaced === "commit"
        ? [differs, matching]
        : [`${differs}^{tree}`, `${matching}^{tree}`].map((r) =>
            git(repo.path, ["rev-parse", r], { home }).trim(),
          );
    git(repo.path, ["replace", from, to], { home });
    incompatible(old, { ...repo, commit: differs }, ".github/agent-runtime/");
  });
}

test("replace refs: a replaced root tree of the release commit in this checkout is not applied", (t) => {
  const home = join(root, "home");
  const target = consumer(root, { ...KIT_FILES, ...NEW_RUNTIME });
  git(co.at, ["fetch", "-q", target.path, "HEAD:refs/releases/replace-target"], { home });
  const runtime = git(co.at, ["rev-parse", `${target.commit}:.github/agent-runtime`], {
    home,
  }).trim();
  const tree = old.release.repository.tree;
  const listing = git(co.at, ["ls-tree", tree], { home })
    .split("\n")
    .filter(Boolean)
    .map((line) => (line.endsWith("\t.github") ? null : line));
  // A .github tree whose agent-runtime is the Consumer's, inside a root tree
  // that is the release's in every other entry.
  const github = git(co.at, ["rev-parse", `${tree}:.github`], { home }).trim();
  const githubLines = git(co.at, ["ls-tree", github], { home })
    .split("\n")
    .filter(Boolean)
    .map((line) =>
      line.endsWith("\tagent-runtime") ? `040000 tree ${runtime}\tagent-runtime` : line,
    );
  const forgedGithub = git(co.at, ["mktree"], {
    home,
    input: `${githubLines.join("\n")}\n`,
  }).trim();
  const rootLines = listing.map((line) => line ?? `040000 tree ${forgedGithub}\t.github`);
  const forged = git(co.at, ["mktree"], { home, input: `${rootLines.join("\n")}\n` }).trim();
  git(co.at, ["replace", tree, forged], { home });
  t.after(() => git(co.at, ["replace", "-d", tree], { home }));
  incompatible(old, target, ".github/agent-runtime/");
});

test("pins: mixed pins, a CLI pin and a pin right only in the working tree refuse", () => {
  incompatible(
    old,
    consumer(root, {
      ...pinnedFiles(old.release.tag),
      ".github/workflows/other.yaml": caller(next.release.tag),
    }),
  );
  incompatible(
    old,
    consumer(root, {
      ...pinnedFiles(old.release.tag),
      ".github/workflows/cli.yml":
        "jobs:\n  a:\n    steps:\n      - run: npx @mnaimfaizy/agent-kit@0.0.9 doctor\n",
    }),
  );
  incompatible(old, consumer(root, pinnedFiles("main")));

  const target = consumer(root, pinnedFiles(next.release.tag));
  writeFiles(target.path, pinnedFiles(old.release.tag));
  incompatible(old, target);
});

test("pins: a CLI pin at the version passes, and only regular .yml or .yaml files directly in the folder count", () => {
  ran(
    old,
    consumer(root, {
      ...pinnedFiles(old.release.tag),
      ".github/workflows/cli.yaml":
        "jobs:\n  a:\n    steps:\n      - run: npx @mnaimfaizy/agent-kit@0.0.1 doctor\n",
    }),
  );
  ran(
    old,
    consumer(root, {
      ...pinnedFiles(old.release.tag),
      ".github/workflows/sub/deep.yml": caller("v9.9.9"),
      ".github/workflows/notes.txt": caller("v9.9.9"),
      // A link's blob is its target, which names a CLI pin here.
      ".github/workflows/linked.yml": { link: "@mnaimfaizy/agent-kit@9.9.9" },
      "elsewhere.yml": caller("v9.9.9"),
    }),
  );
  const uncommitted = consumer(root, pinnedFiles(old.release.tag));
  writeFiles(uncommitted.path, { ".github/workflows/agent.yml": caller(next.release.tag) });
  ran(old, uncommitted);
});

test("pins: a workflows path that is a file refuses consumer-incompatible", () => {
  incompatible(
    old,
    consumer(root, { ...KIT_FILES, ".github/workflows": "not a folder\n" }),
    ".github/workflows",
  );
});

for (const pins of [false, true]) {
  const files = (tag, kit = KIT_FILES) => (pins ? pinnedFiles(tag, kit) : kit);
  const label = pins ? "with pins" : "without pins";

  test(`rule 7 ${label}: prepare, upgrade, rollback and an unmerged upgrade`, () => {
    const repo = consumer(root, files(old.release.tag));
    const at1 = repo.commit;
    ran(old, repo);
    incompatible(next, repo);

    writeFiles(repo.path, files(next.release.tag, { ...KIT_FILES, ...NEW_RUNTIME }));
    ran(old, repo);
    incompatible(next, repo);

    commitAll(root, repo.path, "upgrade");
    const upgraded = { ...repo, commit: head(root, repo.path) };
    incompatible(old, upgraded);
    ran(next, upgraded);
    // The commit given decides, never the clone's HEAD.
    ran(old, { ...repo, commit: at1 });
    incompatible(next, { ...repo, commit: at1 });

    writeFiles(repo.path, files(old.release.tag));
    commitAll(root, repo.path, "rollback");
    const rolled = { ...repo, commit: head(root, repo.path) };
    ran(old, rolled);
    incompatible(next, rolled);
    ran(old, { ...repo, commit: at1 });
  });

  test(`rule 7 ${label}: an incomplete location is refused at step 3, the other unchanged`, () => {
    const repo = consumer(root, files(old.release.tag));
    const partial = store(root);
    mkdirSync(join(partial, next.digest), { mode: 0o700 });
    refused("installed-content-differs", next, repo, { store: partial });
    ran(old, repo);
  });

  test(`rule 7 ${label}: discarding the other release during a run leaves this one unchanged`, () => {
    const repo = consumer(root, files(old.release.tag));
    const own = store(root);
    for (const r of [old, next]) assert.equal(bind(co.script, prepareArgs(r, own)).status, 0);
    const o = {
      release: old,
      verifierCommit: co.commit,
      store: own,
      consumer: repo,
      record: freshPath(root, "record.json"),
    };
    const run = bind(co.script, runArgs(o, ["node", co.script, ...discardArgs(next, own)]));
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readRecord(o.record).outcome, "ran");
    refused("location-missing", next, repo, { store: own });
  });

  test(`rule 7 ${label}: two releases with equal Kit-owned trees`, () => {
    const repo = consumer(root, files(old.release.tag));
    ran(old, repo);
    if (pins) incompatible(same, repo);
    else ran(same, repo);
  });
}
