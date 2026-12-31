// A stand-in for the GitHub API as the sweep calls it through `gh`, written
// once for the suites. It answers from one plain state, in the forms GitHub
// documents, and only what it knows: any other path, method, field or query is
// kept in `unknown` and fails, and the suites assert that the list is empty.

import { SPEC_LABEL, STATES, stateLabel } from "../cli/src/factory/sweep/states.mjs";

const ok = (value) => ({
  status: 0,
  stdout: typeof value === "string" ? value : JSON.stringify(value),
  stderr: "",
});
const failed = (code, text) => ({ status: 1, stdout: "", stderr: `gh: ${text} (HTTP ${code})` });
const NOT_FOUND = failed(404, "Not Found");

/** A `gh api` call's parts: `{ method, path, query, headers, fields, flags }`. */
export function parseCall(args, input) {
  if (args[0] !== "api") return null;
  const call = { method: null, target: null, headers: {}, fields: {}, flags: [] };
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-X" || arg === "--method") call.method = args[++i];
    else if (arg === "-H") {
      const [name, ...value] = args[++i].split(": ");
      call.headers[name] = value.join(": ");
    } else if (arg === "-f" || arg === "-F") {
      const text = args[++i];
      const at = text.indexOf("=");
      const [name, value] = [text.slice(0, at), text.slice(at + 1)];
      if (name === "ids[]") (call.fields[name] ??= []).push(value);
      else call.fields[name] = value;
    } else if (arg === "--jq") call.flags.push(`jq ${args[++i]}`);
    else if (arg === "--input") {
      i += 1;
      Object.assign(call.fields, JSON.parse(input));
    } else if (arg.startsWith("--")) call.flags.push(arg.slice(2));
    else call.target = arg;
  }
  call.method ??= Object.keys(call.fields).length ? "POST" : "GET";
  const [path, query = ""] = call.target.split("?");
  return { ...call, path, query: Object.fromEntries(new URLSearchParams(query)) };
}

const login = (name) => (name ? { login: name } : null);
const graphComment = (c) => ({
  databaseId: c.id,
  author: login(c.author),
  editor: login(c.editor),
  body: c.body,
  createdAt: c.createdAt,
});
const restComment = (c) => ({
  id: c.id,
  node_id: `C_${c.id}`,
  user: login(c.author),
  body: c.body,
  created_at: c.createdAt,
  updated_at: c.updatedAt ?? c.createdAt,
  ...(c.issue === undefined ? {} : { issue_url: `https://api.example.invalid/issues/${c.issue}` }),
});
const events = (timeline) =>
  timeline.map((e) => ({
    __typename: e.kind === "unlabeled" ? "UnlabeledEvent" : "LabeledEvent",
    createdAt: e.at,
    actor: login(e.actor),
    label: { name: e.label },
  }));
const MERGEABLE = new Map([
  [false, "CONFLICTING"],
  [null, "UNKNOWN"],
]);

function graphIssue(i) {
  return {
    number: i.number,
    title: i.title ?? "",
    state: i.state ?? "OPEN",
    body: i.body ?? "",
    author: login(i.author),
    labels: { nodes: i.labels.map((name) => ({ name })) },
    ...(i.blockedBy
      ? {
          blockedBy: {
            totalCount: i.blockedBy.length + (i.blockedByTruncated ? 1 : 0),
            nodes: i.blockedBy,
          },
        }
      : {}),
    ...(i.subIssueCount === undefined ? {} : { subIssues: { totalCount: i.subIssueCount } }),
    parent: i.parent ? { number: i.parent } : null,
    comments: {
      totalCount: i.commentsTruncated ? 101 : i.comments.length,
      nodes: i.comments.map(graphComment),
    },
    ...(i.timeline ? { timelineItems: { nodes: events(i.timeline) } } : {}),
    closedByPullRequestsReferences: {
      nodes: (i.pulls ?? []).map((p) => ({
        number: p.number,
        state: p.state,
        isCrossRepository: p.fork ?? false,
        headRefName: p.branch,
        headRefOid: p.head,
        url: p.url ?? "",
        commits: {
          nodes: [{ commit: { statusCheckRollup: p.ci ? { state: p.ci } : null } }],
        },
        mergeable: MERGEABLE.get(p.mergeable) ?? "MERGEABLE",
        baseRef: { target: { oid: p.baseTip ?? "ba5e".padEnd(40, "0") } },
      })),
    },
  };
}

