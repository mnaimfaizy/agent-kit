// A whole `factory run` through the CLI's `main`, with one task whose security
// audit the real sweep starts, recorded: each call of a program and of the
// Launcher, each line, and each file left under the engine's home. The GitHub,
// git and Launcher are stand-ins; the folder, the clock and every id are fixed.

import { EventEmitter } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { renderClaimComment } from "../cli/src/factory/sweep/markers.mjs";
import { POLICY_PATH } from "../cli/src/security/policy-at.mjs";
import { CLI_VERSION } from "../cli/src/tags.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import { createStandIn } from "./factory-github-stand-in.mjs";

export const RECORDING = new URL("./fixtures/factory/run-whole.json", import.meta.url);
export const NOW = Date.parse("2026-12-03T10:00:00Z");

const REPO = "o/r";
const ID = 515151;
const DEV = "dev-user";
const ISSUE = 7;
const PULL = 12;
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
export const ENV = {
  AGENT_KIT_GITHUB_TOKEN: `github_pat_${"a".repeat(30)}`,
  ANTHROPIC_API_KEY: "sk-ant-made-up",
};

const CLI = fileURLToPath(new URL("../cli", import.meta.url));
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

/** A GitHub with a control issue and one task that is built and through QA. */
/** What GitHub says of the reporting policy on the default branch and at a commit. */
function policyServed(path, text) {
  if (path === `repos/${REPO}/contents/.github/agent-kit`) {
    return ok(
      JSON.stringify([{ name: "reporting-policy.json", type: "file", sha: "c".repeat(40) }]),
    );
  }
  if (path === `repos/${REPO}/git/blobs/${"c".repeat(40)}`) {
    const content = Buffer.from(text).toString("base64");
    return ok(JSON.stringify({ encoding: "base64", content }));
  }
  return undefined;
}

