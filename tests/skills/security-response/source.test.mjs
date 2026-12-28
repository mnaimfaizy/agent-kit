// Unit: response-source.mjs through `main`, with a fake `spawn`, `fetch` and
// `env`: the policy (rule 2) in scratch repositories whose `origin` is a local
// path, `probe`, the login, the transport and the sources. No case starts the
// real `gh`, reads a real token or reaches a network: the global `fetch` is
// replaced by one that records it was reached, and every case checks that it
// was not. It needs only the skill and Git, so it passes copied alone.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { gitRunner, gitSources, main } from "../../../skills/security-response/response-source.mjs";
import {
  DESTINATION,
  OWNER,
  PLANTED_TEXT,
  PUBLISHER,
  SECOND,
  SOURCE,
  TOKEN,
  fakeSpawn,
  fetchOver,
  scenario,
} from "./fakes.mjs";

const reached = [];
globalThis.fetch = (...args) => {
  reached.push(args.length);
  throw new Error("the real fetch was reached");
};

const base = mkdtempSync(join(tmpdir(), "agent-kit-response-source-"));
after(() => rmSync(base, { recursive: true, force: true }));
const GIT_ENV = {
  PATH: process.env.PATH,
  HOME: base,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: join(base, "no-config"),
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
// What the person's shell might hold: the script must hand none of it to `gh`.
const PERSON_ENV = {
  PATH: "/nowhere",
  GH_TOKEN: "gho_ZQXPERSONENV1",
  GITHUB_TOKEN: "gho_ZQXPERSONENV2",
};
const POLICY_PATH = ".github/agent-kit/reporting-policy.json";

let made = 0;
function git(dir, ...args) {
  const r = spawnSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args[0]} failed in a scratch repository`);
  return r.stdout.trim();
}

// A file's place in the tree: text or bytes, `{ link }`, or `{ submodule: true }`.
// A string has a `link` method of its own, so only a plain object is a special entry.
const special = (c) => typeof c === "object" && !Buffer.isBuffer(c);
function write(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    if (special(content)) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, "add", "-A");
  for (const [path, content] of Object.entries(files)) {
    if (!special(content)) continue;
    if (content.link !== undefined) {
      const oid = spawnSync("git", ["hash-object", "-w", "--stdin"], {
        cwd: dir,
        env: GIT_ENV,
        input: content.link,
        encoding: "utf8",
      }).stdout.trim();
      git(dir, "update-index", "--add", "--cacheinfo", `120000,${oid},${path}`);
    } else if (content.submodule) {
      git(dir, "update-index", "--add", "--cacheinfo", `160000,${"5".repeat(40)},${path}`);
    }
  }
  git(dir, "commit", "-qm", "files", "--allow-empty");
}

/**
 * An `origin` (a bare repository at a local path) whose default branch holds
 * `files`, and a clone of it: `{ origin, clone, work }`. `branches` adds other
 * branches, each with its own files.
 */
function remote(files, { branches = {}, depth } = {}) {
  made += 1;
  const dir = join(base, `r${made}`);
  const [work, origin, clone] = ["work", "origin.git", "clone"].map((d) => join(dir, d));
  mkdirSync(work, { recursive: true });
  git(work, "init", "-q", "-b", "main");
  write(work, files);
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(work, "push", "-q", origin, "main");
  for (const [name, more] of Object.entries(branches)) {
    git(work, "switch", "-q", "-c", name);
    write(work, more);
    git(work, "push", "-q", origin, name);
    git(work, "switch", "-q", "main");
  }
  const from = depth ? `file://${origin}` : origin;
  git(dir, "clone", "-q", ...(depth ? ["--depth", String(depth)] : []), from, clone);
  return { origin, clone, work };
}

const recipient = `age1pq1${"q".repeat(60)}`;
const KEY = {
  id: `sha256:${createHash("sha256").update(recipient).digest("hex")}`,
  recipient,
  state: "active",
};
const policyText = (extra = {}) =>
  JSON.stringify({
    version: 1,
    delivery: "confidential",
    destination: { id: DESTINATION },
    source: SOURCE,
    owner: OWNER,
    publisher: PUBLISHER,
    operators: [
      { account: OWNER, from: 1 },
      { account: SECOND, from: 1 },
    ],
    profile: "workflow",
    transfer_keys: { version: 1, keys: [KEY] },
    ...extra,
  });
