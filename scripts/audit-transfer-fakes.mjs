// What the sealed transfer suites share: inert stand-in keys, a fake age
// process that logs every call, a record bound to a fixture subject, and where
// the real pinned age is found for the suites that need it.

import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { subjectDigest } from "../cli/src/security/audit-delivery.mjs";
import { serialise } from "../cli/src/security/audit-payload.mjs";
import { keyId, TRANSFER_SIZE } from "../cli/src/security/audit-transfer.mjs";
import { DESTINATION, executionOf, START, STOPPED, SUBJECT } from "./audit-delivery-fakes.mjs";

export { DESTINATION, executionOf, START, STOPPED, SUBJECT };

const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
// A stand-in recipient or identity, never a real key: only the fake age reads it.
const word = (seed, length) =>
  Array.from({ length }, (_, i) => BECH32[(seed * 7 + i * 13) % BECH32.length]).join("");
export const fakeRecipient = (seed) => `age1pq1${word(seed, 60)}`;
export const fakeIdentity = (seed) => `AGE-SECRET-KEY-PQ-1${word(seed, 59).toUpperCase()}`;

/** A key entry for `fakeRecipient(seed)`. */
export function fakeKey(seed, state, until) {
  const recipient = fakeRecipient(seed);
  return { id: keyId(recipient), recipient, state, ...(until === undefined ? {} : { until }) };
}

export const keySet = (...keys) => ({ version: 1, keys });

/** A record for `subject`, sealed to `key`. */
export function recordFor(
  subject,
  { key, execution = executionOf(SUBJECT["full-medium"]), expires = START + 60_000 } = {},
) {
  return {
    version: 1,
    execution,
    destination: DESTINATION,
    key,
    expires_at: expires,
    subject: {
      kind: Object.hasOwn(subject, "refusal") ? "incomplete-run" : "payload",
      ...subjectDigest(subject),
    },
  };
}

/** The plaintext a seal of `record` and `subject` gives. */
export function padded(record, subject) {
  const body = serialise({ version: 1, record, subject });
  const out = Buffer.alloc(Math.max(TRANSFER_SIZE, body.length), 0x20);
  body.copy(out);
  return out;
}

/**
 * A fake `spawnAsync` for the transfer runner. `answer(args, stdin)` gives
 * `{ status, signal, stdout, hang }`; every call is logged with its options
 * and stdin.
 */
export function fakeSpawn(answer) {
  const calls = [];
  const spawnAsync = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    const chunks = [];
    const call = { cmd, args, opts, stdin: null, killed: [] };
    calls.push(call);
    let closed = false;
    const close = (status, signal) => {
      if (closed) return;
      closed = true;
      child.emit("close", status, signal);
    };
    child.kill = (signal) => {
      call.killed.push(signal);
      setImmediate(() => close(null, signal));
      return true;
    };
    child.stdin = {
      on() {},
      end(data) {
        if (data !== undefined) chunks.push(Buffer.from(data));
        call.stdin = Buffer.concat(chunks);
        const a = answer(args, call.stdin);
        if (a.hang) return;
        setImmediate(() => {
          if (a.stdout?.length) child.stdout.emit("data", a.stdout);
          setImmediate(() => close(a.status ?? 0, a.signal ?? null));
        });
      },
    };
    return child;
  };
  return { spawnAsync, calls };
}

/**
 * The pinned age the real-age suites use: `AGENT_KIT_TEST_AGE`, else the test
 * image's `/usr/local/bin/age`. `required` is the test image's
 * `AGENT_KIT_REQUIRE_AGE`, so the image never skips them.
 */
export function realAge() {
  const age = process.env.AGENT_KIT_TEST_AGE ?? "/usr/local/bin/age";
  const keygen = join(dirname(age), "age-keygen");
  const found = existsSync(age) && existsSync(keygen);
  const required = process.env.AGENT_KIT_REQUIRE_AGE === "1";
  return {
    age,
    keygen,
    skip:
      found || required
        ? false
        : "needs the pinned age: run in the test image, or set AGENT_KIT_TEST_AGE",
  };
}
