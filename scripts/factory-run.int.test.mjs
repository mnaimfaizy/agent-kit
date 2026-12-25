// `agent-kit factory run` through the CLI's `main` (#521), over a fake runner that plays
// GitHub: the token refusal, a live lease refusal naming the host, missing secrets exiting
// with a named cause, the preview line, one `--once` sweep, and the drain on a signal.
// Nothing reaches GitHub, a sandbox, a Launcher or the OS.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { main } from "../cli/src/cli.mjs";
import { renderLease } from "../cli/src/factory/engine/lease.mjs";
import { parseDuration } from "../cli/src/factory/run/command.mjs";
import {
  describeStageGaps,
  stageStartupGaps,
  readSecrets,
  resolveStageHarness,
  stageHarness,
} from "../cli/src/factory/run/secrets.mjs";
import { resolveReviewSettings } from "../cli/src/factory/review/brief.mjs";
import { resolveAuditSettings } from "../cli/src/factory/security/audit.mjs";
import { checkToken } from "../cli/src/factory/run/token.mjs";
import { PAT_PERMISSIONS, patPermissionsSummary } from "../cli/src/factory/setup/command.mjs";
import { STATES } from "../cli/src/factory/sweep/states.mjs";

const NOW = Date.parse("2026-12-03T10:00:00Z");
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const REPOSITORY_ID = 515151;

/** A runner that answers what the engine asks of GitHub, and records every call. */
function fakeGithub({
  oauthScopes = false,
  repos = ["o/r"],
  probe = {},
  control = true,
  controlComments = [],
  variable = "true",
  issues = [],
} = {}) {
  const calls = [];
  const comments = [...controlComments];
  let nextId = 500;
  const posted = new Map();
  const runner = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, env: opts.env });
    if (cmd !== "gh") return { status: null, stdout: "", stderr: `${cmd}: ENOENT` };
    const joined = args.join(" ");
    if (joined === "api -i user") {
      return ok(
        `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n${oauthScopes ? "X-Oauth-Scopes: repo\r\n" : ""}\r\n{"login":"dev-user"}`,
      );
    }
    if (joined.includes("collaborators/dev-user/permission")) return ok("write\n");
    if (args[1]?.startsWith("user/repos"))
      return ok(
        JSON.stringify([
          repos.map((r) =>
            typeof r === "string"
              ? { full_name: r, permissions: { admin: true, push: true, pull: true } }
              : r,
          ),
        ]),
      );
    const varsProbe = joined.match(/repos\/([^/]+\/[^/]+)\/actions\/variables\?per_page=1/);
    if (varsProbe) {
      return probe[varsProbe[1]] ?? ok(JSON.stringify({ total_count: 0, variables: [] }));
    }
    if (joined.includes("issues?state=open")) {
      return ok(
        JSON.stringify([
          control
            ? [{ number: 1, user: { login: "dev-user" }, body: "<!-- factory:control -->" }]
            : [],
        ]),
      );
    }
    if (args[1] === "graphql" && joined.includes("issue(number:")) {
      return ok(
        JSON.stringify({
          data: {
            repository: {
              issue: {
                comments: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: comments.map((c) => ({
                    databaseId: c.id,
                    author: { login: "dev-user" },
                    editor: null,
                    body: c.body,
                    createdAt: "2026-12-03T09:00:00Z",
                  })),
                },
              },
            },
          },
        }),
      );
    }
    if (args[1] === "graphql") {
      const repository = {};
      STATES.forEach((s, i) => {
        repository[`s${i}`] = {
          pageInfo: { hasNextPage: false },
          nodes: issues
            .filter((n) => n.labels.includes(`factory:${s}`))
            .map((n) => ({
              number: n.number,
              title: "t",
              labels: { nodes: n.labels.map((name) => ({ name })) },
              comments: {
                nodes: [
                  ...(n.comments ?? []),
                  ...(posted.get(String(n.number)) ?? []).map((c) => ({
                    databaseId: c.id,
                    author: { login: c.user.login },
                    editor: null,
                    body: c.body,
                    createdAt: c.created_at,
                  })),
                ],
              },
              closedByPullRequestsReferences: { nodes: [] },
            })),
        };
      });
      return ok(JSON.stringify({ data: { repository } }));
    }
    const file = args[args.indexOf("--input") + 1];
    if (args.includes("--input") && file !== "-") {
      const body = JSON.parse(readFileSync(file, "utf8")).body;
      const at = args.find((a) => /issues\/comments\/\d+$/.test(a));
      if (at) {
        const id = Number(at.split("/").at(-1));
        const c = comments.find((x) => x.id === id);
        if (c) c.body = body;
        return ok("{}");
      }
      const id = nextId++;
      comments.push({ id, body });
      return ok(JSON.stringify({ id, html_url: "u" }));
    }
    const issueComments = joined.match(/repos\/o\/r\/issues\/(\d+)\/comments/);
    if (issueComments && args.includes("--paginate")) {
      return ok(JSON.stringify([posted.get(issueComments[1]) ?? []]));
    }
    if (issueComments && args.includes("POST")) {
      const id = nextId++;
      const body = args.find((a) => a.startsWith("body=")).slice(5);
      posted.set(issueComments[1], [
        ...(posted.get(issueComments[1]) ?? []),
        { id, user: { login: "dev-user" }, body, created_at: "2026-12-03T10:00:00Z" },
      ]);
      return ok(JSON.stringify({ id }));
    }
    if (joined.includes("actions/variables/AGENT_KIT_FACTORY_ENABLED")) {
      return variable === null
        ? { status: 1, stdout: "", stderr: "HTTP 404" }
        : ok(`${variable}\n`);
    }
    if (joined.includes("contents/"))
      return { status: 1, stdout: "", stderr: "HTTP 404 Not Found" };
    if (joined.includes("--jq .default_branch")) return ok("main\n");
    if (joined.includes("--jq {default_branch, id}")) {
      return ok(JSON.stringify({ default_branch: "main", id: REPOSITORY_ID }));
    }
    return ok("{}");
  };
  runner.start = async () => ({ status: 0, aborted: false, stdout: Buffer.alloc(0), stderr: "" });
  return { runner, calls, comments };
}

const GOOD_ENV = {
  AGENT_KIT_GITHUB_TOKEN: "github_pat_" + "a".repeat(30),
  ANTHROPIC_API_KEY: "sk-ant-x",
};

async function runCli(argv, { github = fakeGithub(), env = GOOD_ENV, host = {}, signals } = {}) {
  const stdout = [];
  const stderr = [];
  const code = await main(argv, {
    cwd: process.cwd(),
    stdout: (s) => stdout.push(s),
    stderr: (s) => stderr.push(s),
    runner: github.runner,
    env,
    clock: () => NOW,
    ...(signals ? { signals } : {}),
    engineHost: {
      host: "alpha",
      home: "/nowhere",
      pid: 4242,
      sleep: async () => {},
      uuid: () => "me",
      fs: memoryFs(),
      alive: () => true,
      platform: "linux",
      ...host,
    },
  });
  return { code, out: stdout.join("\n"), err: stderr.join("\n"), github };
}

