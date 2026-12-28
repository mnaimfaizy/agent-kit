// What the Response record suites share: a fake GitHub REST API for one
// Reporting destination, read by an Approved operator account's own login,
// that logs every request and records any write but one comment create; the
// Report issue and Execution entry shapes the CLI writes, rebuilt here so the
// suites run with the skill alone; and recognisable fake values to search for.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

import {
  MARKER_PREFIX,
  MARKER_SUFFIX,
  REPORT_TITLE,
  canonical,
  fenced,
  field,
  normalised,
  recordBody,
  sha256,
} from "../../../skills/security-response/response-records.mjs";

// Recognisable values, searched for in every error and output string.
export const DESTINATION = 918273645;
export const OWNER = 7001;
export const PUBLISHER = 7002;
export const SOURCE = 4242;
export const OTHER = 7003;
export const SECOND = 7004;
export const PLANTED_TEXT = "ZQXPLANTED";
export const ISSUE_BASE = 3133700;
export const COMMENT_BASE = 271828100;
export const delivery = (n) => `c0ffee${String(n).padStart(58, "0")}`;
export const digestOf = (n) => `d1e5e1${String(n).padStart(58, "0")}`;
export const HEAD = "1".repeat(40);
export const FIX = "abcdef0123456789abcdef0123456789abcdef01";
export const FULL = "owner/reports";
export const T0 = Date.UTC(2026, 0, 1);
export const MINUTE = 60_000;

export const settings = (extra = {}) => ({
  destination: DESTINATION,
  owner: OWNER,
  source: SOURCE,
  publisher: PUBLISHER,
  operators: [
    { account: OWNER, from: 0 },
    { account: SECOND, from: 0 },
  ],
  ...extra,
});

export const stamp = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

const FINDING_FIELDS = [
  ["Title", "title"],
  ["Severity", "severity"],
  ["Evidence class", "evidence_class"],
  ["Introduced", "introduced"],
  ["Asset", "asset"],
  ["Location", "location"],
  ["Attack path", "attack_path"],
  ["Evidence", "evidence"],
  ["Preconditions", "preconditions"],
  ["Fix direction", "fix_direction"],
];
const others = (list) =>
  list.flatMap(({ name, value }) => [field("Name", name), field("Value", value)]);

/** A subject in the shape `auditPayload` gives, with `concepts` as its findings. */
export function subjectOf({ concepts, source = SOURCE, mode = "full", head = HEAD, notes = null }) {
  return {
    version: 1,
    envelope: {
      version: 1,
      source: { id: source, repository: "owner/repo" },
      mode,
      head,
      ...(mode === "pr" ? { base: "2".repeat(40) } : {}),
      completion: { state: "completed" },
    },
    report: {
      header: {
        mode,
        scope: "whole repository",
        date: "2026-01-01",
        max_severity: "high",
        finding_count: concepts.length,
        other: [],
      },
      findings: concepts.map((id, i) => ({
        title: `${PLANTED_TEXT} finding ${i + 1}`,
        severity: "high",
        evidence: `${PLANTED_TEXT} evidence`,
        concept_id: { id },
        other: [],
      })),
      notes,
    },
  };
}

// The text `reportText` in the CLI writes for a subject: a suite holds the two equal.
export function reportText(subject) {
  const { envelope, report } = subject;
  const { header } = report;
  const blocks = [
    "## Run",
    field("Source repository id", envelope.source.id),
    field("Mode", envelope.mode),
    field("Head", envelope.head),
    ...(envelope.mode === "pr" ? [field("Base", envelope.base)] : []),
    "## Header",
    field("Mode", header.mode),
    field("Scope", header.scope),
    field("Date", header.date),
    field("Max severity", header.max_severity),
    field("Finding count", header.finding_count),
    ...others(header.other),
  ];
  report.findings.forEach((f, i) => {
    blocks.push(`## Finding ${i + 1}`);
    for (const [label, k] of FINDING_FIELDS) {
      if (Object.hasOwn(f, k)) blocks.push(field(label, f[k]));
    }
    blocks.push(field("Concept id (provisional)", f.concept_id.id), ...others(f.other));
  });
  blocks.push("## Notes", report.notes === null ? "No notes." : fenced(report.notes));
  return blocks.join("\n\n");
}

const deliveryLine = (marker) => `${MARKER_PREFIX}${canonical(marker)}${MARKER_SUFFIX}`;

/** A Report issue's body, as `reportBody` writes it. */
export function reportBodyOf({ delivery: d, digest, subject }) {
  const rest = reportText(subject);
  const content = sha256(normalised(rest));
  return `${deliveryLine({ version: 1, delivery: d, part: "report", digest, content })}\n${rest}`;
}

