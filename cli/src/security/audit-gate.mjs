// Reporting eligibility on every audit path: both Launchers call it right
// after they resolve the commit they take their trusted files from, and before
// any sandbox, proxy, harness or model, so a new caller of either cannot skip
// it. The policy is read from that commit's Git objects, never the working tree.
// See ADR 0075

import { readReportingPolicy, reportingEligibility } from "./eligibility.mjs";

/** The reporting policy's path at the trusted commit. */
export const POLICY_PATH = ".github/agent-kit/reporting-policy.json";
/** The Launcher's exit code for a refusal. */
export const REFUSED_EXIT = 20;

const PARTS = [".github", ".github/agent-kit", POLICY_PATH];
const FOLDER = "040000";
const FILES = ["100644", "100755"];
const KINDS = ["cli", "orchestrate"];
const UNREADABLE = Object.freeze({ state: "unreadable" });
const ABSENT = Object.freeze({ state: "absent" });

// A runner that throws is a failed command, never a missing path.
function run(runner, args, opts) {
  try {
    return runner("git", args, opts);
  } catch {
    return { status: null };
  }
}

// `{ mode, type, oid }` of the one entry `path` names, null when Git names
// nothing there, or undefined when the listing is not one entry for it.
function entryAt(runner, root, commit, path) {
  const listed = run(runner, ["-C", root, "ls-tree", "--full-tree", "-z", commit, "--", path]);
  if (listed.status !== 0 || typeof listed.stdout !== "string") return undefined;
  const entries = listed.stdout.split("\0").filter((e) => e !== "");
  if (entries.length === 0) return null;
  if (entries.length !== 1) return undefined;
  const tab = entries[0].indexOf("\t");
  if (tab < 0 || entries[0].slice(tab + 1) !== path) return undefined;
  const [mode, type, oid] = entries[0].slice(0, tab).split(" ");
  return { mode, type, oid };
}

/**
 * The reporting policy at `commit`: `absent` only where Git names nothing at
 * the first missing part of its path; `present` with the text of a regular
 * file that is UTF-8; `unreadable` for anything else, a failed command included.
 * @param {{ runner: import("../exec.mjs").Runner, root: string, commit: string }} opts
 * @returns {{ state: "absent" } | { state: "present", text: string } | { state: "unreadable" }}
 */
export function readPolicyAt({ runner, root, commit }) {
  let entry;
  for (const path of PARTS) {
    entry = entryAt(runner, root, commit, path);
    if (entry === null) return ABSENT;
    if (entry === undefined) return UNREADABLE;
    if (path === POLICY_PATH) break;
    if (entry.mode !== FOLDER || entry.type !== "tree") return UNREADABLE;
  }
  if (!FILES.includes(entry.mode) || entry.type !== "blob") return UNREADABLE;
  const blob = run(runner, ["-C", root, "cat-file", "blob", entry.oid], { encoding: "buffer" });
  if (blob.status !== 0 || !Buffer.isBuffer(blob.stdout)) return UNREADABLE;
  try {
    // ignoreBOM keeps a byte order mark in the text, so the policy check refuses it.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(blob.stdout);
    return { state: "present", text };
  } catch {
    return UNREADABLE;
  }
}

/**
 * Whether an audit or Deep scan may start: `{ refused: null }` when the
 * policy is not in force, else `{ refused: reason }`, the result's fixed reason
 * id. An admitted result is refused too: no path can deliver confidentially yet,
 * and none may fall back to Private delivery.
 * @param {{ runner: import("../exec.mjs").Runner, root: string, commit: string, kind?: "cli" | "orchestrate", repositoryId?: number, deepScan: boolean, fixPass: boolean }} opts
 * @returns {{ refused: string | null }}
 */
export function checkAuditPath({
  runner,
  root,
  commit,
  kind = "cli",
  repositoryId,
  deepScan,
  fixPass,
}) {
  if (!KINDS.includes(kind)) throw new TypeError("the audit path's kind is cli or orchestrate");
  const policy = readPolicyAt({ runner, root, commit });
  // A cli run has no source a person could not set, so it takes the policy's own.
  let source = repositoryId ?? null;
  if (kind === "cli") {
    source =
      policy.state === "present" ? (readReportingPolicy(policy.text).doc?.source ?? null) : null;
  }
  const result = reportingEligibility({
    policy,
    run: { kind, source, deep_scan: deepScan, fix_pass: fixPass, email: false },
    kit: {},
    facts: [],
  });
  if (result.outcome === "not-in-force") return { refused: null };
  return { refused: result.outcome === "refused" ? result.reason : "admitted" };
}

/**
 * The one line a Launcher writes for a refusal: the fixed reason id and
 * nothing else of the result.
 * @param {string} reason
 */
export const refusalLine = (reason) => `REFUSED  reporting eligibility: ${reason}`;
