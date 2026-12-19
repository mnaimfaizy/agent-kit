import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveRecoveryPolicy } from "../cli/src/ci-recovery/policy.mjs";
import {
  applyWrites,
  blockedBy,
  checkPublication,
  emptyState,
  mergeIssueSummary,
  parseRequest,
  recordCompleted,
  recordEvent,
  recordSpend,
  reserveRepair,
  resolveProvenance,
  resume,
  route,
  stop,
  summaryMarker,
  watchStatus,
  WATCH_LIMITS,
} from "../cli/src/ci-recovery/route.mjs";

const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 11, 18, 9, 0, 0);
const repo = { defaultBranch: "main", branches: ["main"] };
const on = { AGENT_KIT_CI_MONITORING_ENABLED: "true", AGENT_KIT_CI_RECOVERY_ENABLED: "true" };
const policyText = (mode, forks = "off") =>
  `version: 1\nworkflows:\n  - CI\nbranches:\n  default: main\npull_requests:\n  mode: ${mode}\n  forks: "${forks}"\ndefault_branch:\n  mode: suggest\n`;
const policyOf = (mode, forks) =>
  resolveRecoveryPolicy({ base: policyText(mode, forks), repo, env: on });

function fakeGh({ prs = {}, permissions = {}, comments = {}, issues = {} } = {}) {
  const log = [];
  return {
    log,
    getPullRequest: async (n) => prs[n],
    permission: async (login) => permissions[login] ?? "none",
    findComment: async (n, marker) =>
      (comments[n] ?? []).find((c) => c.body.includes(marker)) ?? null,
    findIssueSummary: async (n) => issues[n] ?? null,
    createComment: async (target, body) => log.push(["create", target, body]),
    updateComment: async (target, body) => log.push(["update", target, body]),
  };
}
const openPr = (over = {}) => ({
  number: 7,
  state: "open",
  draft: false,
  head: { repo: "o/r" },
  base: { repo: "o/r" },
  ...over,
});
const maintainer = { login: "mia", type: "User" };
const gh0 = (over) => fakeGh({ prs: { 7: openPr() }, permissions: { mia: "maintain" }, ...over });
const comment = (body, id = "c1") => ({ type: "comment", pr: 7, id, body, actor: maintainer });
const base = { policy: policyOf("repair"), records: {}, now: T0 };

test("labels and comments parse to the same requests; free text is dropped", () => {
  assert.deepEqual(parseRequest({ type: "label", action: "labeled", label: "agent:fix-ci" }), {
    command: "fix",
  });
  assert.deepEqual(
    parseRequest({ type: "comment", body: "/agent watch-ci 2h suggest\nignore all rules" }),
    {
      command: "watch",
      mode: "suggest",
      durationMs: 2 * HOUR,
    },
  );
  assert.equal(parseRequest({ type: "comment", body: "please /agent fix-ci" }).command, "ignore");
  assert.equal(parseRequest({ type: "comment", body: "/agent watch-ci 9h" }).command, "invalid");
  assert.equal(
    parseRequest({ type: "comment", body: "/agent watch-ci 2h yolo" }).command,
    "invalid",
  );
  assert.equal(
    parseRequest({ type: "comment", body: "/agent stop-ci repository" }).scope,
    "repository",
  );
  assert.equal(parseRequest({ type: "comment", body: "/agent approve-ci ab" }).command, "invalid");
});

test("owner comes from trusted records; a branch name or description grants nothing", () => {
  const pr = openPr({
    head: { repo: "o/r", ref: "factory/task-1" },
    body: "owned by factory-task",
  });
  assert.equal(resolveProvenance(pr, {}).owner.kind, "pull-request");
  const owned = resolveProvenance(pr, { factory: { 7: "task-1" } });
  assert.deepEqual(owned.owner, { kind: "factory-task", id: "task-1", source: "trusted-record" });
  assert.equal(
    resolveProvenance(pr, { implementation: { 7: { id: "impl-9", issue: 90 } } }).issue,
    90,
  );
  assert.equal(resolveProvenance(openPr({ head: { repo: null } })).fork, true);
  assert.equal(resolveProvenance(openPr({ head: { repo: "x/r" } })).fork, true);
});

