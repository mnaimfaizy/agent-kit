// `agent-kit factory sweep`: one sweep of this repository's factory issues, by
// hand. It is the same module the Workflow engine's bundle runs, over the CLI's
// own `gh` (the runner's allowlist reaches only `git` and `gh`).
//
// Who the Claims are written as: the login `gh` is signed in as. A sweep run by
// hand therefore writes Claims that a sweep run in Actions (as
// `github-actions[bot]`) does not recognise. A repository has one engine, and
// one writer of Claims at a time: use --dry-run to look without writing.

import { runFromEnvironment } from "./run.mjs";

/**
 * @param {{
 *   runner: (cmd: string, args: string[]) => { status: number | null, stdout: string, stderr: string },
 *   env: Record<string, string | undefined>,
 *   repo?: string,
 *   dryRun?: boolean,
 *   clock?: () => number,
 *   nonce?: (issue: number, attempt: number) => string,
 *   out: (line: string) => void,
 *   err: (line: string) => void,
 * }} io
 * @returns {number} the exit code
 */
export function runFactorySweep({ runner, env, repo, dryRun, clock, nonce, out, err }) {
  const gh = (args) => runner("gh", args);
  let slug = repo ?? env.GITHUB_REPOSITORY;
  if (!slug) {
    const view = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
    if (view.status === 0) slug = view.stdout.trim();
  }
  let identity = env.AGENT_KIT_FACTORY_IDENTITY;
  if (!identity) {
    const who = gh(["api", "user", "--jq", ".login"]);
    if (who.status !== 0) {
      err(
        `factory sweep: gh could not tell who you are (gh api user): ${who.stderr.trim().slice(0, 200)}`,
      );
      return 1;
    }
    identity = who.stdout.trim();
  }
  // The Kill switch: the environment first, else the repository variable.
  let enabled = env.AGENT_KIT_FACTORY_ENABLED;
  if (enabled === undefined && slug) {
    const variable = gh([
      "api",
      `repos/${slug}/actions/variables/AGENT_KIT_FACTORY_ENABLED`,
      "--jq",
      ".value",
    ]);
    if (variable.status === 0) enabled = variable.stdout.replace(/\n$/, "");
  }
  return runFromEnvironment({
    gh,
    env: { ...env, ...(enabled === undefined ? {} : { AGENT_KIT_FACTORY_ENABLED: enabled }) },
    repo: slug,
    identity,
    dryRun,
    ...(clock ? { clock } : {}),
    ...(nonce ? { nonce } : {}),
    out,
    err,
  });
}
