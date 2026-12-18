// Recognises one failure across many pull requests so the agent is paid for once. A signature match
// is a lead, never proof: another head's failure can share a signature and still have its own cause.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { inert } from "./evidence.mjs";

export const CORRELATION_VERSION = 1;
export const DEFAULT_RETENTION_DAYS = 90;
export const SIGNATURE_LINES = 3;
export const SIGNATURE_CHARS = 200;

const DAY_MS = 24 * 60 * 60 * 1000;
const ERROR_LINE =
  /\b(?:error|err!|fail(?:ed|ure|s)?|not ok|exception|panic|assert|econn\w*|etimedout)/i;
const WITHHELD = /^\[line withheld/;

// Each outage is told by the failure's own words, so a test that merely mentions a registry is not one.
const OUTAGES = [
  [
    "registry",
    /\b(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED)\b.*\bregistry\b|\bregistry\b.*\b(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|50[0234]|service unavailable|bad gateway)\b|\bnpm (?:ERR!|error) network\b/i,
  ],
  [
    "package-mirror",
    /\b(?:pypi|files\.pythonhosted|crates\.io|rubygems)\b.*\b(?:50[0234]|timed? ?out|connection (?:reset|refused))\b/i,
  ],
  [
    "runner-lost",
    /\b(?:runner|hosted compute agent)\b.*\b(?:lost communication|shutdown signal|not respond)/i,
  ],
];

const HOST = /\b((?:[a-z0-9-]+\.)+(?:org|com|io|net|dev))\b/i;

/** The outage a line names, or undefined: `{ kind, host? }`. */
export function detectOutage(lines) {
  for (const line of lines) {
    for (const [kind, pattern] of OUTAGES) {
      if (!pattern.test(line)) continue;
      const host = HOST.exec(line)?.[1]?.toLowerCase();
      return host ? { kind, host } : { kind };
    }
  }
  return undefined;
}

const normalise = (line) =>
  line
    .toLowerCase()
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<id>")
    .replace(/\b[0-9a-f]{7,64}\b/g, "<hex>")
    .replace(/\d{4}-\d{2}-\d{2}t?[\d:.]*z?/g, "<time>")
    .replace(/(?:\/[\w.@-]+){3,}/g, "<path>")
    .replace(/\d+/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SIGNATURE_CHARS);

const digest = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

// A step's closing lines say that it failed, not why, so they would join unrelated failures.
const BOILERPLATE = [
  /^##\[error\]Process completed with exit code \d+/i,
  /^npm (?:ERR!|error) (?:code ELIFECYCLE|errno\b|path\b|command\b|A complete log)/i,
  /^npm (?:ERR!|error) Lifecycle script/i,
  /^(?:error )?Command failed with exit code \d+/i,
  /^make: \*\*\*.*Error \d+/i,
];

/**
 * A bounded signature from sanitised evidence only, or undefined when the check has no failing
 * excerpt of its own: a name alone names no failure, and another check's excerpt is not this one's.
 * An outage is keyed by kind and host so it joins every repository; any other failure is keyed by
 * its repository and check as well, since the same words in another place are only a lead.
 * @param {{ excerpts?: { check?: string, lines: string[] }[] }} evidence the sanitised `collectEvidence` result
 * @param {{ check?: string, repository?: string }} [scope] the check the failure belongs to
 * @returns {{ signature: string, outage?: { kind: string, host?: string } } | undefined}
 */
export function signatureOf(evidence, scope = {}) {
  const own = scope.check === undefined ? undefined : inert(scope.check);
  const lines = (evidence?.excerpts ?? [])
    .filter((e) => own === undefined || e.check === own)
    .flatMap((e) => e.lines)
    .filter((l) => typeof l === "string" && !WITHHELD.test(l));
  const outage = detectOutage(lines);
  if (outage) {
    const key = `outage:${outage.kind}:${outage.host ?? ""}`;
    return { signature: `v${CORRELATION_VERSION}-${digest(key)}`, outage };
  }
  const errors = lines
    .filter((l) => ERROR_LINE.test(l) && !BOILERPLATE.some((b) => b.test(l.trim())))
    .slice(0, SIGNATURE_LINES);
  if (errors.length === 0) return undefined;
  const where = `${scope.repository ?? ""}\n${normalise(own ?? "").replace(/<n>/g, "")}`;
  return {
    signature: `v${CORRELATION_VERSION}-${digest(`${where}\n${errors.map(normalise).join("\n")}`)}`,
  };
}

export const emptyCorrelation = () => ({ version: CORRELATION_VERSION, signatures: {} });

const stamp = (now) => {
  const at = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(at)) throw new Error("now must be a time");
  return at;
};

