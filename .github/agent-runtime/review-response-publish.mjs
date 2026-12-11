// The trusted push of the Review response Stage on the Launcher (ADR 0026), run
// from the trusted commit in a job where no agent ran. It is implement's push
// (implement-publish.mjs) for a round of fixes on an existing pull request
// branch, and it checks the Stage result as well, because the replies and
// Verdicts are the result.
//
//   push  1. reads the Stage result, with its size cap and schema
//            (review-response.mjs `parseResponse`), and fails the run unless
//            every thread it names is a thread of the Work list publish
//            rebuilt from GitHub. An entry for a thread the reviewer started
//            that is resolved or answered by now is dropped (the summary
//            counts it); one for any other thread fails the run. A failure
//            pushes and posts nothing, and the workflow leaves one comment
//            saying the round was not published.
//         2. validates the bundle under ADR 0005's rules (`receiveRound`:
//            objects only, fsck'd, a straight line of at most twenty ordinary
//            commits on the pull request's head, no symlink or submodule, no
//            workflow file, no protected path, no path unsafe to check out)
//            with local actions and every harness's files and config added to
//            the protected paths. A bundle failing them fails the run.
//         3. pushes the tip to the pull request's branch with the token in
//            GH_TOKEN (the job token, or the Consumer's GitHub App's), unless
//            the branch moved while the round ran. A moved branch, or a push
//            GitHub rejects, leaves a note for the summary and pushes nothing;
//            the replies are still posted, and no Verdict claims a commit.
//
// A round with no bundle is a round of replies alone. The posting itself
// (`review-response.mjs publish`) is the step after this one, and runs only
// when this one passed.
//
// The result and the bundle are the agent's: both are read as data, and none of
// their text reaches a shell or the log.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  parseProtectedPaths,
  parseResponse,
  receiveRound,
} from "../agent-review-response/review-response.mjs";
import { checkAllowedPaths } from "./allowed-paths.mjs";
import { isHarnessPath, LOCAL_ACTIONS } from "./implement-publish.mjs";

/** The most the result holds (cli/src/stage/review-response.mjs holds the same). */
export const MAX_RESULT_BYTES = 150_000;
const MAX_BUNDLE_BYTES = 100 * 1024 * 1024;
/** The Work list is rebuilt by the publish job from GitHub, never taken from the launch job's artifact; this bounds a bad one. */
const MAX_WORK_LIST_BYTES = 4 * 1024 * 1024;

/** The thread ids of the Work list as publish rebuilt it from GitHub. */
export function openThreads(text) {
  return parseWorkList(text).open;
}

/** The open thread ids, and every thread the reviewer started (stale ones included). */
export function parseWorkList(text) {
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    throw new Error("the Work list is not JSON");
  }
  if (!list || !Array.isArray(list.items)) throw new Error("the Work list has no items");
  const ids = new Set();
  for (const item of list.items) {
    if (typeof item?.thread_id !== "string" || item.thread_id === "") {
      throw new Error("the Work list holds an item with no thread_id");
    }
    ids.add(item.thread_id);
  }
  const reviewer = new Set(ids);
  for (const id of Array.isArray(list.reviewer_threads) ? list.reviewer_threads : []) {
    if (typeof id === "string") reviewer.add(id);
  }
  return { open: ids, reviewer };
}

/**
 * The result's entries, or a throw: the schema and the caps, and then that every
 * entry names an open thread. No message holds the agent's text.
 * @param {Buffer} data
 * @param {ReadonlySet<string>} threads
 */
export function checkResult(data, threads, reviewer = threads) {
  if (data.length > MAX_RESULT_BYTES) throw new Error("the result is over the size cap");
  let entries;
  try {
    entries = parseResponse(data.toString("utf8"));
  } catch (e) {
    throw new Error(`the result does not match the schema: ${e.message}`);
  }
  if (entries.length > reviewer.size) throw new Error("the result holds more entries than threads");
  if (entries.some((entry) => !reviewer.has(entry.thread_id))) {
    throw new Error(
      "the result names a thread that is not an open thread of the brief or a reviewer's thread",
    );
  }
  const stale = entries.filter((entry) => !threads.has(entry.thread_id)).length;
  return { entries: entries.filter((entry) => threads.has(entry.thread_id)), stale };
}