/** Synthetic Execution facts, as an entry holds them. */
export const FACTS = Object.freeze({
  run: { id: "host-run-7", attempt: 1 },
  harness: "claude-code",
  kit: "1.0.0-beta.25",
  usage: { state: "known", tokens: 1234 },
});

/** The Execution identity of a subject's run, as `executionEntry` takes it. */
export function executionOf({ envelope }) {
  return {
    version: 1,
    source: envelope.source.id,
    mode: envelope.mode,
    head: envelope.head,
    ...(envelope.mode === "pr" ? { base: envelope.base } : {}),
    execution: "run-1",
  };
}

/** An Execution entry's bytes, as `executionEntry` writes them for a report. */
export function entryBytesOf({ delivery: d, digest, subject, result, completion }) {
  const { envelope } = subject;
  const entry = {
    version: 1,
    source: envelope.source.id,
    mode: envelope.mode,
    head: envelope.head,
    ...(envelope.mode === "pr" ? { base: envelope.base } : {}),
    ...structuredClone(FACTS),
    result: result ?? { state: "report-expected" },
    // `null` leaves it out, as an entry with no result and no completion has none.
    ...(completion === null ? {} : { completion: completion ?? envelope.completion }),
  };
  const marker = {
    version: 1,
    delivery: d,
    part: "execution",
    digest,
    content: sha256(canonical(entry)),
  };
  return Buffer.from(canonical({ marker, entry }), "utf8");
}

const user = (id) => (id === null ? null : { id, login: `user-${id}`, type: "User" });

// The default branch's files, with each path's commits kept apart in
// `history` as GitHub keeps them: a path keeps its history after a delete,
// and changing a file, deleting it or writing it back each adds a commit.
class Branch extends Map {
  constructor(history) {
    super();
    this.history = history;
    this.made = 0;
  }

  /** Writes `bytes` at `path` as one commit by `by`, signed unless `signed` is false. */
  set(path, bytes, { by = OWNER, signed = true } = {}) {
    const before = super.get(path);
    if (before !== undefined && before.equals(bytes)) return this;
    super.set(path, bytes);
    return this.commit(path, by, signed);
  }

  delete(path, { by = OWNER } = {}) {
    if (!super.delete(path)) return false;
    this.commit(path, by, true);
    return true;
  }

  commit(path, by, signed) {
    this.made += 1;
    const list = this.history.get(path) ?? [];
    list.unshift({
      sha: this.made.toString(16).padStart(40, "f"),
      author: user(by),
      committer: user(by),
      commit: { verification: { verified: signed, reason: signed ? "valid" : "unsigned" } },
    });
    this.history.set(path, list);
    return this;
  }
}

/** A fake GitHub REST API for one personal, private Reporting destination. */
export function fakeApi({ login = OWNER, pageSize = 2 } = {}) {
  const api = {
    login,
    pageSize,
    userRepos: [
      { id: 1, full_name: "owner/other" },
      { id: DESTINATION, full_name: FULL },
    ],
    repo: {
      id: DESTINATION,
      full_name: FULL,
      owner: { id: OWNER, login: "owner", type: "User" },
      private: true,
      visibility: "private",
    },
    collaborators: [{ id: OWNER }],
    invitations: [],
    keys: [],
    hooks: [],
    actions: { enabled: false },
    issues: [],
    comments: new Map(),
    commits: new Map(),
    // Applied to every issue and comment listing before it is paged.
    order: (list) => list,
    // The time a comment create is stamped with.
    now: T0 + 10_000 * MINUTE,
    nextComment: COMMENT_BASE + 900,
    log: [],
    forbidden: [],
    behave: {},
    async request(req) {
      api.log.push(`${req.method} ${req.path}`);
      const real = () => answer(api, req);
      return structuredClone(await (api.behave.request ? api.behave.request(req, real) : real()));
    },
    writes: () => api.log.filter((l) => !l.startsWith("GET ")),
    assertWrites(n) {
      assert.equal(api.forbidden.length, 0, "only a comment create is ever sent");
      assert.equal(api.writes().length, n, "the number of writes");
    },
  };
  api.files = new Branch(api.commits);
  return api;
}

