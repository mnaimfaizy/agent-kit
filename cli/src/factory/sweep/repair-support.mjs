// A repair is handed off only where it can run: an unreadable fact is unsupported, never assumed, so an
// installation without the Caller or the label keeps the bounded rebuild.

export const REPAIR_CALLER_PATH = ".github/workflows/factory-ci-repair.yml";
export const REPAIR_LABEL = "factory:repairing-ci";

/**
 * @param {{ enabled: unknown, engine: { stages?: unknown, repairCaller?: unknown }, readCaller: () => string | null, labelExists: () => boolean }} input
 * @returns {{ ciRepair: boolean, why: string | null }}
 */
export function repairSupport({ enabled, engine, readCaller, labelExists }) {
  // Nothing is read for an installation that has not opted in.
  if (enabled !== true) return { ciRepair: false, why: null };
  // An engine that lists its Stages and leaves this one out cannot run it.
  if (Array.isArray(engine?.stages) && !engine.stages.includes("ci-repair"))
    return { ciRepair: false, why: "this engine does not run the ci-repair Stage" };
  // Only a literal `false` skips the Caller: an engine that runs from the CLI has no Actions file, and
  // one that says nothing, or something else, is checked like the Workflow engine.
  if (engine?.repairCaller !== false) {
    let caller;
    try {
      caller = readCaller();
    } catch {
      return { ciRepair: false, why: `${REPAIR_CALLER_PATH} could not be read` };
    }
    if (typeof caller !== "string" || caller.trim() === "")
      return { ciRepair: false, why: `${REPAIR_CALLER_PATH} is missing` };
  }
  let label;
  try {
    label = labelExists();
  } catch {
    return { ciRepair: false, why: `the ${REPAIR_LABEL} label could not be read` };
  }
  if (label !== true) return { ciRepair: false, why: `the ${REPAIR_LABEL} label is missing` };
  return { ciRepair: true, why: null };
}

/** `repairSupport` over the sweep's own tracker and `gh`: the Caller on the default branch, the label by name. */
export const repairSupportOf = ({ enabled, engine, tracker, gh, slug }) =>
  repairSupport({
    enabled,
    engine,
    readCaller: () => tracker.readFile(REPAIR_CALLER_PATH, tracker.defaultBranch()),
    labelExists: () =>
      gh(["api", `repos/${slug}/labels/${encodeURIComponent(REPAIR_LABEL)}`]).status === 0,
  });
