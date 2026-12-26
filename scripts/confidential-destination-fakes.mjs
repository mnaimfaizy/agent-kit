// What the Confidential destination suites share: a fake GitHub REST API that
// answers as GitHub's documentation describes, logs every request, and fails
// on any write but a contents create and an issue create; and the destination
// over it, with the boundary ids the fake holds.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { deliveryPublisher } from "../cli/src/security/audit-delivery.mjs";
import {
  confidentialDestination,
  deliveryParts,
} from "../cli/src/security/confidential-destination.mjs";
import {
  FACTS,
  STOPPED,
  assertCarriesNothing,
  executionOf,
  fakeStore,
  fakeTime,
} from "./audit-delivery-fakes.mjs";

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
  // GitHub gives an empty object, not null, for an account it does not name.
  const user = (u) => (u === null ? {} : { ...u });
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
  { account = api.writer, signed = api.signed, branch, message = "a commit" } = {},
) {
  const files = api.branches.get(branch ?? api.repo.default_branch);
  const held = files.get(path);
  const commit = {
    sha: sha1(`${path}:${(held?.commits.length ?? 0) + 1}:${bytes.toString("base64")}`),
    author: account,
    committer: account,
    email: `${account?.id ?? 0}@users.noreply.github.com`,
    message,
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
    const branch = body?.branch ?? api.repo.default_branch;
    const onBranch = api.branches.get(branch);
    if (onBranch === undefined) return NOT_FOUND;
    if (onBranch.has(target) && body?.sha === undefined)
      return json(422, { message: "Invalid request." });
    // A committer the request names is not the App, so GitHub does not sign the commit.
    commitFile(api, target, Buffer.from(body.content, "base64"), {
      branch,
      message: body.message,
      ...(body.committer === undefined ? {} : { signed: false }),
    });
    return json(201, {
      content: contentJson(api, target, onBranch.get(target)),
      commit: commitJson(api, onBranch.get(target).commits.at(-1)),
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

export const REPO = "/repos/owner/reports";
export const FIND = ["GET /installation/repositories", `GET ${REPO}`];
export const CHECK = [
  ...FIND,
  ...["collaborators", "invitations", "keys", "hooks", "actions/permissions"].map(
    (r) => `GET ${REPO}/${r}`,
  ),
];
export const paths = (api) => api.log.map((l) => l.replace(/\?.*$/, ""));

// What `check()` reads, a change to each that must stop every write, and a read
// of each that fails.
export const CHANGES = {
  "owner id": (api) => (api.repo.owner.id = OTHER),
  "organisation owner": (api) => (api.repo.owner.type = "Organization"),
  visibility: (api) => Object.assign(api.repo, { private: false, visibility: "public" }),
  collaborator: (api) => api.collaborators.push({ id: OTHER, login: "other" }),
  invitation: (api) => api.invitations.push({ id: 1 }),
  "deploy key": (api) => api.keys.push({ id: 1 }),
  webhook: (api) => api.hooks.push({ id: 1 }),
  actions: (api) => (api.actions.enabled = true),
};
export const READS = [
  "/installation/repositories",
  REPO,
  ...["collaborators", "invitations", "keys", "hooks", "actions/permissions"].map(
    (r) => `${REPO}/${r}`,
  ),
];
export const FAILED = { status: 500, headers: {}, body: {} };

/** One delivery of `subject` through `deliveryPublisher` over the module and a fake API. */
export function setup(
  subject = STOPPED,
  { api = fakeApi(), store = fakeStore(), time = fakeTime(), via = api } = {},
) {
  const dest = destinationOver(via);
  // Every create answer, probe answer and error the module gave, and every result.
  const answers = [];
  const probes = [];
  const errors = [];
  const results = [];
  const kept = (fn, into) => async (args) => {
    try {
      const got = await fn(args);
      into?.push(got);
      return got;
    } catch (error) {
      errors.push(error);
      throw error;
    }
  };
  const destination = {
    check: kept(dest.check),
    probe: kept(dest.probe, probes),
    create: kept(dest.create, answers),
  };
  const publisher = deliveryPublisher({ store, destination, ...time });
  const request = {
    execution: executionOf(subject),
    destination: REPO_ID,
    subject,
    facts: FACTS,
    parts: deliveryParts(subject),
  };
  const deliver = async () => {
    const got = await publisher.deliver(request);
    results.push(got);
    return got;
  };
  return { api, store, time, deliver, answers, probes, errors, results, request };
}

// After the first write the fake sees, `fn` answers in place of the honest answer.
export function afterWrite(api, fn) {
  let wrote = false;
  api.behave.request = async (req, real) => {
    if (req.method !== "GET") {
      wrote = true;
      return real();
    }
    return wrote ? fn(req, real) : real();
  };
}

export const at = (path) => (req) => req.path.split("?")[0] === path;
export const statusOf = (store) => store.only().parts.map((p) => `${p.part}:${p.status}`);

/** Asserts that nothing the module or the transitions gave carries text from the subject. */
export function carriesNothing(t) {
  // A probe's `found` word is left out: "none" is also a severity word.
  const records = t.probes.map((p) => p.record);
  assertCarriesNothing([t.answers, records, t.results, [...t.store.data.values()]]);
  for (const error of t.errors) {
    assertCarriesNothing(error.message);
    assert.equal(error.cause, undefined, "no cause");
  }
  t.api.assertOnlyTwoWrites();
}

/** A view of `api` for one call, which a test can hold at a request it names. */
export function controlled(api) {
  const sent = [];
  let pause = null;
  const view = {
    sent,
    // Resolves once the call is held at the first request `when` names; `sent` is
    // what the call sent before it.
    holdAt(when) {
      return new Promise((held) => {
        pause = { when, held };
      });
    },
    resume() {},
    async request(req) {
      if (pause?.when(req, sent)) {
        const { held } = pause;
        pause = null;
        await new Promise((go) => {
          view.resume = go;
          held();
        });
      }
      sent.push(req);
      return api.request(req);
    },
  };
  return view;
}
