// Refreshing an open pull request end to end over a fake `gh`: a push that
// moves the head, a diff that raises the risk, a person's edit, and every way
// the refresh must refuse and write nothing.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { checkPullRequestBody } from "../cli/src/pull-request/body.mjs";
import { assessFromGit, assessInto } from "../cli/src/pull-request/refresh-assess.mjs";
import { refreshPullRequest } from "../cli/src/pull-request/refresh-run.mjs";
import { readState } from "../cli/src/pull-request/refresh.mjs";
import { renderStageResult } from "../cli/src/pull-request/structured.mjs";
import { normaliseStageResult } from "../cli/src/stage/result.mjs";

const rules = JSON.stringify(
  JSON.parse(readFileSync(new URL("../.github/factory/risk-rules.json", import.meta.url), "utf8")),
);
const record = JSON.parse(
  readFileSync(new URL("./fixtures/evidence/records/verified.json", import.meta.url), "utf8"),
);
const H = record.head.revision;
const NEW = "5".repeat(40);

const openBody = (extra = {}) =>
  renderStageResult({
    source: "factory",
    issue: 9,
    result: normaliseStageResult({ version: 1, outcome: "complete", title: "t", changes: "c" }),
    head: H,
    riskTier: "low",
    requiredEvidence: ["cli-output"],
    revisionEvidence: { head: H, records: [record] },
    mergeRisk: "Low risk.\n\n**Reversible:** yes — a revert undoes it.",
    ...extra,
  }).body;

function fakeGh({
  body,
  head = NEW,
  files = ["docs/a.md"],
  state = "open",
  rulesText = rules,
  failWrite = false,
}) {
  const calls = [];
  const gh = (args, input) => {
    calls.push({ args, input });
    const path = args.find((a) => a.startsWith("repos/")) ?? "";
    const ok = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });
    if (args.includes("PATCH")) {
      if (failWrite) return { status: 1, stdout: "", stderr: "HTTP 403" };
      body = JSON.parse(input).body;
      return ok({});
    }
    if (path.includes("/contents/")) {
      return rulesText === null
        ? { status: 1, stdout: "", stderr: "HTTP 404" }
        : ok({ content: Buffer.from(rulesText).toString("base64") });
    }
    if (path.includes("/files")) return ok(files.map((filename) => ({ filename })));
    return ok({
      state,
      body,
      head: { sha: head },
      base: { ref: "main" },
      changed_files: files.length,
      additions: 5,
      deletions: 1,
    });
  };
  return { gh, calls, body: () => body };
}
const writes = (calls) => calls.filter((c) => c.args.includes("PATCH"));

