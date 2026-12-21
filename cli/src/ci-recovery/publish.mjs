import { randomBytes } from "node:crypto";

import { inspectPatch } from "./verify.mjs";
import {
  PROPOSAL_ID,
  parseTarget,
  recheckForPublication,
  sameTarget,
  targetOf,
} from "./proposal.mjs";
import { isBranchName, PublishGitError } from "./publish-git.mjs";
import {
  approvalRefusal,
  budgetRefusal,
  patchFacts,
  policyVerdict,
  rangeRefusal,
  riskRefusal,
  treeRefusal,
} from "./publish-checks.mjs";
import { checkPublication, targetKeys } from "./route.mjs";

// Stored version 1 claims carry `pr`, not `target`, and must keep reading.
export const CLAIM_VERSION = 2;
export const CLAIM_LEASE_MS = 10 * 60 * 1000;

const SHA = /^[0-9a-f]{40}$/;
const WRITERS = new Set(["write", "maintain", "admin"]);
const STATES = ["claimed", "pushing", "pushed", "complete", "released"];
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export const claimKey = (id) => `${id}-publication`;

/** Whether a stored value is a claim this module wrote. A damaged one is never repaired. */
export function isClaim(value) {
  if (!plain(value) || ![1, CLAIM_VERSION].includes(value.version)) return false;
  if (value.kind !== "ci-publication") return false;
  if (!PROPOSAL_ID.test(value.id ?? "") || !STATES.includes(value.state)) return false;
  if (
    value.version === 1 ? !Number.isInteger(value.pr) || value.pr < 1 : !parseTarget(value.target)
  )
    return false;
  if (!SHA.test(value.head ?? "") || !SHA.test(value.commit ?? "")) return false;
  if (typeof value.branch !== "string" || typeof value.holder !== "string") return false;
  if (!Number.isSafeInteger(value.claimedMs) || !Number.isSafeInteger(value.dateMs)) return false;
  if (!Number.isSafeInteger(value.revision) || value.revision < 1) return false;
  return typeof value.refreshed === "boolean" && typeof value.ci === "boolean";
}

const messageFor = (id, digest) =>
  `fix: apply the approved CI correction ${id}\n\nProposal ${id}, patch digest ${digest}.\n`;

async function readClaim(storage, id) {
  let value;
  try {
    value = await storage.get(claimKey(id));
  } catch {
    return { refusal: "storage-error" };
  }
  if (value === undefined || value === null) return { claim: null };
  return isClaim(value) && value.id === id ? { claim: value } : { refusal: "damaged-claim" };
}

// A store that ignores `expect` would let two publishers both win, so only a literal `true`
// counts as written.
async function writeClaim(storage, next, expect) {
  try {
    const wrote = await storage.put(
      claimKey(next.id),
      { ...next, revision: (expect ?? 0) + 1 },
      { expect },
    );
    return wrote === true ? { claim: { ...next, revision: (expect ?? 0) + 1 } } : { lost: true };
  } catch {
    return { lost: true };
  }
}

function checkInput(input) {
  const { storage, id, branch } = input;
  const target = parseTarget(input.target);
  if (!plain(storage) || storage.secure !== true || storage.conditional !== true)
    return "no-secure-storage";
  if (!PROPOSAL_ID.test(String(id))) return "bad-id";
  if (target === null) return "bad-target";
  if (!isBranchName(branch)) return "bad-branch";
  // The branch is the one the proposal was made for, not an argument that could name another.
  if (target.kind === "branch" && branch !== target.branch) return "wrong-target";
  // A branch with no pull request has none to refresh.
  const needed = ["live", "permission", "readComment", "requestCi", "clock"];
  if (target.kind === "pull-request") needed.push("refresh");
  for (const name of needed) if (typeof input[name] !== "function") return "bad-input";
  if (!plain(input.git)) return "bad-input";
  if (!plain(input.patches)) return "no-patch-store";
  return null;
}

/**
 * Every check made before a push, in one place, so the check after the claim is the same as the
 * one before it. Returns what the push needs, or the refusal.
 */
