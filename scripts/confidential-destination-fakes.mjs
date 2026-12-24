// What the Confidential destination suites share: a fake GitHub REST API that
// answers as GitHub's documentation describes, logs every request, and fails
// on any write but a contents create and an issue create; and the destination
// over it, with the boundary ids the fake holds.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { confidentialDestination } from "../cli/src/security/confidential-destination.mjs";

export const OWNER = 7001;
export const PUBLISHER = 7002;
export const OTHER = 7003;
export const REPO_ID = 9001;
export const API = "https://api.github.com";

const sha1 = (text) => createHash("sha1").update(text).digest("hex");

/** A fake GitHub REST API for one personal, private repository. */
export function fakeApi({ id = REPO_ID, owner = OWNER, publisher = PUBLISHER } = {}) {
  const api = {
    repo: {
      id,
      name: "reports",
      owner: { id: owner, login: "owner", type: "User" },
      private: true,
      visibility: "private",
      default_branch: "main",
    },
    // Names the repository had before a rename: GitHub answers them with a redirect.
    oldNames: [],
    // The installation's other repositories, listed before this one.
    installed: [],
    branches: new Map([["main", new Map()]]),
    issues: [],
    collaborators: [{ id: owner, login: "owner" }],
    invitations: [],
    keys: [],
    hooks: [],
    actions: { enabled: false },
    // The account a contents create is attributed to, and an issue's author.
    writer: { id: publisher, login: "reporting-app[bot]", type: "Bot" },
    signed: true,
    // What GitHub changes in an issue body it stores.
    normalise: (body) => body,
    log: [],
    // Each write that is neither a contents create nor an issue create.
    forbidden: [],
    // Replaced by a test to answer one request its own way; `real` is the honest answer.
    behave: {},
    // Awaited before each request is answered, so a test can interleave calls.
    gate: async () => {},
    fullName: () => `${api.repo.owner.login}/${api.repo.name}`,
    files: () => api.branches.get(api.repo.default_branch),
    async request(req) {
      api.log.push(`${req.method} ${req.path}`);
      await api.gate(req);
      const real = () => answer(api, req);
      return structuredClone(await (api.behave.request ? api.behave.request(req, real) : real()));
    },
    writes: () => api.log.filter((l) => !l.startsWith("GET ")),
    assertOnlyTwoWrites() {
      assert.deepEqual(api.forbidden, [], "only a contents create and an issue create");
    },
  };
  return api;
}

/** The destination over `api`, with the boundary the fake holds. */
export function destinationOver(api, boundary = {}) {
  return confidentialDestination({
    api,
    boundary: { destination: REPO_ID, owner: OWNER, publisher: PUBLISHER, ...boundary },
  });
}

const json = (status, body, headers = {}) => ({ status, headers, body });
const NOT_FOUND = json(404, { message: "Not Found" });

function paged(items, query) {
  const perPage = Number(query.get("per_page") ?? 30);
  const page = Number(query.get("page") ?? 1);
  const slice = items.slice((page - 1) * perPage, page * perPage);
  const headers =
    page * perPage < items.length ? { link: `<${API}/next?page=${page + 1}>; rel="next"` } : {};
  return json(200, slice, headers);
}

function repoJson(api) {
  return { ...structuredClone(api.repo), full_name: api.fullName() };
}

function contentJson(api, path, file) {
  return {
    type: "file",
    path,
    name: path.split("/").at(-1),
    sha: file.sha,
    encoding: "base64",
    content: file.bytes.toString("base64"),
    url: `${API}/repos/${api.fullName()}/contents/${path}?ref=${api.repo.default_branch}`,
  };
}

function commitJson(api, commit) {
  const user = (u) => (u === null ? null : { ...u });
  return {
    sha: commit.sha,
    author: user(commit.author),
    committer: user(commit.committer),
    commit: {
      message: commit.message,
      author: { name: "author", email: commit.email },
      committer: { name: "committer", email: commit.email },
      verification: { verified: commit.signed, reason: commit.signed ? "valid" : "unsigned" },
    },
  };
}

