// liveClaimsOf() (#717, part of #705): the pure read of what is running now, which the sweep and
// the Factory dashboard share. The sweep's own behaviour is the fixtures in factory-sweep-core.
import assert from "node:assert/strict";
import { test } from "node:test";

import { liveClaimsOf } from "../cli/src/factory/sweep/sweep-core.mjs";

const ENGINE = { name: "workflow", identity: "github-actions[bot]" };
const NOW = "2026-12-02T10:00:00Z";
const HEAD = "c".repeat(40);

const claimBody = ({
  nonce = "n1",
  stage = "build",
  attempt = 1,
  run = "900",
  expires = "2026-12-02T12:00:00Z",
  released,
  engine = "workflow",
}) =>
  `<!-- factory:claim v=1 engine=${engine} claim=${nonce} stage=${stage} attempt=${attempt} run=${run} expires=${expires}${released ? ` released=${released}` : ""} -->`;

const comment = (id, body, extra = {}) => ({
  id,
  author: "github-actions[bot]",
  body,
  createdAt: "2026-12-02T09:50:00Z",
  ...extra,
});

const issue = (number, comments, extra = {}) => ({
  number,
  title: `Issue ${number}`,
  labels: ["factory:building"],
  comments,
  ...extra,
});

const live = (issues, config, statuses) =>
  liveClaimsOf({ read: { issues, statuses }, config, now: NOW, engine: ENGINE });

test("a live Claim is listed with what the dashboard shows", () => {
  const out = live([issue(7, [comment(1, claimBody({ run: "901", nonce: "abc" }))])]);
  assert.deepEqual(out.claims, [
    {
      issue: 7,
      title: "Issue 7",
      stage: "build",
      attempt: 1,
      engine: "workflow",
      claim: "abc",
      run: "901",
      claimedAt: "2026-12-02T09:50:00Z",
      expiresAt: "2026-12-02T12:00:00Z",
      overdue: false,
    },
  ]);
  assert.deepEqual(out.checks, []);
});

test("a released, an expired and a voided Claim are not live", () => {
  const out = live([
    issue(1, [comment(1, claimBody({ released: "done" }))]),
    issue(2, [comment(1, claimBody({ expires: "2026-12-02T10:00:00Z" }))]),
    issue(3, [
      comment(1, claimBody({}), { lastEditedAt: "2026-12-02T09:55:00Z", editor: "mallory" }),
    ]),
  ]);
  assert.deepEqual(out.claims, []);
});

test("a Claim by another identity or another engine is not live", () => {
  const out = live([
    issue(1, [comment(1, claimBody({}), { author: "mallory" })]),
    issue(2, [comment(1, claimBody({ engine: "orchestrate" }))]),
  ]);
  assert.deepEqual(out.claims, []);
});

test("a pending Stage check on a task in checking is listed, by Stage", () => {
  const checking = issue(5, [comment(1, claimBody({ released: "done" }))], {
    labels: ["factory:checking"],
    pulls: [{ number: 50, state: "OPEN", branch: "factory/5/attempt-1", head: HEAD }],
  });
  const statuses = {
    [HEAD]: [
      { context: "factory/qa", state: "success", creator: "github-actions[bot]" },
      {
        context: "factory/security",
        state: "pending",
        creator: "github-actions[bot]",
        createdAt: "2026-12-02T09:45:00Z",
      },
    ],
  };
  const out = live([checking], undefined, statuses);
  assert.deepEqual(out.claims, []);
  assert.deepEqual(out.checks, [
    {
      issue: 5,
      title: "Issue 5",
      stage: "security",
      head: HEAD,
      pendingSince: "2026-12-02T09:45:00Z",
      overdue: false,
    },
  ]);
  // Someone else's pending check is no evidence.
  const other = { [HEAD]: [{ context: "factory/qa", state: "pending", creator: "mallory" }] };
  assert.deepEqual(live([checking], undefined, other).checks, []);
});

test("a Claim past its Stage's minutes is overdue, one within it is not, and nothing is released", () => {
  // The default review Stage runs 30 minutes: claimed 40 minutes ago is overdue.
  const config = { limits: { review: { minutes: 30 }, plan: { minutes: 60 } } };
  const out = live(
    [
      issue(1, [comment(1, claimBody({ stage: "review" }), { createdAt: "2026-12-02T09:20:00Z" })]),
      issue(2, [comment(1, claimBody({ stage: "review" }), { createdAt: "2026-12-02T09:50:00Z" })]),
      issue(3, [comment(1, claimBody({ stage: "plan" }), { createdAt: "2026-12-02T09:20:00Z" })]),
    ],
    config,
  );
  assert.deepEqual(
    out.claims.map((c) => [c.issue, c.overdue]),
    [
      [1, true],
      [2, false],
      [3, false],
    ],
  );
});

test("a build Claim is overdue by its Task size's minutes, the largest when no plan is readable", () => {
  const config = {
    limits: { build: { s: { minutes: 10 }, m: { minutes: 20 }, l: { minutes: 90 } } },
  };
  const out = live(
    [issue(1, [comment(1, claimBody({}), { createdAt: "2026-12-02T09:00:00Z" })])],
    config,
  );
  // 60 minutes old, no plan: the largest row (90) applies.
  assert.equal(out.claims[0].overdue, false);
  const tight = {
    limits: { build: { s: { minutes: 10 }, m: { minutes: 20 }, l: { minutes: 30 } } },
  };
  assert.equal(
    live([issue(1, [comment(1, claimBody({}), { createdAt: "2026-12-02T09:00:00Z" })])], tight)
      .claims[0].overdue,
    true,
  );
});

test("a pending check past its Stage's minutes is overdue; a paused task lists no check", () => {
  const pulls = [{ number: 50, state: "OPEN", branch: "factory/5/attempt-1", head: HEAD }];
  const statuses = {
    [HEAD]: [
      {
        context: "factory/qa",
        state: "pending",
        creator: "github-actions[bot]",
        createdAt: "2026-12-02T08:00:00Z",
      },
    ],
  };
  const base = { labels: ["factory:checking"], pulls };
  const claims = [comment(1, claimBody({ released: "done" }))];
  const config = { limits: { qa: { minutes: 30 } } };
  assert.equal(live([issue(5, claims, base)], config, statuses).checks[0].overdue, true);
  const paused = { ...base, labels: ["factory:checking", "factory:paused"] };
  assert.deepEqual(live([issue(5, claims, paused)], config, statuses).checks, []);
});
