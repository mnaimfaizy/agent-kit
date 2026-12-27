// The Execution entry for each ending, over the Confidential destination and
// the fake GitHub API: its fields, one entry only, byte for byte on a repeat
// and with a lost Checkpoint folder, and no receipt without a valid result.
// "No second entry" is shown over the fake API only. Static: it starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  deliveryDigest,
  incompleteRunSubject,
  noResultSubject,
  sameRun,
} from "../cli/src/security/audit-delivery.mjs";
import { auditEnvelope } from "../cli/src/security/audit-payload.mjs";
import {
  deliveryParts,
  entryPath,
  executionEntry,
} from "../cli/src/security/confidential-destination.mjs";
import { FACTS, STOPPED, SUBJECT, executionOf, fakeStore } from "./audit-delivery-fakes.mjs";
import { HEAD, SOURCE } from "./audit-payload-fixtures.mjs";
import { carriesNothing, commitFile, fakeApi, setup } from "./confidential-destination-fakes.mjs";

const NONE = noResultSubject("nothing-handed-over");
const REFUSED = noResultSubject("transfer-refused");
const incomplete = (completion) =>
  incompleteRunSubject(
    auditEnvelope({ version: 1, source: SOURCE, mode: "full", head: HEAD, completion }),
  );

// Each ending, with the result and completion rule 2 gives it.
const ENDINGS = [
  ["clean", SUBJECT["full-clean"], { state: "clean" }, { state: "completed" }],
  ["with findings", SUBJECT["full-medium"], { state: "report-expected" }, { state: "completed" }],
  [
    "pr with findings",
    SUBJECT["pr-introduced"],
    { state: "report-expected" },
    { state: "completed" },
  ],
  ...[
    { state: "no-report" },
    { state: "stopped", limit: "turns" },
    { state: "failed", exit_code: 3 },
  ].map((c) => [
    `not completed, ${c.state}`,
    incomplete(c),
    { state: "no-valid-result", reason: "run-not-completed" },
    c,
  ]),
  [
    "nothing handed over",
    NONE,
    { state: "no-valid-result", reason: "nothing-handed-over" },
    undefined,
  ],
  [
    "refused for good",
    REFUSED,
    { state: "no-valid-result", reason: "transfer-refused" },
    undefined,
  ],
];

const entryOf = (t) => {
  const files = [...t.api.files().entries()];
  assert.equal(files.length, 1, "exactly one entry file");
  const [path, file] = files[0];
  return { path, file, json: JSON.parse(file.bytes.toString("utf8")) };
};

test("each ending leaves exactly one entry whose result and completion are rule 2's", async () => {
  for (const [name, subject, result, completion] of ENDINGS) {
    const t = setup(subject);
    const got = await t.deliver();
    const { path, file, json } = entryOf(t);
    assert.equal(path, entryPath(t.store.only().delivery), name);
    assert.equal(file.commits.length, 1, name);
    const execution = executionOf(subject);
    const expected = {
      version: 1,
      source: execution.source,
      mode: execution.mode,
      head: execution.head,
      ...(execution.mode === "pr" ? { base: execution.base } : {}),
      run: FACTS.run,
      harness: FACTS.harness,
      kit: FACTS.kit,
      usage: FACTS.usage,
      result,
      ...(completion === undefined ? {} : { completion }),
    };
    assert.deepEqual(json.entry, expected, name);
    assert.equal(json.marker.digest, deliveryDigest(FACTS, subject).sha256, name);
    const valid = result.state !== "no-valid-result" || result.reason === "run-not-completed";
    if (valid) {
      assert.equal(got.status, "delivered", name);
      assert.equal(t.store.only().state, "verified", name);
    } else {
      assert.deepEqual(got, { status: "pending", reason: "no-receipt" }, name);
      const cp = t.store.only();
      assert.equal(cp.state, "writing", name);
      assert.deepEqual(cp.parts, [{ part: "execution", status: "confirmed" }], name);
      assert.equal(cp.holder, null, name);
      assert.ok(!Object.hasOwn(cp, "receipt"), name);
    }
    assert.equal(t.api.issues.length, result.state === "report-expected" ? 1 : 0, name);
    carriesNothing(t);
  }
});

test("a no-result subject is delivered in the part execution only", () => {
  for (const subject of [NONE, REFUSED]) assert.deepEqual(deliveryParts(subject), ["execution"]);
  assert.throws(() => deliveryParts({ version: 2, refusal: NONE.refusal }), TypeError);
});

