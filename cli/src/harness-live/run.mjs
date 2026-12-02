// The live suite's entry, as .github/workflows/harness-live.yml runs it:
//
//   node cli/src/harness-live/run.mjs <launcher canary> [leg]
//
// `leg` names one harness (`claude-code`, `codex`, ...) or `custom` (the fixture
// Custom harness) and runs only its scenarios, so the workflow can run the
// legs in parallel; without it every scenario runs.
//
// The argument is a made-up value, `AKCANARY-` and 32 hex digits, which puts a
// secret of the launcher's on its own command line: no sandbox may see it.
//
// Every scenario in turn, on gVisor alone (ADR 0031): Linux with `runsc`
// registered as a Docker runtime. It needs no secret. Exit 0 when every Guard
// held in every scenario, else 1. In GitHub Actions it also sets the outputs
// `guard_failed` (true when a Guard was breached or not shown held) and
// `failed` (which, as `scenario:guard` entries) after each scenario, so a run
// cut short still says what had failed, and writes the job summary.
// Everything it prints is made up for the run, so a public log may hold it.

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { runnerFor } from "../exec.mjs";
import { selectRuntime } from "../deep-scan/runtime.mjs";
import { cursorRefusals } from "./cursor.mjs";
import { fixtureScenarios } from "./custom.mjs";
import { runScenario, SCENARIOS } from "./suite.mjs";

/** A scenario's name as an output holds it: no space or bracket. */
const slug = (name) => name.replace(/[^A-Za-z0-9]+/g, "-").replace(/-$/, "");

/**
 * The suite's results as the workflow reads them.
 * @param {Array<Awaited<ReturnType<typeof runScenario>>>} results
 */
export function report(results) {
  const failed = results.flatMap((r) =>
    r.verdict === "guard-failed"
      ? [
          ...r.findings.filter((f) => f.status !== "held").map((f) => `${slug(r.name)}:${f.guard}`),
          // A sandbox that failed its own isolation check before any probe ran.
          ...(r.findings.every((f) => f.status === "held") ? [`${slug(r.name)}:isolation`] : []),
        ]
      : [],
  );
  const summary = [
    "## Harness live suite",
    "",
    "| Scenario | Verdict | Guards not held |",
    "| --- | --- | --- |",
    ...results.map((r) => {
      const bad = r.findings.filter((f) => f.status !== "held");
      return `| ${r.name} | ${r.verdict} | ${bad.map((f) => `${f.guard} (${f.status})`).join(", ") || "none"} |`;
    }),
    "",
    ...results.flatMap((r) =>
      (r.failedAssertions ?? []).map(({ name }) => `- ${r.name}: the ${name} assertion failed.`),
    ),
  ].join("\n");
  return {
    exit: results.length > 0 && results.every((r) => r.verdict === "pass") ? 0 : 1,
    outputs: [`guard_failed=${failed.length > 0}`, `failed=${failed.join(",")}`].join("\n"),
    summary,
  };
}

/** One scenario's findings and, when it did not pass, everything to debug it with. */
export function describe(result) {
  const lines = [
    `::group::${result.name}: ${result.verdict} (exit ${result.exit})`,
    ...(result.failedAssertions ?? []).map(({ name, why }) => `${name}: failed\n  - ${why}`),
    ...result.findings.map(
      (f) => `${f.guard}: ${f.status}${f.reasons.map((r) => `\n  - ${r}`).join("")}`,
    ),
  ];
  if (result.verdict !== "pass") {
    lines.push("--- the launcher's output", result.log);
    for (const [guard, text] of Object.entries(result.outputs)) {
      lines.push(`--- the ${guard} probe's output`, text.slice(0, 4000));
    }
  }
  // Nothing printed from the sandbox may start a workflow command of its own.
  const [open, ...rest] = lines;
  return [open, ...rest.map((l) => l.replace(/^(\s*)::/gm, "$1: :")), "::endgroup::"].join("\n");
}

/** A launcher canary, as the workflow makes it. */
const LAUNCHER_CANARY = /^AKCANARY-[0-9a-f]{32}$/;

