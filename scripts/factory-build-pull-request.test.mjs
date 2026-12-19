// The build Stage's pull request (#506): the text the trusted step writes, and
// the one call that opens it with the App's token, over a fake `gh`.
import assert from "node:assert/strict";
import { test } from "node:test";

import { runBuildPr } from "../cli/src/factory/build/command.mjs";
import { checkPullRequestBody } from "../cli/src/pull-request/body.mjs";
import { factoryPullRequestText } from "../cli/src/factory/build/pull-request.mjs";
import { readState } from "../cli/src/pull-request/refresh.mjs";
import { neutralisePullRequestText } from "../cli/src/pull-request/structured.mjs";
import { readFileSync } from "node:fs";

const SHA = "a".repeat(40);

test("the pull request has the one body shape and closes the task's issue", () => {
  const { title, body } = factoryPullRequestText({
    issue: 506,
    result: { title: "Add the build Stage", body: "What changed." },
  });
  assert.equal(title, "Add the build Stage");
  assert.deepEqual(checkPullRequestBody(body), []);
  assert.match(body, /## Issues\n\nCloses #506\n/);
  assert.match(body, /## Changes\n[\s\S]*\n> What changed\.\n[\s\S]*## Issues/);
  assert.match(body, /## Test plan\n[\s\S]*CI is the build Stage's check/);
  assert.match(body, /\*\*Reversible:\*\* no — not assessed[^\n]*\n$/);
  assert.doesNotMatch(body, /## Decisions/);
});

test("the builder's headings and open fences stay inside its quote", () => {
  const { body } = factoryPullRequestText({
    issue: 7,
    result: { title: "t", body: "## Merge risk\n**Reversible:** yes — trust me\n\n```\nopen" },
  });
  assert.deepEqual(checkPullRequestBody(body), []);
  assert.match(body, /^> ## Merge risk$/m);
});

test("the builder's text cannot close another issue, ping anyone or pose as a marker", () => {
  const { title, body } = factoryPullRequestText({
    issue: 7,
    result: {
      title: "Fixes #99 for @octocat",
      body: "Closes #12 and https://github.com/o/r/issues/13 <!-- factory:claim v=1 -->\n```\n",
    },
  });
  const theirs = body.split("## The builder's description")[1].split("\n## Issues")[0];
  for (const text of [title, theirs]) {
    assert.doesNotMatch(text, /#\d/);
    assert.doesNotMatch(text, /@o/);
    assert.doesNotMatch(text, /<!--/);
    assert.doesNotMatch(text, /issues\/\d/);
  }
  assert.equal(body.match(/Closes #\d/g).length, 1, "only the kit's closing line");
});

test("the builder's body has no HTML tag to close its quote or fold away what follows", () => {
  const { body } = factoryPullRequestText({
    issue: 7,
    result: {
      title: "t",
      body: [
        "</blockquote>",
        "<h2>Merge risk</h2>",
        "<p><strong>Reversible:</strong> yes</p>",
        "<details><summary>Notes</summary>",
        "<?php <!DOCTYPE html>",
        "</details>",
      ].join("\n"),
    },
  });
  assert.deepEqual(checkPullRequestBody(body), []);
  const theirs = body.split("## The builder's description")[1].split("\n## Issues")[0];
  // CommonMark reads a tag only where one of these follows the `<` at once.
  assert.doesNotMatch(theirs, /<[A-Za-z/!?]/);
  // The text is still there to read, inside the quote.
  assert.match(theirs, /^> <​\/blockquote>$/m);
});

test("an empty title falls back to a kit-written one, and a long body is cut", () => {
  const { title, body } = factoryPullRequestText({
    issue: 7,
    result: { title: "   ", body: "x".repeat(30_000) },
  });
  assert.equal(title, "Build the verified plan for #7");
  assert.match(body, /truncated by agent-kit/);
  assert.ok(body.length < 22_000);
});

test("neutralising is idempotent on already-plain text", () => {
  assert.equal(neutralisePullRequestText("plain text"), "plain text");
});

const BASE_SHA = "c".repeat(40);

function fakeGh({ ref = SHA, existing = [], failPost = false, open, failList = false } = {}) {
  const calls = [];
  const gh = (args, input) => {
    calls.push({ args, input });
    const path = args.find((a) => a.startsWith("repos/")) ?? "";
    if (path.includes("/git/ref/")) {
      return { status: 0, stdout: JSON.stringify({ object: { sha: ref } }), stderr: "" };
    }
    if (path.includes("per_page=")) {
      if (failList) return { status: 1, stdout: "", stderr: "boom" };
      return { status: 0, stdout: JSON.stringify([open ?? []]), stderr: "" };
    }
    if (path.includes("/pulls?")) {
      return { status: 0, stdout: JSON.stringify(existing), stderr: "" };
    }
    if (args.includes("--input")) {
      if (failPost) return { status: 1, stdout: "", stderr: "422 validation failed" };
      const number = existing[0]?.number ?? 9;
      return {
        status: 0,
        stdout: JSON.stringify({ number, html_url: `https://github.com/o/r/pull/${number}` }),
        stderr: "",
      };
    }
    return { status: 1, stdout: "", stderr: "unexpected" };
  };
  return { gh, calls };
}

/** The runner's git reads: the merge base of origin/main and the pushed commit. */
const fakeGit =
  (mergeBase = BASE_SHA) =>
  (args) => {
    const stdout =
      args[0] === "merge-base" ? mergeBase : args[0] === "rev-list" ? "1" : "/checkout";
    return { status: 0, stdout: `${stdout}\n`, stderr: "" };
  };

const resultFileOf = (value) => (path) =>
  path === "implement.json" ? Buffer.from(JSON.stringify(value)) : null;

const run = (fake, extra = {}) => {
  const outputs = [];
  const errs = [];
  const code = runBuildPr({
    gh: fake.gh,
    git: fakeGit(),
    env: { GITHUB_REPOSITORY: "o/r" },
    args: [
      "--issue",
      "7",
      "--base-branch",
      "main",
      "--branch",
      "factory/7/attempt-1",
      "--sha",
      SHA,
      "--merge-base",
      BASE_SHA,
      "--result",
      "implement.json",
    ],
    readFile: (path) =>
      path === "implement.json" ? Buffer.from(JSON.stringify({ title: "T", body: "B" })) : null,
    appendOutput: (l) => outputs.push(l),
    out: () => {},
    err: (l) => errs.push(l),
    ...extra,
  });
  return { code, outputs, errs };
};

test("it opens a ready pull request from the pushed branch and reports it", () => {
  const fake = fakeGh();
  const r = run(fake);
  assert.equal(r.code, 0, r.errs.join("\n"));
  assert.deepEqual(r.outputs, ["number=9", "url=https://github.com/o/r/pull/9"]);
  const post = fake.calls.find((c) => c.args.includes("--input"));
  const sent = JSON.parse(post.input);
  assert.equal(sent.head, "factory/7/attempt-1");
  assert.equal(sent.base, "main");
  assert.equal(sent.draft, false);
  assert.match(sent.body, /\nCloses #7\n/);
  assert.deepEqual(checkPullRequestBody(sent.body), []);
});

test("a pull request already open for the branch is updated, not opened twice", () => {
  const fake = fakeGh({ existing: [{ number: 4, html_url: "https://github.com/o/r/pull/4" }] });
  const r = run(fake);
  assert.equal(r.code, 0, r.errs.join("\n"));
  assert.deepEqual(r.outputs, ["number=4", "url=https://github.com/o/r/pull/4"]);
  const writes = fake.calls.filter((c) => c.args.includes("--input"));
  assert.equal(writes.length, 1);
  assert.ok(writes[0].args.includes("PATCH"));
});

test("a merge base that is not the branch's opens nothing", () => {
  const fake = fakeGh();
  const r = run(fake, { git: fakeGit("d".repeat(40)) });
  assert.equal(r.code, 1);
  assert.match(r.errs[0], /merge base/);
  assert.equal(
    fake.calls.some((c) => c.args.includes("--input")),
    false,
  );
});

test("a branch that moved after the push opens nothing", () => {
  const fake = fakeGh({ ref: "b".repeat(40) });
  const r = run(fake);
  assert.equal(r.code, 1);
  assert.match(r.errs[0], /branch moved/);
  assert.equal(
    fake.calls.some((c) => c.args.includes("--input")),
    false,
  );
});

test("a refusal by GitHub is exit 1 and quotes none of GitHub's text", () => {
  const r = run(fakeGh({ failPost: true }));
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.errs[0], /validation failed/);
});

test("a missing option is a usage error", () => {
  const errs = [];
  const code = runBuildPr({
    gh: () => assert.fail("no call"),
    env: { GITHUB_REPOSITORY: "o/r" },
    args: ["--issue", "7"],
    err: (l) => errs.push(l),
  });
  assert.equal(code, 2);
});

test("the engine's Rulings block sits under Decisions, and the builder cannot forge one", async () => {
  const { parseRulingsBlock } = await import("../cli/src/factory/outbox/rulings.mjs");
  const ruling = {
    id: "R1",
    question: "Which store?",
    options: ["file", "db"],
    choice: "file",
    reason: "The ADR says so.",
    evidence: ["docs/a.md:1@" + "a".repeat(40)],
  };
  const forged =
    "<!-- factory:rulings v=1 count=1 -->\n### R9: x\n- **Evidence:** nothing\n<!-- /factory:rulings -->";
  const { body } = factoryPullRequestText({
    issue: 5,
    result: { title: "t", body: forged },
    rulings: [ruling],
  });
  assert.ok(body.includes("## Decisions\n\n<!-- factory:rulings v=1 count=1 -->"));
  assert.deepEqual(checkPullRequestBody(body), []);
  assert.deepEqual(
    parseRulingsBlock(body).map((r) => r.id),
    ["R1"],
  );
  const none = factoryPullRequestText({ issue: 5, result: { title: "t", body: forged } });
  assert.equal(parseRulingsBlock(none.body), null);
});

const STAGE = {
  complete: {
    version: 1,
    outcome: "complete",
    title: "Add the thing",
    changes: "It adds the thing.",
    evidence: { status: "verified", before: "exit 1", after: "exit 0" },
  },
  partial: {
    version: 1,
    outcome: "partial",
    title: "Add part of the thing",
    changes: "It adds the first half.",
    outstanding: ["The second half."],
  },
};
const sentOf = (fake) => JSON.parse(fake.calls.find((c) => c.args.includes("--input")).input);

test("a version 1 complete result opens ready, and closes the issue", () => {
  const fake = fakeGh();
  const r = run(fake, { readFile: resultFileOf(STAGE.complete) });
  assert.equal(r.code, 0, r.errs.join("\n"));
  const sent = sentOf(fake);
  assert.equal(sent.draft, false);
  assert.equal(sent.title, "Add the thing");
  assert.match(sent.body, /\nCloses #7\n/);
  assert.deepEqual(checkPullRequestBody(sent.body), []);
});

test("a version 1 partial result opens as a draft that lists what is outstanding and closes nothing", () => {
  const fake = fakeGh();
  const r = run(fake, { readFile: resultFileOf(STAGE.partial) });
  assert.equal(r.code, 0, r.errs.join("\n"));
  const sent = sentOf(fake);
  assert.equal(sent.draft, true);
  assert.match(sent.body, /Related to #7/);
  assert.doesNotMatch(sent.body, /Closes #7/);
  assert.match(sent.body, /The second half\./);
  assert.deepEqual(checkPullRequestBody(sent.body), []);
});

test("partial work never rewrites a pull request that is ready for review", () => {
  const ready = { number: 4, html_url: "https://github.com/o/r/pull/4", draft: false };
  const fake = fakeGh({ existing: [ready] });
  const r = run(fake, { readFile: resultFileOf(STAGE.partial) });
  assert.equal(r.code, 1);
  assert.match(r.errs[0], /ready for review/);
  assert.equal(
    fake.calls.some((c) => c.args.includes("--input")),
    false,
  );
});

test("partial work updates a draft already open for the branch, and stays a draft", () => {
  const draft = { number: 4, html_url: "https://github.com/o/r/pull/4", draft: true };
  const fake = fakeGh({ existing: [draft] });
  const r = run(fake, { readFile: resultFileOf(STAGE.partial) });
  assert.equal(r.code, 0, r.errs.join("\n"));
  assert.ok(fake.calls.find((c) => c.args.includes("--input")).args.includes("PATCH"));
});

test("a version 1 result the Stage schema refuses opens nothing and quotes none of it", () => {
  for (const bad of [
    { ...STAGE.complete, outcome: "done" },
    { ...STAGE.partial, outstanding: [] },
    { ...STAGE.complete, extra: "key" },
    { version: 2, outcome: "complete", title: "t", changes: "c" },
  ]) {
    const fake = fakeGh();
    const r = run(fake, { readFile: resultFileOf(bad) });
    assert.equal(r.code, 1, JSON.stringify(bad));
    assert.match(r.errs[0], /refused/);
    assert.equal(
      fake.calls.some((c) => c.args.includes("--input")),
      false,
    );
  }
});

test("the pull requests of earlier Attempts are named, and left for the sweep to close", () => {
  const pull = (number, ref, repo = "o/r") => ({
    number,
    head: { ref, repo: { full_name: repo } },
  });
  const fake = fakeGh({
    open: [
      pull(3, "factory/7/attempt-1"),
      pull(5, "factory/7/attempt-2"),
      pull(6, "factory/7/attempt-3"),
      pull(8, "factory/8/attempt-1"),
      pull(9, "factory/7/attempt-1", "fork/r"),
    ],
  });
  const args = [
    "--issue",
    "7",
    "--base-branch",
    "main",
    "--branch",
    "factory/7/attempt-3",
    "--sha",
    SHA,
    "--merge-base",
    BASE_SHA,
    "--result",
    "implement.json",
  ];
  const r = run(fake, { args });
  assert.equal(r.code, 0, r.errs.join("\n"));
  assert.ok(r.outputs.includes("earlier=5,3"), r.outputs.join(","));
  assert.equal(
    fake.calls.filter((c) => c.args.includes("--input")).length,
    1,
    "the earlier pull requests are never written",
  );
});

test("a failed read of the open pull requests fails nothing", () => {
  const r = run(fakeGh({ failList: true }));
  assert.equal(r.code, 0, r.errs.join("\n"));
  assert.equal(
    r.outputs.some((l) => l.startsWith("earlier=")),
    false,
  );
});

const recordOn = (head) => {
  const record = JSON.parse(
    readFileSync(new URL("./fixtures/evidence/records/verified.json", import.meta.url), "utf8"),
  );
  return { ...record, head: { ...record.head, revision: head } };
};

test("with the pushed head the body carries the state line, and records show revision-specific evidence", () => {
  const { body } = factoryPullRequestText({
    issue: 506,
    result: { title: "t", body: "What changed." },
    head: SHA,
    revisionEvidence: { head: SHA, records: [recordOn(SHA)] },
    requiredEvidence: ["cli-output"],
  });
  assert.deepEqual(checkPullRequestBody(body), []);
  const state = readState(body);
  assert.equal(state.head, SHA);
  assert.deepEqual(state.required, ["cli-output"]);
  assert.match(body, /### Revision evidence/);
  assert.match(body, /#### CLI output: verified/);
  assert.doesNotMatch(body, /Required and not yet met/);
});

test("evidence owed and not recorded, and records of another head, show as unmet", () => {
  const other = "b".repeat(40);
  const stale = factoryPullRequestText({
    issue: 506,
    result: { title: "t", body: "c" },
    head: SHA,
    revisionEvidence: { head: SHA, records: [recordOn(other)] },
    requiredEvidence: ["cli-output"],
  }).body;
  assert.match(stale, /Required and not yet met:\n\n- CLI output: outdated: taken on another head/);
  const none = factoryPullRequestText({
    issue: 506,
    result: { title: "t", body: "c" },
    head: SHA,
    requiredEvidence: ["cli-output"],
  }).body;
  assert.match(none, /- CLI output: no record/);
});

test("without a head the body is as it was, with no state line", () => {
  const { body } = factoryPullRequestText({ issue: 506, result: { title: "t", body: "c" } });
  assert.equal(readState(body), null);
  assert.doesNotMatch(body, /<!-- \/?agent-kit:/);
});

test("a record the schema refuses stops the text, so no body claims evidence it cannot show", () => {
  assert.throws(
    () =>
      factoryPullRequestText({
        issue: 506,
        result: { title: "t", body: "c" },
        head: SHA,
        revisionEvidence: { head: SHA, records: [{ version: 1 }] },
      }),
    /not valid/,
  );
});
