// What `factory report` reads of the tracker: closed Factory issues with their
// comments, label events, cross-references and pull requests, the head statuses
// of those pull requests, the factory config, the Kill switch and who has write
// access. Every call is a `gh` read: `gh api` GET, or a GraphQL query (a `-f`
// field on `gh api graphql` is a query variable, not a write). Nothing is posted.
//
// `gh(args)` returns `{ status, stdout, stderr }`, as everywhere in the Factory.

import { SPEC_LABEL, STATES, stateLabel } from "../sweep/states.mjs";
import { createGithubTracker } from "../tracker/github.mjs";
import { bare } from "./facts.mjs";

export const FACTORY_CONFIG_PATH = ".github/factory/config.json";
const PAGE = 50;
const MAX_PAGES = 10;

const REF = `source { __typename
  ... on Issue { number createdAt labels(first: 20) { nodes { name } } }
  ... on PullRequest { number title body merged mergedAt createdAt } }`;

const ISSUE_QUERY = `query($q: String!, $cursor: String) {
  search(query: $q, type: ISSUE, first: ${PAGE}, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on Issue {
      number state closedAt createdAt
      labels(first: 50) { nodes { name } }
      comments(first: 100) { totalCount nodes { databaseId author { login } body createdAt lastEditedAt } }
      timelineItems(first: 100, itemTypes: [LABELED_EVENT, CROSS_REFERENCED_EVENT]) { nodes { __typename
        ... on LabeledEvent { createdAt actor { login } label { name } }
        ... on CrossReferencedEvent { ${REF} } } }
      closedByPullRequestsReferences(first: 10, includeClosedPrs: true) { nodes {
        number state merged mergedAt mergedBy { login } headRefName headRefOid
        comments(first: 50) { nodes { databaseId author { login } body createdAt lastEditedAt } }
        timelineItems(first: 50, itemTypes: [CROSS_REFERENCED_EVENT]) { nodes { __typename ... on CrossReferencedEvent { ${REF} } } } } }
    } }
  }
}`;

// A spec is told from a task by the sweep's last 100 label events and nothing else in that
// window, so the spec read asks for them apart from the cross-references.
const SPEC_QUERY = ISSUE_QUERY.replace(
  "      labels(first: 50) { nodes { name } }\n",
  `      labels(first: 50) { nodes { name } }
      parent { number }
      subIssues(first: 1) { totalCount }
      labelEvents: timelineItems(last: 100, itemTypes: [LABELED_EVENT, UNLABELED_EVENT]) { nodes { __typename
        ... on LabeledEvent { createdAt actor { login } label { name } }
        ... on UnlabeledEvent { createdAt actor { login } label { name } } } }
`,
);

