// The trusted steps that bound and measure a Stage run (#515), as commands of
// the Kit-owned bundle (`node .github/agent-factory/sweep.mjs <command>`), run
// by the four reusables when their `factory` input is on and by the QA Caller.
//
//   stage-limits   --stage <s> [--harness <h>] [--issue <n>]
//                  reads `limits.<stage>` from the factory config on the default
//                  branch (the Guarded copy, never the pull request's) and prints
//                  `flags=` (the Launcher's `--max-turns --max-tokens
//                  --scan-minutes`), `turns=`, `minutes=`, `tokens=` and, for a
//                  build, `size=` to GITHUB_OUTPUT. A build's row is the one the
//                  latest plan's Task size names, raised only by a write user's
//                  `A<n>: size m|l` answer. A harness the model proxy cannot front
//                  is refused first, with its reason (QA has no agent yet, so it takes no
//                  harness). Exit 1 refused, 2 usage.
//   stage-release  --issue <n> --claim <nonce> --attempt <n> --stage <s>
//                  (--exit-code <n> [--usage <file>] | --outcome <o> for qa)
//                  posts the Claim's release comment: stage, attempt, outcome and
//                  the proxy's tokens, once per Claim (src/claims/release.mjs).
//                  `--refused <value>` (a Stage refused before the
//                  Launcher, #687; any Stage but qa) adds a `Refused:` line, reads as a
//                  refusal (#731) and writes tokens=0; the sweep pauses on the line for plan
//                  and build. The marker keeps outcome=failed for older readers.
//                  `--launcher-code <n|none>` is the Launcher's real exit code, or
//                  `none` when it gave none (never inferred from an empty value or
//                  from `--exit-code 1`, which the outcome still reads), and gives
//                  the reason line; without it, a run gets no reason unless refused. `--run-id orc-<nonce>`
//                  names an Orchestrate run, used only where the runner's own
//                  GITHUB_* gives no Actions run link.
//                  QA has no agent yet, so its tokens are 0 and its outcome the
//                  check's. A missing or malformed usage file is `tokens=unknown`.
//                  Exit 0 posted or already there, 1 not written, 2 usage.
// Nothing the agent wrote reaches a log: the usage file holds two numbers.

