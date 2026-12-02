// The build Stage's trusted steps, as commands of the Kit-owned bundle
// (`node .github/agent-factory/sweep.mjs <command>`), run by
// agent-implement-reusable.yml when its `factory` input is on. Each is the
// argument parsing and the tracker around pure code, with the process boundary
// (`gh`, `git`, files) handed in, so a test drives them over fakes
// (scripts/factory-build-command.test.mjs).
//
//   build-plan   --issue <n> --plan-out <file> --paths-out <file>
//                writes the latest plan comment and its Allowed paths for the
//                builder's brief. No valid plan: exit 1.
//   build-check  --issue <n> --claim <nonce> --attempt <n> --bundle <file>
//                --result <file> --base-sha <sha>
//                runs after the builder, before anything is pushed. It reads
//                the bundle as git objects (never a checkout), refuses a diff
//                outside the latest plan's Allowed paths as one failed Attempt,
//                and turns a wider-paths result into a Decision Request.
//                Prints `ending=ok|wider-paths|failed` and `bundle_sha256=`
//                to GITHUB_OUTPUT. Exit 0 for ok and wider-paths, 1 for failed.
//   build-pr     --issue <n> --base-branch <b> --branch <name> --sha <sha> --result <file>
//                runs in the publish job, after the push, with the App's token as
//                GH_TOKEN: opens the pull request that closes the issue (the one
//                call whose token starts CI). Prints `number=` and `url=`.
//   build-finish --issue <n> --claim <nonce> --attempt <n> --launch <result>
//                --check <ending> --publish <result>
//                leaves the failure note for a Stage that ended with neither a
//                pull request nor a note, so the Dispatcher counts the Attempt.
//
// Exit 2 is a usage error. Nothing the agent wrote reaches a log, and the
// comments are written with the job's `GITHUB_TOKEN`: the App token is in no
// command of this file.

import { createHash } from "node:crypto";

