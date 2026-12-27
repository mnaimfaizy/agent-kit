// Every transition of the delivery checkpoint, each case listed after the
// transitions, and every reason, over a fake store and a fake Reporting
// destination. Each test checks the answer, the stored checkpoint, and the
// order and number of calls. Static: it reads tracked fixtures and starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DELIVERY_LEASE_MS,
  checkpointKey,
  deliveryIdentity,
  deliveryPublisher,
  deliveryDigest,
} from "../cli/src/security/audit-delivery.mjs";
import { serialise } from "../cli/src/security/audit-payload.mjs";
import {
  FACTS,
  DESTINATION,
  START,
  STOPPED,
  SUBJECT,
  assertCarriesNothing,
  executionOf,
  fakeDestination,
  fakeStore,
  fakeTime,
} from "./audit-delivery-fakes.mjs";

const MEDIUM = SUBJECT["full-medium"];
const CLEAN = SUBJECT["full-clean"];
const BOTH = ["execution", "report"];
const REASONS = new Set();

function world({ subject = MEDIUM, parts = BOTH, execution = "run-1" } = {}) {
  const store = fakeStore();
  const dest = fakeDestination();
  const time = fakeTime();
  const pub = deliveryPublisher({
    store,
    destination: dest.adapter,
    clock: time.clock,
    holder: time.holder,
  });
  const exec = executionOf(subject, execution);
  const w = {
    store,
    dest,
    time,
    pub,
    delivery: deliveryIdentity(exec, DESTINATION),
    digest: deliveryDigest(FACTS, subject).sha256,
    request: (over = {}) => ({
      execution: exec,
      destination: DESTINATION,
      subject,
      facts: FACTS,
      parts,
      ...over,
    }),
    deliver: async (over) => noted(await pub.deliver(w.request(over)), w),
    cancel: async (id = w.delivery) => noted(await pub.cancel(id), w),
    cp: () => store.data.get(checkpointKey(w.delivery)),
    bytes: () => serialise(w.cp() ?? null).toString(),
    calls: () => ({ dest: dest.log.splice(0), store: store.log.splice(0) }),
    reset() {
      dest.behave = {};
      store.behave = {};
      w.calls();
      store.values.length = 0;
    },
    plant: (part, over = {}) =>
      dest.write(
        {
          delivery: w.delivery,
          part,
          digest: w.digest,
          version: 1,
          writer: "publisher",
          ...over,
        },
        `${w.delivery}/${part}`,
      ),
    remove: (part) => dest.records.delete(`${w.delivery}/${part}`),
  };
  return w;
}

function noted(answer, w) {
  assertCarriesNothing(answer);
  if (w.cp()) assertCarriesNothing(w.cp());
  if (answer.reason) REASONS.add(answer.reason);
  return answer;
}

const boom = () => {
  throw new Error("unreadable");
};
// The behaviour for the first call `pred` accepts; the honest answer otherwise.
function onceWhen(pred, fn) {
  let used = false;
  return (...args) => {
    if (!used && pred(...args)) {
      used = true;
      return fn(...args);
    }
    return args.at(-1)(...args.slice(0, -1));
  };
}
const forPart = (part) => (args) => args.part === part;
const always = () => true;
const statuses = (cp) => cp.parts.map((p) => `${p.part}:${p.status}`);

const RECON = ["probe:execution", "probe:report"];
const CREATE = (part) => ["check", `create:${part}`, "check", `probe:${part}`];
const FRESH = [...RECON, ...CREATE("execution"), ...CREATE("report"), "check"];
const puts = (n) => ["get", ...Array(n).fill("put")];

function assertDelivered(answer, w) {
  assert.equal(answer.status, "delivered");
  assert.deepEqual(answer.receipt, w.cp().receipt);
  assert.equal(w.cp().state, "verified");
  assert.deepEqual(statuses(w.cp()), ["execution:confirmed", "report:confirmed"]);
}

// States reached through the library itself, each left with its calls cleared.
const SETUP = {
  async reserved(w) {
    w.dest.behave.probe = onceWhen(forPart("report"), boom);
    assert.deepEqual(await w.deliver(), { status: "pending", reason: "destination-unreadable" });
    w.reset();
  },
  async reservedHeld(w) {
    w.dest.behave.probe = onceWhen(forPart("report"), boom);
    w.store.behave.put = (k, v, e, real) => (v.holder === null ? false : real());
    await w.deliver();
    w.reset();
  },
  async writing(w) {
    w.dest.behave.create = onceWhen(forPart("report"), boom);
    assert.deepEqual(await w.deliver(), { status: "pending", reason: "write-unconfirmed" });
    w.reset();
  },
  async writingHeld(w) {
    w.dest.behave.create = onceWhen(forPart("report"), boom);
    w.store.behave.put = (k, v, e, real) => (v.holder === null ? false : real());
    await w.deliver();
    w.reset();
  },
  async verified(w) {
    assertDelivered(await w.deliver(), w);
    w.reset();
  },
  async suspended(w) {
    w.plant("report", { writer: "other" });
    assert.deepEqual(await w.deliver(), { status: "suspended", reason: "ownership-uncertain" });
    w.reset();
  },
  async cancelled(w) {
    await SETUP.reserved(w);
    assert.deepEqual(await w.cancel(), { status: "cancelled" });
    w.reset();
  },
};

test("row 1 and rows 15, 16, 18, 19: a first request reserves, creates each part once, reads back and verifies", async () => {
  const w = world();
  const answer = await w.deliver({ cause: "delivery" });
  assertDelivered(answer, w);
  assert.deepEqual(w.calls(), { dest: FRESH, store: puts(6) });
  const [reserve, ...rest] = w.store.values;
  assert.equal(reserve.state, "reserved");
  assert.equal(reserve.revision, 1);
  assert.equal(reserve.holder, "holder-1");
  assert.equal(reserve.lease, START + DELIVERY_LEASE_MS);
  assert.deepEqual(statuses(reserve), ["execution:planned", "report:planned"]);
  assert.deepEqual(
    rest.map((v) => [v.state, ...statuses(v)]),
    [
      ["writing", "execution:intended", "report:planned"],
      ["writing", "execution:confirmed", "report:planned"],
      ["writing", "execution:confirmed", "report:intended"],
      ["writing", "execution:confirmed", "report:confirmed"],
      ["verified", "execution:confirmed", "report:confirmed"],
    ],
  );
  const cp = w.cp();
  assert.deepEqual(cp.attempts, [
    { number: 1, started: START, cause: "delivery", left: "verified" },
  ]);
  assert.equal(cp.holder, null);
  assert.equal(cp.lease, null);
  assert.equal(cp.revision, 6);
  assert.deepEqual(answer.receipt, {
    version: 1,
    delivery: w.delivery,
    execution: executionOf(MEDIUM),
    destination: DESTINATION,
    confirmed: START,
  });
  assert.equal(w.dest.at(w.delivery, "execution").length, 1);
  assert.equal(w.dest.at(w.delivery, "report").length, 1);
});

