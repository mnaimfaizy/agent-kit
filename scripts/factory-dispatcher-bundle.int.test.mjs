// The built sweep bundle, as a Consumer's Dispatcher runs it. Over every sweep
// fixture a missing and a private reporting policy change nothing against a
// bundle that reads none; and run by node in a fresh Git repository with
// nothing beside it, it reads each kind of policy, and the Caller, from the
// commit alone.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { buildBundle, BUNDLE_PATH, ENTRY, REPO_ROOT } from "../cli/src/factory/bundle.mjs";
import { SECURITY_START_NOTICES as NOTICES } from "../cli/src/factory/sweep/security-starts.mjs";
import { gitHolding, loadBundle, sweepFixture } from "./factory-bundle-driver.mjs";
import { KEYS, OTHER, PRIVATE_TEXT, keyOf, policyText } from "./reporting-eligibility-fixtures.mjs";

const FIXTURES = fileURLToPath(new URL("./fixtures/factory/sweep/", import.meta.url));
const PRELOAD = fileURLToPath(new URL("./factory-gh-preload.mjs", import.meta.url));
const BUNDLE = join(REPO_ROOT, BUNDLE_PATH);

const refuseStarts = (call) =>
  call.path.endsWith("/dispatches")
    ? { status: 1, stdout: "", stderr: "gh: Server Error (HTTP 500)" }
    : undefined;

test("over every sweep fixture, a missing or private policy leaves the calls, the log and the exit code as they are with none read", () => {
  const given = "{ ...io, reporting: sweepReporting() }";
  const withNoPolicy = buildBundle({
    entry: ENTRY,
    read: (path) => {
      const text = readFileSync(join(REPO_ROOT, path), "utf8");
      if (path !== ENTRY) return text;
      assert.equal(text.split(given).length, 2);
      // With no `reporting` at all the sweep would read the policy by the API.
      return text.replace(given, '{ ...io, reporting: { delivery: () => "absent" } }');
    },
  });
  const plain = loadBundle(withNoPolicy);
  const built = loadBundle(readFileSync(BUNDLE, "utf8"));
  const noGit = () => assert.fail("this bundle reads no policy");
  const policies = { missing: undefined, private: PRIVATE_TEXT };
  let starts = 0;
  let failed = 0;
  for (const name of readdirSync(FIXTURES).filter((f) => f.endsWith(".json"))) {
    const fixture = JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
    for (const onCall of [undefined, refuseStarts]) {
      const expected = sweepFixture(plain, fixture, { git: noGit, onCall });
      assert.deepEqual(expected.unknown, [], name);
      const text = JSON.stringify(expected);
      for (const [kind, policy] of Object.entries(policies)) {
        const got = sweepFixture(built, fixture, { git: gitHolding(policy), onCall });
        assert.ok(JSON.stringify(got) === text, `${name} with a ${kind} policy`);
      }
      starts += expected.calls.filter((c) =>
        c.join(" ").includes("factory-security.yml/disp"),
      ).length;
      failed += expected.exit === 1 ? 1 : 0;
    }
  }
  assert.ok(starts >= 20 && failed >= 20, `security starts ${starts}, failed sweeps ${failed}`);
});

let tmp;
let count = 0;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-dispatcher-"));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const POLICY = ".github/agent-kit/reporting-policy.json";
const CALLER = ".github/workflows/factory-security.yml";
const CALLER_TEXT =
  "on:\n  workflow_dispatch:\n    inputs:\n      issue:\n        required: true\n      head:\n        required: true\n      base:\n        required: true\n";
const HEAD = "a1".repeat(20);
const BASE = "b2".repeat(20);