function memoryFs() {
  const files = new Map();
  return {
    files,
    mkdirSync() {},
    writeFileSync(path, body, { flag } = {}) {
      if (flag === "wx" && files.has(path))
        throw Object.assign(new Error("exists"), { code: "EEXIST" });
      files.set(path, body);
    },
    readFileSync: (path) => files.get(path),
    rmSync: (path) => files.delete(path),
    // The runs folder: nothing in it, so the start-up collection has nothing to do.
    existsSync: () => false,
    readdirSync: () => [],
    statSync: () => ({ mtimeMs: 0 }),
    chmodSync() {},
  };
}

const sentTokens = (github) =>
  github.calls
    .filter((c) => c.env?.GH_TOKEN)
    .every((c) => c.env.GH_TOKEN === GOOD_ENV.AGENT_KIT_GITHUB_TOKEN);

test("the startup marks the engine preview", async () => {
  const { out, code } = await runCli(["factory", "run", "--once", "--repo", "o/r"]);
  assert.equal(code, 0);
  assert.match(out, /agent-kit factory run /);
  assert.match(out, /Orchestrate engine \(preview\)/);
  assert.match(out, /as dev-user on alpha/);
});

test("missing secrets exit 2 with a named cause, and nothing is sent to GitHub", async () => {
  const none = await runCli(["factory", "run", "--repo", "o/r"], { env: {} });
  assert.equal(none.code, 2);
  assert.match(none.err, /AGENT_KIT_GITHUB_TOKEN is not set/);
  assert.match(none.err, /never uses gh auth token/);
  assert.equal(none.github.calls.length, 0);
  const noKey = await runCli(["factory", "run", "--repo", "o/r"], {
    env: { AGENT_KIT_GITHUB_TOKEN: GOOD_ENV.AGENT_KIT_GITHUB_TOKEN },
  });
  assert.equal(noKey.code, 2);
  assert.match(noKey.err, /no model credential: set one of/);
  assert.equal(noKey.github.calls.length, 0);
});

test("an op:// token that op cannot read is refused with its cause", () => {
  const runner = (cmd, args) => {
    assert.deepEqual([cmd, ...args], ["op", "read", "--no-newline", "op://Private/GitHub/token"]);
    return { status: 1, stdout: "", stderr: "[ERROR] not signed in" };
  };
  const secrets = readSecrets({
    env: { AGENT_KIT_GITHUB_TOKEN: "op://Private/GitHub/token", ANTHROPIC_API_KEY: "k" },
    runner,
  });
  assert.match(secrets.refused, /1Password reference that op read could not resolve/);
  const read = readSecrets({
    env: { AGENT_KIT_GITHUB_TOKEN: "op://v/i/f", ANTHROPIC_API_KEY: "op://v/i/k" },
    runner: () => ({ status: 0, stdout: "tok123\n", stderr: "" }),
  });
  assert.equal(read.token, "tok123");
  assert.equal(read.modelEnv.ANTHROPIC_API_KEY, "tok123");
});

test("a token that reaches more than this repository is refused", async () => {
  const classic = await runCli(["factory", "run", "--repo", "o/r"], {
    env: { ...GOOD_ENV, AGENT_KIT_GITHUB_TOKEN: "ghp_" + "b".repeat(30) },
  });
  assert.equal(classic.code, 1);
  assert.match(classic.err, /classic token/);
  const scoped = await runCli(["factory", "run", "--repo", "o/r"], {
    github: fakeGithub({ oauthScopes: true }),
  });
  assert.equal(scoped.code, 1);
  assert.match(scoped.err, /classic token \(it carries OAuth scopes\)/);
  const wide = await runCli(["factory", "run", "--repo", "o/r"], {
    github: fakeGithub({ repos: ["o/r", "o/other", "o/third"] }),
  });
  assert.equal(wide.code, 1);
  assert.match(wide.err, /reaches 3 repositories \(also o\/other, o\/third\), not only o\/r/);
  const elsewhere = await runCli(["factory", "run", "--repo", "o/r"], {
    github: fakeGithub({ repos: ["o/other"] }),
  });
  assert.equal(elsewhere.code, 1);
  assert.match(elsewhere.err, /does not reach o\/r|reaches/);
  // Nothing was written: the refusal came before the lease and the sweep.
  assert.ok(!wide.github.calls.some((c) => c.args.includes("--input")));
});

test("checkToken lets an unreadable reach through with a notice", () => {
  const gh = (args) =>
    args[0] === "api" && args[1] === "-i"
      ? ok('HTTP/2 200\r\n\r\n{"login":"me"}')
      : { status: 1, stdout: "", stderr: "HTTP 403" };
  const checked = checkToken({ gh, repo: "o/r", token: "github_pat_x" });
  assert.equal(checked.login, "me");
  assert.match(checked.notice, /reach could not be read/);
});

test("checkToken's refusal names the permissions from the list it is given", () => {
  const gh = (args) =>
    args[0] === "api" && args[1] === "-i"
      ? ok('HTTP/2 200\r\n\r\n{"login":"me"}')
      : ok(JSON.stringify([[]]));
  const more = [...PAT_PERMISSIONS, ["Widgets", "Read and write", "repos/{repo}/widgets"]];
  const base = checkToken({ gh, repo: "o/r", token: "github_pat_x" });
  assert.ok(base.refused.includes(patPermissionsSummary()), base.refused);
  const extra = checkToken({ gh, repo: "o/r", token: "github_pat_x", permissions: more });
  assert.ok(extra.refused.includes(patPermissionsSummary(more)), extra.refused);
  assert.match(extra.refused, /Widgets/);
});

test("checkToken accepts a fine-grained token when listed public repos with admin/push probe 403", () => {
  const denied = (code = 403) => ({
    status: 1,
    stdout: "",
    stderr: `gh: Resource not accessible by personal access token (HTTP ${code})`,
  });
  const gh = (args) => {
    const joined = args.join(" ");
    if (joined === "api -i user") return ok('HTTP/2 200\r\n\r\n{"login":"me"}');
    if (args[1]?.startsWith("user/repos")) {
      return ok(
        JSON.stringify([
          [
            { full_name: "o/r", permissions: { admin: true, push: true, pull: true } },
            { full_name: "o/public-one", permissions: { admin: true, push: true, pull: true } },
            { full_name: "o/public-two", permissions: { admin: false, push: true, pull: true } },
          ],
        ]),
      );
    }
    if (joined === "api repos/o/r/actions/variables?per_page=1") {
      return ok(JSON.stringify({ total_count: 0, variables: [] }));
    }
    if (joined === "api repos/o/public-one/actions/variables?per_page=1") return denied(403);
    if (joined === "api repos/o/public-two/actions/variables?per_page=1") return denied(404);
    throw new Error(`unexpected gh call: ${joined}`);
  };
  const checked = checkToken({ gh, repo: "o/r", token: "github_pat_x" });
  assert.deepEqual(checked, { login: "me" });
});

