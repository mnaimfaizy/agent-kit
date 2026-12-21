// What a proposal is for: a pull request, or an implementation branch with no pull request.
// Records written before targets existed still read, and the approver is stored by numeric id.

import assert from "node:assert/strict";
import { test } from "node:test";

import { memoryPatchStore } from "../cli/src/ci-recovery/patch-store.mjs";
import {
  PROPOSAL_ID,
  createProposal,
  decideProposal,
  isProposal,
  parseTarget,
  recheckForPublication,
  sameTarget,
  targetOf,
} from "../cli/src/ci-recovery/proposal.mjs";
import { isBranchName } from "../cli/src/ci-recovery/publish-git.mjs";
import { parseRequest, targetKey, targetKeys } from "../cli/src/ci-recovery/route.mjs";

const T0 = Date.parse("2026-12-19T00:00:00Z");
const HEAD = "a".repeat(40);
const POLICY = { workflows: ["CI"] };
const PATH = ["src/**"];
const PATCH =
  "diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-a\n+b\n";
const PR = { kind: "pull-request", pr: 7 };
const BRANCH = { kind: "branch", issue: 5, branch: "agent/issue-5" };
const WRITER = { login: "alice", id: 1001, permission: "write" };

function memory() {
  const map = new Map();
  return {
    secure: true,
    conditional: true,
    map,
    patches: memoryPatchStore(),
    async get(id) {
      return structuredClone(map.get(id));
    },
    async put(id, value, { expect } = {}) {
      if ((map.get(id)?.revision ?? null) !== expect) return false;
      map.set(id, structuredClone(value));
      return true;
    },
  };
}

const propose = (storage, extra = {}) =>
  createProposal({
    storage,
    patches: storage.patches,
    target: BRANCH,
    head: HEAD,
    patch: PATCH,
    allowedPaths: PATH,
    policy: POLICY,
    verification: { status: "verified" },
    now: T0,
    id: "prop-1",
    ...extra,
  });
const liveOf = (target, extra = {}) => ({
  target,
  head: HEAD,
  policy: POLICY,
  allowedPaths: PATH,
  ...extra,
});
const onBranch = (pullRequest = null, extra = {}) => liveOf({ ...BRANCH, pullRequest }, extra);
const decide = (storage, extra = {}) =>
  decideProposal({
    storage,
    patches: storage.patches,
    id: "prop-1",
    command: "approve",
    actor: WRITER,
    comment: 11,
    now: T0 + 1000,
    current: onBranch(),
    ...extra,
  });
const recheck = (storage, extra = {}) =>
  recheckForPublication({
    storage,
    patches: storage.patches,
    id: "prop-1",
    now: T0 + 2000,
    current: onBranch(),
    authority: () => true,
    ...extra,
  });

test("a target is a pull request or an issue and branch, and nothing else is kept", () => {
  assert.deepEqual(parseTarget({ ...PR, extra: 1 }), PR);
  assert.deepEqual(parseTarget({ ...BRANCH, pullRequest: null }), BRANCH);
  for (const bad of [
    null,
    [],
    {},
    { kind: "pull-request" },
    { kind: "pull-request", pr: 0 },
    { kind: "pull-request", pr: "7" },
    { kind: "branch", issue: 5 },
    { kind: "branch", issue: 0, branch: "fix" },
    { kind: "branch", issue: 5, branch: "../x" },
    { kind: "branch", issue: 5, branch: "a b" },
    { kind: "branch", issue: 5, branch: "x.lock" },
    { kind: "other", pr: 7 },
  ])
    assert.equal(parseTarget(bad), null, JSON.stringify(bad));
  assert.ok(sameTarget(PR, { ...PR }));
  assert.ok(sameTarget(BRANCH, { ...BRANCH, pullRequest: null }));
  assert.equal(sameTarget(PR, BRANCH), false);
  assert.equal(sameTarget(BRANCH, { ...BRANCH, branch: "other" }), false);
  assert.equal(sameTarget(BRANCH, { ...BRANCH, issue: 6 }), false);
});

test("the branch rule here is the publisher's own", () => {
  for (const name of [
    "feature",
    "agent/issue-9",
    "a.b-c",
    "",
    "-x",
    "a..b",
    "a b",
    "x.lock",
    "a//b",
    "a/",
    "a.",
    "$(x)",
    "a;b",
    "x".repeat(201),
    "x".repeat(200),
  ])
    assert.equal(
      parseTarget({ kind: "branch", issue: 1, branch: name }) !== null,
      isBranchName(name),
      name,
    );
});

test("a branch proposal records its issue and branch, and publishes to nothing else", async () => {
  const storage = memory();
  assert.equal((await propose(storage)).status, "stored");
  const record = storage.map.get("prop-1");
  assert.deepEqual(record.target, BRANCH);
  assert.equal(record.version, 3);
  assert.equal(Object.hasOwn(record, "pr"), false);
  assert.ok(isProposal(record));
  assert.equal((await decide(storage)).decision, "approve");
  assert.equal((await recheck(storage)).ok, true);
  for (const [current, code] of [
    [liveOf({ ...BRANCH, branch: "agent/other", pullRequest: null }), "wrong-target"],
    [liveOf({ ...BRANCH, issue: 6, pullRequest: null }), "wrong-target"],
    [liveOf({ ...PR }), "wrong-target"],
  ])
    assert.deepEqual(await recheck(storage, { current }), { ok: false, code });
  assert.equal(storage.map.get("prop-1").state, "approved");
});

