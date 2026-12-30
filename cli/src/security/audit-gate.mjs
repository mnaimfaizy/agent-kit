// Reporting eligibility on every audit path: both Launchers call it right
// after they resolve the commit they take their trusted files from, and before
// any sandbox, proxy, harness or model, so a new caller of either cannot skip
// it. The policy is read from that commit's Git objects, never the working tree.
// See ADR 0075

import { readReportingPolicy, reportingEligibility } from "./eligibility.mjs";
import { readPolicyAt } from "./policy-at.mjs";

export { POLICY_PATH, readPolicyAt } from "./policy-at.mjs";

/** The Launcher's exit code for a refusal. */
export const REFUSED_EXIT = 20;

const KINDS = ["cli", "orchestrate"];

// The check behind `checkAuditPath` and the test-only gate, over the
// eligibility function and the facts each is bound to.
function check(
  { runner, root, commit, kind = "cli", repositoryId, deepScan, fixPass, proof, handover },
  eligibility,
  facts,
) {
  if (!KINDS.includes(kind)) throw new TypeError("the audit path's kind is cli or orchestrate");
  if (proof !== undefined && kind !== "cli") {
    throw new TypeError("a run with a Start proof takes no other kind");
  }
  const policy = readPolicyAt({ runner, root, commit });
  const { doc } = policy.state === "present" ? readReportingPolicy(policy.text) : {};
  const { source, commit: kitCommit } = proof ?? {
    // A cli run has no source a person could not set, so it takes the policy's own.
    source: (kind === "cli" ? doc?.source : repositoryId) ?? null,
  };
  const result = eligibility({
    policy,
    run: {
      kind: proof === undefined ? kind : "workflow",
      source,
      deep_scan: deepScan,
      fix_pass: fixPass,
      email: false,
    },
    kit: proof === undefined ? {} : { commit: kitCommit },
    facts,
  });
  if (result.outcome === "not-in-force") return { refused: null };
  if (result.outcome === "refused") return { refused: result.reason };
  const handsOver = kind === "orchestrate" && handover === true;
  if (proof === undefined && !handsOver) return { refused: "admitted" };
  return {
    refused: null,
    admitted: Object.freeze({ destination: doc.destination.id, keys: doc.transfer_keys }),
  };
}

/**
 * Whether an audit or Deep scan may start: `{ refused: null }` when the
 * policy is not in force, else `{ refused: reason }`, the result's fixed reason
 * id. `proof` is a Start proof that passed, and only it makes the run's kind
 * `workflow`. `handover` says that an engine's run can hand its sealed report
 * over. With either, an admitted run also gives `admitted`, the destination
 * and the key set of the policy it was admitted under. Without one it is
 * refused, since it can neither deliver confidentially nor fall back to Private
 * delivery.
 * @param {{ runner: import("../exec.mjs").Runner, root: string, commit: string, kind?: "cli" | "orchestrate", repositoryId?: number, deepScan: boolean, fixPass: boolean, proof?: { source: number, commit: string }, handover?: boolean }} opts
 * @returns {{ refused: string | null, admitted?: { destination: number, keys: object } }}
 */
export function checkAuditPath(opts) {
  return check(opts, reportingEligibility, []);
}

/**
 * Test only: `checkAuditPath` over another eligibility function and facts.
 * Only suites under scripts/ may call it; a static test fails on any other
 * caller.
 * @param {{ eligibility: typeof reportingEligibility, facts: { id: string, value: boolean | "unknown" }[] }} options
 * @returns {typeof checkAuditPath}
 */
export function createAuditGate({ eligibility, facts }) {
  return (opts) => check(opts, eligibility, facts);
}

/**
 * The one line a Launcher writes for a refusal: the fixed reason id and
 * nothing else of the result.
 * @param {string} reason
 */
export const refusalLine = (reason) => `REFUSED  reporting eligibility: ${reason}`;
