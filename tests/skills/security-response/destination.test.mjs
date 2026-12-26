// Unit: reading a Reporting destination over the fake API: table A for each
// issue, each row's result and its order against the rows beside it, every
// page, any listing order, and a failed read.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  entryFits,
  readDestination,
} from "../../../skills/security-response/response-destination.mjs";
import {
  ISSUE_BASE,
  MINUTE,
  ORDERS,
  OTHER,
  OWNER,
  PUBLISHER,
  SOURCE,
  T0,
  addComment,
  addReport,
  body,
  delivery,
  digestOf,
  entryBytesOf,
  fakeApi,
  reportBodyOf,
  same,
  settings,
  subjectOf,
} from "./fakes.mjs";

const read = (api, extra) => readDestination({ api, settings: settings(extra) });
const resultOf = async (api, n) =>
  (await read(api)).issues.find((i) => i.number === ISSUE_BASE + n).result;

function oneReport(options = {}) {
  const api = fakeApi();
  addReport(api, { n: 1, concepts: ["a-concept"], time: T0, ...options });
  return api;
}

const good = () =>
  reportBodyOf({
    delivery: delivery(1),
    digest: digestOf(1),
    subject: subjectOf({ concepts: ["a-concept"] }),
  });
const [line, ...restLines] = good().split("\n");
const rest = restLines.join("\n");

test("A1: an issue whose first line does not start with the delivery marker is ignored", async () => {
  for (const text of [null, "", "hello", ` ${good()}`, `\n${good()}`]) {
    assert.equal(await resultOf(oneReport({ body: text }), 1), "ignored");
  }
});

test("A2: a marker that does not parse, another part, a content that does not fit, another title or an unreadable body is malformed", async () => {
  const m = JSON.parse(line.slice(24, -4));
  const withMarker = (marker, tail = rest) =>
    `<!-- agent-kit-delivery ${JSON.stringify(marker)} -->\n${tail}`;
  const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  const bodies = [
    `<!-- agent-kit-delivery {nope -->\n${rest}`,
    withMarker(sorted({ ...m, part: "execution" })),
    withMarker(sorted({ ...m, version: 2 })),
    withMarker(sorted({ ...m, content: "0".repeat(64) })),
    `${line}\n${rest} changed`,
    line,
    `${line} \n${rest}`,
    // The same marker, not in its canonical form.
    withMarker(Object.fromEntries(Object.entries(sorted(m)).reverse())),
    `<!-- agent-kit-delivery ${JSON.stringify(sorted(m), null, 1).replaceAll("\n", "")} -->\n${rest}`,
  ];
  for (const text of bodies)
    assert.equal(await resultOf(oneReport({ body: text }), 1), "malformed");
  assert.equal(await resultOf(oneReport({ title: "Other" }), 1), "malformed");
  // Content that fits, over text that is not in reportBody's shape.
  const shapes = [
    rest.replace("## Notes\n\nNo notes.", "## Notes\n\nSome notes."),
    rest.replace("**Concept id (provisional)**", "**Concept**"),
    rest.replace("## Finding 1", "## Finding 2"),
    `${rest}\n\n## Finding 2`,
    rest.replace("**Title**", "**Severity**"),
    rest.replace("```\nfull\n```", "````\nfull\n````"),
  ];
  for (const tail of shapes) {
    const content = (await import("../../../skills/security-response/response-records.mjs")).sha256(
      tail,
    );
    assert.equal(
      await resultOf(oneReport({ body: withMarker(sorted({ ...m, content }), tail) }), 1),
      "malformed",
    );
  }
});

test("A2 comes before A3: a malformed issue by another author is malformed", async () => {
  assert.equal(await resultOf(oneReport({ title: "Other", author: OTHER }), 1), "malformed");
});

test("A3: a report not written by the publisher is foreign", async () => {
  assert.equal(await resultOf(oneReport({ author: OTHER }), 1), "foreign");
  assert.equal(await resultOf(oneReport({ author: null }), 1), "foreign");
});

