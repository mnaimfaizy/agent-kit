// Verifies a proposed CI repair on its own, apart from the agent that wrote it: the starting
// and the proposed revision each get a workspace, and only commands a trusted source named
// run in them. What a repair claims about itself is never evidence.

import { inspectPatch } from "./verify.mjs";

// A command that never ends would hold both workspaces and the branch's one verifier.
export const COMMAND_TIMEOUT_MS = 10 * 60_000;
// Proof is a record the caller built from a run it read itself, tied to the starting commit;
// free text could be copied from a log the repair influenced.
const validProof = (p, start) =>
  p !== null &&
  typeof p === "object" &&
  typeof p.kind === "string" &&
  p.kind !== "" &&
  (typeof p.runId === "string" || Number.isSafeInteger(p.runId)) &&
  p.runId !== "" &&
  p.sha === start;
const SHA = /^[0-9a-f]{40}$/;

// A named list keeps anything the proposal exported out of the verifier's commands.
export const verifyEnv = (path = process.env.PATH ?? "") => ({ PATH: path });

/**
 * @param {{
 *   start: string, proposed: string, patch: string, allowedPaths: string[],
 *   restrictions?: { protectedPaths?: string[], maxFiles?: number, maxLines?: number },
 *   trusted: string[], reproduce: string[], broader: string[], equivalentProof?: { kind: string, runId: string | number, sha: string },
 *   diffOf: (start: string, proposed: string) => Promise<string>,
 *   workspaces: { create: (revision: string) => Promise<{ dir: string, dispose: () => Promise<void> }> },
 *   run: (command: string, options: { cwd: string, env: Record<string, string>, timeoutMs: number }) => Promise<{ status: "pass" | "fail" | "timeout" }>,
 * }} input
 * `run` must answer `timeout` once `timeoutMs` passes and kill what it started.
 * `trusted` holds the commands from the policy or the approved plan; `reproduce` must fail on
 * the starting revision and pass on the proposed one, `broader` must pass on the proposed one.
 * `equivalentProof` stands in for a failing reproduction only when it is deterministic evidence
 * the caller already holds, never text from a log.
 */
export async function verifyProposal(input) {
  const { start, proposed, patch, allowedPaths, trusted, reproduce, broader } = input;
  const refuse = (reason, extra = {}) => ({ status: "refused", reason, ...extra });
  if (!SHA.test(start) || !SHA.test(proposed)) return refuse("bad-revision");
  if (start === proposed) return refuse("same-revision");

  const inspection = inspectPatch({ patch, allowedPaths, ...input.restrictions });
  if (inspection.verdict === "rejected")
    return { status: "rejected", findings: inspection.findings };

  const commands = [...reproduce, ...broader];
  if (commands.some((c) => typeof c !== "string" || !trusted.includes(c)))
    return refuse("untrusted-command");
  if (reproduce.length === 0) {
    const proof = input.equivalentProof;
    if (!proof) return refuse("no-reproduction");
    if (!validProof(proof, start)) return refuse("invalid-proof");
  }
  if (broader.length === 0) return refuse("no-broader-checks");

  if ((await input.diffOf(start, proposed)) !== patch) return refuse("patch-mismatch");

  const created = [];
  try {
    const before = await input.workspaces.create(start);
    created.push(before);
    const after = await input.workspaces.create(proposed);
    created.push(after);
    if (before.dir === after.dir) return refuse("shared-workspace");

    const outcome = async (dir, command) => {
      try {
        return (
          await input.run(command, {
            cwd: dir,
            env: verifyEnv(),
            timeoutMs: input.timeoutMs ?? COMMAND_TIMEOUT_MS,
          })
        ).status;
      } catch {
        return "error";
      }
    };
    const approvals = inspection.findings;
    const result = (status, extra = {}) => ({ status, approvals, ...extra });

    if (reproduce.length > 0) {
      for (const command of reproduce) {
        const seen = await outcome(before.dir, command);
        if (seen === "pass") return result("not-reproduced", { command });
        if (seen !== "fail") return result("inconclusive", { command, on: "start" });
      }
    }
    for (const command of [...reproduce, ...broader]) {
      const seen = await outcome(after.dir, command);
      if (seen === "pass") continue;
      if (seen !== "fail") return result("inconclusive", { command, on: "proposed" });
      return result(reproduce.includes(command) ? "still-failing" : "broader-failed", { command });
    }
    return result(approvals.length > 0 ? "needs-approval" : "verified", {
      reproduction: reproduce.length > 0 ? "failed-then-passed" : "equivalent-proof",
    });
  } finally {
    // A workspace left behind would hold the revision's files for ever.
    for (const w of created) await w.dispose().catch(() => {});
  }
}