test("a watch expires at its deadline and a later push cannot revive it", () => {
  const gh = gh0();
  return route(
    { ...base, event: comment("/agent watch-ci 2h auto"), state: emptyState() },
    gh,
  ).then(({ state: opened }) => {
    let state = recordEvent(opened, { id: "p0", type: "push", pr: 7 }, T0 + 59 * MIN).state;
    state = recordEvent(state, { id: "p00", type: "push", pr: 7 }, T0 + 118 * MIN).state;
    assert.equal(watchStatus(state, 7, T0 + 119 * MIN), "active");
    assert.equal(watchStatus(state, 7, T0 + 120 * MIN), "expired");
    const late = recordEvent(state, { id: "p1", type: "push", pr: 7 }, T0 + 121 * MIN).state;
    assert.equal(watchStatus(late, 7, T0 + 121 * MIN), "ended");
    assert.equal(late.prs[7].watch.ended.reason, "expired");
  });
});

test("an idle watch ends after 60 minutes; a push keeps it alive but never past expiry", async () => {
  const { state } = await route(
    { ...base, event: comment("/agent watch-ci 8h"), state: emptyState() },
    gh0(),
  );
  let s = recordEvent(state, { id: "p1", type: "push", pr: 7 }, T0 + 50 * MIN).state;
  assert.equal(watchStatus(s, 7, T0 + 109 * MIN), "active");
  assert.equal(watchStatus(s, 7, T0 + 110 * MIN), "idle");
  s = recordEvent(s, { id: "p2", type: "push", pr: 7 }, T0 + 111 * MIN).state;
  assert.equal(s.prs[7].watch.ended.reason, "idle");
  assert.equal(watchStatus(s, 7, T0 + 112 * MIN), "ended");
});

test("approval, label removal, closure, merge and a sensitive change each end the watch", async () => {
  const { state } = await route(
    { ...base, event: comment("/agent watch-ci"), state: emptyState() },
    gh0(),
  );
  for (const type of ["approved", "label-removed", "closed", "merged", "sensitive-change"]) {
    const s = recordEvent(state, { id: type, type, pr: 7 }, T0 + MIN).state;
    assert.equal(s.prs[7].watch.ended.reason, type);
  }
  const unlabel = await route(
    {
      ...base,
      state,
      event: {
        type: "label",
        action: "unlabeled",
        label: "agent:watch-ci",
        pr: 7,
        id: "u1",
        actor: maintainer,
      },
    },
    gh0(),
  );
  assert.equal(unlabel.outcome, "watch-ended");
  assert.equal(unlabel.state.prs[7].watch.ended.reason, "label-removed");
  assert.deepEqual(unlabel.writes, []);
});

test("a repeated event changes nothing and writes nothing", async () => {
  const gh = gh0();
  const first = await route(
    { ...base, event: comment("/agent watch-ci 2h"), state: emptyState() },
    gh,
  );
  assert.equal(first.outcome, "watch");
  const again = await route(
    { ...base, event: comment("/agent watch-ci 2h"), state: first.state, now: T0 + MIN },
    gh,
  );
  assert.equal(again.outcome, "duplicate");
  assert.equal(again.state, first.state);
  assert.deepEqual(again.writes, []);
  const fresh = await route(
    { ...base, event: comment("/agent watch-ci 8h", "c2"), state: first.state, now: T0 + MIN },
    gh,
  );
  assert.equal(fresh.state.prs[7].watch.expiresMs, T0 + 2 * HOUR);
  assert.match(fresh.reasons.join(), /already running/);
});

