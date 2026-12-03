// The record job's one command (#517). Run by a Caller's `record` job, in a job
// that holds no agent and no pull request code: it reads the Caller's inputs
// from the environment, the head's Stage check from the tracker, and writes one
// Run Record to the Sink with the Caller's secret. It never fails the run: every
// outcome is one line of the job summary, and a missing secret says that no
// record was kept.
//
//   node src/factory/records/main.mjs        (inside the installed CLI)

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { buildStageRecord, recordPath, stageCheckOf } from "./record.mjs";
import { writeRecord } from "./sink.mjs";

const NONE = "no Run Record was kept";

/**
 * @param {{env: Record<string, string | undefined>, fetch?: Function, now?: Date, summary?: (line: string) => void}} io
 * @returns {Promise<{status: "created" | "already" | "different" | "not-private" | "error" | "skipped" | "refused", detail?: string}>}
 */
export async function runRecordJob({
  env,
  fetch = globalThis.fetch,
  now = new Date(),
  summary = () => {},
}) {
  const say = (line) => summary(`Factory Run Record: ${line}`);
  const token = env.AGENT_KIT_RECORDS_TOKEN ?? "";
  const repo = env.AGENT_KIT_RECORDS_SINK ?? "";
  if (token === "" || repo === "") {
    say(
      `${NONE}: ${token === "" ? "the AGENT_KIT_RECORDS_TOKEN secret is not set" : "the AGENT_KIT_RECORDS_SINK variable is not set"}.`,
    );
    return { status: "skipped" };
  }
  try {
    const stage = env.STAGE ?? "";
    const head = env.HEAD_SHA ?? "";
    const where = env.GITHUB_REPOSITORY ?? "";
    let statuses = null;
    if (head !== "" && /^[0-9a-f]{40}$/.test(head) && /^[\w.-]+\/[\w.-]+$/.test(where)) {
      const got = await fetch(`https://api.github.com/repos/${where}/commits/${head}/statuses`, {
        headers: {
          authorization: `Bearer ${env.GH_TOKEN ?? ""}`,
          accept: "application/vnd.github+json",
          "user-agent": "agent-kit-factory-record",
        },
      });
      if (got.ok) statuses = await got.json();
    }
    const input = {
      repo: `github.com/${where}`,
      runId: env.GITHUB_RUN_ID ?? "",
      runAttempt: env.GITHUB_RUN_ATTEMPT ?? "",
      stage,
      task: env.TASK ?? "",
      attempt: env.ATTEMPT ?? "",
      headSha: head,
      parentRunId: env.PARENT_RUN_ID ?? "",
      stageCheck: stageCheckOf({ statuses, stage }) ?? "",
      stageCode: env.STAGE_CODE ?? "",
      usageText: env.STAGE_USAGE ?? "",
      now,
    };
    const record = buildStageRecord(input);
    const path = recordPath(input);
    const done = await writeRecord({
      sink: { repo, token },
      path,
      text: `${JSON.stringify(record, null, 2)}\n`,
      fetch,
    });
    if (done.status === "created") say(`Run Record kept at \`${path}\`.`);
    else if (done.status === "already")
      say(`Run Record kept: \`${path}\` already holds these bytes.`);
    else if (done.status === "different")
      say(`${NONE}: different bytes are already at \`${path}\`, and nothing was overwritten.`);
    else if (done.status === "not-private") say(`${NONE}: the sink repository is not private.`);
    else say(`${NONE}: ${done.detail}.`);
    return done;
  } catch (error) {
    // The message comes from this module's own checks, which never echo a value or the token.
    say(`${NONE}: ${error instanceof Error ? error.message : "the record could not be built"}.`);
    return { status: "refused", detail: error instanceof Error ? error.message : undefined };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  const summary = (line) => {
    console.log(line);
    if (file) appendFileSync(file, `${line}\n`);
  };
  await runRecordJob({ env: process.env, summary });
}
