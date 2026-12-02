// The Workflow engine's side of the engine interface (spec #500, Engine
// interface): an engine supplies exactly three things to the sweep's shell,
// start-a-Stage, cancel-a-Stage and its identity. On the Workflow engine a
// Stage starts by `workflow_dispatch` of that Stage's Caller, with `issue`,
// `attempt` and `claim` inputs; the Caller puts the nonce in its `run-name`,
// which is how a later ticket finds the run to cancel. Its identity is
// `github-actions[bot]`.

export const WORKFLOW_ENGINE_NAME = "workflow";
export const WORKFLOW_IDENTITY = "github-actions[bot]";

/** The Caller file of a Stage: `factory-plan.yml`, `factory-build.yml`, ... */
export const callerFile = (stage) => `factory-${stage}.yml`;

/**
 * @param {{ gh: (args: string[]) => { status: number | null, stdout: string, stderr: string }, repo: string, ref: () => string, identity?: string }} deps
 */
export function createWorkflowEngine({ gh, repo, ref, identity = WORKFLOW_IDENTITY }) {
  return {
    name: WORKFLOW_ENGINE_NAME,
    identity,
    startStage({ issue, stage, attempt, claim }) {
      if (!/^[a-z]+$/.test(stage)) throw new Error(`not a Stage name: ${JSON.stringify(stage)}`);
      const result = gh([
        "api",
        "-X",
        "POST",
        `repos/${repo}/actions/workflows/${callerFile(stage)}/dispatches`,
        "-f",
        `ref=${ref()}`,
        "-f",
        `inputs[issue]=${Number(issue)}`,
        "-f",
        `inputs[attempt]=${Number(attempt)}`,
        "-f",
        `inputs[claim]=${claim}`,
      ]);
      if (result.status !== 0) {
        throw new Error(
          `dispatching ${callerFile(stage)} failed: ${String(result.stderr).trim().slice(0, 300)}`,
        );
      }
    },
    cancelStage() {
      throw new Error("cancel-a-Stage is not implemented yet");
    },
  };
}
