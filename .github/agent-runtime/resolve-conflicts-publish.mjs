// The trusted side of a Conflict resolution's publish (ADR 0026), run from the
// trusted commit in a job where no agent ran. The Stage result and the bundle
// are the resolver's: both are read as data, and none of their text reaches a
// shell or the log.
//
//   check    reads the result with the skill's own schema, and holds it to the
//            branch, the head and the base this run was started for. It writes
//            `result` (resolved, needs-decision or wider-paths) to
//            GITHUB_OUTPUT, so a token is minted only when there is a commit
//            to push.
//   push     takes the bundle in as objects only, and accepts it only if it is
//            one merge commit of exactly the head and the base. It merges the
//            two itself: the resolver's tree may differ from that merge only in
//            the conflicted files and the files the result lists as changed
//            outside them, never in a protected, workflow or harness path. It
//            then commits that tree itself, with its own message and
//            identity, and pushes with the token in GH_TOKEN: one new commit,
//            never a force-push, and nothing if the branch moved.
//   comment  prints the pull request comment for the result.
//
// Usage, from a checkout with both commits:
//   node resolve-conflicts-publish.mjs check --result <file> --skill <dir>
//     --head-ref <branch> --head-sha <sha> --base-ref <branch> --base-sha <sha>
//   node resolve-conflicts-publish.mjs push ...the same... --bundle <file> --out <result.json>
//   node resolve-conflicts-publish.mjs comment --result <file> --skill <dir> --base-ref <branch>
//     [--label <trigger label>] [--factory true]

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  isUnportablePath,
  parseProtectedPaths,
} from "../agent-review-response/review-response.mjs";
import { isForbidden, mergeOf } from "./resolve-conflicts.mjs";

/** The most the result holds (cli/src/stage/resolve-conflicts.mjs holds the same). */
export const MAX_RESULT_BYTES = 150_000;
const MAX_BUNDLE_BYTES = 100 * 1024 * 1024;

const SHA = /^[0-9a-f]{40}$/;
const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;

const IDENTITY = {
  name: "github-actions[bot]",
  email: "41898282+github-actions[bot]@users.noreply.github.com",
};

/** A reason the kit wrote: safe to post and to log. */
export class Refused extends Error {}

/** The skill's own result check and comment, from the trusted copy of it. */
const skillOf = (skill) => import(pathToFileURL(resolve(skill, "result.mjs")).href);

/**
 * The result, checked against the skill's schema and against the run it is for.
 * @param {{ result: string, skill: string, headRef: string, headSha: string, baseRef: string, baseSha: string }} run
 */
export async function checkResult({ result, skill, headRef, headSha, baseRef, baseSha }) {
  const stat = statSync(result, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_RESULT_BYTES) {
    throw new Refused("there is no result file within the size cap");
  }
  let value;
  try {
    value = JSON.parse(readFileSync(result, "utf8"));
  } catch {
    throw new Refused("the result is not JSON");
  }
  const { problemsIn } = await skillOf(skill);
  if (problemsIn(value).length) throw new Refused("the result does not match the skill's schema");
  const expected = { branch: headRef, base: `origin/${baseRef}`, from: headSha, base_sha: baseSha };
  for (const [key, want] of Object.entries(expected)) {
    if (value[key] !== want) throw new Refused(`the result's ${key} is not this run's`);
  }
  return value;
}

function git(cwd, args, env = {}) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  }).replace(/\n$/, "");
}

const MARKERS = /^(?:<{7}|>{7})(?: |$)/gm;

/** How many conflict marker lines `path` holds at `commit`; 0 when it has no such file. */
function markers(cwd, commit, path) {
  const r = spawnSync("git", ["cat-file", "blob", `${commit}:${path}`], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return r.status === 0 ? (r.stdout.match(MARKERS)?.length ?? 0) : 0;
}

/**
 * Take the bundle in and return the resolved tree, or throw: nothing is pushed.
 * @param {{ cwd: string, bundle: string, headSha: string, baseSha: string, result: any, extraProtected?: string[] }} run
 * @returns {{ tree: string }}
 */
export function receiveMerge({ cwd, bundle, headSha, baseSha, result, extraProtected = [] }) {
  if (!SHA.test(headSha) || !SHA.test(baseSha)) throw new Refused("a commit is not a full sha");
  const stat = statSync(bundle, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_BUNDLE_BYTES) {
    throw new Refused("there is no bundle file within the size cap");
  }
  // The refspec is ours, so no ref name in the bundle is honoured, and every
  // object is fsck'd on the way in.
  const strict = ["fetch.fsckObjects", "transfer.fsckObjects"].flatMap((k) => ["-c", `${k}=true`]);
  const entries = ["hasDotgit", "hasDot", "hasDotdot", "zeroPaddedFilemode"].flatMap((id) => [
    "-c",
    `fetch.fsck.${id}=error`,
  ]);
  try {
    git(cwd, [
      ...strict,
      ...entries,
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-recurse-submodules",
      "--no-auto-maintenance",
      "--no-write-fetch-head",
      resolve(cwd, bundle),
      "+HEAD:refs/agent-kit/resolve",
    ]);
  } catch {
    // git's own error output can quote the bundle.
    throw new Refused("git refused the bundle");
  }
  const tip = git(cwd, ["rev-parse", "--verify", "refs/agent-kit/resolve^{commit}"]);
  const [, ...parents] = git(cwd, ["rev-list", "--parents", "-n", "1", tip]).split(" ");
  if (parents.join(" ") !== `${headSha} ${baseSha}`) {
    throw new Refused("the bundle is not one merge commit of the branch's head and the base");
  }

  const merge = mergeOf(cwd, headSha, baseSha);
  const conflicted = new Set(merge.conflicts);
  const named = new Set(result.files.map((f) => f.path));
  if (named.size !== conflicted.size || [...named].some((path) => !conflicted.has(path))) {
    throw new Refused("the result's files are not the files that conflict");
  }
  const outside = new Set(result.outside.map((o) => o.path));
  const tree = git(cwd, ["rev-parse", `${tip}^{tree}`]);
  const fields = git(cwd, ["diff-tree", "-r", "-z", "--no-renames", merge.tree, tree]).split("\0");
  const changed = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    changed.push({ mode: fields[at].split(" ")[1], path: fields[at + 1] });
  }
  for (const path of conflicted) {
    if (isForbidden(path, extraProtected)) throw new Refused("a protected path conflicts");
  }
  for (const { mode, path } of changed) {
    if (!conflicted.has(path) && !outside.has(path)) {
      throw new Refused("the commit changes a file that did not conflict and is not listed");
    }
    if (isForbidden(path, extraProtected)) throw new Refused("the commit changes a protected path");
    if (isUnportablePath(path)) throw new Refused("the commit adds a path unsafe to check out");
    if (mode === "120000" || mode === "160000") {
      throw new Refused("the commit adds a symlink or a submodule");
    }
  }
  for (const path of conflicted) {
    const had = Math.max(markers(cwd, headSha, path), markers(cwd, baseSha, path));
    if (markers(cwd, tip, path) > had) throw new Refused("a file still has conflict markers");
  }
  return { tree };
}

