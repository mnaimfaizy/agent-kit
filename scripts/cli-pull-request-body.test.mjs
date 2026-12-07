// The pull request body's one shape and the per-repository config (ADR 0050).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  PR_SECTIONS,
  checkPullRequestBody,
  renderPullRequestBody,
} from "../cli/src/pull-request/body.mjs";
import { parsePullRequestConfig } from "../cli/src/pull-request/config.mjs";

const SECTIONS = ["Why", "Summary", "Changes", "Issues", "Test plan", "Merge risk"];
const content = (name) =>
  name === "Merge risk" ? "**Reversible:** yes — a revert undoes it." : `About ${name}.`;
const bodyOf = (names, text = content) => names.map((n) => `## ${n}\n\n${text(n)}\n`).join("\n");
const problemsOf = (body) => checkPullRequestBody(body).join("\n");

test("a body with every required section, in order, passes", () => {
  assert.deepEqual(checkPullRequestBody(bodyOf(SECTIONS)), []);
});

test("the optional Decisions section passes between Issues and Test plan", () => {
  const names = ["Why", "Summary", "Changes", "Issues", "Decisions", "Test plan", "Merge risk"];
  assert.deepEqual(checkPullRequestBody(bodyOf(names)), []);
});

test("each missing required section is refused by name", () => {
  for (const name of SECTIONS) {
    assert.match(problemsOf(bodyOf(SECTIONS.filter((n) => n !== name))), new RegExp(name));
  }
});

test("sections out of order are refused", () => {
  const swapped = ["Summary", "Why", "Changes", "Issues", "Test plan", "Merge risk"];
  assert.match(problemsOf(bodyOf(swapped)), /order/);
  const late = ["Why", "Summary", "Changes", "Issues", "Test plan", "Decisions", "Merge risk"];
  assert.match(problemsOf(bodyOf(late)), /order/);
});

test("a section the shape does not have, a repeat and an empty section are refused", () => {
  assert.match(problemsOf(bodyOf(["Why", "Extra", ...SECTIONS.slice(1)])), /Extra/);
  assert.match(problemsOf(bodyOf(["Why", ...SECTIONS])), /twice/);
  assert.match(
    problemsOf(bodyOf(SECTIONS, (n) => (n === "Summary" ? "<!-- todo -->" : content(n)))),
    /Summary.*empty/,
  );
});

test("a missing or malformed Reversible line is refused", () => {
  for (const line of [
    "Safe to revert.",
    "**Reversible:** maybe — unsure",
    "**Reversible:** yes",
    "**Reversible:** yes - a hyphen",
    "**Reversible:** no — ",
    "Reversible: yes — plain",
    "**Reversible:** yes — fine\n\nOne more line after it.",
  ]) {
    const body = bodyOf(SECTIONS, (n) => (n === "Merge risk" ? line : content(n)));
    assert.match(problemsOf(body), /\*\*Reversible:\*\*/, line);
  }
  const no = bodyOf(SECTIONS, (n) =>
    n === "Merge risk" ? "**Reversible:** no — a tag stays." : content(n),
  );
  assert.deepEqual(checkPullRequestBody(no), []);
});

test("headings in code, quotes and comments are not sections", () => {
  const changes = "```md\n## Fake\n```\n\n> ## Quoted\n\n<!--\n## Hidden\n-->\n\n`<!--` in code.";
  const body = bodyOf(SECTIONS, (n) => (n === "Changes" ? changes : content(n)));
  assert.deepEqual(checkPullRequestBody(body), []);
});

test("an open code fence swallows the later sections, so the body is refused", () => {
  const body = bodyOf(SECTIONS, (n) => (n === "Changes" ? "```\nunclosed" : content(n)));
  assert.match(problemsOf(body), /Merge risk/);
});

test("the renderer writes a body the checker passes, with Decisions only when it has text", () => {
  const sections = {
    why: "w",
    summary: "s",
    changes: "c",
    issues: "Closes #1",
    testPlan: "t",
    mergeRisk: "**Reversible:** yes — a revert undoes it.",
  };
  const without = renderPullRequestBody(sections);
  assert.deepEqual(checkPullRequestBody(without), []);
  assert.doesNotMatch(without, /## Decisions/);
  const withDecisions = renderPullRequestBody({ ...sections, decisions: "d" });
  assert.deepEqual(checkPullRequestBody(withDecisions), []);
  assert.match(withDecisions, /## Decisions\n\nd\n\n## Test plan/);
});

test("the config reads labels and irreversible cases", () => {
  const config = parsePullRequestConfig(
    'labels:\n  - bug\n  - python:uv\nirreversible:\n  - "A release tag: it never moves."\n',
  );
  assert.deepEqual(config, {
    labels: ["bug", "python:uv"],
    irreversible: ["A release tag: it never moves."],
  });
  assert.deepEqual(parsePullRequestConfig("labels: []\n"), { labels: [], irreversible: [] });
});

test("an absent config allows no label", () => {
  assert.deepEqual(parsePullRequestConfig(null), { labels: [], irreversible: [] });
});

test("a config that is not two string lists is refused", () => {
  assert.throws(() => parsePullRequestConfig("labels: bug\n"), /labels/);
  assert.throws(() => parsePullRequestConfig("irreversible:\n  - a: b\n"), /irreversible/);
  assert.throws(() => parsePullRequestConfig("label:\n  - bug\n"), /label/);
});

const withRisk = (line) => bodyOf(SECTIONS, (n) => (n === "Merge risk" ? line : content(n)));

test("the unfilled reason and a Reversible line shown as code are refused", () => {
  for (const line of [
    "**Reversible:** yes — <reason>",
    "Text.\n\n    **Reversible:** yes — indented, so GitHub shows it as code.",
  ]) {
    assert.match(problemsOf(withRisk(line)), /\*\*Reversible:\*\*/, line);
  }
});

test("an underlined heading is a section too, and a rule after a blank line is not", () => {
  const changes = (text) => bodyOf(SECTIONS, (n) => (n === "Changes" ? text : content(n)));
  assert.match(problemsOf(changes("c\n\nExtra\n---\n\nmore")), /"## Extra"/);
  assert.deepEqual(checkPullRequestBody(changes("c\n\n---\n\n- item\n---\n")), []);
});

test("a comment opener in the middle of a line hides nothing it does not close", () => {
  for (const text of ["we strip a <!-- marker", "an empty <!--> one", "a <!-- b --> c"]) {
    const body = bodyOf(SECTIONS, (n) => (n === "Changes" ? text : content(n)));
    assert.deepEqual(checkPullRequestBody(body), [], text);
  }
});

test("ordinary markdown under Changes is not refused", () => {
  for (const text of [
    "- ```sh\n  npm test\n  ```",
    "10. ```\n    ## not a heading\n    ```",
    "- item\n  continuation\n---",
    "> quote\nlazy\n---",
    "a | b\n-|-\n1 | 2\n---",
    "<details>\n<summary>x</summary>\n---\n</details>",
  ]) {
    const body = bodyOf(SECTIONS, (n) => (n === "Changes" ? text : content(n)));
    assert.deepEqual(checkPullRequestBody(body), [], text);
  }
});

test("the pull request template has the checker's sections, in order", () => {
  const url = new URL("../.github/pull_request_template.md", import.meta.url);
  const headings = [...readFileSync(url, "utf8").matchAll(/^## (.+?)\r?$/gm)].map((m) => m[1]);
  assert.deepEqual(
    headings,
    PR_SECTIONS.map((s) => s.title),
  );
});
