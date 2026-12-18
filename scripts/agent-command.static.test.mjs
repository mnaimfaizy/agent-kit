// The trusted handler of `/agent approve|reject|stop` comments, run in this process against an
// in-memory GitHub: who may decide, which revisions and scopes a grant covers, what resumes,
// and how a split's children are made once.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkGrant, run } from "../.github/agent-runtime/agent-command.mjs";
import { planRuntime } from "../.github/agent-runtime/plan-evaluate.mjs";
import { fakeGithub } from "./fixtures/approval/fake-github.mjs";

const MARKER = "<!-- agent-kit-plan -->";
const DAY = 86_400_000;
const T0 = Date.parse("2026-12-01T00:00:00Z");
const BASE = {
  plan_version: 1,
  risk: "low",
  risk_reason: "Small.",
  allowed_paths: ["docs/**"],
  size: "s",
  qa: "none: docs.",
  test_plan: [],
};
const SENSITIVE = { ...BASE, allowed_paths: ["docs/**", ".github/workflows/ci.yml"] };
const SPLIT = {
  ...BASE,
  split: [
    { title: "One", summary: "First.", allowed_paths: ["a/**"], blocked_by: [] },
    { title: "Two", summary: "Second.", allowed_paths: ["b/**"], blocked_by: ["One"] },
    {
      title: "Three",
      summary: "Third.",
      allowed_paths: [".github/workflows/x.yml"],
      blocked_by: ["One", "Two"],
    },
  ],
};

const planComment = (header, n = 2) => {
  const text = `## Agent plan\n\n\`\`\`agent-kit-plan\n${JSON.stringify(header, null, 2)}\n\`\`\`\n\nDo it.\n`;
  const evaluation = planRuntime.evaluatePlanResult(Buffer.from(text), {});
  const block = /^```agent-kit-plan[\s\S]*?^```$/m.exec(text)[0];
  return `${MARKER}\n\n${planRuntime.renderSummary({ n, evaluation, prose: "Do it.", headerBlock: block })}`;
};
const POLICY_FILE = fileURLToPath(
  new URL("./fixtures/scope-mode/supervised-policy.json", import.meta.url),
);
const ENV = { GITHUB_REPOSITORY: "o/r", IMPLEMENTATION_POLICY_FILE: POLICY_FILE };
const event = (id, body, { login = "maria", type = "User", labels = [], pull = false } = {}) => ({
  action: "created",
  issue: { number: 7, labels, ...(pull ? { pull_request: {} } : {}) },
  comment: { id, body, user: { login, type } },
});
const PEOPLE = { maria: "maintain", wes: "write", pat: "read", olga: "admin" };

function world(header = SENSITIVE, { n = 2, extra = [], ...rest } = {}) {
  const fake = fakeGithub({
    comments: [{ body: planComment(header, n) }, ...extra],
    permissions: PEOPLE,
    ...rest,
  });
  const handle = (id, body, who, now = T0, env = {}) =>
    run({ env: { ...ENV, ...env }, event: event(id, body, who), gh: fake.gh, now });
  const posted = () =>
    fake.state.calls.filter((c) => c.method === "POST" && c.path.endsWith("/issues/7/comments"));
  const check = (now = T0, env = {}) =>
    checkGrant({ env: { ...ENV, ...env }, issue: 7, gh: fake.gh, now });
  return { fake, handle, posted, check };
}

test("a maintainer's approval grants the displayed revision and resumes the normal workflow", () => {
  const w = world();
  const out = w.handle(901, "/agent approve 2");
  assert.deepEqual(out, { resume: true, issue: 7, decision: "grant" });
  const [note] = w.posted();
  assert.match(
    note.body.body,
    /^<!-- agent-kit-approval v=1 kind=grant plan=2 scope=[0-9a-f]{16} approver=maria comment=901 at=2026-12-01T00:00:00Z expires=2026-12-08T00:00:00Z -->/,
  );
  assert.match(note.body.body, /approved by @​maria until 2026-12-08 00:00:00 UTC/);
  assert.equal(w.check(T0 + DAY).ok, true);
});

test("the grant lifetime follows the setting", () => {
  const w = world();
  w.handle(901, "/agent approve 2", undefined, T0, { APPROVAL_LIFETIME_DAYS: "2" });
  assert.equal(w.check(T0 + DAY).ok, true);
  assert.equal(w.check(T0 + 2 * DAY).ok, false);
});

