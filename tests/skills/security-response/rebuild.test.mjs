// Unit: rebuilding the board from the fake destination: table C rows C5 to
// C11 and table D, each result, what it raises and its order, and a lost board.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  entryFits,
  readDestination,
} from "../../../skills/security-response/response-destination.mjs";
import { rebuild } from "../../../skills/security-response/response-rebuild.mjs";
import { MARKER_PREFIX } from "../../../skills/security-response/response-records.mjs";
import {
  FIX,
  HEAD,
  MINUTE,
  T0,
  ISSUE_BASE,
  ORDERS,
  OTHER,
  PUBLISHER,
  SECOND,
  SOURCE,
  delivery,
  digestOf,
  entryBytesOf,
  same,
  scenario,
  settings,
  sourcesOf,
  subjectOf,
} from "./fakes.mjs";

async function run(api, { sources = sourcesOf(), board = null, extra } = {}) {
  const s = settings(extra);
  const destination = await readDestination({ api, settings: s });
  return rebuild({ settings: s, destination, sources, board });
}
const recordResult = (out, id) =>
  out.rows.flatMap((r) => r.records).find((r) => r.record === id)?.result;
const rowOf = (out, concept) => out.rows.find((r) => r.concept === concept);
const waitingFor = (out, result) => out.waiting.filter((w) => w.result === result);
// Only what the board holds and the destination no longer shows may differ.
const waitingOf = (out) => out.waiting.filter((w) => w.result !== "missing");

const EV = (outcome) => ({ outcome, rationale: "why" });
const CLOSE = (disposition) => ({ disposition, rationale: "done" });

// Every record kind, a close, a recurrence after it, a clean run after the
// recurrence, a second close, and an occurrence at exactly that close's time.
function longScenario(options) {
  const s = scenario(options);
  s.report(1, ["alpha", "beta", "delta"], 1);
  s.report(2, ["alpha"], 2);
  const ids = {};
  ids.ev = s.record(
    1,
    "evidence",
    "alpha",
    [
      [1, 1],
      [2, 1],
    ],
    EV("confirmed"),
    { minute: 3 },
  );
  ids.sev = s.record(
    1,
    "severity",
    "alpha",
    [
      [1, 1],
      [2, 1],
    ],
    { severity: "high", rationale: "r" },
    { minute: 3 },
  );
  ids.fp1 = s.record(
    1,
    "fork-pr",
    "alpha",
    [[1, 1]],
    { ref: "hg89#2", rationale: "" },
    { minute: 4 },
  );
  ids.fp2 = s.record(
    1,
    "fork-pr",
    "alpha",
    [[1, 1]],
    { ref: "hg89#3", rationale: "" },
    { minute: 5, replaces: ids.fp1 },
  );
  ids.fix = s.record(
    1,
    "fix-commit",
    "alpha",
    [
      [1, 1],
      [2, 1],
    ],
    { commit: FIX, rationale: "" },
    { minute: 6 },
  );
  ids.rel = s.record(
    1,
    "release",
    "alpha",
    [
      [1, 1],
      [2, 1],
    ],
    { tag: "v1.0.0", rationale: "" },
    { minute: 7 },
  );
  ids.cve = s.record(
    1,
    "cve-request",
    "alpha",
    [[1, 1]],
    { date: "2026-01-01", rationale: "" },
    { minute: 7, author: SECOND },
  );
  s.report(3, ["gamma"], 8);
  ids.close1 = s.record(
    1,
    "close",
    "alpha",
    [
      [1, 1],
      [2, 1],
    ],
    CLOSE("released"),
    { minute: 9 },
  );
  s.report(4, ["alpha"], 10);
  s.report(6, ["omega"], 11);
  s.report(5, ["alpha"], 12);
  ids.close2 = s.record(
    1,
    "close",
    "alpha",
    [
      [1, 1],
      [2, 1],
      [4, 1],
    ],
    CLOSE("released"),
    { minute: 12, replaces: ids.close1 },
  );
  ids.bev = s.record(1, "evidence", "beta", [[1, 2]], EV("rejected"), { minute: 3 });
  ids.bclose = s.record(1, "close", "beta", [[1, 2]], CLOSE("rejected"), { minute: 4 });
  ids.gev = s.record(3, "evidence", "gamma", [[3, 1]], EV("confirmed"), { minute: 9 });
  ids.gar = s.record(
    3,
    "accepted-risk",
    "gamma",
    [[3, 1]],
    { reason: "internal", review: "2027" },
    { minute: 9 },
  );
  ids.gclose = s.record(3, "close", "gamma", [[3, 1]], CLOSE("accepted-risk"), { minute: 10 });
  ids.dev = s.record(1, "evidence", "delta", [[1, 3]], EV("below-floor"), { minute: 3 });
  ids.dfix = s.record(
    1,
    "fixed",
    "delta",
    [[1, 3]],
    { checked: "ruleset", rationale: "" },
    { minute: 4 },
  );
  ids.dclose = s.record(1, "close", "delta", [[1, 3]], CLOSE("fixed"), { minute: 5 });
  return { ...s, ids };
}

test("lost board: the same rows, occurrences and facts with and without the board, in any listing order", async () => {
  const { api, ids } = longScenario();
  const withoutBoard = await run(api);
  const alpha = rowOf(withoutBoard, "alpha");
  const alphaRows = (result) => result.rows.filter((r) => r.concept === "alpha").length;
  assert.equal(alphaRows(withoutBoard), 1, "a shared concept is one row");
  assert.equal(alpha.occurrences.length, 4);
  assert.deepEqual(
    alpha.occurrences.map((o) => `${o.rule}:${o.covered}`),
    ["B4:true", "B5:true", "B6:true", "B6:false"],
  );
  assert.equal(alpha.final, false, "an occurrence at the second close's time is not covered");
  assert.equal(recordResult(withoutBoard, ids.close1), "applied");
  assert.equal(recordResult(withoutBoard, ids.close2), "applied");
  assert.equal(alpha.decisions.close.record, ids.close2);
  assert.deepEqual(
    alpha.facts.map((f) => `${f.kind}:${f.source}`),
    ["fork-pr:null", "fork-pr:yes", "fix-commit:yes", "release:yes", "cve-request:null"],
  );
  assert.ok(
    alpha.facts.some((f) => f.values.ref === "hg89#2"),
    "a second fork PR loses nothing",
  );
  assert.equal(alpha.decisions.evidence.values.outcome, "confirmed");
  assert.equal(alpha.decisions.severity.values.severity, "high");
  for (const c of ["beta", "gamma", "delta"]) assert.equal(rowOf(withoutBoard, c).final, true, c);
  assert.equal(rowOf(withoutBoard, "gamma").decisions["accepted-risk"].values.reason, "internal");
  assert.equal(rowOf(withoutBoard, "delta").decisions.fixed.values.checked, "ruleset");
  assert.equal(withoutBoard.matching, 1);
  assert.equal(withoutBoard.differences, null);
  assert.ok(waitingFor(withoutBoard, "recurrence-after-close").length === 2);

  const withBoard = await run(api, { board: withoutBoard });
  assert.ok(same(withBoard.rows, withoutBoard.rows), "the same rows");
  assert.deepEqual(withBoard.differences, []);
  assert.ok(
    withBoard.findings.every((f) => f.rule !== "B4" && f.rule !== "B5"),
    "reading again adds no occurrence",
  );
  assert.ok(same(waitingOf(withBoard), waitingOf(withoutBoard)), "the same items waiting");
  assert.ok(waitingFor(withBoard, "recurrence-after-close").length === 2);

  for (const order of ORDERS) {
    for (const pageSize of [1, 3]) {
      const again = longScenario({ pageSize });
      again.api.order = order;
      const lost = await run(again.api);
      const given = await run(again.api, { board: withoutBoard });
      assert.equal(alphaRows(lost), 1, "one row, any order");
      assert.equal(alphaRows(given), 1, "one row, with the board");
      assert.ok(same(lost.rows, withoutBoard.rows), "any order");
      assert.ok(same(given.rows, withoutBoard.rows));
      assert.ok(same(waitingOf(lost), waitingOf(withoutBoard)), "the same items waiting");
      assert.ok(same(waitingOf(given), waitingOf(withoutBoard)));
    }
  }
});

