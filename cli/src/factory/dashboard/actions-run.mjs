// A Stage's Actions run on the Workflow engine, found the way `cancelStage()` finds it: the
// Caller is `callerFile(stage)`, and the run is the one `isClaimRun()` accepts, whose
// `display_title` ends with exactly ` claim=<nonce>`. Both come from the engine module, so the
// dashboard and `cancelStage()` share one rule. The dashboard only reads; it never cancels.

import { callerFile, isClaimRun } from "../engine/workflow-engine.mjs";

// The name reaches the Caller's file name and the dispatch path, so it stays a plain slug.
const STAGE = /^[a-z]+(?:-[a-z]+)*$/;
const NONCE = /^[A-Za-z0-9._:+-]+$/;

/** The REST path that lists a Caller's recent runs. A read: GET only. */
export function runsPath(repo, stage) {
  if (!STAGE.test(stage)) throw new Error(`not a Stage name: ${JSON.stringify(stage)}`);
  return `repos/${repo}/actions/workflows/${callerFile(stage)}/runs?per_page=100`;
}

const isRunOfClaim = (run, claim) => NONCE.test(String(claim)) && isClaimRun(run, claim);

const GITHUB = /^https:\/\/github\.com\//;

/**
 * The run a Claim started, as the page shows it, from a list of a Caller's runs.
 * @returns {{ id: number, status: string, conclusion: string | null, url: string | null } | null}
 */
export function runOfClaim(runs, claim) {
  const run = (runs ?? []).find((r) => isRunOfClaim(r, claim));
  if (!run) return null;
  return {
    id: Number(run.id),
    status: String(run.status ?? "unknown"),
    conclusion: run.conclusion ?? null,
    url: typeof run.html_url === "string" && GITHUB.test(run.html_url) ? run.html_url : null,
  };
}
