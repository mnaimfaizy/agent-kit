// The one way Agent-kit opens or updates a pull request (ADR 0050). Before
// anything is pushed or written it checks the title, the body's shape, each
// label against the repository's allowlist and the caller's merge base against
// the one git computes. It requests only the reviewers it is given and never
// runs `git push --force`. `gh(args, input)` and `git(args)` are the process
// boundary. Contract suite: scripts/cli-pull-request-runner.int.test.mjs.

import { checkPullRequestBody } from "./body.mjs";
import { PR_CONFIG_PATH, parsePullRequestConfig } from "./config.mjs";
import { assessFromGit, assessInto } from "./refresh-assess.mjs";
import { managedContents, readState, reconcileBody } from "./refresh.mjs";

const PR_FULL_SHA = /^[0-9a-f]{40}$/;
/** `owner/name` of a github.com remote; any other remote (a path, a mirror) names nothing here. */
const PR_GITHUB_URL =
  /^(?:git@github\.com:|(?:ssh|https?):\/\/(?:[^/@]*@)?github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/;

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

/** Writes a pull request's body, and nothing else of it. */
export function patchPullBody({ gh, repo, number, body }) {
  const result = gh(
    ["api", "-X", "PATCH", `repos/${repo}/pulls/${Number(number)}`, "--input", "-"],
    JSON.stringify({ body }),
  );
  must(result, "gh api pulls");
}

/** Whether `commit` is in anything the local branch has pointed at, by its reflog. */
function branchHeld(git, ref, commit) {
  const log = must(git(["reflog", "show", "--format=%H", "-n", "200", ref]), "git reflog");
  return [...new Set(log.split("\n").filter(Boolean))].some(
    (tip) => git(["merge-base", "--is-ancestor", commit, tip]).status === 0,
  );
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
      // A lease alone trusts whatever was last fetched, and this run fetches. So
      // only a commit this branch itself once held is replaced.
      if (!branchHeld(git, ref, remote)) {
        throw new PullRequestRefusal(
          `origin/${branch} holds commits this branch never held: someone else pushed, so take their commits in before replacing anything`,
        );
      }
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
 * @param {boolean} [input.replaceBody] on an update, send `body` whole. Without it, a body the kit
 *   wrote (it has a state line) keeps the text a person added, and only its managed blocks change.
 * @param {boolean} [input.requireDraft] refuse to update a pull request that is ready for review
 * @param {boolean} [input.refresh] with `head`, fetch the base and that branch first. A
 *   workflow leaves it off: its checkout is fresh and holds no credential.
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
  requireDraft = false,
  replaceBody = false,
  forceWithLease = false,
  refresh = false,
}) {
  if (!title?.trim() || /[\r\n]/.test(title)) {
    throw new PullRequestRefusal("the title is one non-empty line");
  }
  const problems = checkPullRequestBody(body);
  if (problems.length) throw new PullRequestRefusal(`the body is refused: ${problems.join("; ")}`);
  // Read only for a label, so a bad line in it stops no run that asks for none.
  const allowed = labels.length ? parsePullRequestConfig(config).labels : [];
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
  if (!head) {
    // The branch is pushed to origin, and the pull request is asked of `repo`.
    const url = must(git(["remote", "get-url", "origin"]), "git remote get-url");
    const origin = PR_GITHUB_URL.exec(url)?.[1];
    if (origin && origin.toLowerCase() !== repo.toLowerCase()) {
      throw new PullRequestRefusal(
        `origin is ${origin} but the pull request would be asked of ${repo}: a fork is not supported, so pass --repo ${origin}, or push the branch to ${repo} and pass --head`,
      );
    }
    const symref = must(git(["ls-remote", "--symref", "origin", "HEAD"]), "git ls-remote");
    if (symref.startsWith(`ref: refs/heads/${branch}\t`)) {
      throw new PullRequestRefusal(`refusing to push the remote's default branch "${branch}"`);
    }
  }
  // A local run reads origin as it is now, so a stale merge base is refused.
  for (const name of !head ? [base] : refresh ? [base, head] : []) {
    const spec = `+refs/heads/${name}:refs/remotes/origin/${name}`;
    must(git(["fetch", "--quiet", "--no-tags", "origin", spec]), `git fetch of ${name}`);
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
  // The runner reads the diff itself, so every body the kit wrote carries the tier it gives.
  const stated = assessInto(body, assessFromGit({ git, base, mergeBase: computed, from }));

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
  // A PATCH cannot make a ready pull request a draft, so the text would claim work that is not complete on a pull request that can be merged.
  if (existing && requireDraft && existing.draft === false) {
    throw new PullRequestRefusal(
      `pull request ${existing.number} is ready for review, but this work is not complete: convert it to a draft, then run again`,
    );
  }
  let sent = stated;
  if (existing && !replaceBody && readState(existing.body) && readState(stated)) {
    sent = reconcileBody(existing.body, managedContents(stated)).body;
    const kept = checkPullRequestBody(sent);
    if (kept.length) {
      throw new PullRequestRefusal(
        `the pull request's own text does not fit the body's shape (${kept.join("; ")}): fix it, or run again with --replace-body to send the new text whole`,
      );
    }
  }
  const pull = existing
    ? call(`repos/${repo}/pulls/${existing.number}`, {
        method: "PATCH",
        input: { title, body: sent },
      })
    : call(`repos/${repo}/pulls`, { input: { title, body: stated, head: branch, base, draft } });
  if (labels.length) call(`repos/${repo}/issues/${pull.number}/labels`, { input: { labels } });
  if (reviewers.length) {
    call(`repos/${repo}/pulls/${pull.number}/requested_reviewers`, { input: { reviewers } });
  }
  return { number: pull.number, url: pull.html_url, created: !existing };
}
