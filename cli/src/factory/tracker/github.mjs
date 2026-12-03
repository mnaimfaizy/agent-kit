// The tracker adapter's `github` mapping. It is the only place the sweep's
// input is read and its writes applied (spec #500, Modules). It runs `gh` as an
// argument array through the `gh` function it is given, so no string from an
// issue is ever parsed as shell syntax, and a test swaps in a fake.
//
// `gh(args)` returns `{ status, stdout, stderr }`.
//
// One sweep reads the tracker with ONE GraphQL query (every factory state in
// one request) plus the head statuses of the pull requests it names.

import { OPERATIONS } from "./operations.mjs";
import { STATES, stateLabel } from "../sweep/states.mjs";
import { releaseClaimBody } from "../sweep/markers.mjs";

const PAGE = 100;

/** The one read: an aliased `issues(labels:)` field per state, so no search index lags a fresh label. */
export function buildReadQuery() {
  const fields = STATES.map(
    (state, i) =>
      `s${i}: issues(first: ${PAGE}, states: OPEN, labels: [${JSON.stringify(stateLabel(state))}]) { pageInfo { hasNextPage } nodes { ...F } }`,
  ).join("\n    ");
  return `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    ${fields}
  }
}
fragment F on Issue {
  number
  title
  body
  labels(first: 50) { nodes { name } }
  comments(last: ${PAGE}) { totalCount nodes { databaseId author { login } body createdAt } }
  closedByPullRequestsReferences(first: 5, includeClosedPrs: false) { nodes { number state headRefName headRefOid commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }
}`;
}

/** The sweep's read, from the GraphQL response. */
export function parseReadResponse(data) {
  const repo = data?.data?.repository;
  if (!repo) throw new Error("tracker read: the GraphQL response has no repository");
  const byNumber = new Map();
  const truncated = [];
  STATES.forEach((state, i) => {
    const field = repo[`s${i}`];
    if (!field) throw new Error(`tracker read: the response has no field for ${state}`);
    if (field.pageInfo?.hasNextPage) truncated.push(stateLabel(state));
    for (const node of field.nodes ?? []) {
      if (byNumber.has(node.number)) continue;
      byNumber.set(node.number, {
        number: node.number,
        title: node.title ?? "",
        body: node.body ?? "",
        labels: (node.labels?.nodes ?? []).map((l) => l.name),
        commentsTruncated: (node.comments?.totalCount ?? 0) > PAGE,
        comments: (node.comments?.nodes ?? []).map((c) => ({
          id: c.databaseId,
          author: c.author?.login ?? "",
          body: c.body ?? "",
          createdAt: c.createdAt,
        })),
        pulls: (node.closedByPullRequestsReferences?.nodes ?? []).map((p) => ({
          number: p.number,
          state: p.state,
          branch: p.headRefName ?? "",
          head: p.headRefOid,
          // The head commit's checks and statuses together: SUCCESS, FAILURE,
          // ERROR, PENDING or EXPECTED; null when it has none yet.
          ci: p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
        })),
      });
    }
  });
  return { issues: [...byNumber.values()].sort((a, b) => a.number - b.number), truncated };
}

/**
 * @param {{ gh: (args: string[]) => { status: number | null, stdout: string, stderr: string }, repo: string }} deps
 */
