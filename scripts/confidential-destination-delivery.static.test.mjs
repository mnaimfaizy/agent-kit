// Whole deliveries through `deliveryPublisher` over the Confidential
// destination and the fake GitHub API: clean and actionable subjects, replays,
// lost answers for the report, and two calls or two publishers at once.
// Static: every request goes to an in-memory fake, and nothing is started.

import assert from "node:assert/strict";
import { test } from "node:test";

import { deliveryParts, entryPath } from "../cli/src/security/confidential-destination.mjs";
import { STOPPED, SUBJECT, TEXT, fakeStore, fakeTime } from "./audit-delivery-fakes.mjs";
import { marker } from "./audit-payload-fixtures.mjs";
import {
  CHECK,
  FIND,
  REPO,
  carriesNothing,
  controlled,
  fakeApi,
  paths,
  setup,
  statusOf,
} from "./confidential-destination-fakes.mjs";

const LATER = 11 * 60 * 1000;
const MEDIUM = SUBJECT["full-medium"];
const PUT = (t) => `PUT ${REPO}/contents/${entryPath(t.store.only().delivery)}`;
const POST = `POST ${REPO}/issues`;
const probeReport = [...FIND, `GET ${REPO}/issues`];

async function readBack(api) {
  const got = await api.request({
    method: "GET",
    path: `${REPO}/issues?state=all&sort=created&direction=asc&per_page=100&page=1`,
  });
  return got.body.map((issue) => issue.body);
}

test("clean delivery: full-clean and STOPPED each end delivered after one execution entry and no issue", async () => {
  for (const [name, subject] of [
    ["full-clean", SUBJECT["full-clean"]],
    ["STOPPED", STOPPED],
  ]) {
    assert.deepEqual(deliveryParts(subject), ["execution"], name);
    const t = setup(subject);
    const got = await t.deliver();
    assert.equal(got.status, "delivered", name);
    assert.deepEqual(t.api.writes(), [PUT(t)], name);
    assert.deepEqual(t.api.issues, [], name);
    assert.equal(t.api.files().size, 1, name);
    assert.deepEqual(t.answers, [{ outcome: "created" }], name);
    carriesNothing(t);
  }
});

