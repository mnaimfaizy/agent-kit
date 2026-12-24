// The rows of every write through `deliveryPublisher` over the Confidential
// destination and the fake GitHub API: its answer, the result and the requests.
// Static: every request goes to an in-memory fake, and nothing is started.

import assert from "node:assert/strict";
import { test } from "node:test";

import { subjectDigest } from "../cli/src/security/audit-delivery.mjs";
import {
  BODY_LIMIT,
  REPORT_TITLE,
  entryPath,
  executionEntry,
  reportBody,
} from "../cli/src/security/confidential-destination.mjs";
import { STOPPED, SUBJECT, TEXT } from "./audit-delivery-fakes.mjs";
import { change, valid } from "./audit-payload-fixtures.mjs";
import {
  CHANGES,
  CHECK,
  FAILED,
  FIND,
  OTHER,
  READS,
  REPO,
  addIssue,
  afterWrite,
  at,
  carriesNothing,
  commitFile,
  controlled,
  destinationOver,
  paths,
  setup,
  statusOf,
} from "./confidential-destination-fakes.mjs";

test("row 1: check() before the write cannot read: no create, pending (destination-unreadable)", async () => {
  for (const path of READS) {
    const t = setup();
    t.api.behave.request = (req, real) => (at(path)(req) ? FAILED : real());
    assert.deepEqual(await t.deliver(), { status: "pending", reason: "destination-unreadable" });
    assert.deepEqual(t.api.writes(), [], path);
    assert.deepEqual(t.answers, []);
    carriesNothing(t);
  }
});

test("row 2: check() before the write sees each change: no create, suspended (destination-changed)", async () => {
  for (const [name, apply] of Object.entries(CHANGES)) {
    const t = setup();
    let probed = false;
    t.api.behave.request = (req, real) => {
      if (req.path.includes("/contents/") && !probed) {
        probed = true;
        apply(t.api);
      }
      return real();
    };
    assert.deepEqual(
      await t.deliver(),
      { status: "suspended", reason: "destination-changed" },
      name,
    );
    assert.deepEqual(t.api.writes(), [], name);
    assert.equal(t.store.only().state, "suspended", name);
  }
});

test("row 1 requests: the probe, then the check that fails, and no write", async () => {
  const t = setup();
  t.api.behave.request = (req, real) => (at(`${REPO}/hooks`)(req) ? FAILED : real());
  await t.deliver();
  assert.deepEqual(paths(t.api), [
    ...FIND,
    `GET ${REPO}/contents/${entryPath(t.store.only().delivery)}`,
    ...CHECK,
  ]);
});

test("row 5 (execution): written, and the probe after does not find it yet: pending (write-unconfirmed), never created again", async () => {
  const t = setup();
  let hidden = 1;
  afterWrite(t.api, (req, real) =>
    req.path.includes("/contents/") && hidden-- > 0
      ? { status: 404, headers: {}, body: {} }
      : real(),
  );
  assert.deepEqual(await t.deliver(), { status: "pending", reason: "write-unconfirmed" });
  assert.deepEqual(t.answers, [{ outcome: "created" }]);
  assert.deepEqual(statusOf(t.store), ["execution:intended"]);
  t.time.advance(11 * 60 * 1000);
  await t.deliver();
  assert.equal(t.api.writes().length, 1, "never created again");
  carriesNothing(t);
});

test("row 6 (execution): written, and the check or the probe after it cannot read: pending (destination-unreadable), never created again", async () => {
  for (const path of [...READS, "contents"]) {
    const t = setup();
    afterWrite(t.api, (req, real) =>
      at(path)(req) || (path === "contents" && req.path.includes("/contents/")) ? FAILED : real(),
    );
    assert.deepEqual(
      await t.deliver(),
      { status: "pending", reason: "destination-unreadable" },
      path,
    );
    assert.deepEqual(t.answers, [{ outcome: "created" }], path);
    assert.deepEqual(statusOf(t.store), ["execution:intended"], path);
    t.api.behave.request = undefined;
    t.time.advance(11 * 60 * 1000);
    await t.deliver();
    assert.equal(t.api.writes().length, 1, `${path}: never created again`);
  }
});

// The create's own read before its write fails once, so nothing is sent.
function readBeforeWriteFails(t) {
  let reads = 0;
  let failed = false;
  t.api.behave.request = (req, real) => {
    if (req.path.startsWith("/installation/")) reads += 1;
    // The probe and the check before the create each list once; the third is the create's.
    if (!failed && reads === 3 && req.path.startsWith("/installation/")) {
      failed = true;
      return FAILED;
    }
    return real();
  };
}