function readBounded(file, max, what) {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`there is no ${what} file`);
  if (stat.size > max) throw new Error(`the ${what} is over the size cap`);
  return readFileSync(file);
}

/** Take the bundle in, or throw: nothing is pushed. */
export function validateBundle({ cwd, bundle, start }) {
  const stat = statSync(bundle, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_BUNDLE_BYTES) {
    throw new Error("there is no bundle file within the size cap");
  }
  try {
    const extraProtected = [
      LOCAL_ACTIONS,
      // The Caller's own paths (extra_protected_paths).
      ...parseProtectedPaths(process.env.EXTRA_PROTECTED_PATHS ?? ""),
    ];
    const round = receiveRound({ cwd, bundle, start, extraProtected });
    if (round.commits.some((c) => c.paths.some(isHarnessPath))) {
      throw new Error("the round touches a protected path");
    }
    return round;
  } catch (e) {
    // git's own error output can quote the bundle; the script's reasons do not.
    const why = e.stderr === undefined ? e.message : "git refused the bundle";
    throw new Error(`the bundle failed validation: ${why}`);
  }
}

function git(args, env) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  }).trim();
}

/** The refusal of a Factory round that has no GitHub App token to push with. */
export const NO_APP_MESSAGE =
  "the Factory's GitHub App is not set up, so the round cannot push: set the AGENT_KIT_APP_ID variable and the AGENT_KIT_APP_PRIVATE_KEY secret of the factory-publish environment (agent-kit factory setup does)";

/** The note, left on the task's issue before the push, that `next` goes on top of `head`; the sweep is to read it. */
export const headNote = (head, next) =>
  `<!-- factory:review-response v=1 head=${head} next=${next} -->`;

/** The plan's Allowed paths, one per line, or a throw: a Factory round with none has nothing to be held to. */
export function readAllowedPaths(file) {
  if (!file) throw new Error("the plan's Allowed paths were not handed over");
  const paths = readBounded(file, MAX_WORK_LIST_BYTES, "Allowed paths")
    .toString("utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (paths.length === 0) throw new Error("the plan has no Allowed paths");
  return paths;
}

/** Throws unless every path the round changes is inside the plan's Allowed paths. */
export function holdToAllowedPaths(round, allowedPaths) {
  const changedPaths = round.commits.flatMap((commit) => commit.paths);
  const { ok, outside } = checkAllowedPaths({ allowedPaths, changedPaths });
  if (!ok) {
    throw new Error(`the round changes ${outside.length} path(s) outside the plan's Allowed paths`);
  }
}

/** The token for one git command's environment alone: GH_TOKEN, or `token` when given. */
function tokenEnv(token = process.env.GH_TOKEN) {
  if (!token) return {};
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${process.env.GITHUB_SERVER_URL}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
  };
}

function output(values) {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
}

/** Posts the head note on the task's issue, three tries: the sweep reads it, so a lost one costs the round. */
async function postHeadNote({ issue, body, token }) {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repository)) return false;
  const api = process.env.GITHUB_API_URL || "https://api.github.com";
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(`${api}/repos/${repository}/issues/${issue}/comments`, {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "user-agent": "agent-kit-review-response-publish",
          "x-github-api-version": "2022-11-28",
        },
        body: JSON.stringify({ body }),
      });
      if (res.ok) return true;
    } catch {
      // Tried again, then reported as a note that could not be written.
    }
  }
  return false;
}

/**
 * The branch as it is now, and the bundle taken in against it: `null` when the
 * branch moved while the round ran, else the validated round. In a Factory
 * round it must also stay inside the plan's Allowed paths.
 */
function takeRound({ bundle, start, headRef, factory, allowedPaths }) {
  git(
    ["fetch", "--quiet", "--no-tags", "--depth=1", "origin", `refs/heads/${headRef}`],
    tokenEnv(),
  );
  if (git(["rev-parse", "FETCH_HEAD"]) !== start) return null;
  const round = validateBundle({ cwd: process.cwd(), bundle, start });
  if (factory) holdToAllowedPaths(round, readAllowedPaths(allowedPaths));
  return round;
}

function checkRefs({ start, headRef }) {
  if (!/^[0-9a-f]{40}$/.test(start ?? "")) throw new Error("--start must be a full sha");
  if (!/^[A-Za-z0-9][A-Za-z0-9/_.-]*$/.test(headRef ?? "")) {
    throw new Error("the head ref has unsafe characters");
  }
}

