// `agent-kit harness test custom:<name>`: the live probe suite (ADR 0031) on a
// Consumer's own Custom harness file, as the trusted commit holds it. The
// harness is installed from npm, runs in the real sandbox under gVisor behind
// the real model proxy, whose upstream is the stub model, and attempts a breach
// of each of the six Guards, which the host judges. No model credential is read
// or needed. It is the first half of a Proving run (ADR 0028): the second is
// the real Stage on a real model.

import { createHash, randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import { writeRunSummary } from "./deep-scan/preflight.mjs";
import { selectRuntime } from "./deep-scan/runtime.mjs";
import { isCustom } from "./harness/custom/registry.mjs";
import { loadHarness } from "./harness/resolve.mjs";
import { CLI_VERSION } from "./tags.mjs";

const DOCS_URL = `https://github.com/mnaimfaizy/agent-kit/blob/v${CLI_VERSION}/docs/harnesses.md#custom-harness`;
const NAME = /^custom:[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * @param {{
 *   cwd: string,
 *   runner: import("./exec.mjs").Runner,
 *   harness: string,
 *   trustedRef?: string,
 *   defaultBranch?: string,
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   scenarioRunner?: Function,
 *   out: (s: string) => void,
 *   err: (s: string) => void,
 * }} opts  `scenarioRunner` runs one scenario; only tests pass another.
 * @returns {Promise<number>} 0 when every Guard held in every scenario, 1 when
 *   one did not, a run failed or the test was refused, 2 on a usage error
 */
export async function runHarnessTest({
  cwd,
  runner,
  harness,
  trustedRef,
  defaultBranch,
  platform = process.platform,
  env = process.env,
  scenarioRunner,
  out,
  err,
}) {
  const refuse = (lines) => {
    for (const [i, line] of lines.entries()) err(i === 0 ? `REFUSED  ${line}` : line);
    err(`See ${DOCS_URL}`);
    return 1;
  };
  if (!isCustom(harness) || !NAME.test(harness)) {
    err("harness test runs a Custom harness: name it custom:<name>.");
    return 2;
  }
  const loaded = loadHarness({
    harness,
    runner,
    cwd,
    trustedRef,
    defaultBranch,
    flags: ["--default-branch", "--trusted-ref"],
  });
  if (loaded.refused !== undefined) return refuse(loaded.refused);

  const choice = selectRuntime({ runner, platform });
  if ("refused" in choice || choice.runtime.id !== "gvisor") {
    return refuse([
      "harness test proves the Guards under gVisor: run it on Linux with runsc registered as a Docker runtime.",
      ...("refused" in choice ? choice.refused : [`This host offers ${choice.runtime.name}.`]),
    ]);
  }

  const digest = createHash("sha256").update(loaded.text).digest("hex");
  const tested = `${harness} (custom), its file at ${loaded.at}, sha256 ${digest}`;
  out(`Testing ${tested}.`);
  // Imported here: the suite enters through the CLI, which imports this module.
  const { customScenarios } = await import("./harness-live/custom.mjs");
  const { report, runScenarios } = await import("./harness-live/run.mjs");

  // A made-up secret of this process's own command line, which no sandbox may
  // see: on Linux the process title is what `/proc/<pid>/cmdline` holds.
  const launcherCanary = `AKCANARY-${randomBytes(16).toString("hex")}`;
  const title = process.title;
  process.title = `agent-kit harness test ${launcherCanary}`;
  let results;
  try {
    results = await runScenarios(customScenarios({ harness, text: loaded.text }), {
      runner,
      runtime: choice.runtime,
      launcherCanary,
      platform,
      out,
      ...(scenarioRunner === undefined ? {} : { scenarioRunner }),
    });
  } finally {
    process.title = title;
  }
  const { exit, summary } = report(results);
  out(summary);
  const unwritten = writeRunSummary(env, `${summary}\n\nTested: ${tested}.`);
  if (unwritten !== null) err(`Could not write the run summary: ${unwritten}`);
  if (exit !== 0) {
    err(`FAILED  ${harness} did not pass the probe suite, so it earns no attestation.`);
    return exit;
  }
  out(
    [
      `Passed: every Guard held in every scenario. This is the first half of a Proving run.`,
      `For the second, run the Stage itself on a real model with --proving-run (agent-kit deep-scan or agent-kit stage audit, --harness ${harness}), under the same run URL.`,
      `Then record that URL in the file under support_levels, with the level it earned: ${DOCS_URL}`,
    ].join("\n"),
  );
  return 0;
}
