import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { git, makeWorld } from "./repo.mjs";

const posix = { skip: process.platform === "win32" && "the checks are shell commands" };

const ADD_TEST = (expected) =>
  [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    'import { add } from "../src/add.mjs";',
    "",
    `test("adds", () => {`,
    `  assert.equal(add(1, 2), ${expected});`,
    "});",
    "",
  ].join("\n");

const FORMATTER = {
  "src/a.mjs": "export const a = 1;   \n",
  "format.mjs": [
    'import { readFileSync, writeFileSync } from "node:fs";',
    'const text = readFileSync("src/a.mjs", "utf8");',
    'writeFileSync("src/a.mjs", text.replace(/[ \\t]+$/gm, ""));',
    "",
  ].join("\n"),
  "check-format.mjs": [
    'import { readFileSync } from "node:fs";',
    'process.exit(/[ \\t]+$/m.test(readFileSync("src/a.mjs", "utf8")) ? 1 : 0);',
    "",
  ].join("\n"),
};
const OTHER = { "docs/other.md": "# other\n" };

const CHECK_FORMAT = "node check-format.mjs";
const CHECK_ADD = "node --test tests/add.test.mjs";

function commit(world, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(world.repo, path)), { recursive: true });
    writeFileSync(join(world.repo, path), text);
  }
  git(world.repo, "add", "-A");
  git(world.repo, "commit", "-q", "-m", "project");
}

// A patch is made by editing a checkout and keeping the diff, so its text is what git itself writes.
function patchOf(world, edits) {
  for (const [path, text] of Object.entries(edits)) writeFileSync(join(world.repo, path), text);
  const patch = join(dirname(world.dir), "proposed.patch");
  writeFileSync(patch, git(world.repo, "diff", "--binary", "HEAD") + "\n");
  git(world.repo, "checkout", "-q", "--", ".");
  return patch;
}

// Unrelated work the person has not committed: a tracked edit, a staged edit and an untracked file.
function dirty(world) {
  writeFileSync(join(world.repo, "docs/other.md"), "# other\nmy draft\n");
  writeFileSync(join(world.repo, "notes.txt"), "scratch\n");
  return () => {
    assert.equal(readFileSync(join(world.repo, "docs/other.md"), "utf8"), "# other\nmy draft\n");
    assert.equal(readFileSync(join(world.repo, "notes.txt"), "utf8"), "scratch\n");
  };
}

const status = (world) => git(world.repo, "status", "--porcelain");
const base = (world, mode, ...rest) =>
  world.run([mode, "--dir", world.dir, ...rest], "correct.mjs");

test(
  "a formatter correction is proposed, then applied only when asked, and never committed",
  posix,
  (t) => {
    const world = makeWorld(t);
    commit(world, { ...FORMATTER, ...OTHER });
    const head = git(world.repo, "rev-parse", "HEAD");
    const survives = dirty(world);
    const before = status(world);
    const args = ["--check", CHECK_FORMAT, "--fix-command", "node format.mjs", "--allow", "src/**"];

    const suggested = base(world, "suggest", ...args);
    assert.equal(suggested.status, 0, suggested.stderr);
    assert.equal(suggested.json.outcome, "proposed");
    assert.equal(suggested.json.applied, false);
    assert.equal(suggested.json.reproduction[0].exit, 1);
    assert.equal(suggested.json.verification[0].exit, 0);
    assert.equal(status(world), before);
    assert.match(readFileSync(join(world.repo, "src/a.mjs"), "utf8"), / {3}\n/);
    assert.ok(existsSync(join(world.dir, "proposal.patch")));

    const corrected = base(world, "correct", ...args);
    assert.equal(corrected.json.outcome, "applied");
    assert.equal(corrected.json.applied, true);
    assert.equal(readFileSync(join(world.repo, "src/a.mjs"), "utf8"), "export const a = 1;\n");
    assert.equal(git(world.repo, "rev-parse", "HEAD"), head);
    assert.equal(git(world.repo, "diff", "--cached", "--name-only"), "");
    survives();
    assert.equal(git(world.repo, "worktree", "list").split("\n").length, 1);
    assert.deepEqual(world.calls(), []);
  },
);

