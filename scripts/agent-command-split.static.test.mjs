// Approving a split creates the displayed sub-issues and their native blockers once, whatever
// the retries: a repeated or replayed approval makes nothing more, and a run that stopped half
// way finishes without duplicates. The children get no label and no approval.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { run } from "../.github/agent-runtime/agent-command.mjs";
import { planRuntime } from "../.github/agent-runtime/plan-evaluate.mjs";
import { parseChildMarker } from "../cli/src/factory/sweep/split.mjs";
import { fakeGithub } from "./fixtures/approval/fake-github.mjs";

const POLICY_FILE = fileURLToPath(
  new URL("./fixtures/scope-mode/supervised-policy.json", import.meta.url),
);
const MARKER = "<!-- agent-kit-plan -->";
const T0 = Date.parse("2026-12-01T00:00:00Z");
const HEADER = {
  plan_version: 1,
  risk: "low",
  risk_reason: "Small.",
  allowed_paths: ["docs/**"],
  size: "s",
  qa: "none: docs.",
  test_plan: [],
  split: [
    { title: "One", summary: "First. @octocat", allowed_paths: ["a/**"], blocked_by: [] },
    { title: "Two", summary: "Second.", allowed_paths: ["b/**"], blocked_by: ["One"] },
    {
      title: "Three",
      summary: "Third.",
      allowed_paths: [".github/workflows/x.yml"],
      blocked_by: ["One", "Two"],
    },
  ],
};
const planComment = (header, n) => {
  const text = `## Agent plan\n\n\`\`\`agent-kit-plan\n${JSON.stringify(header, null, 2)}\n\`\`\`\n\nDo it.\n`;
  const evaluation = planRuntime.evaluatePlanResult(Buffer.from(text), {});
  const block = /^```agent-kit-plan[\s\S]*?^```$/m.exec(text)[0];
  return `${MARKER}\n\n${planRuntime.renderSummary({ n, evaluation, prose: "Do it.", headerBlock: block })}`;
};
const approve = (fake, id, version = 2, login = "wes") =>
  run({
    env: { GITHUB_REPOSITORY: "o/r", IMPLEMENTATION_POLICY_FILE: POLICY_FILE },
    event: {
      action: "created",
      issue: { number: 7, labels: [] },
      comment: { id, body: `/agent approve ${version}`, user: { login, type: "User" } },
    },
    gh: fake.gh,
    now: T0,
  });
const world = () =>
  fakeGithub({
    comments: [{ body: planComment(HEADER, 2) }],
    permissions: { wes: "write", pat: "read" },
  });
const created = (fake) =>
  fake.state.calls.filter((c) => c.method === "POST" && c.path === "repos/o/r/issues");
const blockers = (fake) =>
  fake.state.calls.filter(
    (c) => c.method === "POST" && c.path.endsWith("/dependencies/blocked_by"),
  );
const lists = (fake) =>
  fake.state.comments.filter((c) => c.body.startsWith("<!-- agent-kit-split plan=2 "));

test("approving a split by a writer creates every child, linked and blocked, and resumes nothing", () => {
  const w = world();
  const out = approve(w, 801);
  assert.deepEqual(out, { resume: false, issue: 7, decision: "grant" });
  assert.equal(created(w).length, 3);
  assert.deepEqual(
    created(w).map((c) => c.body.title),
    ["One", "Two", "Three"],
  );
  const [one, two, three] = w.state.issues;
  assert.deepEqual(w.state.subIssues.get(7), [one.number, two.number, three.number]);
  assert.deepEqual(w.state.blocked.get(two.number), [one.number]);
  assert.deepEqual(w.state.blocked.get(three.number), [one.number, two.number]);
  assert.equal(w.state.blocked.get(one.number), undefined);
  assert.equal(lists(w).length, 1);
  assert.match(
    lists(w)[0].body,
    new RegExp(`children=${one.number},${two.number},${three.number}`),
  );
});

