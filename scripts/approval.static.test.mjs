// The decision on one plan revision, as pure functions: the commands a comment may hold, who
// may approve, and when a grant stands. The runtime carries the same module whole.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  decideCommand,
  approvalDigest,
  lifetimeDays,
  mayApprove,
  parseAgentCommand,
  parseRecord,
  renderRecord,
  scopeDigest,
  standingGrant,
} from "../cli/src/plan/approval.mjs";
import * as carried from "../.github/agent-runtime/agent-command.mjs";

const COMMANDS = JSON.parse(
  readFileSync(new URL("./fixtures/approval/commands.json", import.meta.url), "utf8"),
);
const DAY = 86_400_000;
const T0 = Date.parse("2026-12-01T00:00:00Z");
const SCOPE_DIGEST = scopeDigest({ allowed_paths: ["docs/**"], risk: "low" });

test("the runtime carries the module whole", () => {
  const core = readFileSync(new URL("../cli/src/plan/approval.mjs", import.meta.url), "utf8");
  const runtime = readFileSync(
    new URL("../.github/agent-runtime/agent-command.mjs", import.meta.url),
    "utf8",
  );
  assert.ok(runtime.includes(core), "agent-command.mjs must hold cli/src/plan/approval.mjs");
});

for (const fixture of COMMANDS) {
  test(`command: ${fixture.name}`, () => {
    assert.deepEqual(parseAgentCommand(fixture.body), fixture.expect);
    assert.deepEqual(carried.parseAgentCommand(fixture.body), fixture.expect);
  });
}

test("a grant record round-trips and a lookalike is void", () => {
  const record = {
    kind: "grant",
    plan: 2,
    scope: SCOPE_DIGEST,
    approver: "alice",
    comment: 77,
    at: T0,
    expires: T0 + 7 * DAY,
  };
  const text = renderRecord(record);
  assert.deepEqual(parseRecord(`${text}\nApproved.`), record);
  assert.equal(parseRecord(`quoted: ${text}`), null, "a record starts the comment");
  assert.equal(parseRecord(text.replace("v=1", "v=2")), null);
  assert.equal(parseRecord(text.replace("kind=grant", "kind=stop")), null, "a stop has no expiry");
  assert.equal(parseRecord(text.replace(/ expires=\S+/, "")), null, "a grant has an expiry");
  assert.equal(parseRecord(text.replace("approver=alice", "approver=a b")), null);
  assert.throws(() => renderRecord({ ...record, approver: "a b" }), /login/);
  assert.throws(() => renderRecord({ ...record, scope: "nope" }), /scope/);
  assert.throws(() => renderRecord({ ...record, kind: "both" }), /kind/);
  assert.throws(() => renderRecord({ ...record, plan: 0 }), /revision/);
});

test("a scope digest follows the scope and not its order", () => {
  const a = scopeDigest({ allowed_paths: ["b/**", "a/**"], risk: "low" });
  assert.equal(a, scopeDigest({ allowed_paths: ["a/**", "b/**", "a/**"], risk: "low" }));
  assert.notEqual(a, scopeDigest({ allowed_paths: ["a/**"], risk: "low" }));
  assert.notEqual(a, scopeDigest({ allowed_paths: ["b/**", "a/**"], risk: "high" }));
  const split = (blocked) => ({
    allowed_paths: [],
    split: [
      { title: "One", allowed_paths: ["a/**"], blocked_by: [] },
      { title: "Two", allowed_paths: ["b/**"], blocked_by: blocked },
    ],
  });
  assert.notEqual(scopeDigest(split([])), scopeDigest(split(["One"])));
  assert.match(approvalDigest("x"), /^[0-9a-f]{16}$/);
  assert.match(scopeDigest(null), /^[0-9a-f]{16}$/);
});

test("a lifetime is a whole number of days from 1 to 90, else seven", () => {
  assert.equal(lifetimeDays(undefined), 7);
  assert.equal(lifetimeDays("14"), 14);
  assert.equal(lifetimeDays(30), 30);
  for (const bad of [0, -1, 91, 1.5, "x", "", null, "7d", NaN]) assert.equal(lifetimeDays(bad), 7);
});

