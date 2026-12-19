// `agent-kit factory stop`: stops the Factory at once, as `gh run cancel` would
// (docs/factory/pause.md). It lists the queued and running runs of the
// Dispatcher and of each Stage Caller and cancels them, Dispatcher first so that
// it cannot start another Stage. It reads and cancels runs only: it releases no
// Claim, moves no label and never sets the Kill switch (no command does). It
// runs `gh run list` and `gh run cancel`, so it needs no write through `gh api`.

import { callerFile } from "../engine/workflow-engine.mjs";
import { FACTORY_STAGES } from "../stages.mjs";

// Its Caller workflow arrives with the Stage that runs it; a stop cannot dispatch or cancel a file that is not there.
const CALLERLESS_STAGES = Object.freeze(["ci-repair"]);

/** The workflows a stop reaches: the Dispatcher, then each Stage's Caller and the merge gate's. */
export const STOP_WORKFLOWS = Object.freeze([
  "factory-dispatcher.yml",
  ...FACTORY_STAGES.filter((stage) => !CALLERLESS_STAGES.includes(stage)).map(callerFile),
  "factory-merge.yml",
]);

/** The run states that are still going or about to. */
export const STOP_STATUSES = Object.freeze([
  "queued",
  "in_progress",
  "waiting",
  "requested",
  "pending",
]);

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const short = (text) => String(text).trim().slice(0, 300);

/**
 * @param {{
 *   gh: (args: string[]) => { status: number | null, stdout: string, stderr: string },
 *   repo?: string,
 *   env: Record<string, string | undefined>,
 *   local?: { holder: (slug: string) => { pid: number, host: string } | null, host: string, kill: (pid: number) => void },
 *   out: (line: string) => void,
 *   err: (line: string) => void,
 * }} io
 * @returns {number} 0 stopped (or nothing to stop), 1 a read or a cancel failed, 2 not runnable
 */
export function runFactoryStop({ gh, repo, env, local, out, err }) {
  let slug = repo ?? env.GITHUB_REPOSITORY;
  if (!slug) {
    const view = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
    if (view.status === 0) slug = view.stdout.trim();
  }
  if (!slug || !REPO.test(slug)) {
    err(
      `factory stop: no repository (pass --repo owner/name or run it in a clone), got ${JSON.stringify(slug)}`,
    );
    return 2;
  }
  let failed = 0;
  let cancelled = 0;
  for (const workflow of STOP_WORKFLOWS) {
    for (const status of STOP_STATUSES) {
      const listed = gh([
        "run",
        "list",
        "--repo",
        slug,
        "--workflow",
        workflow,
        "--status",
        status,
        "--limit",
        "100",
        "--json",
        "databaseId",
      ]);
      if (listed.status !== 0) {
        // A Consumer that has no such Caller has nothing of that Stage to stop.
        if (/could not find any workflows/i.test(String(listed.stderr))) break;
        err(`factory stop: listing ${workflow} runs failed: ${short(listed.stderr)}`);
        failed += 1;
        break;
      }
      let runs;
      try {
        runs = JSON.parse(listed.stdout || "[]");
      } catch {
        err(`factory stop: ${workflow} runs could not be read`);
        failed += 1;
        break;
      }
      for (const { databaseId } of runs) {
        const id = String(Number(databaseId));
        const result = gh(["run", "cancel", id, "--repo", slug]);
        if (result.status === 0) {
          cancelled += 1;
          out(`cancelled ${workflow} run ${id}`);
        } else if (
          /\b409\b|cannot cancel a workflow run that is completed/i.test(String(result.stderr))
        ) {
          // It ended meanwhile: stopped all the same.
        } else {
          failed += 1;
          err(`factory stop: cancelling ${workflow} run ${id} failed: ${short(result.stderr)}`);
        }
      }
    }
  }
  out(
    cancelled === 0 && failed === 0
      ? `factory stop: nothing was running in ${slug}`
      : `factory stop: ${cancelled} ${cancelled === 1 ? "run" : "runs"} cancelled in ${slug}${failed ? `, ${failed} failed` : ""}`,
  );
  // An engine running here (`factory run`, its lockfile) is asked to drain: the signal it
  // takes for Ctrl-C. A second `factory stop` is its second signal, which stops it at once.
  const holder = local?.holder(slug);
  if (holder && holder.host === local.host) {
    try {
      local.kill(holder.pid);
      out(`factory stop: asked the engine on this machine (process ${holder.pid}) to drain`);
    } catch (error) {
      err(`factory stop: could not signal process ${holder.pid}: ${error.message}`);
      failed += 1;
    }
  }
  // The Kill switch: the environment first, else the repository variable, as a sweep reads it.
  let enabled = env.AGENT_KIT_FACTORY_ENABLED;
  if (enabled === undefined) {
    const variable = gh([
      "api",
      `repos/${slug}/actions/variables/AGENT_KIT_FACTORY_ENABLED`,
      "--jq",
      ".value",
    ]);
    if (variable.status === 0) enabled = variable.stdout.replace(/\n$/, "");
  }
  if (enabled === "true") {
    out(
      "The Kill switch is still on: the next sweep starts new Stages. Set the repository variable AGENT_KIT_FACTORY_ENABLED to anything but true to keep the Factory stopped. Claims of the cancelled runs expire on their own; factory:paused releases a task's Claim without an Attempt.",
    );
  }
  return failed ? 1 : 0;
}
