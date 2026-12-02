// One sweep from an environment: the module `agent-kit factory sweep` and the
// Workflow engine's bundle both call. It resolves the repository, the Kill
// switch and the clock, builds the GitHub tracker and the Workflow engine over
// the `gh` function it is given, and runs the shell once.

import { createWorkflowEngine, WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { createGithubTracker } from "../tracker/github.mjs";
import { runSweep } from "./shell.mjs";

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * @param {{
 *   gh: (args: string[]) => { status: number | null, stdout: string, stderr: string },
 *   env: Record<string, string | undefined>,
 *   repo?: string,
 *   identity?: string,
 *   dryRun?: boolean,
 *   clock?: () => number,
 *   nonce?: (issue: number, attempt: number) => string,
 *   out: (line: string) => void,
 *   err: (line: string) => void,
 * }} io
 * @returns {number} exit code: 0 swept (or drained), 1 an action failed, 2 not runnable
 */
export function runFromEnvironment({
  gh,
  env,
  repo,
  identity,
  dryRun = false,
  clock = Date.now,
  nonce,
  out,
  err,
}) {
  const slug = repo ?? env.GITHUB_REPOSITORY;
  if (!slug || !REPO.test(slug)) {
    err(
      `factory sweep: no repository (pass --repo owner/name or set GITHUB_REPOSITORY), got ${JSON.stringify(slug)}`,
    );
    return 2;
  }
  const tracker = createGithubTracker({ gh, repo: slug });
  let ref;
  const engine = createWorkflowEngine({
    gh,
    repo: slug,
    ref: () => (ref ??= tracker.defaultBranch()),
    identity: identity ?? env.AGENT_KIT_FACTORY_IDENTITY ?? WORKFLOW_IDENTITY,
  });
  const run = env.GITHUB_RUN_ID ?? `local-${Math.floor(clock() / 1000)}`;
  const { results } = runSweep({
    tracker,
    engine,
    killSwitch: env.AGENT_KIT_FACTORY_ENABLED,
    clock,
    run,
    nonce:
      nonce ??
      ((issue, attempt) => `${issue}-${attempt}-${globalThis.crypto.randomUUID().slice(0, 8)}`),
    dryRun,
    log: out,
  });
  for (const { action, status, error } of results) {
    if (action.type === "notice") continue;
    out(
      `${status}: ${action.type}${action.issue ? ` #${action.issue}` : ""}${describe(action)}${error ? ` (${error})` : ""}`,
    );
  }
  const failed = results.filter((r) => r.status === "failed").length;
  out(
    `factory sweep: ${results.filter((r) => r.action.type !== "notice").length} actions, ${failed} failed`,
  );
  return failed ? 1 : 0;
}

function describe(action) {
  switch (action.type) {
    case "set-state":
      return ` ${action.from} -> ${action.to}`;
    case "start-stage":
      return ` ${action.stage} attempt ${action.attempt}`;
    case "claim":
      return ` ${action.claim.stage} attempt ${action.claim.attempt}`;
    default:
      return "";
  }
}
