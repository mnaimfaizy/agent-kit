// Execution authority, row by row: each row of the order of checks, and each
// condition within a row, gives its decision, reason and two facts; the first
// failure wins, the two facts stay apart, and the production export never
// reaches `progress`. Unit: it starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createExecutionAuthority,
  executionAuthority,
} from "../cli/src/factory/security/attribution.mjs";
import { RELEASE_REASONS } from "../cli/src/factory/sweep/markers.mjs";
import { deliveryIdentity } from "../cli/src/security/audit-delivery.mjs";
import {
  AT,
  BASE,
  CARRY,
  CONFIRMED,
  CREATED,
  DESTINATION,
  EXPIRES,
  HEAD,
  IMPLEMENTATION,
  ISSUE,
  KEY,
  NEW_HEAD,
  NONCE,
  OTHER_HEAD,
  OTHER_ID,
  OTHER_IMPLEMENTATION,
  OTHER_KEY,
  OTHER_NONCE,
  PLANTED,
  RESULT_KEYS,
  SOURCE,
  carried,
  identity,
  item,
  receipt,
  status,
  valid,
} from "./execution-authority-fixtures.mjs";

const shownBoth = createExecutionAuthority({ shown: ["workflow", "orchestrate"] });
const PROFILES = ["workflow", "orchestrate"];

const expect = (decision, reason, authority, delivery) => ({
  decision,
  reason,
  authority,
  delivery,
});
const PROGRESS = expect("progress", null, "attributed", "confirmed");
const INVALID = expect("refuse", "input-invalid", "unattributed", "unconfirmed");
// A row in one column only leaves the other fact as the valid input has it.
const aOnly = (decision, reason) => expect(decision, reason, "unattributed", "confirmed");
const dOnly = (decision, reason) => expect(decision, reason, "attributed", "unconfirmed");
const both = (decision, reason) => expect(decision, reason, "unattributed", "unconfirmed");

function check(evaluate, input, want, label) {
  const got = evaluate(input);
  assert.deepEqual(Object.keys(got), RESULT_KEYS, label);
  assert.equal(got.version, 1, label);
  assert.deepEqual({ ...got, version: undefined }, { ...want, version: undefined }, label);
  assert.ok(Object.isFrozen(got), label);
  const text = JSON.stringify(got);
  for (const planted of PLANTED) assert.ok(!text.includes(planted), `${label}: ${planted}`);
  // Through the production export nothing is attributed or progresses.
  const production = executionAuthority(input);
  assert.notEqual(production.decision, "progress", label);
  assert.notEqual(production.authority, "attributed", label);
  return got;
}

// Each case: a label, an input builder from a profile, and the expected result.
const set = (fn) => (profile) => {
  const input = valid(profile);
  fn(input, profile);
  return input;
};
const fromCarry = (fn) => (profile) => {
  const input = carried(profile);
  fn(input, profile);
  return input;
};
const runItem = (input) => input.execution[1];

