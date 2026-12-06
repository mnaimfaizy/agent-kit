// The review Stage's trusted steps, as commands of the Kit-owned bundle
// (`node .github/agent-factory/sweep.mjs <command>`), run by the `factory-review`
// Caller (examples/factory/factory-review.yml). No agent runs in these jobs: the
// header they read was written by the reusable's publish job, from threads
// GitHub holds, and the status they write is the Stage check (ADR 0035).
//
//   review-target  --issue <n>
//                  finds the open pull request of the task's newest build
//                  Attempt (branch factory/<issue>/attempt-<n>, from this
//                  repository) and prints `pr_number=`, `head_sha=`,
//                  `base_sha=` and `base_ref=` to GITHUB_OUTPUT. None: exit 1.
//   review-start   --sha <head> [--run-url <url>]
//                  writes `factory/review` as `pending` on the head.
//   review-check   --pr <n> --sha <head> --run-id <id> [--refused <value>] [--run-url <url>]
//                  reads the Review report this run posted, by the engine's
//                  identity, and writes `factory/review` on the head from its
//                  strict header: `success` or `failure`, or `error` when the
//                  run left no valid report. `--refused` is the reusable's
//                  `refused` output (checks/refusal.mjs, #687): a value of the
//                  closed list writes `error` with its fixed description, and
//                  any other value is ignored. Prints `state=`. Exit 0 whatever
//                  the state (the status is the result); 1 when the status
//                  cannot be written.
// Exit 2 is a usage error. The write token is the job's GITHUB_TOKEN, with
// `statuses: write`, so the creator is the Workflow engine's identity.

import { reviewStageCheck } from "../checks/review.mjs";
import { STAGE_REPO, STAGE_SHA, writeStageCheck } from "../checks/stage-check.mjs";
import { WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { createGithubTracker } from "../tracker/github.mjs";

const REVIEW_REPORT_TITLE = "**Agent-kit review report**";

const reviewBare = (login) =>
  String(login ?? "")
    .replace(/\[bot\]$/, "")
    .toLowerCase();

const reviewOptionReader = (args) => (name) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

function reviewContext({ env, args, need }) {
  const option = reviewOptionReader(args);
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (!STAGE_REPO.test(repo)) return { usage: "GITHUB_REPOSITORY is not set" };
  for (const name of need) {
    if (!option(name)) return { usage: `--${name} is missing` };
  }
  return { option, repo };
}

const reviewRunUrl = (option, env, repo) => {
  const given = option("run-url");
  if (given) return given;
  return env.GITHUB_RUN_ID
    ? `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`
    : undefined;
};

/** The task's newest build Attempt's open pull request, from this repository. */
export function newestBuildPull(pulls, { repo, issue }) {
  const branch = new RegExp(`^factory/${Number(issue)}/attempt-([1-9][0-9]*)$`);
  let best = null;
  for (const pull of pulls ?? []) {
    if (pull?.state !== "open") continue;
    if (pull.head?.repo?.full_name !== repo) continue;
    const match = branch.exec(String(pull.head?.ref ?? ""));
    if (!match) continue;
    const attempt = Number(match[1]);
    if (!best || attempt > best.attempt) best = { attempt, pull };
  }
  return best?.pull ?? null;
}

export function runReviewTarget({ gh, env, args, out, err, appendOutput }) {
  const c = reviewContext({ env, args, need: ["issue"] });
  if (c.usage) {
    err(`review-target: ${c.usage}`);
    return 2;
  }
  const issue = Number(c.option("issue"));
  if (!Number.isInteger(issue) || issue < 1) {
    err("review-target: --issue is not an issue number");
    return 2;
  }
  try {
    const result = gh([
      "api",
      "--paginate",
      "--slurp",
      `repos/${c.repo}/pulls?state=open&per_page=100`,
    ]);
    if (result.status !== 0) throw new Error(String(result.stderr).trim().slice(0, 300));
    const pull = newestBuildPull(JSON.parse(result.stdout || "[]").flat(), { repo: c.repo, issue });
    if (!pull || !STAGE_SHA.test(pull.head?.sha ?? "") || !STAGE_SHA.test(pull.base?.sha ?? "")) {
      err(
        "::error title=No pull request::The task has no open pull request on a build Attempt's branch to review.",
      );
      return 1;
    }
    const baseRef = String(pull.base?.ref ?? "");
    if (!/^[A-Za-z0-9._/-]+$/.test(baseRef)) throw new Error("the base branch name is not plain");
    appendOutput(`pr_number=${Number(pull.number)}`);
    appendOutput(`head_sha=${pull.head.sha}`);
    appendOutput(`base_sha=${pull.base.sha}`);
    appendOutput(`base_ref=${baseRef}`);
    out(`Reviewing pull request #${pull.number} at ${pull.head.sha.slice(0, 7)}.`);
    return 0;
  } catch (error) {
    err(`::error title=Pull request not found::${String(error.message).replace(/\s+/g, " ")}`);
    return 1;
  }
}

export function runReviewStart({ gh, env, args, out, err }) {
  const c = reviewContext({ env, args, need: ["sha"] });
  if (c.usage) {
    err(`review-start: ${c.usage}`);
    return 2;
  }
  const sha = c.option("sha");
  if (!STAGE_SHA.test(sha)) {
    err("review-start: --sha is not a commit sha");
    return 2;
  }
  try {
    writeStageCheck({
      gh,
      repo: c.repo,
      sha,
      check: reviewStageCheck({ started: true }),
      targetUrl: reviewRunUrl(c.option, env, c.repo),
    });
    out("factory/review: pending");
    return 0;
  } catch (error) {
    err(`::error title=Stage check not written::${String(error.message).replace(/\s+/g, " ")}`);
    return 1;
  }
}

export function runReviewCheck({ gh, env, args, out, err, appendOutput, tracker }) {
  const c = reviewContext({ env, args, need: ["pr", "sha", "run-id"] });
  if (c.usage) {
    err(`review-check: ${c.usage}`);
    return 2;
  }
  const pr = Number(c.option("pr"));
  const sha = c.option("sha");
  const runId = c.option("run-id");
  if (!Number.isInteger(pr) || pr < 1 || !STAGE_SHA.test(sha) || !/^[1-9][0-9]*$/.test(runId)) {
    err("review-check: --pr, --sha or --run-id is malformed");
    return 2;
  }
  const identity = env.AGENT_KIT_FACTORY_IDENTITY ?? WORKFLOW_IDENTITY;
  try {
    const comments = (tracker ?? createGithubTracker({ gh, repo: c.repo })).readComments(pr);
    // The newest report of this run that the engine's identity wrote: anyone can
    // type a header, so a comment of anyone else's is never read.
    const report = comments
      .filter(
        (comment) =>
          reviewBare(comment.author) === reviewBare(identity) &&
          comment.body.startsWith(REVIEW_REPORT_TITLE) &&
          comment.body.includes(`/actions/runs/${runId})`),
      )
      .at(-1);
    const check = reviewStageCheck({
      report: report?.body ?? null,
      head: sha,
      refused: c.option("refused") ?? "",
    });
    writeStageCheck({
      gh,
      repo: c.repo,
      sha,
      check,
      targetUrl: reviewRunUrl(c.option, env, c.repo),
    });
    appendOutput(`state=${check.state}`);
    out(`factory/review: ${check.state} (${check.description})`);
    return 0;
  } catch (error) {
    err(`::error title=Stage check not written::${String(error.message).replace(/\s+/g, " ")}`);
    return 1;
  }
}