test("row 8: not written, refused: pending (write-refused), and a later request may create it", async () => {
  const t = setup();
  readBeforeWriteFails(t);
  assert.deepEqual(await t.deliver(), { status: "pending", reason: "write-refused" });
  assert.deepEqual(t.answers, [{ outcome: "refused" }]);
  assert.deepEqual(t.api.writes(), []);
  assert.deepEqual(statusOf(t.store), ["execution:planned"]);
  assert.equal(t.store.only().state, "reserved");
  await t.deliver();
  assert.equal(t.api.writes().length, 1, "the later request creates it");
  carriesNothing(t);
});

test("row 9: refused, and the check or probe after it cannot read: pending (destination-unreadable), intended, never created again", async () => {
  for (const after of ["check", "probe"]) {
    const t = setup();
    let reads = 0;
    t.api.behave.request = (req, real) => {
      if (req.path.startsWith("/installation/")) reads += 1;
      if (reads === 3 && req.path.startsWith("/installation/")) return FAILED;
      if (after === "check" && reads === 4 && at(`${REPO}/hooks`)(req)) return FAILED;
      if (after === "probe" && reads === 5 && req.path.includes("/contents/")) return FAILED;
      return real();
    };
    assert.deepEqual(
      await t.deliver(),
      { status: "pending", reason: "destination-unreadable" },
      after,
    );
    assert.deepEqual(t.answers, [{ outcome: "refused" }], after);
    assert.deepEqual(statusOf(t.store), ["execution:intended"], after);
    t.api.behave.request = undefined;
    t.time.advance(11 * 60 * 1000);
    assert.deepEqual(await t.deliver(), { status: "pending", reason: "write-unconfirmed" });
    assert.deepEqual(t.api.writes(), [], `${after}: never created`);
  }
});

test("row 10 (execution): not written, the answer lost: pending (write-unconfirmed), never created again", async () => {
  const t = setup();
  t.api.behave.request = (req, real) => {
    if (req.method === "PUT") throw new Error("connection reset");
    return real();
  };
  assert.deepEqual(await t.deliver(), { status: "pending", reason: "write-unconfirmed" });
  assert.deepEqual(t.answers, [{ outcome: "unknown" }]);
  assert.equal(t.api.files().size, 0);
  t.api.behave.request = undefined;
  for (let i = 0; i < 2; i += 1) {
    t.time.advance(11 * 60 * 1000);
    assert.deepEqual(await t.deliver(), { status: "pending", reason: "write-unconfirmed" });
  }
  assert.equal(t.api.writes().length, 1, "it waits for a person");
  carriesNothing(t);
});

const reportArgs = (t) => ({
  delivery: t.store.only()?.delivery,
  part: "report",
  digest: subjectDigest(t.request.subject).sha256,
  subject: t.request.subject,
});

// The checkpoint's delivery, before any call, from a first call that cannot write.
async function deliveryOf(t) {
  const save = t.api.behave.request;
  t.api.behave.request = (req, real) => (req.path.startsWith("/installation/") ? FAILED : real());
  await t.deliver();
  t.api.behave.request = save;
  return t.store.only().delivery;
}

test("row 12: before any create, a matching report by the publisher for a planned part: no create, suspended (ownership-uncertain)", async () => {
  const t = setup(SUBJECT["full-medium"]);
  const delivery = await deliveryOf(t);
  addIssue(t.api, { title: REPORT_TITLE, body: reportBody({ ...reportArgs(t), delivery }) });
  t.time.advance(11 * 60 * 1000);
  assert.deepEqual(await t.deliver(), { status: "suspended", reason: "ownership-uncertain" });
  assert.deepEqual(t.api.writes(), []);
});

test("row 17: each change between the create and its read-back: suspended (destination-changed), the record stays", async () => {
  for (const [name, apply] of Object.entries(CHANGES)) {
    const t = setup();
    afterWrite(t.api, (req, real) => {
      apply(t.api);
      return real();
    });
    assert.deepEqual(
      await t.deliver(),
      { status: "suspended", reason: "destination-changed" },
      name,
    );
    assert.deepEqual(t.answers, [{ outcome: "created" }], name);
    assert.equal(t.api.files().size, 1, name);
  }
});