test("row 2: a live lease held by another call answers in-progress with no call and no write", async () => {
  for (const setup of ["reservedHeld", "writingHeld"]) {
    const w = world();
    await SETUP[setup](w);
    const before = w.bytes();
    assert.deepEqual(await w.deliver(), { status: "in-progress" }, setup);
    assert.deepEqual(w.calls(), { dest: [], store: ["get"] }, setup);
    assert.equal(w.bytes(), before, setup);
  }
});

test("row 3: an expired lease is taken over, in the same state, as the next attempt", async () => {
  for (const [setup, state] of [
    ["reservedHeld", "reserved"],
    ["writingHeld", "writing"],
  ]) {
    const w = world();
    await SETUP[setup](w);
    w.time.advance(DELIVERY_LEASE_MS);
    w.dest.behave.probe = () => boom();
    assert.deepEqual(await w.deliver(), { status: "pending", reason: "destination-unreadable" });
    assert.deepEqual(w.calls(), { dest: RECON, store: puts(2) }, setup);
    const [take] = w.store.values;
    assert.equal(take.state, state, setup);
    assert.equal(take.holder, "holder-2", setup);
    assert.equal(take.lease, START + 2 * DELIVERY_LEASE_MS, setup);
    assert.deepEqual(
      w.cp().attempts.map((a) => [a.number, a.left]),
      [
        [1, state],
        [2, state],
      ],
      setup,
    );
    assert.equal(w.cp().holder, null, "released again");
  }
});

test("row 3: a released lease is taken over at once, and the second request completes", async () => {
  const w = world();
  await SETUP.reserved(w);
  assert.equal(w.cp().holder, null);
  assertDelivered(await w.deliver(), w);
  assert.deepEqual(w.calls(), { dest: FRESH, store: puts(6) });
  assert.deepEqual(
    w.cp().attempts.map((a) => [a.number, a.left]),
    [
      [1, "reserved"],
      [2, "verified"],
    ],
  );
});

test("row 4: a cancelled checkpoint is reserved again as the next attempt", async () => {
  const w = world();
  await SETUP.cancelled(w);
  assertDelivered(await w.deliver({ cause: "recovery" }), w);
  assert.deepEqual(w.calls(), { dest: FRESH, store: puts(6) });
  assert.equal(w.store.values[0].state, "reserved");
  assert.deepEqual(w.cp().attempts.at(-1), {
    number: 2,
    started: START,
    cause: "recovery",
    left: "verified",
  });
});

test("row 5: another digest is refused in every state with a checkpoint, with no call and no change", async () => {
  for (const setup of ["reserved", "writing", "verified", "suspended", "cancelled"]) {
    const w = world();
    await SETUP[setup](w);
    const before = w.bytes();
    const other = { ...w.request(), subject: CLEAN };
    assert.deepEqual(
      noted(await w.pub.deliver(other), w),
      { status: "refused", reason: "digest-mismatch" },
      setup,
    );
    assert.deepEqual(w.calls(), { dest: [], store: ["get"] }, setup);
    assert.equal(w.bytes(), before, setup);
  }
});

test("row 5: other parts are refused parts-mismatch in every state with a checkpoint", async () => {
  for (const setup of ["reserved", "writing", "verified", "suspended", "cancelled"]) {
    for (const parts of [["execution"], ["report", "execution"]]) {
      const w = world();
      await SETUP[setup](w);
      const before = w.bytes();
      assert.deepEqual(await w.deliver({ parts }), { status: "refused", reason: "parts-mismatch" });
      assert.deepEqual(w.calls(), { dest: [], store: ["get"] }, setup);
      assert.equal(w.bytes(), before, setup);
    }
  }
});

test("row 5: a stored size that differs alone is refused digest-mismatch, with no call and no change", async () => {
  for (const setup of ["reserved", "writing", "verified", "suspended", "cancelled"]) {
    const w = world();
    await SETUP[setup](w);
    const cp = w.cp();
    w.store.data.set(checkpointKey(w.delivery), {
      ...cp,
      digest: { ...cp.digest, size: cp.digest.size + 1 },
    });
    const before = w.bytes();
    assert.deepEqual(await w.deliver(), { status: "refused", reason: "digest-mismatch" }, setup);
    assert.deepEqual(w.calls(), { dest: [], store: ["get"] }, setup);
    assert.equal(w.bytes(), before, setup);
  }
});

test("row 6: a suspended delivery is refused with no probe and no create", async () => {
  const w = world();
  await SETUP.suspended(w);
  const before = w.bytes();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await w.deliver(), { status: "refused", reason: "suspended" });
  }
  assert.deepEqual(w.calls(), { dest: [], store: ["get", "get"] });
  assert.equal(w.bytes(), before);
  assert.equal(Object.hasOwn(w.cp(), "receipt"), false);
});

const OWNERSHIP = {
  "two records for a part": (w, part) => {
    w.plant(part);
    w.plant(part);
  },
  "a record by other": (w, part) => w.plant(part, { writer: "other" }),
  "a record by unknown": (w, part) => w.plant(part, { writer: "unknown" }),
};
const CONTENT = {
  "a record of another delivery": { delivery: "f".repeat(64) },
  "a record of another part": (part) => ({ part: part === "report" ? "execution" : "report" }),
  "a record with another digest": { digest: "e".repeat(64) },
  "a record of another version": { version: 2 },
};

// The states a reconciliation runs in, with the part whose record is tampered with.
const RECONCILED = [
  ["reserved", "report", ["reserved"]],
  ["writing", "report", ["writing"]],
  ["verified", "execution", ["verified"]],
];

async function assertSuspends(w, reason, calls, from) {
  const before = w.cp();
  assert.deepEqual(await w.deliver(), { status: "suspended", reason }, from);
  assert.deepEqual(w.calls().dest, calls, from);
  const cp = w.cp();
  assert.equal(cp.state, "suspended", from);
  assert.equal(Object.hasOwn(cp, "receipt"), false, from);
  assert.deepEqual(cp.parts, before.parts, from);
  assert.equal(cp.holder, null, from);
  assert.deepEqual(await w.deliver(), { status: "refused", reason: "suspended" });
  assert.deepEqual(w.calls().dest, [], "no probe and no create after a suspension");
}

