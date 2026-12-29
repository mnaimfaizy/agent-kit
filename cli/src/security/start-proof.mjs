// The Start proof: whether the identity token GitHub signed for a job shows
// that the Factory's security Caller started this run, for this Claim, head and
// base. A refusal is one fixed word and never holds a value of the token. The
// address of GitHub's public keys is a constant, and only a test's `fetch`
// stands in for it. Dormant: no Caller uses the workflow that
// runs `security start-check`.
// See ADR 0075

import { createHash, createPublicKey, verify } from "node:crypto";
import { closeSync, constants as fs, fstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

import { hasRepeatedKey } from "./repeated-key.mjs";

/** The command's options, each a string given once: what `cli/src/cli.mjs` parses with. */
export const START_CHECK_OPTIONS = Object.freeze(
  Object.fromEntries(
    ["token-file", "issue", "claim", "head", "base"].map((name) => [
      name,
      Object.freeze({ type: "string", multiple: true }),
    ]),
  ),
);

/** Every reason a proof fails with. */
export const START_REASONS = Object.freeze([
  "token-unreadable",
  "job-unknown",
  "token-malformed",
  "algorithm",
  "keys-unreadable",
  "key-missing",
  "key-repeated",
  "key-unreadable",
  "signature",
  "audience",
  "issuer",
  "repository",
  "event",
  "ref",
  "caller",
  "workflow",
  "commit",
  "run",
  "attempt",
  "time",
  "internal",
]);

const ISSUER = "https://token.actions.githubusercontent.com";
const KEYS_URL = `${ISSUER}/.well-known/jwks`;
const KEYS_MS = 10_000;
const KEYS_LIMIT = 262_144;
const TOKEN_LIMIT = 16_384;
// GitHub caps a webhook's payload at this size.
const EVENT_LIMIT = 26_214_400;
const MIN_MODULUS_BITS = 2048;

const CALLER_FILE = ".github/workflows/factory-security.yml";
const WORKFLOW_FILE = "mnaimfaizy/agent-kit/.github/workflows/security-confidential-reusable.yml";

const CLOCK_SKEW_MS = 60_000;
const LATE_START_MS = 900_000;

const PART = /^[A-Za-z0-9_-]+$/;
const NUMBER = /^[1-9][0-9]*$/;
const COMMIT = /^[0-9a-f]{40}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// What Git allows in no ref name.
const BRANCH = /^[^\u0000-\u0020\u007f~^:?*[\\]+$/;
// The Claim's is the form the Claim marker allows.
const SUBJECT = Object.freeze({
  issue: NUMBER,
  claim: /^[A-Za-z0-9._:+-]+$/,
  head: COMMIT,
  base: COMMIT,
});

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const matches = (pattern, v) => typeof v === "string" && pattern.test(v);
const isId = (v) => matches(NUMBER, v) && Number.isSafeInteger(Number(v));

class Refusal extends Error {
  constructor(reason) {
    super("refused");
    this.reason = reason;
  }
}
const refuse = (reason) => {
  throw new Refusal(reason);
};
const need = (held, reason) => {
  if (!held) refuse(reason);
};

// The bytes of a regular file of at most `limit` bytes, else null. Without
// O_NONBLOCK a FIFO would block the open.
function readRegular(path, limit) {
  let fd;
  try {
    fd = openSync(path, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK);
    const info = fstatSync(fd);
    return info.isFile() && info.size <= limit ? readFileSync(fd) : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The one object `bytes` hold as JSON, else null. Two equal keys read
// differently in different readers, so they make it unreadable.
function readObject(bytes) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const value = JSON.parse(text);
    return isRecord(value) && !hasRepeatedKey(text) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The text of the token's file, or null when it is missing, not a regular
 * file, or too large for a token.
 * @param {string} path
 * @returns {string | null}
 */
export function readStartToken(path) {
  return readRegular(path, TOKEN_LIMIT)?.toString("latin1") ?? null;
}

/**
 * The job's own values from the variables GitHub sets and the event's file,
 * or null when one is missing or malformed.
 * @param {Record<string, string | undefined>} env
 * @returns {{ repositoryId: string, runId: string, runAttempt: string, defaultBranch: string } | null}
 */
export function startJob(env) {
  const {
    GITHUB_REPOSITORY_ID: repositoryId,
    GITHUB_RUN_ID: runId,
    GITHUB_RUN_ATTEMPT: runAttempt,
    GITHUB_EVENT_PATH: eventPath,
  } = env;
  if (![repositoryId, runId, runAttempt].every(isId)) return null;
  const event = readObject(readRegular(eventPath, EVENT_LIMIT));
  const defaultBranch = event?.repository?.default_branch;
  if (!matches(BRANCH, defaultBranch)) return null;
  return Object.freeze({ repositoryId, runId, runAttempt, defaultBranch });
}

/**
 * Whether the issue, the Claim, the head and the base each have their form.
 * @param {{ issue?: unknown, claim?: unknown, head?: unknown, base?: unknown }} subject
 * @returns {boolean}
 */
export const startSubjectFits = (subject) =>
  Object.entries(SUBJECT).every(([name, form]) => matches(form, subject[name]));

/**
 * The audience a token must be asked for, which binds it to one Claim's audit
 * of one head and base.
 * @param {string} repositoryId
 * @param {{ issue: string, claim: string, head: string, base: string }} subject
 * @returns {string}
 */
export function startAudience(repositoryId, subject) {
  if (!isId(repositoryId) || !startSubjectFits(subject)) {
    throw new TypeError("a part of the start audience does not have its form");
  }
  const { issue, claim, head, base } = subject;
  const lines = ["v1", repositoryId, issue, claim, "pr", head, base];
  const hash = createHash("sha256").update(lines.map((line) => `${line}\n`).join(""));
  return `agent-kit-start:v1:sha256:${hash.digest("hex")}`;
}

// The bytes of one part, or null. Node's decoder skips what it does not know,
// so only text that encodes back to itself is base64url.
function decoded(part) {
  if (!PART.test(part)) return null;
  const bytes = Buffer.from(part, "base64url");
  return bytes.toString("base64url") === part ? bytes : null;
}

async function readKeys(fetch) {
  try {
    const answer = await fetch(KEYS_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(KEYS_MS),
    });
    need(answer.status === 200, "keys-unreadable");
    const chunks = [];
    let size = 0;
    for await (const chunk of answer.body) {
      size += chunk.length;
      need(size <= KEYS_LIMIT, "keys-unreadable");
      chunks.push(chunk);
    }
    const keys = readObject(Buffer.concat(chunks))?.keys;
    need(Array.isArray(keys) && keys.every(isRecord), "keys-unreadable");
    return keys;
  } catch {
    return refuse("keys-unreadable");
  }
}

function keyNamed(keys, kid) {
  const named = keys.filter((key) => key.kid === kid);
  need(named.length > 0, "key-missing");
  need(named.length === 1, "key-repeated");
  const [{ kty, use = "sig", alg = "RS256", n, e }] = named;
  need(kty === "RSA" && use === "sig" && alg === "RS256", "key-unreadable");
  let key;
  try {
    key = createPublicKey({ key: { kty: "RSA", n, e }, format: "jwk" });
  } catch {
    refuse("key-unreadable");
  }
  need(key.asymmetricKeyDetails.modulusLength >= MIN_MODULUS_BITS, "key-unreadable");
  return key;
}

// The fields of a token GitHub signed. Nothing of the payload is read before
// its signature holds.
async function signedFields(token, fetch) {
  const parts = typeof token === "string" && token.length <= TOKEN_LIMIT ? token.split(".") : [];
  need(parts.length === 3, "token-malformed");
  const [head, payload, signature] = parts.map(decoded);
  need(head && payload && signature, "token-malformed");
  const header = readObject(head);
  // A reader must refuse a critical extension it does not know, and this one knows none.
  need(header && !Object.hasOwn(header, "crit"), "token-malformed");
  need(header.alg === "RS256", "algorithm");
  need(typeof header.kid === "string" && header.kid !== "", "token-malformed");
  const key = keyNamed(await readKeys(fetch), header.kid);
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`, "latin1");
  need(verify("RSA-SHA256", signed, key, signature), "signature");
  const fields = readObject(payload);
  need(fields, "token-malformed");
  return fields;
}

function checkFields(fields, job, subject) {
  const branch = `refs/heads/${job.defaultBranch}`;
  need(fields.iss === ISSUER, "issuer");
  need(fields.aud === startAudience(job.repositoryId, subject), "audience");
  need(fields.repository_id === job.repositoryId, "repository");
  need(matches(REPOSITORY, fields.repository), "repository");
  need(fields.event_name === "workflow_dispatch", "event");
  need(fields.ref_type === "branch" && fields.ref === branch, "ref");
  need(fields.workflow_ref === `${fields.repository}/${CALLER_FILE}@${branch}`, "caller");
  const called = fields.job_workflow_ref;
  need(typeof called === "string" && called.startsWith(`${WORKFLOW_FILE}@`), "workflow");
  need(matches(COMMIT, fields.job_workflow_sha), "commit");
  need(fields.run_id === job.runId, "run");
  need(fields.run_attempt === job.runAttempt && fields.run_attempt === "1", "attempt");
}

// Each comparison is false for a clock that gives no number, so such a clock refuses.
function checkTime({ nbf, iat, exp }, at, lateStart) {
  need([nbf, iat, exp].every(Number.isSafeInteger), "time");
  need(nbf * 1000 <= at + CLOCK_SKEW_MS && iat * 1000 <= at + CLOCK_SKEW_MS, "time");
  need(at < exp * 1000 || (lateStart && at - iat * 1000 <= LATE_START_MS), "time");
}

/**
 * Checks one token by every rule of the Start proof. `lateStart` is the
 * Launcher's one difference: a token that has expired still passes when it was
 * issued at most 15 minutes ago.
 * @param {{ token: string | null, job: ReturnType<typeof startJob>, subject: { issue: string, claim: string, head: string, base: string }, fetch: typeof globalThis.fetch, now?: () => number, lateStart?: boolean }} opts
 * @returns {Promise<{ ok: true, proof: { source: number, commit: string, repository: string, run: string } } | { ok: false, reason: string }>}
 */
export async function checkStartToken({
  token,
  job,
  subject,
  fetch,
  now = Date.now,
  lateStart = false,
}) {
  try {
    need(token !== null, "token-unreadable");
    need(job !== null, "job-unknown");
    const fields = await signedFields(token, fetch);
    checkFields(fields, job, subject);
    checkTime(fields, now(), lateStart === true);
    const proof = Object.freeze({
      source: Number(fields.repository_id),
      commit: fields.job_workflow_sha,
      repository: fields.repository,
      run: fields.run_id,
    });
    return Object.freeze({ ok: true, proof });
  } catch (error) {
    const reason = error instanceof Refusal ? error.reason : "internal";
    return Object.freeze({ ok: false, reason });
  }
}

// The options' values, or null for a usage error.
function usageOf(parsed) {
  if (parsed === null || parsed.positionals.length !== 1) return null;
  const given = {};
  for (const name of Object.keys(START_CHECK_OPTIONS)) {
    const list = parsed.values[name];
    if (list?.length !== 1) return null;
    [given[name]] = list;
  }
  const { "token-file": tokenFile, ...subject } = given;
  return isAbsolute(tokenFile) && startSubjectFits(subject) ? { tokenFile, subject } : null;
}

/**
 * `agent-kit security start-check`: one result line on stdout, and the exit
 * code: 0 when the proof holds, 20 when it does not, 2 for a usage error. It
 * leaves the token's file in place, because the Launcher reads it later.
 * @param {{ values: Record<string, string[] | undefined>, positionals: string[] } | null} parsed `parseArgs` over `START_CHECK_OPTIONS`, or null when it threw
 * @param {{ env: Record<string, string | undefined>, stdout: (line: string) => void, fetch: typeof globalThis.fetch, now?: () => number }} io
 * @returns {Promise<number>}
 */
export async function runStartCheck(parsed, { env, stdout, fetch, now }) {
  const args = usageOf(parsed);
  let exit = 2;
  let line = "refused usage";
  if (args !== null) {
    const checked = await checkStartToken({
      token: readStartToken(args.tokenFile),
      job: startJob(env),
      subject: args.subject,
      fetch,
      now,
    });
    exit = checked.ok ? 0 : 20;
    line = checked.ok ? "proven" : `refused ${checked.reason}`;
  }
  // A failing stdout does not change the exit.
  try {
    stdout(`security start-check: ${line}`);
  } catch {}
  return exit;
}
