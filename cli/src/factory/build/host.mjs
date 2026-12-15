// The host side of the factory-mode build Stage (build/factory.mjs): every read and
// write it makes of GitHub, git and the disk, over what the Orchestrate engine holds
// (`ctx.gh`, `ctx.tracker`, `ctx.git`). The sandbox never sees any of it: it gets the
// Snapshot the pipeline writes from these reads, and its Outbox comes back through the
// checker before one of these writes runs. Contract suite:
// scripts/factory-build-host.test.mjs, over a fake `gh` and a fake `git`.

import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { checkAllowedPaths } from "../checks/allowed-paths.mjs";
import { refusedBundlePath } from "../checks/bundle-paths.mjs";
import { checkPlanHeader } from "../checks/plan-header.mjs";
import { latestPlan } from "../plan/comment.mjs";
import { openPullRequest } from "../../pull-request/runner.mjs";
import { bundleChangedPaths } from "./command.mjs";
import { bare } from "../report/facts.mjs";
import { earlierFindings } from "./findings.mjs";

/** The disk as the pipeline uses it: user-only files, written whole and renamed into place. */
export function createFsx() {
  return {
    mkdir: (dir) => mkdirSync(dir, { recursive: true, mode: 0o700 }),
    writeFiles(dir, files) {
      for (const [name, text] of Object.entries(files)) {
        const path = join(dir, name);
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        const tmp = `${path}.tmp`;
        writeFileSync(tmp, text, { mode: 0o600 });
        renameSync(tmp, path);
      }
    },
    list(dir) {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    },
    read(path) {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    copy(from, to) {
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      copyFileSync(from, to);
    },
    remove: (path) => rmSync(path, { recursive: true, force: true }),
  };
}

/** The pull request's checks as the Snapshot and the checker say them. */
const CI = { success: "SUCCESS", failure: "FAILURE", pending: "PENDING" };

/**
 * @param {object} ctx `{ repo, identity, issue, gh, tracker, git, fsx? }`; `git(args, { push })` runs
 *   git in the engine's clone, with the token in its environment only when `push` is set.
 */
export function createBuildHost(ctx) {
  const { repo, issue, tracker, gh } = ctx;
  const isEngine = (login) => bare(login) === bare(ctx.identity);
  const fs = ctx.fsx ?? createFsx();
  const json = (args, input) => {
    const result = gh(args, input);
    if (result.status !== 0) throw new Error(`gh ${args.slice(0, 3).join(" ")} failed`);
    return JSON.parse(result.stdout || "null");
  };
  const git = (args) => ctx.git(args);

  return {
    fs,

    readPlan() {
      const comments = tracker.readComments(issue);
      const plan = latestPlan(comments, isEngine);
      if (!plan) return null;
      const checked = checkPlanHeader(plan.data, { trusted: true });
      if (!checked.ok) return null;
      const body = comments.find((c) => String(c.id) === String(plan.commentId))?.body ?? "";
      return { n: plan.n, header: checked.header, prose: body };
    },

    readIssue() {
      const data = json(["api", `repos/${repo}/issues/${issue}`]);
      return { number: issue, title: data?.title ?? "", body: data?.body ?? "" };
    },

    findings: () => earlierFindings(tracker.readComments(issue), isEngine),

    base() {
      const branch = tracker.defaultBranch();
      const ref = json([
        "api",
        `repos/${repo}/git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`,
      ]);
      return { branch, sha: ref?.object?.sha };
    },

    /** The open pull request on `branch`: its head, body and the rollup of its checks, or null. */
    pull(branch) {
      const owner = repo.split("/")[0];
      const [found] =
        json([
          "api",
          `repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
        ]) ?? [];
      if (!found) return null;
      let ci = null;
      let checks = [];
      try {
        const read = tracker.readChecks(found.head.sha);
        ci = CI[read.state] ?? null;
        checks = read.contexts.map((c) => ({ context: c.name, state: c.state }));
      } catch {
        // No checks recorded yet: CI has not started, which is not a pass.
      }
      return {
        number: found.number,
        url: found.html_url,
        head: found.head.sha,
        base: found.base?.ref,
        state: "OPEN",
        body: found.body ?? "",
        ci,
        checks,
      };
    },

    /** The pull request's review threads: `[{ id, path, line, author, resolved, body }]`. */
    threads(number) {
      const [owner, name] = repo.split("/");
      const data = json([
        "api",
        "graphql",
        "-f",
        "query=query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 50) { nodes { id path line isResolved comments(first: 1) { nodes { author { login } body } } } } } } }",
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-F",
        `number=${Number(number)}`,
      ]);
      return (data?.data?.repository?.pullRequest?.reviewThreads?.nodes ?? []).map((t) => ({
        id: t.id,
        path: t.path ?? "",
        line: t.line ?? null,
        author: t.comments?.nodes?.[0]?.author?.login ?? "",
        resolved: Boolean(t.isResolved),
        body: t.comments?.nodes?.[0]?.body ?? "",
      }));
    },

    /** The paths a bundle's commits change, read as git objects alone; null when git refuses it. */
    bundlePaths(bundle, baseSha) {
      try {
        return bundleChangedPaths({ git, bundle, baseSha, kind: "build" }).paths;
      } catch {
        return null;
      }
    },

    /**
     * Pushes a bundle to the Attempt's branch, if its tip is the head the entry names. The bundle
     * is fetched and checked again here as git objects, and this read alone decides, so a push
     * never trusts an earlier read. A build bundle names the plan's `allowedPaths`, and every
     * path it changes must be inside them. The security Fix pass names `null`: it has no plan,
     * and its verdict step decided this patch may be pushed rather than suggested.
     */
    push({ bundle, base, head, branch, allowedPaths }) {
      try {
        if (allowedPaths !== null && !Array.isArray(allowedPaths)) return false;
        const kind = allowedPaths === null ? "fix" : "build";
        const read = bundleChangedPaths({ git, bundle, baseSha: base, kind });
        if (read.tip !== head || read.paths.length === 0) return false;
        if (kind === "build" && !checkAllowedPaths({ allowedPaths, changedPaths: read.paths }).ok) {
          return false;
        }
        // A Fix pass patch read with no path rule, for its suggestions, is pushed only within
        // the paths a build bundle may change.
        if (kind === "fix" && read.paths.some((path) => refusedBundlePath(path))) return false;
        const pushed = ctx.git(
          ["push", `https://github.com/${repo}.git`, `${head}:refs/heads/${branch}`],
          { push: true },
        );
        return pushed.status === 0;
      } catch {
        return false;
      }
    },

    /**
     * Opens the Attempt's pull request, ready for review, or rewrites the open one, through the
     * Kit-owned runner (ADR 0050). `head` is the pushed commit and `baseSha` the Stage's base, the
     * head GitHub gave for `base`: the runner reads it in place of the clone's `origin/<base>`,
     * which may be stale, a fork's or not there. Throws the runner's `PullRequestRefusal`.
     */
    writePull({ branch, base, baseSha, head, title, body }) {
      const tracked = `refs/remotes/origin/${base}`;
      return openPullRequest({
        gh,
        git: (args) => git(args.map((a) => (a === tracked ? baseSha : a))),
        // Read for a label only, and the Stage asks for none.
        config: null,
        repo,
        title,
        body,
        mergeBase: baseSha,
        base,
        head: branch,
        headRef: head,
      });
    },

    reply({ pull, thread, text }) {
      json([
        "api",
        "graphql",
        "-f",
        "query=mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { id } } }",
        "-f",
        `thread=${thread}`,
        "-f",
        `body=${text}`,
      ]);
      return pull;
    },

    postComment: (body) => tracker.postComment(issue, body),
  };
}