test("a child carries its marker, its hint and no label, and its text cannot ping", () => {
  const w = world();
  approve(w, 802);
  const body = w.state.issues[0].body;
  assert.match(body, /<!-- agent-kit-split-child parent=7 plan=2 index=0 -->/);
  assert.match(body, /First\. @​octocat/);
  assert.match(body, /Hint from the plan of #7 .*`a\/\*\*`/);
  assert.equal(parseChildMarker(body), null, "no Factory marker: the Factory does not adopt it");
  for (const call of created(w)) assert.deepEqual(Object.keys(call.body).sort(), ["body", "title"]);
});

test("a repeated approval, a replayed event and a later one create nothing more", () => {
  const w = world();
  approve(w, 803);
  const before = w.state.calls.filter((c) => c.method === "POST").length;
  assert.equal(approve(w, 804).decision, "refuse");
  assert.equal(approve(w, 803).decision, "ignore");
  assert.equal(created(w).length, 3);
  assert.equal(blockers(w).length, 3);
  assert.equal(lists(w).length, 1);
  const writes = w.state.calls.filter((c) => c.method === "POST");
  assert.equal(writes.length, before + 1, "only the one refusal note");
});

test("a run that stopped after two children is finished by the same event, without a duplicate", () => {
  const w = world();
  const original = w.gh;
  let creates = 0;
  w.gh = (args, input) => {
    if (args.includes("repos/o/r/issues") && args.includes("POST") && ++creates === 3) {
      throw new Error("HTTP 502 from the fake");
    }
    return original(args, input);
  };
  assert.throws(() => approve(w, 805), /502/);
  assert.equal(w.state.issues.length, 2);
  assert.equal(
    w.state.comments.filter((c) => c.body.includes("kind=grant")).length,
    0,
    "no grant is recorded for a split that is not whole",
  );
  w.gh = original;
  assert.equal(approve(w, 805).decision, "grant");
  assert.equal(w.state.issues.length, 3);
  assert.equal(blockers(w).length, 3);
  assert.equal(lists(w).length, 1);
  assert.equal(approve(w, 806).code, "repeated");
  assert.equal(w.state.issues.length, 3);
});

test("a run that stopped before the blockers sets each blocker once", () => {
  const w = world();
  const original = w.gh;
  let armed = true;
  w.gh = (args, input) => {
    if (
      armed &&
      args.some((a) => String(a).endsWith("/dependencies/blocked_by")) &&
      args.includes("POST")
    ) {
      armed = false;
      throw new Error("HTTP 502 from the fake");
    }
    return original(args, input);
  };
  assert.throws(() => approve(w, 807), /502/);
  assert.equal(w.state.issues.length, 3);
  w.gh = original;
  approve(w, 807);
  assert.equal(w.state.issues.length, 3);
  const [one, two, three] = w.state.issues;
  assert.deepEqual(w.state.blocked.get(two.number), [one.number]);
  assert.deepEqual(w.state.blocked.get(three.number), [one.number, two.number]);
  assert.equal(lists(w).length, 1);
});

test("a stakeholder cannot approve a split", () => {
  const w = world();
  assert.equal(approve(w, 808, 2, "pat").code, "unauthorised");
  assert.equal(created(w).length, 0);
});

test("a stale split approval creates nothing", () => {
  const w = world();
  assert.equal(approve(w, 809, 1).code, "stale");
  assert.equal(created(w).length, 0);
});

test("a child made but never linked is found again and linked, not made twice", () => {
  const w = world();
  const original = w.gh;
  let linked = 0;
  w.gh = (args, input) => {
    if (
      args.some((a) => String(a).endsWith("/issues/7/sub_issues")) &&
      args.includes("POST") &&
      ++linked === 1
    ) {
      throw new Error("HTTP 502 from the fake");
    }
    return original(args, input);
  };
  assert.throws(() => approve(w, 820), /502/);
  assert.equal(w.state.issues.length, 1);
  w.gh = original;
  approve(w, 820);
  assert.equal(w.state.issues.length, 3);
  assert.equal(w.state.subIssues.get(7).length, 3);
});

test("looking for children already made reads no more than three pages of the engine's issues", () => {
  const issues = Array.from({ length: 1200 }, (_, i) => ({
    number: 100 + i,
    user: { login: "github-actions[bot]" },
    body: "",
  }));
  const fake = fakeGithub({ children: issues });
  try {
    createChildren({
      api: (path, body) =>
        JSON.parse(
          fake.gh(
            ["api", "-X", body ? "POST" : "GET", path],
            body ? JSON.stringify(body) : undefined,
          ) ?? "null",
        ),
      repo: "o/r",
      parent: 7,
      revision: 2,
      split: [{ title: "One", summary: "First.", allowed_paths: ["a/**"], blocked_by: [] }],
      comments: [],
      engine: "github-actions[bot]",
    });
  } catch {
    // The made children are not what this test reads.
  }
  const pages = fake.state.calls.filter((c) => c.method === "GET" && c.path === "repos/o/r/issues");
  assert.ok(pages.length <= 3, `read ${pages.length} pages`);
});
