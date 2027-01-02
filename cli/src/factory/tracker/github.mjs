// The tracker adapter's `github` mapping. It is the only place the sweep's
// input is read and its writes applied (spec #500, Modules). It runs `gh` as an
// argument array through the `gh` function it is given, so no string from an
// issue is ever parsed as shell syntax, and a test swaps in a fake.
//
// `gh(args)` returns `{ status, stdout, stderr }`.
//
// One sweep reads with ONE GraphQL query (states and marked specs), plus the head statuses.

import { OPERATIONS } from "./operations.mjs";
import { SPEC_LABEL, STATES, stateLabel, stateOfLabel } from "../sweep/states.mjs";
import { releaseClaimBody } from "../sweep/markers.mjs";
import { writeStageCheck } from "../checks/stage-check.mjs";

const TRACKER_PAGE = 100;
/** What the Factory control issue's body carries: init's marker (CONTROL_MARKER_PATTERN in init/blueprint.mjs), or the previous version's with no `v`. */
const CONTROL_MARKER = /<!-- factory:control(?: v=1)? -->/;
/** Pages of 100 comments `readControl` reads before it gives up (so 10,000 comments). */
const CONTROL_MAX_PAGES = 100;

/** How many native blockers (GitHub's "blocked by") the read takes of one issue. */
const BLOCKERS_PAGE = 50;

/**
 * The one read: an aliased `issues(labels:)` field per state, and one for the marked specs, so
 * no search index lags a fresh label.
 */
export function buildReadQuery() {
  const fields = STATES.map(
    (state, i) =>
      // `ready-to-merge` also reads closed issues, newest first: a pull request a person
      // merged closes its issue, and the gate records that as `merged`.
      `s${i}: issues(first: ${TRACKER_PAGE}, ${state === "ready-to-merge" ? "states: [OPEN, CLOSED], orderBy: { field: UPDATED_AT, direction: DESC }" : "states: OPEN"}, labels: [${JSON.stringify(stateLabel(state))}]) { pageInfo { hasNextPage } nodes { ...F } }`,
  )
    .concat(
      `spec: issues(first: ${TRACKER_PAGE}, states: OPEN, labels: [${JSON.stringify(SPEC_LABEL)}]) { pageInfo { hasNextPage } nodes { ...F } }`,
    )
    .join("\n    ");
  return `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    ${fields}
  }
}
fragment F on Issue {
  number
  title
  state
  body
  author { login }
  labels(first: 50) { nodes { name } }
  blockedBy(first: ${BLOCKERS_PAGE}) { totalCount nodes { number state } }
  subIssues(first: 1) { totalCount }
  parent { number }
  comments(last: ${TRACKER_PAGE}) { totalCount nodes { databaseId author { login } editor { login } body createdAt } }
  timelineItems(last: ${TRACKER_PAGE}, itemTypes: [LABELED_EVENT, UNLABELED_EVENT]) { nodes { __typename ... on LabeledEvent { createdAt actor { login } label { name } } ... on UnlabeledEvent { createdAt actor { login } label { name } } } }
  closedByPullRequestsReferences(first: 10, includeClosedPrs: true) { nodes { number state isCrossRepository headRefName headRefOid url commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } mergeable baseRef { target { oid } } } }
}`;
}

