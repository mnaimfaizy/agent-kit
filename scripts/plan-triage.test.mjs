// The triage change a published plan makes: eligible work is
// `ready-for-agent`, questions `needs-info`, temporary approvals and split
// decisions the optional `needs-decision`, and human implementation
// `ready-for-human`. An installation with only the five original roles keeps
// its behaviour; a Factory lifecycle label is never a triage role.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { protectedLabels, refuseRoles, triageChange } from "../cli/src/plan/triage.mjs";

const FIVE = {
  "needs-triage": "needs-triage",
  "needs-info": "needs-info",
  "ready-for-agent": "ready-for-agent",
  "ready-for-human": "ready-for-human",
  wontfix: "wontfix",
};
const SIX = { ...FIVE, "needs-decision": "needs-decision" };

describe("the six roles", () => {
  const cases = [
    [
      "eligible",
      { outcome: "eligible" },
      "ready-for-agent",
      ["needs-triage", "needs-info", "needs-decision"],
    ],
    [
      "questions",
      { questions: true },
      "needs-info",
      ["needs-triage", "ready-for-agent", "needs-decision"],
    ],
    [
      "clarification_required",
      { outcome: "clarification_required" },
      "needs-info",
      ["needs-triage", "ready-for-agent", "needs-decision"],
    ],
    [
      "approval_required",
      { outcome: "approval_required" },
      "needs-decision",
      ["needs-triage", "needs-info", "ready-for-agent"],
    ],
    [
      "split_required",
      { outcome: "split_required" },
      "needs-decision",
      ["needs-triage", "needs-info", "ready-for-agent"],
    ],
    [
      "human work",
      { outcome: "ineligible", replan: false },
      "ready-for-human",
      ["ready-for-agent", "needs-decision"],
    ],
    ["a plan to redo", { outcome: "ineligible", replan: true }, "", ["ready-for-agent"]],
  ];
  for (const [name, result, add, remove] of cases) {
    it(name, () => assert.deepEqual(triageChange(result, SIX), { add, remove }));
  }
});

describe("the five original roles, with no needs-decision", () => {
  it("keeps eligible and questions as they were", () => {
    assert.deepEqual(triageChange({ outcome: "eligible" }, FIVE), {
      add: "ready-for-agent",
      remove: ["needs-triage", "needs-info"],
    });
    assert.deepEqual(triageChange({ questions: true }, FIVE), {
      add: "needs-info",
      remove: ["needs-triage", "ready-for-agent"],
    });
  });

  it("adds nothing for a temporary decision and takes off only a stale ready label", () => {
    for (const outcome of ["approval_required", "split_required"]) {
      assert.deepEqual(triageChange({ outcome }, FIVE), { add: "", remove: ["ready-for-agent"] });
    }
  });
});

describe("roles a Consumer turns off or renames", () => {
  it("changes nothing for an empty role", () => {
    const roles = { ...FIVE, "ready-for-agent": "", "needs-triage": "" };
    assert.deepEqual(triageChange({ outcome: "eligible" }, roles), {
      add: "",
      remove: ["needs-info"],
    });
  });

  it("uses the Consumer's own label strings", () => {
    assert.deepEqual(
      triageChange(
        { outcome: "approval_required" },
        { ...SIX, "needs-decision": "Waiting: decision" },
      ).add,
      "Waiting: decision",
    );
  });
});

describe("labels no role may use", () => {
  it("refuses two roles on one label, in any case", () => {
    assert.match(refuseRoles({ ...SIX, "needs-decision": "NEEDS-INFO" }), /distinct/);
  });

  it("refuses a Factory lifecycle label as a role", () => {
    assert.match(refuseRoles({ ...FIVE, "needs-decision": "factory:needs-decision" }), /Factory/);
    assert.match(refuseRoles({ ...FIVE, "needs-info": "Factory:Queued" }), /Factory/);
  });

  it("accepts the five and the six", () => {
    assert.equal(refuseRoles(FIVE), null);
    assert.equal(refuseRoles(SIX), null);
  });

  it("keeps the plain needs-decision apart from the Factory's factory:needs-decision", () => {
    assert.notEqual(SIX["needs-decision"].toLowerCase(), "factory:needs-decision");
    assert.equal(refuseRoles(SIX), null);
  });

  it("names the human-controlled labels, folded", () => {
    assert.deepEqual(protectedLabels({ ...FIVE, wontfix: "WontFix" }), [
      "ready-for-human",
      "wontfix",
    ]);
    assert.deepEqual(protectedLabels({ ...FIVE, wontfix: "" }), ["ready-for-human"]);
  });
});

describe("the triage table in the Consumer guide", () => {
  const rows = readFileSync(new URL("../docs/agents/triage-labels.md", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => /^\| (`eligible`|questions|`approval_required`|`ineligible`)/.test(l))
    .map((l) =>
      l
        .split("|")
        .slice(1, 4)
        .map((c) => [...c.matchAll(/`([a-z-]+)`/g)].map((m) => m[1])),
    );
  const results = [
    { outcome: "eligible" },
    { questions: true },
    { outcome: "approval_required" },
    { outcome: "ineligible", replan: true },
    { outcome: "ineligible", replan: false },
  ];

  it("lists, for each result, the labels triageChange adds and removes", () => {
    assert.equal(rows.length, results.length);
    results.forEach((result, i) => {
      const { add, remove } = triageChange(result, SIX);
      const [, added, removed] = rows[i];
      assert.deepEqual(added, add ? [add] : [], JSON.stringify(result));
      assert.deepEqual(
        removed.filter((l) => l !== "needs-triage" || remove.includes(l)).sort(),
        remove.sort(),
        JSON.stringify(result),
      );
    });
  });
});
