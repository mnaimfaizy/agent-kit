// The QA Stage's trusted steps, as commands of the Kit-owned bundle
// (`node .github/agent-factory/sweep.mjs <command>`), run by the `factory-qa`
// Caller (examples/factory/factory-qa.yml). No agent runs in these jobs. The
// QA Report they read is a pull request comment the engine's identity wrote,
// and the status they write is the Stage check (ADR 0035).
//
//   qa-target  --issue <n>
//              finds the open pull request of the task's newest build Attempt
//              (branch factory/<issue>/attempt-<n>, from this repository) and
//              prints `pr_number=` and `head_sha=` to GITHUB_OUTPUT. None: exit 1.
//   qa-start   --sha <head> [--run-url <url>]
//              writes `factory/qa` as `pending` on the head.
//   qa-check   --pr <n> --sha <head> [--run-url <url>]
//              reads the newest QA Report comment (first line `<!-- qa-report -->`)
//              the engine's identity wrote, and writes `factory/qa` on the head
//              from its strict header: `success` or `failure`, or `error` when
//              there is no valid report for this head. Matches no run link.
//              Prints `state=`. Exit 0 whatever the state (the status is the
//              result); 1 when the status cannot be written.
//   qa-declare --issue <n> --pr <n> --sha <head>
//              the QA reusable's one step (factory-qa-reusable.yml), no agent:
//              decides from the latest valid plan comment's `qa` and the pull
//              request's final diff under the factory config's `qa.app_paths`
//              rule (decide.mjs), and posts the QA Report (report.mjs) as the
//              engine: "no manual QA needed", or a held report. Edits the
//              engine's own report for this head, never anyone else's comment.
//              Exit 0 when a report is in place; 1 when none could be (no
//              report, so `qa-check` writes `error`).
// Exit 2 is a usage error. The write token is the job's GITHUB_TOKEN, with
// `statuses: write`, so the creator is the Workflow engine's identity.

