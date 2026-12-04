// What the Orchestrate engine does when a Stage run ends, whatever ended it (#523):
//
//   result    the pipeline returned
//   expiry    the sweep cancelled it because its Claim expired
//   cancel    the sweep cancelled it for another reason (a pause, a withdrawal)
//   drain     the drain's time ran out, or the second Ctrl-C
//   restart   the next engine start found the run's folder and no process
//
// In that order of independence, each step catching its own failure so one cannot stop
// the next: (1) the run folder is collected under the home directory (collect.mjs),
// (2) it is uploaded raw, only with `--upload-raw` and never for the security Stage
// (raw.mjs), (3) the Stage's `run-record/2` is written to the Sink, and one
// per Delegation with the build run as their parent (records/engine-record.mjs).
// Every effect goes through injected `fs` and `fetch`. The Sink token lives in `sink`
// and the S3 keys in `s3`, closures this module never reads out.

import { join } from "node:path";

import {
  delegationRunIdOf,
  buildEngineRecord,
  runIdOf,
  writeEngineRecord,
} from "../records/engine-record.mjs";
import { uploadRawFolder } from "./raw.mjs";
import { collectRunFolder, leftoverFolders, pruneCollected } from "./collect.mjs";

export const TEARDOWN_KINDS = Object.freeze(["result", "expiry", "cancel", "drain", "restart"]);
const SHA = /^[0-9a-f]{40}$/;
const CHECK_STATES = ["pending", "success", "failure", "error"];
const CHECKED = ["review", "qa", "security"];

/** The working folder's name for a Claim nonce, as `runDir` makes it. */
const folderOf = (claim) => String(claim).replace(/[^A-Za-z0-9._-]/g, "_");
const message = (error) => (error instanceof Error ? error.message : "failed");

/**
 * @param {{
 *   fs: object, runsDir: string, slug: string, identity: string,
 *   sink: { repo: string, token: string } | null,
 *   s3: object | null, uploadRaw: boolean,
 *   fetch: Function, now: () => number, log: (line: string) => void,
 * }} deps
 */
