// A sealed transfer: one audit subject encrypted with the pinned age binary,
// so it can cross from the job that ran the audit to the one that publishes it
// without the first holding a key that opens it. It is imported only by the
// dormant publisher, which nothing calls. Its rules, refusal order and the
// choice of age are in docs/design/audit-transfer.md.
// See ADR 0075

import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  constants as fs,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

import { transferRunner } from "../exec.mjs";
import { problems } from "../harness/custom/schema.mjs";
import { auditEnvelope, serialise } from "./audit-payload.mjs";
import { contradicts } from "./audit-report.mjs";

const schemaOf = (name) =>
  JSON.parse(readFileSync(new URL(`../../${name}.schema.json`, import.meta.url), "utf8"));
const RECORD_SCHEMA = schemaOf("delivery-transfer");
const KEY_SET_SCHEMA = schemaOf("transfer-key-set");
const EXECUTION_SCHEMA = schemaOf("delivery-execution");
const PAYLOAD_SCHEMA = schemaOf("audit-payload");
const INCOMPLETE_SCHEMA = schemaOf("delivery-incomplete-run");

/** Every plaintext is exactly this many bytes, so a ciphertext's size says nothing of its subject. */
export const TRANSFER_SIZE = 1_048_576;
// age's header with one post-quantum stanza, and its per-chunk tags, fit in this.
const CIPHERTEXT_LIMIT = TRANSFER_SIZE + 4096;

// age v1.4.0: each release archive's SHA-256, which installers check, and the
// `age` binary's in it, which `qualifyTransferTool` checks. Each archive's
// Sigsum proof was checked against age's published key when it was pinned.
const AGE_PINS = Object.freeze({
  "linux-x64": Object.freeze({
    archive: "63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd",
    binary: "6626cb0c408c915ed7a0142e07a372407b7026acc851ae9850bdfed17f5707af",
  }),
  "linux-arm64": Object.freeze({
    archive: "2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436",
    binary: "e4421cf4609c8a83ed592883e4db33e52749652dd112278acadd86af89cbebec",
  }),
  "darwin-x64": Object.freeze({
    archive: "1e85787809b37cd1917f67029f47f47ee9c9940545beb1f60e08ee5feac3fade",
    binary: "25b244c6fca260dd487b6374b735cee50846462a2c8a9c15c476decd275bfca4",
  }),
  "darwin-arm64": Object.freeze({
    archive: "4df1e454ac5385da12332df159e74c1c834cd59aac80dc084d0dcac3a9ce4876",
    binary: "07af3c9eb6db71ff3a59ab89a08fa7af08bd80bbf4d8295b1c5fe0a61de2dc81",
  }),
});

const IDENTITY = /^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]+$/;

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const positive = (v) => Number.isSafeInteger(v) && v >= 1;
const whole = (v) => Number.isSafeInteger(v) && v >= 0;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function frozen(value) {
  if (typeof value === "object" && value !== null) Object.values(value).forEach(frozen);
  return Object.freeze(value);
}

function copied(value) {
  try {
    return { value: structuredClone(value) };
  } catch {
    return null;
  }
}

const refuse = (reason) => frozen({ ok: false, reason });
const UNAPPROVED = refuse("tool-unapproved");

/**
 * A key's id: `sha256:` and the hex SHA-256 of its recipient's UTF-8 bytes.
 * @param {string} recipient
 * @returns {string}
 */
export function keyId(recipient) {
  if (typeof recipient !== "string") throw new TypeError("a recipient is a string");
  return `sha256:${sha256(Buffer.from(recipient, "utf8"))}`;
}

function keySetFits(set) {
  if (problems(KEY_SET_SCHEMA, set).length) return false;
  const ids = new Set(set.keys.map((k) => k.id));
  const recipients = new Set(set.keys.map((k) => k.recipient));
  return (
    ids.size === set.keys.length &&
    recipients.size === set.keys.length &&
    set.keys.filter((k) => k.state === "active").length <= 1 &&
    set.keys.every(
      (k) =>
        k.id === keyId(k.recipient) &&
        (k.state === "retiring") === Object.hasOwn(k, "until") &&
        (k.until === undefined || whole(k.until)),
    )
  );
}