const CASES = [
  ["the fully valid input", valid, PROGRESS],
  ["a valid carry-over", carried, PROGRESS],

  // Row 2
  ...[
    "task",
    "revision",
    "implementation",
    "claim",
    "execution",
    "attempt",
    "delivery",
    "carry",
  ].map((key) => [`${key} absent`, set((i) => delete i[key]), INVALID]),
  ["task with an unknown key", set((i) => (i.task.extra = 1)), INVALID],
  ["task.issue zero", set((i) => (i.task.issue = 0)), INVALID],
  ["task.source a string", set((i) => (i.task.source = String(SOURCE))), INVALID],
  ["revision pr without base", set((i) => delete i.revision.base), INVALID],
  ["revision full with base", set((i) => (i.revision.mode = "full")), INVALID],
  ["revision.head upper case", set((i) => (i.revision.head = HEAD.toUpperCase())), INVALID],
  ["implementation not a key", set((i) => (i.implementation = "-x")), INVALID],
  ["implementation null", set((i) => (i.implementation = null)), INVALID],
  ["claim without voided", set((i) => delete i.claim.voided), INVALID],
  ["claim with an unknown key", set((i) => (i.claim.run = "1")), INVALID],
  ["claim.released not a plain value", set((i) => (i.claim.released = "done now")), INVALID],
  ["claim.created a date string", set((i) => (i.claim.created = "2026-01-01")), INVALID],
  ["execution an object", set((i) => (i.execution = {})), INVALID],
  ["two statuses", set((i) => i.execution.push(status())), INVALID],
  ["an item without at", set((i) => delete runItem(i).at), INVALID],
  ["an item with an unknown key", set((i) => (runItem(i).job = "x")), INVALID],
  ["an item of another kind", set((i) => (runItem(i).kind = "label")), INVALID],
  ["an item in pr mode without base", set((i) => delete runItem(i).base), INVALID],
  ["a status with a source", set((i) => (i.execution[0].source = SOURCE)), INVALID],
  ["attempt.newest zero", set((i) => (i.attempt.newest = 0)), INVALID],
  ["attempt.newest a fraction", set((i) => (i.attempt.newest = 1.5)), INVALID],
  ["a receipt with an unknown key", set((i) => (i.delivery.digest = "x")), INVALID],
  ["a receipt of version 2", set((i) => (i.delivery.version = 2)), INVALID],
  ["a receipt destination zero", set((i) => (i.delivery.destination = 0)), INVALID],
  ["a receipt source a fraction", set((i) => (i.delivery.execution.source = 1.5)), INVALID],
  ["a receipt confirmed NaN", set((i) => (i.delivery.confirmed = Number.NaN)), INVALID],
  ["a receipt in full mode with base", set((i) => (i.delivery.execution.mode = "full")), INVALID],
  ["carry without resolved", fromCarry((i) => delete i.carry.resolved), INVALID],
  ["carry.to eight characters", fromCarry((i) => (i.carry.to = NEW_HEAD.slice(0, 8))), INVALID],
  ["carry.descends a string", fromCarry((i) => (i.carry.descends = "true")), INVALID],

  // Row 3
  [
    "claim.claim another nonce",
    set((i) => (i.claim.claim = OTHER_NONCE)),
    both("refuse", "claim-mismatch"),
  ],
  ["claim.stage build", set((i) => (i.claim.stage = "build")), aOnly("refuse", "claim-mismatch")],
  [
    "claim.issue another issue",
    set((i) => (i.claim.issue = OTHER_ID)),
    aOnly("refuse", "claim-mismatch"),
  ],
  [
    "claim.engine the other profile",
    set((i, p) => (i.claim.engine = p === "workflow" ? "orchestrate" : "workflow")),
    aOnly("refuse", "claim-mismatch"),
  ],
  // Row 4
  ["a void Claim", set((i) => (i.claim.voided = true)), aOnly("refuse", "claim-void")],
  // Row 5
  [
    "a Claim released deferred",
    set((i) => (i.claim.released = "deferred")),
    aOnly("hold", "disagreement"),
  ],
  // Row 6
  ...RELEASE_REASONS.filter((r) => r !== "done" && r !== "deferred").map((reason) => [
    `a Claim released ${reason}`,
    set((i) => (i.claim.released = reason)),
    aOnly("refuse", "claim-not-completed"),
  ]),
  [
    "a Claim released for an unlisted reason",
    set((i) => (i.claim.released = "other")),
    aOnly("refuse", "claim-not-completed"),
  ],
  ["a Claim released done", set((i) => (i.claim.released = "done")), PROGRESS],
  // Row 7
  [
    "a changed head with no carry",
    set((i) => (i.applicability.head = NEW_HEAD)),
    both("refuse", "head-changed"),
  ],
  // Row 8
  [
    "a seven-character carry.to",
    fromCarry((i) => (i.carry.to = NEW_HEAD.slice(0, 7))),
    both("refuse", "suffix-only"),
  ],
  [
    "a seven-character carry.recorded",
    fromCarry((i) => (i.carry.recorded = HEAD.slice(0, 7))),
    both("refuse", "suffix-only"),
  ],
  [
    "a seven-character carry.carried",
    fromCarry((i) => (i.carry.carried = HEAD.slice(0, 7))),
    both("refuse", "suffix-only"),
  ],
  // Row 9
  [
    "carry.recorded not revision.head",
    fromCarry((i) => (i.carry.recorded = OTHER_HEAD)),
    both("hold", "reader-disagreement"),
  ],
  // Row 10
  [
    "carry.to not applicability.head",
    fromCarry((i) => (i.carry.to = OTHER_HEAD)),
    both("refuse", "carry-unsupported"),
  ],
  [
    "carry.to is revision.head",
    set((i) => (i.carry = { ...CARRY, to: HEAD })),
    both("refuse", "carry-unsupported"),
  ],
  [
    "a chain of updates",
    fromCarry((i) => (i.carry.carried = OTHER_HEAD)),
    both("refuse", "carry-unsupported"),
  ],
  [
    "a carry that does not descend",
    fromCarry((i) => (i.carry.descends = false)),
    both("refuse", "carry-unsupported"),
  ],
  [
    "a carry that overlaps",
    fromCarry((i) => (i.carry.overlap = true)),
    both("refuse", "carry-unsupported"),
  ],
  [
    "a carry with resolved notes",
    fromCarry((i) => (i.carry.resolved = true)),
    both("refuse", "carry-unsupported"),
  ],
  // Row 11
  ["no evidence item", set((i) => (i.execution = [])), both("hold", "execution-missing")],
  [
    "only an older attempt",
    set((i) => ((i.execution = [item(i.applicability.profile)]), (i.attempt.newest = 2))),
    both("hold", "execution-missing"),
  ],
  // Row 12
  ["a status alone", set((i) => (i.execution = [status()])), both("refuse", "status-only")],
  [
    "an older attempt and the status",
    set((i) => (i.attempt.newest = 2)),
    both("refuse", "status-only"),
  ],
  // Row 13
  [
    "an item naming another Claim",
    set((i) => (runItem(i).claim = OTHER_NONCE)),
    both("refuse", "stale-execution"),
  ],
  [
    "one of two items naming another Claim",
    set((i, p) => i.execution.push(item(p, { claim: OTHER_NONCE }))),
    both("refuse", "stale-execution"),
  ],
  // Row 14
  [
    "a status naming another Claim",
    set((i) => (i.execution[0] = status(OTHER_NONCE))),
    aOnly("hold", "disagreement"),
  ],
  [
    "a status naming none",
    set((i) => (i.execution[0] = status(null))),
    aOnly("hold", "disagreement"),
  ],
  ["no status", set((i) => i.execution.shift()), aOnly("hold", "disagreement")],
  // Row 15
  [
    "an item ended before the Claim",
    set((i) => (runItem(i).at = CREATED - 1)),
    aOnly("refuse", "stale-execution"),
  ],
  [
    "an item ended after expiry",
    set((i) => (runItem(i).at = EXPIRES + 1)),
    aOnly("refuse", "stale-execution"),
  ],
  ["an item ended at creation", set((i) => (runItem(i).at = CREATED)), PROGRESS],
  ["an item ended at expiry", set((i) => (runItem(i).at = EXPIRES)), PROGRESS],
  // Row 16
  [
    "an item on another head",
    set((i) => (runItem(i).head = OTHER_HEAD)),
    both("refuse", "execution-mismatch"),
  ],
  [
    "an item of another source",
    set((i) => (runItem(i).source = OTHER_ID)),
    both("refuse", "execution-mismatch"),
  ],
  [
    "an item in full mode",
    set((i) => {
      runItem(i).mode = "full";
      delete runItem(i).base;
    }),
    both("refuse", "execution-mismatch"),
  ],
  [
    "an item on another base",
    set((i) => (runItem(i).base = OTHER_HEAD)),
    both("refuse", "execution-mismatch"),
  ],
  // Row 17
  [
    "an item of another implementation",
    set((i) => (runItem(i).implementation = OTHER_IMPLEMENTATION)),
    aOnly("refuse", "execution-mismatch"),
  ],
  [
    "an item of the other profile's kind",
    set((i, p) => (runItem(i).kind = p === "workflow" ? "host" : "platform")),
    aOnly("refuse", "execution-mismatch"),
  ],
  // Row 18
  [
    "an incomplete item",
    set((i) => (runItem(i).completed = false)),
    aOnly("refuse", "not-completed"),
  ],
  // Row 19
  [
    "two items with different keys",
    set((i, p) => i.execution.push(item(p, { key: OTHER_KEY }))),
    both("hold", "disagreement"),
  ],
  // Row 20
  [
    "two items of different attempts",
    set((i, p) => i.execution.push(item(p, { attempt: 2 }))),
    aOnly("hold", "disagreement"),
  ],
  [
    "two items ending at different times",
    set((i, p) => i.execution.push(item(p, { at: AT + 1 }))),
    aOnly("hold", "disagreement"),
  ],
  [
    "an item above the newest attempt",
    set((i) => (runItem(i).attempt = 2)),
    aOnly("hold", "disagreement"),
  ],
  ["two equal items", set((i, p) => i.execution.push(item(p))), PROGRESS],
  // Row 21
  [
    "a receipt for another key",
    set((i) => (i.delivery = receipt({ execution: identity({ key: OTHER_KEY }) }))),
    dOnly("refuse", "foreign-receipt"),
  ],
  [
    "a receipt for another source",
    set((i) => (i.delivery = receipt({ execution: identity({ source: OTHER_ID }) }))),
    dOnly("refuse", "foreign-receipt"),
  ],
  [
    "a receipt for another head",
    set((i) => (i.delivery = receipt({ execution: identity({ head: OTHER_HEAD }) }))),
    dOnly("refuse", "foreign-receipt"),
  ],
  [
    "a receipt for another base",
    set((i) => (i.delivery = receipt({ execution: identity({ base: OTHER_HEAD }) }))),
    dOnly("refuse", "foreign-receipt"),
  ],
  [
    "a receipt in full mode",
    set((i) => (i.delivery = receipt({ execution: identity({ mode: "full" }) }))),
    dOnly("refuse", "foreign-receipt"),
  ],
  [
    "a receipt for another destination",
    set((i) => (i.delivery = receipt({ destination: OTHER_ID }))),
    dOnly("refuse", "foreign-receipt"),
  ],
  [
    "a receipt whose delivery identity is not its own",
    set((i) => (i.delivery = receipt({ delivery: "0".repeat(64) }))),
    dOnly("refuse", "foreign-receipt"),
  ],
  [
    "a receipt naming another execution under this one's delivery identity",
    set(
      (i) =>
        (i.delivery = receipt({
          execution: identity({ key: OTHER_KEY }),
          delivery: deliveryIdentity(identity(), DESTINATION),
        })),
    ),
    dOnly("refuse", "foreign-receipt"),
  ],
  [
    "a receipt naming another destination under this one's delivery identity",
    set(
      (i) =>
        (i.delivery = receipt({
          destination: OTHER_ID,
          delivery: deliveryIdentity(identity(), DESTINATION),
        })),
    ),
    dOnly("refuse", "foreign-receipt"),
  ],
  [
    "a full-mode audit with its own receipt",
    set((i, p) => {
      i.revision = { mode: "full", head: HEAD };
      i.execution = [status(), item(p, { mode: "full", base: undefined })];
      delete i.execution[1].base;
      i.delivery = receipt({ execution: identity({ mode: "full" }) });
    }),
    PROGRESS,
  ],
  [
    "a receipt for the new head of a carry",
    fromCarry((i) => (i.delivery = receipt({ execution: identity({ head: NEW_HEAD }) }))),
    dOnly("refuse", "foreign-receipt"),
  ],
  // Row 22
  [
    "a carry with no recorded delivery",
    fromCarry((i) => (i.carry.delivered = null)),
    dOnly("refuse", "carry-unsupported"),
  ],
  [
    "a carry recording another Claim's delivery",
    fromCarry((i) => (i.carry.delivered = OTHER_NONCE)),
    dOnly("refuse", "carry-unsupported"),
  ],
  // Row 23
  ["no receipt", set((i) => (i.delivery = null)), dOnly("hold", "delivery-unconfirmed")],

  // First failure wins.
  [
    "a void Claim with a changed head",
    set((i) => ((i.claim.voided = true), (i.applicability.head = NEW_HEAD))),
    both("refuse", "claim-void"),
  ],
  // Independence of the two facts.
  [
    "a void Claim with a matching receipt",
    set((i) => (i.claim.voided = true)),
    aOnly("refuse", "claim-void"),
  ],
  [
    "an item past expiry with a matching receipt",
    set((i) => (runItem(i).at = EXPIRES + 60000)),
    aOnly("refuse", "stale-execution"),
  ],
  [
    "an item of another implementation with a matching receipt",
    set((i) => (runItem(i).implementation = OTHER_IMPLEMENTATION)),
    aOnly("refuse", "execution-mismatch"),
  ],
  // Attempts.
  [
    "attempts 1 and 2, both valid, with 2 the newest",
    set((i, p) => {
      i.execution.push(item(p, { attempt: 2 }));
      i.attempt.newest = 2;
    }),
    PROGRESS,
  ],
  [
    "an older attempt that would disqualify is left out",
    set((i, p) => {
      i.execution = [
        status(),
        item(p, { completed: false, key: OTHER_KEY }),
        item(p, { attempt: 2 }),
      ];
      i.attempt.newest = 2;
    }),
    PROGRESS,
  ],
];

