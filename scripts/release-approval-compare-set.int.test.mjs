// Which proposed sets the comparison before a merge refuses, by which word,
// and which of two that fit comes first.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import { checkRefusal, expectPass, runTool, writeSet } from "./release-approval-fixtures.mjs";
import {
  AUDIT,
  BASE,
  CALLER,
  GONE,
  NONE,
  SKIP,
  TAKEN_IN,
  V1,
  V2,
  auditText,
  commit,
  each,
  makeWorld,
  passesAs,
  propose,
  refusedAs,
  treeAt,
  under,
} from "./release-approval-compare-fixtures.mjs";

const world = SKIP ? null : makeWorld();
const test = (name, use) => nodeTest(name, { skip: SKIP }, use);
const set = (files) => under(TAKEN_IN, files);
const line = (version) => ({ [AUDIT]: auditText(`v${version}`) });
const START = { ...BASE, ...line(V1) };
const proposing = (files) => propose(world, START, { ...START, ...set(files) });
const SCHEMA = "verifier/cli/src/harness/custom/schema.mjs";
const without = (files, path) => ({ ...files, [path]: null });

test("a set that is not exactly the seven regular files is refused set-files", async () => {
  const { approved } = world;
  const cases = [
    ...Object.keys(approved).map((path) => without(approved, path)),
    ...Object.keys(approved).map((path) => ({ ...approved, [path]: { link: "elsewhere" } })),
    ...["extra.txt", "verifier/extra.mjs", "verifier/scripts/deep/x", "Approval.json"].map(
      (path) => ({ ...approved, [path]: "x" }),
    ),
    { ...approved, "expected.json": { submodule: world.main } },
    { ...approved, sub: { submodule: world.main } },
    { ...Object.fromEntries(Object.keys(approved).map((p) => [p, null])), "x.json": "{}" },
    { ...approved, "approval.json": Buffer.alloc(64 * 1024 + 1, " ") },
  ];
  await each(cases.map(proposing), async (how) => {
    const run = await refusedAs(world, "set-files", how);
    // The one blob read is the file with the line: no file of the set is.
    assert.equal(run.calls.filter((call) => call.includes("/git/blobs/")).length, 1);
  });
});

test("an extra folder without a file is refused set-files", async () => {
  const files = { ...world.approved, "expected.json": "an empty folder beside it" };
  const how = proposing(files);
  const listing = join(
    world.answers,
    "own/git/trees",
    `${treeAt(world, how.head, TAKEN_IN)}?recursive=1`,
  );
  const answer = JSON.parse(readFileSync(listing, "utf8"));
  answer.tree.push({ path: "empty", mode: "040000", type: "tree", sha: "4".repeat(40) });
  writeFileSync(listing, JSON.stringify(answer));
  await refusedAs(world, "set-files", how);
});

test("a file of the set over 32 MiB is refused and never read", async () => {
  const how = proposing({ ...world.approved, [SCHEMA]: Buffer.alloc(32 * 1024 * 1024 + 1) });
  const run = await refusedAs(world, "set-files", how);
  assert.equal(run.calls.filter((call) => call.includes("/git/blobs/")).length, 1);
});

test("a link or a file in place of the folder, or of one above it, is refused set-files", async () => {
  const held = { ...START, ...set(world.approved) };
  for (const value of [{ link: "../elsewhere" }, "a file", { submodule: world.main }]) {
    for (const path of [TAKEN_IN, ".github/agent-kit"]) {
      await refusedAs(world, "set-files", propose(world, START, { ...START, [path]: value }));
      await refusedAs(world, "set-files", propose(world, held, { ...START, [path]: value }));
    }
  }
});

test("an unchanged set that no run could use is refused once the line comes to it", async () => {
  const bad = set(without(world.approved, "expected.json"));
  await refusedAs(world, "set-files", propose(world, { ...BASE, ...bad }, { ...START, ...bad }));
  const odd = set({ ...world.approved, "approval.json": "{}" });
  await refusedAs(world, "approval", propose(world, { ...BASE, ...odd }, { ...START, ...odd }));
});

test("a proposed version that is not one of the Release line is refused approval", async () => {
  const withVersion = (version) =>
    world.set(V1, { approval: (value) => (value.product.version = version) });
  const cases = [
    ...["7.1", "v7.1.0", "7.1.0-beta", "7.1.0 ", "../7.1.0", `${V1}/..`, `${V1}\n`, `\n${V1}`],
    ...[`${V1}\n::error::x`, `${V1}\u0000`, `${V1}"`, "", 7, null, [V1], { x: V1 }],
  ].map(withVersion);
  for (const bytes of ["", "x", "[]", "null", "{}", `{"product":"${V1}"}`]) {
    cases.push({ ...world.approved, "approval.json": bytes || "\n" });
  }
  const text = world.approved["approval.json"].toString();
  cases.push({ ...world.approved, "approval.json": text + text });
  await each(cases.map(proposing), async (how) => {
    const run = await refusedAs(world, "approval", how);
    assert.ok(run.calls.every((call) => !call.includes("mnaimfaizy")));
  });
});