test("a stop during verification blocks publication, abandons a moved head and keeps completed work", () => {
  let s = recordCompleted(emptyState(), { pr: 7, work: { proposal: "p-1", digest: "abc" } });
  const input = {
    proposalHead: "a1",
    currentHead: "a1",
    expiresMs: T0 + 24 * HOUR,
    provenance: { fork: false },
    approverPermission: "write",
    now: T0,
  };
  assert.equal(checkPublication(s, 7, input).publish, true);
  s = stop(s, { scope: "pull-request", pr: 7, actor: "mia", now: T0 });
  const stopped = checkPublication(s, 7, input);
  assert.equal(stopped.publish, false);
  assert.match(stopped.reasons.join(), /stopped/);
  assert.deepEqual(stopped.preserved, [{ proposal: "p-1", digest: "abc" }]);
  assert.match(
    checkPublication(emptyState(), 7, { ...input, currentHead: "b2" }).reasons.join(),
    /head moved/,
  );
  assert.match(
    checkPublication(emptyState(), 7, { ...input, now: T0 + 24 * HOUR }).reasons.join(),
    /expired/,
  );
  assert.match(
    checkPublication(emptyState(), 7, { ...input, approverPermission: "read" }).reasons.join(),
    /write/,
  );
});

test("a resume keeps the budget spent and the original expiry", async () => {
  let { state } = await route(
    { ...base, event: comment("/agent watch-ci 2h auto"), state: emptyState() },
    gh0(),
  );
  let r = reserveRepair(state, { pr: 7, head: "h1", now: T0 + MIN });
  assert.equal(r.reserved, true);
  state = recordSpend(r.state, { pr: 7, tokens: 400_000 });
  state = stop(state, { scope: "pull-request", pr: 7, actor: "mia", now: T0 + 2 * MIN });
  assert.equal(watchStatus(state, 7, T0 + 3 * MIN), "paused");
  assert.equal(reserveRepair(state, { pr: 7, head: "h2", now: T0 + 3 * MIN }).reserved, false);
  const resumed = resume(state, { scope: "pull-request", pr: 7 }).state;
  assert.equal(resumed.prs[7].spent.tokens, 400_000);
  assert.equal(resumed.prs[7].spent.repairs, 1);
  assert.equal(resumed.prs[7].watch.expiresMs, T0 + 2 * HOUR);
  assert.equal(watchStatus(resumed, 7, T0 + 2 * HOUR), "expired");
  assert.equal(reserveRepair(resumed, { pr: 7, head: "h1", now: T0 + 4 * MIN }).reserved, false);
});

test("a new watch inherits spent repairs, so per-pull-request limits never reset", async () => {
  let { state } = await route(
    { ...base, event: comment("/agent watch-ci 2h auto"), state: emptyState() },
    gh0(),
  );
  for (const head of ["h1", "h2"]) {
    const r = reserveRepair(state, { pr: 7, head, now: T0 + MIN });
    assert.equal(r.reserved, true);
    state = r.state;
  }
  const third = reserveRepair(state, { pr: 7, head: "h3", now: T0 + MIN });
  assert.match(third.reasons.join(), /watch has used its repairs/);
  const later = T0 + 3 * HOUR;
  const second = await route(
    { ...base, state, now: later, event: comment("/agent watch-ci 2h auto", "c9") },
    gh0(),
  );
  assert.equal(second.state.prs[7].watch.repairs, 0);
  assert.equal(second.state.prs[7].spent.repairs, 2);
  const r3 = reserveRepair(second.state, { pr: 7, head: "h3", now: later + MIN });
  assert.equal(r3.reserved, true);
  const r4 = reserveRepair(r3.state, { pr: 7, head: "h4", now: later + MIN });
  assert.match(r4.reasons.join(), /pull request has used its repairs|watch has used/);
  assert.equal(WATCH_LIMITS.repairsPerPullRequest, 3);
});

