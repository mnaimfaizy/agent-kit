// Every way the sweep has to start a security Stage goes through the checks of
// a confidential reporting policy, and only the Dispatcher's bundle asks for
// that policy. Static: it reads the sources and starts nothing.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = "cli/src";
const CORE = "cli/src/factory/sweep/sweep-core.mjs";
const modules = readdirSync(join(ROOT, SRC), { recursive: true })
  .map((f) => `${SRC}/${f.replaceAll("\\", "/")}`)
  .filter((f) => f.endsWith(".mjs"));
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const holding = (text) => modules.filter((f) => read(f).includes(text)).sort();
const core = read(CORE);

/** The `stage` of each `start-stage` action a module writes, as its source has it. */
const startsIn = (text) =>
  [...text.matchAll(/type: "start-stage",\s*issue: [\w.]+,\s*(stage(?:: [^,]+)?),/g)].map((m) =>
    m[1].replace("stage: ", ""),
  );

test("a security Stage starts in two places of the core, and nowhere else", () => {
  assert.deepEqual(holding('type: "start-stage"'), [
    "cli/src/factory/sweep/repair-dispatch.mjs",
    CORE,
  ]);
  assert.deepEqual(startsIn(read("cli/src/factory/sweep/repair-dispatch.mjs")), ['"ci-repair"']);
  const starts = startsIn(core);
  assert.equal(starts.length, core.split('type: "start-stage"').length - 1, "each start is read");
  const named = ['"plan"', '"build"', '"review"', '"resolve"', "REVIEW_RESPOND_STAGE"];
  assert.deepEqual(
    starts.filter((stage) => !named.includes(stage)),
    ["stage", "claim.stage", "stage"],
  );
  assert.match(
    read("cli/src/factory/sweep/review-response-notes.mjs"),
    /REVIEW_RESPOND_STAGE = "review-respond"/,
  );
});

test("of the three starts that name no Stage, one is always the plan Stage and two ask the policy first", () => {
  const at = (text) => {
    assert.equal(core.split(text).length, 2, text);
    return core.indexOf(text);
  };
  const checks = core.slice(
    at("for (const { stage, attempt } of starts) {"),
    at("// A failed check sends the task back to building."),
  );
  const guard = checks.indexOf('if (stage === "security" && securityStart?.stop) {');
  assert.ok(guard > 0 && guard < checks.indexOf("admitCheckStage(issue, stage)"));
  assert.equal(startsIn(checks).length, 1);

  const resume = core.slice(
    at("const claim = unexpired[0];"),
    at("The plan Stage ran ${failed} times without a result"),
  );
  const refused = resume.indexOf('if (claim.stage === "security" && securityStart) {');
  assert.ok(refused > 0 && refused < resume.indexOf("actions.push("));
  assert.deepEqual(startsIn(resume), ["claim.stage"]);

  const plan = core.slice(at('const stage = "plan";'), at("startSpecPlans();\n  closeParents();"));
  assert.deepEqual(startsIn(plan), ["stage"]);
});

test("the shell alone calls an engine's startStage, and the engine alone dispatches", () => {
  assert.deepEqual(holding(".startStage("), ["cli/src/factory/sweep/shell.mjs"]);
  assert.deepEqual(holding("/dispatches`"), ["cli/src/factory/engine/workflow-engine.mjs"]);
});

test("only the Dispatcher's bundle asks for the policy, and only the shell's caller holds the rules", () => {
  assert.deepEqual(holding("reporting: sweepReporting()"), [
    "cli/src/factory/sweep/actions-main.mjs",
  ]);
  assert.deepEqual(holding("securityStartsOf("), [
    "cli/src/factory/sweep/run.mjs",
    "cli/src/factory/sweep/security-starts.mjs",
  ]);
  const main = read("cli/src/factory/sweep/actions-main.mjs");
  assert.match(
    main,
    /if \(command === undefined\) \{\n {2}process\.exitCode = runFromEnvironment\(\{ \.\.\.io, reporting: sweepReporting\(\) \}\);/,
  );
  for (const other of holding("runFromEnvironment(")) {
    if (other.endsWith("/actions-main.mjs") || other.endsWith("/sweep/run.mjs")) continue;
    assert.ok(!/\breporting\b/.test(read(other)), other);
  }
});