test("C5: another source, an occurrence table B did not give, or not on the first occurrence's issue", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  s.report(2, ["alpha", "Bad"], 2);
  const a = s.record(1, "evidence", "alpha", [[1, 1]], EV("confirmed"), { source: SOURCE + 1 });
  const b = s.record(1, "evidence", "alpha", [[9, 1]], EV("rejected"), { minute: 3 });
  const c = s.record(
    2,
    "evidence",
    "alpha",
    [
      [1, 1],
      [2, 1],
    ],
    EV("rejected"),
    { minute: 3 },
  );
  const d = s.record(1, "evidence", "alpha", [[2, 2]], EV("rejected"), { minute: 3 });
  const out = await run(s.api);
  for (const [name, id] of Object.entries({ a, b, c, d }))
    assert.equal(recordResult(out, id), "out-of-scope", name);
  assert.equal(waitingFor(out, "out-of-scope").length, 4, "each of the four is raised");
});

test("C6: a predecessor that is unknown, of another kind or concept, or failed C1 to C5", async () => {
  const s = scenario();
  s.report(1, ["alpha", "beta"], 1);
  const occ = [[1, 1]];
  const betaEvidence = s.record(1, "evidence", "beta", [[1, 2]], EV("confirmed"), { minute: 2 });
  const sev = s.record(
    1,
    "severity",
    "alpha",
    occ,
    { severity: "low", rationale: "" },
    { minute: 2 },
  );
  const foreign = s.record(1, "evidence", "alpha", occ, EV("confirmed"), {
    minute: 2,
    author: 9999,
  });
  const unknown = s.record(1, "evidence", "alpha", occ, EV("rejected"), {
    minute: 3,
    replaces: "e".repeat(64),
  });
  const otherKind = s.record(1, "evidence", "alpha", occ, EV("below-floor"), {
    minute: 4,
    replaces: sev,
  });
  const fromForeign = s.record(
    1,
    "evidence",
    "alpha",
    occ,
    { outcome: "rejected", rationale: "5" },
    { minute: 5, replaces: foreign },
  );
  const otherConcept = s.record(1, "evidence", "alpha", occ, EV("rejected"), {
    minute: 6,
    replaces: betaEvidence,
  });
  const out = await run(s.api);
  for (const id of [unknown, otherKind, fromForeign, otherConcept])
    assert.equal(recordResult(out, id), "missing-predecessor");
  assert.equal(waitingFor(out, "missing-predecessor").length, 4);
  assert.equal(recordResult(out, betaEvidence), "applied");
  assert.equal(rowOf(out, "alpha").evidence, "untriaged");
});

test("C7: replacing a record that is not current is stale; a chain of applied records ends at the current one", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  const occ = [[1, 1]];
  const e1 = s.record(1, "evidence", "alpha", occ, EV("confirmed"), { minute: 2 });
  const e2 = s.record(
    1,
    "evidence",
    "alpha",
    occ,
    { outcome: "rejected", rationale: "2" },
    { minute: 3, replaces: e1 },
  );
  const orphan = s.record(
    1,
    "severity",
    "alpha",
    occ,
    { severity: "low", rationale: "" },
    { minute: 3, replaces: "e".repeat(64) },
  );
  const stale = s.record(
    1,
    "severity",
    "alpha",
    occ,
    { severity: "high", rationale: "" },
    { minute: 4, replaces: orphan },
  );
  const out = await run(s.api);
  assert.equal(recordResult(out, e1), "applied");
  assert.equal(recordResult(out, e2), "applied");
  assert.equal(rowOf(out, "alpha").decisions.evidence.record, e2);
  assert.equal(recordResult(out, orphan), "missing-predecessor");
  assert.equal(
    recordResult(out, stale),
    "stale",
    "C6 passes, since its predecessor passed C1 to C5",
  );
});

test("C8: two records with the same replaces both conflict, whenever the second is written", async () => {
  const s = scenario();
  s.report(1, ["alpha", "beta"], 1);
  const sev = s.record(
    1,
    "severity",
    "alpha",
    [[1, 1]],
    { severity: "low", rationale: "" },
    { minute: 2 },
  );
  const x = s.record(
    1,
    "severity",
    "alpha",
    [[1, 1]],
    { severity: "high", rationale: "a" },
    { minute: 3, replaces: sev },
  );
  const y = s.record(
    1,
    "severity",
    "alpha",
    [[1, 1]],
    { severity: "medium", rationale: "b" },
    { minute: 9, replaces: sev },
  );
  const afterConflict = s.record(
    1,
    "severity",
    "alpha",
    [[1, 1]],
    { severity: "low", rationale: "c" },
    { minute: 10, replaces: x },
  );
  const b1 = s.record(1, "evidence", "beta", [[1, 2]], EV("confirmed"), { minute: 2 });
  const b2 = s.record(1, "evidence", "beta", [[1, 2]], EV("rejected"), { minute: 3 });
  const out = await run(s.api);
  for (const id of [x, y, b1, b2]) assert.equal(recordResult(out, id), "conflict");
  assert.equal(recordResult(out, sev), "applied", "the conflict leaves its predecessor current");
  assert.equal(rowOf(out, "alpha").decisions.severity.record, sev);
  assert.equal(recordResult(out, afterConflict), "stale", "C7 comes before C8");
  assert.equal(rowOf(out, "beta").evidence, "untriaged");
  assert.equal(waitingFor(out, "conflict").length, 4);
});