test("a version that nobody published is refused, with files that fit together too", async () => {
  const forged = world.set(NONE);
  const folder = writeSet(world.root, forged);
  expectPass(world.clone, ["check", folder, "--without-history"]);
  await refusedAs(
    world,
    "unpublished",
    propose(world, START, { ...BASE, ...line(NONE), ...set(forged) }),
  );
  const how = proposing(world.approved);
  const main = commit(world, "kit", { "README.md": "made up\n" });
  await refusedAs(world, "unpublished", { ...how, main });
});

test("a published set that is damaged is refused published", async () => {
  const how = proposing(world.approved);
  const folder = `release-approvals/${V1}`;
  const { approved } = world;
  const kits = [
    ...Object.keys(approved).map((path) => under(folder, without(approved, path))),
    under(folder, { ...approved, "extra.txt": "x" }),
    under(folder, { ...approved, "expected.json": { link: "x" } }),
    under(folder, { ...approved, "expected.json": { submodule: how.head } }),
    under(folder, { ...approved, "approval.json": Buffer.alloc(64 * 1024 + 1, " ") }),
    { [folder]: { link: "elsewhere" } },
    { [folder]: "a file" },
    { "release-approvals": { link: "elsewhere" } },
    under(folder, world.next),
    ...["", "revoked", "Approved", "approved\n", null, ["approved"]].map((state) =>
      under(folder, world.set(V1, { state })),
    ),
    ...["x", "[]", "{}"].map((bytes) => under(folder, { ...approved, "approval.json": bytes })),
  ];
  await each(kits, async (files) => {
    const main = commit(world, "kit", files);
    await refusedAs(world, "published", { ...how, main });
  });
});

test("a withdrawn set is refused, also with a copy that says approved", async () => {
  const stale = world.set(GONE);
  expectPass(world.clone, ["check", writeSet(world.root, stale), "--without-history"]);
  const withdrawn = runTool(world.clone, [
    ...["check", writeSet(world.root, world.withdrawn), "--without-history"],
  ]);
  checkRefusal(withdrawn, "withdrawn: approval.json: state");
  for (const files of [stale, world.withdrawn, { ...stale, "expected.json": "{}" }]) {
    for (const start of [BASE, START, { ...BASE, ...set(files) }]) {
      const after = { ...BASE, ...line(GONE), ...set(files) };
      await refusedAs(world, "withdrawn", propose(world, start, after));
    }
  }
  await refusedAs(world, "withdrawn", propose(world, BASE, { ...BASE, ...set(stale) }));
});

test("each file with one other byte is refused differs, and so is a forged pair", async () => {
  const cases = Object.entries(world.approved).map(([path, bytes]) => {
    const other = Buffer.from(bytes);
    // Still JSON of the same version in approval.json: a space at its end.
    if (path === "approval.json") return { ...world.approved, [path]: `${bytes} ` };
    other[other.length - 1] ^= 1;
    return { ...world.approved, [path]: other };
  });
  const forged = world.set(V1, {
    identity: (value) => (value.archive.sha256 = "f".repeat(64)),
  });
  expectPass(world.clone, ["check", writeSet(world.root, forged), "--without-history"]);
  await each([...cases, forged, { ...world.approved, "expected.json": "" }].map(proposing), (how) =>
    refusedAs(world, "differs", how),
  );
});

test("a set of another version than the line's is refused version", async () => {
  await refusedAs(world, "version", proposing(world.next));
  const held = { ...START, ...set(world.approved) };
  await refusedAs(world, "version", propose(world, held, { ...held, ...set(world.next) }));
});

test("the first refusal that fits is the one given", async () => {
  const edited = { [CALLER]: "on: x\n" };
  const noForm = { [AUDIT]: auditText("main") };
  const short = set(without(world.approved, "expected.json"));
  const odd = { ...world.approved, "approval.json": "{}" };
  const proposed = (more) => propose(world, START, { ...START, ...more });
  await refusedAs(world, "event", { ...proposed(edited), env: { GITHUB_EVENT_NAME: "push" } });
  await refusedAs(world, "caller", proposed({ ...edited, ...noForm }));
  await refusedAs(world, "pin", proposed({ ...noForm, ...short }));
  await refusedAs(world, "set-files", proposed(set({ ...odd, "expected.json": null })));
  await refusedAs(world, "approval", proposed(set({ ...odd, "expected.json": "{}" })));
  await refusedAs(world, "unpublished", proposed(set(world.set(NONE))));
  const damaged = { ...world.withdrawn, "expected.json": null };
  const main = commit(world, "kit", under(`release-approvals/${GONE}`, damaged));
  await refusedAs(world, "published", { ...proposed(set(world.withdrawn)), main });
  const changed = { ...world.withdrawn, "expected.json": "{}" };
  await refusedAs(world, "withdrawn", proposed(set(changed)));
  await refusedAs(world, "differs", proposed(set({ ...world.next, "expected.json": "{}" })));
});

test("the later set for an earlier update passes, and not a forged one", async () => {
  const earlier = { ...BASE, ...line(V2) };
  await passesAs(world, ["compared"], propose(world, earlier, { ...earlier, ...set(world.next) }));
  const forged = world.set(V2, { identity: (value) => (value.archive.sha256 = "f".repeat(64)) });
  await refusedAs(world, "differs", propose(world, earlier, { ...earlier, ...set(forged) }));
});