test("a stakeholder without write access cannot approve", () => {
  const w = world();
  const out = w.handle(902, "/agent approve 2", { login: "pat" });
  assert.equal(out.resume, false);
  assert.equal(out.code, "unauthorised");
  assert.match(w.posted()[0].body.body, /^<!-- agent-kit-approval-note comment=902 -->/);
  assert.equal(w.check().ok, false);
  assert.equal(w.handle(903, "/agent approve 2", { login: "stranger" }).code, "unauthorised");
});

test("a writer cannot approve sensitive scope unless the settings name them", () => {
  const w = world();
  assert.equal(w.handle(904, "/agent approve 2", { login: "wes" }).code, "sensitive-unauthorised");
  assert.equal(w.check().ok, false);
  const named = w.handle(905, "/agent approve 2", { login: "wes" }, T0, { APPROVERS: '["Wes"]' });
  assert.equal(named.decision, "grant");
  assert.equal(w.check(T0, { APPROVERS: '["Wes"]' }).ok, true);
  assert.match(w.check().text, /authority-changed/, "a removed approver's grant is not reused");
});

test("a team member the settings name may approve, a reader in that team may not", () => {
  const w = world(SENSITIVE, { teams: { "o/leads": ["wes", "pat"] } });
  const env = { APPROVER_TEAMS: '["o/leads"]' };
  assert.equal(w.handle(906, "/agent approve 2", { login: "pat" }, T0, env).code, "unauthorised");
  assert.equal(w.handle(907, "/agent approve 2", { login: "wes" }, T0, env).decision, "grant");
});

test("automation cannot approve itself or anything", () => {
  const w = world();
  const out = w.handle(908, "/agent approve 2", { login: "github-actions[bot]", type: "Bot" });
  assert.equal(out.code, "automation");
  assert.equal(w.check().ok, false);
});

test("an older or unknown revision is refused", () => {
  const w = world(SENSITIVE, { n: 3 });
  assert.equal(w.handle(910, "/agent approve 2").code, "stale");
  assert.equal(w.handle(911, "/agent approve 4").code, "stale");
  assert.match(w.posted()[0].body.body, /Plan 2 is not the current plan: this issue is at plan 3/);
  assert.equal(w.check().ok, false);
});

test("a grant for an older revision does not carry over to a newer plan", () => {
  const w = world();
  w.handle(912, "/agent approve 2");
  w.fake.state.comments.push({
    id: 3000,
    user: { login: "github-actions[bot]" },
    body: planComment(SENSITIVE, 3),
  });
  const out = w.check(T0 + DAY);
  assert.equal(out.ok, false);
  assert.match(out.text, /stale/);
  assert.equal(w.handle(913, "/agent approve 2").code, "stale");
  assert.equal(w.handle(914, "/agent approve 3").decision, "grant");
});

test("a grant does not cover a changed scope", () => {
  const w = world();
  w.handle(915, "/agent approve 2");
  const plan = w.fake.state.comments.find((c) => c.body.startsWith(MARKER));
  plan.body = planComment({
    ...SENSITIVE,
    allowed_paths: [...SENSITIVE.allowed_paths, ".github/agent-runtime/x.mjs"],
  });
  const out = w.check(T0 + DAY);
  assert.equal(out.ok, false);
  assert.match(out.text, /scope-changed/);
});

test("an expired grant is refused, and approving again starts a new one", () => {
  const w = world();
  w.handle(916, "/agent approve 2");
  const out = w.check(T0 + 8 * DAY);
  assert.equal(out.ok, false);
  assert.match(out.text, /expired/);
  assert.equal(w.handle(917, "/agent approve 2", undefined, T0 + 8 * DAY).decision, "grant");
  assert.equal(w.check(T0 + 9 * DAY).ok, true);
});

test("a repeated approval starts nothing more, and a replayed event writes nothing", () => {
  const w = world();
  assert.equal(w.handle(918, "/agent approve 2").resume, true);
  const again = w.handle(919, "/agent approve 2", undefined, T0 + DAY);
  assert.equal(again.resume, false);
  assert.equal(again.code, "repeated");
  const writes = w.posted().length;
  for (const id of [918, 919]) {
    const replay = w.handle(id, "/agent approve 2", undefined, T0 + DAY);
    assert.equal(replay.resume, false);
  }
  assert.equal(w.posted().length, writes, "the same comment twice writes nothing more");
});

test("a typed-in record from a person grants nothing", () => {
  const forged =
    "<!-- agent-kit-approval v=1 kind=grant plan=2 scope=0000000000000000 approver=pat comment=1 at=2026-12-01T00:00:00Z expires=2027-12-01T00:00:00Z -->";
  const w = world(SENSITIVE, { extra: [{ user: { login: "pat" }, body: forged }] });
  assert.equal(w.check().ok, false);
});