for (const profile of PROFILES) {
  test(`${profile}: each row and condition gives its decision, reason and facts`, () => {
    for (const [label, build, want] of CASES) check(shownBoth, build(profile), want, label);
  });
}

// `count` objects nested in one another; the outermost is the input's `task`.
function chain(count) {
  let o = { leaf: 1 };
  for (let n = 1; n < count; n++) o = { x: o };
  return o;
}
const privateWith = (task) => ({ applicability: { delivery: "private" }, task });

test("the result does not depend on the caller's stack", () => {
  const under = (frames, fn) => (frames === 0 ? fn() : under(frames - 1, fn));
  for (const input of [privateWith(chain(63)), privateWith(chain(64)), valid()]) {
    const top = shownBoth(input);
    assert.deepEqual(
      under(3000, () => shownBoth(input)),
      top,
    );
  }
});

test("rows 1 and 24, and Private delivery", () => {
  const withGetter = valid();
  Object.defineProperty(withGetter.execution[1], "at", { get: () => AT, enumerable: true });
  const withSymbol = valid();
  withSymbol.claim[Symbol("s")] = 1;
  const hidden = valid();
  delete hidden.task.issue;
  Object.defineProperty(hidden.task, "issue", { value: ISSUE, enumerable: false });
  class Task {
    constructor() {
      this.issue = ISSUE;
      this.source = SOURCE;
    }
  }
  const classy = valid();
  classy.task = new Task();
  const proxied = valid();
  proxied.revision = new Proxy(proxied.revision, {});
  const sparse = valid();
  sparse.execution = [status(), , item("workflow")]; // eslint-disable-line no-sparse-arrays
  const cyclic = valid();
  cyclic.claim.self = cyclic.claim;
  const throwing = valid();
  throwing.revision = new Proxy(
    {},
    {
      ownKeys: () => {
        throw new Error(HEAD);
      },
    },
  );
  const revoked = valid();
  const r = Proxy.revocable({}, {});
  r.revoke();
  revoked.attempt = r.proxy;
  const dated = valid();
  dated.delivery.confirmed = new Date(CONFIRMED);
  const fn = valid();
  fn.implementation = () => IMPLEMENTATION;
  const deep = valid();
  let nested = {};
  for (let n = 0; n < 20000; n++) nested = { x: nested };
  deep.task.deep = nested;
  const arrayKey = valid();
  arrayKey.execution.extra = 1;

  const app = (fn2) => {
    const input = valid();
    fn2(input.applicability);
    return input;
  };
  const invalid = {
    "an accessor deep in an item": withGetter,
    "a symbol key": withSymbol,
    "a non-enumerable key": hidden,
    "another prototype": classy,
    "a proxy": proxied,
    "a sparse list": sparse,
    "a cycle": cyclic,
    "an error while copying": throwing,
    "a revoked proxy": revoked,
    "a Date": dated,
    "a function": fn,
    "deep nesting": deep,
    "a list with a named key": arrayKey,
    "an unknown top-level key": { ...valid(), extra: 1 },
    "applicability absent": (() => {
      const i = valid();
      delete i.applicability;
      return i;
    })(),
    "applicability null": { ...valid(), applicability: null },
    "applicability a string": { ...valid(), applicability: "confidential" },
    "applicability with an unknown key": app((a) => (a.extra = 1)),
    "applicability without claim": app((a) => delete a.claim),
    "applicability profile cli": app((a) => (a.profile = "cli")),
    "applicability destination a string": app((a) => (a.destination = String(DESTINATION))),
    "applicability destination zero": app((a) => (a.destination = 0)),
    "applicability head seven characters": app((a) => (a.head = HEAD.slice(0, 7))),
    "applicability claim empty": app((a) => (a.claim = "")),
    "applicability delivery public": app((a) => (a.delivery = "public")),
    "private with another key": { applicability: { delivery: "private", profile: "workflow" } },
    "private with an unknown top-level key": { applicability: { delivery: "private" }, extra: 1 },
    "private with a function": { applicability: { delivery: "private" }, task: () => ISSUE },
    "private with a cycle": (() => {
      const task = {};
      task.me = task;
      return { applicability: { delivery: "private" }, task };
    })(),
    "private with an object 65 levels deep": privateWith(chain(64)),
    "private with a shared branch reached again past 64 levels": (() => {
      const shared = chain(60);
      return privateWith({ near: shared, far: { a: { b: { c: shared } } } });
    })(),
    "private with an accessor": (() => {
      const i = { applicability: { delivery: "private" }, task: {} };
      Object.defineProperty(i.task, "issue", { get: () => 1, enumerable: true });
      return i;
    })(),
    null: null,
    undefined,
    "a list": [valid()],
    "a string": "{}",
    "an empty object": {},
  };
  for (const [label, input] of Object.entries(invalid)) {
    check(shownBoth, input, INVALID, label);
    check(executionAuthority, input, INVALID, `production: ${label}`);
  }

  const NOT_IN_FORCE = expect("not-in-force", null, "creator", "not-required");
  const privately = [
    { applicability: { delivery: "private" } },
    { ...valid(), applicability: { delivery: "private" } },
    {
      applicability: { delivery: "private" },
      task: "x",
      claim: null,
      execution: 5,
      delivery: { a: 1 },
    },
    { applicability: Object.freeze({ delivery: "private" }) },
    { applicability: Object.assign(Object.create(null), { delivery: "private" }) },
    privateWith(chain(63)),
    (() => {
      const shared = chain(59);
      return privateWith({ near: shared, far: { a: { b: { c: shared } } } });
    })(),
  ];
  for (const input of privately) {
    check(shownBoth, input, NOT_IN_FORCE, "private");
    check(executionAuthority, input, NOT_IN_FORCE, "production private");
  }

  const unshown = aOnly("hold", "attribution-unshown");
  for (const profile of PROFILES) {
    check(executionAuthority, valid(profile), unshown, `production ${profile}`);
    check(executionAuthority, carried(profile), unshown, `production carried ${profile}`);
    const other = profile === "workflow" ? "orchestrate" : "workflow";
    check(
      createExecutionAuthority({ shown: [other] }),
      valid(profile),
      unshown,
      `only ${other} shown`,
    );
    check(createExecutionAuthority({ shown: [] }), valid(profile), unshown, "none shown");
  }
});

