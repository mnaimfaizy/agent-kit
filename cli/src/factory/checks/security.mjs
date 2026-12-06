// The security Stage's check (spec #500, the security Stage; ADR 0035): a pure
// function from the audit's result to the `factory/security` Stage check. The
// audit's findings go only to the private draft advisory, so this check says
// nothing about them: its description is exactly one of two plain strings,
//
//   passed                  the audit ran and reported nothing
//   held for a maintainer   anything else: findings, or an audit that could not run
//
// with no count, severity or link, because a public commit status must never
// leak a vulnerability. The check is `pending` at the start, `success` only when
// the audit job succeeded and its result output is exactly `clean`, and
// `failure` otherwise. An audit that cannot run for a reason outside the refusal
// list is held like one that found something, so the two look alike on the head,
// and it counts an Attempt. The exception is a refusal (#687, #684): a Stage
// refused before the Launcher started for a reason only a maintainer can fix is
// `error` with a fixed description from the closed list (checks/refusal.mjs,
// `needs advisories token`, `needs threat pack`), which names no finding because
// none was looked for; the sweep pauses the task and counts no Attempt. Fixtures:
// scripts/fixtures/factory/security/; contract suite:
// scripts/factory-check-security.test.mjs.

import { refusalDescription } from "./refusal.mjs";
import { STAGE_CHECK_CONTEXTS } from "./stage-check.mjs";

export const SECURITY_CONTEXT = STAGE_CHECK_CONTEXTS.security;
export const SECURITY_PASSED = "passed";
export const SECURITY_HELD = "held for a maintainer";

/**
 * The security Stage check.
 * @param {{ started?: boolean, jobResult?: string, auditResult?: string }} input
 *   `started`: the Stage has just begun, no result yet. Otherwise `jobResult` is
 *   the audit job's own result (`success`, `failure`, `cancelled`, `skipped`) and
 *   `auditResult` the reusable's bare verdict output (`clean` or `held`).
 *   `refused` is the reusable's `refused` output: a value of the closed list is an
 *   `error` with its description, whatever else is passed; any other value is ignored.
 * @returns {{ context: string, state: "pending" | "success" | "failure" | "error", description: string }}
 */
export function securityStageCheck({ started = false, jobResult, auditResult, refused = "" } = {}) {
  const check = (state, description) => ({ context: SECURITY_CONTEXT, state, description });
  if (started) return check("pending", "security started");
  const refusal = refusalDescription(refused);
  if (refusal) return check("error", refusal);
  // Only the exact pair passes. Nothing the audit or its inputs say reaches the text.
  if (jobResult === "success" && auditResult === "clean") return check("success", SECURITY_PASSED);
  return check("failure", SECURITY_HELD);
}

/**
 * Whether a Stage check the sweep read (`engineStageCheck`) is a security pass:
 * the engine's `success` whose description is exactly `passed`, or `passed` with
 * the carry-over suffix (ADR 0035). A success with any other text is not one.
 * @param {{ state: string, description: string } | null | undefined} check
 */
export function securityPassed(check) {
  return (
    check?.state === "success" &&
    /^passed(?: \(carried from [0-9a-f]{7}\))?$/.test(check.description)
  );
}