test("a record written again counts once, at its earliest comment that passes C1 to C4", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  const text = (await import("./fakes.mjs")).body(
    "evidence",
    "alpha",
    [{ delivery: delivery(1), finding: 1 }],
    EV("confirmed"),
  );
  s.record(1, "evidence", "alpha", [], {}, { body: text, minute: 2, updated: 0 });
  s.record(1, "evidence", "alpha", [], {}, { body: text, minute: 3 });
  s.record(1, "evidence", "alpha", [], {}, { body: text, minute: 4, author: SECOND });
  const out = await run(s.api);
  const records = rowOf(out, "alpha").records;
  assert.deepEqual(
    records.map((r) => r.result),
    ["edited", "applied"],
  );
  assert.equal(records[1].time, records[0].time + 60_000);
  assert.equal(waitingFor(out, "edited").length, 1);
});

function released({
  fresh = true,
  freshOptions = {},
  fixCommit = true,
  release = true,
  closeOcc = [
    [1, 1],
    [2, 1],
  ],
  minuteClose = 9,
} = {}) {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  s.report(2, ["alpha"], 2);
  s.record(1, "evidence", "alpha", [[1, 1]], EV("confirmed"), { minute: 3 });
  if (fixCommit)
    s.record(1, "fix-commit", "alpha", [[1, 1]], { commit: FIX, rationale: "" }, { minute: 4 });
  if (release)
    s.record(1, "release", "alpha", [[1, 1]], { tag: "v1", rationale: "" }, { minute: 5 });
  if (fresh) s.report(3, freshOptions.concepts ?? ["other"], 6, freshOptions);
  const close = s.record(1, "close", "alpha", closeOcc, CLOSE("released"), { minute: minuteClose });
  return { s, close };
}

// Sources that answer yes only for the fix, tag and head the released close
// rests on, so a question about anything else answers no.
const onlyThe = (fix, tag, head) =>
  sourcesOf({
    onDefaultBranch: (commit) => (commit === fix ? "yes" : "no"),
    tagContains: (t, commit) => (t === tag && commit === fix ? "yes" : "no"),
    descends: (h, commit) => (h === head && commit === fix ? "yes" : "no"),
  });
const STRICT = onlyThe(FIX, "v1", HEAD);

test("D: a released close needs the fix on the default branch, in the tag, and fresh evidence", async () => {
  const ok = released();
  assert.equal(recordResult(await run(ok.s.api, { sources: STRICT }), ok.close), "applied");
  assert.equal(rowOf(await run(ok.s.api, { sources: STRICT }), "alpha").final, true);
  const cases = [
    [{}, { onDefaultBranch: () => "no" }, "incomplete"],
    [{}, { tagContains: () => "no" }, "incomplete"],
    [{}, { descends: () => "no" }, "incomplete"],
    [{}, { onDefaultBranch: () => "unavailable" }, "unverifiable"],
    [
      {},
      {
        tagContains: async () => {
          throw new Error("x");
        },
      },
      "unverifiable",
    ],
    [{}, { descends: () => "maybe" }, "unverifiable"],
    [{ fresh: false }, {}, "incomplete"],
    // With every other proof in hand, and sources that answer yes to anything.
    [{ fixCommit: false }, sourcesOf(), "incomplete"],
    [{ release: false }, sourcesOf(), "incomplete"],
    [{ freshOptions: { completion: { state: "stopped", limit: "turns" } } }, {}, "incomplete"],
    [{ freshOptions: { concepts: ["alpha"] } }, {}, "incomplete"],
    [{ freshOptions: { concepts: ["Bad", "other"] } }, {}, "incomplete"],
    [{ freshOptions: { concepts: ["x", "x"] } }, {}, "incomplete"],
    // A run whose entry was read, but which table A does not give as a report.
    [{ freshOptions: { source: SOURCE + 1 } }, {}, "incomplete"],
    [{ freshOptions: { entryAuthor: OTHER } }, {}, "incomplete"],
    [{ minuteClose: 6 }, {}, "incomplete"],
    [{ closeOcc: [[1, 1]] }, {}, "incomplete"],
    // C9 comes before C10.
    [{ closeOcc: [[1, 1]] }, { onDefaultBranch: () => "unavailable" }, "unverifiable"],
  ];
  for (const [shape, over, result] of cases) {
    const { s, close } = released(shape);
    const out = await run(s.api, { sources: { ...STRICT, ...over } });
    assert.equal(recordResult(out, close), result);
    assert.equal(rowOf(out, "alpha").final, false);
    assert.equal(waitingFor(out, result).length, 1);
  }
});

// Each result an Execution entry may hold, with the completion it needs.
const ENTRY_RESULTS = [
  ["clean", { state: "clean" }, undefined],
  ["report-expected", { state: "report-expected" }, undefined],
  [
    "no-valid-result, run-not-completed",
    { state: "no-valid-result", reason: "run-not-completed" },
    { state: "stopped", limit: "turns" },
  ],
  [
    "no-valid-result, nothing-handed-over",
    { state: "no-valid-result", reason: "nothing-handed-over" },
    null,
  ],
  [
    "no-valid-result, transfer-refused",
    { state: "no-valid-result", reason: "transfer-refused" },
    null,
  ],
];

test("an Execution entry with no Report issue, whatever its result, changes no row and proves no close", async () => {
  const without = released({ fresh: false });
  const base = await run(without.s.api, { sources: STRICT });
  assert.equal(recordResult(base, without.close), "incomplete");
  for (const [name, result, completion] of ENTRY_RESULTS) {
    const { s, close } = released({ fresh: false });
    const path = `executions/${delivery(50)}.json`;
    // An entry holds no concepts: the subject gives only its envelope.
    const subject = subjectOf({ concepts: [] });
    const bytes = entryBytesOf({
      delivery: delivery(50),
      digest: digestOf(50),
      subject,
      result,
      completion,
    });
    assert.ok(entryFits(JSON.parse(bytes.toString("utf8")), bytes), `${name}: an entry that fits`);
    s.api.files.set(path, bytes, { by: PUBLISHER });
    const out = await run(s.api, { sources: STRICT });
    assert.ok(same(out.rows, base.rows), `${name}: the same rows`);
    assert.ok(same(out.findings, base.findings), `${name}: the same findings`);
    assert.ok(same(out.waiting, base.waiting), `${name}: the same waiting`);
    assert.equal(recordResult(out, close), "incomplete", name);
    assert.equal(rowOf(out, "alpha").final, false, name);
    assert.ok(!s.api.log.some((l) => l.includes(delivery(50))), `${name}: no request names it`);
  }
});

test("D: an Execution entry with no Report issue is never evidence of a fix", async () => {
  const { s, close } = released({ fresh: false });
  const subject = subjectOf({ concepts: ["other"] });
  s.api.files.set(
    `executions/${delivery(50)}.json`,
    entryBytesOf({ delivery: delivery(50), digest: digestOf(50), subject }),
    { by: PUBLISHER },
  );
  const out = await run(s.api);
  assert.equal(recordResult(out, close), "incomplete");
  assert.equal(rowOf(out, "alpha").final, false);
});

