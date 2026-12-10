// The resolve Stage's trusted steps (#832), as commands of the Kit-owned bundle
// (`node .github/agent-factory/sweep.mjs <command>`), run by
// factory-resolve-reusable.yml. The agent holds no credential and its output is
// data: a git bundle and a result, checked here as git objects before any token
// exists. Contract suite: scripts/factory-resolve-command.test.mjs.
//
//   resolve-target  --issue <n> --paths-out <file>
//                   the task's open pull request, its base branch's tip and the
//                   plan's Allowed paths. Prints `pr_number=`, `branch=`,
//                   `head_sha=`, `base_ref=`, `base_sha=`.
//   resolve-prepare --issue <n> --pr <n> --head <sha> --base <sha> --paths <file>
//                   --skill-dir <dir> --out <dir> [--test-command <command>]
//                   writes what the sandbox is given: the two sides as a git
//                   bundle with a one-commit history, the skill's files, and the brief.
//   resolve-check   --claim <nonce> --attempt <n> --head <sha> --base <sha>
//                   --base-ref <b> --branch <b> --paths <file> --bundle <file>
//                   --result <file> --skill-dir <dir> --comment-out <file>
//                   accepts the agent's merge only as one commit of the two sides,
//                   with every change conflicted or listed and inside the Allowed
//                   paths, and makes the real merge commit. Prints `ending=ok` and
//                   `commit=`, or `ending=failed` and `note=` (base64).
//   resolve-push    --issue <n> --pr <n> --claim <nonce> --attempt <n> --branch <b>
//                   --head <sha> --base <sha> --commit <sha> --comment <file>
//                   notes the new head on the issue, pushes it with the App's
//                   token (APP_TOKEN, git alone), and comments on the pull request.
//   resolve-failed  --issue <n> --claim <nonce> --attempt <n> [--note <base64>]
//                   the note of a run that pushed nothing: one failed Attempt.
// Exit 2 is a usage error.

