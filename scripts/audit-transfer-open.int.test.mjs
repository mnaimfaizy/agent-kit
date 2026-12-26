/**
 * Integration tests: `openTransfer`'s twelve refusals in order, with a fake age
 * process and a stand-in tool check. Each row is reached with every later
 * row's fault also present, so no later check runs first. Writes ciphertext
 * files to a temporary folder.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { serialise } from "../cli/src/security/audit-payload.mjs";
import {
  checkTransferKey,
  openTransfer,
  TRANSFER_SIZE,
} from "../cli/src/security/audit-transfer.mjs";
import {
  DESTINATION,
  executionOf,
  fakeIdentity,
  fakeKey,
  fakeSpawn,
  keySet,
  padded,
  recordFor,
  START,
  SUBJECT,
} from "./audit-transfer-fakes.mjs";

const root = mkdtempSync(join(tmpdir(), "audit-transfer-open-"));
after(() => rmSync(root, { recursive: true, force: true }));

const AGE = "/opt/age/age";
const SUBJ = SUBJECT["full-medium"];
const EXECUTION = executionOf(SUBJ);
const ACTIVE = fakeKey(1, "active");
const RETIRING = fakeKey(2, "retiring", START + 500);
const REVOKED = fakeKey(3, "revoked");
const UNKNOWN = fakeKey(4, "active");
const IDENTITY = {
  [ACTIVE.id]: fakeIdentity(1),
  [RETIRING.id]: fakeIdentity(2),
  [REVOKED.id]: fakeIdentity(3),
};
const KEYS = keySet(ACTIVE, RETIRING, REVOKED);

let n = 0;
const file = (bytes) => {
  const path = join(root, `t${n++}.age`);
  writeFileSync(path, bytes);
  return path;
};

// One input that opens, with every way to break it named by its row.
function scenario() {
  const record = recordFor(SUBJ, { key: ACTIVE.id, execution: EXECUTION, expires: START + 900 });
  return {
    qualify: true,
    ciphertext: file(Buffer.from("age-encryption.org/v1\n")),
    now: START,
    expected: { execution: EXECUTION, destination: DESTINATION, not_after: START + 1000 },
    identities: { ...IDENTITY },
    // The identities age accepts for this ciphertext.
    opens: [IDENTITY[ACTIVE.id]],
    ageStatus: 0,
    record,
    subject: SUBJ,
    plaintext: null,
  };
}

const ROWS = [
  [1, "tool-unapproved", (s) => (s.qualify = false)],
  [2, "oversized", (s) => truncateSync(s.ciphertext, TRANSFER_SIZE + 4097)],
  [3, "expired", (s) => (s.now = s.expected.not_after)],
  [4, "wrong-key", (s) => (s.expected.key = UNKNOWN.id)],
  [5, "key-revoked", (s) => (s.expected.key = REVOKED.id)],
  [6, "expired", (s) => ((s.expected.key = RETIRING.id), (s.now = RETIRING.until))],
  [7, "wrong-key", (s) => (s.identities = {})],
  [8, "unopenable", (s) => (s.ageStatus = 1)],
  [9, "malformed", (s) => (s.plaintext = padded(s.record, s.subject).subarray(1))],
  [10, "binding-mismatch", (s) => (s.record.destination = DESTINATION + 1)],
  [11, "expired", (s) => (s.record.expires_at = START)],
  [12, "digest-mismatch", (s) => (s.record.subject.sha256 = "0".repeat(64))],
];

async function open(s) {
  const plaintext = s.plaintext ?? padded(s.record, s.subject);
  const fake = fakeSpawn((args, stdin) => {
    const identity = stdin.toString().replace(/\n$/, "");
    return s.ageStatus === 0 && s.opens.includes(identity)
      ? { stdout: plaintext }
      : { status: s.ageStatus || 1 };
  });
  const checks = [];
  const qualify = (path) => {
    checks.push(path);
    return { ok: s.qualify };
  };
  const got = await openTransfer(
    {
      tool: AGE,
      keys: KEYS,
      identities: s.identities,
      expected: s.expected,
      ciphertext: s.ciphertext,
      now: s.now,
    },
    { qualify, spawnAsync: fake.spawnAsync },
  );
  return { got, calls: fake.calls, checks };
}

describe("openTransfer refuses in order", () => {
  it("opens the scenario every row breaks", async () => {
    const { got, calls, checks } = await open(scenario());
    assert.equal(got.ok, true);
    assert.deepEqual(got.subject, SUBJ);
    assert.equal(got.record.key, ACTIVE.id);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args.slice(0, 3), ["-d", "-i", "-"]);
    assert.equal(checks.length, 2, "once first, and again right before the run");
  });

  for (const [row, reason, fault] of ROWS) {
    it(`row ${row}: ${reason}, with every later row's fault present`, async () => {
      const s = scenario();
      for (const [later, , f] of ROWS.toReversed()) if (later >= row) f(s);
      const { got, calls } = await open(s);
      const expected = { ok: false, reason, ...(row === 10 ? { field: "destination" } : {}) };
      assert.deepEqual(got, expected);
      assert.equal(calls.length, row <= 7 ? 0 : row === 8 ? 2 : 1, "age calls");
    });

    it(`row ${row}: ${reason}, with its own fault alone`, async () => {
      const s = scenario();
      fault(s);
      const { got } = await open(s);
      assert.equal(got.reason, reason);
    });
  }
});

describe("openTransfer's rows, case by case", () => {
  it("row 2 reads no file over the bound, and lets one at the bound through", async () => {
    const s = scenario();
    truncateSync(s.ciphertext, TRANSFER_SIZE + 4096);
    s.ageStatus = 1;
    assert.equal((await open(s)).got.reason, "unopenable");
  });

  it("row 5: a named revoked key refuses with no age call, even with its identity held", async () => {
    const s = scenario();
    s.expected.key = REVOKED.id;
    s.opens = [IDENTITY[REVOKED.id]];
    const { got, calls } = await open(s);
    assert.deepEqual(got, { ok: false, reason: "key-revoked" });
    assert.equal(calls.length, 0);
  });

  it("row 7: a named key whose identity is not held, and no held key that may open now", async () => {
    const named = scenario();
    named.expected.key = RETIRING.id;
    delete named.identities[RETIRING.id];
    assert.equal((await open(named)).got.reason, "wrong-key");
    const late = scenario();
    late.now = RETIRING.until;
    late.identities = { [RETIRING.id]: IDENTITY[RETIRING.id], [REVOKED.id]: IDENTITY[REVOKED.id] };
    const { got, calls } = await open(late);
    assert.equal(got.reason, "wrong-key");
    assert.equal(calls.length, 0);
  });

  it("row 8: without expected.key, tries each key that may open now, in key-set order, one age call each", async () => {
    const s = scenario();
    s.opens = [];
    const { got, calls } = await open(s);
    assert.equal(got.reason, "unopenable");
    assert.deepEqual(
      calls.map((c) => c.stdin.toString()),
      [`${IDENTITY[ACTIVE.id]}\n`, `${IDENTITY[RETIRING.id]}\n`],
      "the revoked key's identity is held and never tried",
    );
  });

  it("row 8: with expected.key, tries only that key", async () => {
    const s = scenario();
    s.expected.key = RETIRING.id;
    s.opens = [IDENTITY[ACTIVE.id]];
    const { got, calls } = await open(s);
    assert.equal(got.reason, "unopenable");
    assert.deepEqual(
      calls.map((c) => c.stdin.toString()),
      [`${IDENTITY[RETIRING.id]}\n`],
    );
  });

  it("row 8: a ciphertext path that is missing, a folder or a link refuses without running age", async () => {
    const dir = join(root, "a-folder");
    mkdirSync(dir);
    const link = join(root, "a-link.age");
    symlinkSync(scenario().ciphertext, link);
    for (const path of [join(root, "missing.age"), dir, link]) {
      const s = scenario();
      s.ciphertext = path;
      const { got, calls } = await open(s);
      assert.equal(got.reason, "unopenable", path);
      assert.equal(calls.length, 0, path);
    }
  });

  it("row 8: a run killed or past its cap did not decrypt, and its output is not read", async () => {
    const s = scenario();
    s.plaintext = Buffer.alloc(TRANSFER_SIZE + 4097, 0x20);
    assert.equal((await open(s)).got.reason, "unopenable");
  });

  it("row 9: each way the plaintext is not a transfer", async () => {
    const base = scenario();
    const fill = (body) => {
      const out = Buffer.alloc(TRANSFER_SIZE, 0x20);
      Buffer.from(body).copy(out);
      return out;
    };
    const of = (value) => fill(serialise(value));
    const { record, subject } = base;
    const canonical = padded(record, subject);
    const text = serialise({ version: 1, record, subject }).toString();
    const notUtf8 = Buffer.from(canonical);
    notUtf8[canonical.indexOf("MARKER")] = 0xff;
    const cases = {
      "one byte short": canonical.subarray(1),
      "one byte long": Buffer.concat([canonical, Buffer.from(" ")]),
      "padded with another byte": Buffer.from(canonical).fill(0x0a, text.length),
      "all spaces": Buffer.alloc(TRANSFER_SIZE, 0x20),
      "not canonical: a space inside": fill(text.replace('{"record"', '{ "record"')),
      "not canonical: keys out of order": fill(JSON.stringify({ version: 1, record, subject })),
      "not canonical: a repeated key": fill(text.replace('{"record"', '{"version":1,"record"')),
      "not UTF-8": notUtf8,
      "another version": of({ version: 2, record, subject }),
      "no version": of({ record, subject }),
      "an extra key": of({ version: 1, record, subject, extra: 1 }),
      "a record of another version": of({ version: 1, record: { ...record, version: 2 }, subject }),
      "a record that fails its schema": of({ version: 1, record: { ...record, x: 1 }, subject }),
      "a record whose destination is not positive": of({
        version: 1,
        record: { ...record, destination: 0 },
        subject,
      }),
      "a subject that fails its schema": of({ version: 1, record, subject: { ...subject, x: 1 } }),
      "a subject of another version": of({
        version: 1,
        record,
        subject: { ...subject, version: 2 },
      }),
      "a no-result subject": of({
        version: 1,
        record,
        subject: { version: 1, refusal: { part: "execution", reason: "nothing-handed-over" } },
      }),
      "the other no-result subject": of({
        version: 1,
        record,
        subject: { version: 1, refusal: { part: "execution", reason: "transfer-refused" } },
      }),
      "a JSON array": of([1, 2, 3]),
    };
    for (const [why, plaintext] of Object.entries(cases)) {
      const s = scenario();
      s.plaintext = plaintext;
      assert.equal((await open(s)).got.reason, "malformed", why);
    }
  });

  it("row 10: names each field that differs, in order", async () => {
    const cases = [
      ["execution", (s) => (s.record.execution = { ...EXECUTION, execution: "run-2" })],
      ["execution", (s) => (s.record.execution = { ...EXECUTION, head: "3".repeat(40) })],
      ["destination", (s) => (s.record.destination = DESTINATION + 1)],
      ["key", (s) => (s.record.key = RETIRING.id)],
      ["expires_at", (s) => (s.record.expires_at = s.expected.not_after + 1)],
    ];
    for (const [field, fault] of cases) {
      const s = scenario();
      fault(s);
      assert.deepEqual((await open(s)).got, { ok: false, reason: "binding-mismatch", field });
    }
    const all = scenario();
    for (const [, fault] of cases.toReversed()) fault(all);
    assert.equal((await open(all)).got.field, "execution");
  });

  it("row 10: an execution from another run, sealed genuinely, refuses", async () => {
    const s = scenario();
    s.expected.execution = { ...EXECUTION, execution: "run-other" };
    assert.deepEqual((await open(s)).got, {
      ok: false,
      reason: "binding-mismatch",
      field: "execution",
    });
  });

  it("row 12: another kind, digest or size", async () => {
    for (const fault of [
      (r) => (r.kind = "incomplete-run"),
      (r) => (r.sha256 = "f".repeat(64)),
      (r) => (r.size += 1),
    ]) {
      const s = scenario();
      fault(s.record.subject);
      assert.deepEqual((await open(s)).got, { ok: false, reason: "digest-mismatch" });
    }
  });

  it("a refusal holds no key, identity, id, age output or subject text", async () => {
    for (const [row, , fault] of ROWS) {
      const s = scenario();
      fault(s);
      const { got } = await open(s);
      const text = JSON.stringify(got);
      assert.deepEqual(
        Object.keys(got).sort(),
        row === 10 ? ["field", "ok", "reason"] : ["ok", "reason"],
      );
      assert.doesNotMatch(text, /age1pq1|AGE-SECRET|sha256:|MARKER|run-1|4242/);
    }
  });

  it("throws a TypeError on inputs from the caller's own state that are not valid", async () => {
    const bad = [
      (s) => (s.identities = [["id", "x"]]),
      (s) => (s.identities = { [ACTIVE.id]: "not an identity" }),
      (s) => (s.identities = { [ACTIVE.id]: `${IDENTITY[ACTIVE.id]}\n${IDENTITY[RETIRING.id]}` }),
      (s) => (s.expected = { ...s.expected, destination: 0 }),
      (s) => (s.expected = { ...s.expected, extra: 1 }),
      (s) => delete s.expected.not_after,
      (s) => (s.ciphertext = "relative.age"),
      (s) => (s.now = 1.5),
    ];
    for (const fault of bad) {
      const s = scenario();
      fault(s);
      await assert.rejects(open(s), TypeError);
    }
  });
});

describe("checkTransferKey qualifies the tool again", () => {
  it("right before the decrypt, and answers false with no decrypt when it no longer qualifies", async () => {
    const checks = [];
    const qualify = (path) => {
      checks.push(path);
      return { ok: checks.length === 1 };
    };
    const fake = fakeSpawn(() => ({ stdout: Buffer.from("probe-ciphertext") }));
    const got = await checkTransferKey(
      { tool: AGE, keys: KEYS, id: ACTIVE.id, identity: IDENTITY[ACTIVE.id] },
      { qualify, spawnAsync: fake.spawnAsync },
    );
    assert.deepEqual(got, { id: ACTIVE.id, ok: false });
    assert.equal(checks.length, 2);
    assert.deepEqual(
      fake.calls.map((c) => c.args.slice(0, 2)),
      [["-e", "-r"]],
      "the encrypt ran, the decrypt did not",
    );
  });
});