import { checkAllowedPaths } from "../checks/allowed-paths.mjs";
import { checkPlanHeader } from "../checks/plan-header.mjs";
import { WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { latestPlan } from "../plan/comment.mjs";
import { createGithubTracker } from "../tracker/github.mjs";
import { factoryPullRequestText } from "./pull-request.mjs";
import {
  buildFailureFor,
  parseWiderPathsRequest,
  renderBuildFailure,
  renderWiderPathsRequest,
  widerPathsRequestFor,
} from "./notes.mjs";

const BUILD_REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BUILD_FULL_SHA = /^[0-9a-f]{40}$/;
/** The most commits the check reads; the publish step holds the bundle to fewer. */
const MAX_COMMITS = 200;
const MAX_LISTED_PATHS = 15;

const bareLogin = (login) =>
  String(login ?? "")
    .replace(/\[bot\]$/, "")
    .toLowerCase();

/** Reads one `--name value` option. */
const optionReader = (args) => (name) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

function stepContext({ gh, env, args, tracker, err, need }) {
  const option = optionReader(args);
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (!BUILD_REPO_SLUG.test(repo)) return { usage: "GITHUB_REPOSITORY is not set" };
  const issue = Number(option("issue"));
  if (!Number.isInteger(issue) || issue < 1) return { usage: "--issue is not an issue number" };
  for (const name of need) {
    if (!option(name)) return { usage: `--${name} is missing` };
  }
  const identity = env.AGENT_KIT_FACTORY_IDENTITY ?? WORKFLOW_IDENTITY;
  return {
    option,
    issue,
    tracker: tracker ?? createGithubTracker({ gh, repo }),
    isEngine: (login) => bareLogin(login) === bareLogin(identity),
    err,
  };
}

/** The latest valid plan on the issue: its comment body and its checked header, or null. */
function readPlan(tracker, issue, isEngine) {
  const comments = tracker.readComments(issue);
  const plan = latestPlan(comments, isEngine);
  if (!plan) return { comments, plan: null };
  const checked = checkPlanHeader(plan.data, { trusted: true });
  if (!checked.ok) return { comments, plan: null };
  const body = comments.find((c) => String(c.id) === String(plan.commentId))?.body ?? "";
  return { comments, plan: { n: plan.n, body, header: checked.header } };
}

export function runBuildPlan({ gh, env, args, writeFile, out, err, tracker }) {
  const c = stepContext({ gh, env, args, tracker, err, need: ["plan-out", "paths-out"] });
  if (c.usage) {
    err(`build-plan: ${c.usage}`);
    return 2;
  }
  try {
    const { plan } = readPlan(c.tracker, c.issue, c.isEngine);
    if (!plan) {
      err("::error title=No verified plan::The issue has no valid plan comment of the engine's.");
      return 1;
    }
    writeFile(c.option("plan-out"), `${plan.body}\n`);
    writeFile(c.option("paths-out"), `${plan.header.allowed_paths.join("\n")}\n`);
    out(`Plan ${plan.n}: ${plan.header.allowed_paths.length} Allowed path(s).`);
    return 0;
  } catch (error) {
    err(`::error title=Plan not read::${String(error.message).replace(/\s+/g, " ")}`);
    return 1;
  }
}

/**
 * The paths a bundle changes on top of `baseSha`, read as git objects alone:
 * every commit's paths, renames off, so a rename lists both ends.
 * @returns {{ paths: string[], commits: number }}
 */
export function bundleChangedPaths({ git, bundle, baseSha }) {
  const run = (args) => {
    const result = git(args);
    if (result.status !== 0) throw new Error("git refused the bundle");
    return result.stdout;
  };
  run(["cat-file", "-e", `${baseSha}^{commit}`]);
  // fsck on the way in, with the tree-entry checks that default to warnings
  // raised to errors, as the publish step's own fetch does.
  run([
    "-c",
    "fetch.fsckObjects=true",
    "-c",
    "transfer.fsckObjects=true",
    ...["hasDotgit", "hasDot", "hasDotdot", "zeroPaddedFilemode"].flatMap((id) => [
      "-c",
      `fetch.fsck.${id}=error`,
    ]),
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-recurse-submodules",
    "--no-auto-maintenance",
    "--no-write-fetch-head",
    bundle,
    "+HEAD:refs/agent-factory/build",
  ]);
  const tip = run(["rev-parse", "--verify", "refs/agent-factory/build^{commit}"]).trim();
  if (tip === baseSha) throw new Error("the bundle holds no new commit");
  const commits = run(["rev-list", "--reverse", `${baseSha}..${tip}`])
    .split("\n")
    .filter(Boolean);
  if (commits.length === 0 || commits.length > MAX_COMMITS) {
    throw new Error(`the bundle holds ${commits.length} commits`);
  }
  const seen = new Set();
  for (const sha of commits) {
    const names = run([
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--no-commit-id",
      "--root",
      "--name-only",
      sha,
    ]);
    for (const path of names.split("\0")) if (path !== "") seen.add(path);
  }
  return { paths: [...seen], commits: commits.length };
}

export function runBuildCheck({ gh, git, env, args, readFile, appendOutput, out, err, tracker }) {
  const c = stepContext({
    gh,
    env,
    args,
    tracker,
    err,
    need: ["claim", "attempt", "bundle", "result", "base-sha"],
  });
  if (c.usage) {
    err(`build-check: ${c.usage}`);
    return 2;
  }
  const claim = c.option("claim");
  const attempt = Number(c.option("attempt"));
  const baseSha = c.option("base-sha");
  if (!/^[A-Za-z0-9._:+-]+$/.test(claim) || !Number.isInteger(attempt) || attempt < 1) {
    err("build-check: --claim or --attempt is not valid");
    return 2;
  }
  if (!BUILD_FULL_SHA.test(baseSha)) {
    err("build-check: --base-sha is not a full sha");
    return 2;
  }
  const ending = (value) => appendOutput(`ending=${value}`);
  const fail = (comments, reasons) => {
    try {
      if (!buildFailureFor(comments, c.isEngine, claim)) {
        c.tracker.postComment(c.issue, renderBuildFailure({ claim, attempt, reasons }));
      }
    } catch (error) {
      err(`::warning title=Failure note not posted::${String(error.message).replace(/\s+/g, " ")}`);
    }
    err(`::error title=Build refused::${reasons[0]}`);
    ending("failed");
    return 1;
  };
  let comments = [];
  try {
    const read = readPlan(c.tracker, c.issue, c.isEngine);
    comments = read.comments;
    if (!read.plan) return fail(comments, ["the issue has no valid plan of the engine's"]);
    const allowed = read.plan.header.allowed_paths;

    const rawResult = readFile(c.option("result"));
    let result;
    try {
      result = rawResult ? JSON.parse(Buffer.from(rawResult).toString("utf8")) : null;
    } catch {
      result = null;
    }
    if (!result || typeof result.title !== "string" || typeof result.body !== "string") {
      return fail(comments, ["the implementer's result is missing or not a title and a body"]);
    }

    const request = parseWiderPathsRequest(result);
    if (request?.error) return fail(comments, [request.error]);
    if (request) {
      if (!widerPathsRequestFor(comments, c.isEngine, claim)) {
        c.tracker.postComment(
          c.issue,
          renderWiderPathsRequest({ claim, attempt, currentPaths: allowed, request }),
        );
      }
      out(`The builder asked for ${request.paths.length} wider path(s): nothing is pushed.`);
      ending("wider-paths");
      return 0;
    }

    const rawBundle = readFile(c.option("bundle"));
    if (!rawBundle) return fail(comments, ["the implementer left no bundle"]);
    let changed;
    try {
      changed = bundleChangedPaths({ git, bundle: c.option("bundle"), baseSha });
    } catch (error) {
      // git's own errors can quote the bundle; the kit's reasons do not.
      const own = /^the bundle holds/.test(error.message) || /no new commit/.test(error.message);
      return fail(comments, [own ? error.message : "the bundle could not be read as git objects"]);
    }
    if (changed.paths.length === 0) {
      return fail(comments, [
        "the build changed no file, so there is nothing to open a pull request for",
      ]);
    }
    const verdict = checkAllowedPaths({ allowedPaths: allowed, changedPaths: changed.paths });
    if (!verdict.ok) {
      const shown = verdict.outside.slice(0, MAX_LISTED_PATHS);
      const more = verdict.outside.length - shown.length;
      return fail(comments, [
        `the diff changes ${verdict.outside.length} path(s) outside the plan's Allowed paths:`,
        ...shown,
        ...(more > 0 ? [`and ${more} more`] : []),
      ]);
    }
    appendOutput(`bundle_sha256=${createHash("sha256").update(rawBundle).digest("hex")}`);
    out(`The diff of ${changed.commits} commit(s) stays inside the plan's Allowed paths.`);
    ending("ok");
    return 0;
  } catch (error) {
    err(`::error title=Build check failed::${String(error.message).replace(/\s+/g, " ")}`);
    ending("failed");
    return 1;
  }
}

export function runBuildFinish({ gh, env, args, out, err, tracker }) {
  const c = stepContext({
    gh,
    env,
    args,
    tracker,
    err,
    need: ["claim", "attempt", "launch", "publish"],
  });
  if (c.usage) {
    err(`build-finish: ${c.usage}`);
    return 2;
  }
  const claim = c.option("claim");
  const attempt = Number(c.option("attempt"));
  if (!/^[A-Za-z0-9._:+-]+$/.test(claim) || !Number.isInteger(attempt) || attempt < 1) {
    err("build-finish: --claim or --attempt is not valid");
    return 2;
  }
  const launch = c.option("launch");
  const check = c.option("check") ?? "";
  const publish = c.option("publish");
  try {
    // A Stage that ended in a pull request has nothing to record; one that
    // ended in a wider-paths request or a note of its own already did.
    if (launch === "success" && check === "ok" && publish === "success") return 0;
    const comments = c.tracker.readComments(c.issue);
    if (
      buildFailureFor(comments, c.isEngine, claim) ||
      widerPathsRequestFor(comments, c.isEngine, claim)
    ) {
      return 0;
    }
    const reason =
      launch !== "success"
        ? "the implementer left no usable result"
        : check !== "ok"
          ? "the build was not checked"
          : "the result or the bundle was refused, or the push or the pull request failed";
    c.tracker.postComment(c.issue, renderBuildFailure({ claim, attempt, reasons: [reason] }));
    out(`Recorded one failed Attempt: ${reason}.`);
    return 0;
  } catch (error) {
    err(`::error title=Failure not recorded::${String(error.message).replace(/\s+/g, " ")}`);
    return 1;
  }
}

/**
 * Opens the build's pull request, or finds the one already open for the branch.
 * `gh` carries the App's token in its environment (the step's GH_TOKEN).
 */
export function runBuildPr({ gh, env, args, readFile, appendOutput, out, err }) {
  const option = optionReader(args);
  const repo = env.GITHUB_REPOSITORY ?? "";
  const issue = option("issue") ?? "";
  const branch = option("branch") ?? "";
  const base = option("base-branch") ?? "";
  const sha = option("sha") ?? "";
  if (!BUILD_REPO_SLUG.test(repo) || !/^[1-9][0-9]*$/.test(issue) || !branch || !base) {
    err("build-pr: needs GITHUB_REPOSITORY, --issue, --branch and --base-branch");
    return 2;
  }
  if (!BUILD_FULL_SHA.test(sha)) {
    err("build-pr: --sha is not a full sha");
    return 2;
  }
  const json = (callArgs, input) => {
    const result = gh(callArgs, input);
    if (result.status !== 0) {
      throw new Error(`gh ${callArgs.slice(0, 3).join(" ")} failed`);
    }
    return JSON.parse(result.stdout || "null");
  };
  try {
    const raw = readFile(option("result") ?? "");
    const result = raw ? JSON.parse(Buffer.from(raw).toString("utf8")) : null;
    if (!result || typeof result.title !== "string" || typeof result.body !== "string") {
      throw new Error("the implementer's result is not a title and a body");
    }
    const encoded = branch.split("/").map(encodeURIComponent).join("/");
    const ref = json(["api", `repos/${repo}/git/ref/heads/${encoded}`]);
    if (ref?.object?.sha !== sha) throw new Error("the branch moved after it was pushed");
    const head = encodeURIComponent(`${repo.split("/")[0]}:${branch}`);
    const [existing] = json(["api", `repos/${repo}/pulls?state=open&head=${head}`]) ?? [];
    let pull = existing;
    if (!pull) {
      const text = factoryPullRequestText({ issue: Number(issue), result });
      pull = json(
        ["api", "-X", "POST", `repos/${repo}/pulls`, "--input", "-"],
        JSON.stringify({ ...text, head: branch, base, draft: false }),
      );
    }
    out(`The pull request: ${pull.html_url}`);
    appendOutput(`number=${pull.number}`);
    appendOutput(`url=${pull.html_url}`);
    return 0;
  } catch (error) {
    err(
      `::error title=Pull request not opened::${String(error.message).replace(/\s+/g, " ")}. The branch is pushed; the Dispatcher counts this Attempt.`,
    );
    return 1;
  }
}