test("A4: another issue that names the Delivery identity, parsed or as text, whoever wrote it", async () => {
  for (const second of [good(), `<!-- agent-kit-delivery broken ${delivery(1)} -->`]) {
    for (const author of [PUBLISHER, OTHER]) {
      const api = oneReport();
      api.issues.push({
        ...api.issues[0],
        number: ISSUE_BASE + 99,
        body: second,
        user: { id: author },
      });
      assert.equal(await resultOf(api, 1), "ambiguous-delivery");
    }
  }
  const api = oneReport();
  api.issues.push({ ...api.issues[0], number: ISSUE_BASE + 99, body: `hello ${delivery(1)}` });
  assert.equal(
    await resultOf(api, 1),
    "report",
    "a line that does not start with the prefix claims nothing",
  );
  const pr = oneReport();
  pr.issues.push({ ...pr.issues[0], number: ISSUE_BASE + 99, pull_request: {} });
  assert.equal(await resultOf(pr, 1), "report", "a pull request is not an issue");
});

test("A4 comes after A3: a foreign issue that shares its delivery is foreign", async () => {
  const api = oneReport({ author: OTHER });
  api.issues.push({ ...api.issues[0], number: ISSUE_BASE + 99 });
  assert.equal(await resultOf(api, 1), "foreign");
});

test("A5: a missing, unfit, mismatched or unattributed Execution entry is unconfirmed", async () => {
  const subject = subjectOf({ concepts: ["a-concept"] });
  const bytes = entryBytesOf({ delivery: delivery(1), digest: digestOf(1), subject });
  const other = entryBytesOf({ delivery: delivery(1), digest: digestOf(2), subject });
  const otherDelivery = entryBytesOf({ delivery: delivery(2), digest: digestOf(1), subject });
  const cases = [
    { entry: false },
    { entryBytes: Buffer.from(`${bytes.toString()} `) },
    { entryBytes: Buffer.from(bytes.toString().replace('"completed"', '"done"')) },
    { entryBytes: Buffer.from("not json") },
    { entryBytes: other },
    { entryBytes: otherDelivery },
    { entryAuthor: OTHER },
    { signed: false },
  ];
  for (const c of cases) assert.equal(await resultOf(oneReport(c), 1), "unconfirmed");
  for (const by of [PUBLISHER, OWNER]) {
    const changed = oneReport();
    const path = `executions/${delivery(1)}.json`;
    const entry = changed.files.get(path);
    changed.files.set(path, Buffer.from(`${entry.toString()} `), { by });
    changed.files.set(path, entry, { by });
    assert.equal(await resultOf(changed, 1), "unconfirmed", "a later commit, even undone");
    const back = oneReport();
    back.files.delete(path, { by });
    back.files.set(path, entry, { by });
    assert.equal(await resultOf(back, 1), "unconfirmed", "a file written back");
  }
});

test("A5: a report whose entry is not report-expected is unconfirmed, and holds its rows open", async () => {
  const subject = subjectOf({ concepts: ["a-concept"] });
  const args = { delivery: delivery(1), digest: digestOf(1), subject };
  const rows = [
    { result: { state: "clean" } },
    {
      result: { state: "no-valid-result", reason: "run-not-completed" },
      completion: { state: "no-report" },
    },
  ];
  for (const row of rows) {
    const entryBytes = entryBytesOf({ ...args, ...row });
    assert.ok(entryFits(JSON.parse(entryBytes.toString("utf8")), entryBytes), "the entry fits");
    const api = oneReport({ concepts: ["a-concept"], entryBytes });
    const [issue] = (await read(api)).issues;
    assert.equal(issue.result, "unconfirmed", row.result.state);
    assert.deepEqual(issue.concepts, ["a-concept"], "its rows stay open");
  }
  for (const reason of ["nothing-handed-over", "transfer-refused"]) {
    const result = { state: "no-valid-result", reason };
    const entryBytes = entryBytesOf({ ...args, result, completion: null });
    assert.ok(entryFits(JSON.parse(entryBytes.toString("utf8")), entryBytes), "the entry fits");
    const api = oneReport({ concepts: ["a-concept"], entryBytes });
    const [issue] = (await read(api)).issues;
    assert.equal(issue.result, "unconfirmed", reason);
    assert.deepEqual(issue.concepts, ["a-concept"], "its rows stay open");
  }
  const api = oneReport({ concepts: ["a-concept"], entryBytes: entryBytesOf(args) });
  assert.equal((await read(api)).issues[0].result, "report", "report-expected is a report");
});