/** The sweep's read, from the GraphQL response. */
export function parseReadResponse(data) {
  const repo = data?.data?.repository;
  if (!repo) throw new Error("tracker read: the GraphQL response has no repository");
  const byNumber = new Map();
  const truncated = [];
  const fields = STATES.map((state, i) => {
    const field = repo[`s${i}`];
    if (!field) throw new Error(`tracker read: the response has no field for ${state}`);
    return [stateLabel(state), field];
  });
  if (repo.spec) fields.push([SPEC_LABEL, repo.spec]);
  for (const [label, field] of fields) {
    if (field.pageInfo?.hasNextPage) truncated.push(label);
    for (const node of field.nodes ?? []) {
      if (byNumber.has(node.number)) continue;
      byNumber.set(node.number, {
        number: node.number,
        title: node.title ?? "",
        state: node.state ?? "OPEN",
        body: node.body ?? "",
        ...(node.author?.login ? { author: node.author.login } : {}),
        labels: (node.labels?.nodes ?? []).map((l) => l.name),
        // GitHub's native "blocked by" edges, each with its state (#507). Omitted when the
        // read did not ask; `blockedByTruncated` when the issue has more than were read.
        ...(node.blockedBy
          ? {
              blockedBy: (node.blockedBy.nodes ?? []).map((b) => ({
                number: b.number,
                state: b.state ?? "OPEN",
              })),
              ...((node.blockedBy.totalCount ?? 0) > (node.blockedBy.nodes ?? []).length
                ? { blockedByTruncated: true }
                : {}),
            }
          : {}),
        // How many sub-issues the issue has: the sweep tells a task from a spec by them.
        ...(node.subIssues ? { subIssueCount: node.subIssues.totalCount ?? 0 } : {}),
        ...(node.parent?.number ? { parent: node.parent.number } : {}),
        commentsTruncated: (node.comments?.totalCount ?? 0) > TRACKER_PAGE,
        comments: (node.comments?.nodes ?? []).map((c) => ({
          id: c.databaseId,
          author: c.author?.login ?? "",
          body: c.body ?? "",
          createdAt: c.createdAt,
          // The last person to edit it, when anyone did (ADR 0038: edited evidence is void).
          ...(c.editor?.login ? { editor: c.editor.login } : {}),
        })),
        // Who added and removed each label, oldest first (ADR 0038): the actor of a move.
        ...(node.timelineItems
          ? {
              timeline: (node.timelineItems.nodes ?? [])
                .filter((e) => e?.label?.name)
                .map((e) => ({
                  kind: e.__typename === "UnlabeledEvent" ? "unlabeled" : "labeled",
                  label: e.label.name,
                  actor: e.actor?.login ?? "",
                  at: e.createdAt,
                })),
            }
          : {}),
        pulls: (node.closedByPullRequestsReferences?.nodes ?? []).map((p) => ({
          number: p.number,
          state: p.state,
          branch: p.headRefName ?? "",
          // A pull request from a fork is never the Factory's: unread counts as a fork.
          fork: p.isCrossRepository !== false,
          head: p.headRefOid,
          // The head commit's checks and statuses together: SUCCESS, FAILURE,
          // ERROR, PENDING or EXPECTED; null when it has none yet.
          ci: p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
          // Whether GitHub can merge it cleanly: null while it still works it out, which
          // holds every Stage until a later sweep reads it.
          mergeable:
            p.mergeable === "MERGEABLE" ? true : p.mergeable === "CONFLICTING" ? false : null,
          // The tip of the base branch, for the conflict note.
          ...(p.baseRef?.target?.oid ? { baseTip: p.baseRef.target.oid } : {}),
          // Its address: a `ci-failed` note links its checks (#707).
          ...(typeof p.url === "string" && p.url ? { url: p.url } : {}),
        })),
      });
    }
  }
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

  /** Every comment of an issue by cursor, 100 a page, up to `most` pages; anything less throws. */
  const everyComment = (number, what, most, on = "issue") => {
    const nodes = [];
    let after = null;
    for (let page = 0; ; page += 1) {
      if (page >= most) {
        throw new Error(
          `${what} has more than ${most * TRACKER_PAGE} comments: its comments could not be read in full`,
        );
      }
      const data = json([
        "api",
        "graphql",
        "-f",
        `query=query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { ${on}(number: $number) { comments(first: ${TRACKER_PAGE}, after: $after) { pageInfo { hasNextPage endCursor } nodes { databaseId author { login } editor { login } body createdAt } } } } }`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-F",
        `number=${Number(number)}`,
        ...(after === null ? [] : ["-f", `after=${after}`]),
      ]);
      const comments = data?.data?.repository?.[on]?.comments;
      if (!Array.isArray(comments?.nodes)) throw new Error(`${what}'s comments could not be read`);
      nodes.push(...comments.nodes);
      if (typeof comments.pageInfo?.hasNextPage !== "boolean") {
        throw new Error(`${what}'s comments could not be read in full`);
      }
      if (!comments.pageInfo.hasNextPage) break;
      after = comments.pageInfo.endCursor;
      if (typeof after !== "string" || !after) {
        throw new Error(`${what}'s comments could not be read in full`);
      }
    }
    return nodes.map((c) => ({
      id: c.databaseId,
      author: c.author?.login ?? "",
      editor: c.editor?.login ?? null,
      body: c.body ?? "",
      createdAt: c.createdAt,
    }));
  };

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
     * `{ [sha]: [{ id, context, state, description, targetUrl, creator, createdAt }] }` for each distinct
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
          id: s.id,
          context: s.context,
          state: s.state,
          description: s.description ?? "",
          targetUrl: s.target_url ?? "",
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

    /**
     * What the merge gate reads of one pull request: its state (`MERGED` when a
     * person merged it), head, base branch, every changed path (a rename counts
     * both names), the changed lines, whether it is a draft, its body text and
     * whether GitHub can merge it cleanly (`true`, `false`, or `null` while
     * GitHub still works it out). A diff cut
     * short by GitHub's limit throws, so a partial diff is never judged.
     */
    readPull(number) {
      const d = json(["api", `repos/${repo}/pulls/${Number(number)}`]);
      const pages =
        json([
          "api",
          `repos/${repo}/pulls/${Number(number)}/files?per_page=100`,
          "--paginate",
          "--slurp",
        ]) ?? [];
      const files = pages.flat();
      if (files.length < (d.changed_files ?? 0))
        throw new Error(`only ${files.length} of ${d.changed_files} files were returned`);
      return {
        number: d.number,
        state: d.merged ? "MERGED" : d.state === "open" ? "OPEN" : "CLOSED",
        head: d.head?.sha,
        base: d.base?.ref,
        draft: typeof d.draft === "boolean" ? d.draft : null,
        body: typeof d.body === "string" ? d.body : d.body === null ? "" : null,
        mergeable: d.mergeable === true || d.mergeable === false ? d.mergeable : null,
        files: [
          ...new Set(files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean))),
        ],
        lines: (d.additions ?? 0) + (d.deletions ?? 0),
      };
    },

    /** `base...head`: how far `head` is ahead of and behind `base`, and the files that differ. */
    readCompare(base, head) {
      const d = json([
        "api",
        `repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
      ]);
      const files = d?.files ?? [];
      // The compare API lists at most 300 files: more than that is not a whole diff.
      if (files.length >= 300) throw new Error("the comparison lists 300 files or more");
      return {
        aheadBy: d.ahead_by,
        behindBy: d.behind_by,
        files: [
          ...new Set(files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean))),
        ],
      };
    },

    /** The status contexts the ruleset on a branch requires (a `factory/*` context is never one). */
    readRequiredContexts(branch) {
      // Every page: a branch with more than 30 rules would otherwise lose the required
      // contexts of the later ones.
      const pages = json([
        "api",
        `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`,
        "--paginate",
        "--slurp",
      ]);
      if (!Array.isArray(pages) || !pages.every(Array.isArray))
        throw new Error("the ruleset read is not a list");
      const rules = pages.flat();
      return [
        ...new Set(
          rules
            .filter((r) => r.type === "required_status_checks")
            .flatMap((r) => (r.parameters?.required_status_checks ?? []).map((c) => c.context)),
        ),
      ].filter((c) => typeof c === "string" && !c.startsWith("factory/"));
    },

    /**
     * The checks and statuses on a commit, by name: `{ state, contexts: [{ name, state }] }` with each
     * state `success`, `failure` or `pending` (and `at`, when it started, so the newest of a name can be told). `expression` is a sha or a ref such as `refs/heads/main`.
     */
    readChecks(expression) {
      const data = json([
        "api",
        "graphql",
        "-f",
        `query=query($owner: String!, $name: String!, $expr: String!) { repository(owner: $owner, name: $name) { object(expression: $expr) { ... on Commit { statusCheckRollup { state contexts(first: 100) { pageInfo { hasNextPage } nodes { __typename ... on CheckRun { name status conclusion startedAt checkSuite { id } } ... on StatusContext { context state createdAt } } } } } } } }`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-f",
        `expr=${expression}`,
      ]);
      const rollup = data?.data?.repository?.object?.statusCheckRollup;
      if (!rollup) throw new Error(`no checks are recorded on ${expression}`);
      if (rollup.contexts?.pageInfo?.hasNextPage)
        throw new Error(`${expression} has more than 100 checks`);
      const norm = (done, ok) => (!done ? "pending" : ok ? "success" : "failure");
      const contexts = (rollup.contexts?.nodes ?? []).map((n) =>
        n.__typename === "CheckRun"
          ? {
              name: n.name,
              state: norm(
                n.status === "COMPLETED",
                ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(n.conclusion),
              ),
              ...(n.startedAt ? { at: n.startedAt } : {}),
              // Its check suite (one workflow run or app): a re-run stays in it, and two
              // workflows' jobs of the same name do not share one.
              ...(n.checkSuite?.id ? { suite: n.checkSuite.id } : {}),
            }
          : {
              name: n.context,
              state:
                n.state === "SUCCESS"
                  ? "success"
                  : n.state === "PENDING" || n.state === "EXPECTED"
                    ? "pending"
                    : "failure",
              ...(n.createdAt ? { at: n.createdAt } : {}),
            },
      );
      return {
        state:
          rollup.state === "SUCCESS"
            ? "success"
            : rollup.state === "PENDING" || rollup.state === "EXPECTED"
              ? "pending"
              : "failure",
        contexts,
      };
    },

    /**
     * The names of the checks and statuses that failed on a head (#707): the newest of each
     * check, in the order read. A check is a status's context, or a check run's name within
     * its check suite, so a re-run replaces its earlier run and another workflow's job of the
     * same name does not. Names only: no output, summary or annotation is read. Throws
     * when the checks cannot be read (none recorded, more than 100), like `readChecks`.
     */
    readFailedChecks(sha) {
      if (!/^[0-9a-f]{40}$/.test(String(sha)))
        throw new Error(`not a commit sha: ${JSON.stringify(sha)}`);
      const newest = new Map();
      for (const c of tracker.readChecks(sha).contexts) {
        const key = JSON.stringify([c.suite ?? null, c.name]);
        const seen = newest.get(key);
        if (!seen || (c.at && seen.at && c.at > seen.at)) newest.set(key, c);
      }
      const failed = [...newest.values()].filter((c) => c.state === "failure");
      return [...new Set(failed.map((c) => c.name))];
    },

    /**
     * The Factory control issue and its comments, each with who last edited it (a person
     * clearing the gate's trip marker is the editor): `{ number, comments: [{ id, author,
     * editor, body, createdAt }] }`, or null when no open issue opened by a writer carries the control marker.
     * Every comment is read, 100 a page, up to CONTROL_MAX_PAGES pages. A failed or truncated read throws.
     */
    readControl() {
      const pages =
        json(["api", `repos/${repo}/issues?state=open&per_page=100`, "--paginate", "--slurp"]) ??
        [];
      // Oldest marker issue first, and only one opened by a person with write or admin access:
      // anyone else could open an issue with the marker and plant a lease or a trip.
      const candidates = pages
        .flat()
        .filter((i) => !i.pull_request && CONTROL_MARKER.test(String(i.body ?? "")))
        .sort((a, b) => Number(a.number) - Number(b.number));
      const writers = candidates.length
        ? new Set(tracker.readWriters(candidates.map((i) => i.user?.login ?? "")))
        : new Set();
      const control = candidates.find((i) => writers.has(i.user?.login));
      if (!control) return null;
      // The trip marker, a live lease and the day's budget notice can each sit anywhere, so a
      // truncated list is never returned: the trip then reads as unreadable (shadow).
      return {
        number: control.number,
        comments: everyComment(control.number, "the control issue", CONTROL_MAX_PAGES),
      };
    },

    /**
     * All comments of one issue, oldest first, each with who last edited it:
     * `[{ id, author, editor, body, createdAt }]`. A failed or truncated read throws.
     */
    readIssueComments(issue, on = "issue") {
      return everyComment(Number(issue), `${on} #${Number(issue)}`, CONTROL_MAX_PAGES, on);
    },

    /**
     * The release comments (#515) and the Claim comments of every issue, closed ones too, posted
     * or edited since `sinceIso` (the Daily cap sums the day's releases, and counts a Claim on an
     * issue the sweep did not read): `[{ issue, id, author, body, createdAt, updatedAt, editor }]`.
     * Only comments that carry the release or the Claim marker are kept. The REST read does not
     * name an editor, so `editor` is read (GraphQL) only for a Claim whose `updated_at` is after its `created_at`, and is null
     * elsewhere, and is read only for the engine's own Claims (`isEngine(login)`, given as `{ isEngine }`; an outsider's comment cannot make the read fail). A failed read throws.
     */
    readReleases(sinceIso, { isEngine = () => true } = {}) {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(String(sinceIso))) {
        throw new Error(`not a UTC time: ${JSON.stringify(sinceIso)}`);
      }
      const pages =
        json([
          "api",
          `repos/${repo}/issues/comments?since=${sinceIso}&per_page=100`,
          "--paginate",
          "--slurp",
        ]) ?? [];
      const kept = pages
        .flat()
        .filter(
          (c) =>
            String(c.body ?? "").includes("<!-- factory:release ") ||
            String(c.body ?? "").includes("<!-- factory:claim "),
        );
      // The REST read names no editor. A Claim someone else edited is void (its stage, nonce and
      // `released` mark cannot be trusted, and an edit can make it count nothing): the last editor
      // of each edited Claim is read (GraphQL, by node id), and a failed read throws, so no new
      // Claim starts on a spend that cannot be trusted.
      const editors = new Map();
      const edited = kept.filter(
        (c) =>
          String(c.body ?? "").includes("<!-- factory:claim ") &&
          isEngine(c.user?.login ?? "") &&
          Date.parse(c.updated_at) !== Date.parse(c.created_at),
      );
      for (let from = 0; from < edited.length; from += 100) {
        const ids = edited.slice(from, from + 100).map((c) => c.node_id);
        if (ids.some((id) => typeof id !== "string" || id === "")) {
          throw new Error("a Claim comment has no node id: its editor could not be read");
        }
        const data = json([
          "api",
          "graphql",
          "-f",
          "query=query($ids: [ID!]!) { nodes(ids: $ids) { ... on IssueComment { id editor { login } } } }",
          ...ids.flatMap((id) => ["-f", `ids[]=${id}`]),
        ]);
        if (!Array.isArray(data?.data?.nodes) || data.data.nodes.length !== ids.length) {
          throw new Error("the editors of the edited Claims could not be read");
        }
        for (const node of data.data.nodes) editors.set(node?.id, node?.editor?.login ?? null);
        if (ids.some((id) => !editors.has(id))) {
          throw new Error("the editors of the edited Claims could not be read");
        }
      }
      return kept.map((c) => ({
        issue: Number(
          String(c.issue_url ?? "")
            .split("/")
            .pop(),
        ),
        id: c.id,
        author: c.user?.login ?? "",
        body: c.body ?? "",
        createdAt: c.created_at,
        updatedAt: c.updated_at,
        editor: editors.get(c.node_id) ?? null,
      }));
    },

    /** Asks GitHub to merge the base into a pull request's branch, only if the head is still `expectedHead`. */
    updateBranch(number, expectedHead) {
      api(
        `repos/${repo}/pulls/${Number(number)}/update-branch`,
        "-X",
        "PUT",
        "-f",
        `expected_head_sha=${expectedHead}`,
      );
    },

    /** Writes one Stage check on a commit (the gate's carry-over). */
    writeStageCheck(sha, check, targetUrl) {
      writeStageCheck({ gh: (args) => gh(args), repo, sha, check, targetUrl });
    },

    /** Moves the state label; with no `from` (a Spec plan's first state) it only adds `to`. */
    setState(issue, from, to) {
      api(`${issuePath(issue)}/labels`, "-X", "POST", "-f", `labels[]=${stateLabel(to)}`);
      if (from === null) return;
      api(`${issuePath(issue)}/labels/${encodeURIComponent(stateLabel(from))}`, "-X", "DELETE");
    },

    /** Adds, then removes, labels in one revert: the issue is never left with none. */
    revertLabels(issue, { add = [], remove = [] }) {
      for (const label of add) {
        api(`${issuePath(issue)}/labels`, "-X", "POST", "-f", `labels[]=${label}`);
      }
      for (const label of remove) tracker.removeLabel(issue, label);
    },

    /** Removes one label; a label that is not there is done. */
    removeLabel(issue, label) {
      const result = gh([
        "api",
        "-X",
        "DELETE",
        `${issuePath(issue)}/labels/${encodeURIComponent(label)}`,
      ]);
      if (result.status !== 0 && !/HTTP 404|Label does not exist/i.test(String(result.stderr))) {
        throw new Error(`gh api labels failed: ${String(result.stderr).trim().slice(0, 300)}`);
      }
    },

    /** Adds one login to an issue's assignees (the Orchestrate engine's Claims, spec #500). */
    addAssignee(issue, login) {
      if (!/^[A-Za-z0-9-]+$/.test(String(login))) {
        throw new Error(`not a login: ${JSON.stringify(login)}`);
      }
      run(["api", "-X", "POST", `${issuePath(issue)}/assignees`, "-f", `assignees[]=${login}`]);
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
      // The sweep and both briefs read the last TRACKER_PAGE label events, so a Spec plan is told
      // the same everywhere. Undefined when the read shows no add of the spec label at all: a
      // marked issue's events then went unread.
      const readLabelEvents = (number) => {
        const events = (
          json(["api", `${issuePath(number)}/events?per_page=100`, "--paginate", "--slurp"]) ?? []
        )
          .flat()
          .filter((e) => (e.event === "labeled" || e.event === "unlabeled") && e.label?.name)
          .map((e) => ({ kind: e.event, label: e.label.name, at: e.created_at }));
        return events.some((e) => e.kind === "labeled" && e.label === SPEC_LABEL)
          ? events.slice(-TRACKER_PAGE)
          : undefined;
      };
      const data = json(["api", issuePath(issue)]);
      return {
        body: data?.body ?? "",
        labels: (data?.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)),
        // What a Spec plan is told by: no sub-issues and no parent of its own.
        // Left out when the API does not say: a count that is not read is never taken as none.
        ...(Number.isInteger(data?.sub_issues_summary?.total)
          ? { subIssueCount: data.sub_issues_summary.total }
          : {}),
        hasParent: Boolean(data?.parent_issue_url),
        // Only a marked issue needs its label events: when a Spec plan is told from a task.
        ...((data?.labels ?? []).some((l) => (typeof l === "string" ? l : l.name) === SPEC_LABEL)
          ? { timeline: readLabelEvents(issue) }
          : {}),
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

    /**
     * Creates an issue (title, body and labels in one request, so it never exists half labelled)
     * and attaches it to `parent` as a native sub-issue (a plan's split, #508). Returns `{ number }`.
     */
    createSubIssue(parent, { title, body, labels }) {
      const created = json(
        ["api", "-X", "POST", `repos/${repo}/issues`, "--input", "-"],
        JSON.stringify({ title, body, labels }),
      );
      tracker.addSubIssue(parent, created.number, created.id);
      return { number: created.number };
    },

    /** The database id GitHub's dependency and sub-issue endpoints take for an issue number. */
    issueId(number) {
      const id = json(["api", issuePath(number)])?.id;
      if (!Number.isInteger(id)) throw new Error(`issue #${number} has no id`);
      return id;
    },

    /** Attaches `child` to `parent` as a sub-issue; one that is already attached is done. */
    addSubIssue(parent, child, childId) {
      const result = gh(
        ["api", "-X", "POST", `${issuePath(parent)}/sub_issues`, "--input", "-"],
        JSON.stringify({ sub_issue_id: childId ?? tracker.issueId(child) }),
      );
      if (
        result.status !== 0 &&
        !/already|duplicate|one parent/i.test(`${result.stderr}${result.stdout}`)
      ) {
        throw new Error(`gh api sub_issues failed: ${String(result.stderr).trim().slice(0, 300)}`);
      }
    },

    /** Makes `blocker` block `issue` (GitHub's "blocked by"), unless it already does. */
    addBlockedBy(issue, blocker) {
      const path = `${issuePath(issue)}/dependencies/blocked_by`;
      const blocking = (json(["api", path, "--paginate", "--slurp"]) ?? []).flat();
      if (blocking.some((b) => b.number === Number(blocker))) return;
      json(
        ["api", "-X", "POST", path, "--input", "-"],
        JSON.stringify({ issue_id: tracker.issueId(blocker) }),
      );
    },

    /**
     * A parent of sub-issues, as the close-out and a spec's entry read it:
     * `{ number, state, labels, comments, children }`, all the comments with their last editor, and
     * each sub-issue with its labels, `merged` (closed, and carrying `factory:merged`) and
     * `carriedState` when a Factory state label was ever added to it. More sub-issues than one
     * page holds throws: a partial list is never judged.
     */
    readSplitParent(number) {
      const read = (params, fields, extra = []) => {
        const data = json([
          "api",
          "graphql",
          "-f",
          `query=query($owner: String!, $name: String!, $number: Int!${params}) { repository(owner: $owner, name: $name) { issue(number: $number) { ${fields} } } }`,
          "-f",
          `owner=${owner}`,
          "-f",
          `name=${name}`,
          "-F",
          `number=${Number(number)}`,
          ...extra,
        ]);
        const found = data?.data?.repository?.issue;
        if (!found) throw new Error(`#${number} could not be read`);
        return found;
      };
      const page = (cursor) =>
        `comments(last: 100${cursor}) { pageInfo { hasPreviousPage startCursor } nodes { databaseId author { login } editor { login } body createdAt } }`;
      const issue = read(
        "",
        `number state labels(first: 50) { nodes { name } } ${page("")} subIssues(first: 100) { pageInfo { hasNextPage } nodes { number state labels(first: 50) { nodes { name } } timelineItems(last: 100, itemTypes: [LABELED_EVENT]) { nodes { ... on LabeledEvent { label { name } } } } } }`,
      );
      if (issue.subIssues?.pageInfo?.hasNextPage) {
        throw new Error(`#${number} has more than 100 sub-issues`);
      }
      const comments = [...(issue.comments?.nodes ?? [])];
      let info = issue.comments?.pageInfo;
      while (info?.hasPreviousPage) {
        const older = read(", $before: String!", page(", before: $before"), [
          "-f",
          `before=${info.startCursor}`,
        ]).comments;
        comments.unshift(...(older?.nodes ?? []));
        info = older?.pageInfo;
      }
      return {
        number: issue.number,
        state: issue.state ?? "OPEN",
        labels: (issue.labels?.nodes ?? []).map((l) => l.name),
        comments: comments.map((c) => ({
          id: c.databaseId,
          author: c.author?.login ?? "",
          body: c.body ?? "",
          createdAt: c.createdAt,
          ...(c.editor?.login ? { editor: c.editor.login } : {}),
        })),
        children: (issue.subIssues?.nodes ?? []).map((c) => {
          const labels = (c.labels?.nodes ?? []).map((l) => l.name);
          const carried = (c.timelineItems?.nodes ?? []).some(
            (e) => stateOfLabel(e.label?.name) !== null,
          );
          return {
            number: c.number,
            state: c.state,
            labels,
            merged: c.state === "CLOSED" && labels.includes(stateLabel("merged")),
            ...(carried ? { carriedState: true } : {}),
          };
        }),
      };
    },

    /** Closes an issue as completed, then says why in one comment. */
    closeIssue(issue, comment) {
      // Closed first: a close that fails is tried again by the next sweep without a second comment.
      api(issuePath(issue), "-X", "PATCH", "-f", "state=closed", "-f", "state_reason=completed");
      tracker.comment(issue, comment);
    },

    /**
     * Closes a pull request (it is never merged and its branch is kept), then says why in one
     * comment. If that comment fails and is not found on a re-read, the pull request is opened again before the
     * error is raised: without its comment a person's later reopen could not be told from a failed
     * close, so the next sweep retries the whole step.
     */
    closePull(pull, comment) {
      const path = `repos/${repo}/pulls/${Number(pull)}`;
      api(path, "-X", "PATCH", "-f", "state=closed");
      try {
        tracker.comment(pull, comment);
      } catch (error) {
        // A POST can fail after GitHub wrote the comment: if it is there, the step is done.
        try {
          if (tracker.readComments(pull).some((c) => c.body === comment)) return;
        } catch {
          // Cannot tell: open it again, and the next sweep retries.
        }
        try {
          api(path, "-X", "PATCH", "-f", "state=open");
        } catch {
          // Left closed with no comment: nothing closes it twice.
        }
        throw error;
      }
    },

    defaultBranch() {
      return run(["api", `repos/${repo}`, "--jq", ".default_branch"]).trim();
    },

    /**
     * The default branch and the repository's numeric id, from the one `repos/{repo}` read: the
     * branch is `""` and the id `null` when the answer holds no usable value.
     * @returns {{ defaultBranch: string, id: number | null }}
     */
    repository() {
      const data = json(["api", `repos/${repo}`, "--jq", "{default_branch, id}"]);
      const branch = data?.default_branch;
      const id = data?.id;
      return {
        defaultBranch: typeof branch === "string" ? branch.trim() : "",
        id: Number.isSafeInteger(id) && id > 0 ? id : null,
      };
    },
  };
  return tracker;
}
