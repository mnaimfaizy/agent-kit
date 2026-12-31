// Each answer of GitHub that is missing, cut, or of another form is refused.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  BASE,
  SKIP,
  V1,
  WHOLE,
  auditText,
  each,
  isRefused,
  makeWorld,
  passesAs,
  propose,
  retell,
  runCheck,
  twoPasses,
} from "./release-approval-compare-fixtures.mjs";

const world = SKIP ? null : makeWorld();
const test = (name, use) => nodeTest(name, { skip: SKIP }, use);
const { whole, noLine } = SKIP ? {} : twoPasses(world);

const blobId = (text) =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest("hex");

for (const how of ["silent", "after", "empty", "cut", "twice", "form", "other"]) {
  test(`each call to GitHub alone, answered so: ${how}`, async () => {
    const { calls } = await passesAs(world, WHOLE, whole);
    assert.ok(calls.length > 25, `${calls.length} calls`);
    // Another text of the same length there is a file that says something else.
    const lines = [auditText("v7.0.0"), auditText(`v${V1}`)].map(blobId);
    assert.ok(lines.every((id) => calls.some((call) => call.endsWith(id))));
    await each(calls.keys(), async (i) => {
      if (how === "other" && lines.some((id) => calls[i].endsWith(id))) return;
      const run = await runCheck(world, { ...whole, fail: { at: i + 1, how } });
      const label = `${how}: ${calls[i]}`;
      if (how === "other" && calls[i].includes("/git/blobs/")) {
        isRefused(run, label, ["caller", "approval", "published", "differs"]);
      } else {
        isRefused(run, label);
      }
    });
  });
}

test("each tree that is not whole is refused", async () => {
  const { calls } = await passesAs(world, WHOLE, whole);
  const trees = [...calls.keys()].filter((i) => calls[i].includes("/git/trees/"));
  assert.ok(trees.length > 8);
  await each(trees, async (i) => {
    isRefused(await runCheck(world, { ...whole, fail: { at: i + 1, how: "truncated" } }), calls[i]);
  });
});

test("each call alone fails where the run would end at a note", async () => {
  const { calls } = await passesAs(world, ["same"], noLine);
  await each(calls.keys(), async (i) => {
    for (const how of ["silent", "after", "empty", "cut"]) {
      isRefused(
        await runCheck(world, { ...noLine, fail: { at: i + 1, how } }),
        `${how}: ${calls[i]}`,
      );
    }
  });
});

test("a commit that names itself otherwise is refused", async () => {
  const how = propose(world, BASE, { ...BASE, "other.txt": "a commit of its own" });
  const path = join(world.answers, "own/git/commits", how.head);
  const answer = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...answer, sha: how.base }));
  isRefused(await runCheck(world, how), "another commit");
});

test("a tree of another form is refused, wherever in it the fault lies", async () => {
  const faults = {
    "a name twice": ({ tree }) => tree.push(tree.find((one) => one.path === ".github")),
    "another id": (answer) => (answer.sha = "a".repeat(40)),
    "no word on whether it is whole": (answer) => delete answer.truncated,
    "a list in place of entries": (answer) => (answer.tree = { a: 1 }),
    "an empty list of another kind": (answer) => (answer.tree = {}),
    "no list": (answer) => delete answer.tree,
    "no name": ({ tree }) => delete tree[0].path,
    "a number for a mode": ({ tree }) => (tree[0].mode = 100644),
    "a short mode": ({ tree }) => (tree[0].mode = "10064"),
    "a line after the mode": ({ tree }) => (tree[0].mode = "100644\n"),
    "another type": ({ tree }) => (tree[0].type = "link"),
    "a short id": ({ tree }) => (tree[0].sha = "abc"),
    "a line after the id": ({ tree }) => (tree[0].sha += "\n"),
    "no size": ({ tree }) => delete tree.find((one) => one.type === "blob").size,
    "a size in words": ({ tree }) => (tree.find((one) => one.type === "blob").size = "7"),
    "a size below nothing": ({ tree }) => (tree.find((one) => one.type === "blob").size = -1),
    "half a size": ({ tree }) => (tree.find((one) => one.type === "blob").size = 1.5),
  };
  for (const [name, change] of Object.entries(faults)) {
    const how = propose(world, BASE, { ...BASE, "other.txt": name });
    retell(world, "own", how.head, change);
    const run = await runCheck(world, how);
    isRefused(run, name);
  }
});