test("a genuine regression is fixed with an additive test", posix, (t) => {
  const world = makeWorld(t);
  commit(world, {
    ...OTHER,
    "src/add.mjs": "export const add = (a, b) => a - b;\n",
    "tests/add.test.mjs": ADD_TEST(3),
  });
  const patch = patchOf(world, {
    "src/add.mjs": "export const add = (a, b) => a + b;\n",
    "tests/add.test.mjs": `${ADD_TEST(3)}\ntest("adds negatives", () => {\n  assert.equal(add(-1, -2), -3);\n});\n`,
  });
  const survives = dirty(world);
  const result = base(
    world,
    "correct",
    "--check",
    CHECK_ADD,
    "--patch",
    patch,
    "--allow",
    "src/**",
    "--allow",
    "tests/**",
  );
  assert.equal(result.json.outcome, "applied", result.stderr);
  assert.equal(result.json.verdict, "clean");
  assert.equal(result.json.additiveTest, true);
  assert.equal(result.json.reproduction[0].exit, 1);
  assert.equal(result.json.verification[0].exit, 0);
  assert.match(readFileSync(join(world.repo, "src/add.mjs"), "utf8"), /a \+ b/);
  assert.match(readFileSync(join(world.repo, "tests/add.test.mjs"), "utf8"), /adds negatives/);
  survives();
});

test("an expectation change waits for approval of that exact patch", posix, (t) => {
  const world = makeWorld(t);
  commit(world, {
    ...OTHER,
    "src/add.mjs": "export const add = (a, b) => a + b;\n",
    "tests/add.test.mjs": ADD_TEST(4),
  });
  const patch = patchOf(world, { "tests/add.test.mjs": ADD_TEST(3) });
  const survives = dirty(world);
  const args = ["--check", CHECK_ADD, "--patch", patch, "--allow", "tests/**"];

  const waiting = base(world, "correct", ...args);
  assert.equal(waiting.json.outcome, "needs-approval");
  assert.deepEqual(
    waiting.json.findings.map((f) => f.rule),
    ["expectation-changed"],
  );
  assert.equal(waiting.json.verification[0].exit, 0);
  assert.match(readFileSync(join(world.repo, "tests/add.test.mjs"), "utf8"), /, 4\)/);

  const wrong = base(world, "correct", ...args, "--approve", "0".repeat(64));
  assert.equal(wrong.json.outcome, "needs-approval");

  const approved = base(world, "correct", ...args, "--approve", waiting.json.digest);
  assert.equal(approved.json.outcome, "applied");
  assert.match(readFileSync(join(world.repo, "tests/add.test.mjs"), "utf8"), /, 3\)/);
  survives();
});

test("approval cannot authorise a weakened assertion that makes the suite pass", posix, (t) => {
  const world = makeWorld(t);
  commit(world, {
    ...OTHER,
    "src/add.mjs": "export const add = (a, b) => a - b;\n",
    "tests/add.test.mjs": ADD_TEST(3),
  });
  const patch = patchOf(world, {
    "tests/add.test.mjs": ADD_TEST(3).replace("assert.equal(add(1, 2), 3);", "assert.ok(true);"),
  });
  const first = base(
    world,
    "suggest",
    "--check",
    CHECK_ADD,
    "--patch",
    patch,
    "--allow",
    "tests/**",
  );
  const result = base(
    world,
    "correct",
    "--check",
    CHECK_ADD,
    "--patch",
    patch,
    "--allow",
    "tests/**",
    "--approve",
    first.json.digest,
  );
  assert.equal(result.json.outcome, "rejected");
  assert.ok(result.json.findings.some((f) => f.rule === "weakened-assertion"));
  assert.deepEqual(result.json.verification, []);
  assert.match(readFileSync(join(world.repo, "tests/add.test.mjs"), "utf8"), /add\(1, 2\), 3/);
});

test("a failure that does not reproduce is reported and nothing is written", posix, (t) => {
  const world = makeWorld(t);
  commit(world, { ...FORMATTER, ...OTHER });
  writeFileSync(join(world.repo, "src/a.mjs"), "export const a = 1;\n");
  git(world.repo, "commit", "-q", "-am", "clean");
  const survives = dirty(world);
  const before = status(world);
  for (const mode of ["suggest", "correct"]) {
    const result = base(
      world,
      mode,
      "--check",
      CHECK_FORMAT,
      "--fix-command",
      "exit 7",
      "--allow",
      "src/**",
    );
    assert.equal(result.json.outcome, "unreproducible");
    assert.equal(result.json.applied, false);
    assert.equal(status(world), before);
    assert.equal(existsSync(join(world.dir, "proposal.patch")), false);
  }
  survives();
});

