// `run` on a fixture release: the record of a run that passes, the CLI's
// status and signal, what git and the PATH tools receive, a change found after
// use, a killed run, and signals sent to the process group or to `run` alone.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { after, before, test as nodeTest } from "node:test";

import {
  CREDENTIAL,
  KIT_FILES,
  SKIP,
  bind,
  blockingTool,
  caller,
  checkout,
  consumer,
  discardArgs,
  expectRefused,
  freshPath,
  leftovers,
  prepareArgs,
  readRecord,
  release,
  runArgs,
  startBind,
  store,
  suiteRoot,
  until,
} from "./bind-cli-package-fixtures.mjs";
import { serialise } from "./candidate-manifest.mjs";
import { fakeTool, realTool, recorded } from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

let root;
let remove;
let co;
let rel;
let pinned;
let unpinned;

before(() => {
  if (SKIP) return;
  ({ root, remove } = suiteRoot("bcp-run-"));
  co = checkout(root);
  rel = release(root, co.at);
  pinned = consumer(root, { ...KIT_FILES, ".github/workflows/agent.yml": caller(rel.release.tag) });
  unpinned = consumer(root);
});

after(() => remove?.());

// A store with the release prepared in it, for a test that changes it.
function prepared() {
  const at = store(root);
  const run = bind(co.script, prepareArgs(rel, at));
  assert.equal(run.status, 0, run.stderr);
  return at;
}

let shared;
const sharedStore = () => (shared ??= prepared());

const options = (extra = {}) => ({
  release: rel,
  verifierCommit: co.commit,
  store: sharedStore(),
  consumer: unpinned,
  record: freshPath(root, "record.json"),
  ...extra,
});

const RECORD_KEYS = [
  "after",
  "before",
  "consumer_commit",
  "outcome",
  "signal",
  "status",
  "tag",
  "use",
  "version",
];

test("prepare then run writes ran, before equal to after, with Callers and without", () => {
  for (const [target, use] of [
    [pinned, "qualification"],
    [unpinned, "qualification"],
    [unpinned, "recovery"],
  ]) {
    const o = options({ consumer: target, use });
    const note = freshPath(root, "note.json");
    const run = bind(co.script, runArgs(o, ["note", note]));
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, "fixture cli ran\n");
    assert.equal(run.stderr, "");
    const text = readFileSync(o.record, "utf8");
    const value = JSON.parse(text);
    assert.deepEqual(Object.keys(value).sort(), RECORD_KEYS);
    assert.equal(value.version, 1);
    assert.equal(value.use, use);
    assert.equal(value.outcome, "ran");
    assert.equal(value.status, 0);
    assert.equal(value.signal, null);
    assert.equal(value.consumer_commit, target.commit);
    assert.equal(value.tag, rel.release.tag);
    assert.deepEqual(value.after, value.before);
    assert.equal(value.before.expected_sha256, rel.digest);
    assert.equal(value.before.verifier.commit, co.commit);
    assert.ok(!text.includes(CREDENTIAL));
    assert.ok(!text.includes(note), "an argument after -- is in the record");
    const seen = JSON.parse(readFileSync(note, "utf8"));
    assert.equal(seen.credential, CREDENTIAL);
    assert.equal(seen.cwd, realpathSync(target.path));
    assert.deepEqual(seen.args, ["note", note]);
  }
});

test("the CLI's status passes through, and a signal gives 128 plus its number", () => {
  const o = options();
  const run = bind(co.script, runArgs(o, ["note", freshPath(root, "note.json"), "3"]));
  assert.equal(run.status, 3, run.stderr);
  assert.equal(readRecord(o.record).status, 3);
  assert.equal(readRecord(o.record).outcome, "ran");
  const s = options();
  const killed = bind(co.script, runArgs(s, ["signal-self", "SIGTERM"]));
  assert.equal(killed.status, 143, killed.stderr);
  const value = readRecord(s.record);
  assert.equal(value.outcome, "ran");
  assert.equal(value.status, null);
  assert.equal(value.signal, "SIGTERM");
});