test("row 7: many records, or a record by other or unknown, suspends as ownership-uncertain", async () => {
  for (const [setup, part] of RECONCILED) {
    for (const [name, tamper] of Object.entries(OWNERSHIP)) {
      const w = world();
      await SETUP[setup](w);
      if (setup === "verified") w.remove(part);
      tamper(w, part);
      await assertSuspends(w, "ownership-uncertain", RECON, `${setup}: ${name}`);
    }
  }
});

test("row 8: a record of another delivery, part, digest or version suspends as content-incompatible", async () => {
  for (const [setup, part] of RECONCILED) {
    for (const [name, over] of Object.entries(CONTENT)) {
      const w = world();
      await SETUP[setup](w);
      w.remove(part);
      w.plant(part, typeof over === "function" ? over(part) : over);
      await assertSuspends(w, "content-incompatible", RECON, `${setup}: ${name}`);
    }
  }
});

test("row 9: a confirmed part no longer found suspends as record-missing", async () => {
  for (const setup of ["writing", "verified"]) {
    const w = world();
    await SETUP[setup](w);
    w.remove("execution");
    await assertSuspends(w, "record-missing", RECON, setup);
  }
});

test("row 10: a matching record for a planned part, unless every part is planned and matching, suspends", async () => {
  const w = world();
  w.plant("execution");
  const answer = await w.deliver();
  assert.deepEqual(answer, { status: "suspended", reason: "ownership-uncertain" });
  assert.deepEqual(w.calls(), { dest: RECON, store: puts(2) });
  assert.equal(w.cp().state, "suspended");

  const v = world();
  v.dest.behave.create = onceWhen(forPart("report"), () => ({ outcome: "refused" }));
  assert.deepEqual(await v.deliver(), { status: "pending", reason: "write-refused" });
  v.reset();
  assert.equal(v.cp().state, "writing");
  v.plant("report");
  await assertSuspends(v, "ownership-uncertain", RECON, "writing with a planned part found");
});

test("row 11: an unreadable probe in reconciliation answers pending with no write", async () => {
  for (const setup of [null, "reserved", "writing", "verified"]) {
    const w = world();
    if (setup) await SETUP[setup](w);
    const before = w.bytes();
    w.dest.behave.probe = onceWhen(forPart("report"), boom);
    assert.deepEqual(await w.deliver(), { status: "pending", reason: "destination-unreadable" });
    const { dest, store } = w.calls();
    assert.deepEqual(dest, RECON, String(setup));
    // A held call takes the lease and gives it back; a replay of `verified` writes nothing.
    assert.deepEqual(store, setup === "verified" ? ["get"] : puts(2), String(setup));
    if (setup && setup !== "verified") {
      assert.equal(w.cp().state, setup);
      assert.deepEqual(w.cp().parts, JSON.parse(before).parts);
    }
    if (setup === "verified") assert.equal(w.bytes(), before);
  }
});

test("rows 7 to 10 come before row 11: an unreadable probe does not hide a later part's many records", async () => {
  const w = world();
  w.plant("report");
  w.plant("report");
  w.dest.behave.probe = onceWhen(forPart("execution"), boom);
  assert.deepEqual(await w.deliver(), { status: "suspended", reason: "ownership-uncertain" });
  assert.deepEqual(w.calls(), { dest: RECON, store: puts(2) });
  assert.equal(w.cp().state, "suspended");
});

test("row 11: a malformed probe answer reads as unreadable", async () => {
  for (const answer of [null, {}, { found: "one" }, { found: "some" }, "none"]) {
    const w = world();
    w.dest.behave.probe = () => answer;
    assert.deepEqual(await w.deliver(), { status: "pending", reason: "destination-unreadable" });
    assert.deepEqual(w.calls().dest, RECON);
  }
});

test("row 12: with no checkpoint, records that all match are verified with no create", async () => {
  const w = world();
  w.plant("execution");
  w.plant("report");
  const answer = await w.deliver();
  assertDelivered(answer, w);
  assert.deepEqual(w.calls(), { dest: [...RECON, "check"], store: puts(2) });
  assert.deepEqual(statuses(w.store.values[1]), ["execution:confirmed", "report:confirmed"]);
});

test("row 12: with a cancelled checkpoint, records that all match are verified with no create", async () => {
  const w = world();
  await SETUP.cancelled(w);
  w.plant("execution");
  w.plant("report");
  assertDelivered(await w.deliver(), w);
  assert.deepEqual(w.calls(), { dest: [...RECON, "check"], store: puts(2) });
});

test("row 13: an intended part no probe finds stays intended, and nothing is created in the call", async () => {
  const w = world();
  w.dest.behave.create = onceWhen(forPart("execution"), boom);
  assert.deepEqual(await w.deliver(), { status: "pending", reason: "write-unconfirmed" });
  assert.deepEqual(w.calls().dest, ["probe:execution", "probe:report", ...CREATE("execution")]);
  for (let i = 0; i < 3; i++) {
    w.time.advance(DELIVERY_LEASE_MS);
    assert.deepEqual(await w.deliver(), { status: "pending", reason: "write-unconfirmed" });
    assert.deepEqual(w.calls(), { dest: RECON, store: puts(2) });
    assert.deepEqual(statuses(w.cp()), ["execution:intended", "report:planned"]);
  }
  assert.equal(w.dest.records.size, 0);
});

test("row 14: an intended part a probe finds is confirmed, and the rest is created", async () => {
  const w = world();
  w.dest.behave.create = onceWhen(forPart("execution"), (args, real) => {
    real(args);
    throw new Error("the response was lost");
  });
  w.dest.behave.check = onceWhen(
    (...a) => w.dest.log.filter((c) => c === "check").length === 2,
    boom,
  );
  assert.deepEqual(await w.deliver(), { status: "pending", reason: "destination-unreadable" });
  w.reset();
  assert.deepEqual(statuses(w.cp()), ["execution:intended", "report:planned"]);
  assertDelivered(await w.deliver(), w);
  assert.deepEqual(w.calls(), { dest: [...RECON, ...CREATE("report"), "check"], store: puts(5) });
  assert.deepEqual(statuses(w.store.values[1]), ["execution:confirmed", "report:planned"]);
  assert.equal(w.dest.at(w.delivery, "execution").length, 1);
});