const PRIVATE = JSON.stringify({ version: 1, delivery: "private" });
const CONFIDENTIAL = { [POLICY_PATH]: policyText() };

// Every output any case printed, searched for planted values at the end.
const printed = [];
const spawned = [];

/**
 * `main` in `repo`, with the fake spawn and a fetch over `api`. It returns
 * the answer and the calls made, and checks the real fetch was not reached.
 */
async function call(repo, argv, { api = scenario().api, gh, gitAnswer, env = PERSON_ENV } = {}) {
  const calls = [];
  const fetches = [];
  const answer = await main({
    argv,
    env,
    spawn: fakeSpawn({ repo, gh, git: gitAnswer, calls, env: GIT_ENV }),
    fetch: fetchOver(api, fetches),
    now: () => 0,
  });
  printed.push(answer.stdout, answer.stderr);
  spawned.push(...calls);
  assert.equal(reached.length, 0, "the real fetch was reached");
  return { ...answer, calls, fetches, api };
}

// Compares without printing what the script said, which could hold a planted value.
function says(answer, code, ...lines) {
  const expected = lines.map((l) => `${l}\n`).join("");
  assert.ok(answer.stdout === expected, `expected the lines ${JSON.stringify(lines)}`);
  assert.ok(answer.stderr === "", "nothing on stderr");
  assert.equal(answer.code, code);
}

const POLICY = ["policy", "--run", "tmp/security-response/r1"];
const PROBE = ["probe", "--ledger", ".security/findings-ledger.md"];
const gitCalls = (answer, name) =>
  answer.calls.filter((c) => c.command === "git" && c.args.includes(name));
const ghCalls = (answer) => answer.calls.filter((c) => c.command === "gh");

test("policy: absent where Git names nothing at the first missing part", async () => {
  for (const files of [{}, { ".github/x": "x" }, { ".github/agent-kit/x": "x" }]) {
    says(await call(remote(files).clone, POLICY), 0, "policy: absent");
  }
});

test("policy: private and confidential for a policy the CLI accepts", async () => {
  says(await call(remote({ [POLICY_PATH]: PRIVATE }).clone, POLICY), 0, "policy: private");
  const answer = await call(remote(CONFIDENTIAL).clone, POLICY);
  says(answer, 0, "policy: confidential");
  assert.equal(ghCalls(answer).length, 0, "policy reads no login");
  assert.equal(answer.fetches.length, 0, "policy sends no request");
});

test("policy: unreadable for links, files, folders and submodules in the path, and bad text", async () => {
  const cases = {
    "a link at .github": { ".github": { link: "elsewhere" } },
    "a file at .github": { ".github": "x" },
    "a link at .github/agent-kit": { ".github/agent-kit": { link: "elsewhere" } },
    "a file at .github/agent-kit": { ".github/agent-kit": "x" },
    "a submodule at .github/agent-kit": { ".github/agent-kit": { submodule: true } },
    "a link at the file": { [POLICY_PATH]: { link: "elsewhere" } },
    "a folder at the file": { [`${POLICY_PATH}/x`]: PRIVATE },
    "a submodule at the file": { [POLICY_PATH]: { submodule: true } },
    "bytes that are not UTF-8": { [POLICY_PATH]: Buffer.from([0x7b, 0xff, 0x7d]) },
    "a byte order mark": { [POLICY_PATH]: `\ufeff${PRIVATE}` },
    "text that is not JSON": { [POLICY_PATH]: "{" },
    "an unknown version": { [POLICY_PATH]: JSON.stringify({ version: 2, delivery: "private" }) },
    "a repeated key": { [POLICY_PATH]: '{"version":1,"delivery":"private","delivery":"private"}' },
    "a publisher that is the owner": {
      [POLICY_PATH]: policyText({ publisher: OWNER, operators: [{ account: SECOND, from: 1 }] }),
    },
    "a publisher that is an operator": {
      [POLICY_PATH]: policyText({ operators: [{ account: PUBLISHER, from: 1 }] }),
    },
    "a destination that is its source": { [POLICY_PATH]: policyText({ source: DESTINATION }) },
  };
  for (const [name, files] of Object.entries(cases)) {
    const answer = await call(remote(files).clone, POLICY);
    assert.ok(
      answer.stdout === "not checked: reporting policy unavailable\n" && answer.code === 3,
      name,
    );
  }
});

