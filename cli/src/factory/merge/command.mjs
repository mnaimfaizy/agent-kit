// The merge gate's two trusted steps, each in its own job step with its own token.
// `merge-run` (App token) re-checks the pull request, then runs `gh pr merge <n>
// --match-head-commit <sha> --<method>`; on squash it adds `--subject` and `--body` from
// the pull request. Never `--admin`, `--auto` or a merge queue. `merge-record` rewrites
// the gate comment to "merged at <sha>". An already-merged head exits 0.

import { isAttemptBranch } from "../build/attempt-branch.mjs";
import { PR_BODY_CAP, PR_TITLE_CAP } from "../build/pull-request.mjs";
import { MERGING_TEXT, parseGateComment, renderMergedComment } from "../gate/comment.mjs";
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
  const issue = Number(flags.issue);
  if (!repo || !MERGE_REPO.test(repo)) return (err(`${name}: no repository`), null);
  if (!Number.isInteger(pull) || pull < 1) return (err(`${name}: --pull is a number`), null);
  if (!MERGE_SHA.test(String(flags.head)))
    return (err(`${name}: --head is a full commit sha`), null);
  if (name === "merge-run" && !MERGE_METHODS.includes(flags.method)) {
    return (err(`${name}: --method is one of ${MERGE_METHODS.join(", ")}`), null);
  }
  if (!Number.isInteger(issue) || issue < 1) return (err(`${name}: --issue is a number`), null);
  return { repo, pull, issue, head: flags.head, method: flags.method };
}

const mergePullOf = (gh, repo, pull) => {
  const r = gh(["api", `repos/${repo}/pulls/${pull}`]);
  if (r.status !== 0)
    throw new Error(`reading #${pull} failed: ${String(r.stderr).trim().slice(0, 300)}`);
  const d = JSON.parse(r.stdout);
  return {
    state: d.merged ? "MERGED" : d.state === "open" ? "OPEN" : "CLOSED",
    head: d.head?.sha,
    branch: d.head?.ref ?? "",
    title: typeof d.title === "string" ? d.title : "",
    body: typeof d.body === "string" ? d.body : "",
    // The gate merges with the App's token, so its merge is a bot's; a person's is not.
    mergedByBot: d.merged_by?.type === "Bot",
  };
};

// Git reads trailers only in the message's last paragraph, so prose that merely starts a
// line with one of these keys earlier in the body is not a trailer. Any line of the last
// paragraph with the key counts, which is a little stricter than git's own mixed-block rule.
const FORBIDDEN_TRAILER = /^(?:co-authored-by|signed-off-by)[ \t]*:/i;

/** The squash commit's message: the pull request's own words, capped, or null if it would carry a trailer. */
function squashMessage(pull, number) {
  const title = pull.title.slice(0, PR_TITLE_CAP).replace(/\s+/g, " ").trim();
  const subject = `${title} (#${number})`;
  const body = pull.body.slice(0, PR_BODY_CAP);
  const last = `${subject}\n\n${body}`
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n[ \t]*\n/)
    .at(-1);
  if (last.split("\n").some((line) => FORBIDDEN_TRAILER.test(line))) return null;
  return { subject, body };
}

const loginKey = (login) =>
  String(login ?? "")
    .toLowerCase()
    .replace(/\[bot\]$/, "");

/** The engine's newest gate comment judging `head`, or null. */
function gateCommentFor({ gh, env, t }) {
  const tracker = createGithubTracker({ gh, repo: t.repo });
  const identity = loginKey(env.AGENT_KIT_FACTORY_IDENTITY || "github-actions[bot]");
  return (
    tracker
      .readComments(t.pull)
      .filter((c) => loginKey(c.author) === identity && parseGateComment(c.body)?.head === t.head)
      .at(-1) ?? null
  );
}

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
  // The job never trusts its inputs: the pull request must be this task's own build branch,
  // and the engine's gate comment must say it decided to merge exactly this head.
  if (!isAttemptBranch(pull.branch, t.issue)) {
    err(`merge-run: refused: #${t.pull} is on ${pull.branch}, not a build branch of #${t.issue}`);
    return 1;
  }
  let decided;
  try {
    decided = gateCommentFor({ gh, env, t });
  } catch (error) {
    err(`merge-run: ${error.message}`);
    return 1;
  }
  if (!decided || !decided.body.includes(MERGING_TEXT)) {
    err(`merge-run: refused: the gate's comment on #${t.pull} does not say it merges ${t.head}`);
    return 1;
  }
  if (pull.state !== "OPEN" || pull.head !== t.head) {
    err(
      `merge-run: refused: #${t.pull} is ${pull.state} at ${pull.head}, not open at ${t.head}; the gate judges the new head on its next sweep`,
    );
    return 1;
  }
  let message = [];
  if (t.method === "squash") {
    const composed = squashMessage(pull, t.pull);
    if (!composed) {
      err(
        `merge-run: refused: #${t.pull}'s title or body would add a Co-authored-by or Signed-off-by trailer`,
      );
      return 1;
    }
    message = ["--subject", composed.subject, "--body", composed.body];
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
    ...message,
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
    // A person's merge stays a person's: only a merge made with the App's token is the gate's.
    if (!pull.mergedByBot) {
      err(`merge-record: #${t.pull} was not merged by the App: nothing recorded`);
      return 1;
    }
    const tracker = createGithubTracker({ gh, repo: t.repo });
    const mine = gateCommentFor({ gh, env, t });
    const comment = mine && renderMergedComment(mine.body, t.head) ? mine : null;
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