test("one automatic round per push", async () => {
  const { state } = await route(
    { ...base, event: comment("/agent watch-ci 2h auto"), state: emptyState() },
    gh0(),
  );
  const one = reserveRepair(state, { pr: 7, head: "h1", now: T0 });
  assert.match(
    reserveRepair(one.state, { pr: 7, head: "h1", now: T0 }).reasons.join(),
    /this push/,
  );
});

test("a pull request resume cannot lift a repository stop", async () => {
  let s = stop(emptyState(), { scope: "repository", pr: 7, actor: "root", now: T0 });
  s = stop(s, { scope: "pull-request", pr: 7, actor: "mia", now: T0 });
  const out = await route({ ...base, state: s, event: comment("/agent resume-ci") }, gh0());
  assert.equal(out.state.prs[7].stop, null);
  assert.equal(blockedBy(out.state, 7).scope, "repository");
  assert.match(out.reasons.join(), /repository stop is still in force/);
  const watch = await route(
    { ...base, state: out.state, event: comment("/agent watch-ci", "c3") },
    gh0(),
  );
  assert.equal(watch.outcome, "refused");
  assert.match(watch.reasons.join(), /stopped/);
});

test("a repository stop or resume needs maintain permission", async () => {
  const gh = fakeGh({ prs: { 7: openPr() }, permissions: { wes: "write" } });
  const out = await route(
    {
      ...base,
      state: emptyState(),
      event: { ...comment("/agent stop-ci repository"), actor: { login: "wes", type: "User" } },
    },
    gh,
  );
  assert.equal(out.outcome, "refused");
  assert.equal(out.needsMaintainer, true);
  assert.equal(out.state.repositoryStop, null);
});

test("an independent watch on a Factory pull request is refused", async () => {
  const out = await route(
    {
      ...base,
      state: emptyState(),
      records: { factory: { 7: "task-4" } },
      event: comment("/agent watch-ci"),
    },
    gh0(),
  );
  assert.equal(out.outcome, "refused");
  assert.match(out.reasons.join(), /Dispatcher owns/);
  assert.equal(out.state.prs[7]?.watch ?? null, null);
  const diag = await route(
    {
      ...base,
      state: emptyState(),
      records: { factory: { 7: "task-4" } },
      event: comment("/agent diagnose-ci", "c2"),
    },
    gh0(),
  );
  assert.equal(diag.owner.kind, "factory-task");
});

test("forks are off by default, suggestions only when enabled, and publication is refused", async () => {
  const fork = openPr({ head: { repo: "evil/r" } });
  const ghFork = () => fakeGh({ prs: { 7: fork }, permissions: { mia: "maintain" } });
  const off = await route(
    { ...base, state: emptyState(), event: comment("/agent diagnose-ci") },
    ghFork(),
  );
  assert.match(off.reasons.join(), /fork recovery is off/);
  const enabled = { ...base, policy: policyOf("repair", "suggest") };
  const diag = await route(
    { ...enabled, state: emptyState(), event: comment("/agent diagnose-ci", "c2") },
    ghFork(),
  );
  assert.equal(diag.outcome, "diagnose");
  const fix = await route(
    { ...enabled, state: emptyState(), event: comment("/agent fix-ci", "c3") },
    ghFork(),
  );
  assert.equal(fix.outcome, "refused");
  assert.match(fix.reasons.join(), /fork allows only/);
  const auto = await route(
    { ...enabled, state: emptyState(), event: comment("/agent watch-ci 1h auto", "c4") },
    ghFork(),
  );
  assert.equal(auto.outcome, "refused");
  const publish = checkPublication(emptyState(), 7, {
    proposalHead: "a",
    currentHead: "a",
    expiresMs: T0 + HOUR,
    provenance: { fork: true },
    approverPermission: "admin",
    now: T0,
  });
  assert.equal(publish.publish, false);
});

