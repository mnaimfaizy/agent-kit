// The one module that calls the run reader and Execution authority, so that
// every reader of a security result asks the same function. The host reader is
// handed in by the Orchestrate engine, so that the Dispatcher's bundle does not
// hold it. The sweep asks it; no gate does yet.
// See ADR 0035

import { linkedClaim } from "../checks/security.mjs";
import { parseClaimBase, parseClaimHead } from "../sweep/security-hold.mjs";
import { executionAuthority } from "./attribution.mjs";
import { createTrustedReads } from "./trusted-reads.mjs";
import { readWorkflowRun } from "./workflow-run.mjs";

// A caller makes one set of reads for one sweep and hands it in as `deps.reads`.
export const createEvidenceReads = createTrustedReads;

/** How long an answer that may still come is waited for. */
const EVIDENCE_WAIT_MS = 2 * 3_600_000;
const EVIDENCE_NONCE = /^[A-Za-z0-9._:+-]+$/;
/** An approved version or an archive that no item can name. */
const EVIDENCE_NONE = "none";
const EVIDENCE_PENDING = ["start-record", "teardown"];

const NOT_ASKED_FOR = Object.freeze({ state: "not-in-force" });
const waits = (running, reached, overdue = false) =>
  Object.freeze({ state: "wait", running, reached, overdue });
const judged = (facts) => Object.freeze({ state: "judged", ...facts });
/** No answer can come any more. `item` is what a reader found, if it found one. */
const settled = (reason, item, executed) =>
  judged({
    authority: "unattributed",
    delivery: "unconfirmed",
    completed: item?.completed ?? null,
    executed,
    result: "no-pass",
    reason,
  });

const isTime = (v) => typeof v === "string" && !Number.isNaN(Date.parse(v));
const claimEnd = (claim) => Date.parse(claim.originalExpires ?? claim.expires);

/**
 * Whether the Claim's own values are in the engine's reader's form. They can
 * come from an edited comment, and a reader throws on an input out of its form.
 */
const isReadable = ({ engine, stage, claim, attempt, run, createdAt, expires, originalExpires }) =>
  stage === "security" &&
  isTime(createdAt) &&
  isTime(originalExpires ?? expires) &&
  EVIDENCE_NONCE.test(claim) &&
  (engine !== "workflow" ||
    (typeof attempt === "number" && attempt > 0 && typeof run === "string"));

/** The call of the engine's reader for this Claim. */
function readerOf(deps, input, revision) {
  const { claim, issue, source, repository, branch } = input;
  if (claim.engine === "workflow") {
    const run = { repository, source, branch, issue, claim, revision };
    const { approvalAt } = deps.reads;
    return () => readWorkflowRun({ gh: deps.gh, wait: deps.wait, approvalAt }, run);
  }
  const { host } = deps;
  return () =>
    host.read({
      claim,
      issue,
      source,
      revision,
      stateDir: host.stateDir,
      host: host.settings,
    });
}

