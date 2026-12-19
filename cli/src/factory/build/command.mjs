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
//   build-check  --issue <n> --claim <nonce> --attempt <n> --allowed-paths <file>
//                --bundle <file> --result <file> --base-sha <sha>
//                runs in the publish job after the builder, before any token
//                exists or anything is pushed. It reads the bundle as git
//                objects (never a checkout), refuses a diff outside the plan's
//                Allowed paths as one failed Attempt, and turns a wider-paths
//                result into a Decision Request. It reads and writes no GitHub
//                state: it prints `ending=ok|wider-paths|failed` and `note=`
//                (the comment for the report job to post, base64) to
//                GITHUB_OUTPUT. Exit 0 for ok and wider-paths, 1 for failed.
//   build-pr     --issue <n> --base-branch <b> --branch <name> --sha <sha>
//                --merge-base <sha> --result <file>
//                runs in the publish job, after the push, with the App's token as
//                GH_TOKEN: opens, or updates, the pull request that closes the
//                issue through the Kit-owned runner (cli/src/pull-request/), which
//                refuses a merge base that is not the branch's. The create is the
//                call whose token starts CI. Prints `number=` and `url=`.
// Exit 2 is a usage error. Nothing the agent wrote reaches a log. Only build-pr
// is run with the App's token, and it writes no comment: the notes are posted
// by the report job, with the job's `GITHUB_TOKEN`.

import { earlierFindings } from "./findings.mjs";
import { createHash } from "node:crypto";

import { invalidStageResult, normaliseStageResult } from "../../stage/result.mjs";
import { priorAttemptBranches } from "./attempt-branch.mjs";

