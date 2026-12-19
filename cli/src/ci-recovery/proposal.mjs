import { createHash, randomBytes } from "node:crypto";

import { mayApprove } from "../plan/approval.mjs";
import { RULES } from "./verify.mjs";

export const PROPOSAL_VERSION = 1;
export const MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;
export const PROPOSAL_ID = /^[A-Za-z0-9_-]{4,64}$/;

const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const COMMENTS_KEPT = 20;
const VERIFIED = ["verified", "needs-approval"];
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,58})(?:\[bot\])?$/;
// The plan reader's marker is `agent-kit-approval`; this one differs before `v=` so neither
// parser can match the other's line.
const CI_RECORD =
  /^<!-- agent-kit-ci-approval v=1 kind=(grant|reject) proposal=([A-Za-z0-9_-]{4,64}) digest=([0-9a-f]{64}) head=([0-9a-f]{40}) approver=(\S+) comment=([1-9][0-9]*) at=(\S+?)(?: expires=(\S+?))? -->/;

export const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

const stable = (value) => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(value[k])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
};

/** SHA-256 of a value's canonical JSON, so key order never changes a digest. */
export const digestOf = (value) => sha256(stable(value));

const scopeDigest = (allowedPaths) => digestOf([...new Set(allowedPaths.map(String))].sort());
const isoSecond = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** The line a comment may carry for a decision on one proposal. */
export function renderCiRecord({ kind, proposal, digest, head, approver, comment, at, expires }) {
  if (!["grant", "reject"].includes(kind)) throw new Error(`not a CI record kind: ${kind}`);
  if (!PROPOSAL_ID.test(proposal ?? "")) throw new Error("a CI record names a proposal id");
  if (!DIGEST.test(digest ?? "")) throw new Error("a CI record names a patch digest");
  if (!SHA.test(head ?? "")) throw new Error("a CI record names a head commit");
  if (!LOGIN.test(approver ?? "")) throw new Error("a CI record names a login");
  if (!Number.isInteger(comment) || comment < 1) throw new Error("a CI record names a comment");
  const tail = kind === "grant" ? ` expires=${isoSecond(expires)}` : "";
  return `<!-- agent-kit-ci-approval v=1 kind=${kind} proposal=${proposal} digest=${digest} head=${head} approver=${approver} comment=${comment} at=${isoSecond(at)}${tail} -->`;
}

/** The CI record a body starts with, or null; a plan record or a lookalike is null. */
export function parseCiRecord(body) {
  const m = CI_RECORD.exec(String(body ?? ""));
  if (!m) return null;
  const [, kind, proposal, digest, head, approver, comment, at, expires] = m;
  if (!LOGIN.test(approver)) return null;
  const atMs = Date.parse(at);
  const expiresMs = expires === undefined ? null : Date.parse(expires);
  if (!Number.isFinite(atMs)) return null;
  if (kind === "grant" ? !Number.isFinite(expiresMs) : expires !== undefined) return null;
  return {
    kind,
    proposal,
    digest,
    head,
    approver,
    comment: Number(comment),
    at: atMs,
    expires: expiresMs,
  };
}

const secure = (storage) =>
  plain(storage) && storage.secure === true && storage.conditional === true;

// A store that ignores `expect` would let two writers both win, so only a literal `true` counts
// as written.
async function commit(storage, id, next, expect) {
  try {
    const wrote = await storage.put(id, { ...next, revision: (expect ?? 0) + 1 }, { expect });
    return wrote === true ? null : "storage-conflict";
  } catch {
    return "storage-error";
  }
}

function summarise(verification) {
  const rules = [];
  const found = verification.approvals ?? verification.findings;
  for (const finding of Array.isArray(found) ? found : []) {
    if (typeof finding?.rule === "string" && Object.hasOwn(RULES, finding.rule))
      if (!rules.includes(finding.rule)) rules.push(finding.rule);
  }
  return { status: verification.status, rules };
}

/**
 * Whether a stored value is a proposal this module wrote. A damaged value is never repaired.
 * @returns {boolean}
 */
export function isProposal(value) {
  if (!plain(value) || value.version !== PROPOSAL_VERSION) return false;
  if (!PROPOSAL_ID.test(value.id ?? "")) return false;
  if (!["pending", "approved", "rejected", "invalidated"].includes(value.state)) return false;
  if (!SHA.test(value.head ?? "") || !DIGEST.test(value.patchDigest ?? "")) return false;
  if (!DIGEST.test(value.scopeDigest ?? "") || !DIGEST.test(value.policyDigest ?? "")) return false;
  if (!Number.isSafeInteger(value.createdMs) || !Number.isSafeInteger(value.expiresMs))
    return false;
  if (!Number.isSafeInteger(value.revision) || value.revision < 1) return false;
  if (!Array.isArray(value.comments) || !plain(value.verification)) return false;
  if (value.state === "pending" || value.state === "approved")
    return typeof value.patch === "string" && Array.isArray(value.allowedPaths);
  return value.patch === null;
}

