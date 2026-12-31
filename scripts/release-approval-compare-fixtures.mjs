// Runs the script of release-approval-check-reusable.yml as written, against
// two made-up Git repositories, a Consumer's and a published one. A small
// stand-in for `gh` hands out what was read from them before the run, so that
// a run starts no Git and no Node.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import { git } from "./candidate-manifest-fixtures.mjs";
import { SKIP, makeClone, realTool, scratchFolder, setOf } from "./release-approval-fixtures.mjs";

export { SKIP };
export const WORKFLOW = ".github/workflows/release-approval-check-reusable.yml";
export const TEXT = readFileSync(fileURLToPath(new URL(`../${WORKFLOW}`, import.meta.url)), "utf8");
export const PARSED = parseYamlSubset(TEXT);
const [step] = PARSED.jobs.compare.steps;
// The parser leaves the indentation, which GitHub's own takes away.
export const STEP = { ...step, run: step.run.replace(/^ {10}/gm, "") };
export const PROGRAMS = ["gh", "jq", "cmp", "grep", "sed", "stat", "mktemp"];

export const OWN = "made-up-owner/made-up-app";
export const KIT = "mnaimfaizy/agent-kit";
const KIT_ID = 1339324633;
const TOKEN = "made-up";
export const CALLER = ".github/workflows/approval-check.yml";
export const AUDIT = ".github/workflows/factory-security.yml";
export const TAKEN_IN = ".github/agent-kit/approved-release";

const calling = (file, ref) =>
  `on: x\njobs:\n  one:\n    uses: ${KIT}/.github/workflows/${file}@${ref}\n    with: {}\n`;
export const callerText = (ref) => calling("release-approval-check-reusable.yml", ref);

const PAGE = fileURLToPath(new URL("../docs/design/release-approval.md", import.meta.url));

/** The Caller that the page tells a Consumer to add, with the page's tag or another. */
export function pageCaller(ref) {
  const blocks = readFileSync(PAGE, "utf8").match(/^```yaml\n[\s\S]*?^```$/gm);
  const callers = blocks.filter((block) => /^on:$/m.test(block));
  assert.equal(callers.length, 1);
  const text = callers[0].replace(/^```yaml\n/, "").replace(/```$/, "");
  return ref ? text.replace(/@v\S+$/m, `@${ref}`) : text;
}

export const auditText = (ref) => calling("security-confidential-reusable.yml", ref);

export const V1 = "7.1.0-beta.1";
export const V2 = "7.1.0-beta.2";
export const GONE = "7.0.0";
export const NONE = "7.9.0";
export const CHECK = "v7.0.0";

/** A made-up set for a version, in which all files fit together. */
export const setFor = (clone, version, { state = "approved", approval, identity, files } = {}) =>
  setOf(clone, {
    identity: (value) => {
      value.product.version = version;
      value.tag = `v${version}`;
      identity?.(value);
    },
    approval: (value) => {
      value.product.version = version;
      value.state = state;
      approval?.(value);
    },
    files,
  });

export const under = (folder, files) =>
  Object.fromEntries(Object.entries(files).map(([path, value]) => [`${folder}/${path}`, value]));

const quoted = (path) =>
  `"${[...Buffer.from(path)].map((b) => (b > 32 && b < 127 && b !== 34 && b !== 92 ? String.fromCharCode(b) : `\\${b.toString(8).padStart(3, "0")}`)).join("")}"`;

