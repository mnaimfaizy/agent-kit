// Runs gate-runner.sh, adopted into a temp directory, through each exit path, with
// fake check commands on PATH that record the paths they are given.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  adoptRunner,
  fakeBinDir,
  runScript,
  trailerOf,
} from "../../../scripts/fake-bin-fixtures.mjs";

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), "gate-runner.sh");

const ADOPTED = {
  COMPONENT_CHECK: "lint --strict",
  TEST_CHECK: "unit",
  DOCS_CHECK: "docs-fmt",
  FULL_CHECK: "whole",
};

const PASSING = {
  lint: [{ args: "", stdout: "lint: 1 file linted, no problems\n" }],
  unit: [{ args: "", stdout: "unit: 3 tests passed\n" }],
  "docs-fmt": [{ args: "", stdout: "docs-fmt: 1 file formatted\n" }],
  whole: [{ args: "", stdout: "whole: 120 tests passed\n" }],
};

function setup({ values = {}, checks = {} } = {}) {
  const bin = fakeBinDir("gate-runner-");
  for (const [name, rules] of Object.entries({ ...PASSING, ...checks })) {
    if (rules) bin.fake(name, rules);
  }
  const script = adoptRunner(RUNNER, join(bin.root, "gate-runner.sh"), { ...ADOPTED, ...values }, [
    ['"<component directory>"/*', "src/components/*"],
  ]);
  const run = (args) => runScript(script, args, { cwd: bin.root, path: bin.path() });
  return { bin, run };
}

const COMPONENT = "src/components/Button.tsx";
const COMPONENT_TEST = "src/components/Button.test.tsx";
const DOC = "README.md";

