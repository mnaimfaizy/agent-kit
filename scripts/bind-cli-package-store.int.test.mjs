// `prepare` and `discard`: the folder each makes or removes, and never one it
// did not make or a link's target; two `prepare` at once; and a `prepare`
// killed part way, whose location the content decides.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test as nodeTest } from "node:test";

import {
  SKIP,
  bind,
  blockingTool,
  checkout,
  consumer,
  discardArgs,
  expectEarlyRefusal,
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
import { listing, realTool } from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

let root;
let remove;
let co;
let rel;
let target;

before(() => {
  if (SKIP) return;
  ({ root, remove } = suiteRoot("bcp-store-"));
  co = checkout(root);
  rel = release(root, co.at);
  target = consumer(root);
});

after(() => remove?.());

function runOn(at) {
  const o = {
    release: rel,
    verifierCommit: co.commit,
    store: at,
    consumer: target,
    record: freshPath(root, "record.json"),
  };
  const note = freshPath(root, "note.json");
  return { run: bind(co.script, runArgs(o, ["note", note])), record: o.record, note };
}

// A store holding a sibling folder and a file, which no command may touch.
function storeWithNeighbours() {
  const at = store(root);
  mkdirSync(join(at, "neighbour"));
  writeFileSync(join(at, "neighbour", "kept.txt"), "kept\n");
  return at;
}

test("prepare makes one folder of mode 0700 named by the digest and prints the check's line", () => {
  const at = storeWithNeighbours();
  const run = bind(co.script, prepareArgs(rel, at));
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(readdirSync(at).sort(), [rel.digest, "neighbour"]);
  assert.equal(lstatSync(join(at, rel.digest)).mode & 0o7777, 0o700);
  const line = JSON.parse(run.stdout);
  assert.equal(line.prefix, join(at, rel.digest));
  const { run: used, record } = runOn(at);
  assert.equal(used.status, 0, used.stderr);
  assert.deepEqual(readRecord(record).before, line);
});

test("prepare on an existing location refuses location-exists and changes nothing", () => {
  const at = store(root);
  assert.equal(bind(co.script, prepareArgs(rel, at)).status, 0);
  const before = listing(at);
  expectEarlyRefusal(bind(co.script, prepareArgs(rel, at)), "location-exists");
  assert.deepEqual(listing(at), before);

  const elsewhere = store(root);
  writeFileSync(join(elsewhere, "target.txt"), "kept\n");
  const linked = store(root);
  symlinkSync(elsewhere, join(linked, rel.digest));
  expectEarlyRefusal(bind(co.script, prepareArgs(rel, linked)), "location-exists");
  assert.ok(lstatSync(join(linked, rel.digest)).isSymbolicLink());
  assert.deepEqual(readdirSync(elsewhere), ["target.txt"]);
});

test("a refused install removes the folder prepare made, and only it", () => {
  const at = storeWithNeighbours();
  const otherArchive = freshPath(root, "other.tgz");
  writeFileSync(otherArchive, "not the archive");
  const run = bind(co.script, prepareArgs({ ...rel, archive: otherArchive }, at));
  expectEarlyRefusal(run, "archive-digest");
  assert.deepEqual(readdirSync(at), ["neighbour"]);
  assert.deepEqual(readdirSync(join(at, "neighbour")), ["kept.txt"]);
});

// An npm that, inside the install, moves the location aside and puts a
// folder or a link of its own at its name, then fails.
function swappingNpm(kind, outside) {
  const top = join(root, `swap-npm-${kind}`);
  mkdirSync(join(top, "bin"), { recursive: true });
  writeFileSync(join(top, "package.json"), '{"name":"npm","version":"0.0.0-fake"}');
  const put =
    kind === "link"
      ? `fs.symlinkSync(${JSON.stringify(outside)}, p);`
      : 'fs.mkdirSync(p); fs.writeFileSync(`${p}/theirs`, "");';
  writeFileSync(
    join(top, "bin", "npm"),
    `#!${process.execPath}\nconst fs = require("node:fs");\nconst a = process.argv.slice(2);\nconst p = a[a.indexOf("--prefix") + 1];\nfs.renameSync(p, \`\${p}.moved\`);\n${put}\nprocess.exit(1);\n`,
    { mode: 0o755 },
  );
  return join(top, "bin");
}

test("a refused install never removes a folder or link that took the location's name", () => {
  const outside = store(root);
  writeFileSync(join(outside, "kept.txt"), "kept\n");
  for (const kind of ["folder", "link"]) {
    const at = store(root);
    const run = bind(co.script, prepareArgs(rel, at), { bin: swappingNpm(kind, outside) });
    expectEarlyRefusal(run, "install-failed");
    const location = join(at, rel.digest);
    assert.deepEqual(readdirSync(at).sort(), [rel.digest, `${rel.digest}.moved`]);
    if (kind === "link") assert.ok(lstatSync(location).isSymbolicLink());
    else assert.deepEqual(readdirSync(location), ["theirs"]);
  }
  assert.deepEqual(readdirSync(outside), ["kept.txt"]);
});

test("prepare refuses a store that is a link, under a link, absent, in a working tree or open to others", () => {
  const real = store(root);
  const linked = join(root, "store-link");
  symlinkSync(real, linked);
  expectEarlyRefusal(bind(co.script, prepareArgs(rel, linked)), "location-link");
  const above = join(root, "above-link");
  symlinkSync(dirname(real), above);
  expectEarlyRefusal(
    bind(co.script, prepareArgs(rel, join(above, real.split("/").pop()))),
    "location-link",
  );
  expectEarlyRefusal(bind(co.script, prepareArgs(rel, join(root, "absent"))), "usage");
  // An empty folder is not in git status, so the checkout stays clean.
  const inTree = join(co.at, "store-here");
  mkdirSync(inTree, { mode: 0o700 });
  expectEarlyRefusal(bind(co.script, prepareArgs(rel, inTree)), "usage");
  assert.deepEqual(readdirSync(inTree), []);
  rmSync(inTree, { recursive: true });
  const open = store(root);
  chmodSync(open, 0o770);
  expectEarlyRefusal(bind(co.script, prepareArgs(rel, open)), "prefix-permissions");
  for (const at of [real, open]) assert.deepEqual(readdirSync(at), []);
});

test("two prepare at once leave the winner's folder, and the loser removes nothing", async () => {
  const at = store(root);
  const runs = [
    startBind(co.script, prepareArgs(rel, at)),
    startBind(co.script, prepareArgs(rel, at)),
  ];
  const ended = await Promise.all(runs.map((r) => r.exited));
  const won = ended.filter((e) => e.status === 0);
  const lost = ended.filter((e) => e.status !== 0);
  assert.equal(won.length, 1, ended.map((e) => e.stderr).join(""));
  assert.equal(lost.length, 1);
  assert.match(lost[0].stderr, /^refused: location-exists: /);
  assert.deepEqual(readdirSync(at), [rel.digest]);
  const { run, record } = runOn(at);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(readRecord(record).before, JSON.parse(won[0].stdout));
});

test("a prepare killed part way: the content decides, never how it ended", async (t) => {
  const pids = [];
  t.after(() => {
    for (const pid of pids) {
      for (const name of leftovers(pid))
        rmSync(join("/tmp", name), { recursive: true, force: true });
    }
  });
  const kill = async (then) => {
    const at = store(root);
    const ready = freshPath(root, "npm-ready");
    const started = startBind(co.script, prepareArgs(rel, at), {
      bin: blockingTool(root, "npm", ready, { then }),
    });
    pids.push(started.child.pid);
    await until(ready);
    process.kill(-started.child.pid, "SIGKILL");
    await started.exited;
    return at;
  };

  const before = await kill(undefined);
  assert.deepEqual(readdirSync(join(before, rel.digest)), []);
  const early = runOn(before);
  expectRefused(early.run, "installed-content-differs", early);
  expectEarlyRefusal(bind(co.script, prepareArgs(rel, before)), "location-exists");
  assert.equal(bind(co.script, discardArgs(rel, before)).status, 0);
  assert.equal(bind(co.script, prepareArgs(rel, before)).status, 0);
  assert.equal(runOn(before).run.status, 0);

  const complete = await kill(realTool("npm"));
  const late = runOn(complete);
  assert.equal(late.run.status, 0, late.run.stderr);
  assert.equal(readRecord(late.record).outcome, "ran");
});

test("discard removes only <store>/<digest>, and a link inside it, never its target", () => {
  const at = storeWithNeighbours();
  assert.equal(bind(co.script, prepareArgs(rel, at)).status, 0);
  const outside = store(root);
  writeFileSync(join(outside, "kept.txt"), "kept\n");
  symlinkSync(outside, join(at, rel.digest, "lib", "outside"));
  const run = bind(co.script, discardArgs(rel, at));
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "");
  assert.deepEqual(readdirSync(at), ["neighbour"]);
  assert.deepEqual(readdirSync(join(at, "neighbour")), ["kept.txt"]);
  assert.deepEqual(readdirSync(outside), ["kept.txt"]);
});

test("discard refuses a location or a store that is a link, and an absent location", () => {
  const real = store(root);
  assert.equal(bind(co.script, prepareArgs(rel, real)).status, 0);
  const linkedLocation = store(root);
  symlinkSync(join(real, rel.digest), join(linkedLocation, rel.digest));
  expectEarlyRefusal(bind(co.script, discardArgs(rel, linkedLocation)), "location-link");
  const linkedStore = join(root, "discard-store-link");
  symlinkSync(real, linkedStore);
  expectEarlyRefusal(bind(co.script, discardArgs(rel, linkedStore)), "location-link");
  assert.deepEqual(readdirSync(join(real, rel.digest)).sort(), ["bin", "lib"]);
  expectEarlyRefusal(bind(co.script, discardArgs(rel, store(root))), "location-missing");
  const file = store(root);
  writeFileSync(join(file, rel.digest), "");
  expectEarlyRefusal(bind(co.script, discardArgs(rel, file)), "location-missing");
  assert.ok(existsSync(join(file, rel.digest)));
});