test("who may approve", () => {
  const ordinary = { sensitive: false };
  const sensitive = { sensitive: true };
  assert.deepEqual(mayApprove({ login: "a", permission: "write" }, ordinary), { ok: true });
  assert.equal(mayApprove({ login: "a", permission: "read" }, ordinary).code, "unauthorised");
  assert.equal(mayApprove({ login: "a", permission: null }, ordinary).code, "unauthorised");
  assert.equal(mayApprove({ login: "a", permission: "triage" }, ordinary).code, "unauthorised");
  assert.equal(
    mayApprove({ login: "a", permission: "write" }, sensitive).code,
    "sensitive-unauthorised",
  );
  assert.equal(mayApprove({ login: "a", permission: "maintain" }, sensitive).ok, true);
  assert.equal(mayApprove({ login: "a", permission: "ADMIN" }, sensitive).ok, true);
  assert.equal(mayApprove({ login: "a", permission: "write", named: true }, sensitive).ok, true);
  assert.equal(
    mayApprove({ login: "a", permission: "read", named: true }, sensitive).code,
    "unauthorised",
    "a named approver still needs write access",
  );
  assert.equal(mayApprove({ login: "bot[bot]", permission: "admin" }, ordinary).code, "automation");
  assert.equal(
    mayApprove({ login: "a", permission: "admin", automation: true }, ordinary).code,
    "automation",
  );
});

const PLAN = { revision: 2, scope: SCOPE_DIGEST, outcome: "approval_required", sensitive: true };
const MAINTAINER = { login: "maria", permission: "maintain" };
const decide = (overrides) =>
  decideCommand({
    command: { kind: "approve", version: 2 },
    plan: PLAN,
    actor: MAINTAINER,
    records: [],
    comment: 10,
    now: T0,
    ...overrides,
  });

test("approve grants this revision and scope for seven days", () => {
  const out = decide();
  assert.equal(out.decision, "grant");
  assert.deepEqual(out.record, {
    kind: "grant",
    plan: 2,
    scope: SCOPE_DIGEST,
    approver: "maria",
    comment: 10,
    at: T0,
    expires: T0 + 7 * DAY,
  });
  assert.equal(decide({ lifetimeDays: "3" }).record.expires, T0 + 3 * DAY);
  assert.equal(decide({ lifetimeDays: "nonsense" }).record.expires, T0 + 7 * DAY);
});

test("approve is refused for a stale, unknown or missing revision", () => {
  const stale = decide({ command: { kind: "approve", version: 1 } });
  assert.equal(stale.code, "stale");
  assert.match(stale.message, /plan 1 is not the current plan.*plan 2.*\/agent approve 2/i);
  assert.equal(decide({ command: { kind: "approve", version: 3 } }).code, "stale");
  assert.equal(decide({ plan: null }).code, "no-plan");
});

test("approve is refused for an outcome that cannot be approved", () => {
  for (const outcome of ["eligible", "clarification_required", "ineligible"]) {
    const out = decide({ plan: { ...PLAN, outcome } });
    assert.equal(out.code, "not-approvable", outcome);
  }
});

test("a stakeholder without write access cannot approve, and a writer cannot approve sensitive scope", () => {
  assert.equal(decide({ actor: { login: "pat", permission: "read" } }).code, "unauthorised");
  assert.equal(decide({ actor: { login: "pat", permission: null } }).code, "unauthorised");
  assert.equal(
    decide({ actor: { login: "wes", permission: "write" } }).code,
    "sensitive-unauthorised",
  );
  assert.equal(
    decide({ actor: { login: "wes", permission: "write", named: true } }).decision,
    "grant",
  );
  assert.equal(decide({ actor: { login: "ci[bot]", permission: "admin" } }).code, "automation");
});

test("a writer may approve a split, which grants nothing sensitive", () => {
  const out = decide({
    plan: { ...PLAN, outcome: "split_required", sensitive: true },
    actor: { login: "wes", permission: "write" },
  });
  assert.equal(out.decision, "grant");
  assert.equal(out.split, true);
});

test("a repeated approval is refused while the grant stands, and a replayed comment is ignored", () => {
  const first = decide();
  const records = [first.record];
  const again = decide({ records, comment: 11, now: T0 + DAY });
  assert.equal(again.code, "repeated");
  assert.match(again.message, /already approved until 2026-12-08/);
  assert.deepEqual(decide({ records, comment: 10 }), { decision: "ignore", code: "replay" });
  const after = decide({ records, comment: 12, now: T0 + 8 * DAY });
  assert.equal(after.decision, "grant", "an expired grant is replaced by a new decision");
});