test("policy: no answer moves with the working tree, a local branch or origin/HEAD", async () => {
  const { clone } = remote({}, { branches: { other: CONFIDENTIAL } });
  mkdirSync(join(clone, ".github/agent-kit"), { recursive: true });
  writeFileSync(join(clone, POLICY_PATH), policyText());
  says(await call(clone, POLICY), 0, "policy: absent");
  git(clone, "add", "-A");
  git(clone, "commit", "-qm", "local only");
  says(await call(clone, POLICY), 0, "policy: absent");
  git(clone, "remote", "set-head", "origin", "other");
  says(await call(clone, POLICY), 0, "policy: absent");
  git(clone, "switch", "-q", "--track", "origin/other");
  says(await call(clone, POLICY), 0, "policy: absent");
});

test("policy: a ref ending in /HEAD on the remote is not its default branch", async () => {
  const { clone, origin } = remote(
    { [POLICY_PATH]: PRIVATE },
    { branches: { other: CONFIDENTIAL } },
  );
  git(origin, "update-ref", "refs/remotes/origin/other", git(origin, "rev-parse", "other"));
  git(origin, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/other");
  const listed = git(clone, "ls-remote", "--symref", "origin", "HEAD").split("\n");
  assert.equal(listed.length, 4, "ls-remote lists the other HEAD too");
  says(await call(clone, POLICY), 0, "policy: private");
  const doubled = (args) =>
    args.includes("ls-remote")
      ? { status: 0, stdout: `ref: refs/heads/main\tHEAD\nref: refs/heads/other\tHEAD\n` }
      : undefined;
  says(await call(clone, POLICY, { gitAnswer: doubled }), 3, "not checked: git unavailable");
});

test("policy: reads the default branch the remote names now, after a fetch", async () => {
  const { clone, work, origin } = remote({});
  write(work, CONFIDENTIAL);
  git(work, "push", "-q", origin, "main");
  says(await call(clone, POLICY), 0, "policy: confidential");
  git(work, "switch", "-q", "-c", "next");
  write(work, { [POLICY_PATH]: PRIVATE });
  git(work, "push", "-q", origin, "next");
  git(origin, "symbolic-ref", "HEAD", "refs/heads/next");
  says(await call(clone, POLICY), 0, "policy: private");
});

test("policy: git unavailable with no origin, or when fetch, ls-remote or rev-parse fails", async () => {
  const { clone } = remote(CONFIDENTIAL);
  const lone = join(base, "lone");
  mkdirSync(lone);
  git(lone, "init", "-q", "-b", "main");
  const failed =
    (name, answer = { status: 1, stdout: "" }) =>
    (args) =>
      args.includes(name) ? answer : undefined;
  const cases = [
    ["no origin", lone, undefined],
    ["fetch fails", clone, failed("fetch")],
    ["ls-remote fails", clone, failed("ls-remote")],
    ["rev-parse fails", clone, failed("rev-parse")],
    ["rev-parse prints no commit", clone, failed("rev-parse", { status: 0, stdout: "HEAD\n" })],
    [
      "ls-remote names no symref",
      clone,
      failed("ls-remote", { status: 0, stdout: `${"a".repeat(40)}\tHEAD\n` }),
    ],
    ["git cannot start", clone, failed("fetch", { status: null, error: new Error("spawn") })],
    [
      "git throws",
      clone,
      (args) => {
        if (args.includes("ls-remote")) throw new Error("spawn");
      },
    ],
  ];
  for (const [name, repo, gitAnswer] of cases) {
    const answer = await call(repo, POLICY, { gitAnswer });
    assert.ok(answer.stdout === "not checked: git unavailable\n" && answer.code === 3, name);
  }
  for (const name of ["ls-tree", "cat-file"]) {
    const answer = await call(clone, POLICY, { gitAnswer: failed(name) });
    assert.ok(answer.stdout === "not checked: reporting policy unavailable\n", `${name} fails`);
  }
});

test("policy: fetches and compares once more, then gives up on two different commits", async () => {
  const { clone } = remote(CONFIDENTIAL);
  const other = `${"a".repeat(40)}`;
  let lists = 0;
  const lsRemote = (times) => (args) => {
    if (!args.includes("ls-remote")) return undefined;
    lists += 1;
    if (lists > times) return undefined;
    return { status: 0, stdout: `ref: refs/heads/main\tHEAD\n${other}\tHEAD\n` };
  };
  const once = await call(clone, POLICY, { gitAnswer: lsRemote(1) });
  says(once, 0, "policy: confidential");
  assert.equal(gitCalls(once, "fetch").length, 2, "a second fetch after one difference");
  lists = 0;
  const twice = await call(clone, POLICY, { gitAnswer: lsRemote(2) });
  says(twice, 3, "not checked: git unavailable");
  assert.equal(gitCalls(twice, "fetch").length, 2, "no third fetch");
});

test("policy answers in a shallow clone; probe stops there with a confidential policy", async () => {
  const { clone } = remote(CONFIDENTIAL, { depth: 1 });
  says(await call(clone, POLICY), 0, "policy: confidential");
  const probe = await call(clone, PROBE);
  says(probe, 3, "not checked: git history shallow");
  assert.equal(ghCalls(probe).length + probe.fetches.length, 0, "no login and no request");
  says(await call(remote({}, { depth: 1 }).clone, PROBE), 0, "policy: absent");
});

test("probe: git unavailable when Git cannot say whether the clone is shallow", async () => {
  const { clone } = remote(CONFIDENTIAL);
  for (const said of [
    { status: 1, stdout: "" },
    { status: 0, stdout: "maybe\n" },
  ]) {
    const answer = await call(clone, PROBE, {
      gitAnswer: (args) => (args.includes("--is-shallow-repository") ? said : undefined),
    });
    says(answer, 3, "not checked: git unavailable");
    assert.equal(ghCalls(answer).length, 0, "no login");
  }
});

test("probe: absent or private reads no login and sends no request", async () => {
  for (const [files, line] of [
    [{}, "policy: absent"],
    [{ [POLICY_PATH]: PRIVATE }, "policy: private"],
  ]) {
    const answer = await call(remote(files).clone, PROBE);
    says(answer, 0, line);
    assert.equal(ghCalls(answer).length + answer.fetches.length, 0);
  }
});

test("probe: the login is gh auth token without GH_TOKEN or GITHUB_TOKEN, stdin and stderr closed", async () => {
  const { clone } = remote(CONFIDENTIAL);
  const answer = await call(clone, PROBE);
  says(answer, 0, "respond: no");
  const [gh] = ghCalls(answer);
  assert.equal(ghCalls(answer).length, 1);
  assert.equal(Object.hasOwn(gh.opts.env, "GH_TOKEN"), false);
  assert.equal(Object.hasOwn(gh.opts.env, "GITHUB_TOKEN"), false);
  assert.equal(gh.opts.env.PATH, PERSON_ENV.PATH, "the rest of the environment is kept");
  assert.deepEqual([gh.opts.stdio[0], gh.opts.stdio[2]], ["ignore", "ignore"]);
  for (const f of answer.fetches) {
    assert.ok(f.init.headers.Authorization === `Bearer ${TOKEN}`, "the token, in Authorization");
    assert.equal(f.init.redirect, "manual");
    assert.ok(f.url.startsWith("https://api.github.com/"));
  }
  assert.ok(answer.fetches.length > 0);
});

test("probe: no gh, a non-zero exit or an empty answer is login unavailable", async () => {
  const { clone } = remote(CONFIDENTIAL);
  const gone = new Error("spawn gh ENOENT");
  const cases = {
    "gh throws": () => {
      throw gone;
    },
    "gh is not found": { status: null, error: gone, stdout: null },
    "gh exits 1": { status: 1, stdout: `${TOKEN}\n` },
    "gh prints nothing": { status: 0, stdout: "" },
    "gh prints a line feed": { status: 0, stdout: "\n" },
  };
  for (const [name, gh] of Object.entries(cases)) {
    const answer = await call(clone, PROBE, { gh });
    assert.ok(answer.stdout === "not checked: login unavailable\n" && answer.code === 3, name);
    assert.equal(answer.fetches.length, 0, `${name}: no request`);
  }
});

test("probe: only one trailing line feed is trimmed from the token", async () => {
  const { clone } = remote(CONFIDENTIAL);
  const answer = await call(clone, PROBE, { gh: { status: 0, stdout: `${TOKEN}\n\n` } });
  assert.ok(answer.fetches[0].init.headers.Authorization === `Bearer ${TOKEN}\n`);
});

test("probe: a failed read of the destination, a 3xx included, is not checked, and never followed", async () => {
  const { clone } = remote(CONFIDENTIAL);
  for (const status of [301, 302, 307, 500, 403]) {
    const s = scenario();
    s.api.behave.request = (req, real) =>
      req.path.startsWith("/user/repos")
        ? { status, headers: { location: "https://elsewhere.invalid/" }, body: null }
        : real();
    const answer = await call(clone, PROBE, { api: s.api });
    says(answer, 3, "not checked: Reporting destination unavailable");
    const asked = answer.fetches.filter((f) => f.url.includes("/user/repos"));
    assert.equal(asked.length, 1, `${status} is read once`);
    assert.ok(answer.fetches.every((f) => f.url.startsWith("https://api.github.com/")));
  }
});

const EV = (outcome, extra = {}) => ({ outcome, ...extra, rationale: "why" });
const CLOSE = (disposition) => ({ disposition, rationale: "" });
const LEDGER = ".security/findings-ledger.md";
const ledgerOf = (...ids) =>
  [
    "# Findings ledger",
    "",
    "| Concept id | Status | First seen | Advisory | Notes |",
    "| ---------- | ------ | ---------- | -------- | ----- |",
    ...ids.map((id) => `| \`${id}\` | rejected | 2026-01-01 | n/a | |`),
    "",
  ].join("\n");

function finalRow(outcome, extra) {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  s.record(1, "evidence", "alpha", [[1, 1]], EV(outcome, extra), { minute: 2 });
  s.record(1, "close", "alpha", [[1, 1]], CLOSE(outcome), { minute: 3 });
  return s;
}

test("probe: respond is yes for a row that is not final, or a final row whose line is missing", async () => {
  const open = scenario();
  open.report(1, ["alpha"], 1);
  const cases = [
    ["no report", scenario(), ledgerOf(), "no"],
    ["an untriaged row", open, ledgerOf("alpha"), "yes"],
    ["a final row in the ledger", finalRow("rejected"), ledgerOf("alpha"), "no"],
    ["a final row not in the ledger", finalRow("rejected"), ledgerOf("beta"), "yes"],
    ["a final row and no ledger", finalRow("rejected"), null, "yes"],
    [
      "a duplicate of a ledger concept",
      finalRow("duplicate", { of: "beta" }),
      ledgerOf("beta"),
      "no",
    ],
    [
      "a duplicate of a concept not there",
      finalRow("duplicate", { of: "beta" }),
      ledgerOf(),
      "yes",
    ],
  ];
  for (const [name, s, ledger, respond] of cases) {
    const files = { ...CONFIDENTIAL, ...(ledger === null ? {} : { [LEDGER]: ledger }) };
    const answer = await call(remote(files).clone, PROBE, { api: s.api });
    assert.ok(answer.stdout === `respond: ${respond}\n` && answer.code === 0, name);
  }
});

test("probe: the ledger is read at the policy's commit, never the working tree", async () => {
  const { clone } = remote({ ...CONFIDENTIAL, [LEDGER]: ledgerOf() });
  mkdirSync(join(clone, ".security"), { recursive: true });
  writeFileSync(join(clone, LEDGER), ledgerOf("alpha"));
  const answer = await call(clone, PROBE, { api: finalRow("rejected").api });
  says(answer, 0, "respond: yes");
});

test("probe: a ledger that is not a regular UTF-8 file is findings ledger unavailable", async () => {
  const cases = {
    "a link": { [LEDGER]: { link: "elsewhere" } },
    "a folder": { [`${LEDGER}/x`]: "x" },
    "a submodule": { [LEDGER]: { submodule: true } },
    "a link at its folder": { ".security": { link: "elsewhere" } },
    "a file at its folder": { ".security": "x" },
    "bytes that are not UTF-8": { [LEDGER]: Buffer.from([0x7c, 0xff]) },
  };
  for (const [name, files] of Object.entries(cases)) {
    const answer = await call(remote({ ...CONFIDENTIAL, ...files }).clone, PROBE);
    assert.ok(answer.stdout === "not checked: findings ledger unavailable\n", name);
    assert.equal(answer.code, 3, name);
  }
  const { clone } = remote({ ...CONFIDENTIAL, [LEDGER]: ledgerOf() });
  for (const name of ["ls-tree", "cat-file"]) {
    let seen = 0;
    // The policy's own reads come first; the ledger's call of that name fails.
    const limit = name === "ls-tree" ? 3 : 1;
    const answer = await call(clone, PROBE, {
      gitAnswer: (args) =>
        args.includes(name) && ++seen > limit ? { status: 1, stdout: "" } : undefined,
    });
    assert.ok(answer.stdout === "not checked: findings ledger unavailable\n", `${name} fails`);
  }
});

// Every file under `dir`, with its size and time, but Git's own folder.
function snapshot(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      if (d === dir && name === ".git") continue;
      const p = join(d, name);
      const st = statSync(p);
      out.push(`${p}:${st.size}:${st.mtimeMs}`);
      if (st.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.join("\n");
}

test("probe writes no file, not even a temporary folder", async () => {
  const { clone } = remote({ ...CONFIDENTIAL, [LEDGER]: ledgerOf() });
  const s = scenario();
  s.report(1, ["alpha"], 1);
  const before = [snapshot(clone), readdirSync(tmpdir()).sort().join("\n")];
  says(await call(clone, PROBE, { api: s.api }), 0, "respond: yes");
  const after = [snapshot(clone), readdirSync(tmpdir()).sort().join("\n")];
  assert.ok(before[0] === after[0], "the clone is unchanged");
  assert.ok(before[1] === after[1], "no temporary folder");
});

test("usage errors exit 2, and print the usage only", async () => {
  const { clone } = remote({});
  for (const argv of [
    [],
    ["what"],
    ["policy"],
    ["policy", "--run"],
    ["policy", "--run", "a", "--run", "b"],
    ["policy", "--ledger", "x"],
    ["probe"],
    ["probe", "--run", "r", "--ledger", "x"],
    ["probe", "--ledger", "../x"],
    ["probe", "--ledger", "/x"],
    ["probe", "--ledger", "a//b"],
    ["probe", "--ledger", "./a"],
    ["probe", "--ledger", "--run"],
    ["rebuild", "--run", "r"],
  ]) {
    const answer = await call(clone, argv);
    assert.equal(answer.code, 2, JSON.stringify(argv));
    assert.equal(answer.stdout, "");
    assert.match(answer.stderr, /^usage: response-source\.mjs /);
    assert.equal(answer.calls.length, 0, "nothing runs");
  }
});

test("main catches every throw and prints one fixed line, with no stack", async () => {
  const hostile = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error(`${PLANTED_TEXT} at stack`);
      },
    },
  );
  const answer = await call(remote({}).clone, POLICY, { env: hostile });
  assert.equal(answer.code, 1);
  assert.equal(answer.stdout, "");
  assert.equal(answer.stderr, "response-source: failed\n");
  const none = await main();
  assert.equal(none.code, 2, "main with nothing is a usage error");
});