test("D: other dispositions need their current records", async () => {
  const cases = [
    ["rejected", [["evidence", EV("confirmed")]], "incomplete"],
    ["rejected", [["evidence", EV("rejected")]], "applied"],
    ["duplicate", [["evidence", { outcome: "duplicate", of: "beta", rationale: "" }]], "applied"],
    ["duplicate", [["evidence", EV("rejected")]], "incomplete"],
    ["accepted-risk", [["accepted-risk", { reason: "r", review: "v" }]], "incomplete"],
    [
      "accepted-risk",
      [
        ["evidence", EV("rejected")],
        ["accepted-risk", { reason: "r", review: "v" }],
      ],
      "incomplete",
    ],
    [
      "accepted-risk",
      [
        ["evidence", EV("below-floor")],
        ["accepted-risk", { reason: "r", review: "v" }],
      ],
      "applied",
    ],
    ["fixed", [["evidence", EV("confirmed")]], "incomplete"],
    ["fixed", [["fixed", { checked: "c", rationale: "" }]], "incomplete"],
    [
      "fixed",
      [
        ["evidence", EV("rejected")],
        ["fixed", { checked: "c", rationale: "" }],
      ],
      "incomplete",
    ],
    // The current evidence decides, not one it replaced.
    [
      "rejected",
      [
        ["evidence", EV("rejected")],
        ["evidence", EV("confirmed"), "replaces"],
      ],
      "incomplete",
    ],
    [
      "rejected",
      [
        ["evidence", EV("confirmed")],
        ["evidence", EV("rejected"), "replaces"],
      ],
      "applied",
    ],
    [
      "fixed",
      [
        ["evidence", EV("confirmed")],
        ["fixed", { checked: "c", rationale: "" }],
      ],
      "applied",
    ],
    [
      "released",
      [
        ["evidence", EV("confirmed")],
        ["fix-commit", { commit: FIX, rationale: "" }],
      ],
      "incomplete",
    ],
    [
      "released",
      [
        ["evidence", EV("confirmed")],
        ["release", { tag: "v1", rationale: "" }],
      ],
      "incomplete",
    ],
  ];
  for (const [disposition, before, result] of cases) {
    const s = scenario();
    s.report(1, ["alpha"], 1);
    const ids = [];
    before.forEach(([kind, values, replaces], i) =>
      ids.push(
        s.record(1, kind, "alpha", [[1, 1]], values, {
          minute: 2 + i,
          replaces: replaces ? ids[i - 1] : null,
        }),
      ),
    );
    const close = s.record(1, "close", "alpha", [[1, 1]], CLOSE(disposition), { minute: 9 });
    const out = await run(s.api);
    assert.equal(recordResult(out, close), result, disposition);
    assert.equal(rowOf(out, "alpha").final, result === "applied");
  }
});

test("a record at the same time as an occurrence comes first: the close does not cover it", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  s.record(1, "evidence", "alpha", [[1, 1]], EV("rejected"), { minute: 2 });
  const close = s.record(1, "close", "alpha", [[1, 1]], CLOSE("rejected"), { minute: 3 });
  s.report(2, ["alpha"], 3);
  const out = await run(s.api);
  assert.equal(recordResult(out, close), "applied");
  assert.deepEqual(
    rowOf(out, "alpha").occurrences.map((o) => `${o.rule}:${o.covered}`),
    ["B4:true", "B6:false"],
  );
  assert.equal(rowOf(out, "alpha").final, false);
});

test("D: a close need not name an occurrence at its own time, and does not cover one it names", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  s.report(2, ["alpha"], 3);
  s.record(1, "evidence", "alpha", [[1, 1]], EV("rejected"), { minute: 2 });
  const unnamed = s.record(1, "close", "alpha", [[1, 1]], CLOSE("rejected"), { minute: 3 });
  const out = await run(s.api);
  assert.equal(recordResult(out, unnamed), "applied");
  assert.equal(rowOf(out, "alpha").final, false);
  const t = scenario();
  t.report(1, ["alpha"], 1);
  t.report(2, ["alpha"], 3);
  t.record(1, "evidence", "alpha", [[1, 1]], EV("rejected"), { minute: 2 });
  const named = t.record(
    1,
    "close",
    "alpha",
    [
      [1, 1],
      [2, 1],
    ],
    CLOSE("rejected"),
    { minute: 3 },
  );
  const both = await run(t.api);
  assert.equal(recordResult(both, named), "applied");
  assert.deepEqual(
    rowOf(both, "alpha").occurrences.map((o) => o.covered),
    [true, false],
  );
  assert.equal(rowOf(both, "alpha").final, false);
});

test("removing an account from operators makes its records stop applying", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  const ev = s.record(1, "evidence", "alpha", [[1, 1]], EV("rejected"), {
    minute: 2,
    author: SECOND,
  });
  const close = s.record(1, "close", "alpha", [[1, 1]], CLOSE("rejected"), { minute: 3 });
  const before = await run(s.api);
  assert.equal(rowOf(before, "alpha").final, true);
  const after = await run(s.api, {
    extra: { operators: [{ account: 7001, from: 0 }] },
    board: before,
  });
  assert.equal(recordResult(after, ev), "not-approved-account");
  assert.equal(recordResult(after, close), "incomplete");
  assert.equal(rowOf(after, "alpha").final, false);
  assert.deepEqual(after.differences, [{ concept: "alpha", change: "changed" }]);
});

test("absence closes nothing: a row with no records stays untriaged and open, and the board's missing items are raised", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  s.report(2, ["beta"], 2);
  s.record(1, "evidence", "alpha", [[1, 1]], EV("rejected"), { minute: 3 });
  s.record(1, "close", "alpha", [[1, 1]], CLOSE("rejected"), { minute: 4 });
  const board = await run(s.api);
  assert.equal(rowOf(board, "beta").evidence, "untriaged");
  assert.equal(rowOf(board, "beta").final, false);
  s.api.comments.get(ISSUE_BASE + 1).pop();
  s.api.issues.pop();
  const out = await run(s.api, { board });
  assert.equal(rowOf(out, "alpha").final, false, "a deleted close makes its row open again");
  assert.equal(waitingFor(out, "missing").length, 3, "the record, the occurrence and the row");
  assert.deepEqual(out.differences.map((d) => d.change).sort(), ["changed", "missing"]);
});

test("a fact its source contradicts is raised; one it cannot read is kept", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  s.record(1, "fork-pr", "alpha", [[1, 1]], { ref: "hg89#2", rationale: "" }, { minute: 2 });
  s.record(1, "fix-commit", "alpha", [[1, 1]], { commit: FIX, rationale: "" }, { minute: 3 });
  const out = await run(s.api, {
    sources: sourcesOf({ pullRequest: () => "unavailable", onDefaultBranch: () => "no" }),
  });
  assert.deepEqual(
    rowOf(out, "alpha").facts.map((f) => f.source),
    ["unavailable", "no"],
  );
  assert.equal(waitingFor(out, "source-disagrees").length, 1);
});

