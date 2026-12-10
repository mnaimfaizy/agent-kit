// The security Stage's check (spec #500, the security Stage; ADR 0035, amended
// by ADR 0055): a pure function from the audit's result to the `factory/security`
// Stage check. The audit's finding text goes only to the private draft advisory,
// so this check says nothing about it: its description is exactly one of three
// plain strings,
//
//   passed                  the audit ran and found nothing the pull request introduced
//   fixed on next head      it did, and the Fix pass's patch has been pushed
//   held for a maintainer   anything else: findings, or an audit that could not run
//
// with no count, severity or link, because a public commit status must never
// leak a vulnerability. The check is `pending` at the start, `success` only when
// the audit job succeeded and its result output is exactly `clean`, and
// `failure` otherwise. `fixed on next head` is written only on a head a fix has
// replaced: the result is `fixed` and the publish step says it pushed. An audit
// that cannot run for a reason outside the refusal list is held like one that
// found something, so the two look alike on the head, and it counts an Attempt.
// The exception is a refusal (#687, #684): a Stage refused before the Launcher
// started for a reason only a maintainer can fix is `error` with a fixed
// description from the closed list (checks/refusal.mjs, `needs advisories
// token`, `needs threat pack`), which names no finding because none was looked
// for; the sweep pauses the task and counts no Attempt. Fixtures:
// scripts/fixtures/factory/security/; contract suite:
// scripts/factory-check-security.test.mjs.
//
// The two notes the publish step leaves on the task's issue are here too, since
// the sweep reads them: which head a fix replaced, and which head has review
// suggestions waiting for a person. Both name commits and nothing else.

import { refusalDescription } from "./refusal.mjs";
import { VERSION_PATTERN, VERSION_TOKEN } from "../sweep/marker-version.mjs";
import { STAGE_CHECK_CONTEXTS } from "./stage-check.mjs";

export const SECURITY_CONTEXT = STAGE_CHECK_CONTEXTS.security;
export const SECURITY_PASSED = "passed";
export const SECURITY_HELD = "held for a maintainer";
export const SECURITY_FIXED = "fixed on next head";

/**
 * The security Stage check.
 * @param {{ started?: boolean, jobResult?: string, auditResult?: string, fixPushed?: boolean, refused?: string }} input
 *   `started`: the Stage has just begun, no result yet. Otherwise `jobResult` is
 *   the audit job's own result (`success`, `failure`, `cancelled`, `skipped`) and
 *   `auditResult` the reusable's bare verdict output (`clean`, `held`, `fixed`
 *   or `suggest`), and `fixPushed` whether the publish step pushed the patch.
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
  return check("failure", SECURITY_HELD);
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