const STAND_IN = `#!/bin/bash
printf '%s\\n' "$*" >> "$RUN_FOLDER/calls"
mapfile -t calls < "$RUN_FOLDER/calls"
bad() { echo "$*" >> "$RUN_FOLDER/bad"; exit 99; }
[ "$GH_TOKEN" = ${TOKEN} ] || bad token
[ "$1 $2 $3" = "api --method GET" ] || bad "$@"
shift 3
if [ "$1" = -H ]; then
  [ "$2" = "Accept: application/vnd.github.raw" ] || bad "$@"
  shift 2
  [[ "$1" = */git/blobs/* ]] || bad "$@"
elif [[ "$1" = */git/blobs/* ]]; then
  bad "$@"
fi
[ $# -eq 1 ] || bad "$@"
id='[0-9a-f]{40}'
case "$1" in
  repos/${OWN}/compare/*) form="compare/$id\\.\\.\\.$id\\?per_page=1&page=2" side=own ;;
  repos/${OWN}/*) form="git/(commits/$id|blobs/$id|trees/$id(\\?recursive=1)?)" side=own ;;
  repos/${KIT}) form= side=kit ;;
  repos/${KIT}/*) form="git/(ref/heads/main|commits/$id|blobs/$id|trees/$id(\\?recursive=1)?)" side=kit ;;
  *) bad "$@" ;;
esac
rest="\${1#repos/*/*/}"
if [ -n "$form" ]; then [[ "$rest" =~ ^$form$ ]] || bad "$@"; else rest=repository; fi
case "$rest" in
  compare/*) answer="$RUN_FOLDER/compare" ;;
  repository | git/ref/*) answer="$RUN_FOLDER/\${rest//\\//-}" ;;
  *) answer="$ANSWERS/$side/$rest" ;;
esac
[ -f "$answer" ] || { echo '{"message":"Not Found"}'; echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
if [ "\${#calls[@]}" = "\${FAIL_AT:-0}" ]; then
  case "$FAIL_HOW" in
    silent) exit 1 ;;
    after) /bin/cat "$answer"; exit 1 ;;
    empty) exit 0 ;;
    cut) size=$(/usr/bin/stat -c %s "$answer"); /usr/bin/head -c $((size / 2)) "$answer"; exit 0 ;;
    twice) /bin/cat "$answer" "$answer"; exit 0 ;;
    form) echo '{}'; exit 0 ;;
    truncated) /bin/sed 's/"truncated":false/"truncated":true/' "$answer"; exit 0 ;;
    other) /usr/bin/tr 'a-f0-9' 'b-g1-90' < "$answer"; exit 0 ;;
  esac
fi
exec /bin/cat "$answer"
`;

const FAILING = (name, real) => `#!/bin/bash
echo x >> "$RUN_FOLDER/${name}-starts"
mapfile -t starts < "$RUN_FOLDER/${name}-starts"
if [ "\${#starts[@]}" = "$PROGRAM_AT" ]; then
  if [ "$PROGRAM_HOW" = after ]; then ${real} "$@"; fi
  exit "$PROGRAM_STATUS"
fi
exec ${real} "$@"
`;

const executable = (path, text) => {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
};

/** Two empty repositories, the stand-ins and one clone to make sets from. */
export function makeWorld() {
  const root = scratchFolder();
  const world = {
    root,
    clone: makeClone(),
    answers: join(root, "answers"),
    sizes: { own: new Map(), kit: new Map() },
    trees: { own: new Map(), kit: new Map() },
  };
  for (const side of ["own", "kit"]) {
    git(root, ["init", "-q", "--bare", side], { home: join(root, "home") });
    for (const kind of ["commits", "trees", "blobs"]) {
      mkdirSync(join(world.answers, side, "git", kind), { recursive: true });
    }
  }
  const bin = join(root, "bin");
  mkdirSync(bin);
  executable(join(bin, "gh"), STAND_IN);
  for (const name of PROGRAMS.slice(1)) {
    const real = realTool(name);
    symlinkSync(real, join(bin, name));
    const other = join(root, `bin-${name}`);
    mkdirSync(other);
    executable(join(other, name), FAILING(name, real));
  }
  const set = (version, more) => setFor(world.clone, version, more);
  world.set = set;
  world.approved = set(V1);
  world.next = set(V2);
  world.withdrawn = set(GONE, { state: "withdrawn" });
  world.kitFiles = {
    "README.md": "made up\n",
    ...under(`release-approvals/${V1}`, world.approved),
    ...under(`release-approvals/${V2}`, world.next),
    ...under(`release-approvals/${GONE}`, world.withdrawn),
  };
  world.main = commit(world, "kit", world.kitFiles);
  return world;
}

function gitIn(world, repo, args, input) {
  const result = spawnSync("git", args, {
    cwd: join(world.root, repo),
    env: { PATH: process.env.PATH, HOME: join(world.root, "home"), GIT_CONFIG_NOSYSTEM: "1" },
    input,
    maxBuffer: 256 * 1024 * 1024,
  });
  assert.equal(result.status, 0, `git ${args[0]}: ${result.stderr}`);
  return result.stdout;
}

/** A second repository with all that the Consumer's holds now. */
export const makeFork = (world) =>
  void gitIn(world, ".", ["clone", "-q", "--bare", "--no-hardlinks", "own", "fork"]);