test("rows 15 and 16: the order before and after each create, and the intent stored before it", async () => {
  const w = world();
  const seenAtCreate = [];
  w.dest.behave.create = (args, real) => {
    seenAtCreate.push([w.cp().state, ...statuses(w.cp()), w.cp().holder]);
    return real(args);
  };
  assertDelivered(await w.deliver(), w);
  assert.deepEqual(seenAtCreate, [
    ["writing", "execution:intended", "report:planned", "holder-1"],
    ["writing", "execution:confirmed", "report:intended", "holder-1"],
  ]);
});

test("row 17: a refused create the probe does not find frees the part, and a later request creates it", async () => {
  const only = world({ parts: ["execution"] });
  only.dest.behave.create = () => ({ outcome: "refused" });
  assert.deepEqual(await only.deliver(), { status: "pending", reason: "write-refused" });
  assert.deepEqual(only.calls(), {
    dest: ["probe:execution", ...CREATE("execution")],
    store: puts(4),
  });
  assert.equal(only.cp().state, "reserved", "no other part is intended or confirmed");
  assert.deepEqual(statuses(only.cp()), ["execution:planned"]);
  assert.equal(only.cp().holder, null);

  const w = world();
  w.dest.behave.create = onceWhen(forPart("report"), () => ({ outcome: "refused" }));
  assert.deepEqual(await w.deliver(), { status: "pending", reason: "write-refused" });
  assert.equal(w.cp().state, "writing", "the execution part is confirmed");
  assert.deepEqual(statuses(w.cp()), ["execution:confirmed", "report:planned"]);
  w.reset();
  assertDelivered(await w.deliver(), w);
  assert.deepEqual(w.calls().dest, [...RECON, ...CREATE("report"), "check"]);
  assert.equal(w.dest.at(w.delivery, "report").length, 1);
});

test("row 18: a check after read-back that is unreadable or changed never reaches delivered", async () => {
  const lastCheck =
    (w) =>
    (...a) =>
      w.dest.log.filter((c) => c === "check").length === 5;
  const w = world();
  w.dest.behave.check = onceWhen(lastCheck(w), boom);
  assert.deepEqual(await w.deliver(), { status: "pending", reason: "destination-unreadable" });
  assert.deepEqual(w.calls().dest, FRESH);
  assert.equal(w.cp().state, "writing");
  assert.equal(Object.hasOwn(w.cp(), "receipt"), false);
  w.time.advance(1000);
  const answer = await w.deliver();
  assertDelivered(answer, w);
  assert.deepEqual(w.calls().dest, [...RECON, "check"], "a later request verifies with no create");
  assert.equal(answer.receipt.confirmed, START + 1000);
  assert.equal(answer.receipt.destination, DESTINATION);

  const c = world();
  c.dest.behave.check = onceWhen(lastCheck(c), () => ({ id: DESTINATION, boundary: "changed" }));
  assert.deepEqual(await c.deliver(), { status: "suspended", reason: "destination-changed" });
  assert.equal(c.cp().state, "suspended");
});

test("row 19: delivered is answered only once the verified checkpoint is stored", async () => {
  for (const [put, answer] of [
    [() => false, { status: "in-progress" }],
    [boom, { status: "pending", reason: "store-unavailable" }],
  ]) {
    const w = world();
    w.store.behave.put = (k, v, e, real) => (v.state === "verified" ? put() : real());
    assert.deepEqual(await w.deliver(), answer);
    assert.equal(w.cp().state, "writing");
    assert.equal(Object.hasOwn(w.cp(), "receipt"), false);
  }
});

test("row 20: three replays of a verified delivery give byte-identical receipts with no create and no write", async () => {
  const w = world();
  const first = await w.deliver();
  w.reset();
  const before = w.bytes();
  const bytes = [];
  for (let i = 0; i < 3; i++) {
    w.time.advance(60_000);
    const answer = await w.deliver({ cause: "recovery" });
    assert.equal(answer.status, "delivered");
    bytes.push(serialise(answer.receipt).toString());
    assert.deepEqual(w.calls(), { dest: [...RECON, "check"], store: ["get"] });
  }
  assert.deepEqual(bytes, Array(3).fill(serialise(first.receipt).toString()));
  assert.equal(w.bytes(), before);
});

test("row 20: a replay whose check is unreadable stays pending, and a changed one suspends", async () => {
  const w = world();
  await SETUP.verified(w);
  const before = w.bytes();
  w.dest.behave.check = boom;
  assert.deepEqual(await w.deliver(), { status: "pending", reason: "destination-unreadable" });
  assert.deepEqual(w.calls(), { dest: [...RECON, "check"], store: ["get"] });
  assert.equal(w.bytes(), before);
  for (const changed of [
    { id: DESTINATION + 1, boundary: "approved" },
    { id: DESTINATION, boundary: "changed" },
  ]) {
    const v = world();
    await SETUP.verified(v);
    v.dest.behave.check = () => changed;
    assert.deepEqual(await v.deliver(), { status: "suspended", reason: "destination-changed" });
    assert.deepEqual(v.calls(), { dest: [...RECON, "check"], store: puts(1) });
    assert.equal(v.cp().state, "suspended");
    assert.equal(Object.hasOwn(v.cp(), "receipt"), false);
  }
});

test("row 21: cancel with no checkpoint answers cancelled and stores nothing", async () => {
  const w = world();
  assert.deepEqual(await w.cancel(), { status: "cancelled" });
  assert.deepEqual(w.calls(), { dest: [], store: ["get"] });
  assert.equal(w.cp(), undefined);
});

test("row 22: cancel on reserved or cancelled answers cancelled, and a holder's later intent write loses", async () => {
  const w = world();
  await SETUP.reserved(w);
  assert.deepEqual(await w.cancel(), { status: "cancelled" });
  assert.deepEqual(w.calls(), { dest: [], store: puts(1) });
  assert.equal(w.cp().state, "cancelled");
  assert.equal(w.cp().holder, null);
  assert.deepEqual(await w.cancel(), { status: "cancelled" });
  assert.deepEqual(w.calls(), { dest: [], store: ["get"] }, "already cancelled: nothing written");

  const h = world();
  let cancelled = false;
  h.dest.behave.check = async (real) => {
    if (!cancelled) {
      cancelled = true;
      assert.deepEqual(await h.cancel(), { status: "cancelled" });
    }
    return real();
  };
  assert.deepEqual(await h.deliver(), { status: "in-progress" });
  assert.equal(h.cp().state, "cancelled");
  assert.equal(h.dest.log.filter((c) => c.startsWith("create")).length, 0);
});