test("bad sources, destination or board are a TypeError", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  const destination = await readDestination({ api: s.api, settings: settings() });
  const bad = [
    { sources: { ...sourcesOf(), extra: () => "yes" } },
    { sources: { ...sourcesOf(), descends: "yes" } },
    { destination: { version: 2, issues: [], comments: [] } },
    { destination: { version: 1, issues: [{ number: 1, result: "unconfirmed" }], comments: [] } },
    {
      destination: {
        version: 1,
        issues: [{ number: 1, result: "ambiguous-delivery", concepts: [1] }],
        comments: [],
      },
    },
    { board: { version: 1 } },
  ];
  for (const b of bad) {
    await assert.rejects(
      rebuild({ settings: settings(), destination, sources: sourcesOf(), board: null, ...b }),
      TypeError,
    );
  }
});

test("what is raised: A2 to A6 and every record result but applied; never A1, A7 or a repeat", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  s.report(2, ["beta"], 2, { title: "Other" });
  s.report(3, ["gamma"], 3, { author: 9999 });
  s.report(4, ["delta"], 4, { entry: false });
  s.report(5, ["epsilon"], 5, { source: SOURCE + 1 });
  s.report(6, ["zeta"], 6);
  s.api.issues.push({ ...s.api.issues.at(-1), number: ISSUE_BASE + 60, user: { id: 9999 } });
  s.api.issues.push({ ...s.api.issues[0], number: ISSUE_BASE + 70, body: "a plain issue" });
  const occ = [[1, 1]];
  s.record(1, "evidence", "alpha", occ, {}, { body: "<!-- agent-kit-response {} -->", minute: 7 });
  s.record(1, "evidence", "alpha", occ, EV("confirmed"), { minute: 7, author: 9999 });
  s.record(
    1,
    "severity",
    "alpha",
    occ,
    { severity: "low", rationale: "" },
    { minute: 7, author: SECOND },
  );
  s.record(1, "fork-pr", "alpha", occ, { ref: "x#1", rationale: "" }, { minute: 7, updated: 0 });
  const applied = s.record(
    1,
    "fix-commit",
    "alpha",
    occ,
    { commit: FIX, rationale: "" },
    { minute: 8 },
  );
  s.record(1, "fix-commit", "alpha", occ, { commit: FIX, rationale: "" }, { minute: 9 });
  const out = await run(s.api, {
    extra: {
      operators: [
        { account: 7001, from: 0 },
        { account: SECOND, from: T0 + 60 * MINUTE },
      ],
    },
  });
  const issues = out.waiting
    .filter((w) => w.item === "issue")
    .map((w) => w.result)
    .sort();
  assert.deepEqual(issues, [
    "ambiguous-delivery",
    "foreign",
    "foreign",
    "malformed",
    "out-of-scope",
    "unconfirmed",
  ]);
  const raised = out.waiting
    .filter((w) => w.item === "record")
    .map((w) => w.result)
    .sort();
  assert.deepEqual(raised, ["edited", "malformed", "not-approved-account", "not-yet-approved"]);
  assert.equal(recordResult(out, applied), "applied");
  assert.equal(rowOf(out, "alpha").records.length, 4, "the repeat is not listed again");
});

// Runs `check` on the rebuild with the board lost and given, in every listing
// order and page size, since neither may change a result.
async function everyWay(build, check, options = {}) {
  const base = build();
  const lost = await run(base.api, options);
  await check(lost, base.ids);
  await check(await run(base.api, { ...options, board: lost }), base.ids);
  for (const order of ORDERS) {
    for (const pageSize of [1, 3]) {
      const again = build({ pageSize });
      again.api.order = order;
      await check(await run(again.api, options), again.ids);
      await check(await run(again.api, { ...options, board: lost }), again.ids);
    }
  }
}

const HEAD_A = "a".repeat(40);
const HEAD_B = "b".repeat(40);

// Two reports of alpha, its evidence, fix and release, and a clean run at
// minute 6; `closes` adds the closes and answers their ids.
function failedCloses(closes) {
  return (options) => {
    const s = scenario(options);
    s.report(1, ["alpha"], 1);
    s.report(2, ["alpha"], 2);
    s.record(1, "evidence", "alpha", [[1, 1]], EV("confirmed"), { minute: 3 });
    s.record(1, "fix-commit", "alpha", [[1, 1]], { commit: FIX, rationale: "" }, { minute: 4 });
    s.record(1, "release", "alpha", [[1, 1]], { tag: "v1", rationale: "" }, { minute: 5 });
    s.report(3, ["other"], 6, { head: HEAD_A });
    const ids = {};
    const close = (name, occ, minute, replaces = null, disposition = "released") => {
      ids[name] = s.record(
        1,
        "close",
        "alpha",
        occ,
        { disposition, rationale: name },
        {
          minute,
          replaces: replaces && ids[replaces],
        },
      );
    };
    closes(close, s);
    return { ...s, ids };
  };
}
const BOTH = [
  [1, 1],
  [2, 1],
];
const raisedRecords = (out) => out.waiting.filter((w) => w.item === "record").map((w) => w.result);

test("C7 for a close: a correct close names the failed one and takes over; null beside it is a conflict", async () => {
  await everyWay(
    failedCloses((close) => {
      close("early", BOTH, 4);
      close("good", BOTH, 9, "early");
    }),
    (out, ids) => {
      assert.equal(recordResult(out, ids.early), "incomplete", "no release record yet");
      assert.equal(recordResult(out, ids.good), "applied");
      assert.equal(rowOf(out, "alpha").decisions.close.record, ids.good);
      assert.equal(rowOf(out, "alpha").final, true);
      assert.deepEqual(raisedRecords(out), [], "the failed close is taken over, not raised");
      assert.ok(
        rowOf(out, "alpha").records.some(
          (r) => r.record === ids.early && r.result === "incomplete",
        ),
        "kept in the row's history",
      );
    },
  );
  await everyWay(
    failedCloses((close) => {
      close("early", BOTH, 4);
      close("good", BOTH, 9);
      close("after", BOTH, 10, "early");
    }),
    (out, ids) => {
      assert.equal(recordResult(out, ids.early), "conflict");
      assert.equal(recordResult(out, ids.good), "conflict");
      assert.equal(recordResult(out, ids.after), "stale", "a close in conflict passed no C8");
      assert.equal(rowOf(out, "alpha").final, false);
      assert.deepEqual(raisedRecords(out), ["conflict", "conflict", "stale"]);
    },
  );
});