test("row 20 (found before any create): a report body that no longer fits its marker: suspended (content-incompatible)", async () => {
  const t = setup(SUBJECT["full-medium"]);
  const delivery = await deliveryOf(t);
  const body = reportBody({ ...reportArgs(t), delivery });
  addIssue(t.api, { title: REPORT_TITLE, body: `${body}\nedited` });
  t.time.advance(11 * 60 * 1000);
  assert.deepEqual(await t.deliver(), { status: "suspended", reason: "content-incompatible" });
  assert.deepEqual(t.api.writes(), []);
});

test("row 24 (report): another account wrote a record with this delivery's marker: suspended (ownership-uncertain)", async () => {
  const t = setup(SUBJECT["full-medium"]);
  const delivery = await deliveryOf(t);
  addIssue(t.api, {
    title: REPORT_TITLE,
    body: reportBody({ ...reportArgs(t), delivery }),
    user: { id: OTHER, login: "other" },
  });
  const probed = await destinationOver(t.api).probe({ delivery, part: "report" });
  assert.equal(probed.record.writer, "other");
  t.time.advance(11 * 60 * 1000);
  assert.deepEqual(await t.deliver(), { status: "suspended", reason: "ownership-uncertain" });
  assert.deepEqual(t.api.writes(), []);
});

const MEDIUM = SUBJECT["full-medium"];
const LATER = 11 * 60 * 1000;
const DELIVERED = "delivered";
const probeEntry = (t, found = true) => [
  ...FIND,
  `GET ${REPO}/contents/${entryPath(t.store.only().delivery)}`,
  ...(found ? [`GET ${REPO}/commits`] : []),
];
const probeReport = [...FIND, `GET ${REPO}/issues`];
const createEntry = (t) => [...FIND, `PUT ${REPO}/contents/${entryPath(t.store.only().delivery)}`];
const createReport = [...FIND, `POST ${REPO}/issues`];
const entryOf = (t, delivery = t.store.only().delivery) =>
  executionEntry({
    delivery,
    digest: subjectDigest(t.request.subject).sha256,
    subject: t.request.subject,
  });

test("row 3: written, and each answer received: created, confirmed by the probe after it", async () => {
  const t = setup(MEDIUM);
  const got = await t.deliver();
  assert.equal(got.status, DELIVERED);
  assert.deepEqual(t.answers, [{ outcome: "created" }, { outcome: "created" }]);
  assert.deepEqual(paths(t.api), [
    ...probeEntry(t, false),
    ...probeReport,
    ...CHECK,
    ...createEntry(t),
    ...CHECK,
    ...probeEntry(t),
    ...CHECK,
    ...createReport,
    ...CHECK,
    ...probeReport,
    ...CHECK,
  ]);
  assert.deepEqual(statusOf(t.store), ["execution:confirmed", "report:confirmed"]);
  carriesNothing(t);
});

test("row 4 (execution): written, the answer lost, and the probe after finds it: unknown, confirmed, never created again", async () => {
  const t = setup();
  t.api.behave.request = async (req, real) => {
    const got = await real();
    if (req.method === "PUT") throw new Error("connection reset");
    return got;
  };
  assert.equal((await t.deliver()).status, DELIVERED);
  assert.deepEqual(t.answers, [{ outcome: "unknown" }]);
  assert.deepEqual(paths(t.api), [
    ...probeEntry(t, false),
    ...CHECK,
    ...createEntry(t),
    ...CHECK,
    ...probeEntry(t),
    ...CHECK,
  ]);
  assert.equal((await t.deliver()).status, DELIVERED);
  assert.equal(t.api.writes().length, 1, "never created again");
  carriesNothing(t);
});

test("row 5 (execution) ends delivered: a later request confirms it once a probe finds it, with no second create", async () => {
  const t = setup();
  let hidden = 1;
  afterWrite(t.api, (req, real) =>
    req.path.includes("/contents/") && hidden-- > 0
      ? { status: 404, headers: {}, body: {} }
      : real(),
  );
  assert.deepEqual(await t.deliver(), { status: "pending", reason: "write-unconfirmed" });
  t.time.advance(LATER);
  const from = t.api.log.length;
  assert.equal((await t.deliver()).status, DELIVERED);
  assert.deepEqual(paths(t.api).slice(from), [...probeEntry(t), ...CHECK]);
  assert.equal(t.api.writes().length, 1);
  carriesNothing(t);
});