async function gate(input, now) {
  const { storage, id } = input;
  const target = parseTarget(input.target);
  const no = (code, extra = {}) => ({ ok: false, code, ...extra });
  let live;
  try {
    live = await input.live();
  } catch {
    return no("live-unreadable");
  }
  if (!plain(live) || !plain(live.state) || !SHA.test(String(live.baseSha ?? "")))
    return no("live-unreadable");
  // Before anything can close the proposal: a call for another target must only be refused.
  if (!sameTarget(live.target, target)) return no("wrong-target");
  // The approval is read back from GitHub every time: the stored decision names a comment and an
  // account, and only the comment itself says who wrote what.
  let approver = null;
  const authority = async (decision) => {
    let comment;
    try {
      comment = await input.readComment(decision.comment);
    } catch {
      return { code: "approval-unreadable", final: false };
    }
    const thread = target.kind === "branch" ? target.issue : target.pr;
    const refusal = approvalRefusal(comment, { proposal: id, decision, thread });
    // A comment the reader says does not exist may be a lookup that failed, so it only refuses.
    if (refusal === "approval-unreadable" || refusal === "approval-missing")
      return { code: refusal, final: false };
    if (refusal) return { code: refusal, final: true };
    let permission;
    try {
      permission = await input.permission(comment.author.login);
    } catch {
      return { code: "approval-unreadable", final: false };
    }
    approver = { login: comment.author.login, permission };
    return WRITERS.has(permission);
  };
  const current = {
    target: live.target,
    head: live.head,
    policy: live.policy,
    allowedPaths: live.allowedPaths,
  };
  const re = await recheckForPublication({
    storage,
    patches: input.patches,
    id,
    now,
    current,
    authority,
  });
  if (!re.ok) return no(re.code);

  const found = patchFacts(re.patch);
  if (!found.facts) return no(found.code);
  const { facts } = found;

  const permission = approver?.permission ?? null;
  // A branch of this repository has no fork to be.
  const fork = target.kind === "branch" ? false : live.fork !== false;
  // A pull request opened for an implementation branch may be stopped under its issue, which only
  // the caller's trusted records name; the stored target for a pull request does not.
  const keys = targetKeys({
    pr: target.pr,
    issue: target.kind === "branch" ? target.issue : live.issue,
  });
  const route = checkPublication(live.state, keys, {
    proposalHead: re.head,
    currentHead: live.head,
    // Expiry was decided by the recheck above, from the stored proposal.
    expiresMs: Number.MAX_SAFE_INTEGER,
    provenance: { fork },
    approverPermission: permission,
    now,
  });
  if (!route.publish) return no("not-permitted", { reasons: route.reasons });

  if (!plain(live.resolved)) return no("policy-unreadable");
  const verdict = policyVerdict(live.resolved, {
    workflow: live.workflow,
    fork,
    facts,
    targetKind: target.kind,
  });
  if (!verdict.allowed) return no("policy-refused", { count: verdict.reasons.length });
  const restrictions = live.resolved.policy?.restrictions ?? {};
  const inspected = inspectPatch({
    patch: re.patch,
    allowedPaths: live.allowedPaths,
    protectedPaths: restrictions.protectedPaths ?? [],
    maxFiles: restrictions.maxFiles,
    maxLines: restrictions.maxLines,
  });
  if (inspected.verdict === "rejected") return no("verification-rejected");

  const budget = await budgetRefusal(live.budget ?? {});
  if (budget) return no(budget);
  return {
    ok: true,
    live,
    facts,
    patch: re.patch,
    patchDigest: re.patchDigest,
    head: re.head,
    restrictions,
  };
}

/** The built commit, checked against the approved patch, the range and the Risk tier. */
function verifyBuilt(input, checked, built) {
  const { git } = input;
  const { live, facts, restrictions } = checked;
  const treeFault = treeRefusal(built, facts);
  if (treeFault) return treeFault;
  let range;
  let changed;
  try {
    range = git.range(live.baseSha, built.commit);
    changed = git.changed(live.baseSha, built.commit);
  } catch {
    return "git-unavailable";
  }
  const people = new Set(
    Array.isArray(live.personCommits)
      ? live.personCommits.filter((sha) => typeof sha === "string" && SHA.test(sha))
      : [],
  );
  const scope = rangeRefusal(range, {
    allowedPaths: live.allowedPaths,
    protectedPaths: restrictions.protectedPaths ?? [],
    people,
  });
  if (scope) return scope;
  return riskRefusal({
    tier: live.risk?.tier,
    rulesText: live.risk?.rulesText,
    paths: changed.paths,
    lines: changed.lines,
  });
}

// A `pushing` claim says a push may have reached the remote, so only a definite refusal of that
// push frees it; any other release could let a retry publish a second time.
async function release(storage, claim, code, now, { refused = false } = {}) {
  if (claim.state === "pushed") return;
  if (claim.state === "pushing" && !refused) return;
  await writeClaim(
    storage,
    { ...claim, state: "released", failure: code, claimedMs: now },
    claim.revision,
  );
}