const STATUS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    commits(first: 100) { nodes { commit { oid status { contexts { context state creator { login } } } } } } } }
}`;

const comment = (c) => ({
  id: c.databaseId,
  author: c.author?.login ?? "",
  body: c.body ?? "",
  createdAt: c.createdAt,
  editedAt: c.lastEditedAt ?? null,
});

function refOf(node) {
  const s = node?.source;
  if (!s) return null;
  if (s.__typename === "PullRequest") {
    return {
      kind: "pull",
      number: s.number,
      title: s.title ?? "",
      body: s.body ?? "",
      merged: s.merged === true,
      mergedAt: s.mergedAt ?? null,
      createdAt: s.createdAt,
    };
  }
  if (s.__typename === "Issue") {
    return {
      kind: "issue",
      number: s.number,
      createdAt: s.createdAt,
      labels: (s.labels?.nodes ?? []).map((l) => l.name),
    };
  }
  return null;
}

/** An issue, from the GraphQL node, in the shape `facts.mjs` reads. Exported for the suite. */
export function issueOf(node) {
  const items = node.timelineItems?.nodes ?? [];
  return {
    number: node.number,
    state: node.state,
    closedAt: node.closedAt,
    createdAt: node.createdAt,
    labels: (node.labels?.nodes ?? []).map((l) => l.name),
    // What `isMarkedSpec` and `isSpecPlan` read, so a spec is told from a task as the sweep tells it.
    ...(node.parent ? { parent: { number: node.parent.number } } : {}),
    ...(Number.isInteger(node.subIssues?.totalCount)
      ? { subIssueCount: node.subIssues.totalCount }
      : {}),
    ...(node.labelEvents
      ? {
          timeline: node.labelEvents.nodes.map((i) => ({
            kind: i.__typename === "UnlabeledEvent" ? "unlabeled" : "labeled",
            label: i.label?.name,
            actor: i.actor?.login ?? "",
            at: i.createdAt,
          })),
        }
      : {}),
    commentsTruncated: (node.comments?.totalCount ?? 0) > 100,
    comments: (node.comments?.nodes ?? []).map(comment),
    events: items
      .filter((i) => i.__typename === "LabeledEvent")
      .map((i) => ({
        type: "labeled",
        label: i.label?.name,
        actor: i.actor?.login ?? "",
        createdAt: i.createdAt,
      })),
    refs: items
      .filter((i) => i.__typename === "CrossReferencedEvent")
      .map(refOf)
      .filter(Boolean),
    pulls: (node.closedByPullRequestsReferences?.nodes ?? []).map((p) => ({
      number: p.number,
      state: p.state,
      merged: p.merged === true,
      mergedAt: p.mergedAt ?? null,
      mergedBy: p.mergedBy?.login ?? "",
      branch: p.headRefName ?? "",
      head: p.headRefOid,
      comments: (p.comments?.nodes ?? []).map(comment),
      refs: (p.timelineItems?.nodes ?? []).map(refOf).filter(Boolean),
      statuses: [],
    })),
  };
}

/**
 * @param {{
 *   gh: (args: string[]) => { status: number | null, stdout: string, stderr: string },
 *   repo: string, since: number, env: Record<string, string | undefined>,
 *   identity: string, log: (line: string) => void,
 * }} input
 */
export function readTracker({ gh, repo, since, env, identity, log }) {
  const [owner, name] = repo.split("/");
  const tracker = createGithubTracker({ gh, repo });
  const json = (args) => {
    const r = gh(args);
    if (r.status !== 0) {
      throw new Error(
        `gh ${args.slice(0, 3).join(" ")} failed: ${String(r.stderr).trim().slice(0, 300)}`,
      );
    }
    return JSON.parse(r.stdout || "null");
  };
  const warnings = [];
  const day = new Date(since).toISOString().slice(0, 10);

  // The issues carrying one label, open or closed as `states` says, each with its pages.
  const search = (label, states, byNumber, query = ISSUE_QUERY) => {
    let cursor = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const q = `repo:${repo} is:issue ${states} label:"${label}"`;
      const data = json([
        "api",
        "graphql",
        "-f",
        `query=${query}`,
        "-f",
        `q=${q}`,
        ...(cursor ? ["-f", `cursor=${cursor}`] : []),
      ]);
      const found = data?.data?.search;
      if (!found) throw new Error("tracker read: the GraphQL response has no search");
      for (const node of found.nodes ?? []) {
        if (node?.number && !byNumber.has(node.number)) byNumber.set(node.number, issueOf(node));
      }
      if (!found.pageInfo?.hasNextPage) break;
      cursor = found.pageInfo.endCursor;
      if (page === MAX_PAGES - 1)
        warnings.push(`${label}: only the first ${MAX_PAGES * PAGE} issues were read`);
    }
  };

  // Closed issues carrying each Factory state label: a closed task keeps its last one.
  const byNumber = new Map();
  for (const state of STATES) search(stateLabel(state), `is:closed closed:>=${day}`, byNumber);
  // The specs, apart from the tasks: a spec parent holds no state, so no search above finds it.
  // Anything touched since the window began, open or closed, may hold an entry, a Spec plan or a close.
  const bySpec = new Map();
  search(SPEC_LABEL, `updated:>=${day}`, bySpec, SPEC_QUERY);
  const issues = [...byNumber.values()].sort((a, b) => a.number - b.number);
  for (const i of issues) {
    if (i.commentsTruncated) warnings.push(`#${i.number}: only the first 100 comments were read`);
  }

  // Each pull request's Stage checks on every head it has had.
  for (const issue of issues) {
    for (const pull of issue.pulls) {
      try {
        const data = json([
          "api",
          "graphql",
          "-f",
          `query=${STATUS_QUERY}`,
          "-f",
          `owner=${owner}`,
          "-f",
          `name=${name}`,
          "-F",
          `number=${Number(pull.number)}`,
        ]);
        for (const node of data?.data?.repository?.pullRequest?.commits?.nodes ?? []) {
          for (const c of node.commit?.status?.contexts ?? []) {
            pull.statuses.push({
              head: node.commit.oid,
              context: c.context,
              state: String(c.state).toLowerCase(),
              creator: c.creator?.login ?? "",
            });
          }
        }
      } catch (error) {
        warnings.push(
          `#${issue.number}: pull request #${pull.number} checks unread (${error.message})`,
        );
      }
    }
  }

  // Who may move a label: the engine, and anyone with write access.
  const actors = new Set();
  for (const i of issues) {
    for (const e of i.events) if (bare(e.actor) !== bare(identity) && e.actor) actors.add(e.actor);
  }
  let writers = [];
  try {
    writers = tracker.readWriters([...actors]);
  } catch (error) {
    warnings.push(`write access unread (${error.message}): label moves by people do not count`);
  }

  // The config, from the default branch, and the Kill switch.
  let configText = null;
  let configProblem = null;
  try {
    configText = tracker.readFile(FACTORY_CONFIG_PATH, tracker.defaultBranch());
  } catch (error) {
    configProblem = error.message;
    warnings.push(`${FACTORY_CONFIG_PATH} unread (${error.message})`);
  }
  let killSwitch = env.AGENT_KIT_FACTORY_ENABLED ?? null;
  if (killSwitch === null) {
    const v = gh([
      "api",
      `repos/${repo}/actions/variables/AGENT_KIT_FACTORY_ENABLED`,
      "--jq",
      ".value",
    ]);
    if (v.status === 0) killSwitch = v.stdout.replace(/\n$/, "");
    else
      warnings.push(
        "the Kill switch variable was not readable: Phase 0 and Phase 1 cannot be told apart",
      );
  }
  const specs = [...bySpec.values()].sort((a, b) => a.number - b.number);
  for (const i of specs) {
    if (i.commentsTruncated) warnings.push(`#${i.number}: only the first 100 comments were read`);
  }
  // The open tasks, as the dashboard reads them, for the holds a task is under now. A failure stays
  // out of `warnings`, so a repository with no CI recovery note prints the report it always did.
  let openIssues = null;
  let openIssuesProblem = null;
  try {
    const state = tracker.readState();
    if (state.truncated?.length)
      openIssuesProblem = `more than 100 open issues in ${state.truncated.join(", ")}: the rest were not read`;
    else openIssues = state.issues ?? [];
  } catch (error) {
    openIssuesProblem = `the open tasks could not be read (${error.message})`;
  }
  log(`read ${issues.length} closed Factory issues and ${specs.length} specs`);
  return {
    issues,
    openIssues,
    openIssuesProblem,
    specs,
    writers,
    configText,
    configProblem,
    killSwitch: killSwitch === null ? null : killSwitch === "true" ? "true" : "false",
    warnings,
  };
}