test("row 23: cancel on writing stays writing, and the next request confirms by probe with no second create", async () => {
  const w = world();
  w.dest.behave.create = onceWhen(forPart("report"), (args, real) => {
    real(args);
    throw new Error("the response was lost");
  });
  w.dest.behave.probe = onceWhen(
    (args) => args.part === "report" && w.dest.log.includes("create:report"),
    boom,
  );
  assert.deepEqual(await w.deliver(), { status: "pending", reason: "destination-unreadable" });
  w.reset();
  const before = w.bytes();
  assert.deepEqual(await w.cancel(), { status: "pending", reason: "cancel-after-write" });
  assert.deepEqual(w.calls(), { dest: [], store: ["get"] });
  assert.equal(w.bytes(), before);
  assertDelivered(await w.deliver(), w);
  assert.deepEqual(w.calls().dest, [...RECON, "check"]);
  assert.equal(w.dest.at(w.delivery, "report").length, 1);
});

test("row 24: cancel on verified reads it back, and a request after it returns the stored receipt", async () => {
  const w = world();
  const first = await w.deliver();
  w.reset();
  const answer = await w.cancel();
  assert.deepEqual(answer, first);
  assert.deepEqual(w.calls(), { dest: [...RECON, "check"], store: ["get"] });
  assert.deepEqual(await w.deliver(), first);
  assert.deepEqual(w.calls(), { dest: [...RECON, "check"], store: ["get"] });

  const gone = world();
  await SETUP.verified(gone);
  gone.remove("report");
  assert.deepEqual(await gone.cancel(), { status: "suspended", reason: "record-missing" });
  assert.deepEqual(gone.calls(), { dest: RECON, store: puts(1) });
  assert.equal(gone.cp().state, "suspended");
  assert.equal(Object.hasOwn(gone.cp(), "receipt"), false);

  for (const [name, tamper, reason] of [
    ["a record by other", (v) => v.plant("report", { writer: "other" }), "ownership-uncertain"],
    [
      "another digest",
      (v) => v.plant("report", { digest: "e".repeat(64) }),
      "content-incompatible",
    ],
  ]) {
    const v = world();
    await SETUP.verified(v);
    v.remove("report");
    tamper(v);
    assert.deepEqual(await v.cancel(), { status: "suspended", reason }, name);
  }
  const u = world();
  await SETUP.verified(u);
  u.dest.behave.probe = boom;
  assert.deepEqual(await u.cancel(), { status: "pending", reason: "destination-unreadable" });
  u.dest.behave = { check: () => ({ id: DESTINATION, boundary: "changed" }) };
  assert.deepEqual(await u.cancel(), { status: "suspended", reason: "destination-changed" });
});

test("row 25: cancel on suspended is refused, with no call and no write", async () => {
  const w = world();
  await SETUP.suspended(w);
  const before = w.bytes();
  assert.deepEqual(await w.cancel(), { status: "refused", reason: "suspended" });
  assert.deepEqual(w.calls(), { dest: [], store: ["get"] });
  assert.equal(w.bytes(), before);
});

test("after a create: no record, with any answer but refused, stays pending write-unconfirmed", async () => {
  for (const [name, create] of [
    ["a throw", boom],
    ["no answer", () => undefined],
    ["another answer", () => ({ outcome: "maybe" })],
    ["created, yet not found", () => ({ outcome: "created" })],
  ]) {
    const w = world({ parts: ["execution"] });
    w.dest.behave.create = create;
    assert.deepEqual(await w.deliver(), { status: "pending", reason: "write-unconfirmed" }, name);
    assert.deepEqual(w.calls(), {
      dest: ["probe:execution", ...CREATE("execution")],
      store: puts(3),
    });
    assert.deepEqual(statuses(w.cp()), ["execution:intended"], name);
    assert.equal(w.cp().state, "writing");
  }
});

test("after a create: a match after a refused create suspends as ownership-uncertain", async () => {
  const w = world({ parts: ["execution"] });
  w.dest.behave.create = (args, real) => {
    real(args);
    return { outcome: "refused" };
  };
  assert.deepEqual(await w.deliver(), { status: "suspended", reason: "ownership-uncertain" });
  assert.deepEqual(w.calls(), {
    dest: ["probe:execution", ...CREATE("execution")],
    store: puts(3),
  });
  assert.deepEqual(statuses(w.cp()), ["execution:intended"]);
  assert.equal(w.cp().state, "suspended");
});

test("after a create: many records, another writer or other content suspends", async () => {
  const cases = [
    ["many"],
    ["other writer", (args) => ({ found: "one", record: { ...rec(args), writer: "other" } })],
    ["unknown writer", (args) => ({ found: "one", record: { ...rec(args), writer: "unknown" } })],
    [
      "another digest",
      (args) => ({ found: "one", record: { ...rec(args), digest: "e".repeat(64) } }),
    ],
    ["another part", (args) => ({ found: "one", record: { ...rec(args), part: "report" } })],
    [
      "another delivery",
      (args) => ({ found: "one", record: { ...rec(args), delivery: "f".repeat(64) } }),
    ],
    ["another version", (args) => ({ found: "one", record: { ...rec(args), version: 2 } })],
  ];
  const rec = (args) => ({
    delivery: args.delivery,
    part: args.part,
    digest: args.digest,
    version: 1,
    writer: "publisher",
  });
  for (const [name, after] of cases) {
    const w = world({ parts: ["execution"] });
    const reason =
      name.includes("writer") || name === "many" ? "ownership-uncertain" : "content-incompatible";
    if (name === "many") {
      w.dest.behave.create = (args, real) => {
        real(args);
        return real(args);
      };
    } else {
      w.dest.behave.probe = (args, real) =>
        w.dest.log.includes("create:execution")
          ? after({ ...args, digest: w.digest }, real)
          : real(args);
    }
    assert.deepEqual(await w.deliver(), { status: "suspended", reason }, name);
    assert.deepEqual(w.calls().dest, ["probe:execution", ...CREATE("execution")], name);
    assert.deepEqual(statuses(w.cp()), ["execution:intended"], name);
  }
});

test("after a create: an unreadable probe or check stays pending with the part intended", async () => {
  const p = world({ parts: ["execution"] });
  p.dest.behave.probe = (args, real) =>
    p.dest.log.includes("create:execution") ? boom() : real(args);
  assert.deepEqual(await p.deliver(), { status: "pending", reason: "destination-unreadable" });
  assert.deepEqual(p.calls().dest, ["probe:execution", ...CREATE("execution")]);
  assert.deepEqual(statuses(p.cp()), ["execution:intended"]);

  const c = world({ parts: ["execution"] });
  c.dest.behave.check = onceWhen(() => c.dest.log.includes("create:execution"), boom);
  assert.deepEqual(await c.deliver(), { status: "pending", reason: "destination-unreadable" });
  assert.deepEqual(c.calls().dest, ["probe:execution", "check", "create:execution", "check"]);
  assert.deepEqual(statuses(c.cp()), ["execution:intended"]);
});