/** Whether a repository holds an object itself. */
export const holds = (world, repo, id) =>
  gitIn(world, repo, ["cat-file", "--batch-check"], `${id}\n`)
    .toString()
    .startsWith(`${id} commit `);

/** All merge bases of two commits of the Consumer. */
export const mergeBases = (world, one, other) =>
  gitIn(world, "own", ["merge-base", "--all", one, other]).toString().trim().split("\n");

/** What Git itself makes of a merge, which must have no conflict. */
export function merge(world, into, from) {
  const run = (...args) => gitIn(world, "own", args).toString().trim();
  const tree = run("merge-tree", "--write-tree", into, from);
  assert.match(tree, /^[0-9a-f]{40}$/);
  const who = ["-c", "user.name=A", "-c", "user.email=a@example.invalid"];
  const id = run(...who, "commit-tree", "-p", into, "-p", from, "-m", "x", tree);
  return handOut(world, "own", id);
}

/**
 * Commits `files` and hands out its objects. A value is bytes, `{ link }`,
 * `{ submodule }` or `{ mode, bytes }`; `null` leaves the path out.
 */
export function commit(world, repo, files, parents = []) {
  const parts = [
    `commit refs/heads/made-up\nmark :1\ncommitter A <a@example.invalid> 1700000000 +0000\ndata 1\nx\n`,
    ...parents.map((id, i) => `${i === 0 ? "from" : "merge"} ${id}\n`),
    "deleteall\n",
  ];
  for (const [path, value] of Object.entries(files)) {
    if (value === null) continue;
    if (value.submodule) {
      parts.push(`M 160000 ${value.submodule} ${quoted(path)}\n`);
      continue;
    }
    // A string has a method of the name `link`.
    const { link, mode, bytes: held } = Object(value) === value ? value : {};
    const bytes = Buffer.from(link ?? held ?? value);
    parts.push(
      `M ${link === undefined ? (mode ?? "100644") : "120000"} inline ${quoted(path)}\ndata ${bytes.length}\n`,
      bytes,
      "\n",
    );
  }
  parts.push("get-mark :1\n");
  const input = Buffer.concat(parts.map((part) => Buffer.from(part)));
  const id = gitIn(world, repo, ["fast-import", "--quiet", "--force"], input).toString().trim();
  return handOut(world, repo, id);
}

/** Hands out a commit's objects: a fork's under the Consumer's name, as GitHub does. */
function handOut(world, repo, id) {
  const side = repo === "fork" ? "own" : repo;
  const run = (args, input) => gitIn(world, repo, args, input);
  const objects = [
    id,
    ...run(["rev-list", "--objects", "--no-object-names", `${id}^{tree}`])
      .toString()
      .trim()
      .split("\n"),
  ];
  const folder = join(world.answers, side, "git");
  const sizes = world.sizes[side];
  const known = world.trees[side];
  const unread = objects.filter((one) => !sizes.has(one));
  const batch = run(["cat-file", "--batch"], unread.join("\n"));
  const trees = new Map();
  for (let at = 0; at < batch.length;) {
    const end = batch.indexOf(10, at);
    const [name, kind, size] = batch.toString("latin1", at, end).split(" ");
    const bytes = batch.subarray(end + 1, end + 1 + Number(size));
    at = end + 2 + Number(size);
    if (kind === "blob") {
      sizes.set(name, bytes.length);
      writeFileSync(join(folder, "blobs", name), bytes);
    } else if (kind === "tree") {
      trees.set(name, bytes);
    } else {
      const tree = /^tree ([0-9a-f]{40})$/m.exec(bytes.toString())[1];
      writeFileSync(
        join(folder, "commits", name),
        JSON.stringify({ sha: name, tree: { sha: tree } }),
      );
    }
  }
  const entriesOf = (name) => {
    if (known.has(name)) return known.get(name);
    const bytes = trees.get(name);
    const entries = [];
    for (let at = 0; at < bytes.length;) {
      const space = bytes.indexOf(32, at);
      const zero = bytes.indexOf(0, space);
      const mode = bytes.toString("latin1", at, space).padStart(6, "0");
      const sha = bytes.toString("hex", zero + 1, zero + 21);
      const type = { "040000": "tree", 160000: "commit" }[mode] ?? "blob";
      const path = bytes.toString("utf8", space + 1, zero);
      const size = type === "blob" ? { size: sizes.get(sha) } : {};
      entries.push({ path, mode, type, sha, ...size });
      at = zero + 21;
    }
    known.set(name, entries);
    return entries;
  };
  const deep = (name) =>
    entriesOf(name).flatMap((entry) => [
      entry,
      ...(entry.type === "tree"
        ? deep(entry.sha).map((one) => ({ ...one, path: `${entry.path}/${one.path}` }))
        : []),
    ]);
  for (const name of trees.keys()) {
    const answer = (tree) => JSON.stringify({ sha: name, tree, truncated: false });
    writeFileSync(join(folder, "trees", name), answer(entriesOf(name)));
    writeFileSync(join(folder, "trees", `${name}?recursive=1`), answer(deep(name)));
  }
  // Written once: a run that is going on may be reading the same file.
  for (const name of [id, ...trees.keys()]) sizes.set(name, 0);
  return id;
}