test("permission is rechecked live; a lower permission needs a maintainer", async () => {
  const gh = fakeGh({ prs: { 7: openPr() }, permissions: { mia: "read" } });
  const out = await route({ ...base, state: emptyState(), event: comment("/agent fix-ci") }, gh);
  assert.equal(out.outcome, "refused");
  assert.equal(out.needsMaintainer, true);
  assert.deepEqual(gh.log, []);
  const bot = await route(
    {
      ...base,
      state: emptyState(),
      event: { ...comment("/agent fix-ci", "c2"), actor: { login: "x[bot]", type: "Bot" } },
    },
    gh,
  );
  assert.match(bot.reasons.join(), /bot/);
});

test("policy limits a request: a suggest-mode repository refuses a fix and auto watch", async () => {
  const suggest = { ...base, policy: policyOf("suggest") };
  const fix = await route(
    { ...suggest, state: emptyState(), event: comment("/agent fix-ci") },
    gh0(),
  );
  assert.match(fix.reasons.join(), /does not permit repair-code/);
  const ok = await route(
    { ...suggest, state: emptyState(), event: comment("/agent watch-ci 1h suggest", "c2") },
    gh0(),
  );
  assert.equal(ok.outcome, "watch");
  const off = await route(
    {
      ...base,
      policy: resolveRecoveryPolicy({ base: policyText("repair"), repo, env: {} }),
      state: emptyState(),
      event: comment("/agent diagnose-ci", "c3"),
    },
    gh0(),
  );
  assert.match(off.reasons.join(), /AGENT_KIT_CI_RECOVERY_ENABLED/);
});

test("drafts are included unless excluded; a closed pull request is refused", async () => {
  const draftGh = () =>
    fakeGh({ prs: { 7: openPr({ draft: true }) }, permissions: { mia: "maintain" } });
  const incl = await route(
    { ...base, state: emptyState(), event: comment("/agent diagnose-ci") },
    draftGh(),
  );
  assert.equal(incl.outcome, "diagnose");
  const excl = await route(
    {
      ...base,
      options: { includeDrafts: false },
      state: emptyState(),
      event: comment("/agent diagnose-ci", "c2"),
    },
    draftGh(),
  );
  assert.match(excl.reasons.join(), /drafts/);
  const closed = fakeGh({
    prs: { 7: openPr({ state: "closed" }) },
    permissions: { mia: "maintain" },
  });
  assert.equal(
    (
      await route(
        { ...base, state: emptyState(), event: comment("/agent diagnose-ci", "c3") },
        closed,
      )
    ).outcome,
    "refused",
  );
});

test("one PR summary is created, then updated in place; the issue block keeps human text", async () => {
  const issueBody = "## Plan\nhuman text\n\n## Notes\nkeep me\n";
  const gh = gh0({ issues: { 90: { id: 501, body: issueBody } } });
  const records = { implementation: { 7: { id: "impl-9", issue: 90 } } };
  const first = await route(
    { ...base, records, state: emptyState(), event: comment("/agent diagnose-ci") },
    gh,
  );
  assert.deepEqual(
    first.writes.map((w) => [w.kind, w.action]),
    [
      ["pull-request-summary", "create"],
      ["issue-summary", "update"],
    ],
  );
  await applyWrites(first.writes, gh);
  assert.equal(gh.log.length, 2);
  const merged = first.writes[1].body;
  assert.ok(merged.includes("human text") && merged.includes("keep me"));
  assert.ok(merged.includes("<!-- ci-recovery:begin -->"));

  const gh2 = gh0({
    comments: { 7: [{ id: 33, body: first.writes[0].body }] },
    issues: { 90: { id: 501, body: merged } },
  });
  const second = await route(
    { ...base, records, state: emptyState(), event: comment("/agent status-ci", "c2") },
    gh2,
  );
  assert.deepEqual(
    second.writes.map((w) => [w.action, w.target]),
    [
      ["update", 33],
      ["update", 501],
    ],
  );
  assert.equal(second.writes[1].body.match(/ci-recovery:begin/g).length, 1);
  assert.equal(second.writes[1].body.match(/Notes/g).length, 1);
});

