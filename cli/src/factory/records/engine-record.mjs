// The Run Record of one Stage run on the Orchestrate engine (#523, ADR 0036): the
// same `run-record/2` the Workflow engine's record job writes, written by the engine
// itself at the run's teardown. Pure functions of what the kit ran (the Launcher's
// exit code and usage file, the Stage check, the pull request head), never of a
// transcript. It differs from the Workflow engine's record in these values only:
// `engine` is `orchestrate`, the id is `orc-<Claim nonce>`, the Sink path names the
// PAT's login, and `raw_upload` says whether `--upload-raw` was given.
//
// The build run is the parent of its Delegations: a Delegation's record is
// `kind: stage`, `stage: build`, with `parent_run_id` the build run's id.

import { parseUsage } from "../claims/release.mjs";
import { ORC_ID, STAGES, checkStageRecord, exitOf } from "./record.mjs";
import { writeRecord } from "./sink.mjs";

export const ORCHESTRATE_ENGINE = "orchestrate";

const REPO = /^github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,38}$/;
const NONCE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const CHECKS = ["pending", "success", "failure", "error"];
const SHA = /^[0-9a-f]{40}$/;

/** The run id of a Stage run: `orc-<Claim nonce>`. */
export function runIdOf(claim) {
  const id = `orc-${claim}`;
  if (!NONCE.test(String(claim)) || !ORC_ID.test(id))
    throw new Error("the Claim nonce is not a plain run id");
  return id;
}

/** The run id of a Delegation: `orc-<nonce>-<delegation id>`. */
export function delegationRunIdOf(claim, delegation) {
  // A name that is not a plain word could walk out of the run folder (`..`).
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,30}$/.test(String(delegation)))
    throw new Error("the Delegation id is not a plain name");
  const id = `${runIdOf(claim)}-${delegation}`;
  if (!ORC_ID.test(id)) throw new Error("the Delegation id is not a plain run id");
  return id;
}

/** `records/<host>/<owner>/<repo>/<login>/<run id>.json`, every segment lowercased (the skill's Sink path). */
export function engineRecordPath({ repo, login, runId }) {
  if (!REPO.test(String(repo))) throw new Error(`not a github.com/<owner>/<repo> name: ${repo}`);
  if (!LOGIN.test(String(login))) throw new Error("the engine's login is not a plain login");
  if (!ORC_ID.test(String(runId))) throw new Error("not an Orchestrate run id");
  return `records/${repo}/${login}/${runId}.json`.toLowerCase();
}

const whole = (value, what, min = 0) => {
  if (!Number.isSafeInteger(Number(value)) || Number(value) < min || !/^\d+$/.test(String(value)))
    throw new Error(`not a whole number${min ? ` of ${min} or more` : ""}: ${what}`);
  return Number(value);
};

/**
 * One Stage run's (or one Delegation's) record.
 *
 * @param {{
 *   repo: string, runId: string, parentRunId?: string | null, stage: string, task: number | string,
 *   attempt: number | string, headSha?: string | null, stageCheck?: string | null,
 *   code?: number | string | null, usageText?: string | null, rawUpload: boolean, now: Date | number
 * }} input  `code` is the Launcher's exit code; null when it never ran or never answered.
 */
export function buildEngineRecord({
  repo,
  runId,
  parentRunId = null,
  stage,
  task,
  attempt,
  headSha = null,
  stageCheck = null,
  code = null,
  usageText = null,
  rawUpload,
  now,
}) {
  if (!STAGES.includes(stage)) throw new Error(`not a Stage: ${stage}`);
  if (!ORC_ID.test(String(runId))) throw new Error("not an Orchestrate run id");
  if (parentRunId !== null && !ORC_ID.test(String(parentRunId)))
    throw new Error("the parent run id is not an Orchestrate run id");
  if (headSha !== null && !SHA.test(String(headSha))) throw new Error("head is not a commit sha");
  if (stageCheck !== null && !CHECKS.includes(stageCheck))
    throw new Error("Stage check is not a known state");
  const usage = usageText ? parseUsage(usageText) : null;
  const stageCode = code === null || code === undefined ? "" : String(code);
  // QA has no agent yet: it ends as its check says, and carries no count.
  const exit =
    stage === "qa"
      ? stageCheck === "success" || stageCheck === "failure"
        ? "completed"
        : "no-result"
      : exitOf({ stageCode, usageText: usageText ?? "" });
  const record = {
    schema: "run-record/2",
    run: {
      id: runId,
      repo: String(repo).toLowerCase(),
      kind: "stage",
      engine: ORCHESTRATE_ENGINE,
      stage,
      task: whole(task, "task", 1),
      head_sha: headSha,
      attempt: whole(attempt, "attempt", 1),
      parent_run_id: parentRunId,
      stage_check: stageCheck,
      recorded_at: new Date(now).toISOString().replace(/\.\d+Z$/, "Z"),
      exit,
      ...(usage && stage !== "qa" ? { tokens: usage.tokens } : {}),
      raw_upload: rawUpload === true,
    },
  };
  const problems = checkStageRecord(record);
  if (problems.length) throw new Error(`not a safe Run Record: ${problems.join("; ")}`);
  return record;
}

/**
 * Writes one record to the Sink, create-only. `sink` is `{ repo, token }` and the token
 * goes only where `writeRecord` puts it, an Authorization header. Never throws; the
 * result says what happened, in words that hold no token.
 */
export async function writeEngineRecord({ sink, record, login, fetch }) {
  const path = engineRecordPath({ repo: record.run.repo, login, runId: record.run.id });
  const done = await writeRecord({
    sink,
    path,
    text: `${JSON.stringify(record, null, 2)}\n`,
    fetch,
  });
  return { ...done, path };
}
