// GET only: the collector must never be able to change GitHub, so no write helper is reachable from here.

import { checkRepoName } from "../github.mjs";

const SHA = /^[0-9a-f]{40}$/;
const NUMBER = /^[1-9][0-9]*$/;

const id = (value, what) => {
  const s = String(value);
  if (!NUMBER.test(s)) throw new Error(`${what} must be a positive integer: ${JSON.stringify(s)}`);
  return s;
};
const sha = (value) => {
  if (!SHA.test(value ?? "")) throw new Error(`not a full commit SHA: ${JSON.stringify(value)}`);
  return value;
};
const ref = (branch) => {
  if (typeof branch !== "string" || branch === "" || /[\0-\x1f\x7f]|\.\./.test(branch))
    throw new Error(`not a branch name: ${JSON.stringify(branch)}`);
  return branch.split("/").map(encodeURIComponent).join("/");
};

/** @param {{ getJson: Function, getLines: Function }} github from `createGitHub` */
export function createReader(github, repo) {
  const base = `/repos/${checkRepoName(repo)}`;
  const list = (endpoint, jq) => github.getLines(endpoint, jq).map((line) => JSON.parse(line));
  return {
    run: (runId) => github.getJson(`${base}/actions/runs/${id(runId, "run id")}`),
    runsForCommit: (head) =>
      list(`${base}/actions/runs?head_sha=${sha(head)}&per_page=100`, ".workflow_runs[] | tojson"),
    jobs: (runId, attempt) =>
      list(
        `${base}/actions/runs/${id(runId, "run id")}/attempts/${id(attempt, "attempt")}/jobs?per_page=100`,
        ".jobs[] | tojson",
      ),
    pull: (number) => {
      try {
        return github.getJson(`${base}/pulls/${id(number, "pull request number")}`);
      } catch (error) {
        if (error.httpStatus === 404) return null;
        throw error;
      }
    },
    pullsForCommit: (head) =>
      list(`${base}/commits/${sha(head)}/pulls?per_page=100`, ".[] | tojson"),
    branchTip: (branch) => {
      try {
        return github.getJson(`${base}/git/ref/heads/${ref(branch)}`).object.sha;
      } catch (error) {
        if (error.httpStatus === 404) return null;
        throw error;
      }
    },
    parents: (head) => github.getJson(`${base}/commits/${sha(head)}`).parents.map((p) => p.sha),
  };
}
