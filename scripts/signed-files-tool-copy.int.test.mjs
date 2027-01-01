// `session make` for a test copy: the copy the resolver made is taken, and any
// other difference in the copy or in the tool's own clone is refused, each over
// real commits in a made-up clone.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { describe as nodeDescribe, it } from "node:test";

import { serialise } from "./candidate-manifest.mjs";
import { INVENTORY, read, write } from "./cli-resolver-fixtures.mjs";
import { SKIP } from "./release-approval-fixtures.mjs";
import {
  CANDIDATE,
  admissionFor,
  copyOfCandidate,
  git,
  makeArgs,
  readJson,
  runTool,
  sha256,
  variant,
  world,
  worldOf,
  writeCandidate,
} from "./signed-files-tool-fixtures.mjs";

const describe = (name, fn) => nodeDescribe(name, { skip: SKIP }, fn);

const PLAN = ".github/workflows/agent-plan-reusable.yml";
const HELD = ".github/workflows/agent-implement-reusable.yml";

const out = (w) => join(w.root, "session.json");
/** The one line of a refusal, with no file written. */
function refused(w, args, line, how) {
  const run = runTool(w, args, how);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, `refused: ${line}\n`);
  assert.equal(run.status, 1);
  assert.equal(existsSync(out(w)), false);
}

const addToRegion = (repo, path) => {
  const text = read(repo, path);
  const at = text.indexOf("region-held");
  assert.ok(at > 0, path);
  write(repo, path, `${text.slice(0, at)}x${text.slice(at)}`);
};