describe("gate-runner.sh", { skip: process.platform === "win32" }, () => {
  for (const tier of ["mechanical", "standard"]) {
    it(`passes ${tier} when every focused check passes, giving each its own paths`, () => {
      const t = setup();
      const r = t.run([tier, COMPONENT, COMPONENT_TEST, DOC]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual(t.bin.calls(), [
        ["lint", "--strict", COMPONENT],
        ["unit", COMPONENT_TEST],
        ["docs-fmt", DOC],
      ]);
      assert.match(r.stdout, /^lint: 1 file linted, no problems$/m, "check output is reprinted");
      assert.deepEqual(trailerOf(r.stdout), {
        "gate-runner": "PASS",
        tier,
        ran: [
          `lint --strict ${COMPONENT} -> 0`,
          `unit ${COMPONENT_TEST} -> 0`,
          `docs-fmt ${DOC} -> 0`,
        ],
      });
    });
  }

  it("adds the wider check, with no paths, for full", () => {
    const t = setup();
    const r = t.run(["full", COMPONENT]);
    assert.equal(r.status, 0, r.stdout);
    assert.deepEqual(t.bin.calls(), [["lint", "--strict", COMPONENT], ["whole"]]);
    assert.deepEqual(trailerOf(r.stdout), {
      "gate-runner": "PASS",
      tier: "full",
      ran: [`lint --strict ${COMPONENT} -> 0`, "whole -> 0"],
    });
  });

  it("fails when a check fails, and still runs the others", () => {
    const t = setup({
      checks: { lint: [{ args: "", stdout: "Button.tsx:3 no-unused-vars\n", status: 1 }] },
    });
    const r = t.run(["standard", COMPONENT, DOC]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^Button\.tsx:3 no-unused-vars$/m);
    assert.deepEqual(t.bin.calls(), [
      ["lint", "--strict", COMPONENT],
      ["docs-fmt", DOC],
    ]);
    assert.deepEqual(trailerOf(r.stdout), {
      "gate-runner": "FAIL",
      tier: "standard",
      ran: [`lint --strict ${COMPONENT} -> 1`, `docs-fmt ${DOC} -> 0`],
    });
  });

  it("reports NOT RUN for a check that exits 0 having checked nothing", () => {
    const t = setup({ checks: { unit: [{ args: "", stdout: "No test files found\n" }] } });
    const r = t.run(["standard", COMPONENT_TEST, DOC]);
    assert.equal(r.status, 1);
    assert.deepEqual(trailerOf(r.stdout), {
      "gate-runner": "NOT RUN",
      tier: "standard",
      ran: `docs-fmt ${DOC} -> 0`,
      "not-run": "tests: unit exited 0 but checked nothing",
    });
  });

  for (const [name, value] of [
    ["left as its placeholder", "<format check for docs, given paths>"],
    ["empty", ""],
  ]) {
    it(`reports NOT RUN for paths whose check is ${name}`, () => {
      const t = setup({ values: { DOCS_CHECK: value } });
      const r = t.run(["standard", COMPONENT, DOC]);
      assert.equal(r.status, 1);
      assert.deepEqual(t.bin.calls(), [["lint", "--strict", COMPONENT]]);
      assert.deepEqual(trailerOf(r.stdout), {
        "gate-runner": "NOT RUN",
        tier: "standard",
        ran: `lint --strict ${COMPONENT} -> 0`,
        "not-run": "docs: no command is set for these paths",
      });
    });
  }

  it("reports NOT RUN for full when the wider check is not set", () => {
    const t = setup({ values: { FULL_CHECK: "<the whole type check and test suite>" } });
    const r = t.run(["full", DOC]);
    assert.equal(r.status, 1);
    assert.deepEqual(t.bin.calls(), [["docs-fmt", DOC]]);
    assert.equal(trailerOf(r.stdout)["not-run"], "full: no command is set for these paths");
  });

  it("reports NOT RUN for a path that matches no file type", () => {
    const t = setup();
    const r = t.run(["standard", DOC, "assets/logo.png"]);
    assert.equal(r.status, 1);
    assert.deepEqual(trailerOf(r.stdout), {
      "gate-runner": "NOT RUN",
      tier: "standard",
      ran: `docs-fmt ${DOC} -> 0`,
      "not-run": "assets/logo.png: no file type matched",
    });
  });

  it("reports NOT RUN, not PASS, when no path matched and nothing ran", () => {
    const t = setup();
    const r = t.run(["mechanical", "assets/logo.png"]);
    assert.equal(r.status, 1);
    assert.deepEqual(t.bin.calls(), []);
    assert.equal(trailerOf(r.stdout)["gate-runner"], "NOT RUN");
  });

  it("reports FAIL over NOT RUN when both happen", () => {
    const t = setup({ checks: { lint: [{ args: "", status: 2 }] } });
    const r = t.run(["standard", COMPONENT, "assets/logo.png"]);
    assert.equal(r.status, 1);
    assert.deepEqual(trailerOf(r.stdout), {
      "gate-runner": "FAIL",
      tier: "standard",
      ran: `lint --strict ${COMPONENT} -> 2`,
      "not-run": "assets/logo.png: no file type matched",
    });
  });

  it("fails, with status 127, when a check's command is not installed", () => {
    const t = setup({ checks: { unit: null } });
    const r = t.run(["standard", COMPONENT_TEST]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /unit: command not found/);
    assert.deepEqual(trailerOf(r.stdout), {
      "gate-runner": "FAIL",
      tier: "standard",
      ran: `unit ${COMPONENT_TEST} -> 127`,
    });
  });

  for (const [name, args, message] of [
    ["no tier", [], "the first argument must be mechanical, standard or full"],
    ["an unknown tier", ["quick", DOC], "the first argument must be mechanical, standard or full"],
    ["a tier with no paths", ["standard"], "give the changed paths after the tier"],
  ]) {
    it(`refuses ${name} with exit 2 and runs no check`, () => {
      const t = setup();
      const r = t.run(args);
      assert.equal(r.status, 2);
      assert.equal(r.stdout, "");
      assert.equal(r.stderr, `gate-runner: ${message}\n`);
      assert.deepEqual(t.bin.calls(), []);
    });
  }
});