test("only an opened payload with no findings is clean", async () => {
  const clean = ENDINGS.filter(([, , result]) => result.state === "clean");
  assert.deepEqual(
    clean.map(([name]) => name),
    ["clean"],
  );
  for (const [name, subject] of ENDINGS) {
    const t = setup(subject);
    await t.deliver();
    const { json } = entryOf(t);
    const payload = !Object.hasOwn(subject, "refusal");
    const clear = payload && subject.report.findings.length === 0;
    assert.equal(json.entry.result.state === "clean", clear, name);
  }
});

test("a repeat, a lost answer to the write and an empty Checkpoint folder leave the one entry byte for byte", async () => {
  for (const [name, subject, result] of ENDINGS) {
    const t = setup(subject);
    const first = await t.deliver();
    const { file } = entryOf(t);
    const bytes = file.bytes;
    for (let n = 0; n < 2; n += 1) assert.deepEqual(await t.deliver(), first, name);
    const lost = setup(subject, { api: t.api, store: fakeStore() });
    const again = await lost.deliver();
    const valid = result.state !== "no-valid-result" || result.reason === "run-not-completed";
    // With the folder lost, a valid delivery finds every part and verifies; one
    // with no valid result cannot own its entry.
    assert.equal(again.status, valid ? "delivered" : "suspended", name);
    if (!valid) assert.ok(!Object.hasOwn(lost.store.only(), "receipt"), name);
    const after = entryOf(lost);
    assert.ok(after.file.bytes.equals(bytes), `${name}: the same bytes`);
    assert.equal(after.file.commits.length, 1, `${name}: one commit`);
    assert.ok(t.api.issues.length <= 1, name);
  }
  // A lost answer to the write: the entry is created, its answer is not received.
  for (const [name, subject] of ENDINGS) {
    const t = setup(subject);
    let dropped = false;
    t.api.behave.request = async (req, real) => {
      const got = await real();
      if (req.method === "PUT" && !dropped) {
        dropped = true;
        return { status: 502, headers: {}, body: {} };
      }
      return got;
    };
    await t.deliver();
    t.api.behave = {};
    const bytes = entryOf(t).file.bytes;
    await t.deliver();
    assert.ok(entryOf(t).file.bytes.equals(bytes), name);
    assert.equal(entryOf(t).file.commits.length, 1, name);
  }
});

test("after an entry with no valid result, a genuine transfer writes nothing and gets no receipt", async () => {
  for (const opened of [SUBJECT["full-clean"], SUBJECT["full-medium"], STOPPED]) {
    // pending after transfer-refused
    const a = setup(REFUSED);
    await a.deliver();
    const bytes = entryOf(a).file.bytes;
    const later = setup(opened, { api: a.api, store: a.store, time: a.time });
    assert.deepEqual(await later.deliver(), { status: "pending", reason: "look-only" });
    assert.ok(entryOf(a).file.bytes.equals(bytes));
    assert.equal(a.api.issues.length, 0);
    // refused digest-mismatch after nothing-handed-over
    const b = setup(NONE);
    await b.deliver();
    const other = setup(opened, { api: b.api, store: b.store, time: b.time });
    assert.deepEqual(await other.deliver(), { status: "refused", reason: "digest-mismatch" });
    assert.equal(b.api.files().size, 1);
    // suspended with an empty folder
    for (const first of [REFUSED, NONE]) {
      const c = setup(first);
      await c.deliver();
      const lost = setup(opened, { api: c.api, store: fakeStore(), time: c.time });
      assert.equal((await lost.deliver()).status, "suspended");
      assert.ok(!Object.hasOwn(lost.store.only(), "receipt"));
      assert.equal(c.api.files().size, 1);
      assert.equal(entryOf(c).file.commits.length, 1);
    }
  }
});

test("a new Execution identity gets its own entry", async () => {
  const a = setup(NONE);
  await a.deliver();
  const b = setup(NONE, { api: a.api });
  b.request.execution = { ...b.request.execution, execution: "run-2" };
  assert.deepEqual(await b.deliver(), { status: "pending", reason: "no-receipt" });
  assert.equal(a.api.files().size, 2);
});

