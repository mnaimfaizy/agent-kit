// Execution authority, generated: every key of a fully valid input, alone and
// in pairs, set to another valid value, left out, null, a wrong type, and
// each row's failing value. The expected result is worked out here from the
// issue's table, by a reference written apart from the module, and each
// result is mapped through the security outcome for all six Executions.
// Unit: it starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createExecutionAuthority,
  executionAuthority,
} from "../cli/src/factory/security/attribution.mjs";
import { EXECUTIONS, securityOutcome } from "../cli/src/factory/security/outcome.mjs";
import { deliveryIdentity } from "../cli/src/security/audit-delivery.mjs";
import {
  AT,
  CARRY,
  CREATED,
  EXPIRES,
  HEAD,
  KIND,
  NEW_HEAD,
  OTHER_HEAD,
  OTHER_ID,
  OTHER_IMPLEMENTATION,
  OTHER_KEY,
  OTHER_NONCE,
  PLANTED,
  carried,
  identity,
  item,
  receipt,
  status,
  valid,
} from "./execution-authority-fixtures.mjs";

const BOTH = ["workflow", "orchestrate"];
const shownBoth = createExecutionAuthority({ shown: BOTH });

// The issue's table: row, columns A and D, decision, reason.
const SPEC = {
  1: ["AD", "refuse", "input-invalid"],
  2: ["AD", "refuse", "input-invalid"],
  3: ["A", "refuse", "claim-mismatch"],
  4: ["A", "refuse", "claim-void"],
  5: ["A", "hold", "disagreement"],
  6: ["A", "refuse", "claim-not-completed"],
  7: ["AD", "refuse", "head-changed"],
  8: ["AD", "refuse", "suffix-only"],
  9: ["AD", "hold", "reader-disagreement"],
  10: ["AD", "refuse", "carry-unsupported"],
  11: ["AD", "hold", "execution-missing"],
  12: ["AD", "refuse", "status-only"],
  13: ["AD", "refuse", "stale-execution"],
  14: ["A", "hold", "disagreement"],
  15: ["A", "refuse", "stale-execution"],
  16: ["AD", "refuse", "execution-mismatch"],
  17: ["A", "refuse", "execution-mismatch"],
  18: ["A", "refuse", "not-completed"],
  19: ["AD", "hold", "disagreement"],
  20: ["A", "hold", "disagreement"],
  21: ["D", "refuse", "foreign-receipt"],
  22: ["D", "refuse", "carry-unsupported"],
  23: ["D", "hold", "delivery-unconfirmed"],
  24: ["A", "hold", "attribution-unshown"],
};

function fromRows(rows) {
  const failed = [...rows].sort((a, b) => a - b);
  if (failed.length === 0) {
    return { decision: "progress", reason: null, authority: "attributed", delivery: "confirmed" };
  }
  const [, decision, reason] = SPEC[failed[0]];
  return {
    decision,
    reason,
    authority: failed.some((r) => SPEC[r][0].includes("A")) ? "unattributed" : "attributed",
    delivery: failed.some((r) => SPEC[r][0].includes("D")) ? "unconfirmed" : "confirmed",
  };
}