import { checkAllowedPaths } from "../checks/allowed-paths.mjs";
import { checkPlanHeader } from "../checks/plan-header.mjs";
import { STAGE_REPO, STAGE_SHA } from "../checks/stage-check.mjs";
import { WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { guardedTouched } from "../gate/guarded.mjs";
import { latestPlan } from "../plan/comment.mjs";
import { newestBuildPull } from "../review/command.mjs";
import { postNote } from "../security/publish.mjs";
import { renderResolvedNote, renderResolveFailure } from "../sweep/resolve-notes.mjs";
import { createGithubTracker } from "../tracker/github.mjs";

/** The skill's files the sandbox is given, beside the bundle and the brief. */
export const RESOLVE_SKILL_FILES = Object.freeze([
  "SKILL.md",
  "RESULT.md",
  "DESIGN.md",
  "resolve.mjs",
  "result.mjs",
]);
/** The sandbox's names for the two sides. Never `head`: it collides with HEAD where case is ignored. */
const RESOLVE_BRANCH = "pr-branch";
const RESOLVE_BASE = "pr-base";
const RESOLVE_REF = /^[A-Za-z0-9._/-]+$/;
const RESOLVE_CLAIM = /^[A-Za-z0-9._:+-]+$/;
const RESOLVE_MARKER_LINE = /^(<{7}|>{7})( |$)/gm;
const RESOLVE_LISTED = 15;
/** The identity of the commits these steps make: the Workflow engine's. */
const RESOLVE_IDENTITY = [
  "-c",
  "user.name=github-actions[bot]",
  "-c",
  "user.email=41898282+github-actions[bot]@users.noreply.github.com",
  "-c",
  "commit.gpgsign=false",
];

const resolveOptions = (args) => (name) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

/** The options named, or what is wrong with the first that is not as its pattern says. */
function resolveArgs(args, patterns) {
  const option = resolveOptions(args);
  const values = {};
  for (const [name, pattern] of Object.entries(patterns)) {
    const value = option(name);
    if (value === undefined || !pattern.test(value)) return { usage: `--${name} is not valid` };
    values[name] = value;
  }
  return { values, option };
}

const resolveGit = (git) => (args) => {
  const result = git(args);
  if (result.status !== 0) throw new Error(`git ${args[0]} failed`);
  return result.stdout.replace(/\n$/, "");
};

const resolveLines = (data) =>
  data
    ? Buffer.from(data)
        .toString("utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    : [];

const resolveError = (error) => String(error.message).replace(/\s+/g, " ");

export function runResolveTarget({ gh, env, args, writeFile, appendOutput, out, err, tracker }) {
  const a = resolveArgs(args, { issue: /^[1-9][0-9]*$/, "paths-out": /./ });
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (a.usage || !STAGE_REPO.test(repo)) {
    err(`resolve-target: ${a.usage ?? "GITHUB_REPOSITORY is not set"}`);
    return 2;
  }
  const issue = Number(a.values.issue);
  try {
    const api = (...rest) => {
      const result = gh(["api", ...rest]);
      if (result.status !== 0) throw new Error(String(result.stderr).trim().slice(0, 300));
      return JSON.parse(result.stdout || "null");
    };
    const pulls = api("--paginate", "--slurp", `repos/${repo}/pulls?state=open&per_page=100`);
    const pull = newestBuildPull(pulls.flat(), { repo, issue });
    if (!pull || !STAGE_SHA.test(pull.head?.sha ?? "")) {
      err("::error title=No pull request::The task has no open pull request to resolve.");
      return 1;
    }
    const branch = String(pull.head.ref);
    const baseRef = String(pull.base?.ref ?? "");
    if (!RESOLVE_REF.test(baseRef)) throw new Error("the base branch name is not plain");
    // The base branch's tip now, not the one the pull request was opened on.
    const encoded = baseRef.split("/").map(encodeURIComponent).join("/");
    const baseSha = api(`repos/${repo}/git/ref/heads/${encoded}`)?.object?.sha ?? "";
    if (!STAGE_SHA.test(baseSha)) throw new Error("the base branch's tip could not be read");

    const identity = env.AGENT_KIT_FACTORY_IDENTITY ?? WORKFLOW_IDENTITY;
    const bare = (login) =>
      String(login ?? "")
        .replace(/\[bot\]$/, "")
        .toLowerCase();
    const read = tracker ?? createGithubTracker({ gh, repo });
    const plan = latestPlan(read.readComments(issue), (login) => bare(login) === bare(identity));
    const checked = plan ? checkPlanHeader(plan.data, { trusted: true }) : null;
    if (!checked?.ok) {
      err("::error title=No verified plan::The issue has no valid plan comment of the engine's.");
      return 1;
    }
    writeFile(a.values["paths-out"], `${checked.header.allowed_paths.join("\n")}\n`);
    appendOutput(`pr_number=${Number(pull.number)}`);
    appendOutput(`branch=${branch}`);
    appendOutput(`head_sha=${pull.head.sha}`);
    appendOutput(`base_ref=${baseRef}`);
    appendOutput(`base_sha=${baseSha}`);
    out(`Resolving pull request #${pull.number} at ${pull.head.sha.slice(0, 7)}.`);
    return 0;
  } catch (error) {
    err(`::error title=Pull request not found::${resolveError(error)}`);
    return 1;
  }
}

const shellQuoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

/** The brief of one Conflict resolution in the sandbox. */
export function renderResolveBrief({ issue, pull, paths, testCommand }) {
  const flags = paths.map((p) => `--path ${shellQuoted(p)}`).join(" ");
  return [
    "# A Conflict resolution",
    "",
    `Pull request #${pull}, the work on issue #${issue}, conflicts with its base. Merge the base into it. This is the whole task: implement nothing.`,
    "",
    "Where this brief and the Launcher's opening above it differ, this brief holds: your one commit IS a merge commit, and the result file's `body` is the resolution's own result, not a pull request description.",
    "",
    "Follow `/agent-kit/in/SKILL.md` as an unattended run (its last section): ask nothing, push nothing. `<skill>` is `/agent-kit/in`.",
    "",
    "1. Get the two sides, from `/workspace`:",
    "",
    "   ```bash",
    "   git fetch -q /agent-kit/in/conflict.bundle 'refs/agent-factory/*:refs/heads/*'",
    "   ```",
    "",
    `2. Start the merge. The branch is \`${RESOLVE_BRANCH}\`, the base is \`${RESOLVE_BASE}\`, the working folder is \`/tmp/resolve\`. These are the only paths you may change:`,
    "",
    "   ```bash",
    `   node /agent-kit/in/resolve.mjs start --branch ${RESOLVE_BRANCH} --base ${RESOLVE_BASE} --dir /tmp/resolve ${flags}`,
    "   ```",
    "",
    "3. Resolve and test as the skill says. Dependencies the setup installed are in `/workspace`: copy what the tests need into `/tmp/resolve/worktree`, into folders git ignores.",
    testCommand
      ? `   The test command is:\n\n   \`\`\`bash\n   ${testCommand.replaceAll("\n", "\n   ")}\n   \`\`\``
      : "   Use the repository's own test command, from its agent instructions or contributing guide.",
    "",
    "4. When `finish` reports `resolved`, point the workspace's HEAD at the merge commit, so it leaves the sandbox:",
    "",
    "   ```bash",
    `   git -C /workspace symbolic-ref HEAD refs/heads/${RESOLVE_BRANCH}`,
    "   ```",
    "",
    '5. Write the result file the opening names, as `{"title": "Conflict resolution", "body": <the whole text of /tmp/resolve/result.json, as one JSON string>}`.',
    "",
    "If the run ends `needs-decision` or `wider-paths`, make no commit: write the result file the same way and stop.",
    "",
  ].join("\n");
}

export function runResolvePrepare({ git, readFile, writeFile, makeDir, args, out, err }) {
  const a = resolveArgs(args, {
    issue: /^[1-9][0-9]*$/,
    pr: /^[1-9][0-9]*$/,
    head: STAGE_SHA,
    base: STAGE_SHA,
    paths: /./,
    "skill-dir": /./,
    out: /./,
  });
  if (a.usage) {
    err(`resolve-prepare: ${a.usage}`);
    return 2;
  }
  const v = a.values;
  try {
    const run = resolveGit(git);
    const paths = resolveLines(readFile(v.paths));
    if (paths.length === 0) throw new Error("the plan's Allowed paths are missing");
    const files = RESOLVE_SKILL_FILES.map((name) => {
      const data = readFile(`${v["skill-dir"]}/${name}`);
      if (!data) {
        throw new Error(
          `the resolve-merge-conflicts skill is not in ${v["skill-dir"]}: install it and commit it to the default branch`,
        );
      }
      return { name, data };
    });
    // The two sides over their merge base as a one-commit history: the sandbox
    // needs no more, and the bundle stays small.
    const mergeBase = run(["merge-base", v.head, v.base]);
    const make = (rev, ...parents) =>
      run([
        ...RESOLVE_IDENTITY,
        "commit-tree",
        `${rev}^{tree}`,
        ...parents.flatMap((p) => ["-p", p]),
        "-m",
        run(["log", "-1", "--format=%s", rev]) || "commit",
      ]);
    const root = make(mergeBase);
    run(["update-ref", `refs/agent-factory/${RESOLVE_BRANCH}`, make(v.head, root)]);
    run(["update-ref", `refs/agent-factory/${RESOLVE_BASE}`, make(v.base, root)]);
    makeDir(v.out);
    run([
      "bundle",
      "create",
      "-q",
      `${v.out}/conflict.bundle`,
      `refs/agent-factory/${RESOLVE_BRANCH}`,
      `refs/agent-factory/${RESOLVE_BASE}`,
    ]);
    for (const { name, data } of files) writeFile(`${v.out}/${name}`, data);
    writeFile(
      `${v.out}/brief.md`,
      renderResolveBrief({
        issue: v.issue,
        pull: v.pr,
        paths,
        testCommand: (a.option("test-command") ?? "").trim(),
      }),
    );
    out(`Prepared the Conflict resolution of pull request #${v.pr}.`);
    return 0;
  } catch (error) {
    err(`::error title=Resolve not prepared::${resolveError(error)}`);
    return 1;
  }
}

/** The agent's `result.json` out of the Stage result, when it is a resolved one. */
function resolvedResult(data) {
  try {
    const value = JSON.parse(JSON.parse(Buffer.from(data).toString("utf8")).body);
    return value?.result === "resolved" && Array.isArray(value.outside) ? value : null;
  } catch {
    return null;
  }
}

/** A refusal the kit words itself: nothing of the agent's is in it but cut paths. */
class ResolveRefused extends Error {
  constructor(reason, paths = []) {
    super(reason);
    const shown = paths.slice(0, RESOLVE_LISTED);
    const more = paths.length - shown.length;
    this.reasons = [reason, ...shown, ...(more > 0 ? [`and ${more} more`] : [])];
  }
}

/**
 * The real merge commit of `head` and `base` holding the agent's tree, once that tree passes.
 * Reads git objects alone, never a checkout.
 */
function acceptedMerge({ git, bundle, head, base, branch, result, paths }) {
  const run = resolveGit(git);
  const fetched = git([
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
    "+HEAD:refs/agent-factory/resolved",
  ]);
  if (fetched.status !== 0) {
    throw new ResolveRefused("the bundle could not be read as git objects");
  }
  const tip = run(["rev-parse", "--verify", "refs/agent-factory/resolved^{commit}"]);
  const parents = run(["rev-list", "--parents", "-n", "1", tip]).split(" ").slice(1);
  const tree = (rev) => run(["rev-parse", "--verify", `${rev}^{tree}`]);
  if (parents.length !== 2 || tree(parents[0]) !== tree(head) || tree(parents[1]) !== tree(base)) {
    throw new ResolveRefused("the result is not one merge commit of the base into the head");
  }
  const merged = tree(tip);
  // Git's own merge of the two sides: what the agent's tree may differ from it in is what it
  // resolved. Exit 1 is a conflict; the first field is the tree, then the conflicted paths.
  const auto = git([
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    "-z",
    head,
    base,
  ]);
  if (auto.status !== 0 && auto.status !== 1) throw new Error("git merge-tree failed");
  const [autoTree, ...conflicted] = auto.stdout.split("\0").filter(Boolean);
  const differs = (from) =>
    run(["diff-tree", "-r", "-z", "--no-renames", "--name-only", from, merged])
      .split("\0")
      .filter(Boolean);
  const resolvedPaths = differs(autoTree);
  const listed = new Set([...conflicted, ...result.outside.map((o) => String(o?.path))]);
  const unlisted = resolvedPaths.filter((p) => !listed.has(p));
  if (unlisted.length) {
    throw new ResolveRefused(
      "the merge changes paths that are neither conflicted nor listed in the result:",
      unlisted,
    );
  }
  const guarded = guardedTouched(resolvedPaths);
  if (guarded.length) throw new ResolveRefused("the resolution changes a Guarded path:", guarded);
  // The pull request's whole change after the merge, and each resolved path, stay allowed.
  const changed = [...new Set([...differs(tree(base)), ...resolvedPaths])];
  const verdict = checkAllowedPaths({ allowedPaths: paths, changedPaths: changed });
  if (!verdict.ok) {
    throw new ResolveRefused(
      "the resolution changes paths outside the plan's Allowed paths:",
      verdict.outside,
    );
  }
  const markers = (commit, path) => {
    const blob = git(["cat-file", "blob", `${commit}:${path}`]);
    return blob.status === 0 ? (blob.stdout.match(RESOLVE_MARKER_LINE)?.length ?? 0) : 0;
  };
  // A file may hold such lines of its own: only more of them than either side had are left over.
  const marked = resolvedPaths.filter(
    (path) => markers(merged, path) > Math.max(markers(head, path), markers(base, path)),
  );
  if (marked.length) throw new ResolveRefused("a conflict marker is left in:", marked);
  const links = run(["diff-tree", "-r", "-z", "--no-renames", autoTree, merged])
    .split("\0")
    .filter((line) => /^:\d{6} (120000|160000) /.test(line));
  if (links.length) throw new ResolveRefused("the resolution adds a symbolic link or a submodule");
  return run([
    ...RESOLVE_IDENTITY,
    "commit-tree",
    merged,
    "-p",
    head,
    "-p",
    base,
    "-m",
    `Merge the base into ${branch}`,
  ]);
}

export function runResolveCheck({ git, node, readFile, writeFile, args, appendOutput, out, err }) {
  const a = resolveArgs(args, {
    claim: RESOLVE_CLAIM,
    attempt: /^[1-9][0-9]*$/,
    head: STAGE_SHA,
    base: STAGE_SHA,
    "base-ref": RESOLVE_REF,
    branch: RESOLVE_REF,
    paths: /./,
    bundle: /./,
    result: /./,
    "skill-dir": /./,
    "comment-out": /./,
  });
  if (a.usage) {
    err(`resolve-check: ${a.usage}`);
    return 2;
  }
  const v = a.values;
  const fail = (reasons) => {
    err(`::error title=Resolution refused::${reasons[0]}`);
    const note = renderResolveFailure({ claim: v.claim, attempt: Number(v.attempt), reasons });
    appendOutput("ending=failed");
    appendOutput(`note=${Buffer.from(note, "utf8").toString("base64")}`);
    return 1;
  };
  try {
    const paths = resolveLines(readFile(v.paths));
    if (paths.length === 0) return fail(["the plan's Allowed paths are missing"]);
    if (!readFile(v.bundle)) return fail(["the resolve run left no bundle"]);
    const raw = readFile(v.result);
    const result = raw ? resolvedResult(raw) : null;
    if (!result) return fail(["the resolve run's result is missing or not a resolved result"]);
    const commit = acceptedMerge({
      git,
      bundle: v.bundle,
      head: v.head,
      base: v.base,
      branch: v.branch,
      result,
      paths,
    });
    // The comment names the real commits, not the sandbox's, and is rendered (and checked
    // against its schema) by the skill's own script from the trusted checkout.
    const file = `${v["comment-out"]}.json`;
    writeFile(
      file,
      JSON.stringify({
        ...result,
        branch: v.branch,
        base: v["base-ref"],
        base_sha: v.base,
        from: v.head,
        head: commit,
      }),
    );
    const rendered = node([`${v["skill-dir"]}/result.mjs`, "comment", file, "--factory"], {});
    if (rendered.status !== 0) {
      return fail(["the resolve run's result does not match its schema"]);
    }
    writeFile(v["comment-out"], rendered.stdout);
    appendOutput("ending=ok");
    appendOutput(`commit=${commit}`);
    out(`The resolution is accepted as ${commit.slice(0, 7)}.`);
    return 0;
  } catch (error) {
    if (error instanceof ResolveRefused) return fail(error.reasons);
    err(`::error title=Resolve check failed::${resolveError(error)}`);
    return fail(["the resolution could not be checked"]);
  }
}

export function runResolvePush({ gh, git, env, args, readFile, out, err }) {
  const a = resolveArgs(args, {
    issue: /^[1-9][0-9]*$/,
    pr: /^[1-9][0-9]*$/,
    claim: RESOLVE_CLAIM,
    attempt: /^[1-9][0-9]*$/,
    branch: /^factory\/[1-9][0-9]*\/attempt-[1-9][0-9]*$/,
    head: STAGE_SHA,
    base: STAGE_SHA,
    commit: STAGE_SHA,
    comment: /./,
  });
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (a.usage || !STAGE_REPO.test(repo)) {
    err(`resolve-push: ${a.usage ?? "GITHUB_REPOSITORY is not set"}`);
    return 2;
  }
  const v = a.values;
  // The note before the push: the sweep knows a resolved head from it alone, so a head
  // pushed without one would never be verified. A note whose push then fails names a
  // head that never appears.
  const note = renderResolvedNote({
    claim: v.claim,
    from: v.head,
    head: v.commit,
    base: v.base,
    pull: v.pr,
  });
  if (!postNote({ gh, repo, issue: v.issue, body: note })) {
    err("::error title=Resolution not pushed::its note could not be written, so nothing is pushed");
    return 1;
  }
  // A plain push of a child of the head: a branch that moved on refuses it.
  const pushed = git(
    ["push", `https://github.com/${repo}.git`, `${v.commit}:refs/heads/${v.branch}`],
    {
      push: true,
    },
  );
  if (pushed.status !== 0) {
    const reasons = ["GitHub refused the push: the branch may have moved"];
    postNote({
      gh,
      repo,
      issue: v.issue,
      body: renderResolveFailure({ claim: v.claim, attempt: Number(v.attempt), reasons }),
    });
    err(`::error title=Resolution not pushed::${reasons[0]}`);
    return 1;
  }
  const comment = readFile(v.comment);
  if (!comment || !postNote({ gh, repo, issue: v.pr, body: String(comment) })) {
    err("::warning title=No comment::The resolved head is pushed; its comment was not posted.");
  }
  out(`Pushed ${v.commit.slice(0, 7)} to ${v.branch}.`);
  return 0;
}

export function runResolveFailed({ gh, env, args, out, err }) {
  const a = resolveArgs(args, {
    issue: /^[1-9][0-9]*$/,
    claim: RESOLVE_CLAIM,
    attempt: /^[1-9][0-9]*$/,
  });
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (a.usage || !STAGE_REPO.test(repo)) {
    err(`resolve-failed: ${a.usage ?? "GITHUB_REPOSITORY is not set"}`);
    return 2;
  }
  const v = a.values;
  const given = a.option("note");
  const body = given
    ? Buffer.from(given, "base64").toString("utf8")
    : renderResolveFailure({
        claim: v.claim,
        attempt: Number(v.attempt),
        reasons: ["the resolve run ended without a result to check"],
      });
  if (!postNote({ gh, repo, issue: v.issue, body })) {
    err("::error title=Note not posted::The failed resolution could not be noted.");
    return 1;
  }
  out("Noted the failed resolution.");
  return 0;
}
