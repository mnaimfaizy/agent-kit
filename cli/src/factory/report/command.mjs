// `agent-kit factory report [--since 30d] [--json] [--gate]`: how the Factory is
// doing, from the tracker alone and the maintainer's own `gh` (ADR 0044). It
// reads and never posts: every `gh` call is a GET or a GraphQL query.
//
// Who the engine is: `github-actions[bot]` (the Workflow engine's identity), or
// AGENT_KIT_FACTORY_IDENTITY when the Factory runs as another login: on the
// Orchestrate engine, the login of the engine's token, which the tracker alone
// cannot name, and which may be the maintainer's own. The report never needs
// the maintainer's login for itself.

import { WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { buildReport } from "./build.mjs";
import { DAY } from "./facts.mjs";
import { loadRecoveryRecords } from "./recovery-load.mjs";
import { readOpenTasks } from "./open-read.mjs";
import { readTracker } from "./reads.mjs";
import { renderJson, renderText } from "./render.mjs";

const SINCE = /^([1-9][0-9]{0,3})d$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** `30d` is 30 days; anything else is not a window. */
export function parseSince(value) {
  const m = SINCE.exec(String(value ?? "30d"));
  return m ? Number(m[1]) : null;
}

/**
 * @param {{
 *   runner: (cmd: string, args: string[]) => { status: number | null, stdout: string, stderr: string },
 *   env: Record<string, string | undefined>,
 *   repo?: string, since?: string, json?: boolean, gate?: boolean,
 *   recoveryRecords?: string, recoveryIdentity?: string,
 *   clock?: () => number,
 *   out: (line: string) => void, err: (line: string) => void,
 * }} io
 * @returns {number} 0 reported, 1 a read failed, 2 not runnable
 */
export function runFactoryReport({
  runner,
  env,
  repo,
  since,
  json = false,
  gate = false,
  recoveryRecords,
  recoveryIdentity,
  clock = Date.now,
  out,
  err,
}) {
  const days = parseSince(since);
  if (days === null) {
    err(`factory report: --since is a number of days such as 30d, got ${JSON.stringify(since)}`);
    return 2;
  }
  const gh = (args) => runner("gh", args);
  let slug = repo ?? env.GITHUB_REPOSITORY;
  if (!slug) {
    const view = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
    if (view.status === 0) slug = view.stdout.trim();
  }
  if (!slug || !REPO.test(slug)) {
    err(`factory report: no repository (pass --repo owner/name), got ${JSON.stringify(slug)}`);
    return 2;
  }
  const identity = env.AGENT_KIT_FACTORY_IDENTITY || WORKFLOW_IDENTITY;
  const now = clock();
  let read;
  try {
    // With --json the one thing on stdout is the report, so progress goes nowhere.
    read = readTracker({
      gh,
      repo: slug,
      since: now - days * DAY,
      env,
      identity,
      log: json ? () => {} : out,
    });
  } catch (error) {
    err(`factory report: ${error.message}`);
    return 1;
  }
  Object.assign(read, readOpenTasks({ gh, repo: slug }));
  if (recoveryRecords !== undefined) {
    // The pull request comments the tasks carry are where the recovery identity's decision lines are.
    const comments = (read.issues ?? []).flatMap((i) =>
      (i.pulls ?? []).flatMap((p) => p.comments ?? []),
    );
    const loaded = loadRecoveryRecords({
      path: recoveryRecords,
      now,
      days,
      recoveryIdentity,
      comments,
    });
    if (loaded.refusal) {
      err(`factory report: --recovery-records: ${loaded.refusal}`);
      return 2;
    }
    read.recoveryRecords = loaded.report;
  }
  const report = buildReport(read, { repo: slug, identity, recoveryIdentity, now, days, gate });
  out(json ? renderJson(report) : renderText(report));
  return 0;
}