export function createGithubTracker({ gh, repo }) {
  const [owner, name] = repo.split("/");
  if (!owner || !name || repo.split("/").length !== 2) {
    throw new Error(`repository must be owner/name, got ${JSON.stringify(repo)}`);
  }
  const run = (args, input) => {
    const result = gh(args, input);
    if (result.status !== 0) {
      throw new Error(
        `gh ${args.slice(0, 3).join(" ")} failed: ${String(result.stderr).trim().slice(0, 300)}`,
      );
    }
    return result.stdout;
  };
  const json = (args, input) => JSON.parse(run(args, input) || "null");
  const api = (path, ...rest) => run(["api", path, ...rest]);
  const issuePath = (n) => `repos/${repo}/issues/${Number(n)}`;

  const tracker = {
    repo,
    operations: OPERATIONS,

    readState() {
      const data = json([
        "api",
        "graphql",
        "-f",
        `query=${buildReadQuery()}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
      ]);
      return parseReadResponse(data);
    },

    /**
     * `{ [sha]: [{ context, state, description, creator, createdAt }] }` for each distinct
     * head, newest first, every status and not just the latest of each context:
     * a status that someone else writes after the engine's must not hide it.
     */
    readHeadStatuses(shas) {
      const out = {};
      for (const sha of [...new Set(shas)]) {
        if (!/^[0-9a-f]{40}$/.test(sha))
          throw new Error(`not a commit sha: ${JSON.stringify(sha)}`);
        const pages = json([
          "api",
          `repos/${repo}/commits/${sha}/statuses?per_page=100`,
          "--paginate",
          "--slurp",
        ]);
        out[sha] = (Array.isArray(pages) ? pages.flat() : []).map((s) => ({
          context: s.context,
          state: s.state,
          description: s.description ?? "",
          creator: s.creator?.login ?? "",
          createdAt: s.created_at,
        }));
      }
      return out;
    },

    /**
     * The logins among `logins` that have write access to the repository
     * (admin or write; maintain counts as write there): the people whose
     * reply to a Decision Request counts. A login GitHub does not know as a
     * collaborator (a bot, a stranger) is not one; any other failure throws,
     * so a flaky read is never taken for "no write access".
     */
    readWriters(logins) {
      const writers = [];
      for (const login of [...new Set(logins)]) {
        if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) continue;
        const result = gh([
          "api",
          `repos/${repo}/collaborators/${login}/permission`,
          "--jq",
          ".permission",
        ]);
        if (result.status === 0) {
          if (["admin", "write"].includes(result.stdout.trim())) writers.push(login);
        } else if (!/\b404\b|Not Found|not a user/i.test(String(result.stderr))) {
          throw new Error(
            `gh api collaborators failed: ${String(result.stderr).trim().slice(0, 300)}`,
          );
        }
      }
      return writers;
    },

    setState(issue, from, to) {
      api(`${issuePath(issue)}/labels`, "-X", "POST", "-f", `labels[]=${stateLabel(to)}`);
      api(`${issuePath(issue)}/labels/${encodeURIComponent(stateLabel(from))}`, "-X", "DELETE");
    },

    /** Writes a Claim comment; returns its id. */
    claim(issue, body) {
      return tracker.comment(issue, body);
    },

    /** The issue's comments again, fresh and complete: `[{ id, author, body, createdAt }]`. */
    readComments(issue) {
      const pages = json(["api", `${issuePath(issue)}/comments`, "--paginate", "--slurp"]) ?? [];
      return pages.flat().map((c) => ({
        id: c.id,
        author: c.user?.login ?? "",
        body: c.body ?? "",
        createdAt: c.created_at,
      }));
    },

    readClaim(issue) {
      return tracker.readComments(issue);
    },

    /** The issue's body and label names. */
    readIssue(issue) {
      const data = json(["api", issuePath(issue)]);
      return {
        body: data?.body ?? "",
        labels: (data?.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)),
      };
    },

    /** Posts a comment, the body on stdin so its size never meets the argument limit; `{ id, url }`. */
    postComment(issue, body) {
      const data = json(
        ["api", "-X", "POST", `${issuePath(issue)}/comments`, "--input", "-"],
        JSON.stringify({ body }),
      );
      return { id: data.id, url: data.html_url };
    },

    editComment(commentId, body) {
      run(
        [
          "api",
          "-X",
          "PATCH",
          `repos/${repo}/issues/comments/${Number(commentId)}`,
          "--input",
          "-",
        ],
        JSON.stringify({ body }),
      );
    },

    /** A file's text on `ref`, or null when it is not there. Any other failure throws. */
    readFile(path, ref) {
      const result = gh([
        "api",
        "-H",
        "Accept: application/vnd.github.raw",
        `repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`,
      ]);
      if (result.status === 0) return result.stdout;
      if (/\b404\b|Not Found/i.test(String(result.stderr))) return null;
      throw new Error(`gh api contents failed: ${String(result.stderr).trim().slice(0, 300)}`);
    },

    release(commentId, reason) {
      const path = `repos/${repo}/issues/comments/${Number(commentId)}`;
      const current = json(["api", path]);
      const body = releaseClaimBody(current.body ?? "", reason);
      if (body !== current.body) api(path, "-X", "PATCH", "-f", `body=${body}`);
    },

    comment(issue, body) {
      return json(["api", `${issuePath(issue)}/comments`, "-X", "POST", "-f", `body=${body}`]).id;
    },

    createSubIssue() {
      throw new Error("create-sub-issue is not implemented yet");
    },

    defaultBranch() {
      return run(["api", `repos/${repo}`, "--jq", ".default_branch"]).trim();
    },
  };
  return tracker;
}
