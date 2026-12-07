// The one way Agent-kit opens or updates a pull request (ADR 0050). Before
// anything is pushed or written it checks the title, the body's shape, each
// label against the repository's allowlist and the caller's merge base against
// the one git computes. It requests only the reviewers it is given and never
// runs `git push --force`. `gh(args, input)` and `git(args)` are the process
// boundary. Contract suite: scripts/cli-pull-request-runner.test.mjs.

import { checkPullRequestBody } from "./body.mjs";
import { PR_CONFIG_PATH, parsePullRequestConfig } from "./config.mjs";

const PR_FULL_SHA = /^[0-9a-f]{40}$/;

/** Why the runner opened nothing. `detail` is what `gh` or `git` said, if they refused. */
export class PullRequestRefusal extends Error {
  constructor(message, detail = "") {
    super(message);
    this.detail = String(detail).trim();
  }
}

function must(result, what) {
  if (result.status !== 0) throw new PullRequestRefusal(`${what} failed`, result.stderr);
  return result.stdout.trim();
}

/** Pushes HEAD to its own branch. A diverged remote is replaced only under a lease. */
function pushBranch(git, branch, forceWithLease) {
  const ref = `refs/heads/${branch}`;
  const remote = must(git(["ls-remote", "origin", ref]), "git ls-remote").split(/\s/)[0];
  if (remote) {
    must(git(["fetch", "--quiet", "--no-tags", "origin", ref]), `git fetch of ${branch}`);
    const [behind, ahead] = must(
      git(["rev-list", "--left-right", "--count", `${remote}...HEAD`]),
      "git rev-list",
    )
      .split(/\s+/)
      .map(Number);
    if (behind > 0 && ahead === 0) {
      throw new PullRequestRefusal(
        `origin/${branch} is ahead of this branch: pull or rebase first`,
      );
    }
    if (behind > 0) {
      if (!forceWithLease) {
        throw new PullRequestRefusal(
          `origin/${branch} has commits this branch does not: after a rebase, run again with --force-with-lease`,
        );
      }
      // The lease is pinned to the remote commit read above.
      must(
        git(["push", `--force-with-lease=${ref}:${remote}`, "origin", `HEAD:${ref}`]),
        "git push",
      );
      return;
    }
    if (ahead === 0) return;
  }
  must(git(["push", "origin", `HEAD:${ref}`]), "git push");
}

/**
 * Opens the branch's pull request, or updates the one already open for it.
 * With `head`, the branch is already pushed and nothing is pushed here;
 * without it, the checked-out branch is pushed first.
 *
 * @param {object} input
 * @param {string | null} input.config the config file's text, null when absent
 * @param {string} [input.head] a pushed branch's name
 * @param {string} [input.headRef] where git reads that branch's commit (default `origin/<head>`)
 * @returns {{ number: number, url: string, created: boolean }}
 */
export function openPullRequest({
  gh,
  git,
  config,
  repo,
  title,
  body,
  mergeBase,
  base,
  head,
  headRef,
  labels = [],
  reviewers = [],
  draft = false,
  forceWithLease = false,
}) {
  if (!title?.trim() || /[\r\n]/.test(title)) {
    throw new PullRequestRefusal("the title is one non-empty line");
  }
  const problems = checkPullRequestBody(body);
  if (problems.length) throw new PullRequestRefusal(`the body is refused: ${problems.join("; ")}`);
  const allowed = parsePullRequestConfig(config).labels;
  for (const label of labels) {
    if (!allowed.includes(label)) {
      throw new PullRequestRefusal(
        `the label "${label}" is not on the allowlist in ${PR_CONFIG_PATH}${config === null ? " (there is no such file, so no label is allowed)" : ""}`,
      );
    }
  }
  const supplied = String(mergeBase).toLowerCase();
  if (!PR_FULL_SHA.test(supplied)) {
    throw new PullRequestRefusal(
      "--merge-base is not the full 40-character SHA git merge-base prints",
    );
  }

  const branch = head ?? must(git(["branch", "--show-current"]), "git branch");
  if (!branch) throw new PullRequestRefusal("not on a branch");
  if (branch === base) {
    throw new PullRequestRefusal(`refusing to open a pull request from the base branch "${base}"`);
  }
  const from = head ? (headRef ?? `refs/remotes/origin/${head}`) : "HEAD";
  // A local run reads origin's base as it is now, so a stale merge base is refused.
  if (!head) {
    must(
      git([
        "fetch",
        "--quiet",
        "--no-tags",
        "origin",
        `+refs/heads/${base}:refs/remotes/origin/${base}`,
      ]),
      `git fetch of ${base}`,
    );
  }
  const computed = must(git(["merge-base", `refs/remotes/origin/${base}`, from]), "git merge-base");
  if (computed !== supplied) {
    throw new PullRequestRefusal(
      `--merge-base ${supplied} is not the merge base of origin/${base} and the branch, ${computed}: the text was drafted for another state of the branch, so draft it again`,
    );
  }
  if (must(git(["rev-list", "--count", `${computed}..${from}`]), "git rev-list") === "0") {
    throw new PullRequestRefusal(`there is no commit between "${base}" and "${branch}"`);
  }
  if (!head) pushBranch(git, branch, forceWithLease);

  const call = (path, { method, input } = {}) => {
    const args = ["api", ...(method ? ["-X", method] : []), path];
    const result = gh(
      input ? [...args, "--input", "-"] : args,
      input ? JSON.stringify(input) : undefined,
    );
    return JSON.parse(must(result, `gh api ${path.split("?")[0]}`) || "null");
  };
  const query = `head=${encodeURIComponent(`${repo.split("/")[0]}:${branch}`)}&base=${encodeURIComponent(base)}`;
  const [existing] = call(`repos/${repo}/pulls?state=open&${query}`) ?? [];
  const pull = existing
    ? call(`repos/${repo}/pulls/${existing.number}`, { method: "PATCH", input: { title, body } })
    : call(`repos/${repo}/pulls`, { input: { title, body, head: branch, base, draft } });
  if (labels.length) call(`repos/${repo}/issues/${pull.number}/labels`, { input: { labels } });
  if (reviewers.length) {
    call(`repos/${repo}/pulls/${pull.number}/requested_reviewers`, { input: { reviewers } });
  }
  return { number: pull.number, url: pull.html_url, created: !existing };
}