test("C7 for a close: a chain of two failed closes, then a good one that names the latest", async () => {
  const closes = (last) => (close) => {
    close("first", BOTH, 4);
    close("second", [[1, 1]], 7, "first");
    close("good", BOTH, 9, last);
  };
  await everyWay(failedCloses(closes("second")), (out, ids) => {
    assert.equal(recordResult(out, ids.first), "incomplete");
    assert.equal(recordResult(out, ids.second), "incomplete", "it does not name occurrence 2");
    assert.equal(recordResult(out, ids.good), "applied");
    assert.equal(rowOf(out, "alpha").final, true);
    assert.deepEqual(raisedRecords(out), []);
  });
  await everyWay(failedCloses(closes("first")), (out, ids) => {
    assert.equal(recordResult(out, ids.second), "conflict", "C8 is unchanged");
    assert.equal(recordResult(out, ids.good), "conflict");
    assert.equal(rowOf(out, "alpha").final, false);
    assert.deepEqual(
      raisedRecords(out).sort(),
      ["conflict", "conflict", "incomplete"],
      "no close that passed C8 names the first",
    );
  });
  await everyWay(
    failedCloses((close) => {
      close("first", BOTH, 4);
      close("second", [[1, 1]], 7, "first");
      close("backdated", BOTH, 6, "second");
    }),
    (out, ids) => {
      assert.equal(recordResult(out, ids.backdated), "stale", "at its turn the latest is first");
      assert.equal(recordResult(out, ids.second), "incomplete");
      assert.deepEqual(raisedRecords(out).sort(), ["incomplete", "stale"]);
    },
  );
  await everyWay(
    failedCloses((close) => {
      close("first", BOTH, 4);
      close("second", [[1, 1]], 7, "first");
    }),
    (out) => assert.deepEqual(raisedRecords(out), ["incomplete"], "only the latest is raised"),
  );
});

test("C7 for a close: a failed close after an applied one leaves the applied one current", async () => {
  const closes = (last) => (close) => {
    close("applied", BOTH, 7);
    close("failed", [[1, 1]], 8, "applied");
    close("next", BOTH, 9, last);
  };
  await everyWay(failedCloses(closes("failed")), (out, ids) => {
    assert.equal(recordResult(out, ids.applied), "applied");
    assert.equal(recordResult(out, ids.failed), "incomplete");
    assert.equal(recordResult(out, ids.next), "applied");
    assert.equal(rowOf(out, "alpha").decisions.close.record, ids.next);
    assert.deepEqual(raisedRecords(out), []);
  });
  await everyWay(failedCloses(closes("applied")), (out, ids) => {
    assert.equal(recordResult(out, ids.next), "conflict", "it must name the failed close");
    assert.equal(recordResult(out, ids.failed), "conflict");
    assert.equal(rowOf(out, "alpha").decisions.close.record, ids.applied, "still current");
    assert.equal(rowOf(out, "alpha").final, true);
    assert.deepEqual(raisedRecords(out), ["conflict", "conflict"]);
  });
  await everyWay(
    failedCloses((close) => {
      close("applied", BOTH, 7);
      close("failed", [[1, 1]], 8, "applied");
    }),
    (out, ids) => {
      assert.equal(rowOf(out, "alpha").decisions.close.record, ids.applied, "still current");
      assert.equal(rowOf(out, "alpha").final, true, "a failed close un-applies nothing");
      assert.deepEqual(raisedRecords(out), ["incomplete"]);
    },
  );
});

test("C7 for a close: a failed close that later passes keeps the row final and its successor current", async () => {
  const build = failedCloses((close, s) => {
    close("first", BOTH, 7);
    s.report(4, ["other"], 8, { head: HEAD_B });
    close("second", BOTH, 9, "first");
  });
  const descends = (unavailable) =>
    sourcesOf({ descends: (head) => (head === unavailable ? "unavailable" : "yes") });
  await everyWay(
    build,
    (out, ids) => {
      assert.equal(recordResult(out, ids.first), "unverifiable", "its only fresh run is unread");
      assert.equal(recordResult(out, ids.second), "applied");
      assert.equal(rowOf(out, "alpha").final, true);
      assert.deepEqual(raisedRecords(out), []);
    },
    { sources: descends(HEAD_A) },
  );
  const { api } = build();
  const before = await run(api, { sources: descends(HEAD_A) });
  for (const board of [null, before]) {
    const after = await run(api, { sources: descends(null), board });
    const { ids } = build();
    assert.equal(recordResult(after, ids.first), "applied");
    assert.equal(recordResult(after, ids.second), "applied");
    assert.equal(rowOf(after, "alpha").decisions.close.record, ids.second);
    assert.equal(rowOf(after, "alpha").final, true, "the row does not reopen");
  }
});

test("D: fresh evidence is newer than every occurrence before the close, and at an equal time it is not", async () => {
  const build = (minute) => (options) => {
    const s = scenario(options);
    s.report(1, ["alpha"], 1);
    s.record(1, "evidence", "alpha", [[1, 1]], EV("confirmed"), { minute: 2 });
    s.record(1, "fix-commit", "alpha", [[1, 1]], { commit: FIX, rationale: "" }, { minute: 3 });
    s.record(1, "release", "alpha", [[1, 1]], { tag: "v1", rationale: "" }, { minute: 4 });
    s.report(2, ["alpha"], 6);
    s.report(3, ["other"], minute);
    const ids = { close: s.record(1, "close", "alpha", BOTH, CLOSE("released"), { minute: 9 }) };
    return { ...s, ids };
  };
  for (const [minute, result] of [
    [5, "incomplete"],
    [6, "incomplete"],
    [7, "applied"],
  ]) {
    await everyWay(build(minute), (out, ids) => {
      assert.equal(recordResult(out, ids.close), result, `a clean run at minute ${minute}`);
      assert.equal(rowOf(out, "alpha").final, result === "applied");
    });
  }
});

const WRONG_FIX = "0".repeat(40);

// Two fork PRs, a wrong fix-commit replaced by the right one, and two releases.
function replacedFacts(options) {
  const s = scenario(options);
  s.report(1, ["alpha"], 1);
  const ids = {};
  const fact = (name, kind, values, minute, replaces) => {
    ids[name] = s.record(
      1,
      kind,
      "alpha",
      [[1, 1]],
      { ...values, rationale: "" },
      {
        minute,
        replaces: replaces && ids[replaces],
      },
    );
  };
  fact("fp1", "fork-pr", { ref: "hg89#2" }, 2);
  fact("fp2", "fork-pr", { ref: "hg89#3" }, 3, "fp1");
  fact("bad", "fix-commit", { commit: WRONG_FIX }, 3);
  fact("good", "fix-commit", { commit: FIX }, 4, "bad");
  fact("rel1", "release", { tag: "v1" }, 5);
  fact("rel2", "release", { tag: "v2" }, 6, "rel1");
  return { ...s, ids };
}
const factSources = (out) =>
  Object.fromEntries(rowOf(out, "alpha").facts.map((f) => [f.record, f.source]));

test("only the current fact of each kind is checked at its source; a replaced one is kept with no answer", async () => {
  const onlyRight = sourcesOf({
    onDefaultBranch: (commit) => (commit === FIX ? "yes" : "no"),
    tagContains: (tag, commit) => (tag === "v2" && commit === FIX ? "yes" : "no"),
    pullRequest: (ref) => (ref === "hg89#3" ? "yes" : "no"),
  });
  await everyWay(
    replacedFacts,
    (out, ids) => {
      const got = factSources(out);
      for (const name of ["fp1", "bad", "rel1"]) assert.equal(got[ids[name]], null, name);
      for (const name of ["fp2", "good", "rel2"]) assert.equal(got[ids[name]], "yes", name);
      assert.equal(waitingFor(out, "source-disagrees").length, 0, "a corrected fix is not raised");
    },
    { sources: onlyRight },
  );
  const currentWrong = sourcesOf({ onDefaultBranch: () => "no", tagContains: () => "no" });
  await everyWay(
    replacedFacts,
    (out, ids) => {
      const got = factSources(out);
      assert.equal(got[ids.bad], null);
      assert.equal(got[ids.good], "no");
      assert.equal(got[ids.rel2], "no");
      assert.deepEqual(
        waitingFor(out, "source-disagrees").map((w) => w.record),
        [ids.good, ids.rel2],
        "the current fix and release are raised, the replaced fix is not",
      );
    },
    { sources: currentWrong },
  );
});