test("a check giving another id or changed suspends before a create, after a create, and on a replay", async () => {
  const CHANGED = [
    { id: DESTINATION + 1, boundary: "approved" },
    { id: DESTINATION, boundary: "changed" },
    { id: String(DESTINATION), boundary: "approved" },
  ];
  for (const changed of CHANGED) {
    const before = world();
    before.dest.behave.check = () => changed;
    assert.deepEqual(await before.deliver(), {
      status: "suspended",
      reason: "destination-changed",
    });
    assert.deepEqual(before.calls(), { dest: [...RECON, "check"], store: puts(2) });
    assert.equal(before.dest.records.size, 0, "no create");

    const after = world();
    after.dest.behave.check = onceWhen(
      () => after.dest.log.includes("create:execution"),
      () => changed,
    );
    assert.deepEqual(await after.deliver(), { status: "suspended", reason: "destination-changed" });
    assert.deepEqual(after.calls().dest, [...RECON, "check", "create:execution", "check"]);
    assert.deepEqual(statuses(after.cp()), ["execution:intended", "report:planned"]);
    assert.equal(after.cp().state, "suspended");
  }
  const unreadable = world();
  unreadable.dest.behave.check = () => null;
  assert.deepEqual(await unreadable.deliver(), {
    status: "pending",
    reason: "destination-unreadable",
  });
});

test("the store: a get that throws is pending, a lost put is in-progress, an unconfirmed put makes no create", async () => {
  const g = world();
  g.store.behave.get = boom;
  assert.deepEqual(await g.deliver(), { status: "pending", reason: "store-unavailable" });
  assert.deepEqual(await g.cancel(), { status: "pending", reason: "store-unavailable" });
  assert.deepEqual(g.calls(), { dest: [], store: ["get", "get"] });

  for (const [name, answer, reason] of [
    ["false", () => false, undefined],
    ["a throw", boom, "store-unavailable"],
    ["1", () => 1, "store-unavailable"],
    ["a string", () => "true", "store-unavailable"],
    ["nothing", () => undefined, "store-unavailable"],
  ]) {
    const expected = reason ? { status: "pending", reason } : { status: "in-progress" };
    const first = world();
    first.store.behave.put = answer;
    assert.deepEqual(await first.deliver(), expected, `reservation: ${name}`);
    assert.deepEqual(first.calls(), { dest: [], store: puts(1) }, name);

    const intent = world();
    intent.store.behave.put = (k, v, e, real) => (v.state === "writing" ? answer() : real());
    assert.deepEqual(await intent.deliver(), expected, `intent: ${name}`);
    assert.deepEqual(intent.calls().dest, [...RECON, "check"], `no create after ${name}`);
  }
});

test("a lost response: a create that lands and then throws is confirmed by probe and verified, with one create", async () => {
  const w = world();
  w.dest.behave.create = (args, real) => {
    real(args);
    throw new Error("the response was lost");
  };
  assertDelivered(await w.deliver(), w);
  assert.deepEqual(w.calls(), { dest: FRESH, store: puts(6) });
});

test("a lost response: a create that lands while the probe is unreadable is verified later with no second create", async () => {
  const w = world({ parts: ["execution"] });
  w.dest.behave.probe = (args, real) =>
    w.dest.log.includes("create:execution") ? boom() : real(args);
  assert.deepEqual(await w.deliver(), { status: "pending", reason: "destination-unreadable" });
  w.reset();
  assert.equal(w.cp().state, "writing");
  const answer = await w.deliver();
  assert.equal(answer.status, "delivered");
  assert.deepEqual(w.calls(), { dest: ["probe:execution", "check"], store: puts(3) });
  assert.equal(w.dest.at(w.delivery, "execution").length, 1);
});

test("a lost response: a create that throws and leaves nothing is pending and never created again", async () => {
  const w = world({ parts: ["execution"] });
  w.dest.behave.create = boom;
  assert.deepEqual(await w.deliver(), { status: "pending", reason: "write-unconfirmed" });
  w.reset();
  for (let i = 0; i < 3; i++) {
    w.time.advance(DELIVERY_LEASE_MS);
    assert.deepEqual(await w.deliver({ cause: "recovery" }), {
      status: "pending",
      reason: "write-unconfirmed",
    });
  }
  assert.deepEqual(w.calls().dest, Array(3).fill("probe:execution"));
  assert.equal(w.dest.log.length, 0);
});

test("stable execution identity: a recovery takes over at once, and each part is created once", async () => {
  const w = world();
  w.dest.behave.check = onceWhen(() => w.dest.log.includes("create:report"), boom);
  assert.deepEqual(await w.deliver({ cause: "delivery" }), {
    status: "pending",
    reason: "destination-unreadable",
  });
  const first = w.cp();
  assert.equal(first.holder, null, "the lease is released");
  w.reset();
  const answer = await w.deliver({ cause: "recovery" });
  assertDelivered(answer, w);
  assert.deepEqual(w.calls().dest, [...RECON, "check"]);
  assert.equal(w.cp().delivery, first.delivery);
  assert.deepEqual(w.cp().execution, first.execution);
  assert.deepEqual(answer.receipt.execution, executionOf(MEDIUM));
  assert.equal(answer.receipt.delivery, deliveryIdentity(executionOf(MEDIUM), DESTINATION));
  assert.deepEqual(w.cp().attempts, [
    { number: 1, started: START, cause: "delivery", left: "writing" },
    { number: 2, started: START, cause: "recovery", left: "verified" },
  ]);
  for (const part of BOTH) assert.equal(w.dest.at(w.delivery, part).length, 1);

  const ids = new Set([
    w.delivery,
    deliveryIdentity(executionOf(MEDIUM), DESTINATION + 1),
    deliveryIdentity(executionOf(MEDIUM, "run-2"), DESTINATION),
  ]);
  assert.equal(ids.size, 3);
});