/**
 * @param {{
 *   repo?: string, branch?: string, id?: number,
 *   issues?: object[], statuses?: object, files?: Record<string, string>, writers?: string[],
 *   control?: { number: number, comments: object[] } | null, releases?: object[],
 *   parents?: Record<string, object>, pulls?: Record<string, object>, gate?: Record<string, object>,
 *   runId?: number, dispatch?: Record<string, object>, callers?: string[],
 *   runs?: object[], history?: string[],
 *   nowIso: string, onCall?: (call: object) => object | undefined,
 * }} state plain data in the form of the tracker's read. `onCall` may answer a call first.
 * `runs` are Actions runs in GitHub's own form, each with `jobs` and, once it was repeated,
 * `earlier`, both by attempt. `history` holds the default branch's commits, its tip first.
 */
export function createStandIn({
  repo = "o/r",
  branch = "main",
  id = 7350001,
  issues = [],
  statuses = {},
  files = {},
  writers = [],
  control = null,
  releases = [],
  parents = {},
  pulls = {},
  gate = {},
  runId = 7360001,
  runs = [],
  history = [],
  nowIso,
  onCall,
}) {
  const [owner, name] = repo.split("/");
  const known = structuredClone(issues);
  const issueOf = (n) => known.find((i) => i.number === Number(n));
  const posted = new Map();
  const commentsOf = (n) => {
    const issue = issueOf(n);
    if (issue) return issue.comments;
    if (!posted.has(Number(n))) posted.set(Number(n), []);
    return posted.get(Number(n));
  };
  const everyComment = () => [...known.map((i) => i.comments), ...posted.values()].flat();
  const allPulls = () =>
    known.flatMap((i) => (i.pulls ?? []).map((p) => ({ ...p, ...pulls[p.number] })));
  const calls = [];
  const unknown = [];
  let next = 900001;
  let run = runId;

  const comment = (n, body) => {
    const made = { id: next++, author: "github-actions[bot]", body, createdAt: nowIso };
    commentsOf(n).push(made);
    return ok({ id: made.id, html_url: `https://example.invalid/c/${made.id}` });
  };
  const restPull = (p) => ({
    number: p.number,
    state: p.state === "OPEN" ? "open" : "closed",
    merged: p.state === "MERGED",
    draft: p.draft ?? false,
    body: p.body ?? "",
    mergeable: p.mergeable ?? true,
    additions: 1,
    deletions: 0,
    changed_files: 1,
    head: {
      ref: p.branch,
      sha: p.head,
      repo: { full_name: p.headRepo ?? (p.fork ? "someone/fork" : repo) },
    },
    base: { ref: branch, sha: p.base ?? "ba5e".padEnd(40, "0"), repo: { full_name: repo } },
  });

  function graphql({ fields }) {
    const { query } = fields;
    const repository = (value) => ok({ data: { repository: value } });
    if (query.includes("nodes(ids: $ids)"))
      return ok({
        data: {
          nodes: fields["ids[]"].map((node) => ({
            id: node,
            editor: login(releases.find((c) => `C_${c.id}` === node)?.editor),
          })),
        },
      });
    if (query.includes("search("))
      return ok({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [] } } });
    if (fields.owner !== owner || fields.name !== name) return null;
    if (query.includes("s0: issues(")) {
      const nodesOf = (label, closed) =>
        known.filter((i) => i.labels.includes(label) && (closed || (i.state ?? "OPEN") === "OPEN"));
      const field = (nodes) => ({
        pageInfo: { hasNextPage: false },
        nodes: nodes.map(graphIssue),
      });
      return repository({
        ...Object.fromEntries(
          STATES.map((s, i) => [`s${i}`, field(nodesOf(stateLabel(s), s === "ready-to-merge"))]),
        ),
        spec: field(nodesOf(SPEC_LABEL, false)),
      });
    }
    if (query.includes("subIssues(first: 100)")) {
      const parent = parents[fields.number];
      if (!parent || parent.error) return repository({ issue: null });
      return repository({
        issue: {
          number: parent.number,
          state: parent.state,
          labels: { nodes: (parent.labels ?? []).map((label) => ({ name: label })) },
          comments: {
            pageInfo: { hasPreviousPage: false },
            nodes: (parent.comments ?? []).map(graphComment),
          },
          subIssues: {
            pageInfo: { hasNextPage: false },
            nodes: (parent.children ?? []).map((c) => ({
              number: c.number,
              state: c.state,
              labels: { nodes: (c.labels ?? []).map((label) => ({ name: label })) },
              timelineItems: { nodes: [] },
            })),
          },
        },
      });
    }
    if (
      query.includes("comments(first: 100") &&
      control &&
      Number(fields.number) === control.number
    )
      return repository({
        issue: {
          comments: {
            pageInfo: { hasNextPage: false },
            nodes: control.comments.map(graphComment),
          },
        },
      });
    if (query.includes("statusCheckRollup"))
      return repository({
        object: {
          statusCheckRollup: {
            state: "SUCCESS",
            contexts: {
              pageInfo: { hasNextPage: false },
              nodes: [{ __typename: "StatusContext", context: "ci", state: "SUCCESS" }],
            },
          },
        },
      });
    return null;
  }

  const runOf = ({ jobs: _jobs, earlier: _earlier, ...run }) => ({
    repository: { id, full_name: repo },
    ...run,
  });
  const pageOf = (list, key, query) => {
    const [size, page] = [Number(query.per_page), Number(query.page)];
    if (!(size >= 1 && size <= 100 && page >= 1)) return null;
    return ok({ total_count: list.length, [key]: list.slice((page - 1) * size, page * size) });
  };
  /** The reads of the run reader, which names one API version in each. */
  function readRuns(at, query) {
    let m;
    const only = (...names) => Object.keys(query).every((name) => names.includes(name));
    if (at === `/git/ref/heads/${branch}` && only())
      return ok({ ref: `refs/heads/${branch}`, object: { type: "commit", sha: history[0] } });
    if ((m = /^\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(at)) && only()) {
      const [from, to] = [history.indexOf(m[1]), history.indexOf(m[2])];
      if (to < 0) return NOT_FOUND;
      const status =
        from < 0 ? "diverged" : from === to ? "identical" : from > to ? "ahead" : "behind";
      return ok({ status, ahead_by: 0, behind_by: 0, commits: [], files: [] });
    }
    if ((m = /^\/actions\/runs\/(\d+)(?:\/attempts\/(\d+)(\/jobs)?)?$/.exec(at))) {
      const found = runs.find((r) => String(r.id) === m[1]);
      if (!found) return NOT_FOUND;
      if (m[2] === undefined) return only() ? ok(runOf(found)) : null;
      const attempt = Number(m[2]);
      if (attempt < 1 || attempt > found.run_attempt) return NOT_FOUND;
      if (m[3])
        return only("per_page", "page") ? pageOf(found.jobs[attempt] ?? [], "jobs", query) : null;
      return only()
        ? ok(runOf({ ...found, run_attempt: attempt, ...found.earlier?.[attempt] }))
        : null;
    }
    if (
      (m = /^\/actions\/workflows\/([\w-]+\.yml)\/runs$/.exec(at)) &&
      only("created", "per_page", "page") &&
      query.created?.startsWith(">=")
    ) {
      const since = Date.parse(query.created.slice(2));
      const listed = runs
        .filter((r) => r.path.split("@")[0] === `.github/workflows/${m[1]}`)
        .filter((r) => Date.parse(r.created_at) >= since)
        .sort((a, b) => b.id - a.id)
        .map(runOf);
      // GitHub gives 1,000 results at most and still says how many there are.
      if (Number(query.per_page) * Number(query.page) > 1000)
        return ok({ total_count: listed.length, workflow_runs: [] });
      return pageOf(listed, "workflow_runs", query);
    }
    return null;
  }

  function get({ path, query, headers, flags }) {
    const at = path.startsWith(`repos/${repo}`) ? path.slice(`repos/${repo}`.length) : null;
    if (at === null) return null;
    if (headers["X-GitHub-Api-Version"] === "2022-11-28") return readRuns(at, query);
    const paged = flags.includes("slurp") ? (list) => ok([list]) : ok;
    if (at === "")
      return flags.includes("jq .default_branch")
        ? ok(`${branch}\n`)
        : ok({ default_branch: branch, id });
    let m;
    // No state here holds a reporting policy.
    if (at === "/contents/.github/agent-kit" && query.ref === undefined) return NOT_FOUND;
    if ((m = /^\/contents\/(.+)$/.exec(at)) && query.ref === branch) {
      if (headers.Accept !== "application/vnd.github.raw") return null;
      return Object.hasOwn(files, m[1]) ? ok(files[m[1]]) : NOT_FOUND;
    }
    if ((m = /^\/commits\/([0-9a-f]{40})\/statuses$/.exec(at)))
      return paged(
        (statuses[m[1]] ?? []).map((s) => ({
          id: s.id,
          context: s.context,
          state: s.state,
          description: s.description ?? null,
          target_url: s.targetUrl ?? null,
          creator: login(s.creator),
          created_at: s.createdAt,
        })),
      );
    if ((m = /^\/collaborators\/([\w-]+)\/permission$/.exec(at)))
      return ok(writers.includes(m[1]) ? "write\n" : "read\n");
    if (at === "/issues" && query.state === "open")
      return paged(
        control
          ? [{ number: control.number, user: login("owner"), body: "<!-- factory:control v=1 -->" }]
          : [],
      );
    if (at === "/issues/comments") return paged(releases.map(restComment));
    if ((m = /^\/issues\/comments\/(\d+)$/.exec(at))) {
      const found = everyComment().find((c) => String(c.id) === m[1]);
      return found ? ok(restComment(found)) : NOT_FOUND;
    }
    if ((m = /^\/issues\/(\d+)\/comments$/.exec(at)))
      return paged(commentsOf(m[1]).map(restComment));
    if ((m = /^\/issues\/(\d+)\/dependencies\/blocked_by$/.exec(at))) return paged([]);
    if ((m = /^\/issues\/(\d+)$/.exec(at)))
      return ok({ number: Number(m[1]), id: Number(m[1]), body: "", labels: [] });
    if ((m = /^\/pulls\/(\d+)$/.exec(at))) {
      const found = allPulls().find((p) => p.number === Number(m[1]));
      return found ? ok(restPull(found)) : NOT_FOUND;
    }
    if ((m = /^\/pulls\/(\d+)\/files$/.exec(at)))
      return paged((gate[m[1]]?.files ?? ["src/a.mjs"]).map((filename) => ({ filename })));
    if (/^\/compare\/[^/]+\.\.\.[0-9a-f]{40}$/.test(at))
      return ok({ ahead_by: 1, behind_by: 0, files: [] });
    if (/^\/rules\/branches\/[^/]+$/.test(at)) return paged([]);
    if (/^\/labels\/[^/]+$/.test(at)) return ok({ name: "label" });
    if (/^\/actions\/workflows\/factory-[a-z-]+\.yml\/runs$/.test(at))
      return ok({ total_count: 0, workflow_runs: [] });
    return null;
  }

  function write({ method, path, fields, headers }) {
    const at = path.startsWith(`repos/${repo}`) ? path.slice(`repos/${repo}`.length) : null;
    if (at === null) return null;
    let m;
    if (method === "POST" && (m = /^\/issues\/(\d+)\/comments$/.exec(at)))
      return comment(m[1], fields.body);
    if (method === "PATCH" && (m = /^\/issues\/comments\/(\d+)$/.exec(at))) {
      const found = everyComment().find((c) => String(c.id) === m[1]);
      if (!found) return NOT_FOUND;
      found.body = fields.body;
      return ok(restComment(found));
    }
    if (method === "POST" && (m = /^\/issues\/(\d+)\/labels$/.exec(at))) {
      issueOf(m[1])?.labels.push(fields["labels[]"]);
      return ok([]);
    }
    if (method === "DELETE" && (m = /^\/issues\/(\d+)\/labels\/(.+)$/.exec(at))) {
      const issue = issueOf(m[1]);
      if (issue) issue.labels = issue.labels.filter((l) => l !== decodeURIComponent(m[2]));
      return ok([]);
    }
    if (method === "PATCH" && /^\/(?:issues|pulls)\/\d+$/.test(at)) return ok({});
    if (method === "PUT" && /^\/pulls\/\d+\/update-branch$/.test(at)) return ok({});
    if (method === "POST" && /^\/statuses\/[0-9a-f]{40}$/.test(at)) return ok({});
    if (method === "POST" && at === "/issues") return ok({ number: next++, id: next });
    if (method === "POST" && /^\/issues\/\d+\/(?:sub_issues|dependencies\/blocked_by)$/.test(at))
      return ok({});
    if (
      method === "POST" &&
      /^\/actions\/workflows\/factory-[a-z-]+\.yml\/dispatches$/.test(at) &&
      [branch, `refs/heads/${branch}`].includes(fields.ref)
    ) {
      const version = headers["X-GitHub-Api-Version"];
      if (version === undefined) return ok("");
      if (version !== "2026-03-10") return null;
      const started = run++;
      const url = `https://api.example.invalid/repos/${repo}/actions/runs/${started}`;
      return ok({ workflow_run_id: started, run_url: url, html_url: url });
    }
    return null;
  }

  /** What the state answers to a call's parts, for a suite that changes one answer. */
  const answerTo = (call) =>
    call.path === "graphql" ? graphql(call) : call.method === "GET" ? get(call) : write(call);
  const gh = (args, input) => {
    calls.push(input === undefined ? [...args] : [...args, `<${input}`]);
    const call = parseCall(args, input);
    const given = call && onCall?.(call);
    if (given) return given;
    const answer = call && answerTo(call);
    if (answer) return answer;
    unknown.push(args.join(" "));
    return failed(400, "the stand-in does not know this call");
  };
  return { gh, calls, unknown, issues: known, commentsOf, answer: answerTo };
}

