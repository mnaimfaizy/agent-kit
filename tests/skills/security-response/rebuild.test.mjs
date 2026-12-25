// Unit: rebuilding the board from the fake destination: table C rows C5 to
// C11 and table D, each result, what it raises and its order, and a lost board.

import assert from "node:assert/strict";
import { test } from "node:test";

import { readDestination } from "../../../skills/security-response/response-destination.mjs";
import { rebuild } from "../../../skills/security-response/response-rebuild.mjs";
import {
  FIX,
  MINUTE,
  T0,
  ISSUE_BASE,
  ORDERS,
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

const EV = (outcome) => ({ outcome, rationale: "why" });
const CLOSE = (disposition) => ({ disposition, rationale: "done" });

// Every record kind, a close, a recurrence after it, a second close, and an
// occurrence at exactly that close's time.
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
    ["fork-pr:yes", "fork-pr:yes", "fix-commit:yes", "release:yes", "cve-request:null"],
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

  for (const order of ORDERS) {
    for (const pageSize of [1, 3]) {
      const again = longScenario({ pageSize });
      again.api.order = order;
      assert.ok(same((await run(again.api)).rows, withoutBoard.rows), "any order");
      assert.ok(same((await run(again.api, { board: withoutBoard })).rows, withoutBoard.rows));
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
  for (const id of [a, b, c, d]) {
    assert.ok(out.waiting.some((w) => w.result === "out-of-scope"));
    assert.ok([undefined, "out-of-scope"].includes(recordResult(out, id)));
  }
  assert.equal(
    waitingFor(out, "out-of-scope").length,
    3 + 0 + 1,
    "c is on the second issue; b and d name occurrences B never gave",
  );
});

test("C6: a predecessor that is unknown, of another kind, or failed C1 to C5", async () => {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  const occ = [[1, 1]];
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
  const out = await run(s.api);
  for (const id of [unknown, otherKind, fromForeign])
    assert.equal(recordResult(out, id), "missing-predecessor");
  assert.equal(waitingFor(out, "missing-predecessor").length, 3);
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
  over = {},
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
  s.record(1, "fix-commit", "alpha", [[1, 1]], { commit: FIX, rationale: "" }, { minute: 4 });
  s.record(1, "release", "alpha", [[1, 1]], { tag: "v1", rationale: "" }, { minute: 5 });
  if (fresh) s.report(3, freshOptions.concepts ?? ["other"], 6, freshOptions);
  const close = s.record(1, "close", "alpha", closeOcc, CLOSE("released"), { minute: minuteClose });
  return { s, close, over };
}

test("D: a released close needs the fix on the default branch, in the tag, and fresh evidence", async () => {
  const ok = released();
  assert.equal(recordResult(await run(ok.s.api), ok.close), "applied");
  assert.equal(rowOf(await run(ok.s.api), "alpha").final, true);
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
    [{ freshOptions: { completion: { state: "stopped", limit: "turns" } } }, {}, "incomplete"],
    [{ freshOptions: { concepts: ["alpha"] } }, {}, "incomplete"],
    [{ freshOptions: { concepts: ["Bad", "other"] } }, {}, "incomplete"],
    [{ freshOptions: { concepts: ["x", "x"] } }, {}, "incomplete"],
    [{ minuteClose: 6 }, {}, "incomplete"],
    [{ closeOcc: [[1, 1]] }, {}, "incomplete"],
    // C9 comes before C10.
    [{ closeOcc: [[1, 1]] }, { onDefaultBranch: () => "unavailable" }, "unverifiable"],
  ];
  for (const [shape, over, result] of cases) {
    const { s, close } = released(shape);
    const out = await run(s.api, { sources: sourcesOf(over) });
    assert.equal(recordResult(out, close), result);
    assert.equal(rowOf(out, "alpha").final, false);
    assert.equal(waitingFor(out, result).length, 1);
  }
});

test("D: an Execution entry with no Report issue is never evidence of a fix", async () => {
  const { s, close } = released({ fresh: false });
  const subject = subjectOf({ concepts: ["other"] });
  s.api.files.set(`executions/${delivery(50)}.json`, {
    bytes: entryBytesOf({ delivery: delivery(50), digest: digestOf(50), subject }),
    commits: [],
  });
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
  ];
  for (const [disposition, before, result] of cases) {
    const s = scenario();
    s.report(1, ["alpha"], 1);
    before.forEach(([kind, values], i) =>
      s.record(1, kind, "alpha", [[1, 1]], values, { minute: 2 + i }),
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
