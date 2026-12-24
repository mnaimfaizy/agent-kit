// The security Stage's check, a pure function from the audit's result to the
// `factory/security` status. A public status must never leak a vulnerability,
// so its description is one of a few fixed strings with no count, severity or
// link, and finding text goes only to the private draft advisory. It also reads
// the two notes the publish step leaves on the issue, which name commits only.
// See ADR 0035
// Fixtures: scripts/fixtures/factory/security/.

import { refusalDescription } from "./refusal.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "../sweep/marker-version.mjs";
import { STAGE_CHECK_CONTEXTS } from "./stage-check.mjs";

export const SECURITY_CONTEXT = STAGE_CHECK_CONTEXTS.security;
export const SECURITY_PASSED = "passed";
export const SECURITY_HELD = "held for a maintainer";
export const SECURITY_FIXED = "fixed on next head";
export const SECURITY_NO_RESULT = "no audit result";

/** The reusable's words for a valid result; `incomplete` and any other word are none. */
const VALID_RESULTS = new Set(["clean", "held", "fixed", "suggest"]);

/**
 * The security Stage check.
 * @param {{ started?: boolean, jobResult?: string, auditResult?: string, fixPushed?: boolean, refused?: string }} input
 *   `started`: the Stage has just begun, no result yet. Otherwise `jobResult` is
 *   the audit job's own result (`success`, `failure`, `cancelled`, `skipped`) and
 *   `auditResult` the reusable's bare verdict output (`clean`, `held`, `fixed`,
 *   `suggest` or `incomplete`), and `fixPushed` whether the publish step pushed the patch.
 *   `refused` is the reusable's `refused` output: a value of the closed list is an
 *   `error` with its description, whatever else is passed; any other value is ignored.
 * @returns {{ context: string, state: "pending" | "success" | "failure" | "error", description: string }}
 */
export function securityStageCheck({
  started = false,
  jobResult,
  auditResult,
  fixPushed = false,
  refused = "",
} = {}) {
  const check = (state, description) => ({ context: SECURITY_CONTEXT, state, description });
  if (started) return check("pending", "security started");
  const refusal = refusalDescription(refused);
  if (refusal) return check("error", refusal);
  // Only the exact pair passes. Nothing the audit or its inputs say reaches the text.
  if (jobResult === "success" && auditResult === "clean") return check("success", SECURITY_PASSED);
  if (jobResult === "success" && auditResult === "fixed" && fixPushed === true) {
    return check("failure", SECURITY_FIXED);
  }
  if (jobResult !== "success" || !VALID_RESULTS.has(auditResult)) {
    return check("failure", SECURITY_NO_RESULT);
  }
  return check("failure", SECURITY_HELD);
}

/** The Claim nonce a status's link names as its fragment, if it names one. */
export function linkedClaim(targetUrl) {
  const at = String(targetUrl ?? "").indexOf("#");
  const nonce = at === -1 ? "" : String(targetUrl).slice(at + 1);
  return /^[A-Za-z0-9._:+-]+$/.test(nonce) ? nonce : undefined;
}

/** Whether a Stage check the sweep read says the run left no valid result. */
export function securityNoResult(check) {
  return check?.state === "failure" && check.description === SECURITY_NO_RESULT;
}

/** Whether a Stage check the sweep read says a fix replaced that head. */
export function securityFixed(check) {
  return check?.state === "failure" && check.description === SECURITY_FIXED;
}

/** The publish step's note, written before its push, that `next` goes on top of the audited `head`. */
export const securityFixMarker = (head, next) =>
  `<!-- factory:security-fix${VERSION_TOKEN} head=${head} next=${next} -->`;

/** The publish step's note that `head` has review suggestions a person has to apply. */
export const securitySuggestMarker = (head) =>
  `<!-- factory:security-suggest${VERSION_TOKEN} head=${head} -->`;

const SECURITY_NOTE = new RegExp(
  `^<!-- factory:security-(fix|suggest)${VERSION_PATTERN} head=([0-9a-f]{40})(?: next=([0-9a-f]{40}))? -->`,
);

/**
 * The publish step's notes among an issue's comments, the engine's alone, oldest first.
 * @param {Array<{ id: string | number, author: string, body: string }>} comments
 * @param {(login: string) => boolean} isEngine
 * @returns {{ fixes: Array<{ commentId: number, head: string, next: string }>, suggestions: Array<{ commentId: number, head: string }> }}
 */
export function securityNotes(comments, isEngine) {
  const fixes = [];
  const suggestions = [];
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const note = SECURITY_NOTE.exec(String(comment.body));
    if (!note) continue;
    const [, kind, head, next] = note;
    const commentId = Number(comment.id);
    if (kind === "fix" && next) fixes.push({ commentId, head, next });
    if (kind === "suggest") suggestions.push({ commentId, head });
  }
  return { fixes, suggestions };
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
