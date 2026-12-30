// Rows 8 and 9 of `check`: the two commits and the verifier files against the
// tool's own clone, and each clone that cannot answer.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  VERIFIER_PATHS,
  copyOf,
  expectPass,
  expectRefusal,
  git,
  makeClone,
  passes,
  realTool,
  refused,
  setOf,
  sha256,
  writeSet,
} from "./release-approval-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clone = SKIP ? null : makeClone();
const WITHOUT = "--without-history";
const verifier = (commit) => ({ approval: (a) => (a.verifier.commit = commit) });

/** A release at another commit, in both files that name it. */
const release = (commit, tree) => ({
  identity: (e) => {
    e.repository.commit = commit;
    if (tree) e.repository.tree = tree;
  },
  approval: (a) => (a.release_commit = commit),
});

test("verifier-commit: the release's own commit, with the history and without it", () => {
  const line = "verifier-commit: approval.json: verifier.commit: the release's own commit";
  refused(clone, line, verifier(clone.commits.release));
  refused(clone, line, verifier(clone.commits.release), WITHOUT);
});

test("verifier-commit: a later commit, and one of another history", () => {
  const line = "verifier-commit: approval.json: verifier.commit: no ancestor";
  refused(clone, line, verifier(clone.commits.later));
  refused(clone, line, verifier(clone.commits.other));
});

test("verifier-commit: a tag, a tree or a file in place of a commit, or nothing", () => {
  const own = copyOf(clone);
  git(own, "tag", "-a", "-m", "made up", "made-up", own.commits.verifier);
  git(own, "tag", "-a", "-m", "made up", "made-up-release", own.commits.release);
  const id = (name) => git(own, "rev-parse", name);
  for (const other of [
    id("made-up"),
    id(`${own.commits.verifier}^{tree}`),
    id(`${own.commits.verifier}:README.md`),
    "0".repeat(40),
    `${own.commits.verifier}${"0".repeat(24)}`,
  ]) {
    refused(own, "verifier-commit: approval.json: verifier.commit", verifier(other));
  }
  for (const other of [id("made-up-release"), own.tree, "0".repeat(40)]) {
    refused(own, "verifier-commit: approval.json: release_commit", release(other));
  }
});

test("verifier-commit: another tree or object format than the release's", () => {
  const { commits } = clone;
  const line = "verifier-commit: expected.json: repository";
  const candidate = git(clone, "rev-parse", `${commits.candidate}^{tree}`);
  for (const tree of [candidate, commits.release, "0".repeat(40)]) {
    refused(clone, `${line}.tree`, { identity: (e) => (e.repository.tree = tree) });
  }
  refused(clone, `${line}.object_format`, {
    identity: (e) => (e.repository.object_format = "sha256"),
  });
});

test("an ancestor on a merged side counts, and the candidate is not seen here", () => {
  const { commits, tree } = clone;
  passes(clone, verifier(commits.candidate));
  const merged = git(
    clone,
    ...["commit-tree", tree, "-p", commits.candidate, "-p", commits.other, "-m", "merged"],
  );
  passes(clone, {
    ...release(merged),
    approval: (a) => {
      a.release_commit = merged;
      a.verifier.commit = commits.other;
    },
  });
});

/** Each clone that could show another history, or fetch from the network. */
const UNFIT = {
  shallow: (own) => writeFileSync(join(own.repo, ".git/shallow"), `${own.commits.verifier}\n`),
  "partial clone": [
    (own) => git(own, "config", "extensions.partialClone", "origin"),
    (own) => git(own, "config", "remote.origin.promisor", "true"),
    (own) => git(own, "config", "remote.origin.partialCloneFilter", "blob:none"),
  ],
  "refs/replace/": (own) => git(own, "replace", own.commits.later, own.commits.release),
  "info/grafts": [
    (own) => writeFileSync(join(own.repo, ".git/info/grafts"), ""),
    (own) => mkdirSync(join(own.repo, ".git/info/grafts")),
  ],
  "no clone": [
    (own) => rmSync(join(own.repo, ".git"), { recursive: true }),
    (own) => git(own, "config", "core.bare", "true"),
    // The tool is then in a folder of another repository.
    (own) => {
      git({ ...own, repo: own.root }, "init", "-q");
      rmSync(join(own.repo, ".git"), { recursive: true });
    },
  ],
};

