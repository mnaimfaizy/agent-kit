// The build Stage's notes (#506): the failure note, the wider-paths request a
// builder ends with, and the Decision Request the trusted step posts for it.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildFailureFor,
  buildQuestionsFor,
  renderBuildQuestions,
  parseWiderPathsRequest,
  renderBuildFailure,
  renderWiderPathsRequest,
  widerPathsRequestFor,
} from "../cli/src/factory/build/notes.mjs";

const isEngine = (login) => login === "github-actions[bot]";
const block = (json) => `Why.\n\n\`\`\`agent-kit-wider-paths\n${json}\n\`\`\`\n`;

test("a failure note is read back only for its Claim, and only from the engine", () => {
  const body = renderBuildFailure({ claim: "n1", attempt: 2, reasons: ["a.md is outside"] });
  const comments = [
    { id: 1, author: "mallory", body },
    { id: 2, author: "github-actions[bot]", body },
  ];
  assert.deepEqual(buildFailureFor(comments, isEngine, "n1"), { commentId: 2 });
  assert.equal(buildFailureFor(comments, isEngine, "n2"), null);
  assert.equal(buildFailureFor([comments[0]], isEngine, "n1"), null);
});

test("a failure note defuses the paths it lists", () => {
  const body = renderBuildFailure({
    claim: "n1",
    attempt: 1,
    reasons: ["@octocat <!-- factory:claim --> `x`"],
  });
  assert.doesNotMatch(body.split("\n").slice(1).join("\n"), /<!--|@octocat|`x`/);
});

test("a wider-paths result is read from its title and one fenced block", () => {
  const ok = parseWiderPathsRequest({
    title: "wider-paths: needs the schema",
    body: block(
      '{"paths":["cli/src/schema/**","cli/src/schema/**"],"reason":"The check lives there. @octocat"}',
    ),
  });
  assert.deepEqual(ok.paths, ["cli/src/schema/**"]);
  assert.match(ok.reason, /@​octocat/);
});

test("a result that is not a wider-paths one is null", () => {
  assert.equal(parseWiderPathsRequest({ title: "Add the page", body: "x" }), null);
  assert.equal(parseWiderPathsRequest(null), null);
});

test("a wider-paths result that cannot be read is an error, never a request", () => {
  const bad = (body) => parseWiderPathsRequest({ title: "wider-paths: x", body });
  assert.ok(bad("no block").error);
  assert.ok(bad(block("{not json")).error);
  assert.ok(bad(block('{"paths":["a"]}')).error);
  assert.ok(bad(block('{"paths":[],"reason":"r"}')).error);
  assert.ok(bad(block('{"paths":["../x"],"reason":"r"}')).error);
  assert.ok(bad(block('{"paths":["/x"],"reason":"r"}')).error);
  assert.ok(bad(block('{"paths":["a`b"],"reason":"r"}')).error);
  assert.ok(bad(block('{"paths":["a"],"reason":" "}')).error);
  assert.ok(bad(block('{"paths":["a"],"reason":"r","more":1}')).error);
  assert.ok(
    bad(`${block('{"paths":["a"],"reason":"r"}')}${block('{"paths":["b"],"reason":"r"}')}`).error,
  );
});

test("the Decision Request carries the request, its Claim marker and the current paths", () => {
  const body = renderWiderPathsRequest({
    claim: "n7",
    attempt: 1,
    currentPaths: ["docs/**"],
    request: { paths: ["cli/src/**"], reason: "line one\nline two" },
  });
  assert.match(body, /^<!-- factory:decision-request v=1 kind=wider-paths claim=n7 -->/);
  assert.match(body, /\*\*Q1\.\*\*/);
  assert.match(body, /`cli\/src\/\*\*`/);
  assert.match(body, /`docs\/\*\*`/);
  assert.match(body, /> line two/);
  const found = widerPathsRequestFor(
    [{ id: 9, author: "github-actions[bot]", body }],
    isEngine,
    "n7",
  );
  assert.deepEqual(found, { commentId: 9 });
  assert.equal(widerPathsRequestFor([{ id: 9, author: "mallory", body }], isEngine, "n7"), null);
});

const question = {
  question: "Which store?",
  options: ["file", "db"],
  recommendation: "file",
  evidence: "docs/a.md:1",
};

test("a questions request is the standard Decision Request, tied to its Claim", async () => {
  const { parseDecisionRequest } = await import("../cli/src/factory/decision/request.mjs");
  const body = renderBuildQuestions({ claim: "n1", attempt: 2, plan: 3, questions: [question] });
  const parsed = parseDecisionRequest(body);
  assert.equal(parsed.attempt, 2);
  assert.deepEqual(parsed.kinds, ["questions"]);
  assert.equal(parsed.questions.length, 1);
  const comments = [
    { id: 1, author: "mallory", body },
    { id: 2, author: "github-actions[bot]", body },
  ];
  assert.deepEqual(buildQuestionsFor(comments, isEngine, "n1"), { commentId: 2 });
  assert.equal(buildQuestionsFor(comments, isEngine, "n2"), null);
  assert.equal(buildQuestionsFor([comments[0]], isEngine, "n1"), null);
});

test("the build's Wider-paths request reads byte for byte as before", () => {
  const body = renderWiderPathsRequest({
    claim: "n7",
    attempt: 2,
    currentPaths: ["docs/**"],
    request: { paths: ["cli/src/**"], reason: "why" },
  });
  assert.equal(
    body,
    [
      "<!-- factory:decision-request v=1 kind=wider-paths claim=n7 -->",
      "### Decision Request: widen the Allowed paths of this build?",
      "",
      "**Task:** build Stage, attempt 2. The builder could not finish inside the plan's Allowed paths and stopped; nothing was pushed.",
      "",
      "**Q1.** Should the plan also allow these paths?",
      "",
      "  - `cli/src/**`",
      "",
      "The plan's Allowed paths now:",
      "",
      "  - `docs/**`",
      "",
      "**Options:**",
      "",
      "1. Widen: ask for a new plan that lists the paths, then set the task back to `factory:planned`.",
      "2. Keep the paths: close this task, or narrow the issue so the builder can finish inside them.",
      "",
      "**Recommendation:** decide from the builder's reason below; the Factory does not judge it.",
      "",
      "_The builder's reason, as it wrote it (untrusted):_",
      "",
      "> why",
    ].join("\n"),
  );
});

test("the resolve Stage's Wider-paths request names the resolve Stage and the resolver", () => {
  const body = renderWiderPathsRequest({
    stage: "resolve",
    claim: "v7",
    attempt: 1,
    currentPaths: ["docs/**"],
    request: { paths: ["cli/src/**"], reason: "why" },
  });
  assert.match(body, /^<!-- factory:decision-request v=1 kind=wider-paths claim=v7 -->/);
  assert.match(body, /widen the Allowed paths of this resolution\?/);
  assert.match(body, /\*\*Task:\*\* resolve Stage, attempt 1\./);
  assert.doesNotMatch(body, /build/i);
});