import { checkAllowedPaths } from "../checks/allowed-paths.mjs";
import { agentCommitRefusal, closesAnIssue, refusedBundlePath } from "../checks/bundle-paths.mjs";
import { checkPlanHeader } from "../checks/plan-header.mjs";
import { WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { latestPlan } from "../plan/comment.mjs";
import { createGithubTracker } from "../tracker/github.mjs";
import { factoryPullRequestText } from "./pull-request.mjs";
import { pullRequestConfigText } from "../../pull-request/command.mjs";
import { openPullRequest } from "../../pull-request/runner.mjs";
import { parseWiderPathsRequest, renderBuildFailure, renderWiderPathsRequest } from "./notes.mjs";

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

/**
 * The builder's result, from its bytes: a legacy title and body, or a version 1 Stage result
 * (cli/src/stage/result.mjs). `reason` is the kit's own words, never the builder's.
 * @param {Uint8Array | Buffer | null | undefined} raw
 * @returns {{ ok: true, value: any, outcome: string } | { ok: false, reason: string }}
 */
function readBuilderResult(raw) {
  if (!raw) return { ok: false, reason: "the implementer's result is missing" };
  const text = Buffer.from(raw).toString("utf8");
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: "the implementer's result is not JSON" };
  }
  if (value !== null && typeof value === "object" && "version" in value) {
    const reason = invalidStageResult(text);
    return reason === null
      ? { ok: true, value, outcome: normaliseStageResult(value).outcome }
      : { ok: false, reason: `the implementer's result is refused: ${reason}` };
  }
  // The legacy shape the wider-paths request and the first Factory builders use.
  if (!value || typeof value.title !== "string" || typeof value.body !== "string") {
    return { ok: false, reason: "the implementer's result is missing or not a title and a body" };
  }
  return { ok: true, value, outcome: "complete" };
}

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
    const { plan, comments } = readPlan(c.tracker, c.issue, c.isEngine);
    if (!plan) {
      err("::error title=No verified plan::The issue has no valid plan comment of the engine's.");
      return 1;
    }
    // The earlier Attempts' findings follow the plan, so the next builder reads them.
    const findings = earlierFindings(comments, c.isEngine);
    writeFile(c.option("plan-out"), `${plan.body}\n${findings ? `\n${findings}` : ""}`);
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
 * every commit's paths, renames off, so a rename lists both ends. It throws
 * unless the bundle is a straight line of single-parent commits on `baseSha`
 * (a merge commit's own changes would list no path) with no symlink or
 * submodule, and no commit message that closes an issue or carries a
 * `Co-authored-by:` or `Signed-off-by:` trailer, and no commit whose author or
 * committer is not the Stage's fixed identity (checks/bundle-paths.mjs), for
 * either kind. A `build` bundle
 * must also have no path checks/bundle-paths.mjs
 * refuses. A security Fix pass patch (`fix`) is not held to that here: a patch
 * on a protected path is posted as review suggestions for a person, and is
 * refused where it would be pushed (security/publish.mjs, build/host.mjs).
 * @param {{ git: Function, bundle: string, baseSha: string, kind: "build" | "fix" }} input
 * @returns {{ paths: string[], commits: number, tip: string }}
 */
export function bundleChangedPaths({ git, bundle, baseSha, kind }) {
  if (kind !== "build" && kind !== "fix") throw new Error("the bundle's kind is not named");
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
  const lines = run(["rev-list", "--reverse", "--parents", `${baseSha}..${tip}`])
    .split("\n")
    .filter(Boolean);
  if (lines.length === 0 || lines.length > MAX_COMMITS) {
    throw new Error(`the bundle holds ${lines.length} commits`);
  }
  const seen = new Set();
  let previous = baseSha;
  for (const line of lines) {
    const [sha, ...parents] = line.split(" ");
    if (parents.length !== 1 || parents[0] !== previous) {
      throw new Error("the bundle is not a straight line on top of its base");
    }
    // Raw, so each path comes with the mode it ends up with.
    const fields = run([
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--no-commit-id",
      "--root",
      sha,
    ]).split("\0");
    for (let at = 0; at + 1 < fields.length; at += 2) {
      const mode = fields[at].split(" ")[1];
      const path = fields[at + 1];
      if (mode === "120000" || mode === "160000") {
        throw new Error("the bundle adds a symlink or a submodule");
      }
      if (kind === "build") {
        const refused = refusedBundlePath(path);
        if (refused) throw new Error(refused);
      }
      seen.add(path);
    }
    const raw = run(["cat-file", "commit", sha]);
    if (closesAnIssue(raw.slice(raw.indexOf("\n\n") + 2))) {
      throw new Error("a commit message in the bundle closes an issue");
    }
    const refusal = agentCommitRefusal(raw);
    if (refusal === "identity") {
      throw new Error("a commit in the bundle is not the Stage's own author and committer");
    }
    if (refusal === "trailer") {
      throw new Error("a commit message in the bundle carries an attribution trailer");
    }
    previous = sha;
  }
  if (previous !== tip) throw new Error("the bundle's tip is not its last checked commit");
  return { paths: [...seen], commits: lines.length, tip };
}

export function runBuildCheck({ git, env, args, readFile, appendOutput, out, err }) {
  const option = optionReader(args);
  const issue = option("issue") ?? "";
  const claim = option("claim") ?? "";
  const attempt = Number(option("attempt"));
  const baseSha = option("base-sha") ?? "";
  for (const name of ["allowed-paths", "bundle", "result"]) {
    if (!option(name)) {
      err(`build-check: --${name} is missing`);
      return 2;
    }
  }
  if (!/^[1-9][0-9]*$/.test(issue) || !/^[A-Za-z0-9._:+-]+$/.test(claim)) {
    err("build-check: --issue or --claim is not valid");
    return 2;
  }
  if (!Number.isInteger(attempt) || attempt < 1 || !BUILD_FULL_SHA.test(baseSha)) {
    err("build-check: --attempt or --base-sha is not valid");
    return 2;
  }
  // The ending, and the comment the report job posts for it (base64, one line).
  const end = (ending, note) => {
    appendOutput(`ending=${ending}`);
    if (note) appendOutput(`note=${Buffer.from(note, "utf8").toString("base64")}`);
  };
  const fail = (reasons) => {
    err(`::error title=Build refused::${reasons[0]}`);
    end("failed", renderBuildFailure({ claim, attempt, reasons }));
    return 1;
  };
  try {
    const rawPaths = readFile(option("allowed-paths"));
    const allowed = rawPaths
      ? Buffer.from(rawPaths)
          .toString("utf8")
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
    if (allowed.length === 0) return fail(["the plan's Allowed paths are missing"]);

    const read = readBuilderResult(readFile(option("result")));
    if (!read.ok) return fail([read.reason]);
    const result = read.value;
    // Work the builder says it could not do is one failed Attempt: nothing is pushed for a
    // pull request that would have nothing to show. Partial work goes on, to a draft.
    if (read.outcome === "blocked" || read.outcome === "failed") {
      return fail([`the implementer reported its work as ${read.outcome}`]);
    }

    const request = parseWiderPathsRequest(result);
    if (request?.error) return fail([request.error]);
    if (request) {
      out(`The builder asked for ${request.paths.length} wider path(s): nothing is pushed.`);
      end(
        "wider-paths",
        renderWiderPathsRequest({ claim, attempt, currentPaths: allowed, request }),
      );
      return 0;
    }

    if (!readFile(option("bundle"))) return fail(["the implementer left no bundle"]);
    let changed;
    try {
      changed = bundleChangedPaths({ git, bundle: option("bundle"), baseSha, kind: "build" });
    } catch (error) {
      // git's own errors can quote the bundle; the kit's reasons do not.
      const own = /^the bundle /.test(error.message);
      return fail([own ? error.message : "the bundle could not be read as git objects"]);
    }
    if (changed.paths.length === 0) {
      return fail(["the build changed no file, so there is nothing to open a pull request for"]);
    }
    const verdict = checkAllowedPaths({ allowedPaths: allowed, changedPaths: changed.paths });
    if (!verdict.ok) {
      const shown = verdict.outside.slice(0, MAX_LISTED_PATHS);
      const more = verdict.outside.length - shown.length;
      return fail([
        `the diff changes ${verdict.outside.length} path(s) outside the plan's Allowed paths:`,
        ...shown,
        ...(more > 0 ? [`and ${more} more`] : []),
      ]);
    }
    out(`The diff of ${changed.commits} commit(s) stays inside the plan's Allowed paths.`);
    end("ok");
    return 0;
  } catch (error) {
    err(`::error title=Build check failed::${String(error.message).replace(/\s+/g, " ")}`);
    end(
      "failed",
      renderBuildFailure({ claim, attempt, reasons: ["the build could not be checked"] }),
    );
    return 1;
  }
}

/**
 * The open pull requests on an earlier Attempt's branch of the task. A read that fails is no
 * pull request found: this is a note for the log, and it never fails the step that opened one.
 * @returns {{ number: number, branch: string }[]}
 */
function earlierAttemptPulls({ gh, repo, issue, branch }) {
  const attempt = Number(/\/attempt-([1-9][0-9]*)$/.exec(branch)?.[1]);
  if (!Number.isInteger(attempt)) return [];
  const listed = gh([
    "api",
    "--paginate",
    "--slurp",
    `repos/${repo}/pulls?state=open&per_page=100`,
  ]);
  if (listed.status !== 0) return [];
  let pulls;
  try {
    pulls = JSON.parse(listed.stdout).flat();
  } catch {
    return [];
  }
  const heads = new Map(
    (Array.isArray(pulls) ? pulls : [])
      .filter((p) => p?.head?.repo?.full_name === repo && typeof p.head.ref === "string")
      .map((p) => [p.head.ref, p.number]),
  );
  return priorAttemptBranches([...heads.keys()], issue, attempt).map((p) => ({
    number: heads.get(p.branch),
    branch: p.branch,
  }));
}

/**
 * Opens the build's pull request, or rewrites the one already open for the
 * branch. `gh` carries the App's token in its environment (the step's GH_TOKEN).
 */
export function runBuildPr({ gh, git, env, args, readFile, appendOutput, out, err }) {
  const option = optionReader(args);
  const repo = env.GITHUB_REPOSITORY ?? "";
  const issue = option("issue") ?? "";
  const branch = option("branch") ?? "";
  const base = option("base-branch") ?? "";
  const sha = option("sha") ?? "";
  const mergeBase = option("merge-base") ?? "";
  if (!BUILD_REPO_SLUG.test(repo) || !/^[1-9][0-9]*$/.test(issue) || !branch || !base) {
    err("build-pr: needs GITHUB_REPOSITORY, --issue, --branch and --base-branch");
    return 2;
  }
  if (!BUILD_FULL_SHA.test(sha) || !BUILD_FULL_SHA.test(mergeBase)) {
    err("build-pr: --sha or --merge-base is not a full sha");
    return 2;
  }
  try {
    const read = readBuilderResult(readFile(option("result") ?? ""));
    if (!read.ok) throw new Error(read.reason);
    const result = read.value;
    // Only complete work opens ready for review; partial work stays a draft, and a pull
    // request already ready for review is never rewritten to say less than it is.
    const partial = read.outcome !== "complete";
    const encoded = branch.split("/").map(encodeURIComponent).join("/");
    const ref = gh(["api", `repos/${repo}/git/ref/heads/${encoded}`]);
    if (ref.status !== 0) throw new Error("the pushed branch could not be read");
    if (JSON.parse(ref.stdout)?.object?.sha !== sha) {
      throw new Error("the branch moved after it was pushed");
    }
    const pull = openPullRequest({
      gh,
      git,
      config: pullRequestConfigText({ git, readFile }),
      repo,
      ...factoryPullRequestText({ issue: Number(issue), result, head: sha }),
      mergeBase,
      base,
      head: branch,
      headRef: sha,
      draft: partial,
      requireDraft: partial,
    });
    out(`The pull request: ${pull.url}`);
    appendOutput(`number=${pull.number}`);
    appendOutput(`url=${pull.url}`);
    // The pull requests of this task's earlier Attempts stay open until the sweep closes them
    // as superseded: their branches are this Attempt's history and are never deleted.
    const earlier = earlierAttemptPulls({ gh, repo, issue, branch });
    if (earlier.length > 0) {
      appendOutput(`earlier=${earlier.map((p) => p.number).join(",")}`);
      out(`Earlier Attempts' pull requests: ${earlier.map((p) => `#${p.number}`).join(", ")}.`);
    }
    return 0;
  } catch (error) {
    // The runner's message only: what gh said is never quoted here.
    err(
      `::error title=Pull request not opened::${String(error.message).replace(/\s+/g, " ")}. The branch is pushed; the Dispatcher counts this Attempt.`,
    );
    return 1;
  }
}
