// How a run may start: the options, the two repositories and the programs it
// finds; what is planted beside them never runs, and nothing is left behind.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  TAG,
  TOOL_FILES,
  argsOf,
  copyOf,
  expectPass,
  expectRefusal,
  git,
  makeRelease,
  optionsOf,
  runTool,
  toolCheckout,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : makeRelease();

const realTool = (name) =>
  spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();

function program(path, text) {
  writeFileSync(path, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  return path;
}

test("usage: each option is known, given once and not empty, and --explained comes with its digest", () => {
  const usage = (args, detail) => {
    const run = runTool(clean, args);
    assert.equal(run.stderr, `refused: usage: ${detail}\n`);
    assert.equal(run.stdout, "");
    assert.equal(run.status, 2);
  };
  const options = optionsOf(clean);
  const args = argsOf(options);
  usage([], "command");
  usage(["published", ...args.slice(1)], "command");
  usage(["constructor"], "command");
  for (const extra of ["--force", "--no-check=1", "-x", "file", "--Repo=x"]) {
    usage([...args, extra], "option");
  }
  for (const [name, value] of Object.entries(options)) {
    usage([...args, `--${name}`, value], `--${name}`);
    usage(argsOf({ ...options, [name]: "" }), `--${name}`);
    const { [name]: _, ...rest } = options;
    usage(argsOf(rest), `--${name}`);
    usage([...argsOf(rest), `--${name}`], `--${name}`);
  }
  usage([...args, "--explained", "x"], "--explained-sha256");
  usage([...args, "--explained-sha256", "x"], "--explained");
});

test("usage: the two tags are the same, hold a line break, or --from is no Release-line tag", () => {
  expectRefusal(clean, "usage: --from", { options: { from: TAG } });
  for (const name of ["from", "tag"]) {
    for (const value of [`${clean[name]}\nrefs/heads/main`, "v7.1.0 beta"]) {
      expectRefusal(clean, `usage: --${name}`, { options: { [name]: value } });
    }
  }
  for (const from of ["v7", "7.1.0-alpha.4", "main"]) {
    expectRefusal(clean, "usage: --from", { options: { from } });
  }
});

test("usage: --repo is the top of a whole clone whose history nothing replaces", () => {
  const { candidate, prepared } = clean.commits;
  const refused = (release, detail) => expectRefusal(release, `usage: --repo${detail}`);
  for (const repo of ["docs", ".git", "absent", "README.md"]) {
    expectRefusal(clean, "usage: --repo", { options: { repo: join(clean.repo, repo) } });
  }
  expectRefusal(clean, "usage: --repo", { options: { repo: join(clean.root, "origin.git") } });

  const shallow = copyOf(clean);
  writeFileSync(join(shallow.repo, ".git/shallow"), `${candidate}\n`);
  refused(shallow, ": shallow");
  for (const [key, value] of [
    ["extensions.partialClone", "origin"],
    ["remote.origin.promisor", "true"],
    ["remote.origin.partialCloneFilter", "blob:none"],
  ]) {
    const partial = copyOf(clean);
    git(partial.root, partial.repo, "config", key, value);
    refused(partial, ": partial clone");
  }
  const personal = copyOf(clean);
  git(personal.root, personal.root, "config", "--global", "remote.origin.promisor", "true");
  refused(personal, ": partial clone");
  const replaced = copyOf(clean);
  git(replaced.root, replaced.repo, "replace", prepared, candidate);
  refused(replaced, ": refs/replace/");
  const grafted = copyOf(clean);
  writeFileSync(join(grafted.repo, ".git/info/grafts"), "");
  refused(grafted, ": info/grafts");
});

test("a remote that is no promisor leaves a clone whole", () => {
  for (const value of ["false", "No", "off", "0"]) {
    const release = copyOf(clean);
    release.tool = toolCheckout(release.root);
    for (const folder of [release.repo, release.tool]) {
      git(release.root, folder, "config", "remote.origin.promisor", value);
    }
    expectPass(release);
  }
});

test("--repo may be a linked worktree, and its working tree need not be clean", () => {
  const release = copyOf(clean);
  const linked = join(release.root, "linked");
  git(release.root, release.repo, "worktree", "add", "-q", "--detach", linked);
  writeFileSync(join(linked, "README.md"), "changed\n");
  expectPass(release, { options: { repo: linked } });
  writeFileSync(join(release.repo, ".git/info/grafts"), "");
  expectRefusal(release, "usage: --repo: info/grafts", { options: { repo: linked } });
});

test("usage: --out is an existing, empty folder outside both checkouts", () => {
  const release = copyOf(clean);
  release.tool = toolCheckout(release.root);
  const full = join(release.root, "full");
  mkdirSync(full);
  writeFileSync(join(full, "kept"), "");
  const linked = join(release.root, "linked");
  const inRepo = join(release.repo, "empty");
  const inTool = join(release.tool, "empty");
  for (const folder of [inRepo, inTool]) mkdirSync(folder);
  symlinkSync(inRepo, linked);
  for (const out of [full, join(full, "kept"), join(full, "absent"), inRepo, inTool, linked]) {
    expectRefusal(release, "usage: --out", { options: { out } });
  }
  assert.deepEqual(readdirSync(full), ["kept"]);
  const beside = `${release.repo}-out`;
  mkdirSync(beside);
  expectPass(release, { options: { out: beside } });
});

test("usage: no git, no python3, or one that is too old, before any manifest is read", () => {
  const release = copyOf(clean);
  const folder = join(release.root, "programs");
  mkdirSync(folder);
  const options = { "candidate-manifest": "absent" };
  const refused = (detail) =>
    expectRefusal(release, `usage: ${detail}`, { options }, { path: folder });
  refused("git");
  program(join(folder, "git"), "echo git version 2.40.9");
  refused("git");
  program(join(folder, "git"), `exec ${realTool("git")} "$@"`);
  refused("python3");
  program(join(folder, "python3"), "exit 1");
  refused("python3");
});

test("the floor of python3 is 3.10", () => {
  const release = copyOf(clean);
  const folder = join(release.root, "programs");
  mkdirSync(folder);
  const asked = join(release.root, "asked");
  program(
    join(folder, "python3"),
    `for a; do last=$a; done\nprintf '%s' "$last" > '${asked}'\nexit 1`,
  );
  const path = `${folder}:${process.env.PATH}`;
  expectRefusal(release, "usage: python3", {}, { path });
  for (const [version, status] of [
    ["(3, 9, 25)", 1],
    ["(3, 10, 0)", 0],
    ["(4, 0, 0)", 0],
  ]) {
    const stand = `import sys; sys.version_info = ${version}; exec(open(sys.argv[1]).read())`;
    assert.equal(spawnSync("python3", ["-c", stand, asked]).status, status, version);
  }
});

test("tool-unclean: a changed, added or removed file, no commit, or a driver it cannot empty", () => {
  const variant = (line, change, files) => {
    const release = copyOf(clean);
    release.tool = toolCheckout(release.root, files);
    change(release.tool, (...args) => git(release.root, release.tool, ...args));
    expectRefusal(release, `tool-unclean: ${line}`);
  };
  variant("scripts/release.py", (tool) => {
    writeFileSync(join(tool, "scripts/release.py"), "\n", { flag: "a" });
  });
  variant("scripts/json.py", (tool) => writeFileSync(join(tool, "scripts/json.py"), ""));
  variant("scripts/prepare_result.py", (tool, run) =>
    run("rm", "-q", "--cached", "scripts/prepare_result.py"),
  );
  variant("filter", (tool, run) => run("config", "filter.a=b.clean", "cat"));
  for (const [key, value] of [
    ["extensions.partialClone", "origin"],
    ["remote.origin.promisor", "true"],
    ["remote.origin.partialCloneFilter", "blob:none"],
  ]) {
    variant("partial clone", (tool, run) => {
      run("config", key, value);
      // Refused before an object is read, so this missing one is never asked for.
      rmSync(join(tool, ".git/objects"), { recursive: true });
      mkdirSync(join(tool, ".git/objects"));
    });
  }
  for (const missing of TOOL_FILES.slice(1, 4)) {
    variant(
      missing,
      () => {},
      TOOL_FILES.filter((path) => path !== missing),
    );
  }
  const release = copyOf(clean);
  release.tool = toolCheckout(release.root);
  git(release.root, release.tool, "update-ref", "-d", "HEAD");
  git(release.root, release.tool, "rm", "-q", "-r", "--cached", ".");
  assert.match(
    runTool(release, argsOf(optionsOf(release))).stderr,
    /^refused: tool-unclean: \.gitignore\n$/,
  );
});

test("tool-unclean: an edit that git status is told not to look for", () => {
  for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
    const release = copyOf(clean);
    release.tool = toolCheckout(release.root);
    const path = "scripts/candidate-manifest.mjs";
    git(release.root, release.tool, "update-index", flag, path);
    writeFileSync(join(release.tool, path), "\n", { flag: "a" });
    assert.equal(git(release.root, release.tool, "status", "--porcelain"), "");
    expectRefusal(release, `tool-unclean: ${path}`);
  }
});