test("row 6 ends delivered: once the reads succeed again, a later request confirms it with no second create", async () => {
  const t = setup();
  afterWrite(t.api, (req, real) => (at(`${REPO}/hooks`)(req) ? FAILED : real()));
  assert.deepEqual(await t.deliver(), { status: "pending", reason: "destination-unreadable" });
  t.api.behave.request = undefined;
  t.time.advance(LATER);
  assert.equal((await t.deliver()).status, DELIVERED);
  assert.equal(t.api.writes().length, 1);
  carriesNothing(t);
});

test("row 7: the probe after the write finds the record changed or by another writer: suspended, never created again", async () => {
  const cases = {
    "a normalised report body": {
      subject: MEDIUM,
      prepare: (t) => (t.api.normalise = (body) => body.replaceAll("```", "~~~")),
      reason: "content-incompatible",
      writes: 2,
    },
    "an entry another account wrote": {
      subject: STOPPED,
      prepare: (t) => (t.api.writer = { id: OTHER, login: "other", type: "User" }),
      reason: "ownership-uncertain",
      writes: 1,
    },
  };
  for (const [name, { subject, prepare, reason, writes }] of Object.entries(cases)) {
    const t = setup(subject);
    prepare(t);
    assert.deepEqual(await t.deliver(), { status: "suspended", reason }, name);
    assert.ok(
      t.answers.every((a) => a.outcome === "created"),
      name,
    );
    assert.deepEqual(await t.deliver(), { status: "refused", reason: "suspended" }, name);
    assert.equal(t.api.writes().length, writes, `${name}: never created again`);
    carriesNothing(t);
  }
});

test("row 7: refused, and the probe after it finds the record by another writer: suspended (ownership-uncertain)", async () => {
  const t = setup();
  let reads = 0;
  t.api.behave.request = (req, real) => {
    if (req.path.startsWith("/installation/")) reads += 1;
    if (reads === 3 && req.path.startsWith("/installation/")) {
      const other = { id: OTHER, login: "other", type: "User" };
      commitFile(t.api, entryPath(t.store.only().delivery), entryOf(t), { account: other });
      return FAILED;
    }
    return real();
  };
  assert.deepEqual(await t.deliver(), { status: "suspended", reason: "ownership-uncertain" });
  assert.deepEqual(t.answers, [{ outcome: "refused" }]);
  assert.deepEqual(t.api.writes(), []);
  carriesNothing(t);
});

test("row 8 ends delivered: a later request creates it", async () => {
  const t = setup();
  let reads = 0;
  t.api.behave.request = (req, real) => {
    if (req.path.startsWith("/installation/") && ++reads === 3) return FAILED;
    return real();
  };
  assert.deepEqual(await t.deliver(), { status: "pending", reason: "write-refused" });
  assert.equal((await t.deliver()).status, DELIVERED);
  assert.deepEqual(t.answers, [{ outcome: "refused" }, { outcome: "created" }]);
  assert.equal(t.api.writes().length, 1);
  carriesNothing(t);
});

test("row 11: before any create, the publisher's matching records for every part: no create, delivered", async () => {
  for (const store of ["the same store", "a new store"]) {
    const first = setup(MEDIUM);
    const delivery = await deliveryOf(first);
    commitFile(first.api, entryPath(delivery), entryOf(first, delivery));
    addIssue(first.api, {
      title: REPORT_TITLE,
      body: reportBody({ ...reportArgs(first), delivery }),
    });
    first.api.log.length = 0;
    const t = store === "a new store" ? setup(MEDIUM, { api: first.api }) : first;
    t.time.advance(LATER);
    assert.equal((await t.deliver()).status, DELIVERED, store);
    assert.deepEqual(t.answers, [], store);
    assert.deepEqual(t.api.writes(), [], store);
    assert.deepEqual(paths(t.api), [...probeEntry(t), ...probeReport, ...CHECK], store);
    carriesNothing(t);
  }
});

// Holds the first call at its first request that `when` names, and gives that call.
async function heldAt(t, when) {
  const view = controlled(t.api);
  const call = setup(t.request.subject, { api: t.api, store: t.store, time: t.time, via: view });
  const held = view.holdAt(when);
  const result = call.deliver();
  await held;
  return { call, view, result };
}