function github(state = {}) {
  const { openClaim, queued } = state;
  const built = {
    engine: "orchestrate",
    claim: "build7",
    stage: "build",
    attempt: 1,
    run: "900",
    expires: iso(NOW - 3_600_000),
    released: "done",
  };
  const pull = {
    number: PULL,
    state: "OPEN",
    branch: `factory/${ISSUE}/attempt-1`,
    head: HEAD,
    base: BASE,
    ci: "SUCCESS",
  };
  const status = (id, context, state, over = {}) => ({
    id,
    context,
    state,
    creator: DEV,
    createdAt: iso(NOW),
    ...over,
  });
  const statuses = [status(1, "factory/qa", "success")];
  const standIn = createStandIn({
    repo: REPO,
    id: ID,
    issues: [
      { number: 1, author: DEV, labels: [], body: "<!-- factory:control -->", comments: [] },
      {
        number: ISSUE,
        labels: ["factory:checking"],
        comments: [
          { id: 1, author: DEV, body: renderClaimComment(built), createdAt: iso(NOW - 7_200_000) },
          // A Claim that a killed engine left open.
          ...(openClaim
            ? [{ id: 2, author: DEV, body: renderClaimComment(openClaim), createdAt: iso(NOW) }]
            : []),
        ],
        pulls: [pull],
      },
      // A second task, for another Stage of the same run.
      ...(queued
        ? [{ number: queued, labels: ["factory:queued", "ready-for-agent"], comments: [] }]
        : []),
    ],
    statuses: { [HEAD]: statuses },
    nowIso: iso(NOW),
    onCall({ method, path, target, fields }) {
      const served = state.policy !== undefined && policyServed(path, state.policy);
      if (served) return served;
      if (/\/contents\/|\/git\/blobs\//.test(target)) {
        return { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
      }
      const of = (ref, sha) => ({ ref, sha, repo: { full_name: REPO } });
      const open = {
        number: PULL,
        state: "open",
        head: of(pull.branch, HEAD),
        base: of("main", BASE),
      };
      if (method === "GET" && path === `repos/${REPO}/pulls/${PULL}`) {
        return ok(JSON.stringify(open));
      }
      if (method === "GET" && path === `repos/${REPO}/pulls`) return ok(JSON.stringify([[open]]));
      if (method === "POST" && path === `repos/${REPO}/statuses/${HEAD}`) {
        const { context, state, description, target_url: targetUrl } = fields;
        statuses.unshift(status(statuses.length + 1, context, state, { description, targetUrl }));
      }
      if (path === `repos/${REPO}/issues/${ISSUE}/assignees`) return ok("{}");
      if (path === `repos/${REPO}/security-advisories`) {
        return fields.summary === undefined
          ? { status: 1, stdout: "", stderr: "gh: invalid (HTTP 422)" }
          : ok(JSON.stringify({ ghsa_id: "GHSA-made-up", html_url: "u" }));
      }
      return undefined;
    },
  });
  const lease = [];
  return (args, input) => {
    const joined = args.join(" ");
    if (joined === "api -i user") return ok(`HTTP/2.0 200 OK\r\n\r\n{"login":"${DEV}"}`);
    if (joined.includes(`collaborators/${DEV}/permission`)) return ok("write\n");
    if (args[1]?.startsWith("user/repos")) {
      return ok(JSON.stringify([[{ full_name: REPO, permissions: { push: true } }]]));
    }
    if (joined.includes("actions/variables?per_page=1")) {
      return ok(JSON.stringify({ total_count: 0, variables: [] }));
    }
    if (joined.includes("actions/variables/AGENT_KIT_FACTORY_ENABLED")) return ok("true\n");
    if (joined.includes("AGENT_KIT_FACTORY_DAILY_TOKENS")) {
      return { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
    }
    if (joined.includes("--jq .default_branch")) return ok("main\n");
    if (joined.includes("--jq {default_branch, id}")) {
      return ok(JSON.stringify({ default_branch: "main", id: ID }));
    }
    if (joined.includes("issues?state=open")) {
      const control = { number: 1, user: { login: DEV }, body: "<!-- factory:control -->" };
      return ok(JSON.stringify([[control]]));
    }
    // What a plan Stage reads of its task before it starts.
    if (joined.includes("issue(number: $number) { labels(first: 50)")) {
      const issue = {
        labels: { nodes: [] },
        subIssues: { totalCount: 0 },
        timelineItems: { nodes: [] },
        parent: null,
      };
      return ok(JSON.stringify({ data: { repository: { issue } } }));
    }
    // The Engine lease's comments, which are the control issue's.
    if (args[1] === "graphql" && args.includes("number=1")) {
      const nodes = lease.map((body, i) => ({
        databaseId: 500 + i,
        author: { login: DEV },
        editor: null,
        body,
        createdAt: iso(NOW),
      }));
      const comments = { pageInfo: { hasNextPage: false, endCursor: null }, nodes };
      return ok(JSON.stringify({ data: { repository: { issue: { comments } } } }));
    }
    const at = args.indexOf("--input");
    const file = at === -1 || args[at + 1] === "-" ? null : args[at + 1];
    const written = file === null ? input : readFileSync(file, "utf8");
    if (file !== null && /issues\/(?:1\/comments|comments\/5\d\d)( |$)/.test(joined)) {
      const { body } = JSON.parse(written);
      const patched = args.find((arg) => /issues\/comments\/5\d\d$/.test(arg));
      if (patched) lease[Number(patched.split("/").at(-1)) - 500] = body;
      else lease.push(body);
      return ok(JSON.stringify({ id: 499 + lease.length, html_url: "u" }));
    }
    const answer = standIn.gh(
      file === null ? args : args.map((arg, i) => (i === at + 1 ? "-" : arg)),
      written,
    );
    for (const number of state.queued ? [ISSUE, state.queued] : [ISSUE]) {
      for (const comment of standIn.commentsOf(number)) comment.author = DEV;
    }
    return answer;
  };
}

/**
 * A runner over the stand-ins for GitHub and git; `note` gets each call. `state.policy` is the
 * text of the reporting policy that git shows, when the repository has one.
 */
export function wholeRunner(note = () => {}, state = {}) {
  const gh = github(state);
  const runner = (cmd, args) => {
    note("run", cmd, ...args);
    if (cmd === "gh") return gh(args);
    if (cmd !== "git") return { status: null, stdout: "", stderr: `${cmd}: ENOENT` };
    if (args.includes("rev-parse")) return ok(`${HEAD}\n`);
    if (state.policy !== undefined) {
      const said = policyRead(args, state.policy);
      if (said !== null) return said;
    }
    if (args.includes("show")) return ok(`made up: ${args.at(-1).split(":")[1]}\n`);
    if (args.includes("diff")) {
      return ok(args.includes("--name-only") ? "src/app.js\n" : "diff --git a/x b/x\n+x\n");
    }
    if (args.includes("config")) return { status: 1, stdout: "", stderr: "" };
    return ok();
  };
  runner.start = async (cmd, args) => {
    note("start", cmd, ...args);
    return { status: 0, aborted: false, stdout: Buffer.alloc(0), stderr: "" };
  };
  return runner;
}

/** What Git says of a repository that holds this reporting policy, or null for another call. */
function policyRead(args, text) {
  if (args.includes("ls-tree")) {
    const path = args.at(-1);
    const entry = path === POLICY_PATH ? "100644 blob policy" : "040000 tree folder";
    return ok(`${entry}\t${path}\0`);
  }
  if (args.includes("cat-file")) return { status: 0, stdout: Buffer.from(text), stderr: "" };
  return null;
}

/** Every file under `home`, by its path there, with its text. */
function filesUnder(home) {
  return readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => [path.slice(home.length + 1), readFileSync(path, "utf8")]);
}

/**
 * One run of `factory run` and everything it did, as `[kind, ...words]`. With
 * `stop` it stays up and gets one SIGINT at its first wait between sweeps.
 * `env` adds to the engine's environment, `state` to what the stand-ins hold, and `accounts`
 * is the engine's seam for the host.
 */
export async function recordWhole(main, { stop = false, env = {}, state, accounts } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "factory-run-whole-")));
  try {
    const cwd = join(home, "clone");
    mkdirSync(cwd);
    const record = [];
    const note = (...entry) => record.push(entry);
    const runner = wholeRunner(note, state);
    const launch = async ({ signal: _, ...opts }) => {
      note("launch", JSON.stringify(opts));
      if (opts.resultPath !== undefined) {
        writeFileSync(opts.resultPath, fixture("pr-clean"));
        writeFileSync(opts.transcriptPath, "transcript\n");
        writeFileSync(opts.usagePath, '{"stopped":null,"tokens":100}\n');
      }
      return 0;
    };
    const signals = new EventEmitter();
    let waits = 0;
    const code = await main(["factory", "run", ...(stop ? [] : ["--once"]), "--repo", REPO], {
      cwd,
      stdout: (line) => note("out", line),
      stderr: (line) => note("err", line),
      runner,
      env: { ...ENV, ...env },
      clock: () => NOW,
      nonce: (issue, attempt) => `claim-${issue}-${attempt}`,
      signals,
      engineHost: {
        host: "alpha",
        home,
        pid: 4242,
        uuid: () => "me",
        alive: () => true,
        platform: "linux",
        launch,
        ...(accounts ? { accounts } : {}),
        sleep: async () => {
          if (stop && waits === 0) signals.emit("SIGINT");
          // A run that no stop ends would sweep without end: end it, and fail.
          if (++waits > 50) {
            signals.emit("SIGINT");
            signals.emit("SIGINT");
          }
        },
      },
    });
    note("exit", String(code));
    for (const [path, text] of filesUnder(home)) note("file", path, text);
    const plain = (text) =>
      String(text)
        .replaceAll(home, "<home>")
        .replaceAll(process.execPath, "<node>")
        .replaceAll(CLI, "<cli>")
        .replace(/(stage|fix-verdict)-[A-Za-z0-9]{6}\b/g, "$1-X")
        .replace(/\/tmp\/[^ "]+/g, "<temp>")
        .replaceAll(CLI_VERSION, "<version>");
    return record.map((entry) => entry.map(plain));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