/** Changes what the stand-in answers for a commit's top tree, which must be its alone. */
export function retell(world, side, id, change) {
  const git = join(world.answers, side, "git");
  const { tree } = JSON.parse(readFileSync(join(git, "commits", id), "utf8"));
  const path = join(git, "trees", tree.sha);
  const answer = JSON.parse(readFileSync(path, "utf8"));
  change(answer);
  writeFileSync(path, JSON.stringify(answer));
}

/** The id of the folder at `path` in a commit of the Consumer. */
export function treeAt(world, id, path) {
  const git = join(world.answers, "own/git");
  let { sha } = JSON.parse(readFileSync(join(git, "commits", id), "utf8")).tree;
  for (const name of path.split("/")) {
    sha = world.trees.own.get(sha).find((entry) => entry.path === name).sha;
  }
  return sha;
}

/** A Consumer's commits: the default branch and a pull request's head from it. */
export function propose(world, before, after) {
  const base = commit(world, "own", before);
  return { base, tip: base, head: commit(world, "own", after, [base]) };
}

export const BASE = { "app.txt": "app\n", [CALLER]: callerText(CHECK) };

const expand = (expression, github) => {
  const path = /^\$\{\{ github\.([\w.]+) \}\}$/.exec(expression)[1];
  return path.split(".").reduce((value, key) => value?.[key], github) ?? "";
};

/**
 * Runs the step. `base` is the merge base and `tip` the default branch's
 * commit. `fail` breaks one call to GitHub, `program` one start of a program,
 * and `script` changes the text.
 */
