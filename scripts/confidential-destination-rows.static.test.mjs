// The rows of every write through `deliveryPublisher` over the Confidential
// destination and the fake GitHub API: its answer, the result and the requests.
// Static: every request goes to an in-memory fake, and nothing is started.

import assert from "node:assert/strict";
import { test } from "node:test";

import { deliveryPublisher, subjectDigest } from "../cli/src/security/audit-delivery.mjs";
import {
  REPORT_TITLE,
  deliveryParts,
  entryPath,
  reportBody,
} from "../cli/src/security/confidential-destination.mjs";
import {
  STOPPED,
  SUBJECT,
  assertCarriesNothing,
  executionOf,
  fakeStore,
  fakeTime,
} from "./audit-delivery-fakes.mjs";
import {
  OTHER,
  REPO_ID,
  addIssue,
  destinationOver,
  fakeApi,
} from "./confidential-destination-fakes.mjs";

const REPO = "/repos/owner/reports";
const FIND = ["GET /installation/repositories", `GET ${REPO}`];
const CHECK = [
  ...FIND,
  ...["collaborators", "invitations", "keys", "hooks", "actions/permissions"].map(
    (r) => `GET ${REPO}/${r}`,
  ),
];
const paths = (api) => api.log.map((l) => l.replace(/\?.*$/, ""));

// What `check()` reads, a change to each that must stop every write, and a read
// of each that fails.
const CHANGES = {
  "owner id": (api) => (api.repo.owner.id = OTHER),
  "organisation owner": (api) => (api.repo.owner.type = "Organization"),
  visibility: (api) => Object.assign(api.repo, { private: false, visibility: "public" }),
  collaborator: (api) => api.collaborators.push({ id: OTHER, login: "other" }),
  invitation: (api) => api.invitations.push({ id: 1 }),
  "deploy key": (api) => api.keys.push({ id: 1 }),
  webhook: (api) => api.hooks.push({ id: 1 }),
  actions: (api) => (api.actions.enabled = true),
};
const READS = [
  "/installation/repositories",
  REPO,
  ...["collaborators", "invitations", "keys", "hooks", "actions/permissions"].map(
    (r) => `${REPO}/${r}`,
  ),
];
const FAILED = { status: 500, headers: {}, body: {} };

function setup(subject = STOPPED) {
  const api = fakeApi();
  const store = fakeStore();
  const time = fakeTime();
  const dest = destinationOver(api);
  const answers = [];
  const destination = {
    check: dest.check,
    probe: dest.probe,
    async create(args) {
      const got = await dest.create(args);
      answers.push(got);
      return got;
    },
  };
  const publisher = deliveryPublisher({ store, destination, ...time });
  const request = {
    execution: executionOf(subject),
    destination: REPO_ID,
    subject,
    parts: deliveryParts(subject),
  };
  const deliver = () => publisher.deliver(request);
  return { api, store, time, deliver, answers, request };
}

// After the first write the fake sees, `fn` answers in place of the honest answer.
function afterWrite(api, fn) {
  let wrote = false;
  api.behave.request = async (req, real) => {
    if (req.method !== "GET") {
      wrote = true;
      return real();
    }
    return wrote ? fn(req, real) : real();
  };
}

const at = (path) => (req) => req.path.split("?")[0] === path;
const statusOf = (store) => store.only().parts.map((p) => `${p.part}:${p.status}`);

function carriesNothing(t) {
  assertCarriesNothing([t.answers, t.store.only()]);
  t.api.assertOnlyTwoWrites();
}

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