const sortedJson = (v) =>
  v && typeof v === "object"
    ? `{${Object.keys(v)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${sortedJson(v[k])}`)
        .join(",")}}`
    : JSON.stringify(v);

// The failing rows of a well-formed Confidential input, read from the issue's
// "When" column. A row about items that has none to read fails.
function failingRows(x, shown) {
  const rows = new Set();
  const app = x.applicability;
  const nonce = (n) => n === app.claim && n === x.claim.claim;
  if (
    x.claim.claim !== app.claim ||
    x.claim.stage !== "security" ||
    x.claim.issue !== x.task.issue ||
    x.claim.engine !== app.profile
  ) {
    rows.add(3);
  }
  if (x.claim.voided === true) rows.add(4);
  if (x.claim.released === "deferred") rows.add(5);
  if (x.claim.released !== undefined && x.claim.released !== "done") rows.add(6);
  if (x.carry === null) {
    if (app.head !== x.revision.head) rows.add(7);
  } else {
    const c = x.carry;
    if ([c.to, c.recorded, c.carried].some((h) => typeof h === "string" && h.length === 7))
      rows.add(8);
    if (c.carried === null && c.recorded !== x.revision.head) rows.add(9);
    if (
      c.to !== app.head ||
      c.to === x.revision.head ||
      c.carried !== null ||
      !c.descends ||
      c.overlap ||
      c.resolved
    ) {
      rows.add(10);
    }
    if (!nonce(c.delivered)) rows.add(22);
  }
  const kept = x.execution.filter((i) => i.kind === "status" || i.attempt >= x.attempt.newest);
  const runs = kept.filter((i) => i.kind !== "status");
  const st = kept.find((i) => i.kind === "status");
  if (kept.length === 0) rows.add(11);
  if (runs.length === 0) for (const r of [12, 13, 15, 16, 17, 18, 19, 20]) rows.add(r);
  for (const i of runs) {
    if (!nonce(i.claim)) rows.add(13);
    if (i.at < x.claim.created || i.at > x.claim.expires) rows.add(15);
    if (
      i.head !== x.revision.head ||
      i.source !== x.task.source ||
      i.mode !== x.revision.mode ||
      (i.base ?? null) !== (x.revision.base ?? null)
    ) {
      rows.add(16);
    }
    if (i.implementation !== x.implementation || i.kind !== KIND[app.profile]) rows.add(17);
    if (!i.completed) rows.add(18);
    if (i.attempt > x.attempt.newest) rows.add(20);
  }
  const keys = [...new Set(runs.map((i) => i.key))];
  if (keys.length !== 1) rows.add(19);
  if (runs.length && new Set(runs.map((i) => `${i.attempt}/${i.at}`)).size > 1) rows.add(20);
  if (!st || !nonce(st.claim)) rows.add(14);
  if (x.delivery === null) rows.add(23);
  else if (keys.length !== 1) rows.add(21);
  else {
    const want = identity({
      source: x.task.source,
      mode: x.revision.mode,
      head: x.revision.head,
      base: x.revision.base,
      key: keys[0],
    });
    if (
      sortedJson(x.delivery.execution) !== sortedJson(want) ||
      x.delivery.destination !== app.destination ||
      x.delivery.delivery !== deliveryIdentity(want, app.destination)
    ) {
      rows.add(21);
    }
  }
  if (!shown.includes(app.profile)) rows.add(24);
  return rows;
}

// A variant: a path, the value there (or ABSENT), and what it is. `top`: row 1
// takes it; `form`: row 2 does; `ok`: valid, and keeps progress; `fail(n)`:
// valid in form, and row n is the first it fails.
const ABSENT = Symbol("absent");
const top = { kind: "top" };
const form = { kind: "form" };
const ok = { kind: "ok" };
const fail = (row) => ({ kind: "fail", row });
const PRIVATE = { kind: "private" };

const odd = (path, extra = []) => [
  [path, ABSENT, path.length === 1 && path[0] === "applicability" ? top : form],
  [path, null, path[0] === "applicability" ? top : form],
  [path, path.length === 1 ? 7 : {}, path[0] === "applicability" ? top : form],
  ...extra,
];

function variants(profile, base) {
  const other = profile === "workflow" ? "orchestrate" : "workflow";
  const run = (o) => [status(), item(profile, o)];
  const isCarry = base.carry !== null;
  const carryFrom = (o) => ({ ...CARRY, ...o });
  const list = [
    // Row 1: the applicability and the top level.
    ...odd(["applicability"]),
    [["applicability"], { delivery: "private" }, PRIVATE],
    [["applicability", "delivery"], "public", top],
    [["applicability", "profile"], "cli", top],
    [["applicability", "profile"], other, fail(3)],
    [["applicability", "destination"], String(OTHER_ID), top],
    [["applicability", "destination"], OTHER_ID, fail(21)],
    [["applicability", "head"], HEAD.slice(0, 7), top],
    [["applicability", "head"], OTHER_HEAD, fail(isCarry ? 10 : 7)],
    [["applicability", "claim"], "", top],
    [["applicability", "claim"], OTHER_NONCE, fail(3)],
    [["applicability", "extra"], 1, top],
    [["applicability", "claim"], ABSENT, top],
    [["extra"], {}, top],

    ...odd(["task"]),
    [["task", "issue"], OTHER_ID, fail(3)],
    [["task", "issue"], -1, form],
    [["task", "source"], OTHER_ID, fail(16)],
    [["task", "extra"], 1, form],

    ...odd(["revision"]),
    [["revision", "head"], OTHER_HEAD, fail(isCarry ? 9 : 7)],
    [["revision", "head"], 5, form],
    [["revision", "base"], OTHER_HEAD, fail(16)],
    [["revision", "base"], ABSENT, form],
    [["revision", "mode"], "full", form],
    [["revision"], { mode: "full", head: HEAD }, fail(16)],

    ...odd(["implementation"]),
    [["implementation"], OTHER_IMPLEMENTATION, fail(17)],
    [["implementation"], "", form],

    ...odd(["claim"]),
    [["claim", "claim"], OTHER_NONCE, fail(3)],
    [["claim", "stage"], "build", fail(3)],
    [["claim", "issue"], OTHER_ID, fail(3)],
    [["claim", "engine"], other, fail(3)],
    [["claim", "voided"], true, fail(4)],
    [["claim", "voided"], "no", form],
    [["claim", "voided"], ABSENT, form],
    [["claim", "released"], "deferred", fail(5)],
    [["claim", "released"], "done", ok],
    [["claim", "released"], "expired", fail(6)],
    [["claim", "released"], "lost-race", fail(6)],
    [["claim", "released"], "a b", form],
    [["claim", "created"], AT + 1, fail(15)],
    [["claim", "created"], -1, form],
    [["claim", "expires"], AT - 1, fail(15)],
    [["claim", "expires"], EXPIRES + 1, ok],
    [["claim", "extra"], 1, form],

    ...odd(["execution"]),
    [["execution"], [], fail(11)],
    [["execution"], [status()], fail(12)],
    [["execution"], [item(profile)], fail(14)],
    [["execution"], [status(null), item(profile)], fail(14)],
    [["execution"], [status(OTHER_NONCE), item(profile)], fail(14)],
    [["execution"], run({ claim: OTHER_NONCE }), fail(13)],
    [["execution"], run({ head: OTHER_HEAD }), fail(16)],
    [["execution"], run({ source: OTHER_ID }), fail(16)],
    [["execution"], run({ base: OTHER_HEAD }), fail(16)],
    [["execution"], [status(), { ...item(profile), mode: "full", base: undefined }], form],
    [["execution"], run({ implementation: OTHER_IMPLEMENTATION }), fail(17)],
    [["execution"], run({ kind: KIND[other] }), fail(17)],
    [["execution"], run({ completed: false }), fail(18)],
    [["execution"], run({ at: CREATED - 1 }), fail(15)],
    [["execution"], run({ at: EXPIRES + 1 }), fail(15)],
    [["execution"], run({ attempt: 2 }), fail(20)],
    [["execution"], [...run(), item(profile, { key: OTHER_KEY })], fail(19)],
    [["execution"], [...run(), item(profile, { at: AT + 1 })], fail(20)],
    [["execution"], [...run(), item(profile)], ok],
    [["execution"], [status(), item(profile), status()], form],
    [["execution"], run({ attempt: 0 }), form],
    [["execution"], run({ completed: "yes" }), form],
    [["execution"], [status(), { ...item(profile), job: 1 }], form],

    ...odd(["attempt"]),
    [["attempt", "newest"], 2, fail(12)],
    [["attempt", "newest"], 0, form],
    [["attempt", "extra"], 1, form],

    [["delivery"], ABSENT, form],
    [["delivery"], null, fail(23)],
    [["delivery"], "receipt", form],
    [["delivery", "extra"], 1, form],
    [["delivery", "version"], 2, form],
    [["delivery", "confirmed"], AT, ok],
    [["delivery", "delivery"], "0".repeat(64), fail(21)],
    [["delivery"], receipt({ execution: identity({ key: OTHER_KEY }) }), fail(21)],
    [["delivery"], receipt({ destination: OTHER_ID }), fail(21)],
    [["delivery"], receipt({ execution: identity({ mode: "full" }) }), fail(21)],

    [["carry"], ABSENT, form],
    [["carry"], 7, form],
    [["carry"], { ...CARRY, extra: 1 }, form],
    [["carry"], carryFrom({ to: NEW_HEAD.slice(0, 8) }), form],
  ];
  if (isCarry) {
    list.push(
      [["carry"], null, fail(7)],
      [["carry", "to"], NEW_HEAD.slice(0, 7), fail(8)],
      [["carry", "recorded"], HEAD.slice(0, 7), fail(8)],
      [["carry", "carried"], HEAD.slice(0, 7), fail(8)],
      [["carry", "recorded"], OTHER_HEAD, fail(9)],
      [["carry", "to"], OTHER_HEAD, fail(10)],
      [["carry", "carried"], OTHER_HEAD, fail(10)],
      [["carry", "descends"], false, fail(10)],
      [["carry", "overlap"], true, fail(10)],
      [["carry", "resolved"], true, fail(10)],
      [["carry", "delivered"], null, fail(22)],
      [["carry", "delivered"], OTHER_NONCE, fail(22)],
      [["carry", "resolved"], ABSENT, form],
    );
  } else {
    list.push([["carry"], null, ok], [["carry"], carryFrom({}), fail(10)]);
  }
  return list;
}

function apply(input, [path, value]) {
  let at = input;
  for (const key of path.slice(0, -1)) {
    if (at === null || typeof at !== "object") return;
    at = at[key];
  }
  if (at === null || typeof at !== "object") return;
  const last = path.at(-1);
  if (value === ABSENT) delete at[last];
  else at[last] = structuredClone(value);
}

const clean = (v) => JSON.parse(JSON.stringify(v));

function expected(input, tags, shown) {
  if (tags.some((t) => t.kind === "top")) return SPEC_INVALID;
  if (tags.some((t) => t.kind === "private")) return NOT_IN_FORCE;
  if (tags.some((t) => t.kind === "form")) return SPEC_INVALID;
  return fromRows(failingRows(input, shown));
}
const SPEC_INVALID = fromRows([1]);
const NOT_IN_FORCE = {
  decision: "not-in-force",
  reason: null,
  authority: "creator",
  delivery: "not-required",
};

function mapsThroughTheOutcome(result, label) {
  const passes = result.decision === "progress" || result.decision === "not-in-force";
  for (const execution of EXECUTIONS) {
    const out = securityOutcome({
      execution,
      policy: execution === "completed" ? "pass" : "none",
      delivery: result.delivery,
      authority: result.authority,
      spending: "known",
    });
    const where = `${label} / ${execution}`;
    if (execution === "running") assert.deepEqual(out, { action: "wait", holds: [] }, where);
    else if (execution === "refused")
      assert.deepEqual(out, { action: "refusal-pause", holds: [] }, where);
    else if (execution === "ended")
      assert.deepEqual(out, { action: "release-ended", holds: [] }, where);
    else if (execution === "completed" && passes)
      assert.deepEqual(out, { action: "progress", holds: [] }, where);
    else if (execution === "before-launcher" && passes)
      assert.deepEqual(out, { action: "retry", holds: [] }, where);
    else {
      assert.equal(out.action, null, where);
      assert.ok(out.holds.length > 0 && !out.guard, where);
    }
  }
}

const BASES = [
  ["workflow", () => valid("workflow")],
  ["orchestrate", () => valid("orchestrate")],
  ["workflow, carried over", () => carried("workflow")],
  ["orchestrate, carried over", () => carried("orchestrate")],
];

function* cases(profile, build) {
  const list = variants(profile, build());
  yield [[], build()];
  for (let i = 0; i < list.length; i++) {
    yield [[list[i]], build()];
    for (let j = i + 1; j < list.length; j++) {
      const [p, q] = [list[i][0].join("."), list[j][0].join(".")];
      // A path inside another one would be overwritten, not paired.
      if (p === q || p.startsWith(`${q}.`) || q.startsWith(`${p}.`)) continue;
      // Two malformed parts of one record can make a valid one, as `full` mode without a base.
      const malformed = (v) => v[2].kind === "top" || v[2].kind === "form";
      if (list[i][0][0] === list[j][0][0] && malformed(list[i]) && malformed(list[j])) continue;
      yield [[list[i], list[j]], build()];
    }
  }
}

for (const [name, build] of BASES) {
  const profile = name.split(",")[0];
  test(`${name}: every key alone and in pairs gives the table's result and outcome`, () => {
    let count = 0;
    let progressed = 0;
    for (const [chosen, input] of cases(profile, build)) {
      for (const v of chosen) apply(input, v);
      const tags = chosen.map((v) => v[2]);
      const label =
        chosen
          .map(
            ([path, value]) =>
              `${path.join(".")}=${String(typeof value === "symbol" ? "absent" : JSON.stringify(value))}`,
          )
          .join(" & ") || "valid";
      const before = structuredClone(input);
      const got = shownBoth(input);
      const production = executionAuthority(input);
      const want = expected(input, tags, BOTH);
      assert.deepEqual(clean(got), { version: 1, ...want }, label);
      assert.deepEqual(
        clean(production),
        { version: 1, ...expected(input, tags, []) },
        `production: ${label}`,
      );
      assert.deepEqual(input, before, `unchanged: ${label}`);
      assert.deepEqual(shownBoth(structuredClone(input)), got, `deep copy: ${label}`);
      // Progress only where every key holds a valid value, and never through production. Two
      // values that fail alone may agree as a pair, as a destination and its receipt do.
      if (got.decision === "progress") {
        progressed += 1;
        assert.ok(
          tags.every((t) => t.kind === "ok" || t.kind === "fail"),
          label,
        );
        if (tags.some((t) => t.kind === "fail")) assert.equal(tags.length, 2, label);
      }
      assert.notEqual(production.decision, "progress", label);
      assert.notEqual(production.authority, "attributed", label);
      // The tag says which row a lone failing value breaks, read from the issue.
      if (tags.length === 1 && tags[0].kind === "fail") {
        assert.deepEqual(clean(got).reason, SPEC[tags[0].row][2], `first row: ${label}`);
        assert.equal(got.decision, SPEC[tags[0].row][1], `first row: ${label}`);
      }
      if (tags.length === 1 && tags[0].kind === "ok") assert.equal(got.decision, "progress", label);
      const text = JSON.stringify(got) + JSON.stringify(production);
      for (const planted of PLANTED) assert.ok(!text.includes(planted), `${label}: ${planted}`);
      mapsThroughTheOutcome(got, label);
      mapsThroughTheOutcome(production, `production: ${label}`);
      count += 1;
    }
    assert.ok(count > 4000, `only ${count} cases`);
    assert.ok(progressed > 0);
  });
}
