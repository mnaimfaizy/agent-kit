// Unit: table B, matching rule version 1, for each finding of a report: each
// row's result, what it raises, and its order against the rows beside it.

import assert from "node:assert/strict";
import { test } from "node:test";

import { boardKeys, tableB } from "../../../skills/security-response/response-rebuild.mjs";
import { T0, delivery, same } from "./fakes.mjs";

const report = (n, concepts, time = T0 + n) => ({
  number: n,
  created: time,
  delivery: delivery(n),
  findings: concepts.map((concept, i) => ({ finding: i + 1, concept })),
});
const results = (out) => out.findings.map((f) => `${f.rule}:${f.result}:${f.raised}`);

test("B1: a concept id that is not kebab-case is unmatched and raised", () => {
  for (const concept of ["A-b", "a--b", "-a", "a-", "a_b", "a b", "", "é", "a".repeat(201)]) {
    const out = tableB([report(1, [concept])], new Set());
    assert.deepEqual(results(out), ["B1:unmatched:true"]);
    assert.equal(out.occurrences.length, 0, "gives no occurrence");
  }
});

test("B2: two findings of one report with one concept id are ambiguous, both raised", () => {
  const out = tableB([report(1, ["a", "b", "a"])], new Set());
  assert.deepEqual(results(out), ["B2:ambiguous:true", "B4:untriaged:false", "B2:ambiguous:true"]);
  assert.equal(out.occurrences.length, 1);
});

test("B1 comes before B2", () => {
  const out = tableB([report(1, ["A", "A"])], new Set());
  assert.deepEqual(results(out), ["B1:unmatched:true", "B1:unmatched:true"]);
});

test("B3: an occurrence already taken in this read adds nothing", () => {
  const out = tableB([report(1, ["a"]), report(1, ["a"])], new Set());
  assert.deepEqual(results(out), ["B4:untriaged:false", "B3:replay:false"]);
  assert.equal(out.occurrences.length, 1);
});

test("B3: an occurrence on the board adds nothing new, and keeps its place on its row", () => {
  const first = tableB([report(1, ["a"]), report(2, ["a"])], new Set());
  const board = { version: 1, rows: [{ occurrences: first.occurrences }] };
  const again = tableB([report(1, ["a"]), report(2, ["a"])], boardKeys(board));
  assert.deepEqual(results(again), ["B3:replay:false", "B3:replay:false"]);
  assert.ok(same(again.occurrences, first.occurrences), "the same occurrences");
});

test("B2 comes before B3", () => {
  const out = tableB([report(1, ["a", "a"]), report(1, ["a", "a"])], new Set());
  assert.ok(results(out).every((r) => r === "B2:ambiguous:true"));
});

test("B4 then B5: a new row, then recurrences that join it", () => {
  const out = tableB([report(1, ["a"]), report(2, ["a", "b"]), report(3, ["a"])], new Set());
  assert.deepEqual(results(out), [
    "B4:untriaged:false",
    "B5:recurrence:false",
    "B4:untriaged:false",
    "B5:recurrence:false",
  ]);
  assert.deepEqual(
    out.occurrences.map((o) => `${o.concept}:${o.issue}:${o.finding}`),
    ["a:1:1", "a:2:1", "b:2:2", "a:3:1"],
  );
});

test("B6: an applied close at or before the occurrence's time makes it a raised recurrence after close", () => {
  const closedAt = (concept, time) => concept === "a" && time >= T0 + 2;
  const out = tableB([report(1, ["a"]), report(2, ["a"]), report(3, ["a"])], new Set(), closedAt);
  assert.deepEqual(results(out), [
    "B4:untriaged:false",
    "B6:recurrence-after-close:true",
    "B6:recurrence-after-close:true",
  ]);
  assert.equal(out.occurrences.length, 3, "each still gives an occurrence");
});

test("B4: a kebab-case concept id of up to 200 characters makes a row", () => {
  for (const concept of ["a", "a-b", "a1-2b", "a".repeat(200)]) {
    assert.deepEqual(results(tableB([report(1, [concept])], new Set())), ["B4:untriaged:false"]);
  }
});

test("B4 comes before B6: a first occurrence makes a row even after a close of nothing", () => {
  const out = tableB([report(1, ["a"])], new Set(), () => true);
  assert.deepEqual(results(out), ["B4:untriaged:false"]);
});

test("a board that is not one the rebuild gave is a TypeError", () => {
  for (const board of [{}, [], { version: 2, rows: [] }, { version: 1, rows: [{}] }, "x"]) {
    assert.throws(() => boardKeys(board), TypeError);
  }
  assert.equal(boardKeys(null).size, 0);
});