test("a fork PR its source no longer shows is kept with its answer and not raised", async () => {
  await everyWay(
    replacedFacts,
    (out, ids) => {
      assert.equal(factSources(out)[ids.fp2], "no", "the answer sits beside the fact");
      assert.equal(waitingFor(out, "source-disagrees").length, 0);
    },
    { sources: sourcesOf({ pullRequest: () => "no" }) },
  );
});

test("a finding the board holds is raised with what the read gives, not replay", async () => {
  await everyWay(
    (options) => {
      const s = scenario(options);
      s.report(1, ["alpha"], 1);
      s.record(1, "evidence", "alpha", [[1, 1]], EV("rejected"), { minute: 2 });
      s.record(1, "close", "alpha", [[1, 1]], CLOSE("rejected"), { minute: 3 });
      s.report(2, ["alpha"], 4);
      return { ...s, ids: {} };
    },
    (out) => {
      const raised = out.waiting.filter((w) => w.item === "finding");
      assert.deepEqual(
        raised.map((w) => `${w.issue - ISSUE_BASE}:${w.result}`),
        ["2:recurrence-after-close"],
      );
    },
  );
});

// Report 1 and report 2 both give alpha; `variant` rules report 2 out at A4
// or A5 or leaves it a report, and the evidence and close name `occ`.
function heldBySecond(variant, occ) {
  return (options) => {
    const s = scenario(options);
    s.report(1, ["alpha"], 1);
    s.report(2, ["alpha"], 2, variant === "unconfirmed" ? { entry: false } : {});
    if (variant === "ambiguous-delivery") {
      const second = s.api.issues.find((i) => i.number === ISSUE_BASE + 2);
      s.api.issues.push({
        ...second,
        number: ISSUE_BASE + 50,
        body: `${MARKER_PREFIX}broken ${delivery(2)} -->`,
        user: { id: OTHER },
      });
    }
    const ids = {};
    ids.ev = s.record(1, "evidence", "alpha", occ, EV("rejected"), { minute: 4 });
    ids.close = s.record(1, "close", "alpha", occ, CLOSE("rejected"), { minute: 5 });
    return { ...s, ids };
  };
}
const rowItems = (out) =>
  out.waiting
    .filter((w) => w.item === "row" && w.result !== "missing")
    .map((w) => `${w.concept}:${w.issue - ISSUE_BASE}:${w.result}`);

test("a report ruled out at A4 or A5 holds open the rows it names, and its row is raised beside it", async () => {
  for (const variant of ["ambiguous-delivery", "unconfirmed"]) {
    await everyWay(heldBySecond(variant, [[1, 1]]), (out, ids) => {
      const alpha = rowOf(out, "alpha");
      assert.equal(recordResult(out, ids.close), "applied", "records are judged as now");
      assert.equal(alpha.occurrences.length, 1, "the issue still gives no occurrence");
      assert.deepEqual(alpha.held, [ISSUE_BASE + 2]);
      assert.equal(alpha.final, false, `${variant}: an unreadable report never finishes it`);
      assert.deepEqual(rowItems(out), [`alpha:2:${variant}`]);
      assert.ok(
        out.waiting.some((w) => w.item === "issue" && w.issue === ISSUE_BASE + 2),
        "the issue is raised too",
      );
    });
    await everyWay(heldBySecond(variant, BOTH), (out, ids) => {
      assert.equal(recordResult(out, ids.close), "out-of-scope");
      assert.equal(rowOf(out, "alpha").final, false);
    });
  }
});

test("once report 2 reads as a report again, the row is judged as usual", async () => {
  await everyWay(heldBySecond("report", [[1, 1]]), (out, ids) => {
    assert.equal(recordResult(out, ids.close), "incomplete", "it does not name (2, 1)");
    assert.deepEqual(rowOf(out, "alpha").held, []);
    assert.equal(rowOf(out, "alpha").final, false);
    assert.deepEqual(rowItems(out), []);
  });
  await everyWay(heldBySecond("report", BOTH), (out, ids) => {
    assert.equal(recordResult(out, ids.close), "applied");
    assert.equal(rowOf(out, "alpha").final, true);
    assert.deepEqual(rowItems(out), []);
  });
});

// The listing orders and page sizes `everyWay` tries, for a test that must
// change the destination between a board and the rebuild that is given it.
async function eachListing(build, check) {
  const ways = [{}, ...ORDERS.flatMap((order) => [1, 3].map((pageSize) => ({ order, pageSize })))];
  for (const { order, pageSize } of ways) {
    const s = build(pageSize === undefined ? undefined : { pageSize });
    if (order) s.api.order = order;
    await check(s);
  }
}
const missingOccurrences = (out) =>
  waitingFor(out, "missing").filter((w) => w.item === "occurrence").length;

test("an entry deleted or written back holds the row open until the path holds the publisher's one commit again", async () => {
  // With BOTH the close also misses (2, 1); with (1, 1) only the hold keeps the row open.
  for (const [occ, before, after] of [
    [BOTH, true, "out-of-scope"],
    [[[1, 1]], false, "applied"],
  ]) {
    await eachListing(heldBySecond("report", occ), async (s) => {
      const board = await run(s.api);
      assert.equal(rowOf(board, "alpha").final, before);
      const path = `executions/${delivery(2)}.json`;
      const entry = s.api.files.get(path);
      const history = [...s.api.commits.get(path)];
      const held = async (label) => {
        for (const given of [null, board]) {
          const out = await run(s.api, { board: given });
          assert.equal(recordResult(out, s.ids.close), after, label);
          assert.deepEqual(rowOf(out, "alpha").held, [ISSUE_BASE + 2], label);
          assert.equal(rowOf(out, "alpha").final, false, label);
          assert.deepEqual(rowItems(out), ["alpha:2:unconfirmed"], label);
          assert.equal(missingOccurrences(out), given === null ? 0 : 1, label);
        }
      };
      s.api.files.delete(path);
      await held("deleted");
      s.api.files.set(path, entry);
      await held("written back by a person");
      s.api.files.delete(path);
      s.api.files.set(path, entry, { by: PUBLISHER });
      await held("written back by the publisher");
      s.api.commits.set(path, history);
      for (const given of [null, board]) {
        const out = await run(s.api, { board: given });
        assert.deepEqual(rowOf(out, "alpha").held, []);
        assert.ok(same(out.rows, board.rows), "the publisher's one commit again");
        assert.deepEqual(rowItems(out), []);
      }
    });
  }
});