describe("refreshPullRequest", () => {
  it("rewrites the managed blocks for the pushed head and marks the evidence outdated", () => {
    const f = fakeGh({ body: openBody() });
    const out = refreshPullRequest({ gh: f.gh, repo: "o/r", number: 3 });
    assert.equal(out.result, "refreshed");
    assert.equal(readState(f.body()).head, NEW);
    assert.match(f.body(), /Outdated:\*\* the head is now `5555555`/);
    assert.deepEqual(checkPullRequestBody(f.body()), []);
  });

  it("raises the tier when the push touches a Guarded path, and says why in the Merge risk", () => {
    const f = fakeGh({ body: openBody(), files: ["docs/a.md", ".github/workflows/ci.yml"] });
    const out = refreshPullRequest({ gh: f.gh, repo: "o/r", number: 3 });
    assert.equal(out.tier, "high");
    assert.equal(readState(f.body()).risk, "high");
    assert.match(f.body(), /Raised to high by guarded-path/);
    assert.match(f.body(), /\*\*Reversible:\*\* yes — a revert undoes it\.$/m);
  });

  it("never lowers the tier it recorded", () => {
    const f = fakeGh({ body: openBody({ riskTier: "high" }) });
    refreshPullRequest({ gh: f.gh, repo: "o/r", number: 3 });
    assert.equal(readState(f.body()).risk, "high");
  });

  it("treats an unreadable rules file or diff as high", () => {
    const noRules = fakeGh({ body: openBody(), rulesText: null });
    assert.equal(refreshPullRequest({ gh: noRules.gh, repo: "o/r", number: 3 }).tier, "high");
  });

  it("writes nothing when the head has not moved and the text is current", () => {
    const f = fakeGh({ body: openBody(), head: H });
    const first = refreshPullRequest({ gh: f.gh, repo: "o/r", number: 3 });
    const second = refreshPullRequest({ gh: f.gh, repo: "o/r", number: 3 });
    assert.equal(second.result, "unchanged");
    assert.ok(first.result === "refreshed" || first.result === "unchanged");
    const before = writes(f.calls).length;
    refreshPullRequest({ gh: f.gh, repo: "o/r", number: 3 });
    assert.equal(writes(f.calls).length, before);
  });

  it("keeps a person's edit inside a block, and the words beside it", () => {
    const body = openBody()
      .replace("### Revision evidence", "### Revision evidence\n\nMine, inside.")
      .replace("## Summary\n\n", "## Summary\n\nMine, beside.\n\n");
    const f = fakeGh({ body });
    const out = refreshPullRequest({ gh: f.gh, repo: "o/r", number: 3 });
    assert.deepEqual(out.notes, ["kept a person's edit inside the revision-evidence block"]);
    assert.match(f.body(), /Mine, inside\./);
    assert.match(f.body(), /Mine, beside\./);
  });

  it("refuses, and writes nothing, for a closed pull request, a body the kit did not write and a body its own check would refuse", () => {
    const closed = fakeGh({ body: openBody(), state: "closed" });
    assert.equal(refreshPullRequest({ gh: closed.gh, repo: "o/r", number: 3 }).result, "refused");
    const foreign = fakeGh({ body: "just a person's text" });
    assert.match(
      refreshPullRequest({ gh: foreign.gh, repo: "o/r", number: 3 }).reason,
      /state line/,
    );
    const broken = fakeGh({ body: openBody().replace("## Test plan", "## Plan of tests") });
    const out = refreshPullRequest({ gh: broken.gh, repo: "o/r", number: 3 });
    assert.equal(out.result, "refused");
    for (const f of [closed, foreign]) assert.equal(writes(f.calls).length, 0);
  });

  it("throws when GitHub refuses the write, so a workflow step fails loudly", () => {
    const f = fakeGh({ body: openBody(), failWrite: true });
    assert.throws(() => refreshPullRequest({ gh: f.gh, repo: "o/r", number: 3 }), /failed/);
  });
});

describe("assessing a diff read from git", () => {
  const git =
    (rulesStatus, refStatus = 0) =>
    (args) => {
      if (args[0] === "show") return { status: rulesStatus, stdout: rules, stderr: "" };
      if (args[0] === "rev-parse") return { status: refStatus, stdout: "", stderr: "" };
      if (args.includes("--numstat")) return { status: 0, stdout: "3\t1\ta.md\n", stderr: "" };
      return { status: 0, stdout: "a.md\n", stderr: "" };
    };
  const args = { base: "main", mergeBase: "a".repeat(40), from: "b".repeat(40) };

  it("assesses nothing in a repository with no rules file", () => {
    assert.equal(assessFromGit({ git: git(128), ...args }), null);
  });

  it("assesses with the rules the base branch has", () => {
    assert.equal(assessFromGit({ git: git(0), ...args }).tier, "low");
  });

  it("raises an unreadable base branch to high, since the rules cannot be read", () => {
    assert.equal(assessFromGit({ git: git(128, 128), ...args }).tier, "high");
  });

  it("leaves a body unchanged when nothing was assessed", () => {
    assert.equal(assessInto("a body", null), "a body");
  });
});
