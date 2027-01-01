// Without a confidential reporting policy the sweep asks, writes, prints and
// starts what the list recorded before it asked for any evidence holds, on
// every fixture and on all three routes. Integration: it runs the built bundle.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  caseNames,
  digestOf,
  ENGINE_RUN,
  engineRunOf,
  ROUTES,
  sweepOf,
} from "./factory-sweep-unchanged-cases.mjs";

const RECORDED = JSON.parse(
  readFileSync(
    new URL("./fixtures/factory/sweep-unchanged-recorded.json", import.meta.url),
    "utf8",
  ),
);

const STARTS_AN_AUDIT = "checking-with-no-checks-starts-qa-and-security.json";

/** What every route prints when it reads the policy as one that cannot be read. */
const UNREADABLE_LINE = /reporting policy[^"]{0,80}could not be read/;

describe("without a confidential reporting policy nothing differs", () => {
  it("has a recording for every fixture, and none for a case that is gone", () => {
    assert.deepEqual([...caseNames(), ENGINE_RUN].sort(), Object.keys(RECORDED).sort());
  });

  it("makes no request that the stand-in does not know", () => {
    const unknown = caseNames().flatMap((label) =>
      ROUTES.flatMap((route) =>
        ["absent", "private"].flatMap((policy) => sweepOf(label, route, policy).unknown),
      ),
    );
    assert.deepEqual([...new Set(unknown)], []);
  });

  it("reads every policy as absent or private, never as one that cannot be read", async () => {
    const logs = caseNames().flatMap((label) =>
      ROUTES.flatMap((route) =>
        ["absent", "private"].map((policy) => JSON.stringify(sweepOf(label, route, policy).log)),
      ),
    );
    assert.equal(logs.filter((log) => UNREADABLE_LINE.test(log)).length, 0);
    // The line is looked for where it would be printed: a sweep that wants to start an audit.
    for (const route of ROUTES) {
      const broken = sweepOf(STARTS_AN_AUDIT, route, "unreadable");
      assert.match(JSON.stringify(broken.log), UNREADABLE_LINE, route);
    }
    // `factory run` prints no such line here. Its Claim is released only under a policy that
    // was read: one that cannot be read leaves it live.
    const released = async (policy) =>
      JSON.stringify((await engineRunOf(policy)).log).includes("done: release #7");
    assert.deepEqual(
      [await released("absent"), await released("private"), await released("unreadable")],
      [true, true, false],
    );
  });

  it("through `factory run`, where the engine wires its host", async () => {
    const runs = [await engineRunOf("absent"), await engineRunOf("private")];
    assert.deepEqual(
      runs.flatMap((run) => run.unknown),
      [],
    );
    assert.deepEqual(runs.map(digestOf), RECORDED[ENGINE_RUN].run);
  });

  for (const route of ROUTES) {
    for (const [at, policy] of ["absent", "private"].entries()) {
      it(`on the ${route} route under ${policy === "absent" ? "no" : "a private"} policy`, () => {
        const differing = caseNames().filter(
          (label) => digestOf(sweepOf(label, route, policy)) !== RECORDED[label][route][at],
        );
        assert.deepEqual(differing, []);
      });
    }
  }
});
