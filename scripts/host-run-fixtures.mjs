// What the host reader's suites share: a made-up host with one delivered audit,
// written as the engine and the publisher's account write it, and the input
// that asks for it. Every id, commit and digest is made up.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { endOf } from "../cli/src/factory/run/confidential-record.mjs";
import { readHostRun } from "../cli/src/factory/security/host-run.mjs";
import { deliveryIdentity } from "../cli/src/security/audit-delivery.mjs";
import {
  AT,
  BASE,
  CONFIRMED,
  CREATED,
  DESTINATION,
  HEAD,
  ISSUE,
  NONCE,
  SOURCE,
} from "./execution-authority-fixtures.mjs";
import { resultOf } from "./host-check-fixtures.mjs";

export { BASE, CONFIRMED, DESTINATION, HEAD, ISSUE, NONCE, SOURCE };
export const ARCHIVE = createHash("sha256").update("a made-up archive").digest("hex");
export const KEY = `orchestrate:${SOURCE}:${NONCE}`;
export const ME = process.getuid();
export const PUBLISHER = ME + 1;
/** The line of a passed check that names the archive, `over` changing it. */
export const checkOf = (over) => resultOf({ archive: { sha256: ARCHIVE }, ...over });
/** The note that the publisher's account writes beside a receipt. */
export const noteOf = (over) => ({ version: 1, result: checkOf(), after: "passed", ...over });
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The receipt of the run, or of the one that `over` makes of its execution. */
export function receiptOf(over = {}, { destination = DESTINATION, ...rest } = {}) {
  const execution = {
    version: 1,
    source: SOURCE,
    mode: "pr",
    head: HEAD,
    base: BASE,
    execution: KEY,
    ...over,
  };
  const delivery = deliveryIdentity(execution, destination);
  return { version: 1, delivery, execution, destination, confirmed: CONFIRMED, ...rest };
}

/** A hand-over file as the sealed audit leaves it, and its ciphertext. */
function handedOver(word) {
  const sealed = randomBytes(48);
  const split = { input: 1, output: 1, cache_read: 0, cache_write: 0 };
  return {
    sealed,
    handover: {
      word,
      expires_at: AT + 1000,
      ciphertext: { size: sealed.length, sha256: sha256(sealed) },
      usage: { credential: "api-key", model: null, split, stopped: null, tokens: 2 },
    },
  };
}

/**
 * A host whose run ended with `word` and was delivered. `left` changes what the
 * audit left before the engine writes the run's end, and `record` the record after it.
 * `result` is the line of the package checks of both accounts.
 */
export function makeHost(t, over = {}) {
  const { word = "clean", left = () => {}, record = {}, result = checkOf() } = over;
  const root = mkdtempSync(join(tmpdir(), "host-run-"));
  t.after(() => {
    chmodSync(join(root, "receipts"), 0o700);
    rmSync(root, { recursive: true, force: true });
  });
  const at = (...names) => join(root, ...names);
  const folder = at("state", "confidential", NONCE);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  mkdirSync(at("receipts"));
  chmodSync(at("receipts"), 0o2750);

  const { sealed, handover } = handedOver(word);
  writeFileSync(join(folder, "transfer.age"), sealed);
  writeFileSync(join(folder, "handover.json"), JSON.stringify(handover));
  left(folder);
  const running = {
    version: 1,
    source: SOURCE,
    key: KEY,
    issue: ISSUE,
    head: HEAD,
    base: BASE,
    harness: "claude-code",
    kit: "1.2.3",
    started_at: CREATED,
    destination: DESTINATION,
    transfer_key: `sha256:${"0c".repeat(32)}`,
    teardown: "confirmed",
  };
  const stored = {
    ...running,
    ...endOf(running, folder, { ended: true, now: AT }),
    plaintext_gone: true,
    handed_over: true,
    package: { result, after: "passed" },
    ...record,
  };
  const host = {
    at,
    recordPath: join(folder, "record.json"),
    receiptPath: at("receipts", sha256(KEY)),
    notePath: at("receipts", `${sha256(KEY)}.package`),
    stored,
    record: (value) => writeFileSync(host.recordPath, value),
    note(value) {
      writeFileSync(host.notePath, typeof value === "string" ? value : JSON.stringify(value));
      chmodSync(host.notePath, 0o640);
    },
    receipt(value) {
      writeFileSync(host.receiptPath, typeof value === "string" ? value : JSON.stringify(value));
      chmodSync(host.receiptPath, 0o640);
    },
    input: {
      claim: {
        engine: "orchestrate",
        claim: NONCE,
        stage: "security",
        attempt: 1,
        run: `orc-${NONCE}`,
      },
      issue: ISSUE,
      source: SOURCE,
      revision: { mode: "pr", head: HEAD, base: BASE },
      stateDir: at("state"),
      host: {
        spool: at("spool"),
        receipts: at("receipts"),
        publisher: PUBLISHER,
        age: at("age"),
        group: statSync(at("receipts")).gid,
      },
    },
  };
  // A field that is undefined goes, as it does in the engine's own file.
  host.record(JSON.stringify(stored));
  host.receipt(receiptOf());
  host.note(noteOf({ result }));
  return host;
}

const recordWith = (change) => (host) =>
  host.record(JSON.stringify({ ...host.stored, package: change(host.stored.package) }));
const noteWith = (value) => (host) => host.note(value);

/** Each condition of the package proof, broken alone. */
export const SPOILS = {
  "a record without the check": recordWith(() => undefined),
  "a record whose check after the run failed": recordWith((p) => ({ ...p, after: "failed" })),
  "a record whose check after the run is missing": recordWith((p) => ({ ...p, after: "missing" })),
  "a record without the check after the run": recordWith(({ result }) => ({ result })),
  "no note": (host) => rmSync(host.notePath),
  "a note that is no JSON": noteWith("{"),
  "a note with one key more": noteWith(noteOf({ more: 1 })),
  "a note of another version": noteWith(noteOf({ version: 2 })),
  "a note that says failed": noteWith(noteOf({ after: "failed" })),
  "a note that says missing": noteWith(noteOf({ after: "missing" })),
  "a note that passed with no result": noteWith(noteOf({ result: null })),
  "a note whose result is out of form": noteWith(
    noteOf({ result: { archive: { sha256: ARCHIVE } } }),
  ),
  "a note for another archive": noteWith(
    noteOf({ result: checkOf({ archive: { sha256: "9".repeat(64) } }) }),
  ),
  "a note with another mode": (host) => chmodSync(host.notePath, 0o644),
  "a note that is a link": (host) => {
    renameSync(host.notePath, host.at("receipts", "elsewhere"));
    symlinkSync("elsewhere", host.notePath);
  },
  "a note that is a folder": (host) => {
    rmSync(host.notePath);
    mkdirSync(host.notePath);
  },
};

/** Shows the receipts folder, and what is in it, as the publisher's. `over` changes single paths. */
export const lookOf =
  (host, over = {}) =>
  (path, info) => ({
    uid: path.startsWith(host.at("receipts")) ? PUBLISHER : info.uid,
    gid: info.gid,
    mode: info.mode,
    ...over[path],
  });

/** The reader's answer for the host. `input` changes what is asked, and `look` how paths look. */
export const reading = (host, { input = {}, look = {}, ...owners } = {}) =>
  readHostRun({ ...host.input, ...input }, { look: lookOf(host, look), ...owners });

export const assertHeld = (answer, reason) => {
  assert.deepEqual(answer, { state: "held", reason });
  assert.ok(Object.isFrozen(answer));
};