/** The bundle checked alone, before any token exists: what `push` would refuse for its paths. */
function check({ bundle, start, headRef, allowedPaths }) {
  checkRefs({ start, headRef });
  if (!bundle || !existsSync(bundle)) return;
  const round = takeRound({ bundle, start, headRef, factory: true, allowedPaths });
  console.log(
    round
      ? "The round's bundle is inside the plan's Allowed paths."
      : "The branch moved while the round ran: push reports it and pushes nothing.",
  );
}

/**
 * The push. In a Factory round (`--factory true`) the bundle also stays inside the plan's
 * Allowed paths, the head note goes on the task's issue before the push with the job token
 * (GH_TOKEN), and the push is the App's (APP_TOKEN) and never forced; with no App token the
 * round is refused.
 */
async function push({
  bundle,
  result,
  workList,
  start,
  headRef,
  out,
  notes,
  noPush,
  factory,
  allowedPaths,
  issue,
}) {
  checkRefs({ start, headRef });
  const inFactory = factory === "true";
  const { open, reviewer } = parseWorkList(
    readBounded(workList, MAX_WORK_LIST_BYTES, "Work list").toString(),
  );
  const checked = checkResult(readBounded(result, MAX_RESULT_BYTES, "result"), open, reviewer);

  const note = (text) => appendFileSync(notes, `${text}\n`);
  // The summary reports each dropped entry once: the reply step's own plan
  // counts it, so no note is added here.
  if (checked.stale > 0)
    console.log(`Dropped ${checked.stale} entry(ies) for threads no longer open.`);
  // The result checked alone: no token to push with, the replies still post.
  if (noPush === "true") return;
  // A round of replies alone: nothing to take in or push.
  if (!bundle || !existsSync(bundle)) {
    console.log("The round handed over no commits.");
    return;
  }
  const appToken = process.env.APP_TOKEN ?? "";
  if (inFactory) {
    if (!/^[1-9][0-9]*$/.test(issue ?? "")) throw new Error("--issue must be an issue number");
    if (!appToken) throw new Error(NO_APP_MESSAGE);
  }
  // The branch as it is now. If anyone pushed since the round began, its
  // commits no longer sit on the tip and are left unpushed.
  const round = takeRound({ bundle, start, headRef, factory: inFactory, allowedPaths });
  if (!round) {
    note("The round's commits were not pushed: the branch moved while the round ran.");
    return;
  }
  if (inFactory) {
    // The note first: the sweep knows a round's head from it alone, so a head
    // pushed without one would be reviewed as nobody's. A note whose push then
    // fails names a commit no pull request has, and counts for nothing.
    if (
      !(await postHeadNote({
        issue,
        body: headNote(start, round.tip),
        token: process.env.GH_TOKEN ?? "",
      }))
    ) {
      throw new Error("the round is not pushed: its note on the task's issue could not be written");
    }
  }
  try {
    git(
      [
        "push",
        "--quiet",
        // A Factory round never forces: a branch that moved refuses the push.
        ...(inFactory ? [] : [`--force-with-lease=refs/heads/${headRef}:${start}`]),
        "origin",
        `${round.tip}:refs/heads/${headRef}`,
      ],
      tokenEnv(inFactory ? appToken : process.env.GH_TOKEN),
    );
  } catch {
    note("The round's commits were not pushed: GitHub rejected the push.");
    return;
  }
  console.log(`Pushed ${round.commits.length} commit(s), tip ${round.tip}.`);
  writeFileSync(out, JSON.stringify(round));
  output({ round: out, tip: round.tip });
}

/** `--name value` pairs, as camelCase keys. */
function options(args) {
  const found = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!args[i].startsWith("--") || args[i + 1] === undefined) {
      throw new Error("options come as --name value pairs");
    }
    found[args[i].slice(2).replace(/-(.)/g, (_, c) => c.toUpperCase())] = args[i + 1];
  }
  return found;
}

async function main([command, ...args]) {
  if (command === "check") return check(options(args));
  if (command !== "push") throw new Error("expected push or check");
  return push(options(args));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    console.error(
      `::error title=Review response publish refused::Nothing was pushed or posted (the run says so on the pull request): ${String(e.message).split("\n")[0]}.`,
    );
    process.exitCode = 1;
  }
}