/**
 * The Transfer key set, checked and frozen. It throws a `TypeError` that names
 * no value on anything else.
 * @param {object} value
 * @returns {Readonly<{ version: 1, keys: ReadonlyArray<{ id: string, recipient: string, state: string, until?: number }> }>}
 */
export function transferKeySet(value) {
  const copy = copied(value);
  if (copy === null || !keySetFits(copy.value)) {
    throw new TypeError("the transfer key set is not valid");
  }
  return frozen(copy.value);
}

/**
 * Whether `path` is this platform's pinned age binary, read once. The check
 * shows the bytes read, not the bytes that later run: a process running as
 * the same user, or root, can replace the file in between.
 * @param {string} path
 * @param {{ platform?: string, arch?: string }} [host] the running platform, unless a test names another
 * @returns {{ ok: true } | { ok: false, reason: "tool-unapproved" }}
 */
export function qualifyTransferTool(
  path,
  { platform = process.platform, arch = process.arch } = {},
) {
  const pin = Object.hasOwn(AGE_PINS, `${platform}-${arch}`)
    ? AGE_PINS[`${platform}-${arch}`]
    : null;
  if (pin === null || typeof path !== "string" || !isAbsolute(path)) return UNAPPROVED;
  let fd;
  try {
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) return UNAPPROVED;
    fd = openSync(path, fs.O_RDONLY | fs.O_NOFOLLOW);
    const me = process.getuid();
    const own = fstatSync(fd);
    const owned = (info) => info.uid === me || info.uid === 0;
    if (!own.isFile() || !owned(own) || (own.mode & 0o022) !== 0) return UNAPPROVED;
    const folder = statSync(dirname(path));
    if (!owned(folder) || (folder.mode & 0o022) !== 0) return UNAPPROVED;
    for (let at = dirname(dirname(path)); ; at = dirname(at)) {
      const info = statSync(at);
      if (!owned(info)) return UNAPPROVED;
      if ((info.mode & 0o002) !== 0 && (info.mode & 0o1000) === 0) return UNAPPROVED;
      if (dirname(at) === at) break;
    }
    return sha256(readFileSync(fd)) === pin.binary ? frozen({ ok: true }) : UNAPPROVED;
  } catch {
    return UNAPPROVED;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// What `auditPayload` checks that a stored payload still shows, as the delivery
// transitions check it: a transfer must open only to a subject `deliver` takes.
function subjectFits(s) {
  if (!isObject(s) || s.version !== 1) return false;
  try {
    if (Object.hasOwn(s, "refusal")) {
      return (
        !problems(INCOMPLETE_SCHEMA, s).length &&
        auditEnvelope(s.envelope).completion.state !== "completed"
      );
    }
    return (
      !problems(PAYLOAD_SCHEMA, s).length &&
      auditEnvelope(s.envelope).completion.state === "completed" &&
      !contradicts(s.report, s.envelope.mode)
    );
  } catch {
    return false;
  }
}

function executionFits(e) {
  return (
    isObject(e) &&
    e.version === 1 &&
    !problems(EXECUTION_SCHEMA, e).length &&
    positive(e.source) &&
    (e.mode === "pr") === Object.hasOwn(e, "base")
  );
}

function recordFits(r) {
  return (
    isObject(r) &&
    r.version === 1 &&
    !problems(RECORD_SCHEMA, r).length &&
    executionFits(r.execution) &&
    positive(r.destination) &&
    whole(r.expires_at) &&
    positive(r.subject.size)
  );
}

const kindOf = (subject) => (Object.hasOwn(subject, "refusal") ? "incomplete-run" : "payload");

function subjectMatches(recorded, subject) {
  const { sha256: digest, size } = digestOf(subject);
  return recorded.kind === kindOf(subject) && recorded.sha256 === digest && recorded.size === size;
}

function digestOf(subject) {
  const bytes = serialise(subject);
  return { sha256: sha256(bytes), size: bytes.length };
}

const sameJson = (a, b) => serialise(a).equals(serialise(b));

function identitiesOf(value) {
  const entries =
    value instanceof Map ? [...value] : isObject(value) ? Object.entries(value) : null;
  if (entries === null || entries.some(([id, s]) => typeof id !== "string" || !IDENTITY.test(s))) {
    throw new TypeError("the identities are not valid");
  }
  return new Map(entries);
}

function expectedOf(value) {
  const copy = copied(value);
  const e = copy?.value;
  const fits =
    isObject(e) &&
    Object.keys(e).every((k) => ["execution", "destination", "not_after", "key"].includes(k)) &&
    executionFits(e.execution) &&
    positive(e.destination) &&
    whole(e.not_after) &&
    (e.key === undefined || typeof e.key === "string");
  if (!fits) throw new TypeError("the expected binding is not valid");
  return e;
}

const nowOf = (now) => {
  if (!Number.isSafeInteger(now)) throw new TypeError("now is a whole number of milliseconds");
  return now;
};

const opensNow = (key, now) =>
  key.state === "active" || (key.state === "retiring" && now < key.until);

// The test seam: `qualify` and `spawnAsync` stand in only in the suites that
// check the order of the refusals without a real age.
function seamsOf({ qualify = qualifyTransferTool, spawnAsync } = {}) {
  return {
    qualify,
    runner: (tool) => transferRunner(tool, spawnAsync ? { spawnAsync } : {}),
  };
}

/**
 * Seals one subject to the active key. Checks run in a fixed order and the
 * first failure is returned. An age run that fails throws an error that holds
 * none of age's output.
 * @param {{ tool: string, keys: object, record: object, subject: object, now: number }} input
 * @returns {Promise<{ ok: true, ciphertext: Buffer } | { ok: false, reason: string }>}
 */
export async function sealTransfer({ tool, keys, record, subject, now }, seams) {
  const { qualify, runner } = seamsOf(seams);
  const set = transferKeySet(keys);
  nowOf(now);
  if (!qualify(tool).ok) return UNAPPROVED;
  const active = set.keys.find((k) => k.state === "active");
  if (active === undefined) return refuse("no-active-key");
  const copy = copied({ record, subject });
  if (copy === null || !recordFits(copy.value.record) || !subjectFits(copy.value.subject)) {
    return refuse("malformed");
  }
  ({ record, subject } = copy.value);
  if (!subjectMatches(record.subject, subject)) return refuse("malformed");
  if (record.key !== active.id) return refuse("binding-mismatch");
  if (now >= record.expires_at) return refuse("expired");
  const body = serialise({ version: 1, record, subject });
  if (body.length > TRANSFER_SIZE) return refuse("oversized");
  const plaintext = Buffer.alloc(TRANSFER_SIZE, 0x20);
  body.copy(plaintext);
  if (!qualify(tool).ok) return UNAPPROVED;
  const sealed = await runner(tool).start(["-e", "-r", active.recipient], { stdin: plaintext });
  if (!sealed.ok) throw new Error("age could not seal the transfer");
  return Object.freeze({ ok: true, ciphertext: sealed.stdout });
}

// The plaintext's record and subject, or null: exactly TRANSFER_SIZE bytes, a
// canonical body, and spaces after it.
function unpadded(plaintext) {
  if (plaintext.length !== TRANSFER_SIZE) return null;
  let end = plaintext.length;
  while (end > 0 && plaintext[end - 1] === 0x20) end--;
  const body = plaintext.subarray(0, end);
  let value;
  try {
    value = JSON.parse(body.toString("utf8"));
    if (!serialise(value).equals(body)) return null;
  } catch {
    return null;
  }
  if (!isObject(value) || value.version !== 1 || Object.keys(value).length !== 3) return null;
  return recordFits(value.record) && subjectFits(value.subject) ? value : null;
}

/**
 * Opens one sealed transfer, for the publisher. `expected` comes from the
 * caller's trusted state, never from the transfer. Checks run in a fixed
 * order and the first failure is returned; a refusal holds only `ok`,
 * `reason` and, for `binding-mismatch`, the field.
 * @param {{ tool: string, keys: object, identities: Map<string, string> | Record<string, string>, expected: { execution: object, destination: number, not_after: number, key?: string }, ciphertext: string, now: number }} input
 * @returns {Promise<{ ok: true, record: object, subject: object } | { ok: false, reason: string, field?: string }>}
 */
export async function openTransfer({ tool, keys, identities, expected, ciphertext, now }, seams) {
  const { qualify, runner } = seamsOf(seams);
  const set = transferKeySet(keys);
  const held = identitiesOf(identities);
  expected = expectedOf(expected);
  nowOf(now);
  if (typeof ciphertext !== "string" || !isAbsolute(ciphertext)) {
    throw new TypeError("the ciphertext is an absolute path");
  }
  if (!qualify(tool).ok) return UNAPPROVED;
  let file = null;
  try {
    file = lstatSync(ciphertext);
  } catch {}
  if (file?.isFile() && file.size > CIPHERTEXT_LIMIT) return refuse("oversized");
  if (now >= expected.not_after) return refuse("expired");
  let candidates;
  if (expected.key !== undefined) {
    const named = set.keys.find((k) => k.id === expected.key);
    if (named === undefined) return refuse("wrong-key");
    if (named.state === "revoked") return refuse("key-revoked");
    if (named.state === "retiring" && now >= named.until) return refuse("expired");
    candidates = held.has(named.id) ? [named] : [];
  } else {
    candidates = set.keys.filter((k) => opensNow(k, now) && held.has(k.id));
  }
  if (candidates.length === 0) return refuse("wrong-key");
  if (!file?.isFile()) return refuse("unopenable");
  let opened = null;
  for (const key of candidates) {
    if (!qualify(tool).ok) return UNAPPROVED;
    const run = await runner(tool).start(["-d", "-i", "-", ciphertext], {
      stdin: `${held.get(key.id)}\n`,
    });
    if (run.ok) {
      opened = { key, plaintext: run.stdout };
      break;
    }
  }
  if (opened === null) return refuse("unopenable");
  const value = unpadded(opened.plaintext);
  if (value === null) return refuse("malformed");
  const { record, subject } = value;
  const field = !sameJson(record.execution, expected.execution)
    ? "execution"
    : record.destination !== expected.destination
      ? "destination"
      : record.key !== opened.key.id
        ? "key"
        : record.expires_at > expected.not_after
          ? "expires_at"
          : null;
  if (field !== null) return frozen({ ok: false, reason: "binding-mismatch", field });
  if (now >= record.expires_at) return refuse("expired");
  if (!subjectMatches(record.subject, subject)) return refuse("digest-mismatch");
  return frozen({ ok: true, record, subject });
}

/**
 * Whether `identity` is the secret half of key `id`, without showing either:
 * a fresh random probe sealed to its recipient must open with it. A key not in
 * the set, or revoked, answers `false` with no age call.
 * @param {{ tool: string, keys: object, id: string, identity: string }} input
 * @returns {Promise<{ id: string, ok: boolean }>}
 */
export async function checkTransferKey({ tool, keys, id, identity }, seams) {
  const { qualify, runner } = seamsOf(seams);
  const set = transferKeySet(keys);
  const answer = (ok) => frozen({ id, ok });
  const key = set.keys.find((k) => k.id === id);
  if (key === undefined || key.state === "revoked") return answer(false);
  if (typeof identity !== "string" || !IDENTITY.test(identity)) return answer(false);
  const probe = randomBytes(32);
  if (!qualify(tool).ok) return answer(false);
  const sealed = await runner(tool).start(["-e", "-r", key.recipient], { stdin: probe });
  if (!sealed.ok || sealed.stdout.length > CIPHERTEXT_LIMIT) return answer(false);
  // age decrypts only from a file; the probe's ciphertext is the one thing written.
  const folder = mkdtempSync(join(tmpdir(), "agent-kit-transfer-"));
  try {
    const path = join(folder, "probe.age");
    writeFileSync(path, sealed.stdout, { mode: 0o600 });
    if (!qualify(tool).ok) return answer(false);
    const opened = await runner(tool).start(["-d", "-i", "-", path], { stdin: `${identity}\n` });
    return answer(opened.ok && opened.stdout.equals(probe));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