test(
  "the reported verification is what was observed: a patch that still fails is not applied",
  posix,
  (t) => {
    const world = makeWorld(t);
    commit(world, {
      ...OTHER,
      "src/add.mjs": "export const add = (a, b) => a - b;\n",
      "tests/add.test.mjs": ADD_TEST(3),
    });
    const patch = patchOf(world, { "src/add.mjs": "export const add = (a, b) => a * b;\n" });
    const survives = dirty(world);
    const result = base(
      world,
      "correct",
      "--check",
      CHECK_ADD,
      "--patch",
      patch,
      "--allow",
      "src/**",
    );
    assert.equal(result.json.outcome, "unverified");
    assert.equal(result.json.applied, false);
    assert.notEqual(result.json.verification[0].exit, 0);
    assert.match(readFileSync(join(world.repo, "src/add.mjs"), "utf8"), /a - b/);
    survives();
  },
);

test("a patch that touches a file with uncommitted edits is not applied", posix, (t) => {
  const world = makeWorld(t);
  commit(world, { ...FORMATTER, ...OTHER });
  writeFileSync(join(world.repo, "src/a.mjs"), "export const a = 1;   \n// mine\n");
  const result = base(
    world,
    "correct",
    "--check",
    CHECK_FORMAT,
    "--fix-command",
    "node format.mjs",
    "--allow",
    "src/**",
  );
  assert.equal(result.json.outcome, "overlaps-uncommitted-work");
  assert.deepEqual(result.json.overlap, ["src/a.mjs"]);
  assert.equal(
    readFileSync(join(world.repo, "src/a.mjs"), "utf8"),
    "export const a = 1;   \n// mine\n",
  );
  assert.match(result.json.verifiedOn, /without the uncommitted edits/);
});

test("without allowed paths a correction stays a suggestion", posix, (t) => {
  const world = makeWorld(t);
  commit(world, { ...FORMATTER, ...OTHER });
  const args = ["--check", CHECK_FORMAT, "--fix-command", "node format.mjs"];
  assert.equal(base(world, "suggest", ...args).json.outcome, "proposed");
  const result = base(world, "correct", ...args);
  assert.equal(result.json.outcome, "no-scope");
  assert.match(readFileSync(join(world.repo, "src/a.mjs"), "utf8"), / {3}\n/);
});

test("a patch outside the allowed paths, or into a workflow, is rejected", posix, (t) => {
  const world = makeWorld(t);
  commit(world, { ...FORMATTER, ".github/workflows/ci.yml": "on: push\n" });
  const patch = patchOf(world, { ".github/workflows/ci.yml": "on: pull_request\n" });
  const result = base(world, "correct", "--check", CHECK_FORMAT, "--patch", patch, "--allow", "**");
  assert.equal(result.json.outcome, "rejected");
  assert.ok(result.json.findings.some((f) => f.rule === "protected-path"));
  const narrow = base(
    world,
    "correct",
    "--check",
    CHECK_FORMAT,
    "--patch",
    patch,
    "--allow",
    "src/**",
  );
  assert.ok(narrow.json.findings.some((f) => f.rule === "out-of-scope"));
});

test("a check runs without the person's tokens and a hung check is inconclusive", posix, (t) => {
  const world = makeWorld(t);
  commit(world, { ...FORMATTER, ...OTHER });
  const withToken = world.run(
    ["suggest", "--dir", world.dir, "--check", 'test -z "$GH_TOKEN"', "--fix-command", "true"],
    "correct.mjs",
    { GH_TOKEN: "set" },
  );
  assert.equal(withToken.json.outcome, "unreproducible");
  const hung = base(
    world,
    "suggest",
    "--check",
    "node -e 'setTimeout(() => {}, 20000)'",
    "--fix-command",
    "true",
    "--timeout",
    "1",
  );
  assert.equal(hung.json.outcome, "inconclusive");
  assert.equal(hung.json.reproduction[0].timedOut, true);
});

test("a worktree left by a crashed run does not block the next run", posix, (t) => {
  const world = makeWorld(t);
  commit(world, { ...FORMATTER, ...OTHER });
  mkdirSync(world.dir, { recursive: true });
  git(world.repo, "worktree", "add", "--detach", "-q", join(world.dir, "crashed"), "HEAD");
  const args = ["--check", CHECK_FORMAT, "--fix-command", "node format.mjs", "--allow", "src/**"];
  assert.equal(base(world, "suggest", ...args).json.outcome, "proposed");
});

