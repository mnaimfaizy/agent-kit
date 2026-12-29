// The tool's own files against its commit, for each command: an edit that `git
// status` does not notice is still seen, whichever loaded file holds it.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  TOOL_FILES,
  argsOf,
  checkRefusal,
  copyOf,
  expectPass,
  git,
  makeRelease,
  optionsOf,
  program,
  publish,
  publishedOptions,
  realTool,
  recordOptions,
  runTool,
  toolCheckout,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const unpublished = SKIP ? null : makeRelease();
const published = SKIP ? null : publish(copyOf(unpublished));

const LOADED = TOOL_FILES.filter((path) => !path.endsWith(".py"));
const SCHEMA = "scripts/release-preparation.schema.json";
const SCHEMAS = [
  SCHEMA,
  "scripts/release-explanation.schema.json",
  "scripts/release-publication.schema.json",
  "scripts/release-publication-record.schema.json",
  "scripts/cli-package-expected.schema.json",
];
const COMMANDS = {
  prepared: [unpublished, (release) => argsOf(optionsOf(release))],
  published: [published, (release) => argsOf(publishedOptions(release), "published")],
  record: [published, (release) => argsOf(recordOptions(release), "record")],
};

function checkout(command) {
  const [release, args] = COMMANDS[command];
  const own = copyOf(release);
  own.tool = toolCheckout(own.root);
  const run = (...more) => git(own.root, own.tool, ...more);
  return {
    release: own,
    tool: own.tool,
    run,
    status: () => run("status", "--porcelain"),
    refused: (path, how) =>
      checkRefusal(runTool(own, args(own), how ?? {}), `tool-unclean: ${path}`),
  };
}

// One letter of a comment or a title, so that the file still loads.
function edited(text) {
  const next = text.replace(/((?:^|\n)\/\/ |"title": ")\w/, "$1_");
  assert.notEqual(next, text);
  assert.equal(Buffer.byteLength(next), Buffer.byteLength(text));
  return next;
}

/** Edits one file in place, with the size and the time that the index holds. */
function editUnseen({ tool, run, status }, path) {
  const file = join(tool, path);
  const old = new Date("2001-01-01T00:00:00Z");
  run("config", "core.trustctime", "false");
  utimesSync(file, old, old);
  assert.equal(status(), "");
  const inode = statSync(file).ino;
  writeFileSync(file, edited(readFileSync(file, "utf8")));
  utimesSync(file, old, old);
  assert.equal(statSync(file).ino, inode);
  assert.equal(status(), "");
}

test("an edit with the file's old time, in every file a run loads", () => {
  for (const path of LOADED) {
    const own = checkout("published");
    editUnseen(own, path);
    own.refused(path);
  }
});

for (const command of Object.keys(COMMANDS)) {
  test(`${command}: an edit with a restored time, behind an attribute, or in no commit`, () => {
    const timed = checkout(command);
    editUnseen(timed, SCHEMA);
    timed.refused(SCHEMA);

    const converted = checkout(command);
    const file = join(converted.tool, SCHEMA);
    writeFileSync(join(converted.tool, ".git/info/attributes"), `${SCHEMA} text eol=crlf\n`);
    writeFileSync(file, readFileSync(file, "utf8").replaceAll("\n", "\r\n"));
    converted.run("add", SCHEMA);
    assert.equal(converted.status(), "");
    converted.refused(SCHEMA);

    const ignored = checkout(command);
    ignored.run("rm", "-q", "--cached", SCHEMA);
    ignored.run("commit", "-q", "-m", "without the schema");
    writeFileSync(join(ignored.tool, ".git/info/exclude"), `${SCHEMA}\n`);
    assert.equal(ignored.status(), "");
    ignored.refused(SCHEMA);
  });
}

for (const command of Object.keys(COMMANDS)) {
  test(`${command}: a schema that is no JSON, or absent`, () => {
    const own = checkout(command);
    for (const path of SCHEMAS) {
      const file = join(own.tool, path);
      writeFileSync(file, "xyz");
      own.refused(path);
      rmSync(file);
      own.refused(path);
      own.run("checkout", "-q", "--", path);
    }
  });
}

/** A git that first runs one command of its own in the tool's checkout. */
function gitAfter({ release, tool }, command) {
  const folder = join(release.root, "programs");
  mkdirSync(folder);
  const real = realTool("git");
  const done = join(folder, "done");
  program(
    join(folder, "git"),
    `if [ ! -e '${done}' ]; then : > '${done}'\n` +
      `'${real}' -C '${tool}' ${command}; fi\nexec '${real}' "$@"`,
  );
  return { path: `${folder}:${process.env.PATH}` };
}

test("a schema that is absent as the run starts, and back before git looks", () => {
  const own = checkout("published");
  rmSync(join(own.tool, SCHEMA));
  own.refused(SCHEMA, gitAfter(own, `checkout -q -- ${SCHEMA}`));
  assert.equal(own.status(), "");
});

test("a checkout that moves to another commit after the run has started", () => {
  const own = checkout("published");
  const { tool, run } = own;
  const file = join(tool, SCHEMA);
  const first = run("rev-parse", "HEAD");
  writeFileSync(file, edited(readFileSync(file, "utf8")));
  run("commit", "-q", "-a", "-m", "edited");
  const second = run("rev-parse", "HEAD");
  run("reset", "-q", "--hard", first);

  own.refused(SCHEMA, gitAfter(own, `reset -q --hard ${second}`));
  assert.equal(run("rev-parse", "HEAD"), second);
});

test("a clean checkout with a changed time alone passes", () => {
  const { release, tool } = checkout("prepared");
  const later = new Date(Date.now() + 60_000);
  for (const path of TOOL_FILES) utimesSync(join(tool, path), later, later);
  expectPass(release);
});