function retentionMs(days) {
  if (!Number.isFinite(days) || days <= 0) throw new Error("retentionDays must be positive");
  return days * DAY_MS;
}

/** The ledger without a signature last seen before the retention window, or any pruned sighting. */
export function expire(ledger, now, retentionDays = DEFAULT_RETENTION_DAYS) {
  const cutoff = stamp(now) - retentionMs(retentionDays);
  const signatures = {};
  for (const [sig, entry] of Object.entries(ledger.signatures)) {
    if (entry.lastSeen < cutoff) continue;
    signatures[sig] = entry;
  }
  return { ...ledger, signatures };
}

const sameSighting = (a, b) =>
  a.repository === b.repository && a.head === b.head && a.check === b.check;

function sightingOf(observation, at) {
  for (const key of ["repository", "head", "check"])
    if (typeof observation[key] !== "string" || observation[key] === "")
      throw new Error(`observation.${key} must be a non-empty string`);
  return {
    repository: observation.repository,
    head: observation.head,
    check: observation.check,
    ...(observation.pull === undefined ? {} : { pull: observation.pull }),
    at,
  };
}

/**
 * Record one failure. One investigation is owed per signature: the first sighting starts it and each
 * later one is suppressed under it. A suppressed head is never cleared: `verify` stays "fresh".
 * @returns {{ ledger: object, signature: string, investigate: boolean, suppressedBy?: string,
 *   verify: "fresh", sightings: number, pulls: number }}
 */
export function recordFailure(ledger, observation, options = {}) {
  const { now, retentionDays = DEFAULT_RETENTION_DAYS } = options;
  const at = stamp(now);
  const live = expire(ledger, at, retentionDays);
  const found = signatureOf(observation.evidence, {
    check: observation.check,
    repository: observation.repository,
  });
  if (!found)
    return {
      ledger: live,
      signature: undefined,
      investigate: true,
      verify: "fresh",
      sightings: 0,
      pulls: 0,
    };
  const sighting = sightingOf(observation, at);
  const prior = live.signatures[found.signature];
  const entry = prior
    ? structuredClone(prior)
    : {
        signature: found.signature,
        ...(found.outage ? { outage: found.outage } : {}),
        firstSeen: at,
        lastSeen: at,
        investigation: { head: sighting.head, repository: sighting.repository, at },
        failures: [],
        retryPasses: [],
      };
  entry.lastSeen = at;
  const cutoff = at - retentionMs(retentionDays);
  // A signature seen every few weeks never ages out, so its investigation and sightings age on their own.
  entry.failures = entry.failures.filter((f) => f.at >= cutoff);
  entry.retryPasses = entry.retryPasses.filter((f) => f.at >= cutoff);
  const reinvestigate = prior !== undefined && entry.investigation.at < cutoff;
  if (reinvestigate)
    entry.investigation = { head: sighting.head, repository: sighting.repository, at };
  if (!entry.failures.some((f) => sameSighting(f, sighting))) entry.failures.push(sighting);
  const owner = entry.investigation;
  return {
    ledger: { ...live, signatures: { ...live.signatures, [found.signature]: entry } },
    signature: found.signature,
    ...(found.outage ? { outage: found.outage } : {}),
    investigate: !prior || reinvestigate,
    ...(prior && !reinvestigate ? { suppressedBy: `${owner.repository}@${owner.head}` } : {}),
    verify: "fresh",
    sightings: entry.failures.length,
    pulls: new Set(entry.failures.map((f) => `${f.repository}#${f.pull ?? f.head}`)).size,
  };
}

/** A pass after a retry on the same head: kept apart, and never counted toward a recurrence. */
export function recordRetryPass(ledger, observation, options = {}) {
  const { now, retentionDays = DEFAULT_RETENTION_DAYS } = options;
  const at = stamp(now);
  const live = expire(ledger, at, retentionDays);
  const prior = live.signatures[observation.signature];
  if (!prior) return { ledger: live, recorded: false };
  const entry = structuredClone(prior);
  const sighting = sightingOf(observation, at);
  if (!entry.retryPasses.some((p) => sameSighting(p, sighting))) entry.retryPasses.push(sighting);
  entry.lastSeen = at;
  return {
    ledger: { ...live, signatures: { ...live.signatures, [entry.signature]: entry } },
    recorded: true,
    retryPasses: entry.retryPasses.length,
    failures: entry.failures.length,
  };
}

