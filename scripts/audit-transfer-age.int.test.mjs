/**
 * Integration tests: the sealed transfer with the real pinned age. Inert keys
 * are made with age-keygen at test time and held in memory only; ciphertext
 * goes to a temporary folder, removed afterwards. Skipped where the pinned age
 * is absent, unless the test image requires it.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { serialise } from "../cli/src/security/audit-payload.mjs";
import {
  checkTransferKey,
  keyId,
  openTransfer,
  qualifyTransferTool,
  sealTransfer,
  TRANSFER_SIZE,
} from "../cli/src/security/audit-transfer.mjs";
import {
  DESTINATION,
  executionOf,
  fakeRecipient,
  keySet,
  realAge,
  recordFor,
  START,
  STOPPED,
  SUBJECT,
} from "./audit-transfer-fakes.mjs";

const { age: AGE, keygen: KEYGEN, skip } = realAge();
const SUBJ = SUBJECT["full-medium"];
const EXECUTION = executionOf(SUBJ);
const EXPECTED = { execution: EXECUTION, destination: DESTINATION, not_after: START + 10_000 };

let root;
let n = 0;
const write = (bytes) => {
  const path = join(root, `t${n++}.age`);
  writeFileSync(path, bytes);
  return path;
};

// An inert key pair, in memory only: never written, never printed.
function inertKey() {
  const made = spawnSync(KEYGEN, [], { env: { PATH: "" }, encoding: "utf8" });
  assert.equal(made.status, 0, "age-keygen ran");
  const identity = made.stdout.split("\n").find((l) => l.startsWith("AGE-SECRET-KEY-PQ-1"));
  const recipient = /^# public key: (age1pq1\S+)$/m.exec(made.stdout)?.[1];
  assert.ok(identity && recipient, "age-keygen made a post-quantum pair");
  return { identity, recipient, id: keyId(recipient) };
}
const entry = (k, state, until) => ({
  id: k.id,
  recipient: k.recipient,
  state,
  ...(until === undefined ? {} : { until }),
});

// Real age behind a spawn that counts its calls.
function counted() {
  const seen = { calls: 0 };
  seen.seams = {
    spawnAsync: (...args) => {
      seen.calls++;
      return spawn(...args);
    },
  };
  return seen;
}

let A;
let B;
let C;

describe("the sealed transfer, with the pinned age", { skip }, () => {
  before(() => {
    root = mkdtempSync(join(tmpdir(), "audit-transfer-age-"));
    [A, B, C] = [inertKey(), inertKey(), inertKey()];
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  const seal = (subject, { keys = keySet(entry(A, "active")), key = A.id, ...rest } = {}, seams) =>
    sealTransfer(
      {
        tool: AGE,
        keys,
        record: recordFor(subject, { key, execution: EXECUTION, expires: START + 9000, ...rest }),
        subject,
        now: START,
      },
      seams,
    );
  const open = (ciphertext, { keys, identities, now = START, expected = EXPECTED }, seams) =>
    openTransfer({ tool: AGE, keys, identities, expected, ciphertext, now }, seams);

  describe("qualifyTransferTool", () => {
    it("passes the pinned binary, and a copy of it in a folder only its owner writes", () => {
      assert.deepEqual(qualifyTransferTool(AGE), { ok: true });
      const dir = join(root, "bin");
      mkdirSync(dir, { mode: 0o755 });
      copyFileSync(AGE, join(dir, "age"));
      chmodSync(join(dir, "age"), 0o755);
      assert.deepEqual(qualifyTransferTool(join(dir, "age")), { ok: true });
    });

    it("refuses a symbolic link to it, a writable file or folder, a folder above anyone writes, and other bytes", () => {
      const refused = { ok: false, reason: "tool-unapproved" };
      const dir = join(root, "bin");
      symlinkSync(join(dir, "age"), join(dir, "linked"));
      assert.deepEqual(qualifyTransferTool(join(dir, "linked")), refused, "a symbolic link");
      assert.deepEqual(
        qualifyTransferTool(`${dir}/../bin/age`),
        refused,
        "a path that is not its realpath",
      );

      chmodSync(join(dir, "age"), 0o775);
      assert.deepEqual(qualifyTransferTool(join(dir, "age")), refused, "a group-writable file");
      chmodSync(join(dir, "age"), 0o755);
      chmodSync(dir, 0o775);
      assert.deepEqual(qualifyTransferTool(join(dir, "age")), refused, "a group-writable folder");
      chmodSync(dir, 0o755);

      const open = join(root, "open");
      mkdirSync(join(open, "bin"), { recursive: true });
      chmodSync(open, 0o777);
      copyFileSync(AGE, join(open, "bin", "age"));
      assert.deepEqual(
        qualifyTransferTool(join(open, "bin", "age")),
        refused,
        "a folder above anyone writes",
      );
      chmodSync(open, 0o1777);
      assert.deepEqual(
        qualifyTransferTool(join(open, "bin", "age")),
        { ok: true },
        "unless it is sticky",
      );
      chmodSync(open, 0o755);

      const changed = readFileSync(AGE);
      changed[changed.length - 1] ^= 1;
      writeFileSync(join(dir, "other"), changed, { mode: 0o755 });
      assert.deepEqual(qualifyTransferTool(join(dir, "other")), refused, "other bytes");
      assert.deepEqual(qualifyTransferTool(dir), refused, "a folder");
      assert.deepEqual(qualifyTransferTool(join(dir, "missing")), refused, "a missing file");
    });
  });

  describe("round trips", () => {
    for (const [name, subject] of [
      ["a payload", SUBJ],
      ["an incomplete-run subject", STOPPED],
    ]) {
      it(`${name} opens to the same record and the same canonical subject bytes`, async () => {
        const keys = keySet(entry(A, "active"));
        const sealed = await seal(subject, { keys });
        assert.equal(sealed.ok, true);
        const got = await open(write(sealed.ciphertext), {
          keys,
          identities: { [A.id]: A.identity },
        });
        assert.equal(got.ok, true);
        assert.deepEqual(
          got.record,
          recordFor(subject, { key: A.id, execution: EXECUTION, expires: START + 9000 }),
        );
        assert.ok(serialise(got.subject).equals(serialise(subject)));
      });
    }
  });

  describe("sizes", () => {
    it("two subjects of different sizes give ciphertexts of one size, holding neither the recipient nor the key id", async () => {
      const one = await seal(SUBJ);
      const two = await seal(STOPPED);
      assert.notEqual(serialise(SUBJ).length, serialise(STOPPED).length);
      assert.equal(one.ciphertext.length, two.ciphertext.length);
      for (const c of [one.ciphertext, two.ciphertext]) {
        for (const needle of [A.recipient, A.id, A.id.slice(7), A.recipient.slice(7, 40)]) {
          assert.equal(c.indexOf(needle), -1, "the ciphertext names no key");
        }
      }
    });

    it("one post-quantum stanza and the chunk tags fit the 4,096-byte margin", async () => {
      const { ciphertext } = await seal(SUBJ);
      const mac = ciphertext.indexOf("\n--- ");
      const header = ciphertext.indexOf(0x0a, mac + 1) + 1;
      assert.ok(header > 0 && header < 4096, `header ${header} bytes`);
      assert.ok(ciphertext.length <= TRANSFER_SIZE + 4096, `${ciphertext.length} bytes`);
      assert.equal((ciphertext.subarray(0, header).toString().match(/^-> /gm) ?? []).length, 1);
    });

    it("a plaintext of exactly TRANSFER_SIZE bytes seals and opens; one byte more refuses oversized without calling age", async () => {
      const sized = (length) => {
        const s = structuredClone(SUBJ);
        s.report.notes = "x".repeat(length);
        return s;
      };
      const bodyLength = (s) =>
        serialise({
          version: 1,
          record: recordFor(s, { key: A.id, execution: EXECUTION, expires: START + 9000 }),
          subject: s,
        }).length;
      let length = 0;
      while (bodyLength(sized(length)) !== TRANSFER_SIZE) {
        length += TRANSFER_SIZE - bodyLength(sized(length));
      }
      const fits = await seal(sized(length));
      assert.equal(fits.ok, true);
      const keys = keySet(entry(A, "active"));
      const got = await open(write(fits.ciphertext), { keys, identities: { [A.id]: A.identity } });
      assert.equal(got.ok, true);
      assert.equal(got.subject.report.notes.length, length);

      const spy = counted();
      assert.equal(bodyLength(sized(length + 1)), TRANSFER_SIZE + 1);
      // Compared by its fields: a seal that went ahead would hold a megabyte of ciphertext.
      const over = await seal(sized(length + 1), {}, spy.seams);
      assert.deepEqual(
        [over.ok, over.reason, Object.keys(over)],
        [false, "oversized", ["ok", "reason"]],
      );
      assert.equal(spy.calls, 0);
    });
  });

  describe("rotation and revocation", () => {
    it("a transfer sealed to the retiring key opens before until, as that key, and refuses unopenable at until", async () => {
      const sealed = await seal(SUBJ, { keys: keySet(entry(A, "active")) });
      const path = write(sealed.ciphertext);
      const until = START + 5000;
      const rotated = keySet(entry(B, "active"), entry(A, "retiring", until));
      const identities = { [A.id]: A.identity, [B.id]: B.identity };
      const before = await open(path, { keys: rotated, identities, now: until - 1 });
      assert.equal(before.ok, true);
      assert.equal(before.record.key, A.id);
      assert.deepEqual(await open(path, { keys: rotated, identities, now: until }), {
        ok: false,
        reason: "unopenable",
      });

      const fresh = await seal(SUBJ, { keys: rotated, key: B.id });
      assert.equal(fresh.ok, true);
      const got = await open(write(fresh.ciphertext), {
        keys: rotated,
        identities: { [B.id]: B.identity },
      });
      assert.equal(got.record.key, B.id);
      assert.equal((await seal(SUBJ, { keys: rotated, key: A.id })).reason, "binding-mismatch");
    });

    it("an unnamed transfer sealed to a key since revoked refuses unopenable, its identity held", async () => {
      const sealed = await seal(SUBJ, { keys: keySet(entry(A, "active")) });
      const keys = keySet(entry(B, "active"), entry(A, "revoked"));
      const spy = counted();
      const got = await open(
        write(sealed.ciphertext),
        { keys, identities: { [A.id]: A.identity, [B.id]: B.identity } },
        spy.seams,
      );
      assert.deepEqual(got, { ok: false, reason: "unopenable" });
      assert.equal(spy.calls, 1, "only the active key is tried");
    });

    it("revoking the only active key makes every seal refuse no-active-key", async () => {
      assert.equal(
        (await seal(SUBJ, { keys: keySet(entry(A, "revoked")) })).reason,
        "no-active-key",
      );
    });
  });

  describe("tampering", () => {
    const keys = () => keySet(entry(A, "active"));
    const identities = () => ({ [A.id]: A.identity });

    it("a changed header byte, a changed payload byte, a cut ciphertext, another recipient or not age refuse unopenable", async () => {
      const { ciphertext } = await seal(SUBJ);
      const flip = (at) => {
        const c = Buffer.from(ciphertext);
        c[at] ^= 0x01;
        return c;
      };
      const header = ciphertext.indexOf("\n--- ");
      const other = await seal(SUBJ, { keys: keySet(entry(C, "active")), key: C.id });
      const cases = {
        "a header byte": flip(40),
        "the header MAC": flip(header + 10),
        "a payload byte": flip(ciphertext.length - 1),
        "a middle payload byte": flip(ciphertext.length - 70_000),
        "a cut ciphertext": ciphertext.subarray(0, ciphertext.length - 100),
        "another recipient": other.ciphertext,
        "not age": Buffer.alloc(2048, 0x41),
      };
      for (const [why, bytes] of Object.entries(cases)) {
        const got = await open(write(bytes), { keys: keys(), identities: identities() });
        assert.deepEqual(got, { ok: false, reason: "unopenable" }, why);
      }
    });

    it("a genuine transfer from another run's execution refuses binding-mismatch", async () => {
      const sealed = await seal(SUBJ, { execution: { ...EXECUTION, execution: "run-2" } });
      const got = await open(write(sealed.ciphertext), { keys: keys(), identities: identities() });
      assert.deepEqual(got, { ok: false, reason: "binding-mismatch", field: "execution" });
    });

    it("an age run that fails at seal throws an error that holds none of its output", async () => {
      const keys = keySet({
        id: keyId(fakeRecipient(1)),
        recipient: fakeRecipient(1),
        state: "active",
      });
      await assert.rejects(seal(SUBJ, { keys, key: keyId(fakeRecipient(1)) }), (e) => {
        assert.equal(e.message, "age could not seal the transfer");
        assert.doesNotMatch(`${e.stack}`, /age1pq1|sha256:|malformed|recipient/i);
        return true;
      });
    });
  });

  describe("no identity on disk", () => {
    it("an open killed part-way leaves at most the ciphertext file", async () => {
      const dir = join(root, "killed");
      mkdirSync(dir);
      const { ciphertext } = await seal(SUBJ);
      const path = join(dir, "transfer.age");
      writeFileSync(path, ciphertext);
      const seams = {
        spawnAsync: (...args) => {
          const child = spawn(...args);
          setImmediate(() => child.kill("SIGKILL"));
          return child;
        },
      };
      const got = await open(
        path,
        { keys: keySet(entry(A, "active")), identities: { [A.id]: A.identity } },
        seams,
      );
      assert.deepEqual(got, { ok: false, reason: "unopenable" });
      assert.deepEqual(readdirSync(dir), ["transfer.age"]);
      assert.equal(readFileSync(path).indexOf(A.identity), -1);
    });
  });

  describe("checkTransferKey", () => {
    const keys = () => keySet(entry(A, "active"), entry(B, "retiring", START), entry(C, "revoked"));

    it("a matching pair answers ok, a retiring key's too, and a mismatched pair answers false", async () => {
      const ask = (id, identity) => checkTransferKey({ tool: AGE, keys: keys(), id, identity });
      assert.deepEqual(await ask(A.id, A.identity), { id: A.id, ok: true });
      assert.deepEqual(await ask(B.id, B.identity), { id: B.id, ok: true });
      assert.deepEqual(await ask(A.id, B.identity), { id: A.id, ok: false });
      // The right identity on a second line must not pass as a match.
      assert.deepEqual(await ask(A.id, `${B.identity}\n${A.identity}`), { id: A.id, ok: false });
      assert.deepEqual(await ask(B.id, "not an identity"), { id: B.id, ok: false });
    });

    it("a key not in the set, or revoked, answers false with no age call", async () => {
      const spy = counted();
      const unknown = keyId(fakeRecipient(9));
      for (const [id, identity] of [
        [unknown, A.identity],
        [C.id, C.identity],
      ]) {
        const got = await checkTransferKey({ tool: AGE, keys: keys(), id, identity }, spy.seams);
        assert.deepEqual(got, { id, ok: false });
      }
      assert.equal(spy.calls, 0);
    });

    it("leaves no probe folder behind", async () => {
      const mine = () => readdirSync(tmpdir()).filter((f) => f.startsWith("agent-kit-transfer-"));
      const before = mine();
      await checkTransferKey({ tool: AGE, keys: keys(), id: A.id, identity: A.identity });
      assert.deepEqual(
        mine().filter((f) => !before.includes(f)),
        [],
      );
    });
  });
});
