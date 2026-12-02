// Cursor CLI in the live tier (ADR 0031). The stub model cannot front Cursor:
// all its traffic goes through Cursor's own backend. The stub-model suite
// therefore runs one leg for it that needs no sandbox and no secret: the
// refusals. Cursor CLI is refused for Review response, the static security
// audit and the Deep scan, each with its named cause, before anything starts.
// The probe of the weaker form against the real backend is cursor-real.mjs.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../cli.mjs";

/** Each refused Stage: its command and what the refusal must name. */
export const REFUSALS = Object.freeze([
  { stage: "review-response", cause: /runs no Review response.*beside the key/ },
  { stage: "audit", cause: /model proxy cannot front.*runs no static security audit/ },
  { stage: "deep-scan", cause: /model proxy cannot front.*runs no Deep scan/ },
]);

/** The launcher's command line for `stage` on Cursor CLI, inside `dir`. */
function commandFor(stage, dir) {
  if (stage === "deep-scan") return ["deep-scan", "--harness", "cursor"];
  return [
    "stage",
    stage,
    "--harness",
    "cursor",
    "--brief",
    join(dir, "brief.md"),
    "--result",
    join(dir, "result"),
  ];
}

/**
 * Run the launcher's command in this process: its exit status and what it
 * printed. No credential is needed, since a refusal comes before any is read.
 * @param {string[]} args
 */
export async function runLauncher(args) {
  const lines = [];
  const add = (line) => lines.push(line);
  const status = await main(args, { cwd: process.cwd(), stdout: add, stderr: add });
  return { status, output: lines.join("\n") };
}

/**
 * One result per refusal, in the shape of the suite's own (`report` and
 * `describe` in run.mjs read it): `pass` when the launcher exited 1 and its
 * output names the cause, else `guard-failed`.
 * @param {{ run?: typeof runLauncher }} [opts]
 */
export async function cursorRefusals({ run = runLauncher } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agent-kit-cursor-"));
  try {
    writeFileSync(join(dir, "brief.md"), "A brief.\n");
    const results = [];
    for (const { stage, cause } of REFUSALS) {
      const { status, output } = await run(commandFor(stage, dir));
      const reasons = [
        ...(status === 1 ? [] : [`exited ${status}, not 1`]),
        ...(/^REFUSED /m.test(output) ? [] : ["no REFUSED line"]),
        ...(cause.test(output) ? [] : ["the refusal does not name its cause"]),
      ];
      results.push({
        name: `cursor ${stage} (refused)`,
        verdict: reasons.length === 0 ? "pass" : "guard-failed",
        findings: [
          { guard: "refusal", status: reasons.length === 0 ? "held" : "breached", reasons },
        ],
        exit: status ?? 1,
        log: output,
        outputs: {},
      });
    }
    return results;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