test("A5 comes after A4, and A6 after A5", async () => {
  const api = oneReport({ entry: false });
  api.issues.push({ ...api.issues[0], number: ISSUE_BASE + 99 });
  assert.equal(await resultOf(api, 1), "ambiguous-delivery");
  assert.equal(await resultOf(oneReport({ entry: false, source: SOURCE + 1 }), 1), "unconfirmed");
});

test("A6: a report or entry for another source is out of scope", async () => {
  assert.equal(await resultOf(oneReport({ source: SOURCE + 1 }), 1), "out-of-scope");
  const subject = subjectOf({ concepts: ["a-concept"], source: SOURCE + 1 });
  const entryBytes = entryBytesOf({ delivery: delivery(1), digest: digestOf(1), subject });
  assert.equal(await resultOf(oneReport({ entryBytes }), 1), "out-of-scope");
  const own = subjectOf({ concepts: ["a-concept"] });
  const ownEntry = entryBytesOf({ delivery: delivery(1), digest: digestOf(1), subject: own });
  assert.equal(
    await resultOf(oneReport({ source: SOURCE + 1, entryBytes: ownEntry }), 1),
    "out-of-scope",
    "the report's source alone",
  );
});

test("A7: otherwise a report, with its findings and run", async () => {
  const api = fakeApi();
  addReport(api, { n: 1, concepts: ["a-concept", "b-concept"], time: T0 });
  const [issue] = (await read(api)).issues;
  assert.equal(issue.result, "report");
  assert.ok(
    same(issue.findings, [
      { finding: 1, concept: "a-concept" },
      { finding: 2, concept: "b-concept" },
    ]),
  );
  assert.ok(
    issue.delivery === delivery(1) && issue.completion === "completed" && issue.created === T0,
  );
});

test("every page, any listing order, gives the same read", async () => {
  const build = (order, pageSize) => {
    const api = fakeApi({ pageSize });
    api.order = order;
    for (let n = 1; n <= 5; n += 1)
      addReport(api, { n, concepts: [`c${n}`], time: T0 + (5 - n) * MINUTE });
    addReport(api, { n: 6, concepts: ["c6"], time: T0, author: OTHER });
    addReport(api, { n: 7, concepts: ["c7"], time: T0 + MINUTE, state: "closed" });
    for (let i = 0; i < 5; i += 1) {
      addComment(api, ISSUE_BASE + 1, {
        id: 500 + i,
        time: T0 + i,
        body: body("severity", "c1", [{ delivery: delivery(1), finding: 1 }], {
          severity: "low",
          rationale: `${i}`,
        }),
      });
    }
    addComment(api, ISSUE_BASE + 1, { id: 499, time: T0, body: "a plain comment" });
    return read(api);
  };
  const first = await build(ORDERS[0], 100);
  assert.equal(first.issues.length, 7);
  assert.equal(
    first.issues.find((i) => i.number === ISSUE_BASE + 7).result,
    "report",
    "a closed issue is read",
  );
  assert.equal(first.comments.length, 5, "only comments that start as a record");
  assert.ok(
    first.issues.every((i, k) => k === 0 || first.issues[k - 1].created <= i.created),
    "in time order",
  );
  for (const order of ORDERS) {
    for (const size of [1, 2, 3]) assert.ok(same(await build(order, size), first));
  }
});