/** Every head a signature touched, each still owed its own fresh verification. */
export function affectedHeads(ledger, signature) {
  const entry = ledger.signatures[signature];
  if (!entry) return [];
  return entry.failures.map((f) => ({
    repository: f.repository,
    head: f.head,
    check: f.check,
    ...(f.pull === undefined ? {} : { pull: f.pull }),
    verify: "fresh",
  }));
}

export const RECURRENCE_MARKER = (signature) => `<!-- ci-recovery:recurrence sig=${signature} -->`;

/**
 * The one issue a recurring failure may open, or undefined: no threshold means opt-out, a signature
 * that already opened one never opens a second, and retry passes never count.
 */
export function recurrenceIssue(ledger, signature, { threshold } = {}) {
  if (threshold === undefined) return undefined;
  if (!Number.isInteger(threshold) || threshold < 1)
    throw new Error("threshold must be a positive integer");
  const entry = ledger.signatures[signature];
  if (!entry || entry.issue !== undefined) return undefined;
  const heads = new Set(entry.failures.map((f) => `${f.repository}@${f.head}`)).size;
  if (heads < threshold) return undefined;
  return {
    title: `CI failure recurring: ${entry.outage ? `${entry.outage.kind} outage` : `signature ${signature}`}`,
    body: [
      RECURRENCE_MARKER(signature),
      `Signature \`${signature}\` has failed on ${heads} heads (threshold ${threshold}).`,
      `${entry.retryPasses.length} later passed on retry; those are tracked apart and do not count.`,
      "A signature match is a lead, not a cause: verify each affected head on its own.",
      "No test is quarantined.",
    ].join("\n\n"),
    labels: [],
    signature,
  };
}

/** Opens the issue through `open` (the tracker's `openRecurrenceIssue`) and records it, so it opens once. */
export function openRecurrenceIssueOnce(ledger, signature, open, options) {
  const plan = recurrenceIssue(ledger, signature, options);
  if (!plan) return { ledger, opened: false };
  const { number } = open({
    marker: RECURRENCE_MARKER(signature),
    title: plan.title,
    body: plan.body,
    labels: plan.labels,
  });
  const entry = { ...ledger.signatures[signature], issue: number };
  return {
    ledger: { ...ledger, signatures: { ...ledger.signatures, [signature]: entry } },
    opened: true,
    issue: number,
  };
}

export function parseCorrelation(input) {
  const raw = typeof input === "string" ? JSON.parse(input) : input;
  if (!raw || raw.version !== CORRELATION_VERSION || typeof raw.signatures !== "object")
    throw new Error("unsupported correlation ledger");
  return raw;
}

export function loadCorrelation(path) {
  try {
    return parseCorrelation(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return emptyCorrelation();
    throw error;
  }
}

export function saveCorrelation(path, ledger) {
  mkdirSync(dirname(path), { recursive: true });
  const next = `${path}.${process.pid}.tmp`;
  writeFileSync(next, JSON.stringify(parseCorrelation(ledger)));
  renameSync(next, path);
}

const LOCK_TRIES = 400;
const LOCK_WAIT_MS = 5;
// A write holds the lock for milliseconds, so a lock this old belongs to a writer that died.
const STALE_LOCK_MS = 30_000;

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function breakStaleLock(lock, staleMs) {
  let at;
  try {
    at = JSON.parse(readFileSync(lock, "utf8")).at;
  } catch (error) {
    if (error.code === "ENOENT") return;
  }
  let age;
  try {
    age = Date.now() - (Number.isFinite(at) ? at : statSync(lock).mtimeMs);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (age > staleMs) rmSync(lock, { force: true });
}

/**
 * Read, change and write the ledger under a lock, so concurrent recovery runs see each other's
 * sightings and exactly one is told to investigate. `change(ledger)` returns `{ ledger, ...result }`;
 * the rest is returned. A lock another writer holds is waited for a bounded time, and one a dead
 * writer left is broken, so a crashed run never blocks the next.
 */
export function updateCorrelation(path, change, options = {}) {
  const { staleMs = STALE_LOCK_MS, lockTries = LOCK_TRIES } = options;
  const lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true });
  for (let i = 0; ; i += 1) {
    try {
      writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx" });
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      breakStaleLock(lock, staleMs);
      if (i >= lockTries) {
        const locked = new Error(`the correlation ledger lock ${lock} is held by another writer`);
        locked.reason = "ledger-locked";
        throw locked;
      }
      pause(LOCK_WAIT_MS);
    }
  }
  try {
    const { ledger, ...result } = change(loadCorrelation(path));
    saveCorrelation(path, ledger);
    return result;
  } finally {
    rmSync(lock, { force: true });
  }
}
