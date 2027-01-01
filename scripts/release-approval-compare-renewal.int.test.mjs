// The comparison before a merge over one published approval as it is replaced:
// for tests, then for general use, then renewed. It compares bytes, so the
// signatures here are made up and only their form is real.

import { test } from "node:test";

import {
  AUDIT,
  BASE,
  SKIP,
  TAKEN_IN,
  V1,
  auditText,
  commit,
  makeWorld,
  passesAs,
  propose,
  refusedAs,
  under,
} from "./release-approval-compare-fixtures.mjs";

const signed = (letter, use, expires) => (value) =>
  Object.assign(value, { signature: `${letter.repeat(265)}A==`, use, expires });

test(
  "each published approval is taken, and the one it replaced differs",
  {
    skip: SKIP,
  },
  async () => {
    const world = makeWorld();
    const taken = (set) => ({
      ...BASE,
      [AUDIT]: auditText(`v${V1}`),
      ...under(TAKEN_IN, set),
    });
    let previous = world.approved;
    for (const change of [
      signed("B", "test", "2027-02-01T00:00:00Z"),
      signed("C", "general", "2027-02-01T00:00:00Z"),
      signed("D", "general", "2027-08-01T00:00:00Z"),
    ]) {
      const published = world.set(V1, { approval: change });
      const files = { ...world.kitFiles, ...under(`release-approvals/${V1}`, published) };
      world.main = commit(world, "kit", files);
      await passesAs(world, ["compared"], propose(world, taken(previous), taken(published)));
      await refusedAs(world, "differs", propose(world, taken(published), taken(previous)));
      previous = published;
    }
  },
);