test("git receives PATH and HOME alone, and fake agent-kit, npx and npm never run", () => {
  const log = join(root, "tool-log");
  const bins = [
    fakeTool(root, "git", { record: log, then: realTool("git") }),
    fakeTool(root, "agent-kit", { record: log }),
    fakeTool(root, "npx", { record: log }),
    fakeTool(root, "npm", { record: log }),
  ];
  const o = options({ consumer: pinned });
  const note = freshPath(root, "note.json");
  const run = bind(co.script, runArgs(o, ["note", note]), {
    path: `${bins.join(":")}:${process.env.PATH}`,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readRecord(o.record).outcome, "ran");
  for (const name of ["agent-kit", "npx", "npm"]) assert.deepEqual(recorded(log, name), [], name);
  const gits = recorded(log, "git");
  for (const read of ["ls-tree", "cat-file", "status"]) {
    assert.ok(
      gits.some((g) => g.args.includes(read)),
      read,
    );
  }
  for (const g of gits) {
    assert.deepEqual(Object.keys(g.env).sort(), ["HOME", "PATH"]);
    assert.deepEqual(g.home, []);
    assert.equal(g.args[0], "-c");
    assert.equal(g.args[1], "core.fsmonitor=false");
    assert.ok(!JSON.stringify(g).includes(CREDENTIAL));
  }
  // The script's own reads, apart from the verifier's: no replace ref applies.
  const own = gits.filter((g) => g.args.includes("--literal-pathspecs"));
  assert.ok(own.length > 0);
  for (const g of own) assert.equal(g.args[2], "--no-replace-objects", g.args.join(" "));
  assert.equal(JSON.parse(readFileSync(note, "utf8")).credential, CREDENTIAL);
});

test("a record write that comes out short stops run, and what it wrote does not parse", () => {
  // A file-size limit between the sizes of the `started` record and the
  // final one lets the first write through whole and cuts the last one.
  const sample = options();
  assert.equal(bind(co.script, runArgs(sample, ["note", freshPath(root, "note.json")])).status, 0);
  const final = readFileSync(sample.record);
  const value = JSON.parse(final.toString("utf8"));
  const started = serialise({ ...value, outcome: "started", after: null, status: null });
  const kib = Math.ceil((started.length + 1) / 1024);
  assert.ok(
    started.length < kib * 1024 && kib * 1024 < final.length,
    `${started.length} ${final.length}`,
  );
  const o = options();
  const args = runArgs(o, ["note", freshPath(root, "note.json")]);
  const run = spawnSync(
    "bash",
    ["-c", `ulimit -f ${kib} && exec "$0" "$@"`, process.execPath, co.script, ...args],
    { env: { PATH: process.env.PATH }, cwd: root, encoding: "utf8" },
  );
  assert.notEqual(run.status, 0, run.stderr);
  assert.match(run.stderr, /record: short write/);
  const left = readFileSync(o.record);
  assert.equal(left.length, kib * 1024);
  assert.throws(() => JSON.parse(left.toString("utf8")));
});

test("a different node first on PATH refuses tool-identity before the start", () => {
  const fake = fakeTool(root, "node", { record: join(root, "node-log") });
  const o = options();
  const note = freshPath(root, "note.json");
  const run = bind(co.script, runArgs(o, ["note", note]), { bin: fake });
  expectRefused(run, "tool-identity", { record: o.record, note });
  assert.equal(readRecord(o.record).before, null);
});

test("a file changed in the location while the CLI runs gives changed-after-use", () => {
  const o = options({ store: prepared() });
  const run = bind(co.script, runArgs(o, ["tamper"]));
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /^changed-after-use: /m);
  const value = readRecord(o.record);
  assert.equal(value.outcome, "changed-after-use");
  assert.equal(value.status, 0);
  assert.notEqual(value.before, null);
  assert.equal(value.after, null);
  assert.ok(!("reason" in value));
});