test("tool-unclean: an index that git cannot list", () => {
  const release = copyOf(clean);
  const folder = join(release.root, "programs");
  mkdirSync(folder);
  const real = realTool("git");
  program(join(folder, "git"), `case "$*" in *ls-files*) exit 1 ;; *) exec ${real} "$@" ;; esac`);
  const path = `${folder}:${process.env.PATH}`;
  expectRefusal(release, "tool-unclean: index", {}, { path });
});

test("tool-unclean: a copy of the tool in an ignored folder of a clean checkout", () => {
  const release = copyOf(clean);
  const top = toolCheckout(release.root);
  writeFileSync(join(top, ".git/info/exclude"), "/tmp/\n");
  release.tool = join(top, "tmp/copy");
  for (const folder of ["scripts", "cli"]) {
    cpSync(join(top, folder), join(release.tool, folder), { recursive: true });
  }
  writeFileSync(join(release.tool, "scripts/release.py"), "\n", { flag: "a" });
  assert.equal(git(release.root, top, "status", "--porcelain"), "");
  expectRefusal(release, "tool-unclean: scripts/reconcile-release.mjs");
});

test("a tool outside any repository is tool-unclean", () => {
  const release = copyOf(clean);
  release.tool = toolCheckout(release.root);
  const plain = join(release.root, "plain");
  git(release.root, release.tool, "checkout-index", "-a", `--prefix=${plain}/`);
  release.tool = plain;
  expectRefusal(release, "tool-unclean: checkout");
});

