// Without a GitHub App of the Consumer's own, a push made with the job token
// starts no CI: GitHub holds its pull_request runs for approval, and the kit
// starts only the held run of the Caller's `ci_workflow` (ADR 0026). So each
// pushing job should name a workflow with a pull_request trigger. A Factory's
// build uses none: its publish job pushes with that App, or the run is refused.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isMapping, parseYamlSubset } from "../yaml-subset.mjs";
import { APP_SECRET, APP_VARIABLE } from "./github-app.mjs";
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
 * }} opts appUnknown: whether the App is set could not be told.
 */
export function checkCiWorkflow(opts) {
  const { root, jobs, unread = [], appSet, appUnknown = false } = opts;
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
    if (!takes("ci_workflow")) {
      notes.push(`${where}: the pinned tag's workflow takes no ci_workflow.`);
      continue;
    }
    const value = typeof job.with.ci_workflow === "string" ? job.with.ci_workflow.trim() : "";
    if (!value) {
      const why = !takes("app_id")
        ? "the pinned tag's workflow takes no app_id"
        : appSet
          ? "this job passes no app_id and app_private_key, though your GitHub App is set"
          : "no GitHub App of your own";
      const fix = !takes("app_id") ? "tagNoApp" : appSet ? "passApp" : "setUpApp";
      empty.push({
        line:
          `${where}: ${why}, and ci_workflow is empty, so CI waits for ` +
          '"Approve workflows to run" on the pull request\'s checks.',
        fix,
      });
    } else if (value.includes("${{")) {
      unchecked.push(`${where}: ci_workflow is an expression, which doctor cannot check.`);
    } else {
      const why = problem(root, value);
      if (why) failed.push(`${where}: ${why}`);
    }
  }
  const details = [...failed, ...empty.map((item) => item.line), ...unchecked, ...notes];
  const say = (status, summary) => result(ID, TITLE, status, summary, { details });
  if (failed.length) return say("fail", `${failed.length} ci_workflow setting(s) start no CI.`);
  if (empty.length) {
    const fixes = new Set(empty.map((item) => item.fix));
    const workflow = "name a workflow with a pull_request trigger in ci_workflow";
    if (fixes.has("setUpApp")) {
      details.push(
        `Fix: set up your own GitHub App (recommended: CI starts on its pushes; set ${APP_VARIABLE} ` +
          `and ${APP_SECRET}), or ${workflow}.`,
      );
    }
    if (fixes.has("passApp")) {
      details.push(
        `Fix: pass app_id and app_private_key in each job above that passes none, or ${workflow}.`,
      );
    }
    if (fixes.has("tagNoApp")) {
      details.push(`Fix, where the pinned tag takes no app_id: ${workflow}.`);
    }
    return say("warn", `CI needs a manual approval for ${empty.length} job(s).`);
  }
  if (unchecked.length) return say("skip", "Some Caller jobs were not checked.");
  return say("pass", "No pushing job is left waiting for a manual approval.");
}