test("checkToken refuses when another push-capable repo probes 200, counting only reached repos and never probing push: false", () => {
  const probed = [];
  const gh = (args) => {
    const joined = args.join(" ");
    if (joined === "api -i user") return ok('HTTP/2 200\r\n\r\n{"login":"me"}');
    if (args[1]?.startsWith("user/repos")) {
      return ok(
        JSON.stringify([
          [
            { full_name: "o/r", permissions: { admin: true, push: true, pull: true } },
            { full_name: "o/readonly", permissions: { admin: false, push: false, pull: true } },
            {
              full_name: "o/public-unselected",
              permissions: { admin: true, push: true, pull: true },
            },
            { full_name: "o/other", permissions: { admin: false, push: true, pull: true } },
          ],
        ]),
      );
    }
    if (joined.includes("/actions/variables?per_page=1")) {
      probed.push(args[1]);
      if (args[1].startsWith("repos/o/public-unselected/")) {
        return { status: 1, stdout: "", stderr: "gh: Resource not accessible (HTTP 403)" };
      }
      if (args[1].startsWith("repos/o/readonly/")) {
        throw new Error("push: false repo must never be probed");
      }
      return ok(JSON.stringify({ total_count: 0, variables: [] }));
    }
    throw new Error(`unexpected gh call: ${joined}`);
  };
  const checked = checkToken({ gh, repo: "o/r", token: "github_pat_x" });
  assert.match(
    checked.refused,
    /^the token reaches 2 repositories \(also o\/other\), not only o\/r:/,
  );
  assert.doesNotMatch(checked.refused, /public-unselected|readonly/);
  assert.deepEqual(probed, [
    "repos/o/r/actions/variables?per_page=1",
    "repos/o/public-unselected/actions/variables?per_page=1",
    "repos/o/other/actions/variables?per_page=1",
  ]);
});

test("checkToken lets indeterminate probe errors through with a notice naming the repository", () => {
  for (const errResp of [
    { status: 1, stdout: "", stderr: "gh: Bad Gateway (HTTP 502)" },
    { status: 1, stdout: "", stderr: "gh: API rate limit exceeded (HTTP 403)" },
    { status: 1, stdout: "", stderr: "gh: Too Many Requests (HTTP 429)" },
    { status: null, stdout: "", stderr: "dial tcp: connection refused" },
  ]) {
    const gh = (args) => {
      const joined = args.join(" ");
      if (joined === "api -i user") return ok('HTTP/2 200\r\n\r\n{"login":"me"}');
      if (args[1]?.startsWith("user/repos")) {
        return ok(
          JSON.stringify([
            [
              { full_name: "o/r", permissions: { admin: true, push: true, pull: true } },
              { full_name: "o/flaky", permissions: { admin: true, push: true, pull: true } },
            ],
          ]),
        );
      }
      if (args[1] === "repos/o/r/actions/variables?per_page=1") {
        return ok(JSON.stringify({ total_count: 0, variables: [] }));
      }
      if (args[1] === "repos/o/flaky/actions/variables?per_page=1") return errResp;
      throw new Error(`unexpected gh call: ${joined}`);
    };
    const checked = checkToken({ gh, repo: "o/r", token: "github_pat_x" });
    assert.equal(checked.login, "me");
    assert.equal(checked.refused, undefined);
    assert.match(checked.notice, /o\/flaky/);
    assert.match(checked.notice, /make sure it names o\/r alone/);
  }
});

