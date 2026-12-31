// Merges that bring a change into the set without a conflict, made by Git
// itself. The check judges the head commit, so it sees such a change only once
// the branch has taken in the tip of the default branch.

import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import {
  AUDIT,
  BASE,
  SKIP,
  TAKEN_IN,
  V1,
  auditText,
  commit,
  makeWorld,
  merge,
  mergeBases,
  passesAs,
  refusedAs,
  treeAt,
  under,
} from "./release-approval-compare-fixtures.mjs";

const world = SKIP ? null : makeWorld();
const test = (name, use) => nodeTest(name, { skip: SKIP }, use);
const set = (files) => under(TAKEN_IN, files);
const line = { [AUDIT]: auditText(`v${V1}`) };
const forged = SKIP
  ? {}
  : world.set(V1, { identity: (value) => (value.archive.sha256 = "f".repeat(64)) });

const holdsForged = (id) =>
  assert.equal(
    treeAt(world, id, TAKEN_IN),
    treeAt(world, commit(world, "own", set(forged)), TAKEN_IN),
  );

/** The branch after it took in the tip, which is then the one merge base. */
async function refusedOnceUpToDate(tip, head) {
  const updated = merge(world, head, tip);
  holdsForged(updated);
  assert.deepEqual(mergeBases(world, tip, updated), [tip]);
  await refusedAs(world, "differs", { base: tip, tip, head: updated });
}

test("a change that follows a renamed folder into the set is refused once up to date", async () => {
  const base = commit(world, "own", { ...BASE, ...under("stage", world.approved) });
  const moves = commit(world, "own", { ...BASE, ...line, ...set(world.approved) }, [base]);
  await passesAs(world, ["compared"], { base, head: moves });
  const tip = merge(world, base, moves);

  const head = commit(world, "own", { ...BASE, ...under("stage", forged) }, [base]);
  assert.deepEqual(mergeBases(world, tip, head), [base]);
  // The named limit: green, though the merge puts the forged files into the set.
  await passesAs(world, ["same"], { base, tip, head });
  holdsForged(merge(world, tip, head));

  await refusedOnceUpToDate(tip, head);
});

test("a set that one of two merge bases holds is refused once up to date", async () => {
  const start = { ...BASE, ...line };
  const root = commit(world, "own", { ...start, ...set(forged) });
  const kept = commit(world, "own", { ...start, ...set(forged), "x.txt": "x" }, [root]);
  const dropped = commit(world, "own", start, [root]);
  const tip = commit(world, "own", { ...start, "x.txt": "x" }, [kept, dropped]);
  const head = commit(world, "own", { ...start, ...set(forged), "x.txt": "x" }, [kept, dropped]);
  assert.deepEqual(mergeBases(world, tip, head).sort(), [kept, dropped].sort());
  // The named limit: green where GitHub names the merge base that holds the set.
  await passesAs(world, ["same"], { base: kept, tip, head });
  await refusedAs(world, "differs", { base: dropped, tip, head });
  holdsForged(merge(world, tip, head));

  await refusedOnceUpToDate(tip, head);
});