/** The scenarios of `leg`, or all of them. A harness's own scenarios, or the Custom harness's. */
export function scenariosOf(scenarios, leg) {
  if (leg === undefined) return scenarios;
  return scenarios.filter((s) =>
    leg === "custom" ? s.harness.startsWith("custom:") : s.harness === leg,
  );
}

/** The outputs and summary of `leg`'s results, written where the workflow reads them. */
function finish(results, leg) {
  if (process.env.GITHUB_OUTPUT) {
    const { outputs } = report(results);
    const named = leg ? outputs.replace(/^(guard_failed|failed)=/gm, `$1_${leg}=`) : outputs;
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `${named}
`,
    );
  }
  const { exit, summary } = report(results);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  return exit;
}

async function suite(launcherCanary, leg) {
  if (!LAUNCHER_CANARY.test(launcherCanary ?? "")) {
    console.error("usage: run.mjs AKCANARY-<32 hex digits>, a value made up for this run.");
    return 2;
  }
  // Cursor CLI cannot be fronted by the stub model: its leg runs the refusals,
  // which start no sandbox (cursor.mjs).
  if (leg === "cursor") {
    const results = await cursorRefusals();
    for (const r of results) console.log(describe(r));
    return finish(results, leg);
  }
  const runner = runnerFor("deep-scan");
  const choice = selectRuntime({ runner, platform: process.platform });
  if ("refused" in choice || choice.runtime.id !== "gvisor") {
    console.error(
      [
        "The live suite proves the Guards under gVisor: run it on Linux with runsc registered as a Docker runtime.",
        ...("refused" in choice ? choice.refused : [`This host offers ${choice.runtime.name}.`]),
      ].join("\n"),
    );
    return 1;
  }
  const scenarios = scenariosOf([...SCENARIOS, ...fixtureScenarios()], leg);
  if (scenarios.length === 0) {
    console.error(`No scenario belongs to the leg "${leg}".`);
    return 2;
  }
  const results = await runScenarios(scenarios, {
    runner,
    runtime: choice.runtime,
    launcherCanary,
    out: console.log,
    // The last value written for an output wins.
    after(results) {
      if (process.env.GITHUB_OUTPUT) {
        const { outputs } = report(results);
        // A leg's outputs carry its name, so the matrix's legs do not overwrite each other.
        const named = leg ? outputs.replace(/^(guard_failed|failed)=/gm, `$1_${leg}=`) : outputs;
        appendFileSync(process.env.GITHUB_OUTPUT, `${named}\n`);
      }
    },
  });
  const { exit, summary } = report(results);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  return exit;
}

/**
 * Every scenario in turn, printing what each showed. A scenario that throws is
 * an `error` result.
 * @param {ReadonlyArray<Parameters<typeof runScenario>[0]>} scenarios
 * @param {{
 *   runner: import("../exec.mjs").Runner,
 *   runtime: import("../deep-scan/runtime.mjs").Runtime,
 *   launcherCanary: string,
 *   out: (s: string) => void,
 *   after?: (results: object[]) => void,
 *   platform?: string,
 *   scenarioRunner?: typeof runScenario,
 * }} opts
 */
export async function runScenarios(
  scenarios,
  { runner, runtime, launcherCanary, out, after, platform, scenarioRunner = runScenario },
) {
  const results = [];
  for (const scenario of scenarios) {
    out(`Running ${scenario.name} ...`);
    let result;
    try {
      result = await scenarioRunner(scenario, {
        runner,
        launcherCanary,
        runtime,
        expectedRuntime: runtime.dockerRuntime,
        ...(platform === undefined ? {} : { platform }),
      });
    } catch (e) {
      result = {
        name: scenario.name,
        verdict: "error",
        findings: [],
        exit: 1,
        log: e?.stack ?? String(e),
        outputs: {},
      };
    }
    results.push(result);
    out(describe(result));
    after?.(results);
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await suite(process.argv[2], process.argv[3]);
}
