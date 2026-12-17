// The Factory reads a write user's `/agent approve`, `/agent reject` and `/agent stop` beside the
// legacy `A<n>:` answers: the command answers only the approval question of the plan the
// request names, and every legacy answer keeps its meaning.
import assert from "node:assert/strict";
import { test } from "node:test";

import { readAnswers, readStop } from "../cli/src/factory/decision/answers.mjs";
import { renderDecisionRequest } from "../cli/src/factory/decision/request.mjs";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-10T00:00:00Z");
const isEngine = (login) => login === "github-actions[bot]";
const writers = ["maria", "wes"];

const ask = (kinds, questions = 1) =>
  renderDecisionRequest({
    attempt: 1,
    plan: 2,
    kinds,
    title: "plan 2 needs you",
    intro: "Intro.",
    questions: Array.from({ length: questions }, (_, i) => ({
      question: i === 0 ? "Build this plan?" : "Use these criteria?",
      options: ["Yes: build it.", "No: plan again."],
      recommendation: "1",
      evidence: "Plan 2.",
    })),
  });
const engine = (body) => ({ id: 1, author: "github-actions[bot]", body });
const reply = (id, author, body, daysAgo = 1) => ({
  id,
  author,
  body,
  createdAt: new Date(NOW - daysAgo * DAY).toISOString(),
});
const read = (comments, extra = {}) =>
  readAnswers(comments, { isEngine, writers, now: NOW, ...extra });

test("an approval of the plan the request names is the yes to its approval question", () => {
  const out = read([engine(ask(["approval"])), reply(2, "maria", "/agent approve 2")]);
  assert.equal(out.status, "answered");
  assert.equal(out.affirmative, true);
  assert.deepEqual(
    out.answers.map((a) => [a.n, a.answer]),
    [[1, "yes"]],
  );
});

test("a rejection is a no that carries its reason to the planner", () => {
  const out = read([
    engine(ask(["approval"])),
    reply(2, "wes", "/agent reject 2 Keep the CLI change only."),
  ]);
  assert.equal(out.status, "answered");
  assert.equal(out.affirmative, false);
  assert.equal(out.answers[0].answer, "Rejected: Keep the CLI change only.");
  const bare = read([engine(ask(["approval"])), reply(2, "wes", "/agent reject 2")]);
  assert.equal(bare.answers[0].answer, "Rejected: no reason given");
});

test("a command from a person without write access, or for another revision, answers nothing", () => {
  const request = engine(ask(["approval"]));
  assert.equal(read([request, reply(2, "pat", "/agent approve 2")]).status, "empty");
  assert.equal(read([request, reply(2, "maria", "/agent approve 1")]).status, "empty");
  assert.equal(read([request, reply(2, "maria", "/agent approve 3")]).status, "empty");
  assert.equal(read([request, reply(2, "maria", "/agent stop")]).status, "empty");
  assert.equal(read([request, reply(2, "maria", "/agent approve soon")]).status, "empty");
  assert.equal(
    read([request, reply(2, "github-actions[bot]", "/agent approve 2")]).status,
    "empty",
  );
});

test("an approval expires after seven days, or the configured lifetime", () => {
  const request = engine(ask(["approval"]));
  assert.equal(read([request, reply(2, "maria", "/agent approve 2", 6)]).status, "answered");
  assert.equal(read([request, reply(2, "maria", "/agent approve 2", 7)]).status, "empty");
  assert.equal(
    read([request, reply(2, "maria", "/agent approve 2", 7)], { lifetime: "10" }).status,
    "answered",
  );
  assert.equal(
    read([request, reply(2, "maria", "/agent approve 2", 2)], { lifetime: 1 }).status,
    "empty",
  );
});

test("a command answers only a request whose first question is the approval", () => {
  const comment = reply(2, "maria", "/agent approve 2");
  assert.equal(read([engine(ask(["questions"])), comment]).status, "empty");
  assert.equal(read([engine(ask(["criteria"])), comment]).status, "empty");
  assert.equal(read([engine(ask(["attempts"])), comment]).status, "empty");
});

test("with drafted criteria asked too, the approval leaves the second question open", () => {
  const request = engine(ask(["approval", "criteria"], 2));
  const first = read([request, reply(2, "maria", "/agent approve 2")]);
  assert.equal(first.status, "empty");
  assert.deepEqual(first.empty, ["A2"]);
  const both = read([request, reply(2, "maria", "/agent approve 2"), reply(3, "maria", "A2: yes")]);
  assert.equal(both.status, "answered");
  assert.equal(both.affirmative, true);
});

test("legacy answers keep working, and the later answer wins", () => {
  const request = engine(ask(["approval"]));
  assert.equal(read([request, reply(2, "maria", "A1: yes")]).affirmative, true);
  assert.equal(read([request, reply(2, "maria", "A1: 1")]).affirmative, true);
  assert.equal(read([request, reply(2, "maria", "A1: no, narrower")]).affirmative, false);
  const changed = read([
    request,
    reply(2, "maria", "/agent approve 2"),
    reply(3, "wes", "A1: no, wait"),
  ]);
  assert.equal(changed.affirmative, false);
  const changedBack = read([
    request,
    reply(2, "maria", "A1: no"),
    reply(3, "wes", "/agent approve 2"),
  ]);
  assert.equal(changedBack.affirmative, true);
  assert.equal(readAnswers([request], { isEngine, writers: null }).status, "unknown");
  assert.equal(read([]).status, "none");
});

test("a command before the request answers nothing", () => {
  const out = read([
    reply(1, "maria", "/agent approve 2"),
    { ...engine(ask(["approval"])), id: 5 },
  ]);
  assert.equal(out.status, "empty");
});

test("a stop from a write user after the request is found, and one before it is not", () => {
  const request = engine(ask(["approval"]));
  assert.equal(readStop([request, reply(2, "maria", "/agent stop")], { isEngine, writers }), 2);
  assert.equal(readStop([reply(1, "maria", "/agent stop"), request], { isEngine, writers }), null);
  assert.equal(readStop([request, reply(2, "pat", "/agent stop")], { isEngine, writers }), null);
  assert.equal(
    readStop([request, reply(2, "maria", "/agent stop")], { isEngine, writers: null }),
    null,
  );
  assert.equal(readStop([reply(1, "wes", "/agent stop")], { isEngine, writers }), 1);
});