/**
 * Store a verified repair for approval. Without secure storage nothing is stored and only the
 * suggestion comes back.
 * @param {{ storage: { secure: boolean, conditional: boolean, get: Function, put: Function }, pr: number, head: string, patch: string, allowedPaths: string[], policy: unknown, verification: { status: string, approvals?: object[] }, now: number, lifetimeMs?: number, id?: string }} input
 * @returns {Promise<{ status: "stored", id: string, expiresMs: number } | { status: "suggestion-only", patch: string, reasons: string[] } | { status: "refused", reason: string }>}
 */
export async function createProposal(input) {
  const { storage, pr, head, patch, allowedPaths, policy, verification, now } = input;
  const refuse = (reason) => ({ status: "refused", reason });
  if (!secure(storage)) {
    return {
      status: "suggestion-only",
      patch: String(patch ?? ""),
      reasons: ["no secure storage is available, so nothing is stored and nothing can be approved"],
    };
  }
  if (!Number.isInteger(pr) || pr < 1) return refuse("bad-pull-request");
  if (!SHA.test(head ?? "")) return refuse("bad-head");
  if (typeof patch !== "string" || patch === "") return refuse("empty-patch");
  if (!Array.isArray(allowedPaths)) return refuse("bad-scope");
  if (!plain(policy)) return refuse("bad-policy");
  if (!Number.isSafeInteger(now)) return refuse("bad-clock");
  if (!VERIFIED.includes(verification?.status)) return refuse("not-verified");
  const asked = input.lifetimeMs;
  const lifetime =
    Number.isSafeInteger(asked) && asked > 0 ? Math.min(asked, MAX_LIFETIME_MS) : MAX_LIFETIME_MS;
  const id = input.id ?? randomBytes(9).toString("base64url");
  if (!PROPOSAL_ID.test(id)) return refuse("bad-id");
  const record = {
    version: PROPOSAL_VERSION,
    id,
    pr,
    state: "pending",
    head,
    patch,
    patchDigest: sha256(patch),
    allowedPaths: [...allowedPaths].map(String),
    scopeDigest: scopeDigest(allowedPaths),
    policyDigest: digestOf(policy),
    verification: summarise(verification),
    sensitive: verification.status === "needs-approval",
    createdMs: now,
    expiresMs: now + lifetime,
    comments: [],
    decision: null,
    invalidated: null,
  };
  try {
    if ((await storage.get(id)) != null) return refuse("id-taken");
  } catch {
    return refuse("storage-error");
  }
  const failed = await commit(storage, id, record, null);
  if (failed) return refuse(failed === "storage-conflict" ? "id-taken" : failed);
  return { status: "stored", id, expiresMs: record.expiresMs };
}

const closed = (record, state, code, now) => ({
  ...record,
  state,
  patch: null,
  invalidated: state === "invalidated" ? { code, atMs: now } : record.invalidated,
});

function liveGap(current, { full }) {
  if (!Number.isSafeInteger(current.pr) || current.pr < 1) return "missing-pull-request";
  if (!full) return null;
  if (!SHA.test(String(current.head ?? ""))) return "missing-head";
  if (!plain(current.policy)) return "missing-policy";
  if (!Array.isArray(current.allowedPaths)) return "missing-scope";
  return null;
}

/** Why a stored proposal no longer stands against the live state, or null. */
function staleness(record, current, now) {
  if (now >= record.expiresMs) return "expired";
  if (sha256(record.patch) !== record.patchDigest) return "patch-changed";
  if (current.head !== record.head) return "branch-moved";
  if (digestOf(current.policy) !== record.policyDigest) return "policy-changed";
  if (scopeDigest(current.allowedPaths) !== record.scopeDigest) return "scope-changed";
  return null;
}

async function load(storage, id) {
  if (!secure(storage)) return { refusal: "no-secure-storage" };
  if (!PROPOSAL_ID.test(String(id))) return { refusal: "bad-id" };
  let record;
  try {
    record = await storage.get(id);
  } catch {
    return { refusal: "storage-error" };
  }
  if (record === undefined || record === null) return { refusal: "unknown" };
  if (!isProposal(record) || record.id !== id) return { refusal: "damaged" };
  return { record };
}

/**
 * Approve or reject one proposal by id, from the pull request it was made for. An approved,
 * unpublished proposal may still be rejected, which ends it. A proposal that no longer matches the live head, policy,
 * scope or its own patch is invalidated, whoever asks. Replays change nothing.
 * @param {{ storage: object, id: string, command: "approve" | "reject", actor: { login: string, permission?: string | null, automation?: boolean, named?: boolean }, comment: number, now: number, current: { pr: number, head: string, policy: object, allowedPaths: string[] } }} input
 * @returns {Promise<{ decision: "approve" | "reject" | "invalidate" | "ignore" | "refuse", code?: string, record?: string }>}
 */
