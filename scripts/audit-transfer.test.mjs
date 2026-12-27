/**
 * Unit tests: the sealed transfer's key set, its seal refusals in order, and
 * the `transfer` runner, all with a fake age process and a stand-in tool check.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  allowedCommands,
  runnerFor,
  TRANSFER_OUTPUT_CAP,
  transferRunner,
} from "../cli/src/exec.mjs";
import {
  keyId,
  qualifyTransferTool,
  sealTransfer,
  TRANSFER_SIZE,
  transferKeySet,
} from "../cli/src/security/audit-transfer.mjs";
import * as keySetModule from "../cli/src/security/transfer-key-set.mjs";
import {
  executionOf,
  fakeKey,
  fakeRecipient,
  fakeSpawn,
  keySet,
  recordFor,
  START,
  STOPPED,
  SUBJECT,
} from "./audit-transfer-fakes.mjs";

const AGE = "/opt/age/age";
const ACTIVE = fakeKey(1, "active");
const RETIRING = fakeKey(2, "retiring", START + 1000);
const REVOKED = fakeKey(3, "revoked");
const KEYS = keySet(ACTIVE, RETIRING, REVOKED);
const APPROVED = () => ({ ok: true });
const SUBJ = SUBJECT["full-medium"];

describe("the key set module", () => {
  it("is where keyId and transferKeySet live, and the transfer still exports both", () => {
    assert.deepEqual(Object.keys(keySetModule).sort(), ["keyId", "transferKeySet"]);
    assert.equal(keyId, keySetModule.keyId);
    assert.equal(transferKeySet, keySetModule.transferKeySet);
  });
});

describe("keyId", () => {
  it("is sha256: and the hex SHA-256 of the recipient's UTF-8 bytes", () => {
    assert.equal(
      keyId("abc"),
      "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    assert.throws(() => keyId(1), TypeError);
  });
});

describe("transferKeySet", () => {
  const throwsQuietly = (value, why) => {
    assert.throws(
      () => transferKeySet(value),
      (e) => {
        assert.ok(e instanceof TypeError, why);
        assert.equal(e.message, "the transfer key set is not valid", why);
        return true;
      },
      why,
    );
  };

  it("accepts an active key, retiring keys with until, and revoked keys, and freezes them", () => {
    const set = transferKeySet(KEYS);
    assert.deepEqual(set, KEYS);
    assert.ok(Object.isFrozen(set) && Object.isFrozen(set.keys[0]));
    assert.deepEqual(transferKeySet(keySet()).keys, []);
    assert.deepEqual(transferKeySet(keySet(RETIRING, REVOKED)).keys.length, 2);
  });

  it("refuses every other input with a TypeError that names no value", () => {
    const x25519 = "age1lvyvwawkr0mcnnnncaghunadrqkmuf9e6507x9y920xxpp866cnql7dp2z";
    const cases = {
      "not an object": "keys",
      "no version": { keys: [] },
      "another version": { version: 2, keys: [] },
      "an extra key": { ...KEYS, extra: 1 },
      "keys not a list": { version: 1, keys: {} },
      "an X25519 recipient": keySet({ id: keyId(x25519), recipient: x25519, state: "active" }),
      "an id that is not the recipient's": keySet({ ...ACTIVE, id: RETIRING.id }),
      "a repeated id": keySet(ACTIVE, { ...ACTIVE, state: "revoked" }),
      "two active keys": keySet(ACTIVE, fakeKey(4, "active")),
      "a retiring key without until": keySet(fakeKey(5, "retiring")),
      "until on an active key": keySet({ ...ACTIVE, until: START }),
      "until on a revoked key": keySet({ ...REVOKED, until: START }),
      "a fractional until": keySet(fakeKey(5, "retiring", 1.5)),
      "a negative until": keySet(fakeKey(5, "retiring", -1)),
      "an unknown state": keySet({ ...ACTIVE, state: "paused" }),
      "an extra field": keySet({ ...ACTIVE, identity: "x" }),
      "a recipient with an upper-case letter": keySet(
        ((r) => ({ id: keyId(r), recipient: r, state: "active" }))(`${ACTIVE.recipient}Q`),
      ),
    };
    for (const [why, value] of Object.entries(cases)) throwsQuietly(value, why);
  });

  it("refuses a repeated recipient, since its id repeats too", () => {
    throwsQuietly(keySet(ACTIVE, { ...ACTIVE }), "a repeated recipient");
  });
});

describe("qualifyTransferTool, on inputs that need no file", () => {
  it("refuses a relative path, a name to look up on PATH, and any other platform", () => {
    assert.deepEqual(qualifyTransferTool("age"), { ok: false, reason: "tool-unapproved" });
    assert.deepEqual(qualifyTransferTool("bin/age"), { ok: false, reason: "tool-unapproved" });
    assert.deepEqual(qualifyTransferTool(1), { ok: false, reason: "tool-unapproved" });
    for (const [platform, arch] of [
      ["win32", "x64"],
      ["freebsd", "x64"],
      ["linux", "arm"],
      ["linux", "ia32"],
    ]) {
      assert.equal(
        qualifyTransferTool("/usr/local/bin/age", { platform, arch }).reason,
        "tool-unapproved",
      );
    }
  });
});

const sealInput = (over = {}) => ({
  tool: AGE,
  keys: KEYS,
  record: recordFor(SUBJ, { key: ACTIVE.id }),
  subject: SUBJ,
  now: START,
  ...over,
});

function sealer({ qualify = APPROVED, answer = () => ({ stdout: Buffer.from("sealed") }) } = {}) {
  const fake = fakeSpawn(answer);
  const seams = { qualify, spawnAsync: fake.spawnAsync };
  return { calls: fake.calls, seal: (over) => sealTransfer(sealInput(over), seams) };
}

describe("sealTransfer refuses in order", () => {
  it("tool-unapproved first, before any other check", async () => {
    const { calls, seal } = sealer({ qualify: () => ({ ok: false }) });
    assert.deepEqual(await seal({ keys: keySet(REVOKED), record: {}, now: START + 10 ** 9 }), {
      ok: false,
      reason: "tool-unapproved",
    });
    assert.equal(calls.length, 0);
  });

  it("no-active-key, when only retiring and revoked keys are left", async () => {
    const { calls, seal } = sealer();
    assert.equal(
      (await seal({ keys: keySet(RETIRING, REVOKED), record: {} })).reason,
      "no-active-key",
    );
    assert.equal(calls.length, 0);
  });

  it("malformed, for a record or subject that fails its schema or version, or a record.subject that is not the subject's", async () => {
    const { calls, seal } = sealer();
    const good = recordFor(SUBJ, { key: RETIRING.id, expires: START });
    const cases = {
      "no record": { record: undefined },
      "a record of another version": { record: { ...good, version: 2 } },
      "a record with an extra key": { record: { ...good, extra: 1 } },
      "a record whose destination is not a positive integer": {
        record: { ...good, destination: 0 },
      },
      "a fractional expiry": { record: { ...good, expires_at: 1.5 } },
      "a pr execution with no base": {
        record: { ...good, execution: { ...executionOf(SUBJ), mode: "pr" } },
      },
      "a subject of another version": { subject: { ...SUBJ, version: 2 } },
      "a subject that is no payload": { subject: { version: 1, envelope: SUBJ.envelope } },
      "a no-result subject": {
        subject: { version: 1, refusal: { part: "execution", reason: "transfer-refused" } },
      },
      "another kind": { record: { ...good, subject: { ...good.subject, kind: "incomplete-run" } } },
      "another digest": {
        record: { ...good, subject: { ...good.subject, sha256: "0".repeat(64) } },
      },
      "another size": {
        record: { ...good, subject: { ...good.subject, size: good.subject.size + 1 } },
      },
      "the record of another subject": {
        record: recordFor(STOPPED, { key: RETIRING.id, expires: START }),
      },
    };
    for (const [why, over] of Object.entries(cases)) {
      assert.equal((await seal({ record: good, ...over })).reason, "malformed", why);
    }
    assert.equal(calls.length, 0);
  });

  it("binding-mismatch, when record.key is not the active key's id", async () => {
    const { calls, seal } = sealer();
    for (const key of [RETIRING.id, REVOKED.id, keyId(fakeRecipient(9))]) {
      const record = recordFor(SUBJ, { key, expires: START });
      assert.equal((await seal({ record })).reason, "binding-mismatch");
    }
    assert.equal(calls.length, 0);
  });

  it("expired, at or past record.expires_at", async () => {
    const { calls, seal } = sealer();
    for (const now of [START + 60_000, START + 60_001]) {
      assert.equal((await seal({ now })).reason, "expired");
    }
    assert.equal(calls.length, 0);
  });

  it("oversized last, without calling age", async () => {
    const { calls, seal } = sealer();
    const big = structuredClone(SUBJ);
    big.report.notes = "x".repeat(TRANSFER_SIZE);
    const record = recordFor(big, { key: ACTIVE.id });
    assert.deepEqual(await seal({ subject: big, record }), { ok: false, reason: "oversized" });
    assert.equal(calls.length, 0);
  });

  it("seals to the active key only, with the plaintext padded to TRANSFER_SIZE", async () => {
    const { calls, seal } = sealer();
    const sealed = await seal();
    assert.deepEqual(sealed, { ok: true, ciphertext: Buffer.from("sealed") });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, ["-e", "-r", ACTIVE.recipient]);
    assert.equal(calls[0].stdin.length, TRANSFER_SIZE);
    assert.equal(calls[0].stdin.at(-1), 0x20);
  });

  it("qualifies the tool again right before the run", async () => {
    let n = 0;
    const { calls, seal } = sealer({ qualify: () => ({ ok: ++n === 1 }) });
    assert.equal((await seal()).reason, "tool-unapproved");
    assert.equal(n, 2);
    assert.equal(calls.length, 0);
  });

  it("throws an error holding none of age's output when the run fails", async () => {
    for (const answer of [
      () => ({ status: 1, stdout: Buffer.from("SECRET-OUT") }),
      () => ({ status: null, signal: "SIGKILL", stdout: Buffer.from("SECRET-OUT") }),
      () => ({ stdout: Buffer.alloc(TRANSFER_OUTPUT_CAP + 1, 0x41) }),
    ]) {
      const { seal } = sealer({ answer });
      await assert.rejects(seal(), (e) => {
        assert.equal(e.message, "age could not seal the transfer");
        assert.doesNotMatch(JSON.stringify(e) + e.stack, /SECRET-OUT|AAAA|age1pq1|sha256:/);
        return true;
      });
    }
  });

  it("throws a TypeError that names no value on a key set or clock that is not valid", async () => {
    const { seal } = sealer();
    await assert.rejects(seal({ keys: { version: 1, keys: [{ ...ACTIVE, id: "x" }] } }), TypeError);
    await assert.rejects(seal({ now: "soon" }), /now is a whole number/);
  });
});

describe("the transfer runner (ADR 0019, amended #1161)", () => {
  const ok = () => ({ stdout: Buffer.from("out") });

  it("is on no allowlist, so allowedCommands('transfer') throws", () => {
    assert.throws(() => allowedCommands("transfer"), /no process allowlist for "transfer"/);
  });

  it("needs an absolute path", () => {
    for (const path of ["age", "./age", "", undefined]) {
      assert.throws(() => transferRunner(path), TypeError);
    }
  });

  it("runs exactly the path, the two argument shapes and the fixed environment, with stderr not read", async () => {
    const { spawnAsync, calls } = fakeSpawn(ok);
    const run = transferRunner(AGE, { spawnAsync });
    assert.deepEqual(await run.start(["-e", "-r", ACTIVE.recipient], { stdin: "plain" }), {
      ok: true,
      stdout: Buffer.from("out"),
    });
    await run.start(["-d", "-i", "-", "/tmp/x.age"], { stdin: "identity\n" });
    assert.deepEqual(
      calls.map((c) => [c.cmd, ...c.args]),
      [
        [AGE, "-e", "-r", ACTIVE.recipient],
        [AGE, "-d", "-i", "-", "/tmp/x.age"],
      ],
    );
    for (const call of calls) {
      assert.deepEqual({ ...call.opts.env }, { AGE_PQC_REQUIRED: "YES", PATH: "" });
      assert.equal(call.opts.shell, false);
      assert.deepEqual(call.opts.stdio, ["pipe", "pipe", "ignore"]);
    }
    assert.deepEqual(
      calls.map((c) => c.stdin.toString()),
      ["plain", "identity\n"],
    );
  });

  it("refuses every other argument list with a message that names no argument", async () => {
    const { spawnAsync, calls } = fakeSpawn(ok);
    const spawn = () => assert.fail("must not spawn");
    const run = transferRunner(AGE, { spawn, spawnAsync });
    const x25519 = "age1lvyvwawkr0mcnnnncaghunadrqkmuf9e6507x9y920xxpp866cnql7dp2z";
    const lists = [
      [],
      ["--version"],
      ["-e", "-r", x25519],
      ["-e", "-r", "age1pq1tagSECRET"],
      ["-e", "-r", ACTIVE.recipient, "-o", "/tmp/out"],
      ["-e", "-R", "/tmp/recipients"],
      ["-e", "-p"],
      ["-e", "-i", "/tmp/SECRET-identity"],
      ["-d", "-i", "/tmp/SECRET-identity", "/tmp/x.age"],
      ["-d", "-i", "-", "SECRET-relative.age"],
      ["-d", "-i", "-", "/tmp/x.age", "-o", "/tmp/out"],
      ["-d", "-i", "-", "-o"],
      ["-d", "-j", "SECRET-plugin", "/tmp/x.age"],
      ["-d", "-i", "-", 1],
      "-d -i - /tmp/x.age",
    ];
    for (const args of lists) {
      for (const call of [() => run(args), () => run.start(args)]) {
        assert.throws(call, (e) => {
          assert.equal(
            e.message,
            "refusing to run age: transfer may run only age -e -r <recipient> or age -d -i - <ciphertext path>",
          );
          assert.doesNotMatch(e.message, /SECRET|tmp|age1pq1t|age1lv/);
          return true;
        });
      }
    }
    assert.equal(calls.length, 0);
  });

  it("drops a run that exits non-zero, is killed, or fails to start, unread", async () => {
    const SECRET = Buffer.from("SECRET-PLAINTEXT");
    for (const answer of [
      () => ({ status: 1, stdout: SECRET }),
      () => ({ status: null, signal: "SIGTERM", stdout: SECRET }),
    ]) {
      const { spawnAsync } = fakeSpawn(answer);
      assert.deepEqual(await transferRunner(AGE, { spawnAsync }).start(["-d", "-i", "-", "/x"]), {
        ok: false,
      });
    }
    const throwing = () => {
      throw new Error("spawn failed");
    };
    assert.deepEqual(
      await transferRunner(AGE, { spawnAsync: throwing }).start(["-d", "-i", "-", "/x"]),
      {
        ok: false,
      },
    );
  });

  it("kills a run past TRANSFER_SIZE + 4,096 bytes of output and drops it", async () => {
    assert.equal(TRANSFER_OUTPUT_CAP, TRANSFER_SIZE + 4096);
    const at = (n) => fakeSpawn(() => ({ stdout: Buffer.alloc(n, 0x41) }));
    const over = at(TRANSFER_OUTPUT_CAP + 1);
    // Compared by its keys: a result that kept the output would hold a megabyte.
    const dropped = await transferRunner(AGE, over).start(["-d", "-i", "-", "/x"]);
    assert.deepEqual([dropped.ok, Object.keys(dropped)], [false, ["ok"]]);
    assert.deepEqual(over.calls[0].killed, ["SIGKILL"]);
    const full = at(TRANSFER_OUTPUT_CAP);
    const got = await transferRunner(AGE, full).start(["-d", "-i", "-", "/x"]);
    assert.equal(got.ok && got.stdout.length, TRANSFER_OUTPUT_CAP);
  });

  it("kills a run after 60 seconds and drops it", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { spawnAsync, calls } = fakeSpawn(() => ({ hang: true }));
    const pending = transferRunner(AGE, { spawnAsync }).start(["-d", "-i", "-", "/x"]);
    t.mock.timers.tick(59_999);
    assert.deepEqual(calls[0].killed, []);
    t.mock.timers.tick(1);
    assert.deepEqual(calls[0].killed, ["SIGKILL"]);
    t.mock.timers.reset();
    assert.deepEqual(await pending, { ok: false });
  });

  it("its blocking form has the same environment, cap and limit, and drops a failed run", () => {
    const seen = [];
    const answers = [
      { status: 0, stdout: Buffer.from("out") },
      { status: 1, stdout: Buffer.from("SECRET") },
      { status: null, signal: "SIGKILL", stdout: Buffer.from("SECRET") },
      { error: Object.assign(new Error("x"), { code: "ENOBUFS" }), stdout: Buffer.from("SECRET") },
    ];
    const spawn = (cmd, args, opts) => {
      seen.push({ cmd, args, opts });
      return answers[seen.length - 1];
    };
    const run = transferRunner(AGE, { spawn });
    const args = ["-e", "-r", ACTIVE.recipient];
    assert.deepEqual(run(args, { stdin: "p" }), { ok: true, stdout: Buffer.from("out") });
    for (let i = 1; i < answers.length; i++) assert.deepEqual(run(args), { ok: false });
    const { cmd, opts } = seen[0];
    assert.equal(cmd, AGE);
    assert.deepEqual({ ...opts.env }, { AGE_PQC_REQUIRED: "YES", PATH: "" });
    assert.equal(opts.input, "p");
    assert.equal(opts.maxBuffer, TRANSFER_OUTPUT_CAP);
    assert.equal(opts.timeout, 60_000);
    assert.equal(opts.killSignal, "SIGKILL");
    assert.equal(opts.shell, false);
    assert.deepEqual(opts.stdio, ["pipe", "pipe", "ignore"]);
  });

  it("every other runner refuses age, by name or by path", async () => {
    const spawn = () => assert.fail("must not spawn");
    for (const subcommand of [
      "init",
      "upgrade",
      "doctor",
      "doctor-host",
      "deep-scan",
      "factory-run",
    ]) {
      const runner = runnerFor(subcommand, { spawn, spawnAsync: spawn });
      for (const cmd of ["age", AGE, "/usr/local/bin/age", "age-keygen"]) {
        assert.throws(
          () => runner(cmd, ["-d", "-i", "-", "/x"]),
          /refusing to run/,
          `${subcommand} ${cmd}`,
        );
        assert.throws(() => runner.start(cmd, ["-d"]), /refusing to run/, `${subcommand} ${cmd}`);
      }
    }
  });
});
