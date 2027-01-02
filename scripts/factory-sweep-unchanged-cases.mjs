// Every sweep fixture, and two cases beside them, on the three routes under no
// reporting policy and under a private one. Each sweep is one digest of its
// requests and writes in order, its printed lines, its engine calls and its
// exit code, so that a list recorded earlier can be compared with today's.

import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { main } from "../cli/src/cli.mjs";
import { renderSecurityClaimComment } from "../cli/src/factory/sweep/security-hold.mjs";

import { ENGINE_ENV } from "./factory-run-record-fixtures.mjs";
import { githubWith } from "./factory-security-engine-host-fixtures.mjs";
import { FIXTURES, sweepBy } from "./factory-sweep-routes.mjs";
import { policyText, PRIVATE_TEXT } from "./reporting-eligibility-fixtures.mjs";
import { fileAnswer, POLICY_AT } from "./trusted-reads-fixtures.mjs";

export const ROUTES = Object.freeze(["dispatcher", "hand", "engine"]);
const POLICIES = Object.freeze({ absent: undefined, private: PRIVATE_TEXT });
// Not in this recording: a policy that cannot be read shows that one would be seen, and a
// confidential one has its own comparison.
const textOf = (policy) =>
  policy === "unreadable" ? "{" : policy === "confidential" ? policyText() : POLICIES[policy];
const CHECKING = "checking-with-no-checks-starts-qa-and-security.json";

const isPolicyTarget = (target) =>
  /\/contents\/\.github\/agent-kit(?:\?|$)|\/git\/blobs\//.test(target);

const policyOverApi = (policy) => (call) => {
  const target = call.target ?? call.path;
  if (!isPolicyTarget(target)) return undefined;
  return fileAnswer({ main: policy ? { [POLICY_AT]: policy } : {} }, target);
};

const otherClaim = (route) => (fixture) => {
  const engine = route === "engine" ? "workflow" : "orchestrate";
  const [issue] = fixture.read.issues;
  issue.comments.push({
    id: 990001,
    author: route === "engine" ? "github-actions[bot]" : "owner",
    createdAt: fixture.now,
    body: `<!-- factory:claim v=1 engine=${engine} claim=other-1 stage=security attempt=1 run=1 expires=2020-01-01T00:00:00Z -->`,
  });
};

const truncated = () => (fixture) => {
  for (const issue of fixture.read.issues) issue.commentsTruncated = true;
};

/** A live, expired security Claim on another head than the pull request's, its total known. */
const expiredOnAnotherHead = (route) => (fixture) => {
  const engine = route === "engine" ? "orchestrate" : "workflow";
  const [issue] = fixture.read.issues;
  const author = "github-actions[bot]";
  const claim = `engine=${engine} claim=old-1 stage=security attempt=1`;
  issue.comments.push(
    {
      id: 990002,
      author,
      createdAt: "2026-12-02T08:00:00Z",
      body: `<!-- factory:claim v=1 ${claim} run=1 expires=2026-12-02T09:00:00Z -->\n<!-- factory:claim-head v=1 head=${"c3".repeat(20)} -->`,
    },
    {
      id: 990003,
      author,
      createdAt: "2026-12-02T08:30:00Z",
      body: "<!-- factory:release v=1 claim=old-1 stage=security attempt=1 outcome=done tokens=100 -->",
    },
  );
};

export const EXTRA = Object.freeze({
  "an expired security Claim on another head": { name: CHECKING, edit: expiredOnAnotherHead },
  "a security Claim of the other engine in checking": { name: CHECKING, edit: otherClaim },
  "an issue with more than 100 comments": { name: CHECKING, edit: truncated },
});

export const caseNames = () => [...readdirSync(FIXTURES).sort(), ...Object.keys(EXTRA)];

/** An Orchestrate computer that holds no record and runs nothing: nothing of it may be read. */
export const HOST_WITHOUT_RECORDS = Object.freeze({
  read: () => {
    throw new Error("no record is read");
  },
  recorded: () => false,
  running: () => false,
  stateDir: "/made/up",
  get settings() {
    throw new Error("no setting is read");
  },
});

/**
 * `agent-kit factory run --once` over a stand-in, with one security Claim of the engine's in
 * `checking`: the route through `run/command.mjs`, whose host has no record of it.
 */
