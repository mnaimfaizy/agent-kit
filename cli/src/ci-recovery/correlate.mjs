// Recognises one failure across many pull requests so the agent is paid for once. A signature match
// is a lead, never proof: another head's failure can share a signature and still have its own cause.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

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
    .replace(/\b[0-9a-f]{7,64}\b/g, "<hex>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<id>")
    .replace(/\d{4}-\d{2}-\d{2}t?[\d:.]*z?/g, "<time>")
    .replace(/(?:\/[\w.@-]+){3,}/g, "<path>")
    .replace(/\d+/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SIGNATURE_CHARS);

const digest = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * A bounded signature from sanitised evidence only, or undefined when it holds no failing excerpt:
 * a check's name alone names no failure, so two checks that merely look alike never match.
 * @param {{ excerpts?: { lines: string[] }[] }} evidence the sanitised `collectEvidence` result
 * @returns {{ signature: string, outage?: { kind: string, host?: string } } | undefined}
 */
export function signatureOf(evidence) {
  const lines = (evidence?.excerpts ?? [])
    .flatMap((e) => e.lines)
    .filter((l) => typeof l === "string" && !WITHHELD.test(l));
  const outage = detectOutage(lines);
  if (outage) {
    const key = `outage:${outage.kind}:${outage.host ?? ""}`;
    return { signature: `v${CORRELATION_VERSION}-${digest(key)}`, outage };
  }
  const errors = lines.filter((l) => ERROR_LINE.test(l)).slice(0, SIGNATURE_LINES);
  if (errors.length === 0) return undefined;
  return { signature: `v${CORRELATION_VERSION}-${digest(errors.map(normalise).join("\n"))}` };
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
  const found = signatureOf(observation.evidence);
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
  if (!entry || entry.issue !== undefined || entry.failures.length < threshold) return undefined;
  const heads = new Set(entry.failures.map((f) => `${f.repository}@${f.head}`)).size;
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
