// What passes the comparison before a merge, and what the check says then.

import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import {
  AUDIT,
  BASE,
  CALLER,
  CHECK,
  GONE,
  NONE,
  SKIP,
  TAKEN_IN,
  V1,
  V2,
  auditText,
  callerText,
  commit,
  makeWorld,
  passesAs,
  propose,
  refusedAs,
  under,
} from "./release-approval-compare-fixtures.mjs";

const world = SKIP ? null : makeWorld();
const test = (name, use) => nodeTest(name, { skip: SKIP }, use);
const set = (files) => under(TAKEN_IN, files);
const line = (version) => ({ [AUDIT]: auditText(`v${version}`) });

test("neither the set nor the line changes: a note, and nothing published is read", async () => {
  for (const [before, after] of [
    [{}, { "other.txt": "x" }],
    [set(world.approved), { ...set(world.approved), "other.txt": "x" }],
    [line(V1), { [AUDIT]: `${auditText(`v${V1}`)}# more\n` }],
    [{}, { [AUDIT]: "on: x\njobs: {}\n" }],
    [{ [AUDIT]: auditText("main") }, { [AUDIT]: "on: x\n" }],
    // An unchanged set that nobody published, and an unchanged line of no form.
    [set({ "x.json": "{}" }), { ...set({ "x.json": "{}" }), "other.txt": "x" }],
    [{ [AUDIT]: auditText("main") }, { [AUDIT]: auditText("main"), "other.txt": "x" }],
  ]) {
    const run = await passesAs(
      world,
      ["same"],
      propose(world, { ...BASE, ...before }, { ...BASE, ...after }),
    );
    assert.ok(run.calls.every((call) => !call.includes("mnaimfaizy")));
  }
});

test("the published set passes, with the line it fits", async () => {
  const run = await passesAs(
    world,
    ["compared"],
    propose(world, BASE, { ...BASE, ...line(V1), ...set(world.approved) }),
  );
  assert.deepEqual(run.values, [[V1, world.main]]);
});

test("without a line the set is compared, and a note says that its version was not", async () => {
  for (const [before, after, says] of [
    [{}, {}, ["no-line", "compared"]],
    [{}, { [AUDIT]: "on: x\n" }, ["no-line", "compared"]],
    [line(V1), {}, ["removed", "no-line", "compared"]],
    [line(V1), { [AUDIT]: "on: x\n" }, ["removed", "no-line", "compared"]],
  ]) {
    const how = propose(
      world,
      { ...BASE, ...before },
      { ...BASE, ...after, ...set(world.approved) },
    );
    await passesAs(world, says, how);
  }
});

test("the execute bit is not judged", async () => {
  const files = { ...world.approved };
  files["approval.json"] = { mode: "100755", bytes: files["approval.json"] };
  files["verifier/scripts/verify-cli-package.mjs"] = {
    mode: "100755",
    bytes: files["verifier/scripts/verify-cli-package.mjs"],
  };
  await passesAs(
    world,
    ["compared"],
    propose(world, { ...BASE, ...line(V1) }, { ...BASE, ...line(V1), ...set(files) }),
  );
  const text = { [AUDIT]: { mode: "100755", bytes: auditText(`v${V1}`) } };
  await passesAs(world, ["compared"], propose(world, BASE, { ...BASE, ...text, ...set(files) }));
});

test("the line goes: a note", async () => {
  for (const after of [{}, { [AUDIT]: "on: x\n" }]) {
    for (const held of [{}, set(world.approved)]) {
      const how = propose(world, { ...BASE, ...line(V1), ...held }, { ...BASE, ...after, ...held });
      await passesAs(world, ["removed"], how);
    }
  }
});

test("the set goes, or a line comes or moves where none is: a warning", async () => {
  const held = set(world.approved);
  for (const [before, after, says] of [
    [{ ...line(V1), ...held }, line(V1), ["no-set"]],
    [held, {}, ["no-set"]],
    [{ ...line(V1), ...held }, line(V2), ["no-set"]],
    [{ ...line(V1), ...held }, {}, ["removed", "no-set"]],
    [{}, line(V1), ["no-set"]],
    [line(V1), line(V2), ["no-set"]],
  ]) {
    await passesAs(world, says, propose(world, { ...BASE, ...before }, { ...BASE, ...after }));
  }
});