describe("a test copy the resolver made", () => {
  for (const path of ["workflow", "standalone"]) {
    it(`is taken on ${path}, held regions and checks included`, () => {
      const w = world();
      const run = runTool(w, makeArgs(w, { path }));
      assert.equal(run.stderr, "");
      assert.equal(run.status, 0);
      const made = readJson(out(w));
      // The resolver gave its texts and wrote none of them.
      assert.equal(git(w, "status", "--porcelain", "--untracked-files=no"), "");
      assert.equal(made.commit, w.at.prepared);
      assert.deepEqual(made.candidate, { sha256: sha256(w.manifest), copy_commit: w.at.copy });
      const changed = git(w, "diff", "--name-only", w.at.prepared, w.at.copy).split("\n");
      assert.ok(changed.includes(HELD) && changed.includes(PLAN));
    });
  }

  const cases = [
    [
      "one more byte in a held region",
      HELD,
      "is not what the resolver writes",
      (repo) => addToRegion(repo, HELD),
    ],
    [
      "one more byte in an admitted region's file",
      PLAN,
      "is not what the resolver writes",
      (repo) => write(repo, PLAN, `${read(repo, PLAN)}#`),
    ],
    [
      "a changed file outside the regions",
      "notes/plain.txt",
      "differs, and the resolver leaves it",
      (repo) => write(repo, "notes/plain.txt", "changed\n"),
    ],
    ["a file added", "notes/more.txt", "is added", (repo) => write(repo, "notes/more.txt", "")],
    [
      "a file removed",
      "notes/plain.txt",
      "is removed",
      (repo) => rmSync(join(repo, "notes/plain.txt")),
    ],
    [
      "a file renamed",
      "notes/plain.txt",
      "is removed",
      (repo) => renameSync(join(repo, "notes/plain.txt"), join(repo, "notes/other.txt")),
    ],
    [
      "a file made executable",
      "notes/plain.txt",
      "has another mode",
      (repo) => chmodSync(join(repo, "notes/plain.txt"), 0o755),
    ],
    [
      "a file that lost its execute bit",
      "notes/tool.sh",
      "has another mode",
      (repo) => chmodSync(join(repo, "notes/tool.sh"), 0o644),
    ],
    [
      "a file turned into a link",
      "notes/plain.txt",
      "has another mode",
      (repo) => {
        rmSync(join(repo, "notes/plain.txt"));
        symlinkSync("tool.sh", join(repo, "notes/plain.txt"));
      },
    ],
    [
      "a link that points elsewhere",
      "notes/link",
      "differs, and the resolver leaves it",
      (repo) => {
        rmSync(join(repo, "notes/link"));
        symlinkSync("tool.sh", join(repo, "notes/link"));
      },
    ],
  ];
  for (const [name, path, says, change] of cases) {
    it(`is refused with ${name}`, () => {
      const w = world();
      const copy = variant(w, w.at.copy, change);
      refused(w, makeArgs(w, { "copy-commit": copy }), `copy: ${path} ${says}`);
    });
  }

  it("is refused with a submodule", () => {
    const w = world();
    git(w, "checkout", "-q", "--detach", w.at.copy);
    git(w, "update-index", "--add", "--cacheinfo", `160000,${w.at.verifier},notes/module`);
    git(w, "commit", "-q", "-m", "submodule");
    const copy = git(w, "rev-parse", "HEAD");
    git(w, "checkout", "-q", "-f", "main");
    refused(w, makeArgs(w, { "copy-commit": copy }), "copy: notes/module is added");
  });

  it("is refused when another candidate's", () => {
    const w = world();
    const manifest = writeCandidate(w, w.at.prepared, { archive: "another archive\n" });
    const other = admissionFor(w, manifest, {}, "other.json");
    const copy = copyOfCandidate(w, w.at.prepared, other);
    writeCandidate(w, w.at.prepared);
    const run = runTool(w, makeArgs(w, { "copy-commit": copy }));
    assert.match(run.stderr, /^refused: copy: \S+ is not what the resolver writes\n$/);
    assert.equal(existsSync(out(w)), false);
  });

  it("is refused when made from another admission", () => {
    const w = world();
    const other = admissionFor(w, w.manifest, { regions: ["plan-cli"] }, "other.json");
    const copy = copyOfCandidate(w, w.at.prepared, other);
    const run = runTool(w, makeArgs(w, { "copy-commit": copy }));
    assert.match(run.stderr, /^refused: copy: \S+ is not what the resolver writes\n$/);
  });

  it("is refused when made from another release-prepared commit", () => {
    const w = world();
    const other = variant(w, w.at.prepared, (repo) => write(repo, "notes/plain.txt", "other\n"));
    const copy = copyOfCandidate(w, other, w.admission);
    refused(
      w,
      makeArgs(w, { "copy-commit": copy }),
      "copy: notes/plain.txt differs, and the resolver leaves it",
    );
  });

  it("is refused when it is the release-prepared commit, or no commit", () => {
    const w = world();
    const run = runTool(w, makeArgs(w, { "copy-commit": w.at.prepared }));
    assert.match(run.stderr, /^refused: copy: \S+ is not what the resolver writes\n$/);
    for (const name of [w.at.copy.slice(0, 12), "main", git(w, "rev-parse", "main^{tree}")]) {
      refused(w, makeArgs(w, { "copy-commit": name }), "copy: --copy-commit names no commit");
    }
  });

  it("is refused by the resolver for another admission digest", () => {
    const w = world();
    refused(
      w,
      makeArgs(w, { "admission-sha256": "0".repeat(64) }),
      "admission-digest: --admission-sha256",
    );
  });
});

describe("a candidate's manifest and archive", () => {
  it("must fit each other and be in canonical bytes", () => {
    const w = world();
    writeFileSync(join(w.repo, CANDIDATE, "cli.tgz"), "another\n");
    refused(w, makeArgs(w), "archive: cli.tgz has another digest than the manifest names");
    const path = join(w.repo, CANDIDATE, "manifest.json");
    writeFileSync(path, `${w.manifest}\n`);
    refused(w, makeArgs(w), "manifest: not a manifest in canonical bytes");
    writeFileSync(path, '{"version":1}');
    const run = runTool(w, makeArgs(w));
    assert.match(run.stderr, /^refused: manifest: [^\n]+\n$/);
    rmSync(path);
    refused(w, makeArgs(w), "unreadable: manifest.json");
  });
});