export async function engineRunOf(policy) {
  const home = mkdtempSync(join(tmpdir(), "unchanged-run-"));
  const temporary = new RegExp(`${tmpdir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[^" ]+`, "g");
  const plain = (value) => JSON.parse(JSON.stringify(value).replaceAll(temporary, "<temp>"));
  const log = [];
  const runner = githubWith(
    renderSecurityClaimComment(
      {
        engine: "orchestrate",
        claim: "s1",
        stage: "security",
        attempt: 1,
        run: "900",
        expires: "2026-12-03T09:00:00Z",
      },
      "a1".repeat(20),
    ),
    {
      contents: (target) =>
        fileAnswer({ main: textOf(policy) ? { [POLICY_AT]: textOf(policy) } : {} }, target),
    },
  );
  const unknown = [];
  const logged = (cmd, args, opts) => {
    // The text that goes in a file of `--input` is part of the request.
    const file = args[args.indexOf("--input") + 1];
    const sent = args.includes("--input") && file !== "-" ? readFileSync(file, "utf8") : null;
    log.push(plain(["request", cmd, args, sent]));
    const answer = runner(cmd, args, opts);
    if (runner.unknown.length > unknown.length) unknown.push(plain(runner.unknown.at(-1)));
    return answer;
  };
  logged.start = async () => ({ status: 0, aborted: false, stdout: Buffer.alloc(0), stderr: "" });
  const files = new Map();
  try {
    const exit = await main(["factory", "run", "--once", "--repo", "o/r"], {
      cwd: process.cwd(),
      stdout: (line) => log.push(plain(["line", line])),
      stderr: (line) => log.push(plain(["error", line])),
      runner: logged,
      env: ENGINE_ENV,
      clock: () => Date.parse("2026-12-03T10:00:00Z"),
      engineHost: {
        host: "alpha",
        home,
        pid: 4242,
        sleep: async () => {},
        uuid: () => "me",
        alive: () => true,
        platform: "linux",
        launch: async () => 1,
        fs: {
          mkdirSync() {},
          writeFileSync: (path, text) => files.set(path, text),
          readFileSync: (path) => files.get(path),
          rmSync: (path) => files.delete(path),
          existsSync: () => false,
          readdirSync: () => [],
          statSync: () => ({ mtimeMs: 0 }),
          chmodSync() {},
        },
      },
    });
    return { log, exit, unknown };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export const ENGINE_RUN = "the local engine through factory run";

/** The read of all comments of an issue, which a confidential start asks for. */
export const ALL_COMMENTS = "comments(first: 100, after";

export const allComments = (comments) => ({
  status: 0,
  stderr: "",
  stdout: JSON.stringify({
    data: {
      repository: {
        issue: {
          comments: {
            pageInfo: { hasNextPage: false },
            nodes: comments.map((c) => ({
              databaseId: c.id,
              author: { login: c.author },
              editor: null,
              body: c.body,
              createdAt: c.createdAt,
            })),
          },
        },
      },
    },
  }),
});

/** The sweep of one case, with everything a digest is made of. */
export function sweepOf(label, route, policy) {
  const { name = label, edit } = EXTRA[label] ?? {};
  const text = textOf(policy);
  const log = [];
  const policyCall = route === "dispatcher" ? undefined : policyOverApi(text);
  let comments = [];
  const got = sweepBy(route, name, {
    policy: text,
    // Only a confidential sweep reads all comments, so only there is that read answered.
    onCall:
      policy === "confidential" && policyCall
        ? (call) =>
            String(call.fields?.query).includes(ALL_COMMENTS)
              ? allComments(comments)
              : policyCall(call)
        : policyCall,
    edit: (fixture) => {
      edit?.(route)(fixture);
      comments = fixture.read.issues[0]?.comments ?? [];
    },
    host: route === "engine" ? HOST_WITHOUT_RECORDS : undefined,
    log: (entry) => log.push(entry),
  });
  return { log, exit: got.exit ?? null, unknown: got.unknown };
}

export const digestOf = (got) =>
  createHash("sha256")
    .update(JSON.stringify([got.log, got.exit, got.unknown]))
    .digest("hex")
    .slice(0, 16);

/** The digests of every case: `{ label: { route: [absent, private] } }`. */
export async function recordAll() {
  const engineRun = [];
  for (const policy of Object.keys(POLICIES)) engineRun.push(digestOf(await engineRunOf(policy)));
  const swept = Object.fromEntries(
    caseNames().map((label) => [
      label,
      Object.fromEntries(
        ROUTES.map((route) => [
          route,
          Object.keys(POLICIES).map((policy) => digestOf(sweepOf(label, route, policy))),
        ]),
      ),
    ]),
  );
  return { ...swept, [ENGINE_RUN]: { run: engineRun } };
}