test("checkToken yields a notice when target probe answers 403 or 404 as sole push-capable repo, refuses with other push-capable repos, and refuses when missing from listing", () => {
  for (const code of [403, 404]) {
    const probed = [];
    const soleGh = (args) => {
      const joined = args.join(" ");
      if (joined === "api -i user") return ok('HTTP/2 200\r\n\r\n{"login":"me"}');
      if (args[1]?.startsWith("user/repos")) {
        return ok(
          JSON.stringify([
            [
              { full_name: "o/r", permissions: { admin: true, push: true, pull: true } },
              { full_name: "o/readonly", permissions: { admin: false, push: false, pull: true } },
            ],
          ]),
        );
      }
      if (joined.includes("/actions/variables?per_page=1")) {
        probed.push(args[1]);
        return { status: 1, stdout: "", stderr: `gh: denied (HTTP ${code})` };
      }
      throw new Error(`unexpected gh call: ${joined}`);
    };
    const sole = checkToken({ gh: soleGh, repo: "o/r", token: "github_pat_x" });
    assert.equal(sole.login, "me");
    assert.equal(sole.refused, undefined);
    assert.match(sole.notice, /o\/r/);
    assert.match(sole.notice, /make sure it names o\/r alone/);
    assert.deepEqual(probed, ["repos/o/r/actions/variables?per_page=1"]);

    const multiProbed = [];
    const multiGh = (args) => {
      const joined = args.join(" ");
      if (joined === "api -i user") return ok('HTTP/2 200\r\n\r\n{"login":"me"}');
      if (args[1]?.startsWith("user/repos")) {
        return ok(
          JSON.stringify([
            [
              { full_name: "o/r", permissions: { admin: true, push: true, pull: true } },
              { full_name: "o/other", permissions: { admin: true, push: true, pull: true } },
            ],
          ]),
        );
      }
      if (joined.includes("/actions/variables?per_page=1")) {
        multiProbed.push(args[1]);
        return { status: 1, stdout: "", stderr: `gh: denied (HTTP ${code})` };
      }
      throw new Error(`unexpected gh call: ${joined}`);
    };
    const multi = checkToken({ gh: multiGh, repo: "o/r", token: "github_pat_x" });
    assert.match(multi.refused, /cannot read Variables on o\/r/);
    assert.match(
      multi.refused,
      /other listed push-capable repository \(o\/other\) could not be checked/,
    );
    assert.match(
      multi.refused,
      /give it Variables: Read-only on o\/r, and make sure it names o\/r alone/,
    );
    assert.doesNotMatch(multi.refused, /make a fine-grained token for this one repository/);
    assert.deepEqual(multiProbed, ["repos/o/r/actions/variables?per_page=1"]);
  }
  const missingGh = (args) => {
    const joined = args.join(" ");
    if (joined === "api -i user") return ok('HTTP/2 200\r\n\r\n{"login":"me"}');
    if (args[1]?.startsWith("user/repos")) {
      return ok(
        JSON.stringify([
          [{ full_name: "o/other", permissions: { admin: false, push: false, pull: true } }],
        ]),
      );
    }
    return { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
  };
  const missing = checkToken({ gh: missingGh, repo: "o/r", token: "github_pat_x" });
  assert.match(missing.refused, /^the token does not reach o\/r:/);
});

test("checkToken stops probing early after three reached repos and caps total candidate probes", () => {
  const earlyProbed = [];
  const earlyGh = (args) => {
    const joined = args.join(" ");
    if (joined === "api -i user") return ok('HTTP/2 200\r\n\r\n{"login":"me"}');
    if (args[1]?.startsWith("user/repos")) {
      return ok(
        JSON.stringify([
          ["o/r", "o/a", "o/b", "o/c", "o/d", "o/e"].map((full_name) => ({
            full_name,
            permissions: { admin: true, push: true, pull: true },
          })),
        ]),
      );
    }
    if (joined.includes("/actions/variables?per_page=1")) {
      earlyProbed.push(args[1]);
      return ok(JSON.stringify({ total_count: 0, variables: [] }));
    }
    throw new Error(`unexpected gh call: ${joined}`);
  };
  const early = checkToken({ gh: earlyGh, repo: "o/r", token: "github_pat_x" });
  assert.match(
    early.refused,
    /^the token reaches at least 4 repositories \(also o\/a, o\/b, o\/c, \.\.\.\), not only o\/r:/,
  );
  assert.equal(earlyProbed.length, 4);

  const capProbed = [];
  const manyRepos = [
    { full_name: "o/r", permissions: { admin: true, push: true, pull: true } },
    ...Array.from({ length: 55 }, (_, i) => ({
      full_name: `o/pub-${i + 1}`,
      permissions: { admin: true, push: true, pull: true },
    })),
  ];
  const capGh = (args) => {
    const joined = args.join(" ");
    if (joined === "api -i user") return ok('HTTP/2 200\r\n\r\n{"login":"me"}');
    if (args[1]?.startsWith("user/repos")) return ok(JSON.stringify([manyRepos]));
    if (args[1] === "repos/o/r/actions/variables?per_page=1") {
      capProbed.push(args[1]);
      return ok(JSON.stringify({ total_count: 0, variables: [] }));
    }
    if (joined.includes("/actions/variables?per_page=1")) {
      capProbed.push(args[1]);
      return { status: 1, stdout: "", stderr: "gh: Resource not accessible (HTTP 403)" };
    }
    throw new Error(`unexpected gh call: ${joined}`);
  };
  const capped = checkToken({ gh: capGh, repo: "o/r", token: "github_pat_x" });
  assert.equal(capped.login, "me");
  assert.equal(capped.refused, undefined);
  assert.match(capped.notice, /could not be read/);
  assert.match(capped.notice, /50 of 55/);
  assert.match(capped.notice, /make sure it names o\/r alone/);
  assert.equal(capProbed.length, 51);
});

test("factory run accepts a fine-grained token whose listed public repos probe 403", async () => {
  const { out, code } = await runCli(["factory", "run", "--once", "--repo", "o/r"], {
    github: fakeGithub({
      repos: ["o/r", "o/public"],
      probe: { "o/public": { status: 1, stdout: "", stderr: "gh: forbidden (HTTP 403)" } },
    }),
  });
  assert.equal(code, 0);
  assert.doesNotMatch(out, /notice:.*reach/);
});

test("a live Engine lease refuses a second engine and names the host that holds it", async () => {
  const lease = renderLease({ id: "other", host: "beta-box", expires: "2026-12-03T10:03:00Z" });
  const github = fakeGithub({ controlComments: [{ id: 9, body: lease }] });
  const refused = await runCli(["factory", "run", "--repo", "o/r"], { github });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /a live Engine lease is held by beta-box until 2026-12-03T10:03:00Z/);
  // No sweep ran: only reads, and the lease comment is untouched.
  assert.ok(!github.calls.some((c) => c.args.includes("--input")));
  // The same lease, expired: the engine starts.
  const old = renderLease({ id: "other", host: "beta-box", expires: "2026-12-03T09:59:00Z" });
  const taken = await runCli(["factory", "run", "--once", "--repo", "o/r"], {
    github: fakeGithub({ controlComments: [{ id: 9, body: old }] }),
  });
  assert.equal(taken.code, 0);
});

test("a live local lockfile refuses a second engine on this machine, naming the host", async () => {
  const fs = memoryFs();
  const first = await runCli(["factory", "run", "--once", "--repo", "o/r"], { host: { fs } });
  assert.equal(first.code, 0);
  // Left behind by a process that is still alive: a different engine in the same state dir.
  fs.writeFileSync(
    "/nowhere/.agent-kit/factory/o/r/engine.lock",
    JSON.stringify({ pid: 99, host: "gamma" }),
  );
  const second = await runCli(["factory", "run", "--once", "--repo", "o/r"], { host: { fs } });
  assert.equal(second.code, 1);
  assert.match(second.err, /another engine runs o\/r on gamma \(process 99\)/);
});

test("a repository with no control issue is told to run factory setup", async () => {
  const github = fakeGithub({ control: false });
  const { code, err } = await runCli(["factory", "run", "--repo", "o/r"], { github });
  assert.equal(code, 1);
  assert.match(err, /no Factory control issue: run agent-kit factory setup first/);
});

test("the PAT reaches gh in the environment of each call and never in an argument", async () => {
  const { github } = await runCli(["factory", "run", "--once", "--repo", "o/r"]);
  assert.ok(github.calls.length > 3);
  assert.ok(sentTokens(github));
  assert.ok(
    github.calls.every((c) => !c.args.some((a) => a.includes(GOOD_ENV.AGENT_KIT_GITHUB_TOKEN))),
  );
  assert.ok(github.calls.every((c) => !c.args.some((a) => a.includes("sk-ant-x"))));
});

