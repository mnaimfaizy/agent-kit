// The Stage check, shared by every Stage (ADR 0035): a commit status whose
// context is `factory/<stage>`, written by a trusted step and read back by its
// creator. This file is the plain part the review, QA and security checks share:
// what a valid check is, how it is written, and how the sweep reads one. It
// decides nothing about a Stage's result: each Stage's own function does that
// (checks/review.mjs). Contract suite: scripts/factory-check-review.static.test.mjs.

export const STAGE_CHECK_CONTEXTS = Object.freeze({
  review: "factory/review",
  qa: "factory/qa",
  security: "factory/security",
});

/** `pending` at the start, `success` or `failure` from a valid result, `error` with none. */
export const STAGE_CHECK_STATES = Object.freeze(["pending", "success", "failure", "error"]);

/** GitHub cuts a status description at 140 characters; the check is never longer. */
export const STAGE_CHECK_DESCRIPTION_CAP = 140;

export const STAGE_SHA = /^[0-9a-f]{40}$/;
export const STAGE_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** A check that may be written: a known context, a known state, a short plain line. */
export function validStageCheck({ context, state, description }) {
  if (!Object.values(STAGE_CHECK_CONTEXTS).includes(context)) return false;
  if (!STAGE_CHECK_STATES.includes(state)) return false;
  return (
    typeof description === "string" &&
    description.length > 0 &&
    description.length <= STAGE_CHECK_DESCRIPTION_CAP &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(description)
  );
}

/**
 * Writes one Stage check on a commit, with the trusted step's token. It throws
 * on a check that is not valid, so nothing malformed ever reaches the tracker.
 * @param {{ gh: (args: string[]) => { status: number | null, stdout: string, stderr: string }, repo: string, sha: string, check: { context: string, state: string, description: string }, targetUrl?: string }} input
 */
export function writeStageCheck({ gh, repo, sha, check, targetUrl }) {
  if (!STAGE_REPO.test(repo)) throw new Error(`not a repository: ${JSON.stringify(repo)}`);
  if (!STAGE_SHA.test(sha)) throw new Error(`not a commit sha: ${JSON.stringify(sha)}`);
  if (!validStageCheck(check)) {
    throw new Error(`not a valid Stage check: ${JSON.stringify(check)}`);
  }
  const args = [
    "api",
    // The fields below make it a POST: gh's default for a call that has any.
    `repos/${repo}/statuses/${sha}`,
    "-f",
    `state=${check.state}`,
    "-f",
    `context=${check.context}`,
    "-f",
    `description=${check.description}`,
  ];
  if (targetUrl) {
    if (!/^https:\/\/[^\s]+$/.test(targetUrl)) throw new Error("target url is not an https url");
    args.push("-f", `target_url=${targetUrl}`);
  }
  const result = gh(args);
  if (result.status !== 0) {
    throw new Error(
      `writing ${check.context} failed: ${String(result.stderr).trim().slice(0, 300)}`,
    );
  }
}

/**
 * A head's Stage check as the sweep may trust it: the newest status of
 * `context` whose creator is the engine's identity. A status of that context
 * from anyone else is ignored, as if it were not there. `statuses` is the
 * tracker's read for the head, `[{ context, state, creator }]`, newest first.
 * @returns {{ state: string, description: string, createdAt?: string } | null}
 */
export function engineStageCheck(statuses, context, isEngine) {
  for (const status of statuses ?? []) {
    if (status?.context !== context) continue;
    if (!isEngine(status.creator)) continue;
    if (!STAGE_CHECK_STATES.includes(status.state)) return null;
    return {
      state: status.state,
      description: String(status.description ?? ""),
      ...(status.createdAt === undefined ? {} : { createdAt: status.createdAt }),
    };
  }
  return null;
}
