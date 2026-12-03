// The implement Stage's verify run (ADR 0029): the Caller's `setup_commands`
// and `verify_commands` on the checked-out commit, in the same Sandbox image,
// with the same registries and the same network cut, and no agent. As for the
// agent, setup runs in a container of its own and the commands in a fresh one
// that takes only the workspace and the declared paths (ADR 0047). No model
// route is opened and no credential is read.

import { ENDS_HERE, StepFailed } from "../../deep-scan/steps.mjs";
import { runCommands } from "./sandbox.mjs";

/** The limits a verify run stays within unless a flag says otherwise. */
export const VERIFY_LIMITS = Object.freeze({
  setupMinutes: 20,
  scanMinutes: 30,
  turns: 1,
  tokens: 1,
});

/** The flags only a run with an agent takes. */
export const AGENT_FLAGS = Object.freeze([
  "--brief",
  "--result",
  "--bundle",
  "--transcript",
  "--error-log",
  "--input",
  "--untracked",
  "--model",
  "--effort",
  "--credential",
  "--credential-from",
  "--max-turns",
  "--max-tokens",
  "--proving-run",
  "--trusted-ref",
]);

/**
 * Cut the sandbox's network, and check from the host that it is cut: before
 * the fresh container starts, where setup ran (ADR 0047).
 * @param {import("../../deep-scan/lifecycle.mjs").Driver} driver
 * @param {(s: string) => void} out
 */
export async function cutForVerify(driver, out) {
  await driver.cutEgress();
  const left = await driver.egressLeft();
  if (left !== null) {
    throw new StepFailed([`FAILED  the network is not cut: ${left}.`, ENDS_HERE]);
  }
  out("Network: cut (checked from the host); verify_commands have no network.");
}

/**
 * Run the commands in a sandbox whose network is cut.
 * @param {{
 *   driver: import("../../deep-scan/lifecycle.mjs").Driver,
 *   clocks: import("../../deep-scan/sandbox-run.mjs").Clocks,
 *   commands: string,
 *   minutes: number,
 *   out: (s: string) => void,
 * }} opts
 * @returns {Promise<number>} the exit code of a run whose commands passed
 */
export async function verifyInSandbox({ driver, clocks, commands, minutes, out }) {
  clocks.end();
  clocks.begin("verify", minutes);
  await runCommands({ driver, name: "verify", commands, env: ["CI=true"], out });
  out("Verify: passed.");
  return 0;
}