test("history: each unfit clone, unless the set lies outside and the history is left out", () => {
  for (const [what, changes] of Object.entries(UNFIT)) {
    for (const change of [changes].flat()) {
      const own = copyOf(clone);
      const args = ["check", writeSet(own.root, setOf(own))];
      change(own);
      expectRefusal(own, `history: ${what}`, args);
      expectPass(own, [...args, WITHOUT]);
    }
  }
});

test("history: a real shallow clone, whichever commits it still holds", () => {
  for (const depth of ["1", "2", "3"]) {
    const own = copyOf(clone);
    const args = ["check", writeSet(own.root, setOf(own))];
    const shallow = join(own.root, "shallow");
    git(own, "clone", "-q", "--depth", depth, `file://${own.repo}`, shallow);
    expectRefusal({ ...own, repo: shallow }, "history: shallow", args);
  }
});

test("history: a commit between the two is missing", () => {
  const own = copyOf(clone);
  const id = own.commits.candidate;
  rmSync(join(own.repo, ".git/objects", id.slice(0, 2), id.slice(2)));
  refused(own, "history: merge-base", {});
});

test("history: a git that reports a missing commit with the status for no ancestor", () => {
  const args = ["check", writeSet(clone.root, setOf(clone))];
  const judged = (line, body) => {
    const folder = mkdtempSync(join(clone.root, "bin-"));
    const text = `case " $* " in *" merge-base "*) ${body} ;; esac\nexec '${realTool("git")}' "$@"`;
    writeFileSync(join(folder, "git"), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
    expectRefusal(clone, line, args, { path: `${folder}:${process.env.PATH}` });
  };
  judged("history: merge-base", "echo 'error: Could not read a commit' >&2; exit 1");
  judged("history: merge-base", "exit 128");
  // The control: the same status, and nothing printed.
  judged("verifier-commit: approval.json: verifier.commit: no ancestor", "exit 1");
});

test("a linked worktree answers as its clone does, also with the clone's grafts", () => {
  const own = copyOf(clone);
  const linked = join(own.root, "linked");
  git(own, "worktree", "add", "-q", "--detach", linked);
  const args = ["check", writeSet(own.root, setOf(own))];
  expectPass({ ...own, repo: linked }, args);
  writeFileSync(join(own.repo, ".git/info/grafts"), "");
  expectRefusal({ ...own, repo: linked }, "history: info/grafts", args);
});

test("a remote that is no promisor leaves a clone whole", () => {
  for (const value of ["false", "No", "off", "0"]) {
    const own = copyOf(clone);
    git(own, "config", "remote.origin.promisor", value);
    passes(own, {});
  }
});

test("a commit graph beside the objects does not decide the ancestry", () => {
  const own = copyOf(clone);
  const { commits } = own;
  const graph = join(own.repo, ".git/objects/info/commit-graph");
  git(own, "branch", "other", commits.other);
  // The other version orders by date, and that commit is the youngest.
  git(own, "-c", "commitGraph.generationVersion=1", "commit-graph", "write", "--reachable");
  // It names each commit's first parent, after its tree, by the place in the
  // sorted list of ids. The candidate now gets the commit of another history;
  // of the release itself git reads the object.
  const forged = readFileSync(graph);
  const ids = git(own, "rev-list", "--all").split("\n").sort();
  const at =
    forged.indexOf(Buffer.from(git(own, "rev-parse", `${commits.candidate}^{tree}`), "hex")) + 20;
  assert.equal(forged.readUInt32BE(at), ids.indexOf(commits.verifier));
  forged.writeUInt32BE(ids.indexOf(commits.other), at);
  const body = forged.subarray(0, -20);
  // Git writes the file read-only.
  rmSync(graph);
  writeFileSync(graph, Buffer.concat([body, createHash("sha1").update(body).digest()]));
  // Fails unless plain git believes the file.
  git(own, "merge-base", "--is-ancestor", commits.other, commits.release);
  refused(
    own,
    "verifier-commit: approval.json: verifier.commit: no ancestor",
    verifier(commits.other),
  );
});

test("verifier-file: each file that is not the one at the verifier's commit", () => {
  for (const [i, path] of VERIFIER_PATHS.entries()) {
    const bytes = Buffer.from("SECRET\n");
    refused(clone, `verifier-file: verifier/${path}`, {
      files: { [`verifier/${path}`]: bytes },
      approval: (a) => (a.verifier.files[i].sha256 = sha256(bytes)),
    });
  }
});

/** The verifier's commit with one path replaced, and a release on top of it. */
function verifierWith(own, entry) {
  const { commits, tree } = own;
  const path = VERIFIER_PATHS[4];
  const run = (...args) => git(own, ...args);
  run("read-tree", commits.verifier);
  run("rm", "-q", "--cached", path);
  if (entry) run("update-index", "--add", "--cacheinfo", `${entry},${path}`);
  const first = run("commit-tree", run("write-tree"), "-m", "made up");
  const second = run("commit-tree", tree, "-p", first, "-m", "made up");
  return {
    identity: (e) => (e.repository.commit = second),
    approval: (a) => {
      a.release_commit = second;
      a.verifier.commit = first;
    },
  };
}

test("verifier-file: a link, a submodule or no file at that path in the commit", () => {
  const own = copyOf(clone);
  const path = VERIFIER_PATHS[4];
  const blob = git(own, "rev-parse", `${own.commits.verifier}:${path}`);
  const line = `verifier-file: verifier/${path}`;
  refused(own, line, verifierWith(own, `120000,${blob}`));
  refused(own, line, verifierWith(own, `160000,${own.commits.verifier}`));
  refused(own, line, verifierWith(own, null));
  for (const mode of ["100644", "100755"]) passes(own, verifierWith(own, `${mode},${blob}`));
});

test("without the history no program starts, and the output says what was not checked", () => {
  const folder = writeSet(clone.root, setOf(clone));
  const marks = mkdtempSync(join(clone.root, "marks-"));
  const bin = mkdtempSync(join(clone.root, "bin-"));
  writeFileSync(join(bin, "git"), `#!/bin/sh\n: > ${marks}/ran\n`, { mode: 0o755 });
  const lines = expectPass(clone, ["check", folder, WITHOUT], { path: bin });
  assert.throws(() => readFileSync(join(marks, "ran")), { code: "ENOENT" });
  assert.deepEqual(lines.slice(6), [
    "compared: the approval with each file it names",
    "not checked: that both commits exist, and the tree of the release's",
    "not checked: that the verifier's commit is a proper ancestor of the release's",
    "not checked: that the verifier files are those of the verifier's commit",
    "not compared with a published set",
    "not proven: the archive's digests, the record's digest and approver",
    "this was not a full check",
  ]);
});

test("usage: the history is needed for a set in this clone, also through a link", () => {
  const own = copyOf(clone);
  const inClone = writeSet(own.root, setOf(own), join(own.repo, "release-approvals/a-set"));
  const outside = writeSet(own.root, setOf(own));
  const link = `${outside}-link`;
  symlinkSync(inClone, link);
  const line = "usage: --without-history";
  expectRefusal(own, line, ["check", inClone, WITHOUT]);
  expectRefusal(own, line, ["check", link, WITHOUT]);
  expectRefusal(own, line, ["check", "release-approvals/a-set", WITHOUT], { cwd: own.repo });
  expectRefusal(own, line, ["check", outside, "--published", link, WITHOUT]);
});