test("the production export never gives progress or attribution for any case here", () => {
  for (const profile of PROFILES) {
    for (const [label, build] of CASES) {
      const got = executionAuthority(build(profile));
      assert.notEqual(got.decision, "progress", label);
      assert.notEqual(got.authority, "attributed", label);
    }
  }
});

test("the test-only factory throws on anything but a list of profiles, naming no value", () => {
  const getter = [];
  Object.defineProperty(getter, "0", { get: () => "workflow", enumerable: true });
  for (const shown of [
    undefined,
    null,
    "workflow",
    ["cli"],
    [1],
    [null],
    { 0: "workflow" },
    getter,
    [HEAD],
  ]) {
    assert.throws(
      () => createExecutionAuthority({ shown }),
      (e) => e instanceof TypeError && !e.message.includes(HEAD) && !e.message.includes("cli"),
    );
  }
  assert.throws(() => createExecutionAuthority(), TypeError);
  assert.equal(typeof createExecutionAuthority({ shown: ["workflow", "workflow"] }), "function");
});

test("a deep copy gives the same result, and the input is never changed", () => {
  for (const profile of PROFILES) {
    for (const [label, build] of CASES) {
      const input = build(profile);
      const before = structuredClone(input);
      const first = shownBoth(input);
      assert.deepEqual(shownBoth(structuredClone(input)), first, label);
      assert.deepEqual(input, before, label);
    }
  }
  const frozen = valid();
  for (const v of [frozen, ...Object.values(frozen)])
    if (v && typeof v === "object") Object.freeze(v);
  assert.deepEqual(shownBoth(frozen), { version: 1, ...PROGRESS });
});

test("a status on the item's own attempt, and the fixture values, are what the rows assume", () => {
  // Guards the fixtures, so a case above fails for its own row and no other.
  const input = valid();
  assert.equal(input.revision.base, BASE);
  assert.equal(input.delivery.destination, DESTINATION);
  assert.equal(input.execution[1].key, KEY);
  assert.equal(input.implementation, IMPLEMENTATION);
  assert.equal(input.applicability.claim, NONCE);
  assert.ok(CREATED < AT && AT < EXPIRES);
});
