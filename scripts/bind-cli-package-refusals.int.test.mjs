// Every reason `run` gives from step 1 to step 7 except rule 4's, which
// bind-cli-package-consumer.int.test.mjs holds, and a platform other than
// Linux for each command. Each test checks the exit, the reason, the record,
// and that the CLI never started.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test as nodeTest } from "node:test";

import {
  CREDENTIAL,
  SKIP,
  bind,
  checkout,
  consumer,
  discardArgs,
  expectEarlyRefusal,
  expectRefused,
  freshPath,
  prepareArgs,
  release,
  runArgs,
  store,
  suiteRoot,
} from "./bind-cli-package-fixtures.mjs";
import { realTool, releaseOf, writeExpected } from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

let root;
let remove;
let co;
let rel;
let at;
let target;

before(() => {
  if (SKIP) return;
  ({ root, remove } = suiteRoot("bcp-refusals-"));
  co = checkout(root);
  rel = release(root, co.at);
  at = store(root);
  const run = bind(co.script, prepareArgs(rel, at));
  assert.equal(run.status, 0, run.stderr);
  target = consumer(root);
});

after(() => remove?.());

const options = (extra = {}) => ({
  release: rel,
  verifierCommit: co.commit,
  store: at,
  consumer: target,
  record: freshPath(root, "record.json"),
  ...extra,
});

// Runs with `extra` options and `edit` applied to the argument list, and
// checks a refusal of step 1.
function early(reason, { extra, edit = (a) => a, ...run } = {}) {
  const o = options(extra);
  const note = freshPath(root, "note.json");
  const result = bind(co.script, edit(runArgs(o, ["note", note])), run);
  expectEarlyRefusal(result, reason, { record: o.record, note });
  assert.ok(!result.stderr.includes(CREDENTIAL));
}

function refused(reason, { extra, ...run } = {}) {
  const o = options(extra);
  const note = freshPath(root, "note.json");
  return expectRefused(bind(co.script, runArgs(o, ["note", note]), run), reason, {
    record: o.record,
    note,
  });
}

const replace = (name, value) => (args) => {
  const i = args.indexOf(`--${name}`);
  return [...args.slice(0, i + 1), value, ...args.slice(i + 2)];
};
const without = (name) => (args) => {
  const i = args.indexOf(`--${name}`);
  return [...args.slice(0, i), ...args.slice(i + 2)];
};

test("step 1: commands, options and their forms refuse usage and write no record", () => {
  early("usage", { edit: (a) => ["start", ...a.slice(1)] });
  early("usage", { edit: (a) => [a[0], "--prefix", "/x", ...a.slice(1)] });
  early("usage", { edit: without("record") });
  early("usage", { edit: (a) => [a[0], "--use", "qualification", ...a.slice(1)] });
  early("usage", { edit: replace("store", "") });
  early("usage", { edit: (a) => a.filter((x) => x !== "--") });
  early("usage", { edit: replace("use", "ordinary") });
  for (const bad of ["abc", "A".repeat(40), "a".repeat(39), "a".repeat(41)]) {
    early("usage", { edit: replace("consumer-commit", bad) });
    early("usage", { edit: replace("verifier-commit", bad) });
  }
  early("usage", { edit: replace("expected-sha256", "../x") });
  early("usage", { edit: replace("expected-sha256", rel.digest.toUpperCase()) });
  for (const name of ["store", "consumer", "record"]) {
    early("usage", { edit: replace(name, "relative/path") });
  }
  const prepareUsage = bind(co.script, [...prepareArgs(rel, at), "--"]);
  expectEarlyRefusal(prepareUsage, "usage");
});

test("step 1: NODE_OPTIONS set, even empty, refuses environment and writes no record", () => {
  early("environment", { env: { NODE_OPTIONS: "--no-warnings" } });
  early("environment", { env: { NODE_OPTIONS: "" } });
});

test("step 1: a record that exists, has no folder or lies in a working tree refuses usage", () => {
  const taken = freshPath(root, "record.json");
  writeFileSync(taken, "kept");
  const note = freshPath(root, "note.json");
  const kept = bind(co.script, runArgs(options({ record: taken }), ["note", note]));
  expectEarlyRefusal(kept, "usage", { note });
  assert.equal(readFileSync(taken, "utf8"), "kept");
  early("usage", { extra: { record: join(root, "no-such-folder", "record.json") } });
  early("usage", { extra: { record: join(co.at, "record.json") } });
  const linked = join(root, "linked-into-checkout");
  symlinkSync(co.at, linked);
  early("usage", { extra: { record: join(linked, "record.json") } });
});

test("a record is created with mode 0600", () => {
  const o = options();
  const run = bind(co.script, runArgs(o, ["note", freshPath(root, "note.json")]));
  assert.equal(run.status, 0, run.stderr);
  assert.equal(statSync(o.record).mode & 0o777, 0o600);
});

