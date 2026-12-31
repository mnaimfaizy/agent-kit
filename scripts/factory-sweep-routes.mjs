// One sweep of a core fixture over the GitHub stand-in, by each of the three
// routes: the Dispatcher's bundle, a sweep by hand and the Orchestrate engine's
// sweep. It gives every request and write, what was printed and the exit code.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { runFactorySweep } from "../cli/src/factory/sweep/command.mjs";
import { runFromEnvironment } from "../cli/src/factory/sweep/run.mjs";
import { gitHolding, loadBundle, sweepFixture } from "./factory-bundle-driver.mjs";
import { createStandIn, stateOfFixture } from "./factory-github-stand-in.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const FIXTURES = join(ROOT, "scripts/fixtures/factory/sweep");
const IDENTITY = "github-actions[bot]";

let built;
const bundle = () =>
  (built ??= loadBundle(readFileSync(join(ROOT, ".github/agent-factory/sweep.mjs"), "utf8")));

/** The fixture, with its Claims the Orchestrate engine's for that route. */
export function fixtureOf(name, route) {
  const text = readFileSync(join(FIXTURES, name), "utf8");
  return JSON.parse(
    route === "engine" ? text.replaceAll("engine=workflow", "engine=orchestrate") : text,
  );
}

/**
 * @param {"dispatcher" | "hand" | "engine"} route
 * @param {string} name the fixture's file
 * @param {{ policy?: string, onCall?: (call: object) => object | undefined }} [given]
 *   `policy` is the reporting policy's text, or none. `onCall` may answer a request first, and
 *   `dryRun` is the Orchestrate engine's route alone.
 */
export function sweepBy(route, name, { policy, onCall, dryRun = false } = {}) {
  const fixture = fixtureOf(name, route);
  if (route === "dispatcher") {
    const got = sweepFixture(bundle(), fixture, { git: gitHolding(policy), onCall });
    return {
      requests: got.calls,
      out: got.out,
      exit: got.exit,
      stages: [],
      unknown: got.unknown,
    };
  }
  const standIn = createStandIn({ ...stateOfFixture(fixture), onCall });
  const now = Date.parse(fixture.now);
  let nonces = 0;
  const out = [];
  const stages = [];
  const env = {
    GITHUB_REPOSITORY: "o/r",
    GITHUB_RUN_ID: "1001",
    AGENT_KIT_FACTORY_ENABLED: fixture.killSwitch ?? "",
    AGENT_KIT_FACTORY_DAILY_TOKENS: fixture.config?.daily_override ?? "",
    AGENT_KIT_FACTORY_IDENTITY: IDENTITY,
  };
  const common = {
    env,
    clock: () => now,
    nonce: (issue, attempt) => `${issue}-${attempt}-${++nonces}`,
    out: (line) => out.push(line),
    err: (line) => out.push(`stderr: ${line}`),
  };
  const noted = (what) => (given) => {
    stages.push([what, given]);
  };
  const exit =
    route === "hand"
      ? runFactorySweep({ ...common, runner: (_, args) => standIn.gh(args) })
      : runFromEnvironment({
          ...common,
          gh: standIn.gh,
          dryRun,
          repo: "o/r",
          identity: IDENTITY,
          engine: {
            name: "orchestrate",
            identity: IDENTITY,
            startStage: noted("start"),
            cancelStage: noted("cancel"),
            startMerge: noted("merge"),
          },
        });
  return { requests: standIn.calls, out: out.join("\n"), exit, stages, unknown: standIn.unknown };
}