/** GH_TOKEN, for one git command's environment alone. */
function tokenEnv() {
  const token = process.env.GH_TOKEN;
  if (!token) return {};
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${process.env.GITHUB_SERVER_URL}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
  };
}

/**
 * Validate the bundle, commit its tree as the kit and push it. Returns the
 * result with the pushed commit as its head.
 */
export async function push(run, cwd = process.cwd()) {
  const { headRef, headSha, baseRef, baseSha, bundle } = run;
  if (!BRANCH.test(headRef) || !BRANCH.test(baseRef)) {
    throw new Refused("a branch name has unsafe characters");
  }
  const result = await checkResult(run);
  if (result.result !== "resolved") throw new Refused("there is no resolution to push");
  const { tree } = receiveMerge({
    cwd,
    bundle,
    headSha,
    baseSha,
    result,
    extraProtected: parseProtectedPaths(process.env.EXTRA_PROTECTED_PATHS ?? ""),
  });
  const moved = new Refused("the branch moved while the resolution ran");
  git(cwd, ["fetch", "--quiet", "--no-tags", "origin", `refs/heads/${headRef}`], tokenEnv());
  if (git(cwd, ["rev-parse", "FETCH_HEAD"]) !== headSha) throw moved;
  const head = git(
    cwd,
    [
      "commit-tree",
      tree,
      "-p",
      headSha,
      "-p",
      baseSha,
      "-m",
      `Merge branch '${baseRef}' into ${headRef}`,
    ],
    {
      GIT_AUTHOR_NAME: IDENTITY.name,
      GIT_AUTHOR_EMAIL: IDENTITY.email,
      GIT_COMMITTER_NAME: IDENTITY.name,
      GIT_COMMITTER_EMAIL: IDENTITY.email,
    },
  );
  try {
    // No force of any kind: GitHub takes it only as a fast-forward.
    git(cwd, ["push", "--quiet", "origin", `${head}:refs/heads/${headRef}`], tokenEnv());
  } catch {
    throw new Refused(
      "GitHub rejected the push (a base that changes a workflow file cannot be pushed without the workflows permission, which the kit never takes)",
    );
  }
  return { ...result, head };
}

/**
 * The comment for a result: the skill's, with the base named as people know it,
 * and, for a question, how to have the next run take the answer.
 */
export async function commentFor({ result, skill, baseRef, label, factory }) {
  const { comment } = await skillOf(skill);
  const body = comment({ ...result, base: baseRef }, { factory: factory === "true" });
  if (!label || result.result !== "needs-decision") return body;
  return `${body}\nThen add the \`${label}\` label to this pull request again.\n`;
}

function output(values) {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i]?.replace(/^--/, "").replace(/-(\w)/g, (_, c) => c.toUpperCase());
    if (!rest[i]?.startsWith("--") || rest[i + 1] === undefined) {
      throw new Error("options come as --name value");
    }
    options[name] = rest[i + 1];
  }
  return { command, options };
}

async function main(argv) {
  const { command, options } = parseArgs(argv);
  if (command === "check") {
    const result = await checkResult(options);
    output({ result: result.result });
  } else if (command === "push") {
    const result = await push(options);
    writeFileSync(options.out, `${JSON.stringify(result, null, 2)}\n`);
    output({ head: result.head });
    console.log(`Pushed ${result.head}`);
  } else if (command === "comment") {
    const result = JSON.parse(readFileSync(options.result, "utf8"));
    process.stdout.write(await commentFor({ ...options, result }));
  } else {
    throw new Error("usage: resolve-conflicts-publish.mjs check|push|comment ...");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    // A Refused reason is the kit's own words; it goes on to the comment.
    console.error(e.message);
    if (e instanceof Refused && process.env.GITHUB_OUTPUT) output({ refused: e.message });
    process.exit(1);
  });
}