test("a report changed so that A2 refuses it holds nothing: the row can become final, and only the issue is raised", async () => {
  await eachListing(heldBySecond("report", [[1, 1]]), async (s) => {
    const board = await run(s.api);
    assert.equal(rowOf(board, "alpha").final, false);
    const second = s.api.issues.find((i) => i.number === ISSUE_BASE + 2);
    second.body = `${second.body}\n\nedited`;
    for (const given of [null, board]) {
      const out = await run(s.api, { board: given });
      assert.equal(rowOf(out, "alpha").final, true);
      assert.deepEqual(rowItems(out), []);
      assert.ok(out.waiting.some((w) => w.item === "issue" && w.result === "malformed"));
      assert.equal(missingOccurrences(out), given === null ? 0 : 1, "or the difference from it");
    }
  });
});

test("D: a released close asks each source about the current fix, not one it replaced", async () => {
  const build = (options) => {
    const s = scenario(options);
    s.report(1, ["alpha"], 1);
    s.report(2, ["alpha"], 2);
    s.record(1, "evidence", "alpha", [[1, 1]], EV("confirmed"), { minute: 3 });
    const bad = s.record(
      1,
      "fix-commit",
      "alpha",
      [[1, 1]],
      { commit: WRONG_FIX, rationale: "" },
      {
        minute: 4,
      },
    );
    s.record(
      1,
      "fix-commit",
      "alpha",
      [[1, 1]],
      { commit: FIX, rationale: "" },
      {
        minute: 5,
        replaces: bad,
      },
    );
    s.record(1, "release", "alpha", [[1, 1]], { tag: "v1", rationale: "" }, { minute: 6 });
    s.report(3, ["other"], 7, { head: HEAD_A });
    const ids = { close: s.record(1, "close", "alpha", BOTH, CLOSE("released"), { minute: 9 }) };
    return { ...s, ids };
  };
  await everyWay(
    build,
    (out, ids) => {
      assert.equal(recordResult(out, ids.close), "applied");
      assert.equal(rowOf(out, "alpha").final, true);
    },
    { sources: onlyThe(FIX, "v1", HEAD_A) },
  );
  const right = onlyThe(FIX, "v1", HEAD_A);
  const replaced = onlyThe(WRONG_FIX, "v1", HEAD_A);
  for (const name of ["onDefaultBranch", "tagContains", "descends"]) {
    await everyWay(
      build,
      (out, ids) => assert.equal(recordResult(out, ids.close), "incomplete", name),
      { sources: { ...right, [name]: replaced[name] } },
    );
  }
});

test("C7: a record with no replaces once a chain has moved on conflicts with the first, by C8", async () => {
  await everyWay(
    (options) => {
      const s = scenario(options);
      s.report(1, ["alpha"], 1);
      const ids = {};
      ids.e1 = s.record(1, "evidence", "alpha", [[1, 1]], EV("confirmed"), { minute: 2 });
      ids.e2 = s.record(1, "evidence", "alpha", [[1, 1]], EV("rejected"), {
        minute: 3,
        replaces: ids.e1,
      });
      ids.e3 = s.record(1, "evidence", "alpha", [[1, 1]], EV("below-floor"), { minute: 5 });
      return { ...s, ids };
    },
    (out, ids) => {
      assert.equal(recordResult(out, ids.e1), "conflict");
      assert.equal(recordResult(out, ids.e3), "conflict");
      assert.equal(recordResult(out, ids.e2), "stale", "its predecessor is in conflict");
      assert.equal(rowOf(out, "alpha").evidence, "untriaged");
    },
  );
});

test("records at one time are taken by record id, then by comment id, whatever order the destination gives", async () => {
  const { body, idOf } = await import("./fakes.mjs");
  const seen = new Set();
  for (const rationale of ["0", "1", "2", "3", "4", "5", "6", "7"]) {
    const s = scenario();
    s.report(1, ["alpha"], 1);
    const occ = [[1, 1]];
    const e1 = s.record(
      1,
      "evidence",
      "alpha",
      occ,
      { outcome: "confirmed", rationale },
      {
        minute: 2,
        id: 20,
      },
    );
    const values = { outcome: "rejected", rationale: "" };
    const text = body("evidence", "alpha", [{ delivery: delivery(1), finding: 1 }], values, e1);
    const e1First = e1 < idOf(text);
    seen.add(e1First);
    // The comment ids run against the record ids, so only the record id decides.
    const e2 = s.record(
      1,
      "evidence",
      "alpha",
      occ,
      {},
      {
        body: text,
        minute: 2,
        id: e1First ? 10 : 30,
      },
    );
    const sev = s.record(
      1,
      "severity",
      "alpha",
      occ,
      { severity: "low", rationale: "" },
      {
        minute: 3,
        id: 41,
      },
    );
    s.record(
      1,
      "severity",
      "alpha",
      occ,
      { severity: "low", rationale: "" },
      { minute: 3, id: 40 },
    );
    const s2 = settings();
    const destination = await readDestination({ api: s.api, settings: s2 });
    for (const order of ORDERS) {
      const out = await rebuild({
        settings: s2,
        destination: { ...destination, comments: order([...destination.comments]) },
        sources: sourcesOf(),
        board: null,
      });
      assert.equal(recordResult(out, e1), "applied");
      assert.equal(recordResult(out, e2), e1First ? "applied" : "stale");
      assert.equal(rowOf(out, "alpha").decisions.evidence.record, e1First ? e2 : e1);
      const copy = rowOf(out, "alpha").records.find((r) => r.record === sev);
      assert.equal(copy.comment, 40, "a copy counts at its lower comment id");
    }
  }
  assert.equal(seen.size, 2, "both record id orders are tried");
});

test("differences: a row the board lacks is added", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  const board = await run(s.api);
  s.report(2, ["beta"], 2);
  const out = await run(s.api, { board });
  assert.deepEqual(out.differences, [{ concept: "beta", change: "added" }]);
});

test("each question is asked of a source once per rebuild", async () => {
  const { s } = released();
  s.record(1, "fork-pr", "alpha", [[1, 1]], { ref: "hg89#2", rationale: "" }, { minute: 8 });
  const calls = new Map();
  const counted = Object.fromEntries(
    Object.entries(STRICT).map(([name, fn]) => [
      name,
      (...args) => {
        const k = JSON.stringify([name, ...args]);
        calls.set(k, (calls.get(k) ?? 0) + 1);
        return fn(...args);
      },
    ]),
  );
  const out = await run(s.api, { sources: counted });
  assert.equal(rowOf(out, "alpha").final, true);
  const names = new Set([...calls.keys()].map((k) => JSON.parse(k)[0]));
  assert.deepEqual([...names].sort(), [
    "descends",
    "onDefaultBranch",
    "pullRequest",
    "tagContains",
  ]);
  assert.ok(
    [...calls.values()].every((n) => n === 1),
    "a question asked twice",
  );
});