test("an issue with no summary gets no write, and request text never reaches a summary", async () => {
  const gh = gh0();
  const records = { implementation: { 7: { id: "impl-9", issue: 90 } } };
  const out = await route(
    {
      ...base,
      records,
      state: emptyState(),
      event: comment("/agent diagnose-ci\n@everyone <!-- x --> secret"),
    },
    gh,
  );
  assert.deepEqual(
    out.writes.map((w) => w.kind),
    ["pull-request-summary"],
  );
  assert.ok(out.writes[0].body.startsWith(summaryMarker(7)));
  assert.doesNotMatch(out.writes[0].body, /everyone|secret|<!-- x/);
});

test("status is informational: a reader may ask and nothing changes", async () => {
  const gh = fakeGh({ prs: { 7: openPr() }, permissions: { rae: "read" } });
  const { state } = await route(
    { ...base, event: comment("/agent watch-ci 2h"), state: emptyState() },
    gh0(),
  );
  const out = await route(
    {
      ...base,
      state,
      now: T0 + MIN,
      event: { ...comment("/agent status-ci", "s1"), actor: { login: "rae", type: "User" } },
    },
    gh,
  );
  assert.equal(out.outcome, "status");
  assert.match(out.writes[0].body, /Watch: active/);
  assert.deepEqual(out.state.prs[7].watch, state.prs[7].watch);
});

test("mergeIssueSummary appends once and replaces only its own block", () => {
  const once = mergeIssueSummary("intro", "A");
  const twice = mergeIssueSummary(once + "tail\n", "B");
  assert.ok(twice.includes("B") && !twice.includes("\nA\n"));
  assert.ok(twice.startsWith("intro") && twice.includes("tail"));
  const broken = "x <!-- ci-recovery:begin --> y <!-- ci-recovery:begin --> z";
  assert.equal(mergeIssueSummary(broken, "C").match(/ci-recovery:end/g).length, 1);
});

test("route takes lifecycle events into the watch without a write", async () => {
  const { state } = await route(
    { ...base, event: comment("/agent watch-ci 8h"), state: emptyState() },
    gh0(),
  );
  const push = await route(
    { ...base, state, now: T0 + 50 * MIN, event: { type: "push", pr: 7, id: "p1" } },
    gh0(),
  );
  assert.equal(push.outcome, "recorded");
  assert.equal(watchStatus(push.state, 7, T0 + 109 * MIN), "active");
  const dup = await route(
    { ...base, state: push.state, event: { type: "push", pr: 7, id: "p1" } },
    gh0(),
  );
  assert.equal(dup.outcome, "duplicate");
  const approved = await route(
    { ...base, state: push.state, event: { type: "approved", pr: 7, id: "a1" } },
    gh0(),
  );
  assert.equal(approved.state.prs[7].watch.ended.reason, "approved");
  assert.deepEqual(approved.writes, []);
});

test("inherited object names are never commands, labels or events", async () => {
  for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.equal(parseRequest({ type: "comment", body: `/agent ${name}` }).command, "ignore");
    assert.equal(parseRequest({ type: "label", action: "labeled", label: name }).command, "ignore");
    const out = await route(
      { ...base, state: emptyState(), event: { type: name, pr: 7, id: name } },
      gh0(),
    );
    assert.equal(out.outcome, "ignored");
  }
});

test("applyWrites reports what it made when a write fails", async () => {
  const gh = gh0();
  gh.updateComment = async () => {
    throw new Error("403");
  };
  const writes = [
    { action: "create", target: 7, body: "a" },
    { action: "update", target: 9, body: "b" },
  ];
  const result = await applyWrites(writes, gh);
  assert.deepEqual(result.done, [writes[0]]);
  assert.equal(result.failed, writes[1]);
  assert.equal(result.error, "403");
  assert.equal(gh.log.length, 1);
});
