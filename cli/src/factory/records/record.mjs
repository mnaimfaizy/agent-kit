// The Run Record of one Workflow-engine Stage run (#517, ADR 0036): `run-record/2`,
// `run.kind: "stage"`. Pure functions of data the kit produced, never of the
// agent's transcript: the Caller's inputs, the Launcher's exit code and usage
// file, and the head's Stage check. The record has no cost field and no free text.
//
// The orchestrate skill's safe-field check (`checkRecord` in
// skills/orchestrate/records.mjs) is the authority on what may be kept;
// `checkStageRecord` below is this job's own copy, run before every write, and
// scripts/factory-record.test.mjs holds the two in step. The job installs the
// published CLI and cannot import the skill.

import { parseUsage } from "../claims/release.mjs";

export const RECORD_SCHEMA = "run-record/2";
/** The engine's identity in the Sink path: GITHUB_TOKEN's own login, the one that writes the Stage check. */
export const ENGINE_LOGIN = "github-actions";
const STATUS_CREATOR = "github-actions[bot]";

export const STAGES = Object.freeze([
  "plan",
  "build",
  "review",
  "review-respond",
  "qa",
  "security",
  "resolve",
]);
const CHECKS = Object.freeze(["pending", "success", "failure", "error"]);
const EXITS = Object.freeze([
  "completed",
  "turn-cap",
  "wall-clock",
  "token-cap",
  "crashed",
  "no-result",
]);
/** The Stage checks that exist: plan and build have none. */
const CHECK_CONTEXT = Object.freeze({
  review: "factory/review",
  qa: "factory/qa",
  security: "factory/security",
});

const REPO = /^github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** An Orchestrate-engine run id: the skill's id pattern, behind `orc-`. */
export const ORC_ID = /^orc-[A-Za-z0-9][A-Za-z0-9._:-]{0,58}$/;
const WHOLE = /^(?:0|[1-9][0-9]{0,15})$/;
const SHA = /^[0-9a-f]{40}$/;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;

const whole = (value, what, min = 0) => {
  if (!WHOLE.test(String(value)) || Number(value) < min)
    throw new Error(`not a whole number${min ? ` of ${min} or more` : ""}: ${what}`);
  return Number(value);
};

/** What a run ended as, from the Launcher's exit code (a string; empty when it never ran) and its usage file text. */
export function exitOf({ stageCode, usageText }) {
  const code = String(stageCode ?? "").trim();
  if (code === "") return "no-result";
  if (code === "0") return "completed";
  if (code === "3") {
    const stopped = usageText ? parseUsage(usageText)?.stopped : null;
    if (stopped === "turns") return "turn-cap";
    if (stopped === "minutes") return "wall-clock";
    if (stopped === "tokens") return "token-cap";
  }
  return "crashed";
}

/**
 * The record's path in the Sink. Throws on a repository, run id or attempt that
 * is not plain, so nothing outside `records/github.com/<owner>/<repo>/` is named.
 */
export function recordPath({ repo, runId, runAttempt }) {
  if (!REPO.test(String(repo))) throw new Error(`not a github.com/<owner>/<repo> name: ${repo}`);
  whole(runId, "run id", 1);
  whole(runAttempt, "run attempt", 1);
  return `records/${repo.toLowerCase()}/${ENGINE_LOGIN}/gha-${runId}-${runAttempt}.json`;
}

/**
 * The Stage check on a head: the newest status of the Stage's context that the
 * engine's own identity wrote (ADR 0035). `statuses` is the commit's status list,
 * newest first. Null for a Stage with no check, no such status, or data that is
 * not a list.
 */
export function stageCheckOf({ statuses, stage }) {
  const context = CHECK_CONTEXT[stage];
  if (!context || !Array.isArray(statuses)) return null;
  const mine = statuses.find(
    (s) =>
      s?.context === context && s?.creator?.login === STATUS_CREATOR && CHECKS.includes(s?.state),
  );
  return mine ? mine.state : null;
}

/**
 * One Stage run's record. Every input is a string from the workflow (or empty
 * for none) and is checked as plain data; a value that is not throws, so
 * nothing malformed is ever written.
 */
