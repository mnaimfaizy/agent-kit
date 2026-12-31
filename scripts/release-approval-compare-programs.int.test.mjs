// A program of the script that fails, at any one of its starts, gives no pass.

import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import {
  BASE,
  PROGRAMS,
  SKIP,
  WHOLE,
  each,
  isRefused,
  makeWorld,
  passesAs,
  propose,
  runCheck,
  twoPasses,
} from "./release-approval-compare-fixtures.mjs";

const world = SKIP ? null : makeWorld();
const test = (name, use) => nodeTest(name, { skip: SKIP }, use);
const { whole, noLine } = SKIP ? {} : twoPasses(world);

for (const name of PROGRAMS.slice(1)) {
  test(`each start of ${name} alone fails`, async () => {
    const never = { name, at: 0, how: "silent", status: 2 };
    for (const [says, how] of [
      [WHOLE, whole],
      [["same"], noLine],
    ]) {
      const { starts } = await passesAs(world, says, { ...how, program: never });
      if (how === whole) assert.ok(starts > 0);
      const breaks = Array.from({ length: starts }, (_, i) => i + 1).flatMap((at) => [
        { name, at, how: "silent", status: 2 },
        { name, at, how: "after", status: 2 },
        // For these two, status 1 is an answer and no failure.
        ...(name === "grep" || name === "cmp" ? [{ name, at, how: "silent", status: 1 }] : []),
        { name, at, how: "silent", status: 0 },
      ]);
      await each(
        // `cmp` that says nothing and exits 0 has compared.
        breaks.filter(({ status }) => name !== "cmp" || status !== 0),
        async (program) => {
          const run = await runCheck(world, { ...how, program });
          const words = ["read", "caller", "approval", "published", "differs"];
          isRefused(run, JSON.stringify(program), words);
        },
      );
    }
  });
}

test("a summary that cannot be written is no pass", async () => {
  const how = propose(world, BASE, { ...BASE, "other.txt": "x" });
  const run = await runCheck(world, { ...how, env: { GITHUB_STEP_SUMMARY: "/made/up" } });
  assert.equal(run.status, 1);
});
