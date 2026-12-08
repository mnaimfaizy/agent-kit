// Without a GitHub App of the Consumer's own, a push made with the job token
// starts no CI: GitHub holds its pull_request runs for approval, and the kit
// starts only the held run of the Caller's `ci_workflow` (ADR 0026). So each
// pushing job should name a workflow with a pull_request trigger. A Factory's
// build uses none: its publish job pushes with that App, or the run is refused.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isMapping, parseYamlSubset } from "../yaml-subset.mjs";
import { result } from "./result.mjs";

const ID = "ci-workflow";
const TITLE = "CI starts for agent pushes";
/** What `release-ci` accepts (review-response.mjs `workflowPath`); a test holds them equal. */
export const WORKFLOW_PATH = /^\.github\/workflows\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.ya?ml$/;

/** `on:` may be a mapping, one event name, or a list of names. */
export function hasPullRequestTrigger(text) {
  const doc = parseYamlSubset(text);
  const on = doc.on ?? doc["'on'"] ?? doc['"on"'];
  const named = (value) => /(?:^|[\s,["'])pull_request(?:$|[\s,\]"':])/.test(String(value));
  if (Array.isArray(on)) return on.some(named);
  if (isMapping(on)) return "pull_request" in on;
  return typeof on === "string" && named(on);
}

/** Why `path` cannot be the run that is started, or null. */
function problem(root, path) {
  if (!WORKFLOW_PATH.test(path)) {
    return `ci_workflow ${JSON.stringify(path)} is not a file directly under .github/workflows/.`;
  }
  const file = join(root, path);
  if (!existsSync(file)) return `ci_workflow names ${path}, and there is no such file.`;
  if (!hasPullRequestTrigger(readFileSync(file, "utf8"))) {
    return `ci_workflow names ${path}, which has no pull_request trigger, so no run of it is held.`;
  }
  return null;
}

/**
 * @param {{
 *   root: string,
 *   jobs: ReturnType<import("./github-app.mjs").pushingJobs>,
 *   appSet: boolean,
 *   appUnknown?: boolean,
 *   onAction: (where: string) => boolean,
 *   unreadHarness?: (where: string) => boolean,
 * }} opts appUnknown: whether the App is set could not be told. onAction: the
 *   job's Stage runs on claude-code-action.
 */
export function checkCiWorkflow(opts) {
  const { root, jobs, unread = [], appSet, appUnknown = false, onAction, unreadHarness } = opts;
  const failed = [];
  const empty = [];
  const unchecked = [...unread];
  const notes = [];
  for (const item of jobs) {
    const { stage, job, where, passesId, passesKey, takes, hiddenWith, hiddenSecrets } = item;
    if (stage === "implement" && item.factory) {
      notes.push(`${where}: a Factory build does not use ci_workflow.`);
      continue;
    }
    // Review response pushes with the job token on either harness.
    if (stage === "implement" && onAction(where)) {
      notes.push(`${where}: pushes as the Claude GitHub App, so ci_workflow is not used.`);
      continue;
    }
    if (hiddenWith || ((appSet || appUnknown) && hiddenSecrets)) {
      unchecked.push(`${where}: not checked: ${hiddenWith ?? hiddenSecrets}.`);
      continue;
    }
    const passesApp = passesId && passesKey && takes("app_id");
    if (appSet && passesApp) {
      notes.push(`${where}: ci_workflow is ignored, as your GitHub App pushes.`);
      continue;
    }
    if (appUnknown && passesApp) {
      unchecked.push(`${where}: not checked: whether your GitHub App is set could not be read.`);
      continue;
    }
    if (stage === "implement" && unreadHarness?.(where)) {
      unchecked.push(
        `${where}: not checked: its harness could not be read, so doctor cannot tell whether ci_workflow is used.`,
      );
      continue;
    }
    if (!takes("ci_workflow")) {
      notes.push(`${where}: the pinned tag's workflow takes no ci_workflow.`);
      continue;
    }
    const value = typeof job.with.ci_workflow === "string" ? job.with.ci_workflow.trim() : "";
    if (!value) {
      empty.push(
        `${where}: ci_workflow is empty, so approve CI from the pull request's checks ` +
          '("Approve workflows to run").',
      );
    } else if (value.includes("${{")) {
      unchecked.push(`${where}: ci_workflow is an expression, which doctor cannot check.`);
    } else {
      const why = problem(root, value);
      if (why) failed.push(`${where}: ${why}`);
    }
  }
  const details = [...failed, ...empty, ...unchecked, ...notes];
  const say = (status, summary) => result(ID, TITLE, status, summary, { details });
  if (failed.length) return say("fail", `${failed.length} ci_workflow setting(s) start no CI.`);
  if (empty.length) return say("warn", `CI needs a manual approval for ${empty.length} job(s).`);
  if (unchecked.length) return say("skip", "Some Caller jobs were not checked.");
  return say("pass", "No pushing job is left waiting for a manual approval.");
}