test("--once sweeps with the Kill switch and starts the plan Stage of a queued task as the PAT's user", async () => {
  const github = fakeGithub({
    issues: [{ number: 7, labels: ["factory:queued", "ready-for-agent"] }],
  });
  const { code, out } = await runCli(["factory", "run", "--once", "--repo", "o/r"], {
    github,
    host: { launch: async () => 1 },
  });
  assert.equal(code, 0);
  assert.match(out, /done: claim #7 plan attempt 1/);
  // The Claim is the engine's own, and the user is assigned.
  const claim = github.calls.find(
    (c) => c.args.join(" ").includes("issues/7/comments") && c.args.includes("-f"),
  );
  assert.match(
    claim.args.find((a) => a.startsWith("body=")),
    /engine=orchestrate/,
  );
  assert.ok(github.calls.some((c) => c.args.join(" ").includes("issues/7/assignees")));
});

test("the Kill switch off drains: nothing is claimed", async () => {
  const github = fakeGithub({
    variable: "false",
    issues: [{ number: 7, labels: ["factory:queued", "ready-for-agent"] }],
  });
  const { code, out } = await runCli(["factory", "run", "--once", "--repo", "o/r"], { github });
  assert.equal(code, 0);
  assert.match(out, /AGENT_KIT_FACTORY_ENABLED is not exactly `true`/);
  assert.ok(!github.calls.some((c) => c.args.join(" ").includes("issues/7/comments")));
});

test("the first signal drains and exits 0; the second stops at once with 130", async () => {
  const handlers = new Map();
  const signals = {
    on: (name, fn) => handlers.set(name, fn),
    off: (name) => handlers.delete(name),
  };
  // The loop naps; the test sends the signal while it does (once: the drain's lease
  // keep-alive naps too).
  let sent = false;
  const first = await runCli(["factory", "run", "--repo", "o/r"], {
    signals,
    host: {
      sleep: async (ms, signal) => {
        if (ms === 60_000 && !sent) {
          sent = true;
          handlers.get("SIGINT")();
        } else if (ms !== 60_000)
          await new Promise((resolve) => signal?.addEventListener("abort", resolve));
      },
    },
  });
  assert.equal(first.code, 0);
  assert.match(first.out, /draining: no new Claims/);
  assert.match(first.out, /factory run: stopped/);
  const second = await runCli(["factory", "run", "--repo", "o/r"], {
    signals,
    host: {
      sleep: async () => {
        handlers.get("SIGINT")();
        handlers.get("SIGINT")();
      },
    },
  });
  assert.equal(second.code, 130);
  assert.match(second.out, /stopping at once/);
  // The lease was let go both times.
  assert.equal(handlers.size, 0);
});

test("the poll interval is at least 30 seconds, and a duration must parse", async () => {
  const fast = await runCli(["factory", "run", "--repo", "o/r", "--poll", "10s"]);
  assert.equal(fast.code, 2);
  assert.match(fast.err, /at least 30 seconds/);
  const bad = await runCli(["factory", "run", "--repo", "o/r", "--drain", "soon"]);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /--drain is a duration/);
  assert.equal(parseDuration("90s"), 90_000);
  assert.equal(parseDuration("10m"), 600_000);
  assert.equal(parseDuration("2h"), 7_200_000);
  assert.equal(parseDuration("45"), 45_000);
  assert.equal(parseDuration("x"), null);
});

test("run takes its own flags only, and the other subcommands refuse them", async () => {
  const dry = await runCli(["factory", "run", "--dry-run"]);
  assert.equal(dry.code, 2);
  assert.match(dry.err, /factory run does not take --dry-run/);
  const sweep = await runCli(["factory", "sweep", "--once"]);
  assert.equal(sweep.code, 2);
  assert.match(sweep.err, /factory sweep does not take --once/);
});

test("the runner `factory run` gets may run the engine's tools and nothing else", async () => {
  const { allowedCommands } = await import("../cli/src/exec.mjs");
  const list = allowedCommands("factory-run");
  for (const cmd of ["git", "gh", "op", "docker", "caffeinate", "systemd-inhibit"]) {
    assert.ok(list.includes(cmd), cmd);
  }
  assert.ok(!list.includes("sh") && !list.includes("bash"));
  assert.deepEqual(allowedCommands("doctor"), ["git", "gh"]);
});

test("`factory run` may run its own node binary (process.execPath), never a bare `node`", async () => {
  const { allowedCommands, runnerFor, RUNTIME_CLIS, SECRET_MANAGER_CLIS } =
    await import("../cli/src/exec.mjs");
  const list = allowedCommands("factory-run");
  assert.ok(list.includes(process.execPath));
  assert.ok(!list.includes("node"));
  assert.throws(() => runnerFor("factory-run")("node", ["-e", "0"]), /refusing to run node/);
  // Other subcommands' lists are unchanged.
  assert.deepEqual(allowedCommands("init"), ["git", "gh"]);
  assert.deepEqual(allowedCommands("upgrade"), ["git", "gh"]);
  assert.deepEqual(allowedCommands("doctor"), ["git", "gh"]);
  assert.deepEqual(allowedCommands("deep-scan"), ["git", ...RUNTIME_CLIS, ...SECRET_MANAGER_CLIS]);
  for (const name of ["init", "upgrade", "doctor", "deep-scan"]) {
    assert.ok(!allowedCommands(name).includes(process.execPath), name);
  }
});

test("a Ctrl-C while the engine starts up still drains: no sweep, the lease let go, the lock removed", async () => {
  const handlers = new Map();
  const signals = {
    on: (name, fn) => handlers.set(name, fn),
    off: (name) => handlers.delete(name),
  };
  const github = fakeGithub();
  const inner = github.runner;
  let fired = false;
  github.runner = Object.assign(
    (cmd, args, opts) => {
      if (!fired && args.join(" ") === "api -i user") {
        fired = true;
        handlers.get("SIGINT")();
      }
      return inner(cmd, args, opts);
    },
    { start: inner.start },
  );
  const fs = memoryFs();
  const { code, out } = await runCli(["factory", "run", "--repo", "o/r"], {
    github,
    signals,
    host: { fs },
  });
  assert.equal(code, 0);
  assert.match(out, /draining/);
  assert.doesNotMatch(out, /factory sweep:/);
  assert.match(github.comments[0].body, /released=1/);
  assert.equal(fs.files.size, 0);
});