test("a platform other than Linux refuses usage for each command, before it creates anything", () => {
  const nodeArgs = [
    "--import",
    "data:text/javascript,Object.defineProperty(process,'platform',{value:'darwin'})",
  ];
  const empty = store(root);
  expectEarlyRefusal(bind(co.script, prepareArgs(rel, empty), { nodeArgs }), "usage");
  assert.deepEqual(readdirSync(empty), []);
  early("usage", { nodeArgs });
  expectEarlyRefusal(bind(co.script, discardArgs(rel, at), { nodeArgs }), "usage");
  assert.ok(existsSync(join(at, rel.digest)));
});

test("step 2: an absent store or location refuses location-missing", () => {
  refused("location-missing", { extra: { store: join(root, "no-such-store") } });
  refused("location-missing", { extra: { store: store(root) } });
  const file = store(root);
  writeFileSync(join(file, rel.digest), "");
  refused("location-missing", { extra: { store: file } });
  const notFolder = freshPath(root, "store-file");
  writeFileSync(notFolder, "");
  refused("location-missing", { extra: { store: notFolder } });
});

test("step 2: a store or a location that is a link, or a link above the store, refuses location-link", () => {
  const linkStore = join(root, "store-link");
  symlinkSync(at, linkStore);
  refused("location-link", { extra: { store: linkStore } });
  const above = join(root, "above-link");
  symlinkSync(dirname(at), above);
  refused("location-link", { extra: { store: join(above, at.split("/").pop()) } });
  const linkLocation = store(root);
  symlinkSync(join(at, rel.digest), join(linkLocation, rel.digest));
  refused("location-link", { extra: { store: linkLocation } });
});

test("step 2: a store others can write refuses prefix-permissions", (t) => {
  t.after(() => chmodSync(at, 0o700));
  for (const mode of [0o770, 0o707]) {
    chmodSync(at, mode);
    refused("prefix-permissions");
  }
});

test("step 3: a verifier refusal passes through unchanged", () => {
  const empty = store(root);
  mkdirSync(join(empty, rel.digest), { mode: 0o700 });
  refused("installed-content-differs", { extra: { store: empty } });
});

test("step 3: an error of check that is not a refusal gives check-error", (t) => {
  if (process.getuid() === 0) return t.skip("root reads any folder");
  const own = store(root);
  assert.equal(bind(co.script, prepareArgs(rel, own)).status, 0);
  const src = join(own, rel.digest, "lib/node_modules/fixture-cli/src");
  t.after(() => chmodSync(src, 0o755));
  chmodSync(src, 0o000);
  const value = refused("check-error", { extra: { store: own } });
  assert.equal(value.before, null);
});

test("step 4: an expected file changed after the check refuses expected-identity", () => {
  // The verifier reads its own commit after the expected file, so a git that
  // rewrites the file runs between the check's read and step 4's.
  const copy = writeExpected(root, rel.release);
  const fake = join(root, "rewriting-git");
  mkdirSync(fake);
  writeFileSync(
    join(fake, "git"),
    `#!/bin/sh\nprintf ' ' >> '${copy.expected}'\nexec '${realTool("git")}' "$@"\n`,
    { mode: 0o755 },
  );
  const value = refused("expected-identity", {
    extra: { release: { ...rel, ...copy } },
    bin: fake,
  });
  assert.notEqual(value.before, null);
});

test("step 4: no verifier commit, a self-verifying one and another one refuse", () => {
  const tools = join(root, "no-git");
  mkdirSync(tools);
  symlinkSync(process.execPath, join(tools, "node"));
  symlinkSync(realpathSync(realTool("npm")), join(tools, "npm"));
  const unknown = refused("verifier-unknown", { path: tools });
  assert.equal(unknown.before.verifier.commit, null);
  assert.equal(unknown.tag, rel.release.tag);

  const selfRelease = releaseOf(rel.manifest, (r) => ({
    ...r,
    repository: { ...r.repository, commit: co.commit },
  }));
  const self = { ...rel, ...writeExpected(root, selfRelease) };
  assert.equal(bind(co.script, prepareArgs(self, at)).status, 0);
  refused("self-verification", { extra: { release: self } });

  refused("verifier-not-approved", { extra: { verifierCommit: "f".repeat(40) } });
});

test("step 5: a Candidate manifest refuses kind-not-supported", () => {
  const candidate = { ...rel, expected: rel.candidate.expected, digest: rel.candidate.digest };
  assert.equal(bind(co.script, prepareArgs(candidate, at)).status, 0);
  const value = refused("kind-not-supported", { extra: { release: candidate } });
  assert.equal(value.tag, null);
  assert.equal(value.before.kind, "candidate");
});

test("step 7: a package with no agent-kit command refuses start-failed", () => {
  const other = release(root, co.at, { bin: "fixture" });
  assert.equal(bind(co.script, prepareArgs(other, at)).status, 0);
  const value = refused("start-failed", { extra: { release: other } });
  assert.equal(value.before.commands[0].name, "fixture");
});