test("sources: each question, after the fetch, against the default branch and Git", async () => {
  const { clone, work, origin } = remote({ a: "1" }, { branches: { side: { b: "2" } } });
  const main_ = git(work, "rev-parse", "main");
  const side = git(work, "rev-parse", "side");
  git(work, "tag", "v1", "main");
  git(work, "push", "-q", origin, "v1");
  const pulls = scenario().api;
  pulls.behave.request = (req) => {
    const m = /^\/repos\/o\/r\/pulls\/(\d+)$/.exec(req.path);
    if (m === null) return { status: 500, headers: {}, body: null };
    const n = Number(m[1]);
    if (n === 404) return { status: 404, headers: {}, body: null };
    if (n === 302) return { status: 302, headers: { location: "https://x.invalid/" }, body: null };
    return { status: 200, headers: {}, body: { number: n === 6 ? 7 : n } };
  };
  const calls = [];
  const runner = gitRunner(fakeSpawn({ repo: clone, calls, env: GIT_ENV }), PERSON_ENV);
  git(clone, "fetch", "-q", "origin");
  const sources = gitSources({ runner, api: pulls, commit: main_ });
  assert.equal(sources.onDefaultBranch(main_), "yes");
  assert.equal(sources.onDefaultBranch(side), "no");
  assert.equal(sources.onDefaultBranch("f".repeat(40)), "unavailable", "an unknown commit");
  assert.equal(sources.onDefaultBranch("--all"), "unavailable", "never an option");
  assert.equal(sources.descends(side, main_), "yes");
  assert.equal(sources.descends(main_, side), "no");
  assert.equal(sources.descends("HEAD", main_), "unavailable");
  assert.equal(sources.tagContains("v1", main_), "yes");
  assert.equal(sources.tagContains("v", main_), "no", "a tag is named exactly");
  assert.equal(sources.tagContains("v1", side), "no");
  assert.equal(sources.tagContains("v1", "--merged"), "unavailable");
  assert.equal(calls.filter((c) => c.args.includes("--tags")).length, 1, "tags fetched once");
  assert.equal(await sources.pullRequest("o/r#5"), "yes");
  assert.equal(await sources.pullRequest("o/r#404"), "no");
  for (const ref of ["o/r#6", "o/r#302"]) {
    assert.equal(await sources.pullRequest(ref), "unavailable", ref);
  }
  const asked = pulls.log.length;
  for (const ref of ["o/r#0", "o/r#05", "o/../x#5", "o/..#5", "o/.#5", "o/r", "x#5", 5]) {
    assert.equal(await sources.pullRequest(ref), "unavailable", String(ref));
  }
  assert.equal(pulls.log.length, asked, "a ref of another form sends no request");

  const failing = gitRunner(
    fakeSpawn({
      repo: clone,
      env: GIT_ENV,
      git: (args) => (args.includes("--tags") ? { status: 1, stdout: "" } : undefined),
    }),
    PERSON_ENV,
  );
  const noTags = gitSources({ runner: failing, api: pulls, commit: main_ });
  assert.equal(noTags.tagContains("v1", main_), "unavailable", "a failed tag fetch");
  const thrown = gitSources({
    runner: failing,
    api: {
      request() {
        throw new Error("x");
      },
    },
    commit: main_,
  });
  assert.equal(await thrown.pullRequest("o/r#5"), "unavailable");
});

test("no planted token, finding text or id reached any output, argument or environment", () => {
  assert.ok(printed.length > 0 && spawned.length > 0);
  const planted = [TOKEN, PLANTED_TEXT, String(DESTINATION), String(PUBLISHER)];
  for (const text of printed) {
    for (const p of planted) assert.ok(!text.includes(p), "an output holds a planted value");
  }
  for (const c of spawned) {
    const seen = JSON.stringify([c.args, c.opts.env ?? {}]);
    assert.ok(!seen.includes(TOKEN), "a spawned command's arguments or environment hold the token");
  }
});