test("a second create accepted as an update after a lost folder and a late write: suspended, no receipt", async () => {
  for (const [name, subject] of ENDINGS) {
    const t = setup(subject);
    // The first create is held and answered with no proof; it lands later.
    let held = null;
    t.api.behave.request = async (req, real) => {
      if (req.method === "PUT" && held === null) {
        held = req;
        return { status: 502, headers: {}, body: {} };
      }
      return real();
    };
    const first = await t.deliver();
    assert.equal(first.status, "pending", name);
    assert.equal(t.api.files().size, 0, name);
    const lost = setup(subject, { api: t.api, store: fakeStore(), time: t.time });
    let landed = false;
    t.api.behave.request = async (req, real) => {
      if (req.method !== "PUT") return real();
      const path = req.path.replace(/^\/repos\/[^/]+\/[^/]+\/contents\//, "");
      const commit = ({ body }) =>
        commitFile(t.api, path, Buffer.from(body.content, "base64"), { message: body.message });
      if (!landed) {
        landed = true;
        commit(held);
      }
      // As if the create without `sha` were taken as an update of the file now there.
      commit(req);
      return { status: 200, headers: {}, body: {} };
    };
    const got = await lost.deliver();
    t.api.behave = {};
    assert.equal(got.status, "suspended", name);
    assert.ok(!Object.hasOwn(lost.store.only(), "receipt"), name);
    assert.equal(entryOf(t).file.commits.length, 2, `${name}: the fake made a second commit`);
    assert.equal(t.api.issues.length, 0, `${name}: no report filed`);
  }
});

test("the facts recorded are the facts given, never the publisher's own version", async () => {
  const facts = {
    ...FACTS,
    kit: "0.9.1-alpha.3",
    harness: "custom:local",
    usage: { state: "unknown" },
  };
  const t = setup(NONE);
  t.request.facts = facts;
  await t.deliver();
  const { json } = entryOf(t);
  assert.equal(json.entry.kit, "0.9.1-alpha.3");
  assert.equal(json.entry.harness, "custom:local");
  assert.deepEqual(json.entry.usage, { state: "unknown" });
  assert.deepEqual(fakeApi().issues, []);
});

test("the entry's run comes from the Execution identity, not the envelope", () => {
  const subject = SUBJECT["full-clean"];
  const execution = { ...executionOf(subject), source: SOURCE.id + 1, head: "e".repeat(40) };
  const bytes = executionEntry({
    delivery: "d".repeat(64),
    digest: "f".repeat(64),
    execution,
    facts: FACTS,
    subject,
  });
  const { entry } = JSON.parse(bytes.toString("utf8"));
  assert.equal(entry.source, SOURCE.id + 1);
  assert.equal(entry.head, "e".repeat(40));
});

// Only `result` and `completion` come from the subject. An envelope whose run is
// not the Execution identity's is refused before an entry is written; the
// publisher then records `transfer-refused` (its refusal suite's final rows).
test("a changed envelope or payload moves no entry field but result and completion", () => {
  const execution = executionOf(SUBJECT["full-medium"]);
  const entryOf = (subject) =>
    JSON.parse(
      executionEntry({
        delivery: "d".repeat(64),
        digest: "f".repeat(64),
        execution,
        facts: FACTS,
        subject,
      }).toString("utf8"),
    ).entry;
  const others = ({ result, completion, ...rest }) => rest;
  const changes = [
    ["the source id", false, (s) => (s.envelope.source.id += 1)],
    ["the source's name", true, (s) => (s.envelope.source.repository = "owner/other")],
    [
      "mode pr with a base",
      false,
      (s) => Object.assign(s.envelope, { mode: "pr", base: "2".repeat(40) }),
    ],
    ["the head", false, (s) => (s.envelope.head = "e".repeat(40))],
    ["a base in full mode", false, (s) => (s.envelope.base = "2".repeat(40))],
    ["the completion", true, (s) => (s.envelope.completion = { state: "failed", exit_code: 1 })],
  ];
  // An incomplete run's envelope holds no input.
  const payloadChanges = [
    ["the input digest", (s) => (s.envelope.input.sha256 = "0".repeat(64))],
    ["a finding's title", (s) => (s.report.findings[0].title = "Another synthetic title")],
    ["no findings", (s) => (s.report.findings = [])],
  ];
  for (const [kind, subject] of [
    ["a payload", SUBJECT["full-medium"]],
    ["an incomplete run", STOPPED],
  ]) {
    const before = entryOf(subject);
    const cases = [
      ...changes,
      ...(kind === "a payload" ? payloadChanges.map(([n, f]) => [n, true, f]) : []),
    ];
    for (const [name, matches, change] of cases) {
      const changed = structuredClone(subject);
      change(changed);
      const after = entryOf(changed);
      assert.deepEqual(others(after), others(before), `${kind}, ${name}`);
      assert.equal(sameRun(execution, changed.envelope), matches, `${kind}, ${name}`);
    }
  }
});
