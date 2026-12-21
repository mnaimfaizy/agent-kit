import { createHash, randomBytes } from "node:crypto";

import { mayApprove } from "../plan/approval.mjs";
import { RULES } from "./verify.mjs";

export const PROPOSAL_VERSION = 3;
// Version 2 named a pull request in `pr`; it still reads, as a pull-request target.
const LEGACY_VERSION = 2;
export const MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;
// The first character is a letter or digit because the ref store refuses a record name that
// starts with `_` or `-`.
export const PROPOSAL_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$/;
// Where the patch lives, as the patch store named it: a reference, never the patch.
export const PATCH_REF = /^[A-Za-z0-9][A-Za-z0-9._:/=-]{0,199}$/;

const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const COMMENTS_KEPT = 20;
// The same rule as the publisher's branch check, kept here so this module imports no git code.
const BRANCH =
  /^(?!.*\.\.)(?!.*\/\/)(?!.*(?:\/|\.|\.lock)$)[A-Za-z0-9@_][A-Za-z0-9/_.#+,@()-]{0,199}$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,58})(?:\[bot\])?$/;
// The plan reader's marker is `agent-kit-approval`; this one differs before `v=` so neither
// parser can match the other's line.
const CI_RECORD =
  /^<!-- agent-kit-ci-approval v=1 kind=(grant|reject) proposal=([A-Za-z0-9][A-Za-z0-9_-]{3,63}) digest=([0-9a-f]{64}) head=([0-9a-f]{40}) approver=(\S+) comment=([1-9][0-9]*) at=(\S+?)(?: expires=(\S+?))? -->/;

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
const positive = (n) => Number.isSafeInteger(n) && n >= 1;

/**
 * The target in its stored shape, or null when it is not one: `{ kind: "pull-request", pr }` or
 * `{ kind: "branch", issue, branch }`. Nothing else is carried over.
 * @returns {{ kind: "pull-request", pr: number } | { kind: "branch", issue: number, branch: string } | null}
 */
export function parseTarget(value) {
  if (!plain(value)) return null;
  if (value.kind === "pull-request" && positive(value.pr))
    return { kind: "pull-request", pr: value.pr };
  if (
    value.kind === "branch" &&
    positive(value.issue) &&
    typeof value.branch === "string" &&
    BRANCH.test(value.branch)
  )
    return { kind: "branch", issue: value.issue, branch: value.branch };
  return null;
}

/** What a stored proposal or claim is for; a record that predates targets names its pull request. */
export const targetOf = (record) =>
  record.target === undefined
    ? parseTarget({ kind: "pull-request", pr: record.pr })
    : record.target;

/** Whether two targets name the same pull request, or the same issue and branch. */
export function sameTarget(a, b) {
  const x = parseTarget(a);
  const y = parseTarget(b);
  if (!x || !y || x.kind !== y.kind) return false;
  return x.kind === "pull-request" ? x.pr === y.pr : x.issue === y.issue && x.branch === y.branch;
}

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

const hasPatchStore = (patches) =>
  plain(patches) &&
  typeof patches.put === "function" &&
  typeof patches.get === "function" &&
  typeof patches.delete === "function";

// A patch that cannot be removed now still expires with its own lifetime, so a failure here
// changes nothing the record says.
async function dropPatch(patches, record) {
  if (!hasPatchStore(patches) || typeof record.patchRef !== "string") return;
  try {
    await patches.delete(record.patchRef);
  } catch {
    // Left to its own expiry.
  }
}

/**
 * The patch a proposal names, fetched and checked against its digest every time. A patch that is
 * missing, past its own expiry or changed is a refusal with its code, and the caller invalidates.
 * @returns {Promise<{ patch: string } | { code: "patch-missing" | "patch-expired" | "patch-changed" | "patch-unavailable" }>}
 */
async function fetchPatch(patches, record, now) {
  let held;
  try {
    held = hasPatchStore(patches) ? await patches.get(record.patchRef) : null;
  } catch {
    // A store that cannot be reached says nothing about the patch, so the proposal stands.
    return { code: "patch-unavailable" };
  }
  if (!plain(held) || typeof held.patch !== "string") return { code: "patch-missing" };
  if (!Number.isSafeInteger(held.expiresMs) || now >= held.expiresMs)
    return { code: "patch-expired" };
  if (sha256(held.patch) !== record.patchDigest) return { code: "patch-changed" };
  return { patch: held.patch };
}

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
  if (!plain(value) || ![PROPOSAL_VERSION, LEGACY_VERSION].includes(value.version)) return false;
  // A version 2 record without a readable `pr` still reads; it matches no live target, so it
  // never publishes.
  if (value.version === PROPOSAL_VERSION && parseTarget(value.target) === null) return false;
  if (!PROPOSAL_ID.test(value.id ?? "")) return false;
  if (!["pending", "approved", "rejected", "invalidated"].includes(value.state)) return false;
  if (!SHA.test(value.head ?? "") || !DIGEST.test(value.patchDigest ?? "")) return false;
  if (!DIGEST.test(value.scopeDigest ?? "") || !DIGEST.test(value.policyDigest ?? "")) return false;
  if (!Number.isSafeInteger(value.createdMs) || !Number.isSafeInteger(value.expiresMs))
    return false;
  if (!Number.isSafeInteger(value.revision) || value.revision < 1) return false;
  if (!Array.isArray(value.comments) || !plain(value.verification)) return false;
  // A record carrying patch text is refused: a patch lives only in the patch store.
  if (Object.hasOwn(value, "patch") || Object.hasOwn(value, "sensitive")) return false;
  if (value.state === "pending" || value.state === "approved")
    return (
      typeof value.patchRef === "string" &&
      PATCH_REF.test(value.patchRef) &&
      Array.isArray(value.allowedPaths)
    );
  return value.patchRef === null;
}

