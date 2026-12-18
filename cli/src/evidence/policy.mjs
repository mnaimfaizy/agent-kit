// The Consumer's evidence policy: where evidence is kept, and which comparisons
// a kind of change owes. Read from the trusted base by the caller; this only
// checks the shape, and anything it cannot trust falls back to the safe
// default (local-only, the built-in requirements). It never changes merge
// policy: it says what is owed, and the merge policy decides what a gap holds.
// Contract suite: scripts/evidence-storage.static.test.mjs.

import { EVIDENCE_ACCESS, EVIDENCE_KINDS, EVIDENCE_STORAGES } from "./record.mjs";

export const CHANGE_TYPES = Object.freeze(["cli", "web", "mobile", "docs", "other"]);
export const DEFAULT_REQUIREMENTS = Object.freeze({
  cli: Object.freeze(["cli-output"]),
  web: Object.freeze(["web-still"]),
  mobile: Object.freeze(["mobile-still"]),
  docs: Object.freeze([]),
  other: Object.freeze([]),
});
const EVIDENCE_MAX_ARTIFACT_DAYS = 90;
const EVIDENCE_HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

export const DEFAULT_EVIDENCE_POLICY = Object.freeze({
  storage: "local-only",
  artifact: null,
  consumer: null,
  require: DEFAULT_REQUIREMENTS,
});

const evidenceIsObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * The policy from the `evidence:` value of the Consumer's config.
 * @param {unknown} value `undefined` means the Consumer set nothing
 * @returns {{ policy: typeof DEFAULT_EVIDENCE_POLICY, problems: string[] }}
 */
export function parseEvidencePolicy(value) {
  if (value === undefined) return { policy: DEFAULT_EVIDENCE_POLICY, problems: [] };
  if (!evidenceIsObject(value))
    return { policy: DEFAULT_EVIDENCE_POLICY, problems: ["evidence is not a mapping"] };
  const problems = [];
  const known = ["storage", "artifact", "consumer", "require"];
  for (const key of Object.keys(value))
    if (!known.includes(key)) problems.push(`evidence.${key} is not a key evidence defines`);

  let storage = "local-only";
  if ("storage" in value) {
    if (EVIDENCE_STORAGES.includes(value.storage)) storage = value.storage;
    else problems.push(`evidence.storage is not ${EVIDENCE_STORAGES.join(", ")}`);
  }

  let artifact = null;
  if ("artifact" in value) {
    const days = evidenceIsObject(value.artifact) ? value.artifact.retention_days : undefined;
    if (Number.isInteger(days) && days >= 1 && days <= EVIDENCE_MAX_ARTIFACT_DAYS)
      artifact = { retentionDays: days };
    else
      problems.push(
        `evidence.artifact.retention_days is not a whole number from 1 to ${EVIDENCE_MAX_ARTIFACT_DAYS}`,
      );
  }

  let consumer = null;
  if ("consumer" in value) {
    const c = value.consumer;
    const hosts = evidenceIsObject(c) ? c.hosts : undefined;
    const goodHosts =
      Array.isArray(hosts) &&
      hosts.length > 0 &&
      hosts.length <= 20 &&
      hosts.every((h) => typeof h === "string" && EVIDENCE_HOST.test(h));
    const access = evidenceIsObject(c) ? c.access : undefined;
    const days = evidenceIsObject(c) ? c.retention_days : undefined;
    const retention = evidenceIsObject(c) ? c.retention : undefined;
    const goodRetention =
      Number.isInteger(days) && days >= 1 && days <= 400
        ? { policy: "days", days }
        : ["until-deleted", "consumer-defined"].includes(retention)
          ? { policy: retention }
          : null;
    if (goodHosts && EVIDENCE_ACCESS.includes(access) && access !== "this-machine" && goodRetention)
      consumer = { hosts, access, retention: goodRetention };
    else
      problems.push(
        "evidence.consumer needs hosts, an access that is not this-machine, and retention_days or a retention of until-deleted or consumer-defined",
      );
  }

  let require = DEFAULT_REQUIREMENTS;
  if ("require" in value) {
    const r = value.require;
    if (!evidenceIsObject(r)) problems.push("evidence.require is not a mapping");
    else {
      const next = { ...DEFAULT_REQUIREMENTS };
      for (const [type, kinds] of Object.entries(r)) {
        if (!CHANGE_TYPES.includes(type))
          problems.push(
            `evidence.require.${type} is not a change type (${CHANGE_TYPES.join(", ")})`,
          );
        else if (!Array.isArray(kinds) || !kinds.every((k) => EVIDENCE_KINDS.includes(k)))
          problems.push(`evidence.require.${type} is not a list of ${EVIDENCE_KINDS.join(", ")}`);
        else next[type] = Object.freeze([...new Set(kinds)]);
      }
      require = Object.freeze(next);
    }
  }

  // A store the Consumer named but left incomplete is no store: stay local.
  for (const [type, section] of [
    ["artifact", artifact],
    ["consumer", consumer],
  ]) {
    if (storage !== type || section) continue;
    storage = "local-only";
    if (!problems.some((p) => p.startsWith(`evidence.${type}`)))
      problems.push(`evidence.storage is ${type}, but evidence.${type} is not set`);
  }
  return { policy: { storage, artifact, consumer, require }, problems };
}

/**
 * What a change of this type owes, and whether the records meet it. A kind is
 * met only by a verified record on the current head: every other state is
 * named, so a person sees why. It decides nothing about merging.
 * @param {object} input
 * @param {typeof DEFAULT_EVIDENCE_POLICY} input.policy
 * @param {string} input.changeType
 * @param {object[]} input.records
 * @param {string} input.head the pull request's current head
 */
export function evaluateRequirements({ policy, changeType, records, head }) {
  const required = policy.require[changeType] ?? [];
  const unmet = [];
  for (const kind of required) {
    const ofKind = records.filter((r) => r.kind === kind);
    if (!ofKind.length) {
      unmet.push({ kind, why: "no record" });
      continue;
    }
    if (ofKind.some((r) => r.status === "verified" && r.head.revision === head)) continue;
    const best = ofKind.find((r) => r.status === "verified");
    const stale = ofKind.every((r) => r.head.revision !== head);
    unmet.push({
      kind,
      why: best
        ? "outdated: taken on another head"
        : `${ofKind[0].status}${stale ? " and outdated" : ""}`,
    });
  }
  return { required: [...required], unmet, satisfied: unmet.length === 0 };
}