function issueJson(api, issue) {
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body,
    user: issue.user === null ? null : { ...issue.user },
    repository_url: `${API}/repos/${api.fullName()}`,
    ...(issue.pull
      ? { pull_request: { url: `${API}/repos/${api.fullName()}/pulls/${issue.number}` } }
      : {}),
  };
}

/** Adds a commit that writes `bytes` at `path` on `branch`, as `account`. */
export function commitFile(
  api,
  path,
  bytes,
  { account = api.writer, signed = api.signed, branch } = {},
) {
  const files = api.branches.get(branch ?? api.repo.default_branch);
  const held = files.get(path);
  const commit = {
    sha: sha1(`${path}:${(held?.commits.length ?? 0) + 1}:${bytes.toString("base64")}`),
    author: account,
    committer: account,
    email: `${account?.id ?? 0}@users.noreply.github.com`,
    message: "a commit",
    signed,
  };
  files.set(path, {
    bytes,
    sha: sha1(bytes.toString("base64")),
    commits: [...(held?.commits ?? []), commit],
  });
  return commit;
}

/** Adds an issue as GitHub would store it, and gives its number. */
export function addIssue(api, { title, body, user = api.writer, pull = false }) {
  const number = api.issues.length + 1;
  api.issues.push({ number, title, body: body === null ? null : api.normalise(body), user, pull });
  return number;
}

function answer(api, { method, path, body }) {
  const url = new URL(path, API);
  const q = url.searchParams;
  if (method === "GET" && url.pathname === "/installation/repositories") {
    const listed = paged([...api.installed, repoJson(api)], q);
    return {
      ...listed,
      body: { total_count: api.installed.length + 1, repositories: listed.body },
    };
  }
  const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(url.pathname);
  if (m === null) return NOT_FOUND;
  const [, name, rest = ""] = m;
  if (api.oldNames.includes(name)) {
    return json(
      301,
      { message: "Moved Permanently" },
      { location: `${API}/repos/${api.fullName()}${rest}` },
    );
  }
  if (name !== api.fullName()) return NOT_FOUND;
  const files = api.files();
  const contents = /^\/contents\/(.+)$/.exec(rest);
  if (method === "PUT" && contents) {
    const target = contents[1];
    if (files.has(target) && body?.sha === undefined)
      return json(422, { message: "Invalid request." });
    commitFile(api, target, Buffer.from(body.content, "base64"));
    return json(201, {
      content: contentJson(api, target, files.get(target)),
      commit: commitJson(api, files.get(target).commits.at(-1)),
    });
  }
  if (method === "POST" && rest === "/issues") {
    const number = addIssue(api, { title: body.title, body: body.body });
    return json(201, issueJson(api, api.issues.at(-1)), {
      location: `${API}/repos/${name}/issues/${number}`,
    });
  }
  if (method !== "GET") {
    api.forbidden.push(`${method} ${path}`);
    return json(403, { message: "Forbidden" });
  }
  if (rest === "") return json(200, repoJson(api));
  if (contents) {
    const file = files.get(contents[1]);
    return file ? json(200, contentJson(api, contents[1], file)) : NOT_FOUND;
  }
  if (rest === "/commits") {
    const file = files.get(q.get("path"));
    const commits = file ? [...file.commits].reverse().map((c) => commitJson(api, c)) : [];
    return paged(commits, q);
  }
  if (rest === "/issues") {
    if (q.get("state") !== "all" || q.get("sort") !== "created" || q.get("direction") !== "asc") {
      return json(400, { message: "the fake answers only the listing the module sends" });
    }
    return paged(
      api.issues.map((i) => issueJson(api, i)),
      q,
    );
  }
  if (rest === "/collaborators") return paged(api.collaborators, q);
  if (rest === "/invitations") return paged(api.invitations, q);
  if (rest === "/keys") return paged(api.keys, q);
  if (rest === "/hooks") return paged(api.hooks, q);
  if (rest === "/actions/permissions") return json(200, { ...api.actions, allowed_actions: "all" });
  return NOT_FOUND;
}