test("only the line moves, or comes, beside a set of another version: a warning with both", async () => {
  // The set there is not compared: neither one withdrawn since nor a forged one.
  for (const [held, version] of [
    [world.approved, V1],
    [world.withdrawn, GONE],
    [world.set(NONE), NONE],
  ]) {
    for (const before of [line(version), {}, { [AUDIT]: auditText("main") }]) {
      const how = propose(
        world,
        { ...BASE, ...before, ...set(held) },
        { ...BASE, ...line(V2), ...set(held) },
      );
      const run = await passesAs(world, ["other-set"], how);
      assert.deepEqual(run.values, [[V2, version]]);
      assert.ok(run.calls.every((call) => !call.includes("mnaimfaizy")));
    }
  }
});

test("the Caller moves its tag alone: a warning with both versions, and the rest goes on", async () => {
  const moved = { ...BASE, [CALLER]: callerText("v7.0.1-beta.2") };
  const run = await passesAs(world, ["check", "same"], propose(world, BASE, moved));
  assert.deepEqual(run.values[0], [CHECK.slice(1), "7.0.1-beta.2"]);
  const all = { ...moved, ...line(V1), ...set(world.approved) };
  await passesAs(world, ["check", "compared"], propose(world, BASE, all));
  const forged = { ...world.approved, "expected.json": "{}" };
  await refusedAs(world, "differs", propose(world, BASE, { ...all, ...set(forged) }));
});

test("files at their limits are read", async () => {
  const large = (bytes, size) =>
    Buffer.concat([Buffer.from(bytes), Buffer.alloc(size - bytes.length, " ")]);
  const files = {
    ...world.next,
    "approval.json": large(world.next["approval.json"], 64 * 1024),
    "expected.json": large(world.next["expected.json"], 32 * 1024 * 1024),
  };
  const main = commit(world, "kit", {
    ...world.kitFiles,
    ...under(`release-approvals/${V2}`, files),
  });
  const text = large(auditText(`v${V2}`), 1024 * 1024);
  const caller = large(callerText(CHECK), 64 * 1024);
  const moved = large(callerText("v8.0.0"), 64 * 1024);
  const how = propose(
    world,
    { ...BASE, [CALLER]: caller },
    { [CALLER]: moved, [AUDIT]: text, ...set(files) },
  );
  await passesAs(world, ["check", "compared"], { ...how, main });
});

test("the order of merges: the line first and the set later, or both together", async () => {
  const start = { ...BASE, ...line(V1), ...set(world.approved) };
  const both = { ...BASE, ...line(V2), ...set(world.next) };
  const between = { ...BASE, ...line(V2), ...set(world.approved) };
  await passesAs(world, ["other-set"], propose(world, start, between));
  await passesAs(world, ["compared"], propose(world, between, both));
  await passesAs(world, ["compared"], propose(world, start, both));
  // The set alone comes too early for the line.
  await refusedAs(
    world,
    "version",
    propose(world, start, { ...BASE, ...line(V1), ...set(world.next) }),
  );
});

test("a branch behind the default branch is judged by what it changes itself", async () => {
  const old = { ...BASE, ...line(V1), ...set(world.approved) };
  const base = commit(world, "own", old);
  const now = { ...old, ...line(V2), ...set(world.next), [CALLER]: callerText("v8.0.0") };
  const tip = commit(world, "own", now, [base]);
  const head = commit(world, "own", { ...old, "other.txt": "x" }, [base]);
  await passesAs(world, ["same"], { base, tip, head });
  const merged = commit(world, "own", { ...now, "other.txt": "x" }, [head, tip]);
  await passesAs(world, ["same"], { base: tip, tip, head: merged });
});