test("--once waits for its Stages, and a Ctrl-C meanwhile drains them: the cut Stage's Claim is released stopped", async () => {
  const handlers = new Map();
  const signals = {
    on: (name, fn) => handlers.set(name, fn),
    off: (name) => handlers.delete(name),
  };
  const github = fakeGithub({
    issues: [{ number: 7, labels: ["factory:queued", "ready-for-agent"] }],
  });
  // The Stage never finishes on its own: it ends when its run is cancelled.
  const plan = ({ signal }) =>
    new Promise((resolve) => {
      setImmediate(() => handlers.get("SIGINT")());
      signal.addEventListener("abort", () => resolve({ outcome: "cancelled" }));
    });
  const { code, out } = await runCli(["factory", "run", "--once", "--repo", "o/r"], {
    github,
    signals,
    host: { pipelines: { plan } },
  });
  assert.equal(code, 0);
  assert.match(out, /draining/);
  assert.match(out, /drain: released plan Claim .* on #7 \(stopped\)/);
});

// --- #523: Run Records and `--upload-raw`

const RAW_ENV = {
  ...GOOD_ENV,
  AGENT_KIT_RAW_SINK_ENDPOINT: "https://s3.example.test",
  AGENT_KIT_RAW_SINK_BUCKET: "raw-bucket",
  AGENT_KIT_RAW_SINK_REGION: "us-east-1",
  ORCHESTRATE_S3_ACCESS_KEY_ID: "AKIAFAKEKEYID",
  ORCHESTRATE_S3_SECRET_ACCESS_KEY: "fakeSecretAccessKey",
};

test("--upload-raw without its settings refuses the start with exit 2, naming what is missing", async () => {
  const { code, err, github } = await runCli(["factory", "run", "--repo", "o/r", "--upload-raw"]);
  assert.equal(code, 2);
  assert.match(err, /--upload-raw needs AGENT_KIT_RAW_SINK_ENDPOINT/);
  assert.match(err, /ORCHESTRATE_S3_SECRET_ACCESS_KEY/);
  assert.equal(github.calls.length, 0);
});

test("the startup line says whether raw upload is on, and no request reaches the bucket either way", async () => {
  const sent = [];
  const fetch = async (url) => {
    sent.push(String(url));
    return new Response("{}", { status: 404 });
  };
  const on = await runCli(["factory", "run", "--once", "--repo", "o/r", "--upload-raw"], {
    env: RAW_ENV,
    host: { fetch },
  });
  assert.equal(on.code, 0);
  assert.match(on.out, /raw upload on/);
  const off = await runCli(["factory", "run", "--once", "--repo", "o/r"], {
    env: RAW_ENV,
    host: { fetch },
  });
  assert.equal(off.code, 0);
  assert.match(off.out, /raw upload off/);
  assert.match(off.out, /notice: no Run Record will be kept: AGENT_KIT_RECORDS_SINK is not set/);
  assert.deepEqual(sent, [], "nothing ran, so nothing was sent");
  assert.ok(!`${on.out}${on.err}${off.out}${off.err}`.includes("fakeSecretAccessKey"));
});

test("the other subcommands refuse --upload-raw", async () => {
  const sweep = await runCli(["factory", "sweep", "--upload-raw"]);
  assert.equal(sweep.code, 2);
  assert.match(sweep.err, /factory sweep does not take --upload-raw/);
});

test("a Stage the engine runs leaves its own Run Record in the Sink and its folder under the home directory", async () => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } = await import("node:fs");
  const nodeFs = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "d523home-"));
  try {
    const written = [];
    const headers = [];
    const fetch = async (url, init = {}) => {
      headers.push(init.headers?.authorization);
      const u = new URL(url);
      if (u.pathname === "/repos/o/sink") return Response.json({ private: true });
      if ((init.method ?? "GET") === "GET") return new Response("{}", { status: 404 });
      written.push([
        decodeURIComponent(u.pathname),
        JSON.parse(Buffer.from(JSON.parse(init.body).content, "base64").toString()),
      ]);
      return Response.json({}, { status: 201 });
    };
    const github = fakeGithub({
      issues: [{ number: 7, labels: ["factory:queued", "ready-for-agent"] }],
    });
    const { code, err, out } = await runCli(["factory", "run", "--once", "--repo", "o/r"], {
      github,
      env: {
        ...GOOD_ENV,
        AGENT_KIT_RECORDS_SINK: "o/sink",
        AGENT_KIT_RECORDS_TOKEN: "ghp_SINKSECRET",
      },
      host: {
        home,
        fs: nodeFs,
        fetch,
        nonce: undefined,
        pipelines: {
          plan: async (ctx) => {
            const dir = ctx.runDir(ctx.claim);
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, "session.log"), "transcript");
            writeFileSync(join(dir, "usage.json"), '{"tokens":321,"stopped":null}');
            ctx.trace.launcherCode = 0;
            return { outcome: "done" };
          },
        },
      },
    });
    assert.equal(code, 0, err);
    assert.equal(written.length, 1);
    const [path, record] = written[0];
    assert.match(
      path,
      /^\/repos\/o\/sink\/contents\/records\/github\.com\/o\/r\/dev-user\/orc-7-1-[0-9a-f]{8}\.json$/,
    );
    assert.equal(record.run.engine, "orchestrate");
    assert.equal(record.run.stage, "plan");
    assert.equal(record.run.task, 7);
    assert.equal(record.run.tokens, 321);
    assert.equal(record.run.exit, "completed");
    assert.equal(record.run.raw_upload, false);
    const runId = record.run.id;
    assert.ok(
      existsSync(join(home, ".agent-kit", "factory", "o", "r", "runs", runId, "session.log")),
    );
    assert.ok(headers.every((h) => h === undefined || h === "Bearer ghp_SINKSECRET"));
    assert.ok(!`${out}${err}`.includes("SINKSECRET"), "the token is in no log line");
    assert.ok(
      !github.calls.some((c) => JSON.stringify(c).includes("SINKSECRET")),
      "and in no gh call: it is not the PAT",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// Trusted reads (#639): the default branch's remote head, fetched once per Stage run.
const PROMPT_PATHS = [
  ".github/agent-pipeline/planner-prompt.md",
  ".github/agent-factory/planner-header-prompt.md",
];

/** A fake git: HEAD holds "checkout" content, the fetched default branch holds "remote" content. */
function withFakeGit(
  github,
  { fetch = ok(), missing = [], branch = "trunk", repositoryId = REPOSITORY_ID } = {},
) {
  const gitCalls = Object.assign([], { repositoryReads: [] });
  const inner = github.runner;
  const runner = Object.assign(
    (cmd, args, opts = {}) => {
      if (cmd !== "git") {
        if (/^api repos\/[^/]+\/[^/]+$/.test(args.slice(0, 2).join(" "))) {
          gitCalls.repositoryReads.push(args);
        }
        if (args.join(" ").includes("--jq .default_branch")) return ok(`${branch}\n`);
        if (args.join(" ").includes("--jq {default_branch, id}")) {
          return ok(JSON.stringify({ default_branch: branch, id: repositoryId }));
        }
        return inner(cmd, args, opts);
      }
      gitCalls.push({ args, env: opts.env });
      if (args[0] === "fetch") return fetch;
      if (args[0] === "rev-parse") return ok("abc123\n");
      if (args[0] === "show") {
        const [rev, path] = args[1].split(":");
        if (rev === "HEAD") return ok(`CHECKOUT(${path})`);
        if (rev === "abc123" && !missing.includes(path)) return ok(`REMOTE(${path})`);
      }
      return { status: 128, stdout: "", stderr: "fatal: bad object" };
    },
    { start: inner.start },
  );
  github.runner = runner;
  return gitCalls;
}

const queuedPlan = () =>
  fakeGithub({ issues: [{ number: 7, labels: ["factory:queued", "ready-for-agent"] }] });

/** One `--once` sweep of a queued plan task over the real file system, in a temp home. */
async function runPlanOnce(github) {
  const nodeFs = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = nodeFs.mkdtempSync(join(tmpdir(), "d639home-"));
  const launched = [];
  try {
    const result = await runCli(["factory", "run", "--once", "--repo", "o/r"], {
      github,
      host: {
        home,
        fs: nodeFs,
        launch: async (job) => {
          launched.push({ job, brief: nodeFs.readFileSync(job.briefPath, "utf8") });
          return 1;
        },
      },
    });
    return { ...result, launched };
  } finally {
    nodeFs.rmSync(home, { recursive: true, force: true });
  }
}

test("the plan brief carries the default branch's content, not the checkout's", async () => {
  const github = queuedPlan();
  const gitCalls = withFakeGit(github);
  const { code, launched } = await runPlanOnce(github);
  assert.equal(code, 0);
  assert.equal(launched.length, 1);
  const { brief } = launched[0];
  for (const path of PROMPT_PATHS) assert.ok(brief.includes(`REMOTE(${path})`));
  assert.doesNotMatch(brief, /CHECKOUT/);
  // The fetch names the tracker's default branch, once, and every read uses the fetched commit.
  const fetches = gitCalls.filter((c) => c.args[0] === "fetch");
  assert.equal(fetches.length, 1);
  assert.ok(fetches[0].args.includes("refs/heads/trunk"));
  // The repository is the tracker's, by URL: never the checkout's `origin`.
  assert.ok(fetches[0].args.includes("https://github.com/o/r.git"));
  assert.ok(!fetches[0].args.includes("origin"));
  assert.ok(fetches[0].args.includes("--refmap="));
  const shows = gitCalls.filter((c) => c.args[0] === "show");
  assert.equal(shows.length, 2);
  assert.ok(shows.every((c) => c.args[1].startsWith("abc123:")));
  // The token reaches the fetch in the environment only, never in an argument or git config.
  assert.ok(fetches[0].env.GIT_CONFIG_VALUE_0.includes("AUTHORIZATION"));
  assert.ok(!gitCalls.some((c) => c.args.some((a) => a.includes(GOOD_ENV.AGENT_KIT_GITHUB_TOKEN))));
  assert.ok(!gitCalls.some((c) => c.args[0] === "config"));
  // Nothing the change runs modifies the checkout.
  const verbs = gitCalls.map((c) => c.args[0]);
  for (const verb of ["checkout", "switch", "reset", "stash", "merge", "pull", "clean"])
    assert.ok(!verbs.includes(verb), `no git ${verb}`);
});

test("a failing fetch stops the plan Stage before the Launcher, naming the default branch", async () => {
  const github = queuedPlan();
  withFakeGit(github, {
    fetch: { status: 128, stdout: "", stderr: "fatal: unable to access remote" },
  });
  const { out, launched } = await runPlanOnce(github);
  assert.equal(launched.length, 0);
  assert.match(out, /could not fetch the default branch trunk: fatal: unable to access remote/);
});

test("a trusted path missing on the default branch stops the Stage, not blaming the checkout", async () => {
  const github = queuedPlan();
  withFakeGit(github, { missing: [PROMPT_PATHS[1]] });
  const { out, launched } = await runPlanOnce(github);
  assert.equal(launched.length, 0);
  assert.match(out, /planner-header-prompt\.md is not on the default branch \(trunk\)/);
  assert.doesNotMatch(out, /checked-out commit/);
});

test("a Stage's context gives the fetched default branch commit and the security audit's settings (#649)", async () => {
  const github = queuedPlan();
  const gitCalls = withFakeGit(github);
  const seen = [];
  const { code } = await runCli(["factory", "run", "--once", "--repo", "o/r"], {
    github,
    env: {
      ...GOOD_ENV,
      AGENT_KIT_SECURITY_AUDIT_HARNESS: "codex",
      AGENT_KIT_FACTORY_SECURITY_HARNESS: "codex",
      OPENAI_API_KEY: "sk-openai-x",
      AGENT_KIT_SECURITY_AUDIT_MODEL: "m-audit",
      AGENT_KIT_SECURITY_AUDIT_EFFORT: "high",
      GH_TOKEN: "must-not-pass",
    },
    host: {
      pipelines: {
        plan: async (ctx) => (
          seen.push({
            commit: ctx.trustedCommit(),
            again: ctx.trustedCommit(),
            repositoryId: ctx.repositoryId(),
            env: ctx.env,
          }),
          { outcome: "done" }
        ),
      },
    },
  });
  assert.equal(code, 0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].commit, "abc123");
  assert.equal(seen[0].again, "abc123");
  assert.equal(seen[0].repositoryId, REPOSITORY_ID);
  // The context's one `repos/{repo}` read gives the branch and the id; the other readers of the
  // default branch keep their own read.
  assert.deepEqual(gitCalls.repositoryReads.map((args) => args.slice(2)).sort(), [
    ["--jq", ".default_branch"],
    ["--jq", "{default_branch, id}"],
  ]);
  // One fetch for both calls, and the same commit `readTrusted` would read.
  assert.equal(gitCalls.filter((c) => c.args[0] === "fetch").length, 1);
  assert.equal(seen[0].env.AGENT_KIT_SECURITY_AUDIT_HARNESS, "codex");
  assert.equal(seen[0].env.AGENT_KIT_FACTORY_SECURITY_HARNESS, "codex");
  assert.equal(seen[0].env.AGENT_KIT_SECURITY_AUDIT_MODEL, "m-audit");
  assert.equal(seen[0].env.AGENT_KIT_SECURITY_AUDIT_EFFORT, "high");
  // The environment the Stages and the Launcher get holds no GitHub token.
  assert.ok(!JSON.stringify(seen[0].env).includes(GOOD_ENV.AGENT_KIT_GITHUB_TOKEN));
  assert.ok(!("GH_TOKEN" in seen[0].env));
});