test("planted code never runs", () => {
  const release = copyOf(clean);
  const tool = toolCheckout(release.root);
  release.tool = tool;
  const marks = join(release.root, "marks");
  const here = join(release.root, "here");
  for (const folder of [marks, here, join(here, "bin")]) mkdirSync(folder);
  const mark = (name) => `: > '${marks}/${name}'`;
  const python = (name) => `open(${JSON.stringify(join(marks, name))}, "w").close()\n`;

  // Ignored, so the checkout stays clean for Git.
  writeFileSync(join(tool, ".git/info/exclude"), "json.py\nre.py\n");
  for (const folder of [join(tool, "scripts"), here]) {
    writeFileSync(join(folder, "json.py"), python("json"));
    writeFileSync(join(folder, "re.py"), python("re"));
  }
  // Compiled code that Python takes for release.py whatever that file holds.
  const compile =
    "import importlib.util as u, os, sys\n" +
    "from importlib._bootstrap_external import _code_to_hash_pyc as pack\n" +
    "folder, text = sys.argv[1:]\n" +
    "for name in ('release', 'verify_release_snapshot'):\n" +
    "    path = os.path.join(folder, name + '.py')\n" +
    "    target = u.cache_from_source(path)\n" +
    "    os.makedirs(os.path.dirname(target), exist_ok=True)\n" +
    "    code = compile(text, path, 'exec')\n" +
    "    open(target, 'wb').write(pack(code, b'0' * 8, False))\n";
  const compiled = spawnSync("python3", ["-c", compile, join(tool, "scripts"), python("compiled")]);
  assert.equal(compiled.status, 0, String(compiled.stderr));
  // The plant is real: run from the checkout, Python takes the compiled code.
  spawnSync("python3", ["-c", "import release"], { cwd: join(tool, "scripts") });
  assert.ok(existsSync(join(marks, "compiled")) || existsSync(join(marks, "re")));
  spawnSync("rm", ["-f", ...readdirSync(marks).map((name) => join(marks, name))]);

  writeFileSync(join(tool, ".gitattributes"), "* filter=mark\n");
  git(release.root, tool, "add", ".gitattributes");
  git(release.root, tool, "commit", "-q", "-m", "attributes");
  for (const [folder, name] of [
    [tool, "tool"],
    [release.repo, "repo"],
  ]) {
    writeFileSync(join(folder, ".git/info/attributes"), "* filter=mark\n");
    for (const kind of ["clean", "smudge", "process"]) {
      const path = program(
        join(release.root, `${name}-${kind}`),
        `${mark(`${name}-${kind}`)}\ncat`,
      );
      git(release.root, folder, "config", `filter.mark.${kind}`, path);
    }
    const monitor = program(join(release.root, `${name}-monitor`), mark(`${name}-monitor`));
    git(release.root, folder, "config", "core.fsmonitor", monitor);
  }
  // Newer than the index says, so git has to read each file again.
  const later = new Date(Date.now() + 60_000);
  for (const path of TOOL_FILES) utimesSync(join(tool, path), later, later);

  // In the repository too: a relative entry is looked up where git itself runs.
  for (const folder of [here, join(here, "bin"), release.repo]) {
    for (const name of ["git", "python3"]) program(join(folder, name), mark(name));
  }
  const env = { PYTHONPATH: here, PYTHONSTARTUP: join(here, "json.py"), GIT_DIR: here };
  for (const first of [".", "", "bin"]) {
    expectPass(release, {}, { cwd: here, path: `${first}:${process.env.PATH}`, env });
  }
  assert.deepEqual(readdirSync(marks), []);
});

test("an unexpected error prints one fixed line and leaves nothing", () => {
  const release = copyOf(clean);
  const folder = join(release.root, "programs");
  mkdirSync(folder);
  const real = realTool("python3");
  for (const answer of ["echo SECRET", "echo SECRET >&2; exit 3", 'echo "{}"']) {
    program(
      join(folder, "python3"),
      `case "$*" in *prepare_result.py) ${answer} ;; *) exec ${real} "$@" ;; esac`,
    );
    const options = optionsOf(release);
    const run = runTool(release, argsOf(options), { path: `${folder}:${process.env.PATH}` });
    assert.equal(run.stderr, "failed: unexpected error\n");
    assert.equal(run.stdout, "");
    assert.equal(run.status, 1);
    assert.deepEqual(readdirSync(options.out), []);
  }
});