test("row 13: stopped after the entry and before the report: in-progress until the lease runs out, then only the report is created", async () => {
  const t = setup(MEDIUM);
  let lists = 0;
  // The seventh listing starts the check before the report's create.
  const first = await heldAt(t, (req) => req.path.startsWith("/installation/") && ++lists === 7);
  assert.deepEqual(statusOf(t.store), ["execution:confirmed", "report:planned"]);
  const from = t.api.log.length;
  assert.deepEqual(await t.deliver(), { status: "in-progress" });
  assert.equal(t.api.log.length, from, "no request");
  t.time.advance(LATER);
  assert.equal((await t.deliver()).status, DELIVERED);
  assert.deepEqual(t.api.writes(), [
    `PUT ${REPO}/contents/${entryPath(t.store.only().delivery)}`,
    `POST ${REPO}/issues`,
  ]);
  assert.deepEqual(paths(t.api).slice(from), [
    ...probeEntry(t),
    ...probeReport,
    ...CHECK,
    ...createReport,
    ...CHECK,
    ...probeReport,
    ...CHECK,
  ]);
  assert.deepEqual(first.call.answers, [{ outcome: "created" }]);
  void first.result;
  carriesNothing(t);
});

test("row 14: two calls at once on one store: one create, and the other call answers in-progress", async () => {
  const t = setup(MEDIUM);
  const first = await heldAt(t, (req) => req.method === "PUT");
  assert.deepEqual(await t.deliver(), { status: "in-progress" });
  first.view.resume();
  assert.equal((await first.result).status, DELIVERED);
  assert.equal(t.api.writes().length, 2, "one create of each record");
  carriesNothing(first.call);
});

test("row 18: each change after verified and before a replay: suspended (destination-changed), the receipt dropped", async () => {
  for (const [name, apply] of Object.entries(CHANGES)) {
    const t = setup(MEDIUM);
    assert.equal((await t.deliver()).status, DELIVERED, name);
    apply(t.api);
    assert.deepEqual(
      await t.deliver(),
      { status: "suspended", reason: "destination-changed" },
      name,
    );
    assert.equal(t.store.only().state, "suspended", name);
    assert.equal(Object.hasOwn(t.store.only(), "receipt"), false, `${name}: receipt dropped`);
    assert.equal(t.api.writes().length, 2, name);
    carriesNothing(t);
  }
});

test("row 19: each read failing during a replay: pending (destination-unreadable), the receipt kept, a later replay gives it", async () => {
  for (const path of [...READS, `${REPO}/issues`, `${REPO}/commits`, "contents"]) {
    const t = setup(MEDIUM);
    const got = await t.deliver();
    assert.equal(got.status, DELIVERED, path);
    t.api.behave.request = (req, real) =>
      at(path)(req) || (path === "contents" && req.path.includes("/contents/")) ? FAILED : real();
    assert.deepEqual(
      await t.deliver(),
      { status: "pending", reason: "destination-unreadable" },
      path,
    );
    assert.deepEqual(t.store.only().receipt, got.receipt, `${path}: receipt kept`);
    t.api.behave.request = undefined;
    assert.deepEqual(await t.deliver(), got, path);
    assert.equal(t.api.writes().length, 2, path);
    carriesNothing(t);
  }
});