// ── Each Stage's model key is checked before the first Claim (#681) ─────────────────────────

const KEY_VALUE = GOOD_ENV.ANTHROPIC_API_KEY;

test("started with only a Claude key and AGENT_KIT_REVIEW_HARNESS=codex, the engine names the review Stage and OPENAI_API_KEY before any Claim", async () => {
  const { code, err, out, github } = await runCli(["factory", "run", "--repo", "o/r"], {
    env: { ...GOOD_ENV, AGENT_KIT_REVIEW_HARNESS: "codex" },
  });
  assert.equal(code, 2);
  assert.match(err, /factory run: refused: the review Stage runs on codex/);
  assert.match(err, /AGENT_KIT_REVIEW_HARNESS is codex/);
  assert.match(err, /OPENAI_API_KEY/);
  // Only the review Stage: plan, build and security stay on claude-code, whose key is set.
  assert.doesNotMatch(err, /plan Stage|build Stage|security Stage/);
  // Before the token check, the lock, the lease and every Claim: GitHub was never called.
  assert.equal(github.calls.length, 0);
  // The log names variables, never a value.
  for (const secret of [KEY_VALUE, GOOD_ENV.AGENT_KIT_GITHUB_TOKEN]) {
    assert.ok(!err.includes(secret) && !out.includes(secret), "a credential value was printed");
  }
});

