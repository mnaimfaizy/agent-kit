// The Host run record: what may stand in one, how it reaches the disk, whose
// record is read, what counts as a hand-over, and when a process is surely
// gone. Integration: real files, a made-up /proc for the cases that no test can
// bring about, and real processes for the rest.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import {
  childGone,
  createRecord,
  endOf,
  identityOf,
  listRecords,
  plaintextGone,
  readHandover,
  readRecord,
  removeRecord,
  runFolder,
  storeRecord,
} from "../cli/src/factory/run/confidential-record.mjs";
import { resultOf } from "./host-check-fixtures.mjs";

const root = mkdtempSync(join(tmpdir(), "agent-kit-record-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
const newDir = () => mkdtempSync(join(root, "state-"));

const CLAIM = "claim-1";
const FIRST = {
  version: 1,
  source: 41,
  key: `orchestrate:41:${CLAIM}`,
  issue: 7,
  head: "a".repeat(40),
  base: "b".repeat(40),
  harness: "claude-code",
  kit: "1.0.0-beta.1",
  started_at: 1000,
};
const BOOT = "01234567-89ab-cdef-0123-456789abcdef";
const CHILD = { pid: 500, start: "900", boot: BOOT };
const KEY_ID = `sha256:${randomBytes(32).toString("hex")}`;
const ADMITTED = { ...FIRST, child: CHILD, destination: 42, transfer_key: KEY_ID };
const SANDBOX = { runtime: "gvisor", id: "0a1b2c3d4e5f", docker: "made-up-docker-id" };
const ENDED = {
  ...ADMITTED,
  sandbox: { ...SANDBOX, volumes: ["one"] },
  teardown: "confirmed",
  ended_at: 2000,
  state: "ended",
  word: "clean",
  plaintext_gone: true,
};
const kept = (record = FIRST) => {
  const dir = newDir();
  createRecord(dir, CLAIM, FIRST);
  if (record !== FIRST) storeRecord(dir, CLAIM, record);
  return dir;
};
const modeOf = (path) => statSync(path).mode & 0o777;

describe("the record on the disk", () => {
  it("is the account's alone whatever the umask, and is replaced whole", () => {
    for (const umask of [0o000, 0o277]) {
      const old = process.umask(umask);
      let dir;
      try {
        dir = newDir();
        chmodSync(dir, 0o700);
        createRecord(dir, CLAIM, FIRST);
        storeRecord(dir, CLAIM, ENDED);
      } finally {
        process.umask(old);
      }
      const folder = runFolder(dir, CLAIM);
      assert.deepEqual(
        [join(dir, "confidential"), folder, join(folder, "record.json")].map(modeOf),
        [0o700, 0o700, 0o600],
      );
      assert.deepEqual(readdirSync(join(dir, "confidential")), [CLAIM]);
      assert.deepEqual(readdirSync(folder), ["record.json"]);
      assert.deepEqual(readRecord(dir, CLAIM), ENDED);
    }
  });

  it("goes over what a kill left half made", () => {
    const dir = newDir();
    mkdirSync(join(dir, "confidential", `.${CLAIM}`, "x"), { recursive: true });
    createRecord(dir, CLAIM, FIRST);
    assert.deepEqual(readdirSync(join(dir, "confidential")), [CLAIM]);
    const folder = runFolder(dir, CLAIM);
    assert.deepEqual(readdirSync(folder), ["record.json"]);
    writeFileSync(join(folder, ".record.json"), "half");
    storeRecord(dir, CLAIM, ADMITTED);
    assert.deepEqual(readdirSync(folder), ["record.json"]);
    assert.deepEqual(readRecord(dir, CLAIM), ADMITTED);
  });

  it("is made once for a Claim, also when its folder is empty", () => {
    const dir = kept();
    assert.throws(() => createRecord(dir, CLAIM, FIRST));
    const other = newDir();
    mkdirSync(join(other, "confidential", CLAIM), { recursive: true });
    assert.throws(() => createRecord(other, CLAIM, FIRST));
    assert.deepEqual(readdirSync(runFolder(other, CLAIM)), []);
  });

  it("goes into no folder that is a link", () => {
    const dir = newDir();
    symlinkSync(newDir(), join(dir, "confidential"));
    assert.throws(() => createRecord(dir, CLAIM, FIRST));
  });

  it("is removed with everything beside it", () => {
    const dir = kept();
    mkdirSync(join(runFolder(dir, CLAIM), "plain"));
    removeRecord(dir, CLAIM);
    assert.deepEqual(readdirSync(join(dir, "confidential")), []);
  });

  it("no Claim names another folder", () => {
    for (const claim of ["..", ".x", "a/b", "", "a b", undefined]) {
      assert.throws(() => runFolder("/made/up", claim), String(claim));
    }
  });
});

describe("a record's form", () => {
  it("each stage of a run has it", () => {
    for (const record of [
      { ...FIRST, child: CHILD },
      { ...FIRST, cancelled: true },
      ADMITTED,
      { ...ADMITTED, sandbox: SANDBOX },
      { ...ADMITTED, sandbox: { ...SANDBOX, runtime: "sbx", template: "c".repeat(64) } },
      ENDED,
      { ...ENDED, handed_over: true },
      { ...FIRST, package: { result: resultOf() } },
      ...["passed", "failed", "missing"].map((after) => ({
        ...ENDED,
        package: { result: resultOf(), after },
      })),
    ]) {
      assert.deepEqual(readRecord(kept(record), CLAIM), record);
    }
  });

  const without = (record, name) => {
    const { [name]: _, ...rest } = record;
    return rest;
  };
  for (const [what, record] of [
    ["an unknown field", { ...FIRST, extra: 1 }],
    ["a field that is null", { ...FIRST, child: null }],
    ["another version", { ...FIRST, version: 2 }],
    ["another Claim's key", { ...FIRST, key: "orchestrate:41:claim-2" }],
    ["another source than its key", { ...FIRST, source: 43 }],
    ["an issue that is no whole number", { ...FIRST, issue: 7.5 }],
    ["a time that is no time", { ...FIRST, started_at: 0 }],
    ["a process id of 0", { ...FIRST, child: { ...CHILD, pid: 0 } }],
    ["a destination of 0", { ...ADMITTED, destination: 0 }],
    ["an end without a time", { ...ENDED, ended_at: -1 }],
    ["a key without a destination", without(ADMITTED, "destination")],
    ["a destination without a key", without(ADMITTED, "transfer_key")],
    ["a sandbox without an admission", { ...FIRST, sandbox: SANDBOX }],
    ["a teardown without an admission", { ...FIRST, teardown: "confirmed" }],
    [
      "an end without an admission",
      { ...FIRST, state: "ended", ended_at: 1, plaintext_gone: true },
    ],
    ["a template on Docker", { ...ADMITTED, sandbox: { ...SANDBOX, template: "c".repeat(64) } }],
    ["volumes on sbx", { ...ADMITTED, sandbox: { ...SANDBOX, runtime: "sbx", volumes: [] } }],
    ["a state without its time", without(ENDED, "ended_at")],
    ["a time without its state", without(without(ENDED, "state"), "word")],
    ["an end that says nothing of the plaintext", without(ENDED, "plaintext_gone")],
    ["a word for a cancelled run", { ...ENDED, state: "cancelled" }],
    ["a hand-over before the end", { ...ADMITTED, handed_over: true }],
    ["a package without its result", { ...FIRST, package: { after: "passed" } }],
    ["a result that is not one", { ...FIRST, package: { result: {} } }],
    ["a result with a key more", { ...FIRST, package: { result: resultOf({ more: 1 }) } }],
    ["another word after the run", { ...ENDED, package: { result: resultOf(), after: "ok" } }],
    ["more beside the result", { ...FIRST, package: { result: resultOf(), more: 1 } }],
  ]) {
    it(`refuses ${what}, to write and to read`, () => {
      const dir = kept();
      assert.throws(() => storeRecord(dir, CLAIM, record));
      assert.deepEqual(readRecord(dir, CLAIM), FIRST);
      writeFileSync(join(runFolder(dir, CLAIM), "record.json"), JSON.stringify(record));
      assert.equal(readRecord(dir, CLAIM), null);
      assert.throws(() => createRecord(newDir(), CLAIM, record));
    });
  }
});

describe("a record that is not to be read", () => {
  const cases = {
    "that is missing": (path) => rmSync(path),
    "that is cut short": (path) => writeFileSync(path, JSON.stringify(FIRST).slice(0, -5)),
    "that is no object": (path) => writeFileSync(path, "[]"),
    "that is not UTF-8": (path) => {
      const text = JSON.stringify({ ...FIRST, kit: "1.0.0" });
      writeFileSync(path, Buffer.from(text.replace("1.0.0", "1.0.\xff"), "latin1"));
    },
    "that is too large": (path) =>
      writeFileSync(path, `${JSON.stringify(FIRST)}${" ".repeat(64 * 1024)}`),
    "that is a link": (path) => {
      renameSync(path, `${path}.real`);
      symlinkSync(`${path}.real`, path);
    },
    "that is a folder": (path) => {
      rmSync(path);
      mkdirSync(path);
    },
  };
  for (const [what, change] of Object.entries(cases)) {
    it(`gives null for one ${what}, and names its Claim`, () => {
      const dir = kept();
      change(join(runFolder(dir, CLAIM), "record.json"));
      assert.equal(readRecord(dir, CLAIM), null);
      assert.deepEqual(listRecords(dir), [{ claim: CLAIM, record: null }]);
    });
  }

  it("gives null for another account's, and for a folder that is a link", () => {
    const dir = kept();
    assert.equal(readRecord(dir, CLAIM, { uid: process.getuid() + 1 }), null);
    const real = runFolder(dir, CLAIM);
    renameSync(real, join(dir, "elsewhere"));
    symlinkSync(join(dir, "elsewhere"), real);
    assert.equal(readRecord(dir, CLAIM), null);
  });

  it("lists every Claim's, and nothing without a Claim's name", () => {
    const dir = kept();
    assert.deepEqual(listRecords(newDir()), []);
    for (const name of [".claim-2", "no claim"]) mkdirSync(join(dir, "confidential", name));
    assert.deepEqual(listRecords(dir), [{ claim: CLAIM, record: FIRST }]);
  });
});

const SEALED = randomBytes(3000);
const USAGE = {
  tokens: 5,
  stopped: null,
  model: null,
  split: { input: 5, cache_write: 0, cache_read: null, output: 0 },
  credential: "api-key",
};
const HANDOVER = {
  ciphertext: { size: SEALED.length, sha256: createHash("sha256").update(SEALED).digest("hex") },
  expires_at: 5000,
  usage: USAGE,
  word: "held",
};
const NONE = { ...HANDOVER, ciphertext: "none", word: "incomplete" };
function handed(handover, sealed = SEALED) {
  const folder = newDir();
  if (handover !== null) writeFileSync(join(folder, "handover.json"), JSON.stringify(handover));
  if (sealed !== null) writeFileSync(join(folder, "transfer.age"), sealed);
  return folder;
}

describe("what a run hands over", () => {
  it("fits with its ciphertext, or with none", () => {
    const { handover, ciphertext, fits } = readHandover(handed(HANDOVER));
    assert.deepEqual([handover, fits], [HANDOVER, true]);
    assert.ok(ciphertext.equals(SEALED));
    assert.deepEqual(readHandover(handed(NONE, null)), {
      handover: NONE,
      ciphertext: null,
      fits: true,
    });
  });

  it("does not fit another ciphertext, a link to it, or none", () => {
    const other = Buffer.from(SEALED);
    other[0] ^= 1;
    const linked = handed(HANDOVER, null);
    symlinkSync(join(handed(HANDOVER), "transfer.age"), join(linked, "transfer.age"));
    for (const folder of [
      handed(HANDOVER, other),
      handed(HANDOVER, SEALED.subarray(1)),
      handed(HANDOVER, null),
      handed({ ...HANDOVER, ciphertext: { ...HANDOVER.ciphertext, size: SEALED.length + 1 } }),
      linked,
    ]) {
      const { ciphertext, fits } = readHandover(folder);
      assert.deepEqual([ciphertext, fits], [null, false]);
    }
  });

  it("is nothing from another account, or when its text is not UTF-8", () => {
    assert.equal(readHandover(handed(HANDOVER), { uid: process.getuid() + 1 }), null);
    const folder = handed(null);
    const text = JSON.stringify({ ...HANDOVER, usage: { ...USAGE, model: "MODEL" } });
    writeFileSync(join(folder, "handover.json"), text);
    assert.ok(readHandover(folder).fits);
    const bytes = Buffer.from(text.replace("MODEL", "\xff"), "latin1");
    writeFileSync(join(folder, "handover.json"), bytes);
    assert.equal(readHandover(folder), null);
  });

  for (const [what, handover] of [
    ["no file", null],
    ["another field", { ...HANDOVER, more: 1 }],
    ["an unknown word", { ...HANDOVER, word: "fine" }],
    ["no expiry", { ...HANDOVER, expires_at: 0 }],
    ["a word that needs a ciphertext", { ...NONE, word: "clean" }],
    [
      "a ciphertext without a size",
      { ...HANDOVER, ciphertext: { ...HANDOVER.ciphertext, size: 0 } },
    ],
    ["a ciphertext with more", { ...HANDOVER, ciphertext: { ...HANDOVER.ciphertext, x: 1 } }],
    ["a digest that is none", { ...HANDOVER, ciphertext: { size: 1, sha256: "x" } }],
    [
      "a digest that is no text",
      { ...HANDOVER, ciphertext: { size: 1, sha256: ["a".repeat(64)] } },
    ],
    ["another credential", { ...HANDOVER, usage: { ...USAGE, credential: "x" } }],
    ["a model that is no name", { ...HANDOVER, usage: { ...USAGE, model: 1 } }],
    ["a limit", { ...HANDOVER, usage: { ...USAGE, stopped: "tokens" } }],
    ["a count below zero", { ...HANDOVER, usage: { ...USAGE, tokens: -1 } }],
    ["a split without a part", { ...HANDOVER, usage: { ...USAGE, split: { input: 1 } } }],
    [
      "a split that is no count",
      { ...HANDOVER, usage: { ...USAGE, split: { ...USAGE.split, input: "1" } } },
    ],
    ["usage with more", { ...HANDOVER, usage: { ...USAGE, x: 1 } }],
  ]) {
    it(`is nothing with ${what}`, () => assert.equal(readHandover(handed(handover)), null));
  }

  it("gives a word only to a run that ended, was not cancelled, and left files that fit", () => {
    const at = (record, folder, ended = true) => {
      const { word, state } = endOf(record, folder, { ended, now: 9 });
      return [state, word];
    };
    const good = handed(HANDOVER);
    assert.deepEqual(endOf(ADMITTED, good, { ended: true, now: 9 }), {
      ended_at: 9,
      state: "ended",
      word: "held",
      plaintext_gone: true,
    });
    assert.deepEqual(at(ADMITTED, good, false), ["cancelled", undefined]);
    assert.deepEqual(at({ ...ADMITTED, cancelled: true }, good), ["cancelled", undefined]);
    assert.deepEqual(at(ADMITTED, handed(HANDOVER, null)), ["ended", undefined]);
    assert.deepEqual(at(ADMITTED, handed(null)), ["ended", undefined]);
  });

  it("says that the plaintext is gone only when nothing has its name", () => {
    const folder = newDir();
    assert.equal(plaintextGone(folder), true);
    symlinkSync("/made/up", join(folder, "plain"));
    assert.equal(plaintextGone(folder), false);
    const closed = newDir();
    mkdirSync(join(closed, "in"));
    chmodSync(closed, 0o000);
    try {
      // Root may look into any folder.
      if (process.getuid() !== 0) assert.equal(plaintextGone(join(closed, "in")), false);
    } finally {
      chmodSync(closed, 0o700);
    }
  });
});

/** A made-up /proc: each process as `[state, group, start]`, or its raw line. */
function procOf(processes, boot = BOOT) {
  const proc = newDir();
  mkdirSync(join(proc, "sys/kernel/random"), { recursive: true });
  mkdirSync(join(proc, "self"));
  if (boot !== null) writeFileSync(join(proc, "sys/kernel/random/boot_id"), `${boot}\n`);
  for (const [pid, given] of Object.entries(processes)) {
    mkdirSync(join(proc, pid));
    const [state, group, start] = given ?? [];
    // Fields 6 to 21 stand between the group and the start time.
    const between = Array.from({ length: 16 }, (_, i) => i + 6).join(" ");
    const line = Array.isArray(given)
      ? `${pid} (a ) S 1 ${CHILD.pid}) ${state} 1 ${group} ${between} ${start} 0\n`
      : given;
    if (line !== null) writeFileSync(join(proc, pid, "stat"), line);
  }
  return proc;
}

describe("whether the child is gone", () => {
  const OTHER = { 1: ["S", 1, 1], 700: ["R", 700, 950] };
  for (const [what, processes, gone, boot] of [
    ["no process of its id or group is left", OTHER, true],
    ["it runs", { ...OTHER, 500: ["S", 500, 900] }, false],
    ["it runs in another group", { ...OTHER, 500: ["S", 1, 900] }, false],
    ["it is stopped", { ...OTHER, 500: ["T", 500, 900] }, false],
    ["it ended and nobody read its exit", { ...OTHER, 500: ["Z", 500, 900] }, true],
    ["it is dead", { ...OTHER, 500: ["X", 500, 900] }, true],
    ["another of its group runs", { ...OTHER, 501: ["S", 500, 905] }, false],
    [
      "it ended, and another of its group runs",
      { 500: ["Z", 500, 900], 501: ["S", 500, 9] },
      false,
    ],
    ["another of its group has ended", { ...OTHER, 501: ["Z", 500, 905] }, true],
    ["its number belongs to another", { ...OTHER, 500: ["S", 500, 901] }, true],
    ["the computer was started again", { 500: ["S", 500, 900] }, true, BOOT.replace("0", "f")],
    ["the boot cannot be read", OTHER, false, null],
    ["the boot has no form", OTHER, false, "x"],
    ["its line has no form", { ...OTHER, 500: "500 (a) S\n" }, false],
    ["another's line has no form", { ...OTHER, 501: "" }, false],
    ["a process ends while it is read", { ...OTHER, 501: null }, true],
    ["another process is just being removed", { ...OTHER, 501: ["X", -1, 901] }, true],
    ["its own process is just being removed", { ...OTHER, 500: ["X", -1, 900] }, true],
    ["a process that runs shows no group", { ...OTHER, 501: ["S", -1, 901] }, false],
  ]) {
    it(`is ${gone} when ${what}`, () => {
      assert.equal(childGone(CHILD, { proc: procOf(processes, boot) }), gone);
    });
  }

  it("is true without a child, and false without /proc", () => {
    assert.equal(childGone(undefined, { proc: "/made/up" }), true);
    assert.equal(childGone(CHILD, { proc: join(root, "none") }), false);
  });

  it("names a process by its number, its start and the boot, and throws for one that is gone", () => {
    const proc = procOf({ 500: ["S", 500, 900] });
    assert.deepEqual(identityOf(500, { proc }), CHILD);
    assert.throws(() => identityOf(501, { proc }));
    assert.throws(() => identityOf(500, { proc: procOf({ 500: ["S", 500, 900] }, null) }));
  });

  it("holds for real processes: the group counts after its first process has ended", async () => {
    // The first process leaves one that waits, and ends.
    const child = spawn("/bin/sh", ["-c", "/bin/sleep 60 & echo $!; read x"], {
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let left = null;
    try {
      left = Number(await new Promise((resolve) => child.stdout.once("data", resolve)));
      const identity = identityOf(child.pid);
      assert.equal(childGone(identity), false);
      assert.equal(childGone({ ...identity, start: `${identity.start}1` }), true);
      child.stdin.end("\n");
      await new Promise((resolve) => child.once("exit", resolve));
      assert.ok(!existsSync(`/proc/${child.pid}`));
      assert.equal(childGone(identity), false);
      process.kill(left, "SIGKILL");
      for (let i = 0; i < 500 && !childGone(identity); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(childGone(identity), true);
      left = null;
      assert.ok(readFileSync("/proc/self/stat", "utf8").length > 0);
    } finally {
      if (left !== null) process.kill(left, "SIGKILL");
      child.kill("SIGKILL");
    }
  });
});