test("a result line that differs after the run gives changed-after-use with that line", (t) => {
  const marker = join(co.at, "untracked.txt");
  t.after(() => rmSync(marker, { force: true }));
  const o = options();
  const code = `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x")`;
  const run = bind(co.script, runArgs(o, ["node", "-e", code]));
  assert.equal(run.status, 1, run.stderr);
  const value = readRecord(o.record);
  assert.equal(value.outcome, "changed-after-use");
  assert.equal(value.before.verifier.commit, co.commit);
  assert.equal(value.after.verifier.commit, null);
});

test("discard during a run gives changed-after-use, and a later run location-missing", () => {
  const at = prepared();
  const o = options({ store: at });
  const run = bind(co.script, runArgs(o, ["node", co.script, ...discardArgs(rel, at)]));
  assert.equal(run.status, 1, run.stderr);
  assert.equal(readRecord(o.record).outcome, "changed-after-use");
  assert.equal(readRecord(o.record).after, null);
  assert.ok(!existsSync(join(at, rel.digest)));
  const later = options({ store: at });
  const note = freshPath(root, "note.json");
  expectRefused(bind(co.script, runArgs(later, ["note", note])), "location-missing", {
    record: later.record,
    note,
  });
});

test("a run killed before the start leaves an empty record, one killed after it started", async () => {
  const ready = freshPath(root, "git-ready");
  const o = options();
  const blocked = startBind(co.script, runArgs(o, ["note", freshPath(root, "note.json")]), {
    bin: blockingTool(root, "git", ready),
  });
  await until(ready);
  process.kill(-blocked.child.pid, "SIGKILL");
  await blocked.exited;
  assert.equal(readRecord(o.record), "");
  for (const name of leftovers(blocked.child.pid)) {
    rmSync(join("/tmp", name), { recursive: true, force: true });
  }

  const held = freshPath(root, "cli-ready");
  const s = options();
  const started = startBind(co.script, runArgs(s, ["hold", held]));
  await until(held);
  process.kill(-started.child.pid, "SIGKILL");
  await started.exited;
  const value = readRecord(s.record);
  assert.equal(value.outcome, "started");
  assert.notEqual(value.before, null);
  assert.equal(value.after, null);
  assert.equal(value.status, null);
  assert.deepEqual(leftovers(started.child.pid), []);
});

test("SIGINT to the process group reaches the CLI once, and run then writes ran", async () => {
  const ready = freshPath(root, "ready");
  const log = freshPath(root, "signals");
  const o = options();
  const started = startBind(co.script, runArgs(o, ["on-sigint", ready, log]));
  await until(ready);
  process.kill(-started.child.pid, "SIGINT");
  const ended = await started.exited;
  assert.equal(ended.status, 130, ended.stderr);
  assert.equal(readFileSync(log, "utf8"), "SIGINT\n");
  const value = readRecord(o.record);
  assert.equal(value.outcome, "ran");
  assert.equal(value.status, 130);
  assert.deepEqual(value.after, value.before);
});

test("SIGINT and SIGTERM to run alone do not stop it or the CLI", async () => {
  const ready = freshPath(root, "ready");
  const go = freshPath(root, "go");
  const o = options();
  const started = startBind(co.script, runArgs(o, ["until", ready, go]));
  await until(ready);
  process.kill(started.child.pid, "SIGTERM");
  process.kill(started.child.pid, "SIGINT");
  symlinkSync("/dev/null", go);
  const ended = await started.exited;
  assert.equal(ended.status, 0, ended.stderr);
  assert.equal(ended.signal, null);
  assert.equal(readRecord(o.record).outcome, "ran");
  assert.deepEqual(readdirSync(join(o.store, rel.digest)).sort(), ["bin", "lib"]);
});