test("every Stage with a missing key is named in one refusal, with where its harness came from", async () => {
  const { code, err } = await runCli(["factory", "run", "--repo", "o/r"], {
    env: {
      ...GOOD_ENV,
      AGENT_KIT_HARNESS: "codex",
      AGENT_KIT_BUILD_HARNESS: "gemini",
      AGENT_KIT_FACTORY_SECURITY_HARNESS: "codex",
    },
  });
  assert.equal(code, 2);
  assert.match(err, /the plan Stage runs on codex \(AGENT_KIT_HARNESS is codex\)/);
  assert.match(
    err,
    /the build Stage runs on gemini \(AGENT_KIT_BUILD_HARNESS is gemini\).*GEMINI_API_KEY/,
  );
  assert.match(err, /the review Stage runs on codex \(AGENT_KIT_HARNESS is codex\)/);
  assert.match(
    err,
    /the security Stage runs on codex \(AGENT_KIT_FACTORY_SECURITY_HARNESS is codex\)/,
  );
});

test("the security Stage's harness is AGENT_KIT_FACTORY_SECURITY_HARNESS alone", async () => {
  // The shared variables do not move it: it stays on claude-code, whose key is set.
  const shared = await runCli(["factory", "run", "--once", "--repo", "o/r"], {
    env: {
      ...GOOD_ENV,
      AGENT_KIT_SECURITY_AUDIT_HARNESS: "codex",
      AGENT_KIT_HARNESS: "claude-code",
    },
  });
  assert.equal(shared.code, 0, shared.err);
  const own = await runCli(["factory", "run", "--repo", "o/r"], {
    env: { ...GOOD_ENV, AGENT_KIT_FACTORY_SECURITY_HARNESS: "codex" },
  });
  assert.equal(own.code, 2);
  assert.match(
    own.err,
    /the security Stage runs on codex \(AGENT_KIT_FACTORY_SECURITY_HARNESS is codex\)/,
  );
  assert.doesNotMatch(own.err, /the (plan|build|review) Stage/);
});

test("a key the engine holds satisfies its Stage, and a harness with no credential entry is the Stage's own to refuse", () => {
  const held = { OPENAI_API_KEY: "k", ANTHROPIC_API_KEY: "k" };
  assert.deepEqual(stageStartupGaps({ ...held, AGENT_KIT_REVIEW_HARNESS: "codex" }), []);
  // Any alias the harness accepts counts, as the Stage's own check counts it.
  assert.deepEqual(
    stageStartupGaps({
      ANTHROPIC_API_KEY: "k",
      AGENT_KIT_REVIEW_HARNESS: "codex",
      CODEX_API_KEY: "k",
    }),
    [],
  );
  // A typo is no harness the Kit knows: the Stage refuses it itself, so start-up says nothing.
  assert.deepEqual(stageStartupGaps({ ANTHROPIC_API_KEY: "k", AGENT_KIT_HARNESS: "nonsense" }), []);
  // Plan and build have no wired list, and no credential entry for opencode, cursor or a custom one.
  for (const harness of ["opencode", "cursor", "custom:mine"]) {
    assert.deepEqual(
      stageStartupGaps({ ANTHROPIC_API_KEY: "k", AGENT_KIT_PLAN_HARNESS: harness }),
      [],
      harness,
    );
  }
  // Review and security run only some harnesses: any other is "not wired", never a missing key.
  for (const harness of ["opencode", "cursor", "custom:mine"]) {
    const gaps = stageStartupGaps({ ANTHROPIC_API_KEY: "k", AGENT_KIT_REVIEW_HARNESS: harness });
    assert.deepEqual(
      gaps.map(({ kind, stage }) => ({ kind, stage })),
      [{ kind: "harness", stage: "review" }],
      harness,
    );
  }
  const gaps = stageStartupGaps({
    ANTHROPIC_API_KEY: "k",
    AGENT_KIT_PLAN_HARNESS: "gemini",
  });
  assert.deepEqual(
    gaps.map(({ stage, harness, variable }) => ({ stage, harness, variable })),
    [{ stage: "plan", harness: "gemini", variable: "AGENT_KIT_PLAN_HARNESS" }],
  );
  assert.match(describeStageGaps(gaps), /GEMINI_API_KEY/);
});

test("the Stages and the start-up check resolve a harness through one function", () => {
  const envs = [
    {},
    { AGENT_KIT_HARNESS: "codex" },
    { AGENT_KIT_REVIEW_HARNESS: "gemini", AGENT_KIT_HARNESS: "codex" },
    { AGENT_KIT_FACTORY_SECURITY_HARNESS: "codex", AGENT_KIT_HARNESS: "gemini" },
    { AGENT_KIT_SECURITY_AUDIT_HARNESS: "codex", AGENT_KIT_HARNESS: "codex" },
    { AGENT_KIT_PLAN_HARNESS: "codex", AGENT_KIT_BUILD_HARNESS: "gemini" },
  ];
  for (const env of envs) {
    // The review and audit settings take their harness from that one function: they must equal it.
    const review = resolveReviewSettings(env);
    const audit = resolveAuditSettings(env);
    if (review.harness)
      assert.equal(stageHarness(env, "review"), review.harness, JSON.stringify(env));
    if (audit.harness)
      assert.equal(stageHarness(env, "security"), audit.harness, JSON.stringify(env));
  }
  assert.deepEqual(resolveStageHarness({ AGENT_KIT_BUILD_HARNESS: "codex" }, "build"), {
    harness: "codex",
    variable: "AGENT_KIT_BUILD_HARNESS",
  });
  assert.deepEqual(resolveStageHarness({}, "plan"), { harness: "claude-code", variable: null });
});

test("a harness the audit refuses is named as that, not as a missing key (security on gemini)", async () => {
  const env = { ANTHROPIC_API_KEY: "k", AGENT_KIT_FACTORY_SECURITY_HARNESS: "gemini" };
  const gaps = stageStartupGaps(env);
  assert.deepEqual(
    gaps.map(({ kind, stage, harness, refusal }) => ({ kind, stage, harness, refusal })),
    [{ kind: "harness", stage: "security", harness: "gemini", refusal: "harness:gemini" }],
  );
  // Setting the Gemini key does not raise its level: start-up still refuses, and the Stage would too.
  assert.equal(stageStartupGaps({ ...env, GEMINI_API_KEY: "k" }).length, 1);
  assert.match(resolveAuditSettings({ ...env, GEMINI_API_KEY: "k" }).refused, /below tried/);
  const { code, err } = await runCli(["factory", "run", "--repo", "o/r"], {
    env: { ...GOOD_ENV, AGENT_KIT_FACTORY_SECURITY_HARNESS: "gemini" },
  });
  assert.equal(code, 2);
  assert.match(
    err,
    /the security Stage runs on gemini \(AGENT_KIT_FACTORY_SECURITY_HARNESS is gemini\), which is not at Support Level tried or above for the security audit: it runs claude-code, codex/,
  );
  assert.doesNotMatch(err, /GEMINI_API_KEY/);
  // The review Stage runs gemini, so there a missing key is what is named.
  const review = stageStartupGaps({ ANTHROPIC_API_KEY: "k", AGENT_KIT_REVIEW_HARNESS: "gemini" });
  assert.deepEqual(
    review.map(({ kind }) => kind),
    ["credential"],
  );
});
