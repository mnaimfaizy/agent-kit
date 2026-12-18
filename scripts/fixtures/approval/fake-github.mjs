// A GitHub API in memory for the agent-command suites: the routes the command handler uses,
// each call recorded, and failures a suite can switch on.

const ENGINE = "github-actions[bot]";

export function fakeGithub({
  repo = "o/r",
  comments = [],
  permissions = {},
  roles = {},
  teams = {},
  children = [],
} = {}) {
  const state = {
    calls: [],
    comments: comments.map((c, i) => ({ id: 1000 + i, user: { login: ENGINE }, ...c })),
    issues: children.map((c) => ({ ...c })),
    next: 5000,
    subIssues: new Map(),
    blocked: new Map(),
    failures: new Set(),
  };
  for (const c of state.issues) {
    state.subIssues.set(c.parent, [...(state.subIssues.get(c.parent) ?? []), c.number]);
  }
  const paged = (list, query) => {
    const page = Number(/(?:^|&)page=(\d+)/.exec(query)?.[1] ?? 1);
    return list.slice((page - 1) * 100, page * 100);
  };
  const gh = (args, input) => {
    const method = args[args.indexOf("-X") + 1];
    const full = args[args.indexOf("-X") + 2];
    const [path, query = ""] = full.split("?");
    const body = input ? JSON.parse(input) : null;
    state.calls.push({ method, path, body });
    const base = `repos/${repo}/`;
    let m;
    if (state.failures.has(`${method} ${path}`)) throw new Error(`HTTP 500 from ${method} ${path}`);
    if (method === "GET" && (m = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/.exec(path))) {
      return JSON.stringify(paged(state.comments, query));
    }
    if (method === "POST" && /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(path)) {
      const made = { id: state.next++, user: { login: ENGINE }, body: body.body };
      state.comments.push(made);
      return JSON.stringify(made);
    }
    if ((m = /^repos\/[^/]+\/[^/]+\/collaborators\/([^/]+)\/permission$/.exec(path))) {
      const login = decodeURIComponent(m[1]);
      if (!(login in permissions)) throw new Error("HTTP 404");
      return JSON.stringify({
        permission: permissions[login],
        role_name: roles[login] ?? permissions[login],
      });
    }
    if ((m = /^orgs\/([^/]+)\/teams\/([^/]+)\/memberships\/([^/]+)$/.exec(path))) {
      const members = teams[`${m[1]}/${m[2]}`] ?? [];
      if (!members.includes(decodeURIComponent(m[3]))) throw new Error("HTTP 404");
      return JSON.stringify({ state: "active" });
    }
    if (method === "GET" && path === `${base}issues`)
      return JSON.stringify(paged(state.issues, query));
    if (method === "POST" && path === `${base}issues`) {
      const made = {
        number: state.next++,
        id: state.next++,
        title: body.title,
        body: body.body,
        user: { login: ENGINE },
      };
      state.issues.push(made);
      return JSON.stringify(made);
    }
    if ((m = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/sub_issues$/.exec(path))) {
      const parent = Number(m[1]);
      if (method === "GET") {
        const numbers = state.subIssues.get(parent) ?? [];
        return JSON.stringify(
          paged(
            state.issues.filter((i) => numbers.includes(i.number)),
            query,
          ),
        );
      }
      const child = state.issues.find((i) => i.id === body.sub_issue_id);
      state.subIssues.set(parent, [...(state.subIssues.get(parent) ?? []), child.number]);
      return JSON.stringify({});
    }
    if ((m = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/dependencies\/blocked_by$/.exec(path))) {
      const issue = Number(m[1]);
      if (method === "GET") {
        const numbers = state.blocked.get(issue) ?? [];
        return JSON.stringify(state.issues.filter((i) => numbers.includes(i.number)));
      }
      const blocker = state.issues.find((i) => i.id === body.issue_id);
      state.blocked.set(issue, [...(state.blocked.get(issue) ?? []), blocker.number]);
      return JSON.stringify({});
    }
    throw new Error(`unexpected call ${method} ${full}`);
  };
  return { gh, state, repo };
}
