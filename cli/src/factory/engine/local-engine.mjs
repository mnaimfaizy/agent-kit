// The Orchestrate engine's side of the engine interface (spec #500, ADR 0039): what
// `agent-kit factory run` supplies to the sweep's shell. A Stage starts in the
// background (the sweep never waits on one), as a pipeline function run in a Launcher
// sandbox; it is cancelled by its Claim nonce, which aborts the pipeline's signal and
// so tears the sandbox down; its identity is the PAT's user, whose login also becomes
// the assignee of every task it claims (`assignee`). A merge, when the gate is `on`,
// runs the same two trusted steps as `factory-merge`, in this process with the PAT.
//
// `stages` lists the Stages it can run. The sweep never claims one it lacks (the build
// Stage waits for the Chief of Staff's factory mode, #522).

export const LOCAL_ENGINE_NAME = "orchestrate";

/**
 * @param {{
 *   identity: string,
 *   pipelines: Record<string, (ctx: object) => Promise<unknown>>,
 *   context: () => object,
 *   merge?: (action: object) => void,
 *   onRunsChanged?: (running: number) => void,
 *   onTeardown?: (end: object) => Promise<void> | void,
 *   classifyCancel?: (run: { issue: number, stage: string, claim: string }) => "expiry" | "cancel",
 *   log?: (line: string) => void,
 * }} deps `onTeardown({ issue, stage, attempt, claim, kind, result, trace })` runs once as each run
 *   ends, whatever ended it: `kind` is `result` (the pipeline returned), `expiry` or `cancel` (the sweep
 *   cancelled it; `classifyCancel` says which), or `drain` (the drain or the second signal). The run is
 *   still counted until it returns, so `idle()` waits for it. `trace` is an object the pipeline fills
 *   (`delegations`, `head`, `launcherCode`) for the Run Record.
 *   `pipelines[stage](ctx)` gets `{ issue, stage, attempt, claim, signal }` and
 *   what `context()` returns (the PAT's `gh`, the tracker, the Launcher, the paths).
 */
export function createLocalEngine({
  identity,
  pipelines,
  context,
  merge,
  onRunsChanged = () => {},
  onTeardown = () => {},
  classifyCancel = () => "cancel",
  log = () => {},
}) {
  /** @type {Map<string, { issue: number, stage: string, claim: string, base?: string,
   *   controller: AbortController, done: Promise<void> }>} */
  const runs = new Map();
  /** Nonces of runs that ended on their own (their Claims are read by the next sweep). */
  const finished = new Set();
  /** Nonces of runs this engine cancelled. */
  const cancelled = new Set();
  /** Why each cancelled run was cancelled: the teardown kind. */
  const why = new Map();

  const engine = {
    name: LOCAL_ENGINE_NAME,
    identity,
    assignee: identity,
    // This engine runs from the CLI, so the repair capability check does not ask for an Actions Caller.
    repairCaller: false,
    stages: Object.keys(pipelines),
    finished,
    cancelled,

    startStage({ issue, stage, attempt, claim, head, base }) {
      const pipeline = pipelines[stage];
      if (!pipeline) throw new Error(`this engine has no ${stage} pipeline`);
      if (runs.has(claim)) return;
      const controller = new AbortController();
      const trace = {};
      let result;
      const done = Promise.resolve()
        .then(() =>
          // Cancelled before it began: nothing starts.
          controller.signal.aborted
            ? undefined
            : pipeline({
                ...context(),
                issue: Number(issue),
                stage,
                attempt: Number(attempt),
                claim,
                // What a confidential Claim records: the audit runs on this and no other.
                ...(base === undefined ? {} : { started: { head, base } }),
                signal: controller.signal,
                trace,
              }),
        )
        .then((value) => {
          result = value;
        })
        .catch((error) => {
          log(
            `#${issue} ${stage} pipeline failed: ${error instanceof Error ? error.message : error}`,
          );
        })
        .then(async () => {
          const kind = controller.signal.aborted ? (why.get(claim) ?? "cancel") : "result";
          try {
            await onTeardown({
              issue: Number(issue),
              stage,
              attempt: Number(attempt),
              claim,
              kind,
              result,
              trace,
            });
          } catch (error) {
            log(
              `#${issue} ${stage} teardown failed: ${error instanceof Error ? error.message : error}`,
            );
          }
        })
        .finally(() => {
          runs.delete(claim);
          why.delete(claim);
          if (!controller.signal.aborted) finished.add(claim);
          onRunsChanged(runs.size);
        });
      runs.set(claim, { issue: Number(issue), stage, claim, base, controller, done });
      onRunsChanged(runs.size);
    },

    /** Aborts the run holding this nonce, if it is still going. Returns the nonces it stopped. */
    cancelStage({ claim }, kind) {
      const run = runs.get(claim);
      if (!run) return [];
      cancelled.add(claim);
      if (!why.has(claim)) {
        let named = kind;
        if (!named) {
          try {
            named = classifyCancel({ issue: run.issue, stage: run.stage, claim });
          } catch {
            named = "cancel";
          }
        }
        why.set(claim, named);
      }
      run.controller.abort();
      return [claim];
    },

    startMerge(action) {
      if (!merge) throw new Error("this engine cannot merge");
      merge(action);
    },

    /** The runs still going: `[{ issue, stage, claim }]`. */
    running: () => [...runs.values()].map(({ issue, stage, claim }) => ({ issue, stage, claim })),

    /** Resolves when no run is going. */
    async idle() {
      while (runs.size) await Promise.allSettled([...runs.values()].map((r) => r.done));
    },

    /**
     * The drain: running Stages finish for up to `timeoutMs` (as `wait` measures it),
     * and the rest are cancelled and torn down. Returns the nonces it cancelled.
     * `beforeCancel` runs right before each of them is.
     * @param {{ timeoutMs: number, wait: (ms: number, signal?: AbortSignal) => Promise<void>,
     *   beforeCancel?: (run: { issue: number, stage: string, claim: string, base?: string }) => void }} opts
     */
    async drain({ timeoutMs, wait, beforeCancel = () => {} }) {
      let expired = false;
      const stopTimer = new AbortController();
      const timer = wait(timeoutMs, stopTimer.signal).then(() => {
        expired = !stopTimer.signal.aborted;
      });
      await Promise.race([engine.idle(), timer]);
      stopTimer.abort();
      const stopped = [];
      if (expired && runs.size) {
        for (const run of [...runs.values()]) {
          try {
            beforeCancel(run);
          } catch (error) {
            log(
              `#${run.issue} ${run.stage} could not be noted before its cancel: ${error.message}`,
            );
          }
          stopped.push(...engine.cancelStage(run, "drain"));
        }
        await engine.idle();
      }
      return stopped;
    },

    /** Stops every run at once (the second Ctrl-C). */
    cancelAll() {
      for (const run of [...runs.values()]) engine.cancelStage(run, "drain");
    },
  };
  return engine;
}