/**
 * Store a verified repair for approval: the record holds the patch's reference and digest, and the
 * patch goes to the patch store. Without secure storage or a patch store nothing is stored and only
 * the suggestion comes back, and so it does for a sensitive patch (`needs-approval`), which is
 * never stored and has no proposal to approve.
 * @param {{ storage: { secure: boolean, conditional: boolean, get: Function, put: Function }, patches: { put: Function, get: Function, delete: Function }, target: object, head: string, patch: string, allowedPaths: string[], policy: unknown, verification: { status: string, approvals?: object[] }, now: number, lifetimeMs?: number, id?: string }} input
 * @returns {Promise<{ status: "stored", id: string, expiresMs: number } | { status: "suggestion-only", patch: string, reasons: string[] } | { status: "refused", reason: string }>}
 */
export async function createProposal(input) {
  const { storage, patches, head, patch, allowedPaths, policy, verification, now } = input;
  const refuse = (reason) => ({ status: "refused", reason });
  const suggestion = (reason) => ({
    status: "suggestion-only",
    patch: String(patch ?? ""),
    reasons: [reason],
  });
  if (verification?.status === "needs-approval")
    return suggestion("a sensitive patch is never stored, so it is a suggestion only");
  if (!secure(storage) || !hasPatchStore(patches))
    return suggestion(
      "no secure storage is available, so nothing is stored and nothing can be approved",
    );
  const target = parseTarget(input.target);
  if (target === null) return refuse("bad-target");
  if (!SHA.test(head ?? "")) return refuse("bad-head");
  if (typeof patch !== "string" || patch === "") return refuse("empty-patch");
  if (!Array.isArray(allowedPaths)) return refuse("bad-scope");
  if (!plain(policy)) return refuse("bad-policy");
  if (!Number.isSafeInteger(now)) return refuse("bad-clock");
  if (verification?.status !== "verified") return refuse("not-verified");
  const asked = input.lifetimeMs;
  const lifetime =
    Number.isSafeInteger(asked) && asked > 0 ? Math.min(asked, MAX_LIFETIME_MS) : MAX_LIFETIME_MS;
  let id = input.id;
  // A random id may start with `_` or `-`, which no record name may.
  while (id === undefined) {
    const made = randomBytes(9).toString("base64url");
    if (PROPOSAL_ID.test(made)) id = made;
  }
  if (!PROPOSAL_ID.test(id)) return refuse("bad-id");
  const record = {
    version: PROPOSAL_VERSION,
    id,
    target,
    state: "pending",
    head,
    patchRef: null,
    patchDigest: sha256(patch),
    allowedPaths: [...allowedPaths].map(String),
    scopeDigest: scopeDigest(allowedPaths),
    policyDigest: digestOf(policy),
    verification: summarise(verification),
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
  let placed;
  try {
    placed = await patches.put({ patch, expiresMs: record.expiresMs });
  } catch {
    return refuse("patch-store-error");
  }
  if (!plain(placed) || typeof placed.ref !== "string" || !PATCH_REF.test(placed.ref))
    return refuse("patch-store-error");
  record.patchRef = placed.ref;
  const failed = await commit(storage, id, record, null);
  if (failed) {
    await dropPatch(patches, record);
    return refuse(failed === "storage-conflict" ? "id-taken" : failed);
  }
  return { status: "stored", id, expiresMs: record.expiresMs };
}

const closed = (record, state, code, now) => ({
  ...record,
  state,
  patchRef: null,
  invalidated: state === "invalidated" ? { code, atMs: now } : record.invalidated,
});

function liveGap(current, { full }) {
  const target = parseTarget(current.target);
  if (target === null) return "missing-target";
  // A pull request opened for the branch since the proposal was made takes over: the fork and stop
  // rules are kept by pull request, so the branch is not published to under the old target.
  if (target.kind === "branch") {
    if (current.target.pullRequest === undefined) return "missing-pull-request-state";
    if (current.target.pullRequest !== null) return "pull-request-exists";
  }
  if (!full) return null;
  if (!SHA.test(String(current.head ?? ""))) return "missing-head";
  if (!plain(current.policy)) return "missing-policy";
  if (!Array.isArray(current.allowedPaths)) return "missing-scope";
  return null;
}

/** The code that ends a stored proposal against the live state, or the patch it still stands on. */
async function standing(record, current, now, patches) {
  if (now >= record.expiresMs) return { code: "expired" };
  const fetched = await fetchPatch(patches, record, now);
  if (fetched.code) return fetched;
  if (current.head !== record.head) return { code: "branch-moved" };
  if (digestOf(current.policy) !== record.policyDigest) return { code: "policy-changed" };
  if (scopeDigest(current.allowedPaths) !== record.scopeDigest) return { code: "scope-changed" };
  return { patch: fetched.patch };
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
 * Approve or reject one proposal by id, from the pull request or issue it was made for. An approved,
 * unpublished proposal may still be rejected, which ends it. A proposal that no longer matches the live head, policy,
 * scope or its own patch is invalidated, whoever asks. Replays change nothing.
 * @param {{ storage: object, patches: object, id: string, command: "approve" | "reject", actor: { login: string, id: number, type?: string, permission?: string | null, automation?: boolean, named?: boolean }, comment: number, now: number, current: { target: object, head: string, policy: object, allowedPaths: string[] } }} input
 * @returns {Promise<{ decision: "approve" | "reject" | "invalidate" | "ignore" | "refuse", code?: string, record?: string }>}
 */
export async function decideProposal(input) {
  const { storage, patches, id, command, actor, comment, now, current } = input;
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
  if (command === "approve" && !hasPatchStore(patches)) return refuse("no-patch-store");
  if (!sameTarget(current.target, targetOf(record))) return refuse("wrong-target");
  if (record.comments.includes(comment)) return { decision: "ignore", code: "replay" };

  if (record.state === "rejected") return refuse("rejected");
  if (record.state === "invalidated") return refuse("invalidated");
  if (record.state === "approved" && command === "approve") return refuse("already-approved");

  const why = command === "approve" ? (await standing(record, current, now, patches)).code : null;
  const keep = (next) => ({
    ...next,
    comments: [...record.comments, comment].slice(-COMMENTS_KEPT),
  });
  const save = (next) => commit(storage, id, keep(next), record.revision);
  if (why === "patch-unavailable") return refuse(why);
  if (why) {
    const failed = await save(closed(record, "invalidated", why, now));
    if (failed) return refuse(failed);
    await dropPatch(patches, record);
    return { decision: "invalidate", code: why };
  }
  // A sensitive patch is never stored, so no proposal here asks for a maintainer.
  if (actor.type === "Bot") return refuse("automation");
  const person = mayApprove(actor, { sensitive: false });
  if (!person.ok) return refuse(person.code);
  if (!LOGIN.test(String(actor.login))) return refuse("unauthorised");
  // The login can be renamed and taken by another account; the numeric id cannot.
  if (!positive(actor.id)) return refuse("unidentified-approver");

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
      decision: { ...base, approverId: actor.id, kind: "reject" },
    };
    const failed = await save(next);
    if (failed) return refuse(failed);
    await dropPatch(patches, record);
    return { decision: "reject", record: line };
  }
  const line = renderCiRecord({ kind: "grant", ...base, expires: record.expiresMs });
  const next = {
    ...record,
    state: "approved",
    decision: { ...base, approverId: actor.id, kind: "grant" },
  };
  const failed = await save(next);
  if (failed) return refuse(failed);
  return { decision: "approve", record: line };
}