describe("what the resolver reads", () => {
  it("is the manifest that the tool read, or the session is refused", () => {
    const w = world();
    const value = JSON.parse(w.manifest);
    value.subject.product.version = "0.0.2";
    const manifest = join(w.repo, CANDIDATE, "manifest.json");
    // The folder holds another manifest while the tool reads it, and a git of the
    // test's own puts back the admitted one before the resolver does.
    const admitted = join(w.root, "admitted.json");
    writeFileSync(admitted, w.manifest);
    writeFileSync(manifest, serialise(value));
    const bin = join(w.root, "bin");
    mkdirSync(bin);
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncp '${admitted}' '${manifest}'\nexec '${real}' "$@"\n`,
      { mode: 0o755 },
    );
    refused(w, makeArgs(w), "manifest: it changed", { path: `${bin}:${process.env.PATH}` });
  });
});

describe("a workflow whose name is not ASCII", () => {
  const OTHER = ".github/workflows/agent-plan-r\u00e9usable.yml";
  let w;
  const named = () =>
    (w ??= worldOf((repo) => {
      renameSync(join(repo, PLAN), join(repo, OTHER));
      write(repo, INVENTORY, read(repo, INVENTORY).replaceAll(basename(PLAN), basename(OTHER)));
    }));

  it("is taken with the resolver's text, and refused without it", () => {
    const made = named();
    const run = runTool(made, makeArgs(made));
    assert.equal(run.stderr, "");
    assert.equal(run.status, 0);
    rmSync(out(made));
    const kept = variant(made, made.at.copy, () =>
      git(made, "checkout", "-q", made.at.prepared, "--", OTHER),
    );
    refused(
      made,
      makeArgs(made, { "copy-commit": kept }),
      `copy: ${OTHER} is not what the resolver writes`,
    );
  });
});

describe("the tool's own clone", () => {
  const notTheCommits = (path) => `clone: ${path} is not the commit's`;
  const edit = (w, path = "notes/plain.txt") => writeFileSync(join(w.repo, path), "edited\n");

  const cases = [
    ["an edited file", notTheCommits("notes/plain.txt"), (w) => edit(w)],
    [
      "an edit hidden by assume-unchanged",
      notTheCommits("notes/plain.txt"),
      (w) => {
        git(w, "update-index", "--assume-unchanged", "notes/plain.txt");
        edit(w);
        assert.equal(git(w, "status", "--porcelain", "--untracked-files=no"), "");
      },
    ],
    [
      "an edit hidden by skip-worktree",
      notTheCommits("notes/plain.txt"),
      (w) => {
        git(w, "update-index", "--skip-worktree", "notes/plain.txt");
        edit(w);
        assert.equal(git(w, "status", "--porcelain", "--untracked-files=no"), "");
      },
    ],
    [
      "an edit to a tracked file that is ignored",
      notTheCommits("notes/plain.txt"),
      (w) => {
        writeFileSync(join(w.repo, ".git/info/exclude"), "notes/plain.txt\n");
        edit(w);
      },
    ],
    [
      "an edit that a clean filter hides",
      notTheCommits("notes/plain.txt"),
      (w) => {
        writeFileSync(join(w.repo, ".git/info/attributes"), "notes/plain.txt filter=hide\n");
        git(w, "config", "filter.hide.clean", "printf 'a tracked file\\n'");
        // The same size, so that git compares the filtered text and not the size alone.
        write(w.repo, "notes/plain.txt", "a tracked FILE\n");
        assert.equal(git(w, "status", "--porcelain", "--untracked-files=no"), "");
      },
    ],
    [
      "a deleted file",
      notTheCommits("notes/plain.txt"),
      (w) => rmSync(join(w.repo, "notes/plain.txt")),
    ],
    [
      "a file replaced by a link to the same bytes",
      notTheCommits("notes/plain.txt"),
      (w) => {
        writeFileSync(join(w.root, "same"), "a tracked file\n");
        rmSync(join(w.repo, "notes/plain.txt"));
        symlinkSync(join(w.root, "same"), join(w.repo, "notes/plain.txt"));
      },
    ],
    [
      "a link that points elsewhere",
      notTheCommits("notes/link"),
      (w) => {
        rmSync(join(w.repo, "notes/link"));
        symlinkSync("tool.sh", join(w.repo, "notes/link"));
      },
    ],
    [
      "a change in the index alone",
      notTheCommits("notes/plain.txt"),
      (w) => {
        edit(w);
        git(w, "add", "notes/plain.txt");
        write(w.repo, "notes/plain.txt", "a tracked file\n");
      },
    ],
    [
      "a file that only the index has",
      notTheCommits("notes/more.txt"),
      (w) => {
        write(w.repo, "notes/more.txt", "");
        git(w, "add", "notes/more.txt");
      },
    ],
    [
      "a file the index lacks",
      "clone: the index lacks a file of the commit",
      (w) => git(w, "rm", "-q", "--cached", "notes/plain.txt"),
    ],
    [
      "a folder in a file's place",
      notTheCommits("notes/plain.txt"),
      (w) => {
        rmSync(join(w.repo, "notes/plain.txt"));
        mkdirSync(join(w.repo, "notes/plain.txt"));
      },
    ],
    [
      "another commit checked out",
      "clone: it does not stand at the manifest's commit",
      (w) => git(w, "checkout", "-q", "--detach", w.at.verifier),
    ],
    [
      "a replaced object",
      "history: refs/replace/",
      (w) => git(w, "replace", w.at.verifier, w.at.copy),
    ],
    [
      "a grafts file",
      "history: info/grafts",
      (w) => {
        mkdirSync(join(w.repo, ".git/info"), { recursive: true });
        writeFileSync(join(w.repo, ".git/info/grafts"), `${w.at.prepared}\n`);
      },
    ],
    [
      "a shallow history",
      "history: shallow",
      (w) => writeFileSync(join(w.repo, ".git/shallow"), `${w.at.verifier}\n`),
    ],
    [
      "a partial clone",
      "history: partial clone",
      (w) => git(w, "config", "remote.origin.promisor", "true"),
    ],
  ];
  for (const [name, line, arrange] of cases) {
    it(`is refused with ${name}`, () => {
      const w = world();
      arrange(w);
      refused(w, makeArgs(w), line);
    });
  }

  it("runs no hook, file system monitor, filter or textconv of its configuration", () => {
    const w = world();
    const marks = join(w.root, "marks");
    mkdirSync(marks);
    // Each program leaves a file of its own name, so the control sees each one.
    const planted = (name, body = "") => {
      const path = join(w.root, name);
      writeFileSync(path, `#!/bin/sh\n: > '${join(marks, name)}'\n${body}`);
      chmodSync(path, 0o755);
      return path;
    };
    mkdirSync(join(w.root, "hooks"));
    for (const hook of ["post-index-change", "post-checkout"]) {
      planted(`hooks/${hook}`);
    }
    mkdirSync(join(marks, "hooks"));
    git(w, "config", "core.fsmonitor", planted("fsmonitor", "exit 1\n"));
    git(w, "config", "filter.mark.clean", planted("clean", "exec cat\n"));
    git(w, "config", "filter.mark.smudge", planted("smudge", "exec cat\n"));
    git(w, "config", "diff.mark.textconv", planted("textconv", 'exec cat "$1"\n'));
    writeFileSync(join(w.repo, ".git/info/attributes"), "* filter=mark diff=mark\n");
    git(w, "config", "core.hooksPath", join(w.root, "hooks"));
    const ran = () =>
      readdirSync(marks, { recursive: true })
        .filter((n) => n !== "hooks")
        .sort();
    for (const name of ran()) rmSync(join(marks, name));

    const run = runTool(w, makeArgs(w));
    assert.equal(run.stderr, "");
    assert.equal(run.status, 0);
    assert.deepEqual(ran(), []);

    // The control: a git with nothing to protect it runs every one of them.
    const plain = (...args) => {
      const done = spawnSync("git", args, {
        cwd: w.repo,
        env: { PATH: process.env.PATH, HOME: w.root },
        encoding: "utf8",
      });
      assert.equal(done.status, 0, done.stderr);
    };
    writeFileSync(join(w.repo, "notes/plain.txt"), "a tracked file\n");
    plain("status");
    plain("add", "--renormalize", "notes/plain.txt");
    plain("diff", w.at.verifier, w.at.copy);
    rmSync(join(w.repo, "notes/tool.sh"));
    plain("checkout", "--force", w.at.verifier);
    assert.deepEqual(ran(), [
      "clean",
      "fsmonitor",
      "hooks/post-checkout",
      "hooks/post-index-change",
      "smudge",
      "textconv",
    ]);
  });
});