export async function decideProposal(input) {
  const { storage, id, command, actor, comment, now, current } = input;
  const refuse = (code) => ({ decision: "refuse", code });
  if (command !== "approve" && command !== "reject") return refuse("bad-command");
  if (!Number.isSafeInteger(now) || !Number.isInteger(comment) || comment < 1)
    return refuse("bad-input");
  if (!plain(current) || !plain(actor)) return refuse("bad-input");
  const found = await load(storage, id);
  if (found.refusal) return refuse(found.refusal);
  const { record } = found;
  const gap = liveGap(current, { full: command === "approve" });
  if (gap) return refuse(gap);
  if (current.pr !== record.pr) return refuse("wrong-pull-request");
  if (record.comments.includes(comment)) return { decision: "ignore", code: "replay" };

  if (record.state === "rejected") return refuse("rejected");
  if (record.state === "invalidated") return refuse("invalidated");
  if (record.state === "approved" && command === "approve") return refuse("already-approved");

  const why = command === "approve" ? staleness(record, current, now) : null;
  const keep = (next) => ({
    ...next,
    comments: [...record.comments, comment].slice(-COMMENTS_KEPT),
  });
  const save = (next) => commit(storage, id, keep(next), record.revision);
  if (why) {
    const failed = await save(closed(record, "invalidated", why, now));
    if (failed) return refuse(failed);
    return { decision: "invalidate", code: why };
  }
  const person = mayApprove(actor, { sensitive: command === "approve" && record.sensitive });
  if (!person.ok) return refuse(person.code);
  if (!LOGIN.test(String(actor.login))) return refuse("unauthorised");

  const base = {
    proposal: id,
    digest: record.patchDigest,
    head: record.head,
    approver: actor.login,
    comment,
    at: now,
  };
  if (command === "reject") {
    const line = renderCiRecord({ kind: "reject", ...base });
    const next = {
      ...closed(record, "rejected", "rejected", now),
      decision: { ...base, kind: "reject" },
    };
    const failed = await save(next);
    if (failed) return refuse(failed);
    return { decision: "reject", record: line };
  }
  const line = renderCiRecord({ kind: "grant", ...base, expires: record.expiresMs });
  const next = { ...record, state: "approved", decision: { ...base, kind: "grant" } };
  const failed = await save(next);
  if (failed) return refuse(failed);
  return { decision: "approve", record: line };
}

/**
 * The check a publisher makes immediately before writing: the approved proposal still stands
 * against the live head, policy and scope, and its approver still holds authority. On success
 * the stored patch comes back unchanged; a failure invalidates the proposal so it cannot be
 * tried again.
 * @param {{ storage: object, id: string, now: number, current: { pr: number, head: string, policy: object, allowedPaths: string[] }, authority: (login: string) => boolean | Promise<boolean> }} input
 * @returns {Promise<{ ok: true, patch: string, patchDigest: string, head: string, approver: string } | { ok: false, code: string }>}
 */
export async function recheckForPublication({ storage, id, now, current, authority }) {
  const no = (code) => ({ ok: false, code });
  if (!Number.isSafeInteger(now) || !plain(current) || typeof authority !== "function")
    return no("bad-input");
  const gap = liveGap(current, { full: true });
  if (gap) return no(gap);
  const found = await load(storage, id);
  if (found.refusal) return no(found.refusal);
  const { record } = found;
  if (current.pr !== record.pr) return no("wrong-pull-request");
  if (record.state !== "approved" || !record.decision) return no(record.state);
  const invalidate = async (code) => {
    const failed = await commit(
      storage,
      id,
      closed(record, "invalidated", code, now),
      record.revision,
    );
    return no(failed ?? code);
  };
  const why = staleness(record, current, now);
  if (why) return invalidate(why);
  let still;
  try {
    still = (await authority(record.decision.approver)) === true;
  } catch {
    still = false;
  }
  if (!still) return invalidate("authority-revoked");
  return {
    ok: true,
    patch: record.patch,
    patchDigest: record.patchDigest,
    head: record.head,
    approver: record.decision.approver,
  };
}

/**
 * Drop the patch of a proposal that is past its expiry and was never touched again, so nothing
 * is kept longer than its lifetime. A caller that lists its storage calls this for each id.
 * @returns {Promise<{ swept: boolean, code?: string }>}
 */
export async function sweepProposal({ storage, id, now }) {
  if (!Number.isSafeInteger(now)) return { swept: false, code: "bad-input" };
  const found = await load(storage, id);
  if (found.refusal) return { swept: false, code: found.refusal };
  const { record } = found;
  if (record.patch === null || now < record.expiresMs) return { swept: false, code: "live" };
  const failed = await commit(
    storage,
    id,
    closed(record, "invalidated", "expired", now),
    record.revision,
  );
  return failed ? { swept: false, code: failed } : { swept: true };
}