test("two racing requests: at the reservation, the second put loses and answers in-progress", async () => {
  const store = fakeStore();
  const dest = fakeDestination();
  // Each publisher's own destination calls, so the loser's can be told apart.
  const own = { a: [], b: [] };
  const logged = (who) =>
    Object.fromEntries(
      Object.entries(dest.adapter).map(([name, fn]) => [
        name,
        (...args) => {
          own[who].push(name);
          return fn(...args);
        },
      ]),
    );
  const a = deliveryPublisher({ store, destination: logged("a"), ...fakeTime(START, "a") });
  const later = fakeTime(START + DELIVERY_LEASE_MS, "b");
  const b = deliveryPublisher({ store, destination: logged("b"), ...later });
  const request = world().request();
  let bAnswer;
  store.behave.get = async (key, real) => {
    const got = real();
    if (bAnswer === undefined) {
      bAnswer = "started";
      bAnswer = await b.deliver(request);
    }
    return got;
  };
  const aAnswer = await a.deliver(request);
  assert.equal(bAnswer.status, "delivered");
  assert.deepEqual(aAnswer, { status: "in-progress" });
  assert.deepEqual(own.a, [], "the loser makes no destination call");
  assert.equal(own.b.filter((c) => c === "create").length, 2);
  assert.equal(dest.log.filter((c) => c.startsWith("create")).length, 2);
  for (const part of BOTH) assert.equal(dest.at(bAnswer.receipt.delivery, part).length, 1);
  const cp = store.only();
  assert.equal(cp.attempts.length, 1);
  assert.equal(cp.attempts[0].left, "verified");
  assert.equal(cp.state, "verified");
});

test("two racing requests: at each part's intent, an expired lease is taken over and the loser stops", async () => {
  for (const part of BOTH) {
    const store = fakeStore();
    const dest = fakeDestination();
    const a = deliveryPublisher({ store, destination: dest.adapter, ...fakeTime(START, "a") });
    const later = fakeTime(START + DELIVERY_LEASE_MS, "b");
    const b = deliveryPublisher({ store, destination: dest.adapter, ...later });
    const request = world().request();
    let bAnswer;
    let aCallsAfter;
    store.behave.put = async (key, value, expect, real) => {
      const intent = value.parts.find((p) => p.part === part).status === "intended";
      if (bAnswer === undefined && value.holder === "a-1" && intent) {
        bAnswer = "started";
        bAnswer = await b.deliver(request);
        aCallsAfter = dest.log.length;
      }
      return real();
    };
    const aAnswer = await a.deliver(request);
    assert.equal(bAnswer.status, "delivered", part);
    assert.deepEqual(aAnswer, { status: "in-progress" }, part);
    assert.equal(dest.log.length, aCallsAfter, `${part}: no further effect from the loser`);
    for (const p of BOTH) assert.equal(dest.at(bAnswer.receipt.delivery, p).length, 1, part);
    assert.equal(dest.log.filter((c) => c.startsWith("create")).length, 2, part);
    const cp = store.only();
    assert.deepEqual(
      cp.attempts.map((x) => x.number),
      [1, 2],
    );
  }
});

test("a partial delivery with execution confirmed and report absent creates only report", async () => {
  const w = world();
  w.dest.behave.create = onceWhen(forPart("report"), () => ({ outcome: "refused" }));
  await w.deliver();
  w.reset();
  assert.deepEqual(statuses(w.cp()), ["execution:confirmed", "report:planned"]);
  assertDelivered(await w.deliver(), w);
  assert.deepEqual(w.calls().dest, [...RECON, ...CREATE("report"), "check"]);
});

test("a delivery counts only once read back, even when every create answered created", async () => {
  const w = world();
  w.dest.behave.probe = (args, real) =>
    w.dest.log.at(-3) === `create:${args.part}` ? { found: "none" } : real(args);
  assert.deepEqual(await w.deliver(), { status: "pending", reason: "write-unconfirmed" });
  assert.notEqual(w.cp().state, "verified");
  w.reset();
  const answer = await w.deliver();
  assertDelivered(answer, w);
  assert.deepEqual(w.calls().dest, [...RECON, ...CREATE("report"), "check"]);
  assert.equal(answer.receipt.destination, w.dest.id, "the id from this request's own check");
});

const EXEC = executionOf(MEDIUM);
const INVALID_REQUESTS = {
  "not an object": () => null,
  "an unknown key": (r) => ({ ...r, extra: 1 }),
  "no execution": ({ execution, ...r }) => r,
  "an execution key with a space": (r) => ({ ...r, execution: { ...EXEC, execution: "a b" } }),
  "an execution key that is too long": (r) => ({
    ...r,
    execution: { ...EXEC, execution: "a".repeat(129) },
  }),
  "a fractional source": (r) => ({ ...r, execution: { ...EXEC, source: 1.5 } }),
  "a source of zero": (r) => ({ ...r, execution: { ...EXEC, source: 0 } }),
  "a base in full mode": (r) => ({ ...r, execution: { ...EXEC, base: "2".repeat(40) } }),
  "an attempt number": (r) => ({ ...r, execution: { ...EXEC, attempt: 2 } }),
  "a destination of zero": (r) => ({ ...r, destination: 0 }),
  "a destination as a string": (r) => ({ ...r, destination: "9001" }),
  "no parts": (r) => ({ ...r, parts: [] }),
  "two execution parts": (r) => ({ ...r, parts: ["execution", "execution"] }),
  "two report parts": (r) => ({ ...r, parts: ["execution", "report", "report"] }),
  "only report": (r) => ({ ...r, parts: ["report"] }),
  "another part name": (r) => ({ ...r, parts: ["execution", "summary"] }),
  "another cause": (r) => ({ ...r, cause: "retry" }),
  "a payload with no report": (r) => {
    const { report, ...subject } = MEDIUM;
    return { ...r, subject };
  },
  "a payload with an unknown key": (r) => ({ ...r, subject: { ...MEDIUM, trusted: true } }),
  "a payload whose run did not complete": (r) => ({
    ...r,
    subject: { ...MEDIUM, envelope: STOPPED.envelope },
  }),
  "a payload whose report contradicts its mode": (r) => ({
    ...r,
    subject: {
      ...MEDIUM,
      report: { ...MEDIUM.report, header: { ...MEDIUM.report.header, mode: "pr" } },
    },
  }),
  "an incomplete-run subject for a completed run": (r) => ({
    ...r,
    subject: { ...STOPPED, envelope: MEDIUM.envelope },
  }),
  "an incomplete-run subject with another reason": (r) => ({
    ...r,
    execution: executionOf(STOPPED),
    subject: { ...STOPPED, refusal: { part: "run", reason: "input-mismatch" } },
  }),
};

