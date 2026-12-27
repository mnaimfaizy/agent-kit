// The Checkpoint folder: revisions linked once under exclusive names, a
// killed write and a gap never read, a damaged revision refused, and each
// folder rule refused at the publisher's step 10. Integration: it writes real
// files in a small temporary folder and starts two Node processes.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { checkpointKey, deliveryPublisher } from "../cli/src/security/audit-delivery.mjs";
import {
  PUBLISH_OPTIONS,
  checkpointFolderSafe,
  checkpointStore,
  createPublisher,
} from "../cli/src/security/publisher.mjs";
import { FACTS, SUBJECT, executionOf, fakeDestination, fakeTime } from "./audit-delivery-fakes.mjs";
import { fakeApi } from "./confidential-destination-fakes.mjs";
import {
  PREVIEW,
  START,
  argvOf,
  assertOneLine,
  capture,
  fetchOver,
  recordingEnv,
  workspace,
} from "./confidential-publisher-fakes.mjs";

const KEY = checkpointKey("a".repeat(64));
const MODULE = fileURLToPath(new URL("../cli/src/security/publisher.mjs", import.meta.url));

function folder(t) {
  const root = mkdtempSync(join(tmpdir(), "confidential-checkpoints-"));
  chmodSync(root, 0o700);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const value = (revision, extra = {}) => ({ version: 1, revision, ...extra });
const files = (root) => readdirSync(join(root, KEY)).sort();
const mode = (path) => lstatSync(path).mode & 0o777;

test("a put wins only by creating revision expect + 1, and get reads the highest", async (t) => {
  const root = folder(t);
  const store = checkpointStore(root);
  assert.equal(await store.get(KEY), undefined);
  assert.equal(await store.put(KEY, value(1), { expect: null }), true);
  assert.equal(await store.put(KEY, value(1), { expect: null }), false);
  assert.equal(await store.put(KEY, value(2), { expect: 1 }), true);
  assert.equal(await store.put(KEY, value(2), { expect: 1 }), false);
  assert.equal(
    await store.put(KEY, value(4), { expect: 3 }),
    false,
    "the file of expect is missing",
  );
  assert.deepEqual(await store.get(KEY), value(2));
  assert.deepEqual(files(root), ["1.json", "2.json"]);
  assert.equal(mode(join(root, KEY)), 0o700);
  for (const name of files(root)) assert.equal(mode(join(root, KEY, name)), 0o600);
});

test("a value whose revision is not expect + 1, a bad key and a bad expect throw", async (t) => {
  const root = folder(t);
  const store = checkpointStore(root);
  await assert.rejects(store.put(KEY, value(2), { expect: null }));
  await store.put(KEY, value(1), { expect: null });
  await assert.rejects(store.put(KEY, value(3), { expect: 1 }));
  await assert.rejects(store.put(KEY, value(1), { expect: 0 }));
  for (const key of ["../x", "audit-delivery-x", `${KEY}/..`, ""]) {
    await assert.rejects(store.put(key, value(1), { expect: null }));
    await assert.rejects(store.get(key));
  }
  assert.deepEqual(readdirSync(root), [KEY]);
});

test("two concurrent puts on one revision, in two processes, give one true", async (t) => {
  const root = folder(t);
  await checkpointStore(root).put(KEY, value(1), { expect: null });
  const script = `
    const { checkpointStore } = await import(${JSON.stringify(MODULE)});
    const store = checkpointStore(${JSON.stringify(root)});
    const won = [];
    for (let n = 1; n < 40; n++) won.push(await store.put(${JSON.stringify(KEY)}, { version: 1, revision: n + 1, who: process.pid }, { expect: n }).catch(() => "threw"));
    process.stdout.write(JSON.stringify(won));
  `;
  const child = () =>
    new Promise((resolve) => {
      const c = spawn(process.execPath, ["--input-type=module", "-e", script], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      c.on("close", () => resolve(JSON.parse(out)));
    });
  const [a, b] = await Promise.all([child(), child()]);
  for (let i = 0; i < a.length; i++) {
    assert.notEqual(a[i], "threw");
    assert.notEqual(b[i], "threw");
    // By then each put's expect file exists, so exactly one process links each revision.
    assert.ok(!(a[i] === true && b[i] === true), `revision ${i + 2} won twice`);
    assert.ok(a[i] === true || b[i] === true, `revision ${i + 2} had no winner`);
  }
  const winners = a.filter(Boolean).length + b.filter(Boolean).length;
  const top = await checkpointStore(root).get(KEY);
  assert.equal(top.revision, 1 + winners);
});

test("a temporary file a killed write left is never read, and the write can be made again", async (t) => {
  const root = folder(t);
  const store = checkpointStore(root);
  await store.put(KEY, value(1), { expect: null });
  writeFileSync(join(root, KEY, ".tmp-00112233"), JSON.stringify(value(2, { half: true })));
  writeFileSync(join(root, KEY, ".tmp-44556677"), "{");
  assert.deepEqual(await store.get(KEY), value(1));
  assert.equal(await store.put(KEY, value(2), { expect: 1 }), true);
  assert.deepEqual(await store.get(KEY), value(2));
});

test("get reads up to the first gap, and throws on a file whose revision is not its name", async (t) => {
  const root = folder(t);
  const store = checkpointStore(root);
  await store.put(KEY, value(1), { expect: null });
  await store.put(KEY, value(2), { expect: 1 });
  writeFileSync(join(root, KEY, "4.json"), JSON.stringify(value(4)), { mode: 0o600 });
  assert.deepEqual(await store.get(KEY), value(2));
  rmSync(join(root, KEY, "4.json"));
  writeFileSync(join(root, KEY, "3.json"), JSON.stringify(value(2)), { mode: 0o600 });
  await assert.rejects(store.get(KEY), { message: "the Checkpoint folder could not be used" });
  rmSync(join(root, KEY, "3.json"));
  writeFileSync(join(root, KEY, "3.json"), "{", { mode: 0o600 });
  await assert.rejects(store.get(KEY));
});

test("a link for a revision or a key's folder, and a revision others can write, are refused", async (t) => {
  const root = folder(t);
  const store = checkpointStore(root);
  mkdirSync(join(root, "elsewhere"), { mode: 0o700 });
  writeFileSync(join(root, "elsewhere", "1.json"), JSON.stringify(value(1)), { mode: 0o600 });
  symlinkSync(join(root, "elsewhere"), join(root, KEY));
  await assert.rejects(store.get(KEY));
  await assert.rejects(store.put(KEY, value(1), { expect: null }));
  rmSync(join(root, KEY));
  mkdirSync(join(root, KEY), { mode: 0o700 });
  symlinkSync(join(root, "elsewhere", "1.json"), join(root, KEY, "1.json"));
  await assert.rejects(store.get(KEY));
  chmodSync(join(root, KEY), 0o770);
  await assert.rejects(store.put(KEY, value(2), { expect: 1 }));
  rmSync(join(root, KEY), { recursive: true });
  await store.put(KEY, value(1), { expect: null });
  assert.deepEqual(await store.get(KEY), value(1));
  for (const writable of [0o620, 0o602]) {
    chmodSync(join(root, KEY, "1.json"), writable);
    await assert.rejects(store.get(KEY));
  }
});

test("deliveryPublisher delivers over the store, and a second call returns the stored receipt", async (t) => {
  const root = folder(t);
  const subject = SUBJECT["full-medium"];
  const dest = fakeDestination();
  const request = {
    execution: executionOf(subject),
    destination: dest.id,
    subject,
    facts: FACTS,
    parts: ["execution", "report"],
  };
  const first = await deliveryPublisher({
    store: checkpointStore(root),
    destination: dest.adapter,
    ...fakeTime(),
  }).deliver(request);
  assert.equal(first.status, "delivered");
  const creates = dest.log.filter((l) => l.startsWith("create:")).length;
  const again = await deliveryPublisher({
    store: checkpointStore(root),
    destination: dest.adapter,
    ...fakeTime(START + 1),
  }).deliver(request);
  assert.deepEqual(again, first);
  assert.equal(dest.log.filter((l) => l.startsWith("create:")).length, creates);
  const [key] = readdirSync(root);
  const held = readdirSync(join(root, key));
  assert.ok(
    held.every((n) => /^[1-9][0-9]*\.json$/.test(n)),
    "no temporary file left",
  );
});

// Each rule of the folder, as a change to a fresh workspace's folder.
const RULES = {
  "a missing folder": (ws) => rmSync(ws.checkpoints, { recursive: true }),
  "a file": (ws) => {
    rmSync(ws.checkpoints, { recursive: true });
    writeFileSync(ws.checkpoints, "");
  },
  "a link at the folder": (ws) => {
    rmSync(ws.checkpoints, { recursive: true });
    mkdirSync(join(ws.root, "real"), { mode: 0o700 });
    symlinkSync(join(ws.root, "real"), ws.checkpoints);
  },
  "a link above the folder": (ws) => {
    mkdirSync(join(ws.root, "real"), { mode: 0o700 });
    mkdirSync(join(ws.root, "real", "inner"), { mode: 0o700 });
    symlinkSync(join(ws.root, "real"), join(ws.root, "via"));
    ws.checkpoints = join(ws.root, "via", "inner");
  },
  "a trailing separator": (ws) => {
    ws.checkpoints = `${ws.checkpoints}/`;
  },
  "a group-writable folder": (ws) => chmodSync(ws.checkpoints, 0o770),
  "an others-writable folder": (ws) => chmodSync(ws.checkpoints, 0o702),
  "a .git entry in it": (ws) => writeFileSync(join(ws.checkpoints, ".git"), "gitdir: x\n"),
  "a .git entry above it": (ws) => mkdirSync(join(ws.root, ".git")),
  "a folder above writable by others, not sticky": (ws) => {
    const above = join(ws.root, "open");
    mkdirSync(above);
    chmodSync(above, 0o777);
    mkdirSync(join(above, "cp"), { mode: 0o700 });
    ws.checkpoints = join(above, "cp");
  },
};

test("checkpointFolderSafe accepts the workspace's folder, and a sticky open folder above it", (t) => {
  const ws = workspace(t, SUBJECT["full-clean"]);
  assert.equal(checkpointFolderSafe(ws.checkpoints), true);
  const sticky = join(ws.root, "sticky");
  mkdirSync(sticky);
  chmodSync(sticky, 0o1777);
  mkdirSync(join(sticky, "cp"), { mode: 0o700 });
  assert.equal(checkpointFolderSafe(join(sticky, "cp")), true);
  assert.equal(checkpointFolderSafe("relative"), false);
});

for (const [name, change] of Object.entries(RULES)) {
  test(`step 10 refuses ${name}`, async (t) => {
    const subject = SUBJECT["full-clean"];
    const ws = workspace(t, subject);
    change(ws);
    assert.equal(checkpointFolderSafe(ws.checkpoints), false);
    const { env, reads } = recordingEnv();
    const { fetch, seen } = fetchOver(fakeApi());
    const out = capture();
    const parsed = parseArgs({
      args: argvOf(ws),
      options: PUBLISH_OPTIONS,
      allowPositionals: true,
      strict: true,
    });
    const got = await createPublisher({
      stage: PREVIEW,
      fetch,
      env,
      now: () => START,
      seams: ws.age.seams(),
    }).run(parsed, out);
    assert.equal(got.exit, 1);
    assertOneLine(out, "security publish: refused checkpoints-unsafe");
    assert.deepEqual(reads, []);
    assert.deepEqual(seen, []);
  });
}

// No folder of another user's can be made without root, so these stand in for
// the owner through `checkpointFolderSafe`'s `stat`, as `checkPrefixPermissions`
// does for its suites; the publisher passes no `stat`.
const ownedByOther = (path) => (at) => {
  const info = lstatSync(at);
  if (at !== path) return info;
  return Object.assign(Object.create(Object.getPrototypeOf(info)), info, {
    uid: process.getuid() + 1,
  });
};

test("checkpointFolderSafe refuses a folder of another user's: the folder itself, a folder above, but not root's above", (t) => {
  const ws = workspace(t, SUBJECT["full-clean"]);
  assert.equal(checkpointFolderSafe(ws.checkpoints, ownedByOther(ws.checkpoints)), false);
  assert.equal(checkpointFolderSafe(ws.checkpoints, ownedByOther(ws.root)), false);
  const rootOwned = (at) => {
    const info = lstatSync(at);
    if (at !== ws.root) return info;
    return Object.assign(Object.create(Object.getPrototypeOf(info)), info, { uid: 0 });
  };
  assert.equal(checkpointFolderSafe(ws.checkpoints, rootOwned), true);
  assert.equal(checkpointFolderSafe(ws.checkpoints, lstatSync), true);
});

test("a revision holds the whole value, however large", async (t) => {
  const ws = workspace(t, SUBJECT["full-clean"]);
  const store = checkpointStore(ws.checkpoints);
  const key = checkpointKey("b".repeat(64));
  const value = { revision: 1, filler: "x".repeat(4 * 1024 * 1024) };
  assert.equal(await store.put(key, value, { expect: null }), true);
  const got = await store.get(key);
  assert.equal(got.revision, 1);
  assert.equal(got.filler.length, value.filler.length);
});