import { readAnswers } from "../decision/answers.mjs";
import { WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { latestPlan } from "../plan/comment.mjs";
import { checkPlanHeader } from "../checks/plan-header.mjs";
import { createGithubTracker } from "../tracker/github.mjs";
import { checkFactoryHarness } from "../limits/harness.mjs";
import { limitFlags, stageLimits, taskSizeOf } from "../limits/limits.mjs";
import {
  OUTCOMES,
  isEngineRunId,
  outcomeOf,
  parseReleaseComment,
  parseUsage,
  reasonOf,
  renderReleaseComment,
  runUrlOf,
} from "./release.mjs";
import { parseRefusal } from "../checks/refusal.mjs";

const CLAIMS_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CONFIG_PATH = ".github/factory/config.json";
const claimsBare = (login) =>
  String(login ?? "")
    .replace(/\[bot\]$/, "")
    .toLowerCase();

const claimsOption = (args) => (name) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

const claimsFailure = (error, title) =>
  `::error title=${title}::${String(error.message ?? error).replace(/\s+/g, " ")}`;

/** The size a build runs at, from the latest plan and the answers after it. */
function claimsBuildSize({ tracker, issue, isEngine }) {
  const comments = tracker.readComments(issue);
  const plan = latestPlan(comments, isEngine);
  if (!plan) return { error: "the issue has no valid plan comment of the engine's" };
  const checked = checkPlanHeader(plan.data, { trusted: true });
  if (!checked.ok) return { error: "the latest plan's header is not valid" };
  const planAt = comments.findIndex((c) => String(c.id) === String(plan.commentId));
  const authors = [...new Set(comments.map((c) => c.author).filter((a) => a && !isEngine(a)))];
  const answered = readAnswers(comments, { isEngine, writers: tracker.readWriters(authors) });
  const answers =
    answered.status === "answered" && answered.request.index > planAt ? answered.answers : [];
  return taskSizeOf({ header: checked.header, answers });
}

export function runStageLimits({ gh, env, args, out, err, appendOutput, tracker }) {
  const option = claimsOption(args);
  const repo = env.GITHUB_REPOSITORY ?? "";
  const stage = option("stage");
  const harness = option("harness");
  // QA runs no agent yet, so it has no harness to check: its limits are read
  // and checked, and the Launcher run lands with the QA reusable ticket.
  if (!CLAIMS_SLUG.test(repo) || !stage || (harness === undefined && stage !== "qa")) {
    err("usage: stage-limits --stage <s> --harness <h> [--issue <n>] (with GITHUB_REPOSITORY set)");
    return 2;
  }
  const checked = harness === undefined ? { ok: true } : checkFactoryHarness(harness);
  if (!checked.ok) {
    err(`::error title=Harness refused for a Factory Stage::${checked.reason}`);
    return 1;
  }
  try {
    const t = tracker ?? createGithubTracker({ gh, repo });
    const configText = t.readFile(CONFIG_PATH, t.defaultBranch());
    let size;
    if (stage === "build") {
      const issue = Number(option("issue"));
      if (!Number.isInteger(issue) || issue < 1) {
        err("usage: stage-limits --stage build needs --issue <n>");
        return 2;
      }
      const identity = claimsBare(env.AGENT_KIT_FACTORY_IDENTITY ?? WORKFLOW_IDENTITY);
      const found = claimsBuildSize({
        tracker: t,
        issue,
        isEngine: (l) => claimsBare(l) === identity,
      });
      if (found.error) {
        err(claimsFailure(found.error, "Task size not read"));
        return 1;
      }
      size = found.size;
      if (found.raisedBy) out(`Task size raised to ${size} by ${found.raisedBy}.`);
    }
    const result = stageLimits({ configText, stage, size });
    if (result.error) {
      err(claimsFailure(result.error, "Limits refused"));
      return 1;
    }
    const { turns, minutes, tokens } = result.limits;
    appendOutput(`flags=${limitFlags(result.limits).join(" ")}`);
    appendOutput(`turns=${turns}`);
    appendOutput(`minutes=${minutes}`);
    appendOutput(`tokens=${tokens}`);
    if (size) appendOutput(`size=${size}`);
    out(
      `Limits for ${stage}${size ? ` (size ${size})` : ""}: ${turns} turns, ${minutes} minutes, ${tokens} tokens.`,
    );
    return 0;
  } catch (error) {
    err(claimsFailure(error, "Limits not read"));
    return 1;
  }
}

/** An exit code option: a whole number, `none` for no code (null), or undefined when absent or not plain. */
function codeOption(value, { none = false } = {}) {
  if (none && value === "none") return null;
  return /^[0-9]{1,3}$/.test(String(value ?? "")) ? Number(value) : undefined;
}

export function runStageRelease({ gh, env, args, readFile, out, err, tracker }) {
  const option = claimsOption(args);
  const repo = env.GITHUB_REPOSITORY ?? "";
  const issue = Number(option("issue"));
  const attempt = Number(option("attempt"));
  const claim = option("claim") ?? "";
  const stage = option("stage") ?? "";
  const usage = () =>
    err(
      "usage: stage-release --issue <n> --claim <nonce> --attempt <n> --stage <s> (--exit-code <n> [--launcher-code <n|none>] [--usage <file>] | --outcome <o> for qa)",
    );
  if (!CLAIMS_SLUG.test(repo) || !Number.isInteger(issue) || issue < 1 || !claim) {
    usage();
    return 2;
  }
  let release;
  if (stage === "qa") {
    // No agent runs in QA yet: the Launcher run lands with the QA reusable
    // ticket, so its tokens are 0 and its outcome is the check's.
    const outcome = option("outcome");
    if (!OUTCOMES.includes(outcome)) {
      usage();
      return 2;
    }
    release = { claim, stage, attempt, outcome, tokens: 0 };
  } else {
    const exitCode = codeOption(option("exit-code"));
    const given = option("launcher-code");
    // Absent: the reason is not told. `none`: the Launcher gave no code.
    const launcherCode = given === undefined ? undefined : codeOption(given, { none: true });
    if (exitCode === undefined || (given !== undefined && launcherCode === undefined)) {
      usage();
      return 2;
    }
    const file = option("usage");
    const bytes = file ? readFile(file) : null;
    const text = bytes === null || bytes === undefined ? null : Buffer.from(bytes).toString("utf8");
    const ended = outcomeOf({ exitCode, usageText: text });
    const parsed = text === null ? null : parseUsage(text);
    release = {
      claim,
      stage,
      attempt,
      ...ended,
      reason: reasonOf({
        outcome: ended.outcome,
        launcherCode,
        usage: parsed,
      }),
      // The usage line needs the usage file's split; a refusal drops it below, QA never has one.
      ...(parsed?.split
        ? { usage: { split: parsed.split, model: parsed.model, credential: parsed.credential } }
        : {}),
    };
  }
  // The run's link: the runner's own environment, else the engine's run id. Never an input.
  const runUrl = runUrlOf(env);
  const engineRun = option("run-id");
  // A Stage (any but qa) refused before its Launcher started (#687): a value of the closed
  // list or nothing. The sweep pauses on the line for plan and build (no check). Any other value is dropped, so a bad one never blocks the release.
  const refused = option("refused");
  if (stage !== "qa" && refused && parseRefusal(refused)) {
    // The Launcher never started, so no model tokens were spent: 0 is true, and `unknown` would
    // be charged at the Stage's full cap against the Daily cap.
    release.refused = refused;
    release.tokens = 0;
    delete release.usage;
    // Whatever the exit code and usage file say, the marker's outcome is `failed`, never `done`
    // or `stopped`: older readers drop a release with an outcome they do not know (#731).
    release.outcome = "failed";
    release.reason = reasonOf({ outcome: release.outcome, refused });
  }
  if (runUrl) release.runUrl = runUrl;
  else if (isEngineRunId(engineRun)) release.engineRun = engineRun;
  let body;
  try {
    body = renderReleaseComment(release);
  } catch (error) {
    usage();
    err(claimsFailure(error, "Release not written"));
    return 2;
  }
  try {
    const t = tracker ?? createGithubTracker({ gh, repo });
    const identity = claimsBare(env.AGENT_KIT_FACTORY_IDENTITY ?? WORKFLOW_IDENTITY);
    const there = t.readComments(issue).some((c) => {
      const posted = parseReleaseComment(c.body);
      return claimsBare(c.author) === identity && posted?.claim === claim && posted.stage === stage;
    });
    if (there) {
      out(`The ${stage} Claim's release is already on the issue.`);
      return 0;
    }
    t.postComment(issue, body);
    const ended = release.refused ? "refused" : release.outcome;
    out(`Release: ${stage} attempt ${attempt}, ${ended}, tokens ${release.tokens}.`);
    return 0;
  } catch (error) {
    err(claimsFailure(error, "Release not written"));
    return 1;
  }
}
