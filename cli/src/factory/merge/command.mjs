// The merge gate's two trusted steps, run by the `factory-merge` Caller (spec #500,
// ADR 0041), each in its own job step with its own token:
//
//   merge-run     holds the App token. Re-checks that the pull request is open at
//                 the exact head the gate judged, then runs
//                 `gh pr merge <n> --match-head-commit <sha> --<method>`: GitHub itself
//                 refuses the merge if the head moved. Never `--admin`, never `--auto`
//                 (GitHub's native auto-merge), never a merge queue.
//   merge-record  holds `GITHUB_TOKEN`. Once GitHub says the pull request merged at
//                 that head, it rewrites the engine's gate comment to "merged at
//                 `<sha>`", which is how `factory report` tells a gate merge from a
//                 person's. Statuses and comments stay on one identity, the engine's.
//
// A merge job that finds the pull request already merged at that head (a second
// dispatch for the same decision) records and exits 0. Any other state is an error.

import { renderMergedComment } from "../gate/comment.mjs";
import { createGithubTracker } from "../tracker/github.mjs";

const MERGE_SHA = /^[0-9a-f]{40}$/;
const MERGE_METHODS = ["squash", "merge", "rebase"];
const MERGE_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function parseMergeFlags(args) {
  const out = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!args[i].startsWith("--")) throw new Error(`unexpected ${JSON.stringify(args[i])}`);
    out[args[i].slice(2)] = args[i + 1];
  }
  return out;
}

function mergeTarget({ args, env, err, name }) {
  let flags;
  try {
    flags = parseMergeFlags(args);
  } catch (error) {
    err(`${name}: ${error.message}`);
    return null;
  }
  const repo = flags.repo ?? env.GITHUB_REPOSITORY;
  const pull = Number(flags.pull);
  if (!repo || !MERGE_REPO.test(repo)) return (err(`${name}: no repository`), null);
  if (!Number.isInteger(pull) || pull < 1) return (err(`${name}: --pull is a number`), null);
  if (!MERGE_SHA.test(String(flags.head)))
    return (err(`${name}: --head is a full commit sha`), null);
  if (name === "merge-run" && !MERGE_METHODS.includes(flags.method)) {
    return (err(`${name}: --method is one of ${MERGE_METHODS.join(", ")}`), null);
  }
  return { repo, pull, head: flags.head, method: flags.method };
}

const mergePullOf = (gh, repo, pull) => {
  const r = gh(["api", `repos/${repo}/pulls/${pull}`]);
  if (r.status !== 0)
    throw new Error(`reading #${pull} failed: ${String(r.stderr).trim().slice(0, 300)}`);
  const d = JSON.parse(r.stdout);
  return { state: d.merged ? "MERGED" : d.state === "open" ? "OPEN" : "CLOSED", head: d.head?.sha };
};

/** @returns {number} 0 merged (or already merged at that head), 1 refused or failed, 2 bad input */
export function runMergeRun({ gh, env, args, out, err }) {
  const t = mergeTarget({ args, env, err, name: "merge-run" });
  if (!t) return 2;
  let pull;
  try {
    pull = mergePullOf(gh, t.repo, t.pull);
  } catch (error) {
    err(`merge-run: ${error.message}`);
    return 1;
  }
  if (pull.state === "MERGED" && pull.head === t.head) {
    out(`merge-run: #${t.pull} is already merged at ${t.head}`);
    return 0;
  }
  if (pull.state !== "OPEN" || pull.head !== t.head) {
    err(
      `merge-run: refused: #${t.pull} is ${pull.state} at ${pull.head}, not open at ${t.head}; the gate judges the new head on its next sweep`,
    );
    return 1;
  }
  const merged = gh([
    "pr",
    "merge",
    String(t.pull),
    "--repo",
    t.repo,
    "--match-head-commit",
    t.head,
    `--${t.method}`,
  ]);
  if (merged.status !== 0) {
    err(`merge-run: gh pr merge failed: ${String(merged.stderr).trim().slice(0, 300)}`);
    return 1;
  }
  out(`merge-run: merged #${t.pull} at ${t.head} (${t.method})`);
  return 0;
}

/** @returns {number} 0 recorded, 1 not merged at that head or the comment is not the gate's, 2 bad input */
export function runMergeRecord({ gh, env, args, out, err }) {
  const t = mergeTarget({ args, env, err, name: "merge-record" });
  if (!t) return 2;
  try {
    const pull = mergePullOf(gh, t.repo, t.pull);
    if (pull.state !== "MERGED" || pull.head !== t.head) {
      err(`merge-record: #${t.pull} is not merged at ${t.head}: nothing recorded`);
      return 1;
    }
    const tracker = createGithubTracker({ gh, repo: t.repo });
    const identity = String(env.AGENT_KIT_FACTORY_IDENTITY || "github-actions[bot]").toLowerCase();
    const bare = (login) =>
      String(login)
        .toLowerCase()
        .replace(/\[bot\]$/, "");
    const mine = tracker
      .readComments(t.pull)
      .filter((c) => bare(c.author) === bare(identity) && renderMergedComment(c.body, t.head));
    const comment = mine.at(-1);
    if (!comment) {
      err(`merge-record: no gate comment of the engine's judges ${t.head}: nothing recorded`);
      return 1;
    }
    const body = renderMergedComment(comment.body, t.head);
    if (body !== comment.body) tracker.editComment(comment.id, body);
    out(`merge-record: the gate comment of #${t.pull} reads merged at ${t.head}`);
    return 0;
  } catch (error) {
    err(`merge-record: ${error.message}`);
    return 1;
  }
}