export async function runCheck(
  world,
  {
    base,
    tip = base,
    head,
    main = world.main,
    env = {},
    github,
    repository,
    ref,
    fail,
    program,
    script,
  },
) {
  const folder = mkdtempSync(join(world.root, "run-"));
  for (const name of ["temp", "work"]) mkdirSync(join(folder, name));
  writeFileSync(join(folder, "compare"), JSON.stringify({ merge_base_commit: { sha: base } }));
  writeFileSync(
    join(folder, "repository"),
    JSON.stringify({ id: KIT_ID, full_name: KIT, ...repository }),
  );
  writeFileSync(
    join(folder, "git-ref-heads-main"),
    JSON.stringify({ ref: "refs/heads/main", object: { type: "commit", sha: main }, ...ref }),
  );
  writeFileSync(join(folder, "calls"), "");
  writeFileSync(join(folder, "summary"), "");
  const text = script ? script(STEP.run) : STEP.run;
  writeFileSync(join(folder, "script.sh"), text);
  const context = {
    token: TOKEN,
    event: {
      pull_request: { head: { sha: head }, base: { ref: "main" } },
      repository: { default_branch: "main" },
    },
    ...github,
  };
  const bins = [
    ...(program ? [join(world.root, `bin-${program.name}`)] : []),
    join(world.root, "bin"),
  ];
  const child = spawn(
    "/bin/bash",
    ["--noprofile", "--norc", "-eo", "pipefail", join(folder, "script.sh")],
    {
      cwd: join(folder, "work"),
      env: {
        PATH: bins.join(":"),
        ANSWERS: world.answers,
        RUN_FOLDER: folder,
        GITHUB_EVENT_NAME: "pull_request_target",
        GITHUB_SHA: tip,
        GITHUB_REPOSITORY: OWN,
        GITHUB_WORKFLOW_REF: `${OWN}/${CALLER}@refs/heads/main`,
        RUNNER_TEMP: join(folder, "temp"),
        GITHUB_STEP_SUMMARY: join(folder, "summary"),
        ...Object.fromEntries(
          Object.entries(STEP.env).map(([name, value]) => [name, expand(value, context)]),
        ),
        ...(fail && { FAIL_AT: String(fail.at), FAIL_HOW: fail.how }),
        ...(program && {
          PROGRAM_AT: String(program.at),
          PROGRAM_HOW: program.how,
          PROGRAM_STATUS: String(program.status),
        }),
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (part) => (stdout += part));
  child.stderr.on("data", (part) => (stderr += part));
  const status = await new Promise((done) => child.on("close", done));
  const lines = stdout.split("\n").slice(0, -1);
  const read = (name) => readFileSync(join(folder, name), "utf8");
  const starts = (name) =>
    existsSync(join(folder, `${name}-starts`)) ? read(`${name}-starts`).split("\n").length - 1 : 0;
  const result = {
    status,
    lines,
    calls: read("calls").split("\n").slice(0, -1),
    starts: program ? starts(program.name) : 0,
  };
  assert.equal(stderr, "");
  assert.equal(existsSync(join(folder, "bad")), false, "a call that is not allowed");
  assert.deepEqual(readdirSync(join(folder, "work")), [], "a file in the working folder");
  for (const line of lines) {
    assert.match(line, /^::(?:error|warning|notice) title=Release approval::[ -~]+$/);
  }
  if (!env.GITHUB_STEP_SUMMARY)
    assert.equal(
      read("summary"),
      lines.map((line) => `${line.replace(/^::\w+ title=Release approval::/, "")}\n\n`).join(""),
    );
  rmSync(folder, { recursive: true, force: true });
  return result;
}

export const refusal = (word) => `::error title=Release approval::refused: ${word}`;

/** Runs the check, which must end in this refusal, and returns the run. */
export async function refusedAs(world, word, how) {
  const run = await runCheck(world, how);
  assert.equal(run.lines.at(-1), refusal(word));
  assert.equal(run.lines.filter((line) => line.startsWith("::error")).length, 1);
  assert.equal(run.status, 1);
  return run;
}

/** What each passing line says, by a short name. */
const SAYS = {
  same: /^::notice .*::Nothing to compare: /,
  removed: /^::notice .*::The line that called the confidential audit is gone\./,
  "no-line": /^::notice .*::No line calls the confidential audit, so the set's version was not/,
  check: /^::warning .*::The check itself moves from v(\S+) to v(\S+)\. Nothing compared the new/,
  "no-set":
    /^::warning .*::No approval set is there after this change\. The confidential path refuses/,
  "other-set":
    /^::warning .*::The confidential audit moves to v(\S+), and the approval set there is for v(\S+)\. The confidential path refuses until the set for v\1 is there\.$/,
  compared:
    /^::notice .*::Compared byte for byte: the approval set for v(\S+) equals the published one at commit ([0-9a-f]{40}) of main\.$/,
};

/** Runs the check, which must pass and say exactly this. */
export async function passesAs(world, names, how) {
  const run = await runCheck(world, how);
  assert.deepEqual(
    run.lines.map((line) => Object.keys(SAYS).find((name) => SAYS[name].test(line)) ?? line),
    names,
  );
  assert.equal(run.status, 0);
  run.values = run.lines.map((line) =>
    Object.values(SAYS)
      .find((s) => s.test(line))
      .exec(line)
      .slice(1),
  );
  return run;
}

/** Runs `use` on each item, a few at a time. */
export async function each(items, use, width = 4) {
  const left = [...items];
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (left.length > 0) await use(left.shift());
    }),
  );
}

/** A pass that reads all there is, and one that ends at the note of no line. */
export function twoPasses(world) {
  const line = { [AUDIT]: auditText(`v${V1}`) };
  const all = { ...line, [CALLER]: callerText("v8.0.0"), ...under(TAKEN_IN, world.approved) };
  return {
    whole: propose(world, { ...BASE, [AUDIT]: auditText("v7.0.0") }, all),
    noLine: propose(world, { ...BASE, [AUDIT]: "# a\n" }, { ...BASE, [AUDIT]: "# b\n" }),
  };
}
export const WHOLE = ["check", "compared"];

export function isRefused(run, label, words = ["read"]) {
  assert.equal(run.status, 1, label);
  assert.ok(words.map(refusal).includes(run.lines.at(-1)), `${label}: ${run.lines.at(-1)}`);
}
