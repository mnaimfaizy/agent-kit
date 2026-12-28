// Tokens, keys and jobs for the Start proof's suites. Every key and token is
// made while the suite runs and every id is made up. An answer is compared as
// one fixed word, so that a failing test prints no value of a token.

import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { after } from "node:test";

import { startAudience } from "../cli/src/security/start-proof.mjs";

export const KEYS_URL = "https://token.actions.githubusercontent.com/.well-known/jwks";

/** Every reason, written out here so that a new one in the module fails a suite. */
export const REASONS = [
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
];

/**
 * Replaces the real `fetch` for the whole suite, and fails it if anything called
 * it. With `loopback`, a call to 127.0.0.1 goes through and is not counted.
 */
export function trapRealFetch({ loopback = false } = {}) {
  let calls = 0;
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (loopback && new URL(url).hostname === "127.0.0.1") return real(url, init);
    calls += 1;
    throw new Error("a suite reached for the real fetch");
  };
  after(() => assert.equal(calls, 0, "nothing calls the real fetch"));
}

export const encode = (value) => Buffer.from(value).toString("base64url");
const hex = (bytes) => randomBytes(bytes).toString("hex");

/** An RSA key and its public half as GitHub lists one. */
export function makeKey(bits = 2048) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: bits });
  const { n, e } = publicKey.export({ format: "jwk" });
  const kid = `kid-${hex(8)}`;
  return { privateKey, publicKey, kid, jwk: { kty: "RSA", alg: "RS256", use: "sig", kid, n, e } };
}

export const signed = (text, key, digest = "RSA-SHA256") =>
  `${text}.${sign(digest, Buffer.from(text), key.privateKey).toString("base64url")}`;

export const JOB = Object.freeze({
  repositoryId: "700100200",
  runId: "8800900100",
  runAttempt: "1",
  defaultBranch: "trunk",
});
export const SUBJECT = Object.freeze({
  issue: "4321",
  claim: `claim-${hex(6)}`,
  head: hex(20),
  base: hex(20),
});
export const REPOSITORY = "example-owner/example-repo";
export const COMMIT = hex(20);

export const headerOf = (key) => ({ typ: "JWT", alg: "RS256", kid: key.kid, x5t: `x5t-${hex(6)}` });

/** The fields of a token that passes at `at`, in milliseconds. */
export function fieldsAt(at, { job = JOB, subject = SUBJECT } = {}) {
  const now = Math.floor(at / 1000);
  const ref = `refs/heads/${job.defaultBranch}`;
  return {
    jti: `jti-${hex(6)}`,
    sub: `repo:${REPOSITORY}:ref:${ref}`,
    iss: "https://token.actions.githubusercontent.com",
    aud: startAudience(job.repositoryId, subject),
    repository: REPOSITORY,
    repository_id: job.repositoryId,
    event_name: "workflow_dispatch",
    ref_type: "branch",
    ref,
    workflow_ref: `${REPOSITORY}/.github/workflows/factory-security.yml@${ref}`,
    job_workflow_ref: `mnaimfaizy/agent-kit/.github/workflows/security-confidential-reusable.yml@${COMMIT}`,
    job_workflow_sha: COMMIT,
    run_id: job.runId,
    run_attempt: job.runAttempt,
    actor: `actor-${hex(6)}`,
    nbf: now - 600,
    iat: now - 1,
    exp: now + 299,
  };
}

/** A signed token of `fields`; `header` and `payload` may be given as text. */
export function tokenOf(key, fields, { header = headerOf(key), payload } = {}) {
  const head = typeof header === "string" ? header : JSON.stringify(header);
  return signed(`${encode(head)}.${encode(payload ?? JSON.stringify(fields))}`, key);
}

/** The JSON of `record` with `name` written twice, the given value first. */
export function twice(record, name, first, spelled = JSON.stringify(name)) {
  return `{${spelled}:${JSON.stringify(first)},${JSON.stringify(record).slice(1)}`;
}

/** A stand-in for `fetch` that answers with `keys` and keeps what it was asked. */
export function serving(keys, seen = []) {
  return async (url, init) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ keys }), { status: 200 });
  };
}

/** One word for an answer of the module: `proven`, a known reason, or a fixed complaint. */
export function wordOf(answer) {
  const keys = Object.keys(answer ?? {}).join(",");
  if (answer?.ok === true && keys === "ok,proof") return "proven";
  if (answer?.ok === false && keys === "ok,reason" && REASONS.includes(answer.reason)) {
    return answer.reason;
  }
  return "an answer outside the fixed list";
}

/** Whether any of `texts` holds a part or a field of `token`, of eight characters or more. */
export function showsToken(texts, token) {
  const parts = token.split(".");
  const values = [];
  for (const part of parts.slice(0, 2)) {
    try {
      const fields = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
      values.push(...Object.values(fields).map(String));
    } catch {}
  }
  const marks = [...parts, ...values].filter((mark) => mark.length >= 8);
  return texts.some((text) => marks.some((mark) => String(text).includes(mark)));
}