async function afterPush(input, claim) {
  const { storage } = input;
  const target = targetOf(claim);
  let held = claim;
  const step = async (flag, run) => {
    if (held[flag]) return true;
    let done = false;
    try {
      done = await run();
    } catch {
      done = false;
    }
    if (!done) return false;
    const wrote = await writeClaim(
      storage,
      { ...held, [flag]: true, claimedMs: input.clock() },
      held.revision,
    );
    if (wrote.lost) return "lost";
    held = wrote.claim;
    return true;
  };

  const refreshed = await step("refreshed", async () => {
    const out = await input.refresh({ pr: target.pr });
    if (out?.result !== "refreshed" && out?.result !== "unchanged") return false;
    // A pull request GitHub still shows at the old head has not been reassessed for the new one.
    return typeof out.head === "string" && out.head !== held.head;
  });
  if (refreshed === "lost") return { status: "in-progress", commit: held.commit };
  const requested = await step("ci", async () => {
    if (!refreshed) return false;
    const asked =
      target.kind === "pull-request"
        ? { target, pr: target.pr, head: held.commit }
        : { target, head: held.commit };
    return (await input.requestCi(asked)) === true;
  });
  if (requested === "lost") return { status: "in-progress", commit: held.commit };
  if (!held.refreshed || !held.ci) {
    const pending = [...(held.refreshed ? [] : ["refresh"]), ...(held.ci ? [] : ["ci"])];
    // No step is running now and the push cannot repeat, so the next retry may finish at once.
    const given = await writeClaim(storage, { ...held, claimedMs: 0 }, held.revision);
    if (given.lost) return { status: "in-progress", commit: held.commit };
    return { status: "pushed-incomplete", commit: held.commit, pending };
  }
  const done = await writeClaim(
    storage,
    { ...held, state: "complete", claimedMs: input.clock() },
    held.revision,
  );
  if (done.lost) return { status: "in-progress", commit: held.commit };
  return { status: "published", commit: held.commit };
}

// The caller holds the claim. Nothing here pushes twice: the branch is asked first, and the
// commit is the one the claim names.
async function proceed(input, claim) {
  const { storage, git, branch } = input;
  const refuse = async (code, extra, held = claim, options) => {
    await release(storage, held, code, input.clock(), options);
    return { status: "refused", code, ...extra };
  };
  try {
    const landed = claim.state === "pushed" || git.landed(branch, claim.commit);
    // A push was about to start, the branch does not show it, and a person may have moved the
    // branch back since: publishing again could be a second publication, so a person decides.
    if (!landed && claim.state === "pushing")
      return { status: "refused", code: "push-unconfirmed" };
    if (landed) {
      let held = claim;
      if (held.state !== "pushed") {
        const wrote = await writeClaim(
          storage,
          { ...held, state: "pushed", claimedMs: input.clock() },
          held.revision,
        );
        if (wrote.lost) return { status: "in-progress", commit: held.commit };
        held = wrote.claim;
      }
      return await afterPush(input, held);
    }
    const now = input.clock();
    const checked = await gate(input, now);
    if (!checked.ok) return await refuse(checked.code, { reasons: checked.reasons });
    if (checked.head !== claim.head) return await refuse("branch-moved");

    // Rebuilt every time: the checks below must run on the live state whether or not the
    // object is already in this checkout.
    const built = git.build({
      head: claim.head,
      patch: checked.patch,
      message: messageFor(claim.id, checked.patchDigest),
      dateMs: claim.dateMs,
    });
    if (built.commit !== claim.commit) return await refuse("commit-mismatch");
    const fault = verifyBuilt(input, checked, built);
    if (fault) return await refuse(fault);
    if (git.tip(branch) !== claim.head) return await refuse("branch-moved");
    const intent = await writeClaim(
      storage,
      { ...claim, state: "pushing", claimedMs: input.clock() },
      claim.revision,
    );
    if (intent.lost) return { status: "in-progress", commit: claim.commit };
    const pushed = git.push({ branch, commit: claim.commit, expect: claim.head });
    if (pushed !== "pushed" && !git.landed(branch, claim.commit)) {
      if (pushed === "rejected")
        return await refuse("branch-moved", {}, intent.claim, { refused: true });
      return { status: "refused", code: "push-unconfirmed" };
    }
    const wrote = await writeClaim(
      storage,
      { ...intent.claim, state: "pushed", claimedMs: input.clock() },
      intent.claim.revision,
    );
    if (wrote.lost) return { status: "in-progress", commit: claim.commit };
    return await afterPush(input, wrote.claim);
  } catch (error) {
    const code = error instanceof PublishGitError ? "git-unavailable" : "publish-failed";
    return refuse(code);
  }
}