test("row 20 (after a delivery): the report's body, marker or title changed: suspended (content-incompatible)", async () => {
  const cases = {
    body: (issue) => (issue.body = `${issue.body}\nedited`),
    marker: (issue) => (issue.body = issue.body.replace(/"digest":"[0-9a-f]/, '"digest":"!')),
    title: (issue) => (issue.title = "Another title"),
  };
  for (const [name, edit] of Object.entries(cases)) {
    const t = setup(MEDIUM);
    assert.equal((await t.deliver()).status, DELIVERED, name);
    edit(t.api.issues[0]);
    assert.deepEqual(
      await t.deliver(),
      { status: "suspended", reason: "content-incompatible" },
      name,
    );
    assert.equal(t.api.writes().length, 2, name);
    carriesNothing(t);
  }
});

test("row 21: the entry's path shows more than one commit: writer unknown, suspended (ownership-uncertain)", async () => {
  const t = setup();
  assert.equal((await t.deliver()).status, DELIVERED);
  const { delivery } = t.store.only();
  commitFile(t.api, entryPath(delivery), entryOf(t));
  const probed = await destinationOver(t.api).probe({ delivery, part: "execution" });
  assert.equal(probed.record.writer, "unknown");
  assert.deepEqual(await t.deliver(), { status: "suspended", reason: "ownership-uncertain" });
  assert.equal(t.api.writes().length, 1);
  carriesNothing(t);
});

test("row 22: a confirmed record deleted, moved or no longer found: suspended (record-missing)", async () => {
  const cases = {
    "entry deleted": (t, path) => t.api.files().delete(path),
    "entry moved": (t, path) => {
      t.api.files().set(`moved/${path}`, t.api.files().get(path));
      t.api.files().delete(path);
    },
    "issue no longer listed": (t) => t.api.issues.splice(0, 1),
    "issue marker removed": (t) => (t.api.issues[0].body = "removed"),
  };
  for (const [name, apply] of Object.entries(cases)) {
    const t = setup(MEDIUM);
    assert.equal((await t.deliver()).status, DELIVERED, name);
    apply(t, entryPath(t.store.only().delivery));
    assert.deepEqual(await t.deliver(), { status: "suspended", reason: "record-missing" }, name);
    assert.equal(t.api.writes().length, 2, name);
    carriesNothing(t);
  }
});

test("row 23: another branch, without the entry, becomes the default: suspended (record-missing)", async () => {
  const t = setup();
  assert.equal((await t.deliver()).status, DELIVERED);
  t.api.branches.set("other", new Map());
  t.api.repo.default_branch = "other";
  assert.deepEqual(await t.deliver(), { status: "suspended", reason: "record-missing" });
  assert.equal(t.api.writes().length, 1);
  carriesNothing(t);
});

test("row 24: another account's record with this delivery's marker, for the entry and after a delivery: suspended (ownership-uncertain)", async () => {
  const other = { id: OTHER, login: "other", type: "User" };
  const entry = setup();
  const delivery = await deliveryOf(entry);
  commitFile(entry.api, entryPath(delivery), entryOf(entry, delivery), { account: other });
  const probed = await destinationOver(entry.api).probe({ delivery, part: "execution" });
  assert.equal(probed.record.writer, "other");
  entry.time.advance(LATER);
  assert.deepEqual(await entry.deliver(), { status: "suspended", reason: "ownership-uncertain" });
  assert.deepEqual(entry.api.writes(), []);
  carriesNothing(entry);

  const t = setup(MEDIUM);
  assert.equal((await t.deliver()).status, DELIVERED);
  addIssue(t.api, { title: REPORT_TITLE, body: t.api.issues[0].body, user: other });
  assert.deepEqual(await t.deliver(), { status: "suspended", reason: "ownership-uncertain" });
  assert.equal(Object.hasOwn(t.store.only(), "receipt"), false);
  assert.equal(t.api.writes().length, 2);
  carriesNothing(t);
});

test("row 25: a report body over the limit: the entry confirmed, the report never sent, pending (write-refused) until a person decides", async () => {
  const long = valid(
    change(
      TEXT["full-medium"],
      "the synthetic handler returns",
      `the synthetic handler ${"a".repeat(BODY_LIMIT)} returns`,
    ),
  );
  const t = setup(long);
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(
      await t.deliver(),
      { status: "pending", reason: "write-refused" },
      `request ${i}`,
    );
    const cp = t.store.only();
    assert.equal(cp.state, "writing");
    assert.deepEqual(statusOf(t.store), ["execution:confirmed", "report:planned"]);
    assert.equal(Object.hasOwn(cp, "receipt"), false);
    t.time.advance(LATER);
  }
  assert.deepEqual(t.api.writes(), [`PUT ${REPO}/contents/${entryPath(t.store.only().delivery)}`]);
  assert.deepEqual(t.answers, [
    { outcome: "created" },
    { outcome: "refused" },
    { outcome: "refused" },
    { outcome: "refused" },
  ]);
  carriesNothing(t);
});

test("row 26: the repository renamed, same id and owner: written under the new name, delivered", async () => {
  for (const when of ["before the first request", "between the two creates"]) {
    const t = setup(MEDIUM);
    const rename = () => {
      t.api.oldNames.push(t.api.fullName());
      t.api.repo.name = "renamed";
    };
    if (when === "before the first request") rename();
    else
      afterWrite(t.api, (req, real) =>
        t.api.repo.name === "reports" ? (rename(), real()) : real(),
      );
    assert.equal((await t.deliver()).status, DELIVERED, when);
    const first = when === "before the first request" ? "renamed" : "reports";
    assert.deepEqual(
      t.api.writes().map((w) => w.split(" ")[1].split("/")[3]),
      [first, "renamed"],
      when,
    );
    assert.equal(t.api.writes().length, 2, when);
    carriesNothing(t);
  }
});