function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args[0]} failed`);
  return r.stdout.trim();
}

/**
 * One run of the bundle in a repository whose commit holds it and `files`, with `working` written
 * over the tree afterwards. One task is in `checking`.
 */
function run({ files = {}, working = {}, env = {}, init = true } = {}) {
  const dir = join(tmp, `r${count++}`);
  const bundle = join(dir, BUNDLE_PATH);
  mkdirSync(dirname(bundle), { recursive: true });
  copyFileSync(BUNDLE, bundle);
  const put = (map) => {
    for (const [path, text] of Object.entries(map)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  put(files);
  if (init) {
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.name", "Test");
    git(dir, "config", "user.email", "test@example.invalid");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "init");
  }
  put(working);
  const state = join(tmp, `state${count}.json`);
  const output = join(tmp, `output${count}`);
  writeFileSync(output, "");
  const nowIso = new Date().toISOString();
  writeFileSync(
    state,
    JSON.stringify({
      nowIso,
      issues: [
        {
          number: 7,
          labels: ["factory:checking"],
          comments: [
            {
              id: 1,
              author: "github-actions[bot]",
              body: "<!-- factory:claim v=1 engine=workflow claim=b7 stage=build attempt=1 run=900 expires=2026-12-02T08:00:00Z released=done -->",
              createdAt: "2026-12-02T07:00:00Z",
            },
          ],
          pulls: [
            {
              number: 107,
              state: "OPEN",
              branch: "factory/7/attempt-1",
              head: HEAD,
              base: BASE,
              ci: "SUCCESS",
            },
          ],
        },
      ],
    }),
  );
  const child = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(PRELOAD).href, BUNDLE_PATH],
    {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        // Without a repository of its own, git must not find one above the folder.
        GIT_CEILING_DIRECTORIES: tmp,
        FACTORY_STAND_IN: state,
        GITHUB_REPOSITORY: "o/r",
        GITHUB_RUN_ID: "1001",
        GITHUB_EVENT_NAME: "schedule",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_REF: "refs/heads/main",
        GITHUB_WORKFLOW_REF: "o/r/.github/workflows/factory-dispatcher.yml@refs/heads/main",
        GITHUB_OUTPUT: output,
        AGENT_KIT_START_RECORDS: "1",
        AGENT_KIT_FACTORY_ENABLED: "true",
        AGENT_KIT_FACTORY_DAILY_TOKENS: "",
        ...env,
      },
    },
  );
  const seen = JSON.parse(readFileSync(`${state}.calls`, "utf8"));
  assert.deepEqual(seen.unknown, []);
  assert.equal(child.stderr, "");
  const started = (stage) => seen.dispatches.filter((d) => d.path.includes(`factory-${stage}.yml`));
  const said = Object.entries(NOTICES)
    .filter(([, text]) => child.stdout.includes(text))
    .map(([code]) => code);
  return { ...seen, status: child.status, started, said, output: readFileSync(output, "utf8") };
}

const CONFIDENTIAL = { [POLICY]: policyText(), [CALLER]: CALLER_TEXT };

function assertStopped(r, code) {
  assert.equal(r.status, 0);
  assert.deepEqual(r.said, [code]);
  assert.equal(r.output, "");
  assert.equal(r.started("security").length, 0);
  assert.equal(r.started("qa").length, 1);
  assert.ok(!r.comments[0].some((body) => body.includes("stage=security")));
}

test("in a repository that holds nothing but the bundle, a sweep starts the security Stage as today", () => {
  const r = run();
  assert.equal(r.status, 0);
  assert.deepEqual(r.said, []);
  assert.equal(r.output, "");
  const [start] = r.started("security");
  assert.deepEqual(start.headers, {});
  assert.deepEqual(Object.keys(start.fields), [
    "ref",
    "inputs[issue]",
    "inputs[attempt]",
    "inputs[claim]",
  ]);
});

test("a private policy changes nothing, whatever the working tree holds", () => {
  const r = run({ files: { [POLICY]: PRIVATE_TEXT }, working: CONFIDENTIAL });
  assert.deepEqual(r.said, []);
  assert.deepEqual(r.started("security")[0].headers, {});
  assert.equal(run({ working: CONFIDENTIAL }).started("security").length, 1);
});

test("a confidential policy records the start of the run GitHub named", () => {
  const r = run({ files: CONFIDENTIAL });
  assert.equal(r.status, 0);
  assert.deepEqual(r.said, []);
  const [start] = r.started("security");
  assert.deepEqual(start.headers, { "X-GitHub-Api-Version": "2026-03-10" });
  const claim = start.fields["inputs[claim]"];
  assert.equal(
    r.output,
    `starts=${JSON.stringify([{ claim, run: "7360001", head: HEAD, base: BASE }])}\n`,
  );
  const resolved = r.git.filter((args) => args.includes("rev-parse"));
  assert.equal(resolved.length, 1, "HEAD is resolved once");
  const commit = new RegExp("[0-9a-f]{40}");
  assert.ok(r.git.every((args) => args.includes("rev-parse") || commit.test(args.join(" "))));
});

test("a confidential policy that Reporting eligibility refuses for its content is valid here", () => {
  const retired = { ...KEYS, keys: [keyOf("p", "retiring", 1)] };
  const text = policyText("workflow", { transfer_keys: retired });
  assert.equal(run({ files: { ...CONFIDENTIAL, [POLICY]: text } }).started("security").length, 1);
});

for (const [name, text] of [
  ["no JSON", "{"],
  ["an empty file", ""],
  ["bytes that are no UTF-8", Buffer.from([0xff, 0xfe, 0x7b])],
  ["another version", policyText("workflow", { version: 2 })],
  ["an unknown field", policyText("workflow", { extra: OTHER })],
  ["a repeated key", '{"version":1,"delivery":"private","delivery":"private"}'],
  ["ten thousand nested lists", `${"[".repeat(10_000)}${"]".repeat(10_000)}`],
]) {
  test(`a policy with ${name} stops the security Stage alone`, () => {
    assertStopped(run({ files: { ...CONFIDENTIAL, [POLICY]: text } }), "policy");
  });
}

test("a folder with no Git repository, or a broken HEAD, stops the security Stage alone", () => {
  assertStopped(run({ files: CONFIDENTIAL, init: false }), "policy");
  assertStopped(run({ files: CONFIDENTIAL, working: { ".git/HEAD": "nonsense\n" } }), "policy");
});

test("the Caller counts as the commit holds it, not as the working tree does", () => {
  assertStopped(run({ files: { [POLICY]: policyText() }, working: CONFIDENTIAL }), "caller");
  const changed = { [CALLER]: "on: push\n" };
  assert.equal(run({ files: CONFIDENTIAL, working: changed }).started("security").length, 1);
  const spoiled = Buffer.concat([Buffer.from(`${CALLER_TEXT}# `), Buffer.from([0xff, 0x0a])]);
  assertStopped(run({ files: { ...CONFIDENTIAL, [CALLER]: spoiled } }), "caller");
});

test("an output file that cannot be written is said, and the sweep ends in its normal way", () => {
  const r = run({ files: CONFIDENTIAL, env: { GITHUB_OUTPUT: join(tmp, "no", "such", "file") } });
  assert.equal(r.status, 0);
  assert.deepEqual(r.said, ["unwritten"]);
  assert.equal(r.started("security").length, 1);
});