test("a pull request that now exists for the branch stops the proposal, at approval and at publication", async () => {
  const pending = memory();
  await propose(pending);
  const refused = await decide(pending, { current: onBranch(9) });
  assert.deepEqual(refused, { decision: "refuse", code: "pull-request-exists" });
  assert.equal(pending.map.get("prop-1").state, "pending");

  const storage = memory();
  await propose(storage);
  await decide(storage);
  assert.deepEqual(await recheck(storage, { current: onBranch(9) }), {
    ok: false,
    code: "pull-request-exists",
  });
  // The live state said nothing about a pull request, so that is a refusal too.
  assert.deepEqual(await recheck(storage, { current: liveOf(BRANCH) }), {
    ok: false,
    code: "missing-pull-request-state",
  });
  assert.equal(storage.map.get("prop-1").state, "approved");
  assert.equal((await recheck(storage)).ok, true);
});

test("a proposal with a damaged target is damaged, never repaired", async () => {
  const storage = memory();
  await propose(storage);
  for (const target of [undefined, null, { kind: "branch", issue: 5 }, PR.pr])
    assert.equal(isProposal({ ...storage.map.get("prop-1"), target }), false);
});

test("a record written with the old pr field still reads, as a pull-request target", async () => {
  const storage = memory();
  await propose(storage, { target: PR });
  const { target, ...rest } = storage.map.get("prop-1");
  assert.deepEqual(target, PR);
  const old = { ...rest, version: 2, pr: 7 };
  storage.map.set("prop-1", old);
  assert.ok(isProposal(old));
  assert.deepEqual(targetOf(old), PR);
  assert.equal((await decide(storage, { current: liveOf(PR) })).decision, "approve");
  // Written back as it was read: the record keeps its own version and field.
  assert.equal(storage.map.get("prop-1").version, 2);
  assert.equal(storage.map.get("prop-1").pr, 7);
  const out = await recheck(storage, { current: liveOf(PR) });
  assert.equal(out.ok, true);
  assert.equal(
    (await recheck(storage, { current: liveOf({ ...PR, pr: 8 }) })).code,
    "wrong-target",
  );
  assert.equal((await recheck(storage, { current: onBranch() })).code, "wrong-target");
});

test("the authority check is given the stored decision: the approver, their id and the comment", async () => {
  const storage = memory();
  await propose(storage, { target: PR });
  await decide(storage, { current: liveOf(PR) });
  const seen = [];
  const out = await recheck(storage, {
    current: liveOf(PR),
    authority: (decision) => (seen.push(decision), true),
  });
  assert.equal(out.ok, true);
  assert.equal(seen[0].approverId, 1001);
  assert.equal(seen[0].comment, 11);
  assert.equal(out.approver, "alice");
});

test("the approver's numeric id is stored, and an approval without one is refused", async () => {
  const storage = memory();
  await propose(storage);
  const { id: _id, ...unidentified } = WRITER;
  assert.deepEqual(await decide(storage, { actor: unidentified }), {
    decision: "refuse",
    code: "unidentified-approver",
  });
  assert.deepEqual(await decide(storage, { actor: { ...WRITER, id: "1001" } }), {
    decision: "refuse",
    code: "unidentified-approver",
  });
  assert.equal(storage.map.get("prop-1").state, "pending");
  assert.equal((await decide(storage)).decision, "approve");
  assert.equal(storage.map.get("prop-1").decision.approverId, 1001);
});

test("an account GitHub types as a bot cannot approve, whatever its login", async () => {
  const storage = memory();
  await propose(storage);
  for (const actor of [
    { ...WRITER, type: "Bot" },
    { login: "ci[bot]", id: 9, permission: "admin" },
    { ...WRITER, automation: true },
  ])
    assert.equal((await decide(storage, { actor })).code, "automation");
  assert.equal(storage.map.get("prop-1").state, "pending");
  assert.equal((await decide(storage, { actor: { ...WRITER, type: "User" } })).decision, "approve");
});

test("a proposal id starts with a letter or a digit, as a record name must", async () => {
  for (const bad of ["_abc", "-abc", "abc", "a".repeat(65)])
    assert.equal(PROPOSAL_ID.test(bad), false, bad);
  for (const ok of ["abc1", "1abc", "a_b-", "a".repeat(64)])
    assert.equal(PROPOSAL_ID.test(ok), true, ok);
  assert.equal((await propose(memory(), { id: "_abc" })).reason, "bad-id");
  assert.equal(
    parseRequest({ type: "comment", body: "/agent approve-ci -abc" }).command,
    "invalid",
  );
  assert.equal(
    parseRequest({ type: "comment", body: "/agent approve-ci abc1" }).proposalId,
    "abc1",
  );
  // About one generated id in thirty-two would start with `_` or `-` without a retry.
  for (let i = 0; i < 400; i += 1) {
    const out = await propose(memory(), { id: undefined });
    assert.equal(out.status, "stored");
    assert.match(out.id, PROPOSAL_ID);
  }
});

test("a target with both a pull request and an issue has both stop keys", () => {
  assert.deepEqual(targetKeys({ pr: 4, issue: 9 }), [4, "issue-9"]);
  assert.deepEqual(targetKeys({ pr: null, issue: 9 }), ["issue-9"]);
  assert.deepEqual(targetKeys(null), []);
});

test("a stop is kept under the pull request, or under the issue when there is none", () => {
  assert.equal(targetKey(PR), 7);
  assert.equal(targetKey({ pr: 7 }), 7);
  assert.equal(targetKey(BRANCH), "issue-5");
  assert.equal(targetKey({ pr: null, issue: 5 }), "issue-5");
  for (const none of [null, undefined, {}, { pr: null }, { pr: 0, issue: 0 }, { issue: "5" }])
    assert.equal(targetKey(none), null);
});