test("a failed read or a malformed page throws a fixed message with no cause", async () => {
  const breaks = [
    (req, real) =>
      req.path.startsWith("/user/repos") ? { status: 500, headers: {}, body: {} } : real(),
    (req, real) =>
      req.path.includes("/issues?") && req.path.includes("page=2")
        ? { status: 502, headers: {}, body: [] }
        : real(),
    (req, real) =>
      req.path.includes("/issues?")
        ? { status: 200, headers: {}, body: [{ number: "x" }] }
        : real(),
    (req, real) =>
      req.path.includes("/issues?") ? { status: 301, headers: {}, body: [] } : real(),
    (req, real) =>
      req.path.includes("/comments") ? { status: 200, headers: {}, body: {} } : real(),
    (req, real) =>
      req.path.includes("/contents/") ? { status: 500, headers: {}, body: {} } : real(),
    (req, real) =>
      req.path.includes("/commits") ? { status: 200, headers: {}, body: [] } : real(),
    (req) => {
      if (req.path.includes("/issues?")) throw new Error(`boom ${delivery(1)}`);
      return null;
    },
    (req, real) =>
      req.path.startsWith("/repos/") && !req.path.includes("/", 15)
        ? { status: 200, headers: {}, body: { id: 1 } }
        : real(),
  ];
  for (const [i, behave] of breaks.entries()) {
    const api = fakeApi({ pageSize: 1 });
    addReport(api, { n: 1, concepts: ["a"], time: T0 });
    addReport(api, { n: 2, concepts: ["b"], time: T0 + 1 });
    addComment(api, ISSUE_BASE + 1, { id: 1, time: T0, body: "x" });
    api.behave.request = behave;
    await assert.rejects(
      read(api),
      (e) => e.message === "the Reporting destination could not be read" && e.cause === undefined,
      `break ${i}`,
    );
  }
});

test("a destination that is not the owner's private repository is not read", async () => {
  const changes = [
    (api) => (api.repo.owner.id = OTHER),
    (api) => (api.repo.private = false),
    (api) => (api.repo.visibility = "internal"),
    (api) => (api.repo.owner.type = "Organization"),
    (api) => (api.userRepos = [api.userRepos[0]]),
    (api) => api.userRepos.push({ ...api.userRepos[1] }),
  ];
  for (const change of changes) {
    const api = oneReport();
    change(api);
    await assert.rejects(read(api), { message: "the Reporting destination could not be read" });
    assert.ok(!api.log.some((l) => l.includes("/issues")), "no issue is read");
  }
});

test("the same issue or comment listed twice is a malformed listing", async () => {
  const api = oneReport();
  api.issues.push({ ...api.issues[0] });
  await assert.rejects(read(api), { message: "the Reporting destination could not be read" });
  const twice = oneReport();
  const text = body("severity", "a-concept", [{ delivery: delivery(1), finding: 1 }], {
    severity: "low",
    rationale: "",
  });
  addComment(twice, ISSUE_BASE + 1, { id: 5, time: T0, body: text });
  assert.equal((await read(twice)).comments.length, 1);
  twice.comments.get(ISSUE_BASE + 1).push({ ...twice.comments.get(ISSUE_BASE + 1)[0] });
  await assert.rejects(read(twice), { message: "the Reporting destination could not be read" });
});

test("bad settings or api are a TypeError, before any request", async () => {
  const api = oneReport();
  await assert.rejects(readDestination({ api, settings: { ...settings(), extra: 1 } }), TypeError);
  await assert.rejects(readDestination({ api: {}, settings: settings() }), TypeError);
  assert.equal(api.log.length, 0);
});

test("an ambiguous-delivery or unconfirmed issue gives the concept ids its body names; no other result does", async () => {
  const issueOf = async (api) => (await read(api)).issues.find((i) => i.number === ISSUE_BASE + 1);
  const ambiguous = oneReport({ concepts: ["a-concept", "b-concept"] });
  ambiguous.issues.push({
    ...ambiguous.issues[0],
    number: ISSUE_BASE + 99,
    body: `<!-- agent-kit-delivery broken ${delivery(1)} -->`,
  });
  const unconfirmed = oneReport({ concepts: ["a-concept", "b-concept"], entry: false });
  for (const [api, result] of [
    [ambiguous, "ambiguous-delivery"],
    [unconfirmed, "unconfirmed"],
  ]) {
    const issue = await issueOf(api);
    assert.equal(issue.result, result);
    assert.deepEqual(issue.concepts, ["a-concept", "b-concept"]);
  }
  for (const api of [oneReport(), oneReport({ author: OTHER }), oneReport({ title: "Other" })]) {
    assert.equal(Object.hasOwn(await issueOf(api), "concepts"), false);
  }
});