test("reject and stop need write access and are recorded", () => {
  const reject = decide({ command: { kind: "reject", version: 2, reason: "too wide" } });
  assert.equal(reject.decision, "reject");
  assert.equal(reject.reason, "too wide");
  assert.equal(reject.record.kind, "reject");
  assert.equal(
    decide({
      command: { kind: "reject", version: 1, reason: "" },
    }).code,
    "stale",
  );
  assert.equal(
    decide({
      command: { kind: "reject", version: 2, reason: "" },
      actor: { login: "pat", permission: "read" },
    }).code,
    "unauthorised",
  );
  const stop = decide({ command: { kind: "stop" } });
  assert.equal(stop.decision, "stop");
  assert.equal(stop.record.kind, "stop");
  assert.equal(decide({ command: { kind: "stop" }, plan: null }).decision, "stop");
  assert.equal(
    decide({ command: { kind: "stop" }, actor: { login: "pat", permission: "read" } }).code,
    "unauthorised",
  );
  assert.equal(
    decide({ command: { kind: "stop" }, actor: { login: "x[bot]" } }).code,
    "automation",
  );
});

test("a rejected revision is never approved, even after a stop", () => {
  const rejected = decide({ command: { kind: "reject", version: 2, reason: "no" } }).record;
  const stop = decide({ command: { kind: "stop" }, comment: 11 }).record;
  for (const records of [[rejected], [rejected, stop]]) {
    const out = decide({ records, comment: 12 });
    assert.equal(out.code, "rejected");
    assert.match(out.message, /rejected.*agent:plan/);
  }
  assert.equal(
    decide({ records: [{ ...rejected, plan: 1 }], comment: 13 }).decision,
    "grant",
    "a rejection of another revision does not bind this one",
  );
});

test("a login from an enterprise-managed account is a login", () => {
  const record = {
    kind: "stop",
    plan: 1,
    scope: null,
    approver: "octo_cat-corp",
    comment: 5,
    at: T0,
  };
  assert.equal(parseRecord(renderRecord(record)).approver, "octo_cat-corp");
});

test("an invalid command is refused with its reason, after the author is judged", () => {
  const out = decide({ command: { kind: "invalid", error: "a comment holds one command" } });
  assert.equal(out.code, "invalid");
  assert.match(out.message, /a comment holds one command\.$/);
});

const grantAt = (overrides = {}) => ({
  kind: "grant",
  plan: 2,
  scope: SCOPE_DIGEST,
  approver: "maria",
  comment: 10,
  at: T0,
  expires: T0 + 7 * DAY,
  ...overrides,
});
const stand = (records, plan = { revision: 2, scope: SCOPE_DIGEST }, use = { now: T0 + DAY }) =>
  standingGrant(records, plan, use);

test("a grant stands for its revision and scope until it expires", () => {
  assert.equal(stand([grantAt()]).ok, true);
  assert.equal(stand([]).code, "none");
  assert.equal(stand([grantAt()], undefined, { now: T0 + 7 * DAY }).code, "expired");
  assert.equal(stand([grantAt()], undefined, { now: T0 + 7 * DAY - 1 }).ok, true);
  assert.equal(stand([grantAt()], { revision: 3, scope: SCOPE_DIGEST }).code, "stale");
  assert.equal(stand([grantAt()], { revision: 2, scope: "f".repeat(16) }).code, "scope-changed");
  assert.equal(stand([null, grantAt()]).ok, true, "an unreadable record is skipped");
});

test("a rejection or a stop ends the grants before it, and a later grant stands again", () => {
  const reject = {
    kind: "reject",
    plan: 2,
    scope: SCOPE_DIGEST,
    approver: "maria",
    comment: 11,
    at: T0 + 1,
    expires: null,
  };
  const stop = {
    kind: "stop",
    plan: 2,
    scope: null,
    approver: "maria",
    comment: 12,
    at: T0 + 2,
    expires: null,
  };
  assert.equal(stand([grantAt(), reject]).code, "rejected");
  assert.equal(stand([grantAt(), stop]).code, "stopped");
  assert.equal(stand([grantAt(), stop, grantAt({ comment: 13 })]).ok, true);
  const olderStop = { ...stop, plan: 1 };
  assert.equal(
    stand([grantAt(), olderStop]).code,
    "stopped",
    "a stop ends every revision's grants",
  );
  assert.equal(
    stand([grantAt({ plan: 1 }), reject], { revision: 3, scope: SCOPE_DIGEST }).code,
    "stale",
  );
});

test("a change in the approver's authority prevents reuse", () => {
  assert.equal(stand([grantAt()], undefined, { now: T0 + DAY, authority: () => true }).ok, true);
  assert.equal(
    stand([grantAt()], undefined, { now: T0 + DAY, authority: (login) => login !== "maria" }).code,
    "authority-changed",
  );
});

test("the clock must be a time", () => {
  assert.throws(() => stand([grantAt()], undefined, { now: "soon" }), /now must be/);
});