test("actionable delivery: full-medium and pr-introduced each end delivered after one entry create and one issue create", async () => {
  for (const name of ["full-medium", "pr-introduced"]) {
    const t = setup(SUBJECT[name]);
    assert.equal((await t.deliver()).status, "delivered", name);
    assert.deepEqual(t.api.writes(), [PUT(t), POST], name);
    const [body, ...more] = await readBack(t.api);
    assert.deepEqual(more, [], name);
    assert.ok(body.includes(marker(name)), `${name}: planted marker`);
    const titles = [...TEXT[name].matchAll(/^### F[0-9]+ [—-] (.+)$/gm)].map((m) => m[1]);
    assert.ok(titles.length > 0, name);
    for (const title of titles) assert.ok(body.includes(title), `${name}: ${title}`);
    carriesNothing(t);
  }
});

test("replay: after delivered, three more requests give byte-identical receipts and send no write", async () => {
  for (const subject of [STOPPED, MEDIUM]) {
    const t = setup(subject);
    const first = await t.deliver();
    assert.equal(first.status, "delivered");
    const writes = t.api.writes();
    for (let i = 0; i < 3; i += 1) {
      t.time.advance(LATER);
      const again = await t.deliver();
      assert.equal(JSON.stringify(again.receipt), JSON.stringify(first.receipt));
      assert.deepEqual(again, first);
    }
    assert.deepEqual(t.api.writes(), writes, "no write request");
    carriesNothing(t);
  }
});

test("lost responses, row 4 (report): written, the answer lost, the probe finds it: unknown, confirmed, never created again", async () => {
  const t = setup(MEDIUM);
  t.api.behave.request = async (req, real) => {
    const got = await real();
    if (req.method === "POST") throw new Error("connection reset");
    return got;
  };
  assert.equal((await t.deliver()).status, "delivered");
  assert.deepEqual(t.answers, [{ outcome: "created" }, { outcome: "unknown" }]);
  const log = paths(t.api);
  assert.deepEqual(log.slice(log.indexOf(POST) - FIND.length), [
    ...FIND,
    POST,
    ...CHECK,
    ...probeReport,
    ...CHECK,
  ]);
  t.api.behave.request = undefined;
  assert.equal((await t.deliver()).status, "delivered");
  assert.deepEqual(t.api.writes(), [PUT(t), POST], "never created again");
  carriesNothing(t);
});

test("lost responses, row 5 (report): written, the probe does not list it yet: pending (write-unconfirmed), then delivered with no second create", async () => {
  for (const lost of [false, true]) {
    const t = setup(MEDIUM);
    let posted = false;
    let hidden = 1;
    t.api.behave.request = async (req, real) => {
      if (req.method === "POST") {
        posted = true;
        const got = await real();
        if (lost) throw new Error("connection reset");
        return got;
      }
      if (posted && req.path.includes("/issues?") && hidden-- > 0) {
        return { status: 200, headers: {}, body: [] };
      }
      return real();
    };
    assert.deepEqual(await t.deliver(), { status: "pending", reason: "write-unconfirmed" });
    assert.deepEqual(t.answers.at(-1), { outcome: lost ? "unknown" : "created" });
    assert.deepEqual(statusOf(t.store), ["execution:confirmed", "report:intended"]);
    t.time.advance(LATER);
    const from = t.api.log.length;
    assert.equal((await t.deliver()).status, "delivered", `lost: ${lost}`);
    assert.equal(paths(t.api).slice(from).includes(POST), false, "no second create");
    assert.deepEqual(t.api.writes(), [PUT(t), POST]);
    carriesNothing(t);
  }
});

test("lost responses, row 10 (report): not written, an error status or the answer lost: pending (write-unconfirmed), it waits for a person", async () => {
  for (const how of ["error status", "answer lost"]) {
    const t = setup(MEDIUM);
    t.api.behave.request = async (req, real) => {
      if (req.method !== "POST") return real();
      if (how === "answer lost") throw new Error("connection reset");
      return { status: 502, headers: {}, body: {} };
    };
    assert.deepEqual(await t.deliver(), { status: "pending", reason: "write-unconfirmed" }, how);
    assert.deepEqual(t.answers, [{ outcome: "created" }, { outcome: "unknown" }], how);
    assert.deepEqual(t.api.issues, [], how);
    t.api.behave.request = undefined;
    for (let i = 0; i < 2; i += 1) {
      t.time.advance(LATER);
      assert.deepEqual(await t.deliver(), { status: "pending", reason: "write-unconfirmed" }, how);
    }
    assert.deepEqual(t.api.writes(), [PUT(t), POST], `${how}: never created again`);
    carriesNothing(t);
  }
});

// The number of requests one call sends for a whole delivery of `subject`.
async function requestsOf(subject) {
  const t = setup(subject);
  await t.deliver();
  return t.api.log.length;
}

// Two calls on one store: the first is held at its `k`th request while the
// second runs, with the first's lease held or run out.
async function interleaved(subject, k, leaseRunsOut) {
  const api = fakeApi();
  const store = fakeStore();
  const time = fakeTime();
  const view = controlled(api);
  const a = setup(subject, { api, store, time, via: view });
  const b = setup(subject, { api, store, time });
  const held = view.holdAt((req, sent) => sent.length === k - 1);
  const first = a.deliver();
  await held;
  if (leaseRunsOut) time.advance(LATER);
  const second = await b.deliver();
  view.resume();
  const firstGot = await first;
  return { api, store, time, a, b, first: firstGot, second };
}

test("concurrent writes: two requests on one store, interleaved at every request, make one create of each record", async () => {
  for (const subject of [STOPPED, MEDIUM]) {
    const total = await requestsOf(subject);
    for (const leaseRunsOut of [false, true]) {
      for (let k = 1; k <= total; k += 1) {
        const run = await interleaved(subject, k, leaseRunsOut);
        const at = `request ${k}, lease run out: ${leaseRunsOut}`;
        if (!leaseRunsOut) assert.deepEqual(run.second, { status: "in-progress" }, at);
        const later = setup(subject, run);
        run.time.advance(LATER);
        const got = await later.deliver();
        assert.equal(got.status, "delivered", at);
        const expected = subject === STOPPED ? 1 : 2;
        assert.equal(run.api.writes().length, expected, `${at}: one create of each record`);
        assert.equal(new Set(run.api.writes()).size, expected, at);
        for (const t of [run.a, run.b, later]) carriesNothing(t);
      }
    }
  }
});

// The requests one call sent through its view, written from the issue's rules:
// each probe and create starts with the lookup by id, and `check()` reads the
// repository, its readers and its integrations.
const sentBy = (view) => view.sent.map((r) => `${r.method} ${r.path.replace(/\?.*$/, "")}`);
function stepsOf(t) {
  const path = `${REPO}/contents/${entryPath(t.store.only().delivery)}`;
  const check = [
    ...FIND,
    ...["collaborators", "invitations", "keys", "hooks", "actions/permissions"].map(
      (r) => `GET ${REPO}/${r}`,
    ),
  ];
  return {
    check,
    entry: [...FIND, `GET ${path}`],
    entryFound: [...FIND, `GET ${path}`, `GET ${REPO}/commits`],
    report: probeReport,
    putEntry: [...FIND, `PUT ${path}`],
    postReport: [...FIND, POST],
  };
}
const bothCreates = (s) => [
  ...s.entry,
  ...s.report,
  ...s.check,
  ...s.putEntry,
  ...s.check,
  ...s.entryFound,
  ...s.check,
  ...s.postReport,
  ...s.check,
  ...s.report,
];

// A publisher with its own store over the shared fake API, through a view a
// test can hold.
function publisherOver(api, subject = MEDIUM) {
  const view = controlled(api);
  const t = setup(subject, { api, via: view });
  return { t, view, hold: (when) => view.holdAt(when) };
}
const isPut = (req) => req.method === "PUT";
const isPost = (req) => req.method === "POST";
const afterPost = (req, sent) => sent.some(isPost);

test("row 15: two publishers with separate stores both create the entry: one file, the second's create unknown and confirmed by its probe", async () => {
  const api = fakeApi();
  const one = publisherOver(api, STOPPED);
  const two = publisherOver(api, STOPPED);
  let held = one.hold(isPut);
  const first = one.t.deliver();
  await held;
  held = two.hold(isPut);
  const second = two.t.deliver();
  await held;
  one.view.resume();
  assert.equal((await first).status, "delivered");
  two.view.resume();
  assert.equal((await second).status, "delivered");
  assert.deepEqual(one.t.answers, [{ outcome: "created" }]);
  assert.deepEqual(two.t.answers, [{ outcome: "unknown" }]);
  assert.equal(api.files().size, 1, "one file");
  assert.equal(api.files().values().next().value.commits.length, 1);
  for (const p of [one, two]) assert.equal((await p.t.deliver()).status, "delivered");
  assert.equal(api.writes().length, 2, "no third create");
  for (const p of [one, two]) carriesNothing(p.t);
  for (const p of [one, two]) {
    const st = stepsOf(p.t);
    const call = [
      ...st.entry,
      ...st.check,
      ...st.putEntry,
      ...st.check,
      ...st.entryFound,
      ...st.check,
    ];
    // The second request of each finds the entry confirmed, and only probes and checks.
    assert.deepEqual(sentBy(p.view), [...call, ...st.entryFound, ...st.check]);
  }
});

// Both publishers past the entry (row 15) and held before their issue creates.
async function bothBeforeReport(api) {
  const one = publisherOver(api);
  const two = publisherOver(api);
  let held = one.hold(isPut);
  const first = one.t.deliver();
  await held;
  held = two.hold(isPut);
  const second = two.t.deliver();
  await held;
  held = one.hold(isPost);
  one.view.resume();
  await held;
  held = two.hold(isPost);
  two.view.resume();
  await held;
  return { one, two, first, second };
}

test("row 16: both issue creates before either probe: two issues, each call suspended (ownership-uncertain), no third create", async () => {
  const api = fakeApi();
  const { one, two, first, second } = await bothBeforeReport(api);
  let held = one.hold(afterPost);
  one.view.resume();
  await held;
  held = two.hold(afterPost);
  two.view.resume();
  await held;
  assert.equal(api.issues.length, 2, "two issues");
  one.view.resume();
  two.view.resume();
  const suspended = { status: "suspended", reason: "ownership-uncertain" };
  assert.deepEqual(await first, suspended);
  assert.deepEqual(await second, suspended);
  for (const p of [one, two]) {
    assert.deepEqual(await p.t.deliver(), { status: "refused", reason: "suspended" });
    carriesNothing(p.t);
  }
  assert.deepEqual(
    api.writes().map((w) => w.split(" ")[0]),
    ["PUT", "PUT", "POST", "POST"],
    "no third create",
  );
  for (const p of [one, two]) assert.deepEqual(sentBy(p.view), bothCreates(stepsOf(p.t)));
});

test("row 16: one call delivered before the other creates: the later probe finds both, and the delivered one is suspended at its next request, its receipt dropped", async () => {
  const api = fakeApi();
  const { one, two, first, second } = await bothBeforeReport(api);
  one.view.resume();
  const got = await first;
  assert.equal(got.status, "delivered");
  assert.equal(one.t.store.only().state, "verified");
  two.view.resume();
  assert.deepEqual(await second, { status: "suspended", reason: "ownership-uncertain" });
  assert.equal(api.issues.length, 2);
  assert.deepEqual(await one.t.deliver(), { status: "suspended", reason: "ownership-uncertain" });
  assert.equal(Object.hasOwn(one.t.store.only(), "receipt"), false, "receipt dropped");
  for (const p of [one, two]) {
    assert.deepEqual(await p.t.deliver(), { status: "refused", reason: "suspended" });
    carriesNothing(p.t);
  }
  assert.deepEqual(
    api.writes().map((w) => w.split(" ")[0]),
    ["PUT", "PUT", "POST", "POST"],
    "no third create",
  );
  const st = stepsOf(one.t);
  assert.deepEqual(sentBy(one.view), [
    ...bothCreates(st),
    ...st.check,
    ...st.entryFound,
    ...st.report,
  ]);
  assert.deepEqual(sentBy(two.view), bothCreates(stepsOf(two.t)));
});

test("a delivered call's results, checkpoints and receipts carry nothing from the subject", async () => {
  for (const subject of [STOPPED, ...Object.values(SUBJECT)]) {
    const t = setup(subject);
    const got = await t.deliver();
    assert.equal(got.status, "delivered");
    assert.ok(t.store.only().receipt);
    await t.deliver();
    carriesNothing(t);
  }
});
