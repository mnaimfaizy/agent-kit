// Unit: writing a Response record over the fake API: every refusal sends no
// write, a lost or differing answer is unconfirmed, and at most one write, a
// comment create, is ever sent.

import assert from "node:assert/strict";
import { test } from "node:test";

import { readDestination } from "../../../skills/security-response/response-destination.mjs";
import { rebuild } from "../../../skills/security-response/response-rebuild.mjs";
import { recordBody, sha256 } from "../../../skills/security-response/response-records.mjs";
import { submitRecord } from "../../../skills/security-response/response-submit.mjs";
import {
  DESTINATION,
  ISSUE_BASE,
  OTHER,
  OWNER,
  PUBLISHER,
  SECOND,
  SOURCE,
  delivery,
  scenario,
  settings,
  sourcesOf,
} from "./fakes.mjs";

const occurrences = [
  { delivery: delivery(1), finding: 1 },
  { delivery: delivery(2), finding: 1 },
];
const RECORD = {
  kind: "evidence",
  scope: { source: SOURCE, concept: "alpha", occurrences },
  replaces: null,
  values: { outcome: "confirmed", rationale: "seen" },
};
const BODY = recordBody(RECORD);

function setUp(options) {
  const s = scenario(options);
  s.report(1, ["alpha"], 1);
  s.report(2, ["alpha"], 2);
  return s;
}
const submit = (api, extra = {}) =>
  submitRecord({
    api,
    settings: settings(),
    issue: ISSUE_BASE + 1,
    record: RECORD,
    approved: sha256(BODY),
    ...extra,
  });

test("recorded: one comment create, read back, which a rebuild then applies", async () => {
  const { api } = setUp();
  assert.deepEqual(await submit(api), { outcome: "recorded" });
  api.assertWrites(1);
  assert.ok(
    api.writes()[0].startsWith(`POST /repos/owner/reports/issues/${ISSUE_BASE + 1}/comments`),
  );
  const destination = await readDestination({ api, settings: settings() });
  const out = await rebuild({
    settings: settings(),
    destination,
    sources: sourcesOf(),
    board: null,
  });
  assert.equal(out.rows[0].records[0].result, "applied");
});

test("1: a body whose digest is not the approved one is refused with no request", async () => {
  const { api } = setUp();
  for (const approved of [sha256(`${BODY} `), "0".repeat(64)]) {
    assert.deepEqual(await submit(api, { approved }), { outcome: "refused" });
  }
  assert.deepEqual(await submit(api, { record: { ...RECORD, kind: "nope" } }), {
    outcome: "refused",
  });
  assert.equal(api.log.length, 0);
});

const refusals = {
  "2: a failed read of the user": (api) =>
    (api.behave.request = (req, real) =>
      req.path === "/user" ? { status: 500, headers: {}, body: {} } : real()),
  "2: an account not in operators": (api) => (api.login = OTHER),
  "2: the publisher, even when listed": (api, extra) => {
    api.login = PUBLISHER;
    extra.settings = settings({ operators: [{ account: PUBLISHER, from: 0 }] });
  },
  "3: a failed read of the repositories": (api) =>
    (api.behave.request = (req, real) =>
      req.path.startsWith("/user/repos") && req.path.includes("page=2")
        ? { status: 502, headers: {}, body: [] }
        : real()),
  "3: no repository with the id": (api) => (api.userRepos = api.userRepos.slice(0, 1)),
  "3: two repositories with the id": (api) =>
    api.userRepos.push({ id: DESTINATION, full_name: "owner/copy" }),
  "3: a read by name that gives another id": (api) => (api.repo.id = DESTINATION + 1),
  "3: an owner that is not a user": (api) => (api.repo.owner.type = "Organization"),
  "3: private, but another visibility": (api) => (api.repo.visibility = "internal"),
  "3: another owner": (api) => (api.repo.owner.id = OTHER),
  "3: not private": (api) => (api.repo.private = false),
  "3: a collaborator": (api) => api.collaborators.push({ id: SECOND }),
  "3: an invitation": (api) => api.invitations.push({ id: 1 }),
  "3: a deploy key": (api) => api.keys.push({ id: 1 }),
  "3: a webhook": (api) => api.hooks.push({ id: 1 }),
  "3: Actions on": (api) => (api.actions.enabled = true),
  "3: a failed reader": (api) =>
    (api.behave.request = (req, real) =>
      req.path.includes("/keys") ? { status: 403, headers: {}, body: {} } : real()),
  "4: a failed read of the issues": (api) =>
    (api.behave.request = (req, real) =>
      req.path.includes("/issues?") ? { status: 500, headers: {}, body: [] } : real()),
  "4: an issue that is not a report": (api, extra) => (extra.issue = ISSUE_BASE + 77),
  "4: a report without the first occurrence": (api, extra) => (extra.issue = ISSUE_BASE + 2),
  "4: a foreign report": (api) => (api.issues[0].user = { id: OTHER }),
};