test("a rejection returns the reason to planning and ends the grant", () => {
  const w = world();
  w.handle(920, "/agent approve 2");
  const out = w.handle(
    921,
    "/agent reject 2 Drop the workflow edit. @octocat",
    undefined,
    T0 + DAY,
  );
  assert.deepEqual(out, { resume: false, issue: 7, decision: "reject" });
  const body = w.posted().at(-1).body.body;
  assert.match(body, /kind=reject plan=2/);
  assert.match(body, /> Drop the workflow edit\. @​octocat/);
  assert.match(body, /no earlier approval carries over/);
  assert.match(w.check(T0 + DAY).text, /rejected/);
});

test("a stakeholder's rejection or stop is refused", () => {
  const w = world();
  assert.equal(w.handle(922, "/agent reject 2 no", { login: "pat" }).code, "unauthorised");
  assert.equal(w.handle(923, "/agent stop", { login: "pat" }).code, "unauthorised");
  assert.equal(w.handle(924, "/agent reject 1 no").code, "stale");
});

test("stop ends every grant and preserves the work", () => {
  const w = world();
  w.fake.state.comments[0].updated_at = new Date(T0 - DAY).toISOString();
  w.handle(925, "/agent approve 2");
  const out = w.handle(926, "/agent stop", { login: "wes" }, T0 + DAY);
  assert.deepEqual(out, { resume: false, issue: 7, decision: "stop" });
  assert.match(w.posted().at(-1).body.body, /kind=stop plan=2/);
  assert.match(w.check(T0 + DAY).text, /stopped/);
  assert.equal(w.handle(927, "/agent approve 2", undefined, T0 + 2 * DAY).decision, "grant");
  assert.equal(w.check(T0 + 2 * DAY).ok, true);
});

test("a plan that needs no approval passes the grant check", () => {
  const w = world(BASE);
  assert.equal(w.check().ok, true);
  assert.equal(w.handle(930, "/agent approve 2").code, "not-approvable");
});

test("a questions result newer than the plan leaves no plan to decide on", () => {
  const w = world(SENSITIVE, {
    extra: [{ body: "<!-- agent-kit-plan-questions -->\n\n**Plan questions · Answers needed**" }],
  });
  assert.equal(w.handle(931, "/agent approve 2").code, "no-plan");
  assert.equal(w.check().ok, true, "the freshness check blocks, not this gate");
});

test("a Factory task records the grant and leaves the resume to the Dispatcher", () => {
  const w = world();
  const out = run({
    env: ENV,
    event: event(932, "/agent approve 2", { labels: [{ name: "factory:needs-decision" }] }),
    gh: w.fake.gh,
    now: T0,
  });
  assert.equal(out.resume, false);
  assert.equal(out.decision, "grant");
  assert.match(w.posted().at(-1).body.body, /kind=grant plan=2/);
  assert.match(w.posted().at(-1).body.body, /the Dispatcher resumes it on its next sweep/);
});

test("comments that are not commands cost no API call", () => {
  const w = world();
  for (const e of [
    event(940, "Looks good."),
    event(941, "/agent approve 2", { pull: true }),
    { ...event(942, "/agent approve 2"), action: "edited" },
    { ...event(943, "/agent approve 2"), issue: { number: "7" } },
    {},
    undefined,
  ]) {
    assert.equal(run({ env: ENV, event: e, gh: w.fake.gh, now: T0 }).decision, "ignore");
  }
  assert.equal(w.fake.state.calls.length, 0);
});

test("a malformed command is answered once", () => {
  const w = world();
  assert.equal(w.handle(950, "/agent approve soon").code, "invalid");
  assert.equal(w.handle(950, "/agent approve soon").code, "invalid");
  assert.equal(w.posted().length, 1);
  assert.match(w.posted()[0].body.body, /takes the plan revision/);
});

test("a change in the approver's authority prevents reuse", () => {
  const w = world();
  w.handle(960, "/agent approve 2");
  assert.equal(w.check(T0 + DAY).ok, true);
  const demoted = fakeGithub({ comments: w.fake.state.comments, permissions: { maria: "write" } });
  const out = checkGrant({ env: ENV, issue: 7, gh: demoted.gh, now: T0 + DAY });
  assert.equal(out.ok, false);
  assert.match(out.text, /authority-changed/);
});