export function buildStageRecord({
  repo,
  runId,
  runAttempt,
  stage,
  task,
  attempt,
  headSha = "",
  parentRunId = "",
  stageCheck = "",
  stageCode = "",
  usageText = "",
  now,
}) {
  recordPath({ repo, runId, runAttempt });
  if (!STAGES.includes(stage)) throw new Error(`not a Stage: ${stage}`);
  if (headSha !== "" && !SHA.test(headSha)) throw new Error("head is not a commit sha");
  if (stageCheck !== "" && !CHECKS.includes(stageCheck))
    throw new Error("Stage check is not a known state");
  if (parentRunId !== "") whole(parentRunId, "parent run id", 1);
  const usage = usageText ? parseUsage(usageText) : null;
  // QA has no agent yet: it ends as its check says, and carries no count.
  const exit =
    stage === "qa"
      ? stageCheck === "success" || stageCheck === "failure"
        ? "completed"
        : "no-result"
      : exitOf({ stageCode, usageText });
  const record = {
    schema: RECORD_SCHEMA,
    run: {
      id: `gha-${runId}-${runAttempt}`,
      repo: repo.toLowerCase(),
      kind: "stage",
      engine: "workflow",
      stage,
      task: whole(task, "task", 1),
      head_sha: headSha === "" ? null : headSha,
      attempt: whole(attempt, "attempt", 1),
      parent_run_id: parentRunId === "" ? null : `gha-${parentRunId}`,
      stage_check: stageCheck === "" ? null : stageCheck,
      recorded_at: (now instanceof Date ? now : new Date(now))
        .toISOString()
        .replace(/\.\d+Z$/, "Z"),
      exit,
      ...(usage && stage !== "qa" ? { tokens: usage.tokens } : {}),
    },
  };
  const problems = checkStageRecord(record);
  if (problems.length) throw new Error(`not a safe Run Record: ${problems.join("; ")}`);
  return record;
}

const RUN_KEYS = Object.freeze([
  "id",
  "repo",
  "kind",
  "engine",
  "stage",
  "task",
  "head_sha",
  "attempt",
  "parent_run_id",
  "stage_check",
  "recorded_at",
  "exit",
  "tokens",
  "model_requests",
  "denials",
  "duration_seconds",
  "raw_upload",
]);
const OPTIONAL = Object.freeze([
  "tokens",
  "model_requests",
  "denials",
  "duration_seconds",
  "raw_upload",
]);
const REQUIRED = RUN_KEYS.filter((key) => !OPTIONAL.includes(key));

/** This job's copy of the safe-field check for a Stage record: a closed shape of ids, numbers and enums. */
export function checkStageRecord(record) {
  const problems = [];
  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!isObject(record)) return ["record: must be an object"];
  for (const key of Object.keys(record))
    if (!["schema", "run"].includes(key)) problems.push(`${key}: is outside the schema`);
  if (record.schema !== RECORD_SCHEMA) problems.push(`schema: must be ${RECORD_SCHEMA}`);
  const run = record.run;
  if (!isObject(run)) return [...problems, "run: must be an object"];
  for (const key of Object.keys(run))
    if (!RUN_KEYS.includes(key)) problems.push(`run.${key}: is outside the schema`);
  for (const key of REQUIRED) if (!Object.hasOwn(run, key)) problems.push(`run.${key}: is missing`);
  const bad = (key, ok) => {
    if (Object.hasOwn(run, key) && !ok) problems.push(`run.${key}: is not valid`);
  };
  const int = (v) => Number.isSafeInteger(v) && v >= 0;
  // A Workflow-engine id is `gha-<run>-<attempt>`; an Orchestrate-engine id is `orc-<Claim nonce>`
  // (and `orc-<nonce>-<delegation>` for a Delegation's run). The id says which engine wrote it.
  bad(
    "id",
    typeof run.id === "string" &&
      (run.engine === "orchestrate" ? ORC_ID : /^gha-[1-9][0-9]*-[1-9][0-9]*$/).test(run.id),
  );
  bad(
    "repo",
    typeof run.repo === "string" && REPO.test(run.repo) && run.repo === run.repo.toLowerCase(),
  );
  bad("kind", run.kind === "stage");
  bad("engine", run.engine === "workflow" || run.engine === "orchestrate");
  bad("stage", STAGES.includes(run.stage));
  bad("task", int(run.task) && run.task >= 1);
  bad(
    "head_sha",
    run.head_sha === null || (typeof run.head_sha === "string" && SHA.test(run.head_sha)),
  );
  bad("attempt", int(run.attempt) && run.attempt >= 1);
  bad(
    "parent_run_id",
    run.parent_run_id === null ||
      (typeof run.parent_run_id === "string" &&
        (run.engine === "orchestrate" ? ORC_ID : /^gha-[1-9][0-9]*$/).test(run.parent_run_id)),
  );
  bad("raw_upload", typeof run.raw_upload === "boolean");
  bad("stage_check", run.stage_check === null || CHECKS.includes(run.stage_check));
  bad("recorded_at", typeof run.recorded_at === "string" && ISO.test(run.recorded_at));
  bad("exit", EXITS.includes(run.exit));
  for (const key of ["tokens", "model_requests", "denials", "duration_seconds"])
    bad(key, int(run[key]));
  return problems;
}