for (const [name, change] of Object.entries(refusals)) {
  test(`refused with no write: ${name}`, async () => {
    const { api } = setUp({ pageSize: 1 });
    const extra = {};
    change(api, extra);
    assert.deepEqual(await submit(api, extra), { outcome: "refused" });
    api.assertWrites(0);
  });
}

test("4: an occurrence table B did not give its concept is refused", async () => {
  const s = setUp();
  s.report(3, ["beta"], 3);
  const record = {
    ...RECORD,
    scope: {
      ...RECORD.scope,
      occurrences: [
        { delivery: delivery(1), finding: 1 },
        { delivery: delivery(3), finding: 1 },
      ],
    },
  };
  assert.deepEqual(await submit(s.api, { record, approved: sha256(recordBody(record)) }), {
    outcome: "refused",
  });
  s.api.assertWrites(0);
});

test("4: a record whose scope names another source is refused, with no write", async () => {
  const s = setUp();
  const record = { ...RECORD, scope: { ...RECORD.scope, source: SOURCE + 1 } };
  assert.deepEqual(await submit(s.api, { record, approved: sha256(recordBody(record)) }), {
    outcome: "refused",
  });
  s.api.assertWrites(0);
});

test("4: an existing copy that passes C1 to C4 is recorded with no write; one by another author is not", async () => {
  const s = setUp();
  s.record(1, "evidence", "alpha", [], {}, { body: BODY, minute: 3 });
  assert.deepEqual(await submit(s.api), { outcome: "recorded" });
  s.api.assertWrites(0);
  const t = setUp();
  t.record(1, "evidence", "alpha", [], {}, { body: BODY, minute: 3, author: SECOND });
  t.record(1, "evidence", "alpha", [], {}, { body: BODY, minute: 4, updated: 0 });
  assert.deepEqual(await submit(t.api), { outcome: "recorded" });
  t.api.assertWrites(1);
});

const unconfirmed = {
  "a lost answer": (api) =>
    (api.behave.request = async (req, real) => {
      if (req.method === "POST") {
        await real();
        throw new Error("socket hang up");
      }
      return real();
    }),
  "another status": (api) =>
    (api.behave.request = (req, real) =>
      req.method === "POST" ? { status: 200, headers: {}, body: { id: 1 } } : real()),
  "a 200 for a comment that was written": (api) =>
    (api.behave.request = async (req, real) =>
      req.method === "POST" ? { ...(await real()), status: 200 } : real()),
  "an answer with no id": (api) =>
    (api.behave.request = async (req, real) =>
      req.method === "POST" ? { ...(await real()), body: {} } : real()),
  "a body changed on store": (api) =>
    (api.behave.request = async (req, real) =>
      req.method === "POST"
        ? Promise.resolve(real()).then((a) => {
            api.comments.get(ISSUE_BASE + 1).at(-1).body += "\n";
            return a;
          })
        : real()),
  "another author": (api) =>
    (api.behave.request = async (req, real) =>
      req.method === "POST"
        ? Promise.resolve(real()).then((a) => {
            api.comments.get(ISSUE_BASE + 1).at(-1).user = { id: SECOND };
            return a;
          })
        : real()),
  "an edit": (api) =>
    (api.behave.request = async (req, real) =>
      req.method === "POST"
        ? Promise.resolve(real()).then((a) => {
            api.comments.get(ISSUE_BASE + 1).at(-1).updated_at = "2030-01-01T00:00:00Z";
            return a;
          })
        : real()),
  "not in the listing": (api) =>
    (api.behave.request = async (req, real) => {
      const answer = await real();
      if (req.method === "GET" && req.path.includes(`/issues/${ISSUE_BASE + 1}/comments`))
        answer.body = [];
      return answer;
    }),
  "a failed read-back": (api) =>
    (api.behave.request = (req, real) =>
      req.method === "GET" && req.path.includes("/issues/comments/")
        ? { status: 500, headers: {}, body: {} }
        : real()),
  "an author not yet approved at its time": (api, extra) =>
    (extra.settings = settings({ operators: [{ account: OWNER, from: api.now + 1 }] })),
};

for (const [name, change] of Object.entries(unconfirmed)) {
  test(`unconfirmed after one write: ${name}`, async () => {
    const { api } = setUp();
    const extra = {};
    change(api, extra);
    assert.deepEqual(await submit(api, extra), { outcome: "unconfirmed" });
    api.assertWrites(1);
  });
}

test("the fake API fails a test on any write but one comment create", async () => {
  const { api } = setUp();
  await api.request({
    method: "PATCH",
    path: `/repos/owner/reports/issues/${ISSUE_BASE + 1}`,
    body: {},
  });
  await api.request({
    method: "POST",
    path: `/repos/owner/reports/issues/${ISSUE_BASE + 1}/comments`,
    body: { body: "x", extra: 1 },
  });
  assert.equal(api.forbidden.length, 2);
  assert.throws(() => api.assertWrites(2));
});

test("bad options are a TypeError before any request", async () => {
  const { api } = setUp();
  const bad = [{ issue: 0 }, { approved: "x" }, { settings: {} }, { api: {} }];
  for (const b of bad) await assert.rejects(submit(api, b), TypeError);
  assert.equal(api.log.length, 0);
});
