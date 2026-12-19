import { STAGE_SHA } from "../checks/stage-check.mjs";
import { SNAPSHOT_VERSION } from "../snapshot/write.mjs";

// Both are the ci-repair Stage's counterparts of buildResolveSnapshot and checkResolveEntry; they live here
// until the Snapshot and Outbox folders may hold them (dr21).

/**
 * The facts the repair agent may read of the task: no text a person or CI wrote, so nothing here
 * needs a fence. The failed check names reach the agent as `repair-evidence.json`, the one file the
 * Workflow engine's agent reads them from too.
 */
export function buildRepairSnapshot({ repo, issue, claim, pull, base, allowedPaths }) {
  return `${JSON.stringify(
    { version: SNAPSHOT_VERSION, repo, issue, claim, pull, base, allowed_paths: allowedPaths },
    null,
    2,
  )}\n`;
}

const ENTRIES = {
  push: { keys: ["kind", "bundle", "base", "branch"], ending: "ok" },
  transient: { keys: ["kind"], ending: "transient" },
  giveup: { keys: ["kind"], ending: "failed" },
};

const safeRelative = (p) =>
  typeof p === "string" &&
  p !== "" &&
  p.length <= 300 &&
  !p.startsWith("/") &&
  !/[\\\u0000-\u001f\u007f]/.test(p) &&
  p.split("/").every((s) => s !== "" && s !== "." && s !== "..");

/**
 * What the sandbox asked of the engine, as one Outbox entry: `push` of its commits, `transient`
 * (a classification, nothing to push) or `giveup` (nothing it can correct). A result the engine
 * cannot read is a `push`, which the check then refuses.
 * @param {Buffer | string | null} resultBytes
 */
export function repairEntryOf(resultBytes, { branch, head }) {
  let kind;
  try {
    kind = JSON.parse(String(resultBytes)).result;
  } catch {
    // No readable result: still a push request, which ci-repair-check refuses.
  }
  if (kind === "transient") return { kind: "transient" };
  if (kind === "unrepairable") return { kind: "giveup" };
  return { kind: "push", branch, base: head, bundle: "branch.bundle" };
}

/**
 * The engine's judgement of the entry, beside the trusted check's `ending` (which reads the
 * bundle as git objects): an entry the sandbox may make, aimed only at this task's pull request,
 * and the one ending the check reached for it.
 * @param {unknown} entry
 * @param {{ branch: string, head: string, ending?: string }} state the pull request's branch, the
 *   head the Stage set out to repair, and the check's ending
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkRepairEntry(entry, { branch, head, ending }) {
  const refuse = (reason) => ({ ok: false, reason });
  if (entry === null || typeof entry !== "object" || Array.isArray(entry))
    return refuse("an entry is an object");
  if (!Object.hasOwn(ENTRIES, entry.kind))
    return refuse("a repair entry is a push, a transient or a giveup");
  const shape = ENTRIES[entry.kind];
  const stray = Object.keys(entry).find((k) => !shape.keys.includes(k));
  if (stray !== undefined)
    return refuse(`${entry.kind} has no key ${JSON.stringify(stray.slice(0, 40))}`);
  if (entry.kind === "push") {
    if (entry.branch !== branch) return refuse("a push reaches the pull request's branch only");
    if (!STAGE_SHA.test(head) || entry.base !== head)
      return refuse("base is not the head this Stage repaired");
    if (!safeRelative(entry.bundle))
      return refuse("the bundle is a relative path inside the outbox");
  }
  return ending === shape.ending ? { ok: true } : refuse("the repair did not pass the checks");
}