export function createTeardown({
  fs,
  runsDir,
  slug,
  identity,
  sink,
  s3,
  uploadRaw,
  fetch,
  now,
  log,
}) {
  const repo = `github.com/${slug}`;
  const read = (path) => {
    try {
      return fs.readFileSync(path, "utf8");
    } catch {
      return null;
    }
  };

  async function raw({ stage, folders, tag }) {
    if (!uploadRaw) return "raw upload off";
    if (stage === "security") return "raw upload skipped (security)";
    if (!s3) return "raw upload not set up";
    const notes = [];
    for (const { runId, dir } of folders) {
      const done = await uploadRawFolder({ s3, fs, dir, repo, login: identity, runId, stage, log });
      notes.push(
        done.status === "uploaded" ? `${done.files} files` : `${done.status}: ${done.detail}`,
      );
    }
    log(`${tag} raw upload: ${notes.join("; ")}`);
    return "raw upload on";
  }

  async function keep(record, tag) {
    if (!sink) return "no Run Record kept (no Sink)";
    const done = await writeEngineRecord({ sink, record, login: identity, fetch });
    log(
      `${tag} Run Record ${record.run.id}: ${done.status}${done.detail ? ` (${done.detail})` : ""}`,
    );
    return done.status;
  }

  /**
   * Ends one run. `end` is what the engine gives `onTeardown`; a restart gives one
   * with the Claim's stage and no pipeline result.
   */
  async function teardown(end) {
    const { issue, stage, attempt, claim, kind, result, trace = {} } = end;
    const tag = `#${issue} ${stage} (${kind})`;
    let runId;
    try {
      runId = runIdOf(claim);
    } catch (error) {
      log(`${tag}: no run id (${message(error)}): the folder stays where it is`);
      return;
    }
    const working = join(runsDir, folderOf(claim));
    const delegations = (trace.delegations ?? []).flatMap((d) => {
      try {
        return [
          { ...d, runId: delegationRunIdOf(claim, d.id), dir: join(working, "delegations", d.id) },
        ];
      } catch {
        return [];
      }
    });
    const usage = read(join(working, "usage.json"));
    const delegationUsage = new Map(
      delegations.map((d) => [d.id, read(join(d.dir, "usage.json"))]),
    );

    let folders = [];
    try {
      const got = collectRunFolder({
        fs,
        root: runsDir,
        source: working,
        runId,
        delegations: delegations.map((d) => ({ runId: d.runId, dir: d.dir })),
      });
      if (got.folder) {
        folders = [
          { runId, dir: got.folder },
          ...delegations
            .filter((d) => got.delegations.includes(join(runsDir, d.runId)))
            .map((d) => ({ runId: d.runId, dir: join(runsDir, d.runId) })),
        ];
        log(`${tag}: run folder kept at ${got.folder}`);
      }
    } catch (error) {
      log(`${tag}: the run folder could not be collected (${message(error)})`);
    }

    let rawState = uploadRaw ? "raw upload on" : "raw upload off";
    try {
      rawState = await raw({ stage, folders, tag });
    } catch (error) {
      log(`${tag}: raw upload failed (${message(error)})`);
    }

    try {
      const head = trace.head ?? result?.head ?? null;
      // A state the record does not know (a check can say anything) is no Stage check, not a lost record.
      const stageCheck =
        CHECKED.includes(stage) && CHECK_STATES.includes(result?.state) ? result.state : null;
      const base = { repo, task: issue, attempt, rawUpload: uploadRaw, now: now() };
      // Each record stands alone: one that cannot be built never costs the others.
      const records = [
        ...delegations.map((d) => ({
          ...base,
          runId: d.runId,
          parentRunId: runId,
          stage: "build",
          code: d.code ?? null,
          usageText: delegationUsage.get(d.id),
        })),
        {
          ...base,
          runId,
          stage,
          headSha: typeof head === "string" && SHA.test(head) ? head : null,
          stageCheck,
          code: trace.launcherCode ?? null,
          usageText: usage,
        },
      ];
      for (const input of records) {
        try {
          await keep(buildEngineRecord(input), tag);
        } catch (error) {
          log(`${tag}: no Run Record was kept for ${input.runId} (${message(error)})`);
        }
      }
    } catch (error) {
      log(`${tag}: no Run Record was kept (${message(error)})`);
    }
    try {
      pruneCollected({ fs, root: runsDir, now: now() });
    } catch {
      // expiry is retried at the next teardown and the next start
    }
    log(`${tag}: ${rawState}`);
  }

  /**
   * Start-up: collects every working folder a dead run left (the Claims `left` it released
   * tell which Stage and Attempt each was), writes its record as `no-result`, then prunes
   * the collected folders past their expiry.
   */
  async function restart({ left }) {
    for (const name of leftoverFolders({ fs, root: runsDir })) {
      const claim = left.find((c) => folderOf(c.claim) === name);
      const delegations = [];
      try {
        const dir = join(runsDir, name, "delegations");
        if (fs.existsSync(dir))
          for (const e of fs.readdirSync(dir, { withFileTypes: true }))
            if (e.isDirectory()) delegations.push({ id: e.name, code: null });
      } catch {
        // the folder is collected without its Delegations' records
      }
      if (claim) {
        await teardown({
          issue: claim.issue,
          stage: claim.stage,
          attempt: claim.attempt,
          claim: name,
          kind: "restart",
          trace: { delegations },
        });
      } else {
        // No open Claim names it: the folder is kept, with no record (its Stage is unknown).
        try {
          collectRunFolder({
            fs,
            root: runsDir,
            source: join(runsDir, name),
            runId: runIdOf(name),
          });
          log(`restart: run folder ${name} kept at ${join(runsDir, runIdOf(name))}`);
        } catch (error) {
          log(`restart: run folder ${name} could not be collected (${message(error)})`);
        }
      }
    }
    try {
      const removed = pruneCollected({ fs, root: runsDir, now: now() });
      if (removed.length) log(`restart: removed ${removed.length} expired run folder(s)`);
    } catch (error) {
      log(`restart: expired run folders could not be removed (${message(error)})`);
    }
  }

  return { teardown, restart };
}