/** Adds a Report issue, and its Execution entry unless `entry` is false. */
export function addReport(api, options) {
  const {
    n,
    concepts,
    time,
    author = PUBLISHER,
    entry = true,
    completion,
    title = REPORT_TITLE,
    signed = true,
    entryAuthor = PUBLISHER,
    source,
    head,
    state = "open",
  } = options;
  const subject = subjectOf({ concepts, source, head });
  const d = delivery(n);
  const digest = digestOf(n);
  const number = ISSUE_BASE + n;
  const body = Object.hasOwn(options, "body")
    ? options.body
    : reportBodyOf({ delivery: d, digest, subject });
  api.issues.push({
    number,
    title,
    body,
    user: user(author),
    state,
    created_at: stamp(time),
    repository_url: `https://api.github.com/repos/${FULL}`,
  });
  if (entry) {
    api.files.set(
      `executions/${d}.json`,
      options.entryBytes ?? entryBytesOf({ delivery: d, digest, subject, completion }),
      { by: entryAuthor, signed },
    );
  }
  return { number, delivery: d, digest };
}

/** Adds a comment to issue `number`. */
export function addComment(api, number, { id, body, author = OWNER, time, updated }) {
  const list = api.comments.get(number) ?? [];
  list.push({
    id,
    body,
    user: user(author),
    created_at: stamp(time),
    updated_at: stamp(updated ?? time),
    issue_url: `https://api.github.com/repos/${FULL}/issues/${number}`,
  });
  api.comments.set(number, list);
}

/** A record's body for `kind` over `occurrences` of `concept`. */
export const body = (kind, concept, occurrences, values, replaces = null, source = SOURCE) =>
  recordBody({ kind, scope: { source, concept, occurrences }, replaces, values });

export const idOf = (text) => JSON.parse(text.split("\n", 1)[0].slice(24, -4)).id;
export const digestOfText = (text) => createHash("sha256").update(text).digest("hex");

function paged(api, list, params) {
  const page = Number(params.get("page") ?? "1");
  const start = (page - 1) * api.pageSize;
  const more = start + api.pageSize < list.length;
  const headers = more
    ? { link: `<https://api.github.com/next?page=${page + 1}>; rel="next"` }
    : {};
  return { status: 200, headers, body: list.slice(start, start + api.pageSize) };
}

const NOT_FOUND = { status: 404, headers: {}, body: { message: "Not Found" } };

function answer(api, req) {
  const [path, query = ""] = req.path.split("?");
  const params = new URLSearchParams(query);
  const repo = `/repos/${api.repo.full_name}`;
  if (req.method === "POST") {
    const m =
      path.startsWith(`${repo}/issues/`) && /^\/(\d+)\/comments$/.exec(path.slice(repo.length + 7));
    const keys = Object.keys(req.body ?? {});
    if (!m || keys.length !== 1 || keys[0] !== "body") {
      api.forbidden.push(`${req.method} ${req.path}`);
      return { status: 403, headers: {}, body: {} };
    }
    const number = Number(m[1]);
    const id = api.nextComment++;
    addComment(api, number, { id, body: req.body.body, author: api.login, time: api.now });
    return { status: 201, headers: {}, body: api.comments.get(number).at(-1) };
  }
  if (req.method !== "GET") {
    api.forbidden.push(`${req.method} ${req.path}`);
    return { status: 403, headers: {}, body: {} };
  }
  if (path === "/user") return { status: 200, headers: {}, body: user(api.login) };
  if (path === "/user/repos") return paged(api, api.userRepos, params);
  if (path === repo) return { status: 200, headers: {}, body: api.repo };
  const tail = path.slice(repo.length);
  if (!path.startsWith(`${repo}/`)) return NOT_FOUND;
  const lists = {
    "/collaborators": api.collaborators,
    "/invitations": api.invitations,
    "/keys": api.keys,
    "/hooks": api.hooks,
  };
  if (Object.hasOwn(lists, tail)) return paged(api, lists[tail], params);
  if (tail === "/actions/permissions") return { status: 200, headers: {}, body: api.actions };
  if (tail === "/issues") {
    // GitHub lists only open issues unless the query asks for another state.
    const state = params.get("state") ?? "open";
    const listed = api.issues.filter((i) => state === "all" || i.state === state);
    return paged(api, api.order(listed), params);
  }
  const comments = /^\/issues\/(\d+)\/comments$/.exec(tail);
  if (comments)
    return paged(api, api.order([...(api.comments.get(Number(comments[1])) ?? [])]), params);
  const one = /^\/issues\/comments\/(\d+)$/.exec(tail);
  if (one) {
    const found = [...api.comments.values()].flat().find((c) => c.id === Number(one[1]));
    return found ? { status: 200, headers: {}, body: found } : NOT_FOUND;
  }
  if (tail.startsWith("/contents/")) {
    const bytes = api.files.get(tail.slice("/contents/".length));
    if (!bytes) return NOT_FOUND;
    return {
      status: 200,
      headers: {},
      body: {
        type: "file",
        path: tail.slice("/contents/".length),
        encoding: "base64",
        content: bytes.toString("base64"),
        url: `https://api.github.com${path}?ref=main`,
      },
    };
  }
  if (tail === "/commits") {
    return paged(api, api.commits.get(params.get("path")) ?? [], params);
  }
  return NOT_FOUND;
}