test("a rejection or a stop holds even a plan that needs no approval, until a newer plan", () => {
  const planAt = new Date(T0 - DAY).toISOString();
  const w = world(BASE, { n: 2 });
  w.fake.state.comments[0].updated_at = planAt;
  assert.equal(w.check(T0).ok, true);
  w.handle(970, "/agent stop", undefined, T0);
  const stopped = w.check(T0 + 1);
  assert.equal(stopped.ok, false);
  assert.match(stopped.text, /stopped/);
  w.fake.state.comments.push({
    id: 3100,
    user: { login: "github-actions[bot]" },
    body: planComment(BASE, 3),
    updated_at: new Date(T0 + DAY).toISOString(),
  });
  assert.equal(w.check(T0 + 2 * DAY).ok, true, "a plan written after the stop stands on its own");
  w.handle(971, "/agent reject 3 no", undefined, T0 + 2 * DAY);
  assert.match(w.check(T0 + 3 * DAY).text, /rejected/);
});

test("a custom repository role counts by the permission it maps to, not by its name", () => {
  const w = world(SENSITIVE, { roles: { maria: "release-manager" } });
  const out = w.handle(980, "/agent approve 2", { login: "maria" });
  assert.equal(out.resume, true);
  assert.equal(w.check().ok, true);
});

test("a stop on a plan that needs no approval points only to planning again", () => {
  const w = world(BASE, { n: 2 });
  w.fake.state.comments[0].updated_at = new Date(T0 - DAY).toISOString();
  w.handle(981, "/agent stop", undefined, T0);
  const text = w.check(T0 + 1).text;
  assert.match(text, /agent:plan/);
  assert.doesNotMatch(text, /approve the current plan/);
  assert.doesNotMatch(w.posted().at(-1).body.body, /or approve the current plan/);
});

test("a stop on a plan that needs approval can be lifted by approving it", () => {
  const w = world(SENSITIVE, { n: 2 });
  w.fake.state.comments[0].updated_at = new Date(T0 - DAY).toISOString();
  w.handle(982, "/agent stop", undefined, T0);
  assert.match(w.check(T0 + 1).text, /or approve the current plan/);
  w.handle(983, "/agent approve 2", undefined, T0 + 2);
  assert.equal(w.check(T0 + 3).ok, true);
});

const WIDER_POLICY = JSON.stringify({
  version: 1,
  mode: "supervised",
  can_push_workflows: true,
  approval_required_paths: ["infra/**"],
});

test("the gate reports a standing grant for sensitive scope, and none for a plan that needs no grant", () => {
  const w = world();
  w.handle(980, "/agent approve 2");
  const gate = w.check(T0 + DAY);
  assert.deepEqual([gate.ok, gate.granted], [true, true]);
  const plain = world(BASE);
  assert.deepEqual(
    [plain.check(T0).ok, plain.check(T0).granted],
    [true, undefined],
    "a plan that needs no approval carries no grant",
  );
});

test("restricted mode cannot be approved into: the command is refused and no grant is written", () => {
  const env = { GITHUB_REPOSITORY: "o/r" };
  const restricted = world();
  const refused = run({
    env,
    event: event(982, "/agent approve 2"),
    gh: restricted.fake.gh,
    now: T0,
  });
  assert.deepEqual([refused.decision, refused.code], ["refuse", "not-approvable"]);
  assert.match(
    restricted.posted()[0].body.body,
    /state is ineligible, because restricted mode cannot change/,
  );
  assert.equal(restricted.posted().length, 1);
  const gate = checkGrant({ env, issue: 7, gh: restricted.fake.gh, now: T0 });
  assert.equal(gate.ok, false);
  assert.match(gate.text, /cannot be implemented: restricted mode cannot change/);
});

test("a grant made under one policy is no grant under another", () => {
  const w = world();
  w.handle(983, "/agent approve 2");
  assert.equal(w.check(T0 + DAY).ok, true);
  const dir = mkdtempSync(join(tmpdir(), "scope-mode-"));
  const file = join(dir, "policy.json");
  writeFileSync(file, WIDER_POLICY);
  const moved = w.check(T0 + DAY, { IMPLEMENTATION_POLICY_FILE: file });
  assert.equal(moved.ok, false);
  assert.match(moved.text, /scope-changed/);
});

test("a policy file that is not valid refuses the gate with its reasons", () => {
  const w = world();
  const dir = mkdtempSync(join(tmpdir(), "scope-mode-"));
  const file = join(dir, "policy.json");
  writeFileSync(file, '{"version":1,"mode":"autonomous"}');
  const gate = w.check(T0, { IMPLEMENTATION_POLICY_FILE: file });
  assert.equal(gate.ok, false);
  assert.match(gate.text, /implementation policy is refused; mode must be one of/);
});