async function acquire(input, previous) {
  const { storage, id, branch, git } = input;
  const target = parseTarget(input.target);
  const now = input.clock();
  // A release that raced a push must not hide a commit that landed: the head the proposal was
  // approved at is gone, so the gate below would refuse for good.
  if (previous) {
    let landed = false;
    try {
      landed = git.landed(branch, previous.commit);
    } catch {
      return { status: "refused", code: "git-unavailable" };
    }
    if (landed) {
      const taken = await writeClaim(
        storage,
        {
          ...previous,
          state: "claimed",
          holder: randomBytes(9).toString("base64url"),
          claimedMs: now,
        },
        previous.revision,
      );
      return taken.lost ? { lost: true } : proceed(input, taken.claim);
    }
  }
  const checked = await gate(input, now);
  if (!checked.ok) return { status: "refused", code: checked.code, reasons: checked.reasons };
  // The same head and patch rebuild the same commit, so a stalled earlier holder and this one
  // push one commit between them.
  const dateMs =
    previous?.head === checked.head && previous?.patchDigest === checked.patchDigest
      ? previous.dateMs
      : now;
  let built;
  try {
    built = git.build({
      head: checked.head,
      patch: checked.patch,
      message: messageFor(id, checked.patchDigest),
      dateMs,
    });
  } catch (error) {
    return {
      status: "refused",
      code: error instanceof PublishGitError ? error.code : "publish-failed",
    };
  }
  const fault = verifyBuilt(input, checked, built);
  if (fault) return { status: "refused", code: fault };
  const wrote = await writeClaim(
    storage,
    {
      version: CLAIM_VERSION,
      kind: "ci-publication",
      id,
      target,
      branch,
      head: checked.head,
      patchDigest: checked.patchDigest,
      commit: built.commit,
      dateMs,
      holder: randomBytes(9).toString("base64url"),
      state: "claimed",
      claimedMs: now,
      // Nothing is refreshed for a branch: no pull request shows it.
      refreshed: target.kind === "branch",
      ci: false,
      failure: null,
    },
    previous?.revision ?? null,
  );
  if (wrote.lost) return { lost: true };
  return proceed(input, wrote.claim);
}

/**
 * Publish an approved CI correction to the pull request's own branch, or to an implementation
 * branch that has no pull request, at most once. The claim is
 * a conditional write of this module's own record, so of any number of publishers one wins; the
 * rest see `in-progress` until the claim's lease runs out, and then one of them takes over by the
 * same conditional write. A refusal releases the claim, a lease expires, and the branch itself
 * says whether the commit landed. A claim whose push outcome is unknown stays `pushing`, and a
 * retry answers `push-unconfirmed` for that proposal until the commit shows on the branch; if
 * the correction is still wanted, a person approves a new proposal, which has its own claim.
 *
 * The person's approval is read back through `readComment` before every push, whatever the
 * stored record says. Nothing here calls a model or any GitHub write: the readers, the refresh and
 * the CI request are injected. A branch target is not refreshed, and its CI request has no pull
 * request in it.
 * @param {{ storage: object, patches: object, id: string, target: { kind: "pull-request", pr: number } | { kind: "branch", issue: number, branch: string }, branch: string, git: object, clock: () => number, live: () => Promise<object>, permission: (login: string) => Promise<string>, readComment: (id: number) => Promise<{ id: number, issue: number, body: string, author: { id: number, login: string, type: string }, createdAt: string, updatedAt: string } | null>, refresh?: (input: { pr: number }) => Promise<{ result: string, head?: string }>, requestCi: (input: { target: object, pr?: number, head: string }) => Promise<boolean>, leaseMs?: number }} input
 * @returns {Promise<{ status: "published" | "already-published" | "in-progress" | "pushed-incomplete" | "refused", commit?: string, code?: string, pending?: string[] }>}
 */
export async function publishCorrection(input) {
  const bad = checkInput(input);
  if (bad) return { status: "refused", code: bad };
  try {
    return await publishChecked(input);
  } catch {
    return { status: "refused", code: "publish-failed" };
  }
}

async function publishChecked(input) {
  const lease =
    Number.isSafeInteger(input.leaseMs) && input.leaseMs > 0 ? input.leaseMs : CLAIM_LEASE_MS;
  for (let tries = 0; tries < 3; tries += 1) {
    const found = await readClaim(input.storage, input.id);
    if (found.refusal) return { status: "refused", code: found.refusal };
    const { claim } = found;
    let out;
    if (claim === null || claim.state === "released") {
      out = await acquire(input, claim);
    } else if (!sameTarget(targetOf(claim), input.target) || claim.branch !== input.branch) {
      return { status: "refused", code: "wrong-target" };
    } else if (claim.state === "complete") {
      return { status: "already-published", commit: claim.commit };
    } else if (input.clock() < claim.claimedMs + lease) {
      return { status: "in-progress", commit: claim.commit };
    } else {
      const taken = await writeClaim(
        input.storage,
        {
          ...claim,
          holder: randomBytes(9).toString("base64url"),
          claimedMs: input.clock(),
        },
        claim.revision,
      );
      out = taken.lost ? { lost: true } : await proceed(input, taken.claim);
    }
    if (!out.lost) return out;
  }
  return { status: "in-progress" };
}