test("inputs: each malformed request is refused input-invalid, with no call", async () => {
  for (const [name, make] of Object.entries(INVALID_REQUESTS)) {
    const w = world();
    const answer = noted(await w.pub.deliver(make(w.request())), w);
    assert.deepEqual(answer, { status: "refused", reason: "input-invalid" }, name);
    assert.deepEqual(w.calls(), { dest: [], store: [] }, name);
  }
  const w = world();
  for (const id of [undefined, "abc", "F".repeat(64), 7]) {
    assert.deepEqual(noted(await w.pub.cancel(id), w), {
      status: "refused",
      reason: "input-invalid",
    });
  }
  assert.deepEqual(w.calls(), { dest: [], store: [] });
});

test("inputs: a subject whose envelope differs from the execution identity is refused execution-mismatch", async () => {
  const PR = SUBJECT["pr-introduced"];
  const pr = executionOf(PR);
  for (const [name, subject, execution] of [
    ["source.id", MEDIUM, { ...EXEC, source: 4243 }],
    ["mode", MEDIUM, { ...pr }],
    ["head", MEDIUM, { ...EXEC, head: "3".repeat(40) }],
    ["base", PR, { ...pr, base: "3".repeat(40) }],
    ["stopped head", STOPPED, { ...executionOf(STOPPED), head: "3".repeat(40) }],
  ]) {
    const w = world({ subject });
    const answer = noted(await w.pub.deliver({ ...w.request(), execution }), w);
    assert.deepEqual(answer, { status: "refused", reason: "execution-mismatch" }, name);
    assert.deepEqual(w.calls(), { dest: [], store: [] }, name);
  }
});

test("inputs: an incomplete-run subject with a report part is refused parts-mismatch", async () => {
  const w = world({ subject: STOPPED });
  assert.deepEqual(await w.deliver(), { status: "refused", reason: "parts-mismatch" });
  assert.deepEqual(w.calls(), { dest: [], store: [] });
  const ok = world({ subject: STOPPED, parts: ["execution"] });
  const answer = await ok.deliver();
  assert.equal(answer.status, "delivered");
  assert.deepEqual(ok.calls().dest, ["probe:execution", ...CREATE("execution"), "check"]);
});

test("inputs: another version of the execution identity, the subject or the checkpoint is refused", async () => {
  for (const version of [0, 2, "1", null]) {
    const w = world();
    assert.deepEqual(
      await w.deliver({ execution: { ...EXEC, version } }),
      { status: "refused", reason: "version-unsupported" },
      String(version),
    );
    assert.deepEqual(
      await w.deliver({ subject: { ...MEDIUM, version } }),
      { status: "refused", reason: "version-unsupported" },
      String(version),
    );
    await SETUP.verified(w);
    w.store.data.set(checkpointKey(w.delivery), { ...w.cp(), version });
    const before = w.bytes();
    assert.deepEqual(await w.deliver(), { status: "refused", reason: "version-unsupported" });
    assert.deepEqual(await w.cancel(), { status: "refused", reason: "version-unsupported" });
    assert.deepEqual(w.calls(), { dest: [], store: ["get", "get"] });
    assert.equal(w.bytes(), before);
  }
});

test("the stored checkpoint: a damaged one is refused checkpoint-damaged and never repaired", async () => {
  const DAMAGE = {
    "not an object": () => "checkpoint",
    "an unknown key": (cp) => ({ ...cp, extra: 1 }),
    "another delivery": (cp) => ({ ...cp, delivery: "f".repeat(64) }),
    "another destination": (cp) => ({ ...cp, destination: DESTINATION + 1 }),
    "a fractional revision": (cp) => ({ ...cp, revision: 1.5 }),
    "an unknown state": (cp) => ({ ...cp, state: "delivered" }),
    "verified with no receipt": ({ receipt, ...cp }) => cp,
    "verified with a planned part": (cp) => ({
      ...cp,
      parts: [cp.parts[0], { part: "report", status: "planned" }],
    }),
    "verified with a holder": (cp) => ({ ...cp, holder: "h", lease: 1 }),
    "a receipt for another delivery": (cp) => ({
      ...cp,
      receipt: { ...cp.receipt, delivery: "f".repeat(64) },
    }),
    "a holder with no lease": (cp) => ({
      ...cp,
      state: "suspended",
      receipt: undefined,
      holder: "h",
    }),
    "attempts out of order": (cp) => ({ ...cp, attempts: [{ ...cp.attempts[0], number: 2 }] }),
    "no attempts": (cp) => ({ ...cp, attempts: [] }),
    "another execution under the same key": (cp) => ({
      ...cp,
      execution: { ...cp.execution, execution: "run-2" },
      receipt: { ...cp.receipt, execution: { ...cp.execution, execution: "run-2" } },
    }),
    "a reserved checkpoint with a confirmed part": ({ receipt, ...cp }) => ({
      ...cp,
      state: "reserved",
    }),
    "a writing checkpoint with every part planned": ({ receipt, ...cp }) => ({
      ...cp,
      state: "writing",
      parts: cp.parts.map(({ part }) => ({ part, status: "planned" })),
    }),
  };
  for (const [name, damage] of Object.entries(DAMAGE)) {
    const w = world();
    await SETUP.verified(w);
    const damaged = JSON.parse(JSON.stringify(damage(w.cp()) ?? null));
    w.store.data.set(checkpointKey(w.delivery), damaged);
    const before = w.bytes();
    assert.deepEqual(await w.deliver(), { status: "refused", reason: "checkpoint-damaged" }, name);
    assert.deepEqual(await w.cancel(), { status: "refused", reason: "checkpoint-damaged" }, name);
    assert.deepEqual(w.calls(), { dest: [], store: ["get", "get"] }, name);
    assert.equal(w.bytes(), before, name);
  }
});

test("the same execution identity, destination and clock give byte-identical results for full-clean and full-medium", async () => {
  const said = [];
  for (const subject of [CLEAN, MEDIUM]) {
    const w = world({ subject });
    const answers = [await w.deliver(), await w.deliver(), await w.cancel()];
    said.push(answers.map((a) => serialise(a).toString()));
    assert.equal(answers[0].status, "delivered");
  }
  assert.deepEqual(said[0], said[1]);
});

test("every reason has a test", () => {
  assert.deepEqual([...REASONS].sort(), [
    "cancel-after-write",
    "checkpoint-damaged",
    "content-incompatible",
    "destination-changed",
    "destination-unreadable",
    "digest-mismatch",
    "execution-mismatch",
    "input-invalid",
    "ownership-uncertain",
    "parts-mismatch",
    "record-missing",
    "store-unavailable",
    "suspended",
    "version-unsupported",
    "write-refused",
    "write-unconfirmed",
  ]);
});