/** The stand-in's state for one of the sweep core's fixtures. */
export function stateOfFixture(fixture) {
  const { read, config } = fixture;
  return {
    issues: read.issues,
    statuses: read.statuses,
    files: config ? { ".github/factory/config.json": JSON.stringify(config) } : {},
    writers: [
      "owner",
      ...new Set([read.writers ?? [], ...read.issues.map((i) => i.writers ?? [])].flat()),
    ],
    control: Array.isArray(read.control?.comments) ? read.control : null,
    releases: read.spend?.comments ?? [],
    parents: { ...read.splitParents, ...read.specParents },
    pulls: Object.fromEntries(
      Object.values(read.gate?.byIssue ?? {})
        .filter((g) => g.pull)
        .map((g) => [
          g.pull.number,
          { draft: g.pull.draft, body: g.pull.body, mergeable: g.pull.mergeable },
        ]),
    ),
    gate: Object.fromEntries(
      Object.values(read.gate?.byIssue ?? {})
        .filter((g) => g.pull)
        .map((g) => [g.pull.number, { files: g.pull.files }]),
    ),
    nowIso: new Date(fixture.now).toISOString().replace(/\.\d+Z$/, "Z"),
    ...(fixture.branch ? { branch: fixture.branch } : {}),
  };
}