import { refreshPullRequest } from "../../pull-request/refresh-run.mjs";
import { checkPlanHeader } from "../checks/plan-header.mjs";
import { parseQaHeader, qaStageCheck, QA_REPORT_MARKER } from "../checks/qa.mjs";
import { STAGE_REPO, STAGE_SHA, writeStageCheck } from "../checks/stage-check.mjs";
import { WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { latestPlan } from "../plan/comment.mjs";
import { newestBuildPull } from "../review/command.mjs";
import { SWEEP_CONFIG_PATH } from "../sweep/run.mjs";
import { createGithubTracker } from "../tracker/github.mjs";
import { decideQa, qaAppPathsFromConfig } from "./decide.mjs";
import { renderQaReport } from "./report.mjs";

const qaBare = (login) =>
  String(login ?? "")
    .replace(/\[bot\]$/, "")
    .toLowerCase();

const qaOptionReader = (args) => (name) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

function qaContext({ env, args, need }) {
  const option = qaOptionReader(args);
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (!STAGE_REPO.test(repo)) return { usage: "GITHUB_REPOSITORY is not set" };
  for (const name of need) {
    if (!option(name)) return { usage: `--${name} is missing` };
  }
  return { option, repo };
}

const qaRunUrl = (option, env, repo) => {
  const given = option("run-url");
  if (given) return given;
  return env.GITHUB_RUN_ID
    ? `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`
    : undefined;
};

const qaFailure = (error, title = "Stage check not written") =>
  `::error title=${title}::${String(error.message).replace(/\s+/g, " ")}`;

export function runQaTarget({ gh, env, args, out, err, appendOutput }) {
  const c = qaContext({ env, args, need: ["issue"] });
  if (c.usage) {
    err(`qa-target: ${c.usage}`);
    return 2;
  }
  const issue = Number(c.option("issue"));
  if (!Number.isInteger(issue) || issue < 1) {
    err("qa-target: --issue is not an issue number");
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
    if (!pull || !STAGE_SHA.test(pull.head?.sha ?? "")) {
      err(
        "::error title=No pull request::The task has no open pull request on a build Attempt's branch to check.",
      );
      return 1;
    }
    appendOutput(`pr_number=${Number(pull.number)}`);
    appendOutput(`head_sha=${pull.head.sha}`);
    out(`Checking QA of pull request #${pull.number} at ${pull.head.sha.slice(0, 7)}.`);
    return 0;
  } catch (error) {
    err(qaFailure(error, "Pull request not found"));
    return 1;
  }
}

export function runQaStart({ gh, env, args, out, err }) {
  const c = qaContext({ env, args, need: ["sha"] });
  if (c.usage) {
    err(`qa-start: ${c.usage}`);
    return 2;
  }
  const sha = c.option("sha");
  if (!STAGE_SHA.test(sha)) {
    err("qa-start: --sha is not a commit sha");
    return 2;
  }
  try {
    writeStageCheck({
      gh,
      repo: c.repo,
      sha,
      check: qaStageCheck({ started: true }),
      targetUrl: qaRunUrl(c.option, env, c.repo),
    });
    out("factory/qa: pending");
    return 0;
  } catch (error) {
    err(qaFailure(error));
    return 1;
  }
}

export function runQaCheck({ gh, env, args, out, err, appendOutput, tracker }) {
  const c = qaContext({ env, args, need: ["pr", "sha"] });
  if (c.usage) {
    err(`qa-check: ${c.usage}`);
    return 2;
  }
  const pr = Number(c.option("pr"));
  const sha = c.option("sha");
  if (!Number.isInteger(pr) || pr < 1 || !STAGE_SHA.test(sha)) {
    err("qa-check: --pr or --sha is malformed");
    return 2;
  }
  const identity = env.AGENT_KIT_FACTORY_IDENTITY ?? WORKFLOW_IDENTITY;
  try {
    const comments = (tracker ?? createGithubTracker({ gh, repo: c.repo })).readComments(pr);
    // The newest QA Report the engine's identity wrote: anyone can type a
    // header, so a comment of anyone else's is never read. A report for an
    // older head is the newest when nothing newer exists: it reads as another commit.
    const report = comments
      .filter(
        (comment) =>
          qaBare(comment.author) === qaBare(identity) &&
          String(comment.body).split("\n", 1)[0].trim() === QA_REPORT_MARKER,
      )
      .at(-1);
    const check = qaStageCheck({ report: report?.body ?? null, head: sha });
    writeStageCheck({
      gh,
      repo: c.repo,
      sha,
      check,
      targetUrl: qaRunUrl(c.option, env, c.repo),
    });
    appendOutput(`state=${check.state}`);
    out(`factory/qa: ${check.state} (${check.description})`);
    refreshText({ gh, repo: c.repo, pr, out });
    return 0;
  } catch (error) {
    err(qaFailure(error));
    return 1;
  }
}

/**
 * The pull request's managed blocks, written again once QA has a result: the evidence and risk
 * belong to the head QA judged. Only a notice on failure, because the Stage check is the result
 * and the merge gate holds on text written for another head.
 */
function refreshText({ gh, repo, pr, out }) {
  try {
    const done = refreshPullRequest({ gh, repo, number: pr });
    if (done.result === "refused")
      out(`notice: the pull request text was not refreshed: ${done.reason}`);
  } catch (error) {
    out(`notice: the pull request text was not refreshed (${error.message})`);
  }
}

/** The `qa` sentence of the latest valid engine-authored plan comment, or null. */
function qaPlanSentence(comments, isEngine) {
  const plan = latestPlan(comments, isEngine);
  if (!plan || plan.data === undefined) return null;
  const checked = checkPlanHeader(plan.data, { trusted: true });
  return checked.ok ? checked.header.qa : null;
}

/**
 * Posts `body` as the engine's QA Report for `sha`: the newest report comment
 * the engine wrote, when it names this head, is edited in place (only if the
 * text differs); otherwise a new comment is posted.
 */
function postQaReport({ tracker, pr, sha, body, isEngine, onlyOver }) {
  const newest = tracker
    .readComments(pr)
    .filter(
      (comment) =>
        isEngine(comment.author) &&
        String(comment.body).split("\n", 1)[0].trim() === QA_REPORT_MARKER,
    )
    .at(-1);
  if (onlyOver) {
    // Only replaces this head's engine report of that kind; posts nothing new.
    const header = newest ? parseQaHeader(newest.body) : null;
    if (header?.commit === sha && header.kind === onlyOver) tracker.editComment(newest.id, body);
    return;
  }
  if (newest && parseQaHeader(newest.body)?.commit === sha) {
    if (newest.body !== body) tracker.editComment(newest.id, body);
    return;
  }
  tracker.postComment(pr, body);
}

/**
 * Gathers what the decision reads, each from a trusted place: the plan comment
 * (the engine's), the pull request's final diff, and the path rule of the
 * default branch's config. This is the seam's input side: a later QA that runs
 * replaces this and `decideQa`, and nothing after the verdict.
 */
function readQaInputs({ tracker, issue, pr, sha, isEngine, out }) {
  const pull = tracker.readPull(pr);
  // The final diff must be the head's: a head that moved since `qa-target` is no report here.
  if (pull.head !== sha) throw new Error(`the pull request's head is no longer ${sha}`);
  let configText = null;
  try {
    configText = tracker.readFile(SWEEP_CONFIG_PATH, tracker.defaultBranch());
  } catch (error) {
    out(
      `notice: ${SWEEP_CONFIG_PATH} could not be read (${error.message}): every path counts as an app path`,
    );
  }
  const rule = qaAppPathsFromConfig(configText);
  if (rule.problem) out(`notice: ${rule.problem}: every path counts as an app path`);
  return {
    planQa: qaPlanSentence(tracker.readComments(issue), isEngine),
    changedPaths: pull.files,
    appPaths: rule.value,
  };
}

export function runQaDeclare({ gh, env, args, out, err, tracker }) {
  const c = qaContext({ env, args, need: ["issue", "pr", "sha"] });
  if (c.usage) {
    err(`qa-declare: ${c.usage}`);
    return 2;
  }
  const issue = Number(c.option("issue"));
  const pr = Number(c.option("pr"));
  const sha = c.option("sha");
  if (!Number.isInteger(issue) || issue < 1 || !Number.isInteger(pr) || pr < 1) {
    err("qa-declare: --issue or --pr is not a number");
    return 2;
  }
  if (!STAGE_SHA.test(sha)) {
    err("qa-declare: --sha is not a commit sha");
    return 2;
  }
  const identity = env.AGENT_KIT_FACTORY_IDENTITY ?? WORKFLOW_IDENTITY;
  const isEngine = (login) => qaBare(login) === qaBare(identity);
  // Built before the try, so the catch can reach the same tracker.
  let t;
  try {
    t = tracker ?? createGithubTracker({ gh, repo: c.repo });
    const verdict = decideQa(readQaInputs({ tracker: t, issue, pr, sha, isEngine, out }));
    postQaReport({ tracker: t, pr, sha, body: renderQaReport({ head: sha, verdict }), isEngine });
    out(
      verdict.kind === "none-needed"
        ? "QA Report: no manual QA needed"
        : "QA Report: held for a person",
    );
    refreshText({ gh, repo: c.repo, pr, out });
    return 0;
  } catch (error) {
    err(qaFailure(error, "QA Report not posted"));
    if (t) holdStaleReport({ tracker: t, pr, sha, isEngine });
    return 1;
  }
}

/**
 * A run that could not decide must not leave an earlier "no manual QA needed" for
 * this head standing for `check` to read: it is turned into a held report, best
 * effort (a tracker that cannot be written leaves it as it is).
 */
function holdStaleReport({ tracker, pr, sha, isEngine }) {
  try {
    const verdict = {
      kind: "held",
      text: "QA could not be declared again for this commit, so QA needs a person",
    };
    postQaReport({
      tracker,
      pr,
      sha,
      body: renderQaReport({ head: sha, verdict }),
      isEngine,
      onlyOver: "none-needed",
    });
  } catch {
    // The error above already says why no report was written.
  }
}