test("it removes only the folder it made, never one --dir already holds", posix, (t) => {
  const world = makeWorld(t);
  commit(world, { ...FORMATTER, ...OTHER });
  mkdirSync(join(world.dir, "scratch"), { recursive: true });
  writeFileSync(join(world.dir, "scratch", "mine.txt"), "keep\n");
  const args = ["--check", CHECK_FORMAT, "--fix-command", "node format.mjs", "--allow", "src/**"];
  assert.equal(base(world, "suggest", ...args).json.outcome, "proposed");
  assert.equal(readFileSync(join(world.dir, "scratch", "mine.txt"), "utf8"), "keep\n");
  assert.deepEqual(
    readdirSync(world.dir).filter((n) => n.startsWith(".fix-ci-scratch-")),
    [],
  );
});

test("verification does not see an ignored file the patch does not carry", posix, (t) => {
  const world = makeWorld(t);
  commit(world, {
    ...FORMATTER,
    ...OTHER,
    ".gitignore": "gen/\n",
    "gate.mjs":
      'import { existsSync } from "node:fs";\nprocess.exit(existsSync("gen/ok") ? 0 : 1);\n',
  });
  const result = base(
    world,
    "suggest",
    "--check",
    "node gate.mjs",
    "--fix-command",
    "mkdir -p gen && touch gen/ok && printf 'x\\n' >> src/a.mjs",
    "--allow",
    "src/**",
  );
  assert.equal(result.json.outcome, "unverified");
});

test("a patch from the previous proposal can be passed back in", posix, (t) => {
  const world = makeWorld(t);
  commit(world, { ...FORMATTER, ...OTHER });
  const args = ["--check", CHECK_FORMAT, "--allow", "src/**"];
  assert.equal(
    base(world, "suggest", ...args, "--fix-command", "node format.mjs").json.outcome,
    "proposed",
  );
  const again = base(world, "correct", ...args, "--patch", join(world.dir, "proposal.patch"));
  assert.equal(again.json.outcome, "applied");
});

test(
  "a suggestion that needs approval says so, and weakening a script the check runs needs it too",
  posix,
  (t) => {
    const world = makeWorld(t);
    commit(world, { ...FORMATTER, ...OTHER });
    const patch = patchOf(world, { "check-format.mjs": "process.exit(0);\n" });
    const args = ["--check", CHECK_FORMAT, "--patch", patch, "--allow", "**"];
    const suggested = base(world, "suggest", ...args);
    assert.equal(suggested.json.outcome, "needs-approval");
    assert.deepEqual(
      suggested.json.findings.map((f) => f.rule),
      ["check-command-change"],
    );
    assert.equal(base(world, "correct", ...args).json.outcome, "needs-approval");
    assert.equal(
      readFileSync(join(world.repo, "check-format.mjs"), "utf8").includes("readFileSync"),
      true,
    );
  },
);

test("it refuses what it cannot do safely", posix, (t) => {
  const world = makeWorld(t);
  commit(world, { ...FORMATTER, ...OTHER });
  assert.equal(base(world, "suggest", "--check", "true").status, 2);
  assert.equal(
    base(world, "suggest", "--check", "true", "--patch", "x", "--fix-command", "true").status,
    2,
  );
  assert.equal(base(world, "fix", "--check", "true", "--fix-command", "true").status, 2);
  assert.equal(base(world, "suggest", "--fix-command", "true").status, 2);
  const inside = world.run(
    ["suggest", "--dir", join(world.repo, "out"), "--check", "true", "--fix-command", "true"],
    "correct.mjs",
  );
  assert.equal(inside.status, 1);
  assert.match(inside.stderr, /inside the repository/);
  assert.deepEqual(world.calls(), []);
});

test("a later run in the same folder leaves no proposal from an earlier one", posix, (t) => {
  const world = makeWorld(t);
  commit(world, { ...FORMATTER, ...OTHER });
  const args = ["--check", CHECK_FORMAT, "--fix-command", "node format.mjs", "--allow", "src/**"];
  assert.equal(base(world, "suggest", ...args).json.outcome, "proposed");
  assert.ok(existsSync(join(world.dir, "proposal.patch")));
  writeFileSync(join(world.repo, "src/a.mjs"), "export const a = 1;\n");
  git(world.repo, "commit", "-q", "-am", "clean");
  assert.equal(base(world, "suggest", ...args).json.outcome, "unreproducible");
  assert.equal(existsSync(join(world.dir, "proposal.patch")), false);
});
