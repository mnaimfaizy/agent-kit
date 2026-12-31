// Nothing of a hostile pull request reaches the output or decides what is
// compared, and only the two repositories are read.

import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import {
  AUDIT,
  BASE,
  CALLER,
  KIT,
  OWN,
  SKIP,
  TAKEN_IN,
  V1,
  WHOLE,
  auditText,
  callerText,
  makeWorld,
  passesAs,
  propose,
  refusedAs,
  twoPasses,
  under,
} from "./release-approval-compare-fixtures.mjs";

const world = SKIP ? null : makeWorld();
const test = (name, use) => nodeTest(name, { skip: SKIP }, use);
const { whole } = SKIP ? {} : twoPasses(world);
const set = (files) => under(TAKEN_IN, files);
const line = { [AUDIT]: auditText(`v${V1}`) };

test("bytes that differ are refused, whatever the ids say", async () => {
  const { calls } = await passesAs(world, WHOLE, whole);
  assert.ok(calls.at(-1).includes(`${KIT}/git/blobs/`));
  await refusedAs(world, "differs", { ...whole, fail: { at: calls.length, how: "other" } });
});

test("a file that holds a written control character is compared as it is", async () => {
  const path = "verifier/scripts/candidate-manifest.schema.json";
  const text = world.approved[path].toString();
  assert.ok(text.includes("\\u0000"));
  await passesAs(world, WHOLE, whole);
  // What `gh` would make of it in an answer whose type ends in `+json`.
  const rewritten = { ...world.approved, [path]: text.replaceAll("\\u0000", "^@") };
  const how = propose(world, BASE, { ...BASE, ...line, ...set(rewritten) });
  await refusedAs(world, "differs", how);
});

test("the published repository must have its name and its number", async () => {
  for (const repository of [
    { id: 1 },
    { id: "1339324633x" },
    { full_name: "someone/agent-kit" },
    { full_name: `${KIT}x` },
    { id: null },
  ]) {
    const run = await refusedAs(world, "read", { ...whole, repository });
    assert.ok(!run.calls.some((call) => call.includes(`${KIT}/git/`)));
  }
});

test("main must be a branch that points at a commit", async () => {
  for (const ref of [
    { ref: "refs/heads/main-2" },
    { ref: "refs/tags/main" },
    { object: { type: "tag", sha: world.main } },
    { object: { type: "commit", sha: "main" } },
    { object: null },
  ]) {
    await refusedAs(world, "read", { ...whole, ref });
  }
});

test("only the two repositories are named, and the head of a fork is read in the Consumer's", async () => {
  const run = await passesAs(world, WHOLE, whole);
  for (const call of run.calls) {
    assert.match(call, new RegExp(`^api --method GET (-H \\S+ \\S+ )?repos/(${OWN}|${KIT})(/|$)`));
  }
  // A head with no history in common is not found, as GitHub says for one it lacks.
  const absent = "0".repeat(40);
  await refusedAs(world, "read", { ...whole, head: absent });
  await refusedAs(world, "read", { ...whole, base: absent });
});

test("nothing of a hostile pull request is printed, run or written", async () => {
  const evil = "\n::error::planted\n::add-mask::planted\n$(touch planted)`touch planted`";
  const names = {
    [`${evil}.txt`]: "x",
    [`.github/${evil}`]: "x",
    [`.github/workflows/${evil}.yml`]: evil,
    [`${TAKEN_IN}/${evil}`]: evil,
    [`.github/agent-kit/${evil}`]: { link: evil },
    "-rf": evil,
  };
  const { approved } = world;
  const cases = [
    ["set-files", { ...line, ...set(approved), ...names }],
    ["pin", { [AUDIT]: `${auditText(`v${V1}`)}security-confidential-reusable.yml${evil}` }],
    ["pin", { [AUDIT]: auditText(`v${V1} ${evil}`) }],
    ["caller", { [CALLER]: callerText(`v8.0.0${evil}`) }],
    ["caller", { [CALLER]: { link: evil } }],
    ["approval", set(world.set(V1, { approval: (v) => (v.product.version = `${V1}${evil}`) }))],
    ["approval", set({ ...approved, "approval.json": evil })],
    ["differs", { ...line, ...set({ ...approved, "expected.json": evil }) }],
    ["differs", { ...line, ...set(world.set(V1, { state: evil })) }],
  ];
  for (const [word, files] of cases) {
    const run = await refusedAs(world, word, propose(world, BASE, { ...BASE, ...files }));
    assert.doesNotMatch(run.lines.join("\n"), /planted|touch|add-mask/);
  }
  const beside = { ...names };
  delete beside[`${TAKEN_IN}/${evil}`];
  const passed = propose(world, BASE, { ...BASE, ...line, ...set(approved), ...beside });
  const run = await passesAs(world, ["compared"], passed);
  assert.doesNotMatch(run.lines.join("\n"), /planted|touch|add-mask/);
});

test("a set with a thousand files is refused with none of them read", async () => {
  const many = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`f${i}`, `${i}`]));
  const how = propose(world, BASE, { ...BASE, ...set({ ...world.approved, ...many }) });
  const run = await refusedAs(world, "set-files", how);
  assert.ok(run.calls.every((call) => !call.includes("/git/blobs/")));
});