/** The function over `judge`, which takes `executionAuthority`'s input. */
function answerWith(judge, deps, input) {
  const { issue, source, branch, claim, body, head, status, policy, carry } = input;
  const { host } = deps;
  const log = (reason) => deps.log(`security evidence: issue #${issue}: ${reason}`);
  const waiting = (reason, running, reached = true, overdue = false) => {
    log(reason);
    return waits(running, reached, overdue);
  };
  // Whether the audit was executed, as far as anything shows it: false only where nothing ran.
  let executed = null;
  const final = (reason, item) => {
    log(reason);
    return settled(reason, item, executed);
  };

  if (!["absent", "private", "confidential"].includes(policy?.state)) {
    return waiting("policy-unread", false, false);
  }
  const base = parseClaimBase(body);
  const inForce =
    policy.state === "confidential" ||
    base !== undefined ||
    Boolean(host && claim && host.recorded(claim.claim));
  if (!inForce) return NOT_ASKED_FOR;

  if (!claim) return final("no-claim");
  // The engine holds the lease and reads before it starts anything, so a Claim that it neither
  // records nor runs had no audit. Neither a reader nor the host's settings are needed for that.
  // A void Claim's nonce proves nothing, so neither does the lack of a record under it.
  if (host && claim.engine === "orchestrate") {
    if (host.recorded(claim.claim) || host.running(claim.claim)) executed = true;
    else if (!claim.voided) {
      executed = false;
      return final("record-missing");
    }
  }
  if (claim.voided) return final("claim-void");
  const claimHead = parseClaimHead(body);
  if (claimHead === undefined || base === undefined) return final("claim-lines");
  if (claim.engine !== (host ? "orchestrate" : "workflow")) {
    return waiting("other-engine", false, false);
  }
  const revision = { mode: "pr", head: claimHead, base };
  if (!isReadable(claim)) return final("claim-form");
  const read = readerOf(deps, input, revision);

  const isOver = (from) => deps.now >= from + EVIDENCE_WAIT_MS;
  /** Waits until two hours after `from`, and then settles on `item`. */
  const until = (from, reason, running, item) =>
    isOver(from) ? final(reason, item) : waiting(reason, running);
  if (host?.running(claim.claim)) return until(claimEnd(claim), "running", true);

  const found = read();
  const { item } = found;
  executed ??= found.executed ?? null;
  /** A read that failed: overdue once two hours have gone by since the run's end, if known. */
  const unread = () =>
    waiting("unread", false, true, isOver(found.ended === true ? item.at : claimEnd(claim)));
  if (found.reason === "unread") return unread();
  // Only the workflow's reader says so: the host's finds no run that goes on.
  if (found.ended === false) return until(claimEnd(claim), "running", true, item);
  if (EVIDENCE_PENDING.includes(found.reason)) {
    return until(claimEnd(claim), found.reason, false);
  }
  if (!item) return final(found.reason);

  let destination = found.destination;
  // On the host the item's own digest is asked for: its reader proved the version already.
  let implementation = item.implementation?.startsWith("sha256:")
    ? item.implementation
    : EVIDENCE_NONE;
  if (!host) {
    // The default branch says whether any version is approved now; the run's own commit says
    // which one, so that an audit under an earlier version still counts after an update.
    const current = deps.reads.approvalAt();
    const approved = deps.reads.approvalAt(found.commit);
    const then = deps.reads.policyAt(found.commit);
    if ([current, approved, then.state].includes("unread")) return unread();
    if (then.state !== "confidential") return final("not-confidential", item);
    destination = then.destination;
    implementation = current === null ? EVIDENCE_NONE : (approved ?? EVIDENCE_NONE);
  }
  if (item.completed && !isOver(item.at)) {
    if (found.receipt === null) return waiting("no-receipt", false);
    // The publisher's note can come a moment after its receipt.
    if (found.reason === "implementation-unproven") return waiting(found.reason, false);
  }

  const { released } = claim;
  const authority = judge({
    applicability: {
      delivery: "confidential",
      profile: claim.engine,
      destination,
      head,
      claim: claim.claim,
    },
    task: { issue, source },
    revision,
    implementation,
    claim: {
      issue,
      engine: claim.engine,
      claim: claim.claim,
      stage: claim.stage,
      created: Date.parse(claim.createdAt),
      expires: claimEnd(claim),
      voided: false,
      ...(released === undefined ? {} : { released }),
    },
    execution: [
      item,
      ...(status ? [{ kind: "status", claim: linkedClaim(status.targetUrl) ?? null }] : []),
    ],
    // Both readers hold a repeated run, so the one they found is the first.
    attempt: { newest: 1 },
    delivery: found.receipt,
    carry,
  });
  let result = "no-pass";
  if (authority.decision === "progress" && found.result === "pass") result = "pass";
  else if (found.result === "held") result = "held";
  const reason = authority.reason ?? "progress";
  log(reason);
  return judged({
    authority: authority.authority,
    delivery: authority.delivery,
    completed: item.completed,
    executed,
    result,
    reason,
  });
}

/**
 * Test only: the function over another Execution authority. Only suites under
 * scripts/ may call it; a static test fails on any other caller.
 */
export function createSecurityEvidence({ judge }) {
  return (deps, input) => answerWith(judge, deps, input);
}

/**
 * What the evidence of one security result says.
 * @param {{ gh: Function, wait: (tried: number) => void,
 *   reads: ReturnType<typeof import("./trusted-reads.mjs").createTrustedReads>,
 *   now: number, log: (line: string) => void,
 *   host?: { read: Function, recorded: (claim: string) => boolean, running: (claim: string) => boolean,
 *     stateDir: string, settings: object } }} deps
 *   `reads` are one sweep's, so that each commit is read once, and `host` is the
 *   Orchestrate engine's alone.
 * @param {{ repository: string, source: number, branch: string, issue: number, claim: object | null,
 *   body: string, head: string, status: object | null,
 *   policy: { state: string }, carry: object | null }} input
 *   `claim` is as `claimsOf` gives it and `body` its comment's, `head` is the judged head,
 *   `status` the engine's newest security status on it and `policy` the default branch's.
 * @returns {{ state: "not-in-force" }
 *   | { state: "wait", running: boolean, reached: boolean, overdue: boolean }
 *   | { state: "judged", authority: "attributed" | "unattributed", delivery: "confirmed" | "unconfirmed",
 *       completed: boolean | null, executed: boolean | null, result: "pass" | "held" | "no-pass", reason: string }}
 */
export const securityEvidence = createSecurityEvidence({ judge: executionAuthority });
