// The Workflow engine's side of the engine interface (spec #500, Engine
// interface): an engine supplies to the sweep's shell start-a-Stage,
// cancel-a-Stage, start-a-merge (the merge gate's `on`) and its identity. On the Workflow engine a
// Stage starts by `workflow_dispatch` of that Stage's Caller, with `issue`,
// `attempt` and `claim` inputs; the Caller puts the nonce in its `run-name`,
// which is how a later ticket finds the run to cancel. Its identity is
// `github-actions[bot]`.

export const WORKFLOW_ENGINE_NAME = "workflow";
export const WORKFLOW_IDENTITY = "github-actions[bot]";

// The name becomes part of the Caller's file name and the dispatch path, so it stays a plain slug.
const STAGE_NAME = /^[a-z]+(?:-[a-z]+)*$/;

/** The REST API version whose dispatch answer names the started run. */
const RUN_ID_API_VERSION = "2026-03-10";

/** The merge gate's Caller. */
export const MERGE_CALLER = "factory-merge.yml";

/** The Caller file of a Stage: `factory-plan.yml`, `factory-build.yml`, ... */
export const callerFile = (stage) => `factory-${stage}.yml`;

/**
 * Whether an Actions run is the one a Claim started: its run-name (`display_title`) ends with
 * exactly ` claim=<nonce>`, so `claim=abc` is not `claim=abcd`. `cancelStage()` finds its run by
 * this, and the Factory dashboard shows that run's status by the same rule.
 */
export function isClaimRun(run, claim) {
  return String(run?.display_title ?? "").endsWith(` claim=${claim}`);
}

/** The id in a dispatch's answer, or null when it names no run. */
function startedRun(stdout) {
  try {
    const id = JSON.parse(stdout)?.workflow_run_id;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

export class CallerMissingError extends Error {
  constructor(stage, detail) {
    super(`dispatching ${callerFile(stage)} failed: ${detail}`);
    this.name = "CallerMissingError";
    this.stage = stage;
    this.file = callerFile(stage);
  }
}

/**
 * @param {{ gh: (args: string[]) => { status: number | null, stdout: string, stderr: string }, repo: string, ref: () => string, identity?: string }} deps
 */
export function createWorkflowEngine({ gh, repo, ref, identity = WORKFLOW_IDENTITY }) {
  return {
    name: WORKFLOW_ENGINE_NAME,
    identity,
    /**
     * A `confidential` start, of the security Stage alone, also sends the head and the base it was
     * checked at, and returns `{ run }`: the started run's id, or null when the answer has none.
     */
    startStage({ issue, stage, attempt, claim, confidential = false, head, base }) {
      if (!STAGE_NAME.test(stage)) throw new Error(`not a Stage name: ${JSON.stringify(stage)}`);
      const commits = [head, base].every((sha) => /^[0-9a-f]{40}$/.test(String(sha)));
      if (confidential && (stage !== "security" || !commits)) {
        throw new Error("a confidential start is a security Stage with a full head and base");
      }
      const result = gh([
        "api",
        "-X",
        "POST",
        `repos/${repo}/actions/workflows/${callerFile(stage)}/dispatches`,
        ...(confidential ? ["-H", `X-GitHub-Api-Version: ${RUN_ID_API_VERSION}`] : []),
        "-f",
        `ref=${confidential ? "refs/heads/" : ""}${ref()}`,
        "-f",
        `inputs[issue]=${Number(issue)}`,
        "-f",
        `inputs[attempt]=${Number(attempt)}`,
        "-f",
        `inputs[claim]=${claim}`,
        ...(confidential ? ["-f", `inputs[head]=${head}`, "-f", `inputs[base]=${base}`] : []),
      ]);
      if (result.status !== 0) {
        const detail = String(result.stderr).trim().slice(0, 300);
        // The sweep rebuilds a failed review whose Caller is missing: it needs to tell that from any other failure.
        if (/\bHTTP 404\b/.test(detail)) throw new CallerMissingError(stage, detail);
        throw new Error(`dispatching ${callerFile(stage)} failed: ${detail}`);
      }
      if (confidential) return { run: startedRun(result.stdout) };
    },
    /**
     * Starts the merge gate's `factory-merge` job for one pull request at one head: the
     * Caller holds the App token, merges with `--match-head-commit <head>` and writes
     * "merged at <head>" in the gate comment (docs/factory/merge-gate.md). A sweep
     * dispatches at most one per run.
     */
    startMerge({ issue, pull, head, method }) {
      if (!/^[0-9a-f]{40}$/.test(String(head))) throw new Error(`not a commit: ${head}`);
      if (!["squash", "merge", "rebase"].includes(method)) {
        throw new Error(`not a merge method: ${JSON.stringify(method)}`);
      }
      const result = gh([
        "api",
        "-X",
        "POST",
        `repos/${repo}/actions/workflows/${MERGE_CALLER}/dispatches`,
        "-f",
        `ref=${ref()}`,
        "-f",
        `inputs[issue]=${Number(issue)}`,
        "-f",
        `inputs[pull]=${Number(pull)}`,
        "-f",
        `inputs[head]=${head}`,
        "-f",
        `inputs[method]=${method}`,
      ]);
      if (result.status !== 0) {
        throw new Error(
          `dispatching ${MERGE_CALLER} failed: ${String(result.stderr).trim().slice(0, 300)}`,
        );
      }
    },

    /**
     * Cancels the Stage run whose run-name ends `claim=<nonce>`: the Caller's
     * runs that are queued or running are listed, and only an exact nonce
     * matches (`claim=abc` is not `claim=abcd`). No such run, or one that
     * ended meanwhile, is done. Returns the ids it cancelled.
     */
    cancelStage({ stage, claim }) {
      if (!STAGE_NAME.test(stage)) throw new Error(`not a Stage name: ${JSON.stringify(stage)}`);
      if (!/^[A-Za-z0-9._:+-]+$/.test(String(claim))) {
        throw new Error(`not a plain nonce: ${JSON.stringify(claim)}`);
      }
      const cancelled = [];
      for (const status of ["queued", "in_progress"]) {
        const listed = gh([
          "api",
          `repos/${repo}/actions/workflows/${callerFile(stage)}/runs?status=${status}&per_page=100`,
        ]);
        if (listed.status !== 0) {
          throw new Error(
            `listing ${callerFile(stage)} runs failed: ${String(listed.stderr).trim().slice(0, 300)}`,
          );
        }
        for (const run of JSON.parse(listed.stdout || "{}").workflow_runs ?? []) {
          if (!isClaimRun(run, claim)) continue;
          const result = gh([
            "api",
            `repos/${repo}/actions/runs/${Number(run.id)}/cancel`,
            "-X",
            "POST",
          ]);
          if (result.status === 0) {
            cancelled.push(run.id);
          } else if (!/\b409\b/.test(String(result.stderr))) {
            throw new Error(
              `cancelling run ${run.id} failed: ${String(result.stderr).trim().slice(0, 300)}`,
            );
          }
        }
      }
      return cancelled;
    },
  };
}