/** Every permutation-like order a suite tries: as listed, reversed and interleaved. */
export const ORDERS = [
  (l) => l,
  (l) => [...l].reverse(),
  (l) => [...l.filter((_, i) => i % 2), ...l.filter((_, i) => !(i % 2))],
];

/** Whether two values are equal, compared by digest so a failure prints no value. */
export const same = (a, b) => digestOfText(canonical(a)) === digestOfText(canonical(b));

/** Sources that answer `yes` to every check, with `over` replacing some. */
export const sourcesOf = (over = {}) => ({
  onDefaultBranch: () => "yes",
  tagContains: () => "yes",
  descends: () => "yes",
  pullRequest: () => "yes",
  ...over,
});

/**
 * A destination built step by step: `report(n, concepts, minute)` adds Report
 * issue n; `record(n, kind, concept, occurrences, values, options)` adds a
 * record comment on issue n, occurrences given as `[report, finding]` pairs,
 * and answers its id.
 */
export function scenario(options) {
  const api = fakeApi(options);
  let next = COMMENT_BASE;
  return {
    api,
    report: (n, concepts, minute, extra = {}) =>
      addReport(api, { n, concepts, time: T0 + minute * MINUTE, ...extra }),
    record(n, kind, concept, occurrences, values, extra = {}) {
      const occ = occurrences
        .map(([r, finding]) => ({ delivery: delivery(r), finding }))
        .sort((a, b) =>
          a.delivery < b.delivery ? -1 : a.delivery > b.delivery ? 1 : a.finding - b.finding,
        );
      const text =
        extra.body ?? body(kind, concept, occ, values, extra.replaces ?? null, extra.source);
      const time = T0 + (extra.minute ?? 0) * MINUTE;
      next += 1;
      addComment(api, ISSUE_BASE + n, {
        id: extra.id ?? next,
        body: text,
        author: extra.author ?? OWNER,
        time,
        updated: extra.updated,
      });
      return idOf(text);
    },
  };
}

const EMPTY_STATUSES = [101, 103, 204, 205, 304];

/**
 * A `fetch` over the fake API, for response-source.mjs: each call is logged
 * in `calls`, and anything but a GitHub API URL throws, so no suite can reach
 * a network through it.
 */
export function fetchOver(api, calls = []) {
  return async (url, init = {}) => {
    calls.push({ url, init });
    if (typeof url !== "string" || !url.startsWith("https://api.github.com/")) {
      throw new Error("the fake fetch reaches only the fake GitHub API");
    }
    const { pathname, search } = new URL(url);
    const got = await api.request({
      method: init.method,
      path: `${pathname}${search}`,
      ...(init.body === undefined ? {} : { body: JSON.parse(init.body) }),
    });
    const text =
      got.body === null || EMPTY_STATUSES.includes(got.status) ? null : JSON.stringify(got.body);
    return new Response(text, { status: got.status, headers: got.headers });
  };
}

/** The fake `gh auth token`'s answer: the token and a line feed. */
export const TOKEN = "gho_ZQXPLANTEDTOKEN0123456789";

/**
 * A `spawn` for response-source.mjs: `gh` answers `gh` (a `spawnSync` result,
 * or a function of the call), and `git` runs the real Git in `repo` with
 * nothing of the person's configuration, unless `git(args)` answers first.
 * Any other command throws. Every call is logged in `calls`.
 */
export function fakeSpawn({
  repo,
  gh = { status: 0, stdout: `${TOKEN}\n` },
  git,
  calls = [],
  env,
}) {
  return (command, args, opts = {}) => {
    calls.push({ command, args: [...args], opts });
    if (command === "gh") {
      assert.deepEqual(args, ["auth", "token", "--hostname", "github.com"]);
      return typeof gh === "function" ? gh(args, opts) : gh;
    }
    if (command !== "git") throw new Error("the fake spawn runs only git and the fake gh");
    const stood = git?.(args, opts);
    if (stood !== undefined) return stood;
    return spawnSync("git", args, { ...opts, cwd: repo, env });
  };
}
