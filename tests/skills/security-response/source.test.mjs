// Unit: response-source.mjs through `main`, with a fake `spawn`, `fetch` and
// `env`: the policy (rule 2) in scratch repositories whose `origin` is a local
// path, `probe`, the login, the transport and the sources. No case starts the
// real `gh`, reads a real token or reaches a network: the global `fetch` is
// replaced by one that records it was reached, and every case checks that it
// was not. It needs only the skill and Git, so it passes copied alone.

import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import crypto, { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { recordBody } from "../../../skills/security-response/response-records.mjs";
import {
  checkFolders,
  findingOf,
  ledgerIds,
  findingTexts,
  gitRunner,
  gitSources,
  main,
  placesOf,
} from "../../../skills/security-response/response-source.mjs";
import {
  COMMENT_BASE,
  DESTINATION,
  ISSUE_BASE,
  MINUTE,
  OTHER,
  OWNER,
  PLANTED_TEXT,
  PUBLISHER,
  SECOND,
  SOURCE,
  T0,
  TOKEN,
  addComment,
  delivery,
  digestOf,
  entryBytesOf,
  fakeSpawn,
  fetchOver,
  reportBodyOf,
  same,
  scenario,
  stamp,
  subjectOf,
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
  // A fetch, clone or push starts Git's maintenance in the background, which
  // could still write in a scratch repository while the suite goes on.
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "gc.auto",
  GIT_CONFIG_VALUE_1: "0",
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
const commands = new Set();

/**
 * `main` in `repo`, with the fake spawn and a fetch over `api`. It returns
 * the answer and the calls made, and checks the real fetch was not reached.
 */
async function call(
  repo,
  argv,
  { api = scenario().api, gh, gitAnswer, env = PERSON_ENV, now = () => 0, gitEnv = GIT_ENV } = {},
) {
  const calls = [];
  const fetches = [];
  const answer = await main({
    argv,
    env,
    spawn: fakeSpawn({ repo, gh, git: gitAnswer, calls, env: gitEnv }),
    fetch: fetchOver(api, fetches),
    now,
  });
  // Only preview prints confidential text, so only its stdout is not searched.
  printed.push(argv[0] === "preview" ? "" : answer.stdout, answer.stderr);
  commands.add(`${argv[0]}:${answer.code}`);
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

// As Node answers past `maxBuffer`: an error, though the command exited 0.
const ENOBUFS = Object.assign(new Error("spawnSync git ENOBUFS"), { code: "ENOBUFS" });
const withError = (repo, name) => (args, opts) =>
  args.includes(name)
    ? { ...spawnSync("git", args, { ...opts, cwd: repo, env: GIT_ENV }), error: ENOBUFS }
    : undefined;

test("policy: a command that exits 0 with an error is a failed command", async () => {
  const { clone } = remote({ [POLICY_PATH]: PRIVATE });
  says(await call(clone, POLICY), 0, "policy: private");
  for (const [name, line] of [
    ["fetch", "not checked: git unavailable"],
    ["ls-remote", "not checked: git unavailable"],
    ["rev-parse", "not checked: git unavailable"],
    ["ls-tree", "not checked: reporting policy unavailable"],
    ["cat-file", "not checked: reporting policy unavailable"],
  ]) {
    const answer = await call(clone, POLICY, { gitAnswer: withError(clone, name) });
    assert.ok(answer.stdout === `${line}\n` && answer.code === 3, name);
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
    "gh exits 0 with an error": { status: 0, error: gone, stdout: `${TOKEN}\n` },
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
  // A temporary folder of its own, for the script and for Git, since other
  // suites make folders in the shared one while this runs.
  const own = mkdtempSync(join(base, "tmp-"));
  const shared = process.env.TMPDIR;
  process.env.TMPDIR = own;
  assert.equal(tmpdir(), own);
  const before = snapshot(clone);
  try {
    says(
      await call(clone, PROBE, {
        api: s.api,
        env: { ...PERSON_ENV, TMPDIR: own },
        gitEnv: { ...GIT_ENV, TMPDIR: own },
      }),
      0,
      "respond: yes",
    );
  } finally {
    if (shared === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = shared;
  }
  assert.ok(snapshot(clone) === before, "the clone is unchanged");
  assert.equal(readdirSync(own).length, 0, "no temporary folder");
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
    ["rebuild"],
    ["rebuild", "--run", "a/../b"],
    ["rebuild", "--run", "a/"],
    ["preview", "--run", "r"],
    ["preview", "--run", "r", "--draft", "../x"],
    ["preview", "--run", "r", "--draft", ".x"],
    ["preview", "--run", "r", "--draft", "a/b"],
    ["submit", "--run", "r"],
    ["submit", "--run", "r", "--approved", "A".repeat(64)],
    ["submit", "--run", "r", "--approved", "a".repeat(63)],
    ["submit", "--approved", "a".repeat(64)],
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
  const cut = gitRunner(
    fakeSpawn({ repo: clone, env: GIT_ENV, git: withError(clone, "--contains") }),
    PERSON_ENV,
  );
  const cutTags = gitSources({ runner: cut, api: pulls, commit: main_ });
  assert.equal(cutTags.tagContains("v1", main_), "unavailable", "a tag list with an error");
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

// Rule 3's files and rule 5: `rebuild`, `preview` and `submit` over one run
// folder, against the fake API, where every write is counted as it lands.

let clock = T0 + 100 * MINUTE;
const tick = () => (clock += MINUTE);
const sharedClone = remote(CONFIDENTIAL).clone;
const RUN_FILES = new Set();

function runFolder() {
  made += 1;
  const run = join(base, `run${made}`);
  mkdirSync(run);
  RUN_FILES.add(run);
  return run;
}
const activityOf = (run) => {
  try {
    return readFileSync(join(run, "activity.md"), "utf8");
  } catch {
    return "";
  }
};
const logLine = (run, line) =>
  appendFileSync(join(run, "activity.md"), `${stamp(tick())} ${line}\n`);
const DRAFT = { concept: "alpha", kind: "evidence", values: EV("confirmed") };

/**
 * One run folder over a destination with Report issue 1 holding `alpha`,
 * rebuilt once and with DRAFT previewed: `digest` is what preview printed.
 */
async function world({ clone = sharedClone, extra, draft = DRAFT } = {}) {
  const s = scenario();
  s.report(1, ["alpha"], 1);
  extra?.(s);
  const run = runFolder();
  const w = { s, api: s.api, run, outputs: [] };
  w.main = (argv, opts = {}) => call(clone, argv, { api: w.api, now: tick, ...opts });
  w.rebuild = (opts) => w.main(["rebuild", "--run", run], opts);
  w.preview = async (d = draft, opts) => {
    writeFileSync(join(run, "confidential/drafts/d.json"), JSON.stringify(d), { mode: 0o600 });
    const answer = await w.main(["preview", "--run", run, "--draft", "d.json"], opts);
    return { answer, digest: /^digest: ([0-9a-f]{64})$/m.exec(answer.stdout)?.[1] };
  };
  w.submit = (opts) => w.main(["submit", "--run", run, "--approved", w.digest], opts);
  w.approve = () => logLine(run, `human: approve record ${w.digest}`);
  w.approvals = () =>
    activityOf(run)
      .split("\n")
      .filter((l) => / human: approve record /.test(l)).length;
  w.drop = (n = w.approvals()) => logLine(run, `human: drop record ${w.digest} ${n}`);
  w.results = (n) =>
    activityOf(run)
      .split("\n")
      .filter((l) => l.includes(` agent: result ${w.digest} ${n}: `))
      .map((l) => l.slice(l.indexOf(": ", l.indexOf(" result ")) + 2));
  w.locks = () =>
    readdirSync(join(run, "confidential/pending"))
      .filter((f) => f.endsWith(".sending"))
      .map((f) => Number(f.split(".")[1]));
  w.stored = () =>
    JSON.parse(readFileSync(join(run, `confidential/pending/${w.digest}.json`), "utf8"));
  says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
  w.digest = (await w.preview()).digest;
  assert.ok(w.digest !== undefined, "preview printed a digest");
  return w;
}

// The next request `match` picks never answers, as a process that stops
// there; with `land`, the request reaches the fake API first.
function stopAt(api, match, land = false) {
  let reached;
  const at = new Promise((resolve) => {
    reached = resolve;
  });
  api.behave.request = (req, real) => {
    if (!match(req)) return real();
    delete api.behave.request;
    if (land) real();
    reached();
    return new Promise(() => {});
  };
  return at;
}
const STOPS = {
  "holding only the lock": (api) => stopAt(api, (r) => r.path === "/user"),
  "after the sending line": (api) => stopAt(api, (r) => r.method === "POST"),
  "after the write landed": (api) => stopAt(api, (r) => r.method === "POST", true),
};

// A submit that finds the lock or no approval it may spend logs nothing.
async function submitStep(w) {
  const before = activityOf(w.run);
  const answer = await w.submit();
  if (["not sent: already sending\n", "not sent: no approval\n"].includes(answer.stdout)) {
    assert.ok(activityOf(w.run) === before, "a submit that may spend nothing logs nothing");
  }
  return answer;
}
const STEPS = {
  submit: submitStep,
  rebuild: async (w) => assert.equal((await w.rebuild()).code, 0),
  approve: (w) => w.approve(),
  drop: (w) => w.drop(),
  // The last line loses its line feed, as one written by hand or cut short by a crash.
  "no line feed": (w) => {
    const text = activityOf(w.run);
    assert.ok(text.endsWith("\n"));
    writeFileSync(join(w.run, "activity.md"), text.slice(0, -1));
  },
  twice: async (w) => {
    const [a, b] = await Promise.all([submitStep(w), submitStep(w)]);
    assert.ok(
      [a.stdout, b.stdout].includes("not sent: already sending\n"),
      "two calls on one approval: one finds the lock",
    );
  },
};

// The comments the fake API made: a request that never reached it is not one.
const landed = (api) => api.nextComment - (COMMENT_BASE + 900);

// Every request but a GET is a comment create, and each followed its own
// sending line: nothing is sent unless the lock and that line are on disk.
function sentAfterLines(w) {
  assert.equal(w.api.forbidden.length, 0, "only a comment create is ever sent");
  const sending = activityOf(w.run)
    .split("\n")
    .filter((l) => / agent: sending /.test(l)).length;
  assert.ok(w.api.writes().length <= sending, "a write with no sending line before it");
}

// Drops every approval still pending and rebuilds: none stays pending for
// ever, and no line says that a write that landed did not.
async function settled(w, writes) {
  for (const n of w.locks()) if (w.results(n).length === 0) w.drop(n);
  says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
  sentAfterLines(w);
  assert.equal(landed(w.api), writes, "the writes that landed");
  for (const n of w.locks()) {
    const last = w.results(n).at(-1);
    if (writes === 1) assert.equal(last, "recorded", `approval ${n} after the write landed`);
    else assert.notEqual(last, "recorded", `approval ${n} with no write`);
  }
}

const FOLLOW = [
  [[], 0],
  [["submit"], 0],
  [["rebuild"], 0],
  [["approve", "submit"], 1],
  [["drop", "rebuild"], 0],
  [["drop", "approve", "submit", "rebuild"], 1],
  [["approve", "submit", "rebuild"], 1],
  [["rebuild", "approve", "submit", "rebuild"], 1],
  [["approve", "drop", "rebuild"], 0],
  [["approve", "twice", "rebuild"], 1],
  [["rebuild", "drop", "rebuild", "approve", "submit"], 1],
];

test("submit: at most one write for each approval, at every stop and whatever follows", async () => {
  const table = [
    ["one submit", ["submit"], 1],
    ["a second submit", ["submit", "submit"], 1],
    ["a second approval of a written record", ["submit", "approve", "submit"], 1],
    ["two calls on one approval", ["twice"], 1],
    ["a rebuild before any submit", ["rebuild"], 0],
    ["a drop with no lock", ["drop", "rebuild"], 0],
    [
      "an approval with no line feed",
      ["no line feed", "submit", "rebuild", "approve", "submit"],
      1,
      "recorded\n",
    ],
  ];
  for (const [stop, landed] of Object.entries({
    "holding only the lock": false,
    "after the sending line": false,
    "after the write landed": true,
  })) {
    for (const [steps, writes] of FOLLOW) {
      table.push([
        `a stop ${stop}, then ${steps.join(", ") || "nothing"}`,
        [stop, ...steps],
        landed ? 1 : writes,
      ]);
    }
  }
  for (const [name, steps, writes, last] of table) {
    const w = await world();
    w.approve();
    let said;
    for (const step of steps) {
      if (Object.hasOwn(STOPS, step)) {
        const at = STOPS[step](w.api);
        w.submit();
        await at;
      } else {
        said = await STEPS[step](w);
      }
      assert.ok(landed(w.api) <= 1, `${name}: at most one write`);
    }
    if (last !== undefined) assert.ok(said?.stdout === last, `${name}: the last step's answer`);
    try {
      await settled(w, writes);
    } catch (e) {
      e.message = `${name}: ${e.message}`;
      throw e;
    }
  }
});

test("submit: one write and recorded, then each line in the order rule 5 gives", async () => {
  const w = await world();
  w.approve();
  says(await w.submit(), 0, "recorded");
  w.api.assertWrites(1);
  const lines = activityOf(w.run).trim().split("\n").slice(-2);
  assert.match(lines[0], new RegExp(`^\\S+Z agent: sending ${w.digest} 1$`));
  assert.match(lines[1], new RegExp(`^\\S+Z agent: result ${w.digest} 1: recorded$`));
  assert.equal(w.locks().length, 1);
});

test("submit: sends nothing and logs nothing with no approval it may spend, or a lock there", async () => {
  const w = await world();
  const quiet = async (name) => {
    const before = activityOf(w.run);
    const answer = await w.submit();
    assert.ok(answer.stdout.startsWith("not sent: ") && answer.code === 3, name);
    assert.ok(activityOf(w.run) === before, `${name}: nothing logged`);
    return answer;
  };
  says(await quiet("no approval line"), 3, "not sent: no approval");
  logLine(w.run, `human: approve record ${w.digest} please`);
  logLine(w.run, `human: approve record ${w.digest.toUpperCase()}`);
  logLine(w.run, `agent: note approve record ${w.digest}`);
  appendFileSync(join(w.run, "activity.md"), `yesterday human: approve record ${w.digest}\n`);
  says(await quiet("lines of another form"), 3, "not sent: no approval");
  w.approve();
  writeFileSync(join(w.run, `confidential/pending/${w.digest}.1.sending`), "");
  says(await quiet("the lock is there"), 3, "not sent: already sending");
  w.approve();
  symlinkSync(join(base, "elsewhere"), join(w.run, `confidential/pending/${w.digest}.2.sending`));
  says(await quiet("a link at the lock"), 3, "not sent: already sending");
  w.approve();
  logLine(w.run, `agent: result ${w.digest} 3: refused`);
  says(await quiet("after a result line"), 3, "not sent: no approval");
  w.approve();
  logLine(w.run, `agent: sending ${w.digest} 4`);
  says(await quiet("after a sending line"), 3, "not sent: no approval");
  w.approve();
  rmSync(join(w.run, `confidential/pending/${w.digest}.json`));
  says(await quiet("nothing previewed"), 3, "not sent: no approval");
  w.api.assertWrites(0);
});

test("submit: an approval out of date sends nothing and is spent", async () => {
  const cases = [
    [
      "the record it replaces is no longer current",
      (w) =>
        w.s.record(1, "evidence", "alpha", [[1, 1]], EV("rejected"), { minute: 5, author: SECOND }),
    ],
    ["table B gives the concept another occurrence", (w) => w.s.report(2, ["alpha"], 6)],
    ["the settings differ", null],
  ];
  for (const [name, change] of cases) {
    const r = remote(CONFIDENTIAL);
    const w = await world({ clone: r.clone });
    w.approve();
    if (change === null) {
      write(r.work, { [POLICY_PATH]: policyText({ operators: [{ account: OWNER, from: 2 }] }) });
      git(r.work, "push", "-q", r.origin, "main");
    } else {
      change(w);
    }
    const answer = await w.submit();
    assert.ok(answer.stdout === "not sent: approve again\n" && answer.code === 3, name);
    assert.deepEqual(w.results(1), ["not sent: approve again"], name);
    w.api.assertWrites(0);
  }
});

test("submit: each source it cannot read now spends the approval, with no write", async () => {
  const failing =
    (name, said = { status: 1, stdout: "" }) =>
    (args) =>
      args.includes(name) ? said : undefined;
  const cases = [
    ["git unavailable", { gitAnswer: failing("fetch") }],
    ["reporting policy unavailable", { gitAnswer: failing("cat-file") }],
    [
      "git history shallow",
      { gitAnswer: failing("--is-shallow-repository", { status: 0, stdout: "true\n" }) },
    ],
    ["login unavailable", { gh: { status: 1, stdout: "" } }],
    ["login unavailable", { user: { status: 500, headers: {}, body: {} } }],
    ["Reporting destination unavailable", { repos: { status: 301, headers: {}, body: {} } }],
  ];
  for (const [reason, { user, repos, ...opts }] of cases) {
    const w = await world();
    w.approve();
    if (user || repos) {
      w.api.behave.request = (req, real) =>
        req.path === "/user" && user
          ? user
          : req.path.startsWith("/user/repos") && repos
            ? repos
            : real();
    }
    says(await w.submit(opts), 3, `not sent: ${reason}`);
    assert.deepEqual(w.results(1), [`not sent: ${reason}`], reason);
    assert.ok(!activityOf(w.run).includes(" agent: sending "), `${reason}: no sending line`);
    w.api.assertWrites(0);
  }
});

test("submit: a record that counts as written answers recorded with no call; nothing else does", async () => {
  const cases = [
    ["as the login wrote it", {}, "recorded", 0],
    ["edited", { edited: true }, "recorded", 1],
    ["by an account that is not approved", { author: OTHER }, "recorded", 1],
    // Its copy is now the current record, so the approval is out of date.
    ["by another approved account", { author: SECOND }, "not sent: approve again", 0],
    ["on another Report issue", { issue: 2 }, "recorded", 1],
  ];
  for (const [name, placed, outcome, writes] of cases) {
    const w = await world({ extra: (s) => s.report(2, ["beta"], 2) });
    place(w, placed);
    w.approve();
    says(await w.submit(), SUBMIT_CODES[outcome], outcome);
    assert.equal(landed(w.api), writes, name);
  }
});
const SUBMIT_CODES = { recorded: 0, "not sent: approve again": 3 };

// Puts the previewed record on the destination as a comment, as one of the
// cases of "counts as written" has it.
function place(w, { author = OWNER, issue = 1, edited = false, id, minute = 50 }) {
  const time = T0 + minute * MINUTE;
  addComment(w.api, ISSUE_BASE + issue, {
    id: id ?? 271828000 + issue,
    body: recordBody(w.stored().record),
    author,
    time,
    updated: edited ? time + MINUTE : time,
  });
}

test("rebuild: settles a pending approval only as rule 5 says", async () => {
  const cases = [
    ["written by the login on its issue", {}, ["recorded"]],
    ["edited", { edited: true }, []],
    ["by an account that is not approved", { author: OTHER }, []],
    ["by another approved account", { author: SECOND }, ["written by another account"]],
    ["on another Report issue", { issue: 2 }, []],
  ];
  for (const [name, placed, results] of cases) {
    const w = await world({ extra: (s) => s.report(2, ["beta"], 2) });
    w.approve();
    const at = STOPS["after the sending line"](w.api);
    w.submit();
    await at;
    place(w, placed);
    const answer = await w.rebuild();
    const pending = results.length === 0 ? "yes" : "no";
    assert.ok(answer.stdout.endsWith(`pending approval: ${pending}\n`), name);
    assert.deepEqual(w.results(1), results, name);
  }
});

test("rebuild: approved again, then recorded once a later approval writes the record", async () => {
  const w = await world();
  w.approve();
  const at = STOPS["holding only the lock"](w.api);
  w.submit();
  await at;
  w.approve();
  says(await w.submit({ gh: { status: 1, stdout: "" } }), 3, "not sent: login unavailable");
  says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
  assert.deepEqual(w.results(1), ["approved again"]);
  w.approve();
  says(await w.submit(), 0, "recorded");
  says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
  assert.deepEqual(w.results(1), ["approved again", "recorded"]);
  assert.deepEqual(w.results(2), ["not sent: login unavailable"]);
  w.api.assertWrites(1);
});

test("rebuild: settles a pending approval whose stored preview is gone by the comment's digest", async () => {
  const cases = [
    ["a write landed", "after the write landed", null, ["recorded"]],
    ["no write, then a drop", "holding only the lock", "drop", ["dropped"]],
    ["no write, then a later result", "holding only the lock", "again", ["approved again"]],
    ["no write and nothing after", "holding only the lock", null, []],
  ];
  for (const [name, stop, then, results] of cases) {
    for (const gone of ["missing", "not one preview wrote"]) {
      const w = await world();
      w.approve();
      const at = STOPS[stop](w.api);
      w.submit();
      await at;
      const stored = join(w.run, `confidential/pending/${w.digest}.json`);
      if (gone === "missing") rmSync(stored);
      else writeFileSync(stored, "{}\n");
      if (then === "drop") w.drop(1);
      if (then === "again") {
        w.approve();
        logLine(w.run, `agent: result ${w.digest} 2: not sent: login unavailable`);
      }
      const answer = await w.rebuild();
      const pending = results.length === 0 ? "yes" : "no";
      assert.ok(answer.stdout.endsWith(`pending approval: ${pending}\n`), `${name}, ${gone}`);
      assert.deepEqual(w.results(1), results, `${name}, ${gone}`);
    }
  }
});

test("rebuild: with no stored preview, another approved account's copy is written by another account", async () => {
  const w = await world();
  w.approve();
  const at = STOPS["holding only the lock"](w.api);
  w.submit();
  await at;
  place(w, { author: SECOND });
  rmSync(join(w.run, `confidential/pending/${w.digest}.json`));
  says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
  assert.deepEqual(w.results(1), ["written by another account"]);
});

test("submit: an approval dropped before anything was sent is never spent", async () => {
  const w = await world();
  w.approve();
  w.drop(1);
  const before = activityOf(w.run);
  says(await w.submit(), 3, "not sent: no approval");
  assert.ok(activityOf(w.run) === before, "nothing logged");
  assert.deepEqual(w.locks(), []);
  w.api.assertWrites(0);
});

test("the run folder: a mode is refused only where the platform keeps modes", () => {
  const run = runFolder();
  mkdirSync(join(run, "confidential"), { mode: 0o700 });
  chmodSync(join(run, "confidential"), 0o755);
  assert.throws(() => checkFolders(placesOf(run)), undefined, "refused here");
  assert.throws(() => checkFolders(placesOf(run), true));
  assert.doesNotThrow(() => checkFolders(placesOf(run), false), "no mode is refused without them");
  rmSync(join(run, "confidential"), { recursive: true });
  symlinkSync(base, join(run, "confidential"));
  assert.throws(() => checkFolders(placesOf(run), false), undefined, "a link is still refused");
});

test("submit: a drop or a result that comes in while it reads its sources stops the send", async () => {
  const rounds = {
    "a drop": [(w) => w.drop(1), ["not sent: approve again"]],
    "a drop and a rebuild": [
      async (w) => {
        w.drop(1);
        says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
      },
      ["dropped", "not sent: approve again"],
    ],
    // No drop: a later approval's result settles this one as approved again.
    "a later result and a rebuild": [
      async (w) => {
        w.approve();
        logLine(w.run, `agent: result ${w.digest} 2: not sent: login unavailable`);
        says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
      },
      ["approved again", "not sent: approve again"],
    ],
  };
  for (const [name, [comeIn, results]] of Object.entries(rounds)) {
    const w = await world();
    w.approve();
    w.api.behave.request = async (req, real) => {
      if (!req.path.includes("/issues?")) return real();
      delete w.api.behave.request;
      await comeIn(w);
      return real();
    };
    says(await w.submit(), 3, "not sent: approve again");
    assert.deepEqual(w.results(1), results, name);
    assert.ok(!activityOf(w.run).includes(" agent: sending "), `${name}: no sending line`);
    w.api.assertWrites(0);
  }
});

test("submit: a rebuild that finds the record written while it reads its sources leaves it recorded", async () => {
  const w = await world();
  place(w, {});
  const body = recordBody(w.stored().record);
  w.approve();
  // The copy is hidden from submit's own reads, and seen by the rebuild between them.
  let hide = true;
  let once = false;
  w.api.behave.request = async (req, real) => {
    if (!once && req.path.includes("/issues?")) {
      once = true;
      hide = false;
      says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
      hide = true;
    }
    const got = await real();
    if (hide && Array.isArray(got.body)) got.body = got.body.filter((c) => c?.body !== body);
    return got;
  };
  says(await w.submit(), 0, "recorded");
  assert.deepEqual(w.results(1), ["recorded", "recorded"]);
  assert.ok(!activityOf(w.run).includes(" agent: sending "), "no sending line");
  w.api.assertWrites(0);
});

test("rebuild: a landed write of a dropped approval is recorded whatever came after the drop", async () => {
  const w = await world();
  w.approve();
  const at = STOPS["after the write landed"](w.api);
  w.submit();
  await at;
  logLine(w.run, `agent: result ${w.digest} 1: dropped`);
  logLine(w.run, `agent: result ${w.digest} 1: unconfirmed`);
  says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
  assert.deepEqual(w.results(1), ["dropped", "unconfirmed", "recorded"]);
  says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
  assert.deepEqual(w.results(1), ["dropped", "unconfirmed", "recorded"], "recorded once");
});

test("submit: the lock, its folder and the sending line are synced to disk before the write", async () => {
  const w = await world();
  w.approve();
  const order = [];
  const real = fs.fsyncSync;
  fs.fsyncSync = (fd) => {
    order.push(fs.fstatSync(fd).ino);
    return real(fd);
  };
  syncBuiltinESMExports();
  w.api.behave.request = (req, answer) => {
    if (req.method === "POST") order.push("POST");
    return answer();
  };
  try {
    says(await w.submit(), 0, "recorded");
  } finally {
    fs.fsyncSync = real;
    syncBuiltinESMExports();
  }
  const ino = (path) => statSync(join(w.run, path)).ino;
  const post = order.indexOf("POST");
  assert.ok(post > 0, "one write");
  for (const path of [
    `confidential/pending/${w.digest}.1.sending`,
    "confidential/pending",
    "activity.md",
  ]) {
    const at = order.indexOf(ino(path));
    assert.ok(at !== -1 && at < post, `${path} synced before the write`);
  }
});

test("rebuild and submit: the login's own copy counts as written though another account wrote the record first", async () => {
  const w = await world();
  w.approve();
  const at = STOPS["holding only the lock"](w.api);
  w.submit();
  await at;
  place(w, { author: SECOND, id: 271828011, minute: 50 });
  place(w, { author: OWNER, id: 271828012, minute: 51 });
  says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
  assert.deepEqual(w.results(1), ["recorded"]);
  w.approve();
  says(await w.submit(), 0, "recorded");
  assert.equal(landed(w.api), 0, "no call");
  const other = await world({ extra: (s) => s.report(2, ["beta"], 2) });
  other.approve();
  const stop = STOPS["holding only the lock"](other.api);
  other.submit();
  await stop;
  place(other, { author: SECOND, id: 271828011, minute: 50 });
  place(other, { author: OWNER, id: 271828012, minute: 51, issue: 2 });
  await other.rebuild();
  assert.deepEqual(other.results(1), ["written by another account"], "not on the stored issue");
});

test("rebuild: a rebuild.json that parses but is no board stops it before any source is read", async () => {
  const w = await world();
  for (const text of ['{"x":1}\n', "[]\n", '{"version":2,"rows":[]}\n', "null\n"]) {
    rmSync(join(w.run, "confidential/rebuild.json"));
    writeFileSync(join(w.run, "confidential/rebuild.json"), text, { mode: 0o600 });
    const answer = await w.rebuild();
    assert.ok(answer.code === 1 && answer.stderr === "response-source: failed\n");
    assert.equal(answer.calls.length + answer.fetches.length, 0, "no source read");
  }
});

test("the ledger's ids: only the rows of its first table", () => {
  const table = "| Concept id | Status |\n| --- | --- |\n| `alpha` | fixed |\n";
  assert.deepEqual([...ledgerIds(`# Ledger\n\n${table}`)], ["alpha"]);
  const legend = "\n| Status | Means |\n| --- | --- |\n| beta | a legend row |\n";
  assert.deepEqual([...ledgerIds(`${table}${legend}`)], ["alpha"], "a later table names no id");
  assert.deepEqual([...ledgerIds(`${table}\n| beta | after the table |\n`)], ["alpha"]);
  assert.deepEqual([...ledgerIds("| beta | prose |\n\n" + table)], ["alpha"], "before the table");
  assert.deepEqual([...ledgerIds("| beta | no separator |\n| gamma | x |\n")], [], "no table");
  assert.deepEqual([...ledgerIds("")], []);
});

test("preview: makes no folder before it has a record to store", async () => {
  const run = runFolder();
  const empty = await call(sharedClone, ["preview", "--run", run, "--draft", "d.json"], {
    now: tick,
  });
  says(empty, 4, "refused: draft not valid");
  assert.deepEqual(readdirSync(run), [], "no confidential/");
  mkdirSync(join(run, "confidential/drafts"), { recursive: true, mode: 0o700 });
  chmodSync(join(run, "confidential"), 0o700);
  writeFileSync(join(run, "confidential/drafts/d.json"), JSON.stringify(DRAFT), { mode: 0o600 });
  const priv = await call(remote({ [POLICY_PATH]: PRIVATE }).clone, [
    "preview",
    "--run",
    run,
    "--draft",
    "d.json",
  ]);
  says(priv, 4, "refused: outside the reporting policy");
  assert.deepEqual(readdirSync(join(run, "confidential")), ["drafts"], "no other folder");
});

test("rebuild: writes rule 3's files, 0700 folders and 0600 files, from the bodies already read", async () => {
  const w = await world({ extra: (s) => s.report(2, ["alpha", "beta"], 2) });
  const answer = await w.rebuild();
  const conf = join(w.run, "confidential");
  for (const d of ["", "findings", "drafts", "pending"]) {
    assert.equal(statSync(join(conf, d)).mode & 0o777, 0o700, `confidential/${d}`);
  }
  for (const f of [
    "rebuild.json",
    "findings/alpha.md",
    "findings/beta.md",
    `pending/${w.digest}.json`,
  ]) {
    assert.equal(statSync(join(conf, f)).mode & 0o777, 0o600, f);
  }
  const alpha = readFileSync(join(conf, "findings/alpha.md"), "utf8");
  assert.ok(alpha.startsWith("# alpha\n\n## report 2026-01-01 F1\n\n**Title**\n"));
  assert.ok(alpha.includes("## report 2026-01-01 F1") && alpha.split("## report ").length === 3);
  assert.ok(alpha.includes(`${PLANTED_TEXT} evidence`), "the finding's fields");
  assert.ok(!alpha.includes("Concept id"), "only the finding's fields");
  const listings = answer.fetches.filter((f) => /\/issues\?state=all/.test(f.url));
  assert.ok(listings.length > 0);
  assert.ok(
    !answer.fetches.some((f) => /\/issues\/\d+(?:\?|$)/.test(new URL(f.url).pathname)),
    "no second request for an issue's body",
  );
  const rows = JSON.parse(readFileSync(join(conf, "rebuild.json"), "utf8")).rows;
  rmSync(w.run, { recursive: true });
  mkdirSync(w.run);
  await w.rebuild();
  const again = JSON.parse(readFileSync(join(conf, "rebuild.json"), "utf8")).rows;
  assert.ok(same(rows, again), "a deleted run folder gives the same rows");
});

test("rebuild: a link at a file's place is replaced, never followed; one at a folder stops it", async () => {
  const w = await world();
  const conf = join(w.run, "confidential");
  const outside = join(base, `outside${made}`);
  writeFileSync(outside, "kept");
  rmSync(join(conf, "rebuild.json"));
  rmSync(join(conf, "findings/alpha.md"));
  symlinkSync(outside, join(conf, "rebuild.json"));
  symlinkSync(outside, join(conf, "findings/alpha.md"));
  assert.equal((await w.rebuild()).code, 1, "a link at rebuild.json is not read");
  rmSync(join(conf, "rebuild.json"));
  says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
  assert.ok(readFileSync(outside, "utf8") === "kept", "the link's target is untouched");
  assert.ok(lstatSync(join(conf, "findings/alpha.md")).isFile(), "the link itself is replaced");
  const run2 = runFolder();
  symlinkSync(base, join(run2, "confidential"));
  const linked = await call(sharedClone, ["rebuild", "--run", run2], { api: w.api, now: tick });
  assert.ok(linked.code === 1 && linked.stderr === "response-source: failed\n");
  const run3 = runFolder();
  mkdirSync(join(run3, "confidential"), { mode: 0o755 });
  assert.equal(
    (await call(sharedClone, ["rebuild", "--run", run3], { api: w.api, now: tick })).code,
    1,
  );
  const run4 = runFolder();
  symlinkSync(outside, join(run4, "activity.md"));
  assert.equal(
    (await call(sharedClone, ["rebuild", "--run", run4], { api: w.api, now: tick })).code,
    1,
  );
  assert.ok(readFileSync(outside, "utf8") === "kept");
});

test("rebuild: a source it cannot read is not checked, and writes nothing", async () => {
  const w = await world();
  const before = snapshot(w.run);
  const cases = [
    ["login unavailable", { gh: { status: 1, stdout: "" } }],
    ["git unavailable", { gitAnswer: (a) => (a.includes("fetch") ? { status: 1 } : undefined) }],
  ];
  for (const [reason, opts] of cases) {
    says(await w.rebuild(opts), 3, `not checked: ${reason}`);
    assert.ok(snapshot(w.run) === before, `${reason}: nothing written`);
  }
  w.api.behave.request = (req, real) =>
    req.path === "/user" ? { status: 302, headers: {}, body: {} } : real();
  says(await w.rebuild(), 3, "not checked: login unavailable");
  w.api.behave.request = (req, real) =>
    req.path.includes("/issues?") ? { status: 500, headers: {}, body: {} } : real();
  says(await w.rebuild(), 3, "not checked: Reporting destination unavailable");
  assert.ok(snapshot(w.run) === before, "nothing written");
});

test("preview: prints the body, what it covers and replaces, and the digest, and stores it", async () => {
  const w = await world({
    extra: (s) => s.record(1, "evidence", "alpha", [[1, 1]], EV("rejected"), { minute: 3 }),
  });
  const { answer, digest } = await w.preview();
  assert.equal(answer.code, 0);
  const lines = answer.stdout.split("\n");
  const at = lines.findIndex((l) => l.startsWith("covers: "));
  const shownBody = lines.slice(0, at).join("\n");
  assert.equal(
    createHash("sha256").update(shownBody).digest("hex"),
    digest,
    "the digest of the body shown",
  );
  assert.equal(lines[at], `covers: report 2026-01-01 F1, issue ${ISSUE_BASE + 1}`);
  assert.ok(lines[at + 1].startsWith("replaces: <!-- agent-kit-response "), "the replaced body");
  const stored = JSON.parse(
    readFileSync(join(w.run, `confidential/pending/${digest}.json`), "utf8"),
  );
  assert.equal(stored.issue, ISSUE_BASE + 1);
  assert.ok(stored.record.replaces !== null && stored.settings.source === SOURCE);
  const fresh = await world({ extra: (s) => s.report(2, ["alpha"], 2) });
  const first = await fresh.preview();
  assert.match(first.answer.stdout, /\nreplaces: nothing\ndigest: [0-9a-f]{64}\n$/);
  assert.equal(fresh.stored().issue, ISSUE_BASE + 1, "the first occurrence's Report issue");
});

test("preview: a close replaces the latest close, applied or not", async () => {
  let failed;
  const w = await world({
    extra: (s) => {
      s.record(1, "evidence", "alpha", [[1, 1]], EV("confirmed"), { minute: 2 });
      failed = s.record(1, "close", "alpha", [[1, 1]], CLOSE("released"), { minute: 3 });
    },
    draft: { concept: "alpha", kind: "close", values: CLOSE("fixed") },
  });
  assert.equal(w.stored().record.replaces, failed, "the incomplete close is the latest");
});

test("the run's places: a concept id, draft name or digest of another form names no file", () => {
  const places = placesOf("run");
  assert.equal(places.finding("alpha"), "run/confidential/findings/alpha.md");
  for (const bad of ["../x", "a/b", "A", "", "-a", "a".repeat(201)]) {
    assert.throws(() => places.finding(bad), undefined, "a concept id");
  }
  for (const bad of ["../x", "a/b", ".x", ""]) assert.throws(() => places.draft(bad));
  for (const bad of ["../x", "A".repeat(64), "a".repeat(63)]) {
    assert.throws(() => places.pending(bad));
    assert.throws(() => places.lock(bad, 1));
  }
  assert.throws(() => places.lock("a".repeat(64), 0));
  assert.throws(() => places.lock("a".repeat(64), 1.5));
});

test("preview: refuses a draft it cannot build, a concept not on the board, and on each source", async () => {
  const w = await world();
  const refused = async (draft, reason, opts) => {
    const { answer } = await w.preview(draft, opts);
    says(answer, 4, `refused: ${reason}`);
  };
  await refused({ concept: "alpha", kind: "evidence" }, "draft not valid");
  await refused({ ...DRAFT, kind: "nothing" }, "draft not valid");
  await refused({ ...DRAFT, values: { outcome: "maybe", rationale: "" } }, "draft not valid");
  await refused({ ...DRAFT, concept: "Not-Kebab" }, "draft not valid");
  await refused({ ...DRAFT, concept: "gamma" }, "concept not on the board");
  await refused(DRAFT, "login unavailable", { gh: { status: 1, stdout: "" } });
  await refused(DRAFT, "git unavailable", {
    gitAnswer: (a) => (a.includes("fetch") ? { status: 1 } : undefined),
  });
  const priv = await call(remote({ [POLICY_PATH]: PRIVATE }).clone, [
    "preview",
    "--run",
    w.run,
    "--draft",
    "d.json",
  ]);
  says(priv, 4, "refused: outside the reporting policy");
  w.api.assertWrites(0);
});

test("the finding text: only a body whose marker is the delivery's and whose content fits", () => {
  const subject = subjectOf({ concepts: ["alpha", "beta"] });
  const good = reportBodyOf({ delivery: delivery(1), digest: digestOf(1), subject });
  assert.equal(findingOf(good, delivery(1), 2)?.[0]?.label, "Title");
  const broken = {
    "another delivery": [good, delivery(2), 1],
    "no such finding": [good, delivery(1), 3],
    "content changed": [good.replace("finding 1", "finding 9"), delivery(1), 1],
    "no marker": [good.split("\n").slice(1).join("\n"), delivery(1), 1],
    "not a string": [null, delivery(1), 1],
  };
  for (const [name, [body, d, n]] of Object.entries(broken)) {
    assert.equal(findingOf(body, d, n), null, name);
  }
  const result = {
    rows: [{ concept: "alpha", occurrences: [{ issue: 7, finding: 1, time: T0 }] }],
  };
  const destination = { issues: [{ number: 7, result: "report", delivery: delivery(1) }] };
  assert.ok(findingTexts(result, destination, new Map([[7, good]]))[0].text.startsWith("# alpha"));
  for (const bodies of [new Map(), new Map([[7, false]]), new Map([[7, good.replace("F", "f")]])]) {
    assert.equal(
      findingTexts(result, destination, bodies)[0].text,
      null,
      "held: report unreadable",
    );
  }
});

test("submit: refused when the stored issue is not the record's first Report issue, with no write", async () => {
  const w = await world({ extra: (s) => s.report(2, ["beta"], 2) });
  const path = join(w.run, `confidential/pending/${w.digest}.json`);
  writeFileSync(path, `${JSON.stringify({ ...w.stored(), issue: ISSUE_BASE + 2 })}\n`);
  w.approve();
  says(await w.submit(), 5, "refused");
  assert.deepEqual(w.results(1), ["refused"]);
  w.api.assertWrites(0);
});

test("submit: unconfirmed when the create or its read-back fails, and only the comment makes it recorded", async () => {
  const cases = {
    "the create answers 500": [(req) => req.method === "POST", 0],
    "the read-back answers 500": [
      (req) => /^\/repos\/[^?]+\/issues\/comments\/\d+$/.test(req.path),
      1,
    ],
  };
  for (const [name, [fails, writes]] of Object.entries(cases)) {
    const w = await world();
    w.approve();
    w.api.behave.request = (req, real) =>
      fails(req) ? { status: 500, headers: {}, body: {} } : real();
    says(await w.submit(), 6, "unconfirmed");
    delete w.api.behave.request;
    assert.deepEqual(w.results(1), ["unconfirmed"], name);
    assert.equal(landed(w.api), writes, name);
    says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: no");
    assert.deepEqual(w.results(1), ["unconfirmed"], `${name}: rebuild settles nothing`);
    w.approve();
    const again = await w.submit();
    assert.equal(landed(w.api), 1, `${name}: one write in all`);
    assert.deepEqual(w.results(2), ["recorded"], name);
    assert.ok(again.code === 0, name);
  }
});

test("submit: a throw after the sending line is unconfirmed, never not sent", async () => {
  const w = await world();
  w.approve();
  const body = recordBody(w.stored().record);
  const activity = join(w.run, "activity.md");
  // Armed once the sending line is synced; then hashing the body throws, as a
  // fault inside the one call would, outside any of submitRecord's own catches.
  let armed = false;
  const [realSync, realHash] = [fs.fsyncSync, crypto.createHash];
  fs.fsyncSync = (fd) => {
    realSync(fd);
    if (fs.fstatSync(fd).ino === statSync(activity).ino) {
      armed ||= readFileSync(activity, "utf8").includes(` agent: sending ${w.digest} 1\n`);
    }
  };
  crypto.createHash = (...args) => {
    const hash = realHash(...args);
    const update = hash.update.bind(hash);
    hash.update = (data, ...rest) => {
      if (armed && data === body) {
        armed = false;
        throw new Error("a fault after the sending line");
      }
      return update(data, ...rest);
    };
    return hash;
  };
  syncBuiltinESMExports();
  let answer;
  try {
    answer = await w.submit();
  } finally {
    [fs.fsyncSync, crypto.createHash] = [realSync, realHash];
    syncBuiltinESMExports();
  }
  says(answer, 6, "unconfirmed");
  assert.deepEqual(w.results(1), ["unconfirmed"]);
  w.api.assertWrites(0);
});

test("rebuild: a result of an earlier approval never settles a later one still pending", async () => {
  const w = await world();
  w.approve();
  says(await w.submit({ gh: { status: 1, stdout: "" } }), 3, "not sent: login unavailable");
  w.approve();
  const at = STOPS["after the sending line"](w.api);
  w.submit();
  await at;
  says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: yes");
  assert.deepEqual(w.results(2), []);
  assert.deepEqual(w.results(1), ["not sent: login unavailable"]);
});

// Rule 7: each source alone, at every command. Nothing moves: the run folder
// is as it was, `rebuild.json` included, but for the one result line and the
// lock of the approval `submit` spends.
const FAILING = {
  fetch: (a) => (a.includes("fetch") ? { status: 1, stdout: "" } : undefined),
  "cat-file": (a) => (a.includes("cat-file") ? { status: 1, stdout: "" } : undefined),
  shallow: (a) =>
    a.includes("--is-shallow-repository") ? { status: 0, stdout: "true\n" } : undefined,
};
const SOURCE_CASES = [
  ["reporting policy unavailable", { gitAnswer: FAILING["cat-file"] }, "not checked"],
  ["git unavailable", { gitAnswer: FAILING.fetch }, "not checked"],
  ["git history shallow", { gitAnswer: FAILING.shallow }, "confidential"],
  ["login unavailable", { gh: { status: 1, stdout: "" } }, "confidential"],
  ["login unavailable", { user: { status: 401, headers: {}, body: {} } }, "confidential"],
  [
    "Reporting destination unavailable",
    { listing: { status: 500, headers: {}, body: {} } },
    "confidential",
  ],
];
// Only rebuild and submit ask `GET /user`.
const ASKS_USER = new Set(["rebuild", "submit"]);

test("rule 7: each source it cannot read alone, at every command, moves nothing", async () => {
  for (const [reason, { user, listing, ...opts }, policy] of SOURCE_CASES) {
    const w = await world();
    w.approve();
    const before = snapshot(w.run);
    const kept = readFileSync(join(w.run, "confidential/rebuild.json"));
    w.api.behave.request = (req, real) =>
      req.path === "/user" && user
        ? user
        : req.path.includes("/issues?") && listing
          ? listing
          : real();
    const at = async (argv) => (user && !ASKS_USER.has(argv[0]) ? null : w.main(argv, opts));
    const name = `${reason}${user ? " (GET /user)" : ""}`;
    const pol = await at(POLICY);
    if (pol !== null && policy === "not checked") says(pol, 3, `not checked: ${reason}`);
    else if (pol !== null) says(pol, 0, "policy: confidential");
    const probe = await at(PROBE);
    if (probe !== null) says(probe, 3, `not checked: ${reason}`);
    says(await w.rebuild(opts), 3, `not checked: ${reason}`);
    const preview = await at(["preview", "--run", w.run, "--draft", "d.json"]);
    if (preview !== null) says(preview, 4, `refused: ${reason}`);
    assert.ok(snapshot(w.run) === before, `${name}: nothing written`);
    assert.ok(readFileSync(join(w.run, "confidential/rebuild.json")).equals(kept), name);
    says(await w.submit(opts), 3, `not sent: ${reason}`);
    assert.deepEqual(w.results(1), [`not sent: ${reason}`], name);
    assert.deepEqual(w.locks(), [1], `${name}: the approval is spent`);
    const folder = join(w.run, "confidential/pending");
    const lock = join(folder, `${w.digest}.1.sending`);
    const others = (text) =>
      text
        .split("\n")
        .filter(
          (l) => ![join(w.run, "activity.md"), folder, lock].some((f) => l.startsWith(`${f}:`)),
        )
        .join("\n");
    assert.ok(others(snapshot(w.run)) === others(before), `${name}: only the result line`);
    w.api.assertWrites(0);
  }
});

test("rule 7: a row the policy no longer reaches moves nothing", async () => {
  const r = remote(CONFIDENTIAL);
  const w = await world({ clone: r.clone });
  w.approve();
  const at = STOPS["holding only the lock"](w.api);
  w.submit();
  await at;
  const push = (text) => {
    write(r.work, { [POLICY_PATH]: text });
    git(r.work, "push", "-q", r.origin, "main");
  };
  const conf = join(w.run, "confidential");
  const before = snapshot(w.run);
  push(PRIVATE);
  says(await w.rebuild(), 0, "policy: private");
  const { answer } = await w.preview();
  says(answer, 4, "refused: outside the reporting policy");
  push(policyText({ destination: { id: DESTINATION + 1 } }));
  says(await w.rebuild(), 3, "not checked: Reporting destination unavailable");
  const keep = (text) =>
    text
      .split("\n")
      .filter((l) => !l.includes("drafts"))
      .join("\n");
  assert.ok(keep(snapshot(w.run)) === keep(before), "no confidential file moved");
  push(policyText({ source: SOURCE + 1 }));
  says(await w.rebuild(), 0, "Reporting destination: checked", "pending approval: yes");
  const result = JSON.parse(readFileSync(join(conf, "rebuild.json"), "utf8"));
  assert.equal(result.rows.length, 0, "no row of another source");
  assert.deepEqual(result.differences, [{ concept: "alpha", change: "missing" }]);
  assert.ok(lstatSync(join(conf, "findings/alpha.md")).isFile(), "its finding is kept");
  assert.deepEqual(w.results(1), [], "its approval stays pending");
  w.approve();
  says(await w.submit(), 3, "not sent: approve again");
  w.api.assertWrites(0);
});

test("rule 8: an Execution entry with no Report issue changes nothing through rebuild", async () => {
  const results = [
    [{ state: "clean" }, undefined],
    [{ state: "report-expected" }, undefined],
    [
      { state: "no-valid-result", reason: "run-not-completed" },
      { state: "stopped", limit: "turns" },
    ],
    [{ state: "no-valid-result", reason: "nothing-handed-over" }, null],
    [{ state: "no-valid-result", reason: "transfer-refused" }, null],
  ];
  const close = (s) => {
    s.record(1, "evidence", "alpha", [[1, 1]], EV("confirmed"), { minute: 2 });
    s.record(1, "release", "alpha", [[1, 1]], { tag: "v1", rationale: "" }, { minute: 3 });
    s.record(1, "close", "alpha", [[1, 1]], CLOSE("released"), { minute: 4 });
  };
  const resultOf = (w) =>
    JSON.parse(readFileSync(join(w.run, "confidential/rebuild.json"), "utf8"));
  const base = resultOf(await world({ extra: close }));
  const closed = (out) => out.rows[0].records.find((r) => r.kind === "close").result;
  assert.ok(!base.rows[0].final && closed(base) !== "applied");
  for (const [result, completion] of results) {
    const path = `executions/${delivery(50)}.json`;
    const w = await world({
      extra: (s) => {
        close(s);
        const subject = subjectOf({ concepts: ["alpha"] });
        s.api.files.set(
          path,
          entryBytesOf({
            delivery: delivery(50),
            digest: digestOf(50),
            subject,
            result,
            completion,
          }),
          { by: PUBLISHER },
        );
      },
    });
    const out = resultOf(w);
    const name = `${result.state} ${result.reason ?? ""}`;
    assert.ok(same(out.rows, base.rows), `${name}: the same rows`);
    assert.ok(same(out.findings, base.findings), `${name}: the same findings`);
    assert.ok(same(out.waiting, base.waiting), `${name}: the same waiting`);
    assert.equal(closed(out), closed(base), name);
    assert.ok(!w.api.log.some((l) => l.includes(delivery(50))), `${name}: no request names it`);
  }
});

// Every file under `dir`, with its text, but Git's own folder.
function filesOf(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) out.push({ path: p, text: readFileSync(p, "utf8") });
    }
  };
  walk(dir);
  return out;
}

test("no planted token, finding text or id reached any output, argument, environment or file", () => {
  // Every command ran, with each exit it can give, so each output was searched.
  for (const c of [
    "policy:0",
    "policy:3",
    "probe:0",
    "probe:3",
    "rebuild:0",
    "rebuild:3",
    "rebuild:1",
    "preview:0",
    "preview:4",
    "submit:0",
    "submit:3",
    "submit:5",
    "submit:6",
    "policy:2",
  ]) {
    assert.ok(commands.has(c), `a command ran with ${c}`);
  }
  assert.ok(printed.length > 0 && spawned.length > 0);
  const ids = [String(DESTINATION), String(PUBLISHER), delivery(1), delivery(2), digestOf(1)];
  const issues = [String(ISSUE_BASE + 1), String(ISSUE_BASE + 2)];
  const planted = [TOKEN, PLANTED_TEXT, ...ids];
  for (const text of printed) {
    for (const p of [...planted, ...issues, String(COMMENT_BASE).slice(0, 5)]) {
      assert.ok(!text.includes(p), "an output holds a planted value");
    }
  }
  // Outside confidential/, the run folder holds only activity.md's fixed lines,
  // and no file anywhere in it holds the token.
  assert.ok(RUN_FILES.size > 0);
  let outside = 0;
  for (const run of RUN_FILES) {
    for (const { path, text } of filesOf(run)) {
      assert.ok(!text.includes(TOKEN), "a file holds the token");
      if (path.startsWith(join(run, "confidential/"))) continue;
      outside += 1;
      assert.ok(path === join(run, "activity.md"), "only activity.md outside confidential/");
      for (const p of [...planted, ...issues]) {
        assert.ok(!text.includes(p), "activity.md holds a planted value");
      }
    }
  }
  assert.ok(outside > 0);
  for (const c of spawned) {
    const seen = JSON.stringify([c.command, c.args, c.opts.env ?? {}]);
    for (const p of [...planted, ...issues]) {
      assert.ok(
        !seen.includes(p),
        "a spawned command's arguments or environment hold a planted value",
      );
    }
  }
});