/**
 * The check a publisher makes immediately before writing: the approved proposal still stands
 * against the live head, policy and scope, and `authority` still stands behind the stored
 * decision. `authority` gets the decision and answers `true`, `false` (revoked, which closes the
 * proposal) or `{ code, final }`: a final answer closes the proposal under that code, and a
 * non-final one only refuses, for a reader that could not answer. On success
 * the patch comes back from the patch store, checked against its digest; a failure, a missing,
 * expired or changed patch included, invalidates the proposal so it cannot be tried again.
 * @param {{ storage: object, patches: object, id: string, now: number, current: { target: object, head: string, policy: object, allowedPaths: string[] }, authority: (decision: object) => boolean | { code: string, final: boolean } | Promise<boolean | { code: string, final: boolean }> }} input
 * @returns {Promise<{ ok: true, patch: string, patchDigest: string, head: string, approver: string, decision: object } | { ok: false, code: string }>}
 */
export async function recheckForPublication({ storage, patches, id, now, current, authority }) {
  const no = (code) => ({ ok: false, code });
  if (!Number.isSafeInteger(now) || !plain(current) || typeof authority !== "function")
    return no("bad-input");
  const gap = liveGap(current, { full: true });
  if (gap) return no(gap);
  // A store that was never given says nothing about the patch, so the proposal is left as it is.
  if (!hasPatchStore(patches)) return no("no-patch-store");
  const found = await load(storage, id);
  if (found.refusal) return no(found.refusal);
  const { record } = found;
  if (!sameTarget(current.target, targetOf(record))) return no("wrong-target");
  if (record.state !== "approved" || !record.decision) return no(record.state);
  const invalidate = async (code) => {
    const failed = await commit(
      storage,
      id,
      closed(record, "invalidated", code, now),
      record.revision,
    );
    // Once the record is closed nothing names the patch any more, so it goes now or not at all.
    if (!failed) await dropPatch(patches, record);
    return no(failed ?? code);
  };
  const stands = await standing(record, current, now, patches);
  if (stands.code === "patch-unavailable") return no(stands.code);
  if (stands.code) return invalidate(stands.code);
  let still;
  try {
    still = await authority(structuredClone(record.decision));
  } catch {
    still = false;
  }
  if (plain(still) && typeof still.code === "string")
    return still.final === true ? invalidate(still.code) : no(still.code);
  if (still !== true) return invalidate("authority-revoked");
  return {
    decision: record.decision,
    ok: true,
    patch: stands.patch,
    patchDigest: record.patchDigest,
    head: record.head,
    approver: record.decision.approver,
  };
}

/**
 * Invalidate a proposal that is past its expiry and was never touched again, and drop its patch,
 * so nothing is kept longer than its lifetime. A caller that lists its storage calls this for each id.
 * @returns {Promise<{ swept: boolean, code?: string }>}
 */
export async function sweepProposal({ storage, patches, id, now }) {
  if (!Number.isSafeInteger(now)) return { swept: false, code: "bad-input" };
  const found = await load(storage, id);
  if (found.refusal) return { swept: false, code: found.refusal };
  const { record } = found;
  if (record.patchRef === null || now < record.expiresMs) return { swept: false, code: "live" };
  const failed = await commit(
    storage,
    id,
    closed(record, "invalidated", "expired", now),
    record.revision,
  );
  if (failed) return { swept: false, code: failed };
  await dropPatch(patches, record);
  return { swept: true };
}
