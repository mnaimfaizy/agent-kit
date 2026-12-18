// The build Stage's host (#522): its reads and writes of GitHub and git, over a fake `gh`
// and a fake `git`. Nothing here runs a real process.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createBuildHost } from "../cli/src/factory/build/host.mjs";
import { IDENTITY } from "../cli/src/stage/implement.mjs";

function setup({
  pulls = [],
  checks = { state: "success", contexts: [{ name: "ci", state: "success" }] },
  mergeBase = "1".repeat(40),
  bundleFile = "docs/a.md",
} = {}) {
  const calls = [];
  const gh = (args, input) => {
    calls.push({ args, input });
    const url = args[1] === "-X" ? (args[3] ?? "") : (args[1] ?? "");
    if (url.startsWith("repos/o/r/pulls?"))
      return { status: 0, stdout: JSON.stringify(pulls), stderr: "" };
    if (url === "repos/o/r/pulls" || url === "repos/o/r/pulls/9")
      return { status: 0, stdout: JSON.stringify({ number: 9 }), stderr: "" };
    if (url.startsWith("repos/o/r/git/ref/heads/"))
      return { status: 0, stdout: JSON.stringify({ object: { sha: "1".repeat(40) } }), stderr: "" };
    return { status: 0, stdout: "null", stderr: "" };
  };
  const gitCalls = [];
  const git = (args, opts) => {
    gitCalls.push({ args, opts });
    if (args.includes("rev-parse")) return { status: 0, stdout: `${"2".repeat(40)}\n`, stderr: "" };
    if (args[0] === "merge-base") return { status: 0, stdout: `${mergeBase}\n`, stderr: "" };
    if (args.includes("cat-file") && args.includes("commit")) {
      const who = `${IDENTITY.name} <${IDENTITY.email}> 1700000000 +0000`;
      return {
        status: 0,
        stdout: `tree ${"0".repeat(40)}\nauthor ${who}\ncommitter ${who}\n\nbuild\n`,
        stderr: "",
      };
    }
    if (args.includes("cat-file")) return { status: 0, stdout: "", stderr: "" };
    if (args.includes("rev-list"))
      return { status: 0, stdout: `${"2".repeat(40)} ${"1".repeat(40)}\n`, stderr: "" };
    if (args.includes("diff-tree"))
      return {
        status: 0,
        stdout: `:000000 100644 ${"0".repeat(40)} ${"3".repeat(40)} A\0${bundleFile}\0`,
        stderr: "",
      };
    return { status: 0, stdout: "", stderr: "" };
  };
  const tracker = {
    defaultBranch: () => "main",
    readChecks: () => checks,
    readComments: () => [],
    postComment: (n, body) => calls.push({ comment: [n, body] }),
  };
  const written = new Map();
  const fsx = {
    writeFiles: (dir, f) => Object.entries(f).forEach(([k, v]) => written.set(`${dir}/${k}`, v)),
    remove: (p) => written.delete(p),
    mkdir() {},
    list: () => [],
    read: () => null,
    copy() {},
  };
  const host = createBuildHost({
    repo: "o/r",
    issue: 7,
    identity: "bot",
    gh,
    git,
    tracker,
    fsx,
    tmpDir: "/tmp/x",
  });
  return { host, calls, gitCalls, written };
}

test("the open pull request carries its head, its body and the rollup of its checks", () => {
  const { host } = setup({
    pulls: [
      {
        number: 9,
        html_url: "u",
        body: "Closes #7",
        head: { sha: "2".repeat(40) },
        base: { ref: "main" },
      },
    ],
  });
  const pull = host.pull("factory/7/attempt-1");
  assert.equal(pull.number, 9);
  assert.equal(pull.ci, "SUCCESS");
  assert.equal(pull.head, "2".repeat(40));
  assert.equal(pull.base, "main");
  assert.equal(setup().host.pull("factory/7/attempt-1"), null);
});

test("a pull request whose checks are not recorded yet is not a pass", () => {
  const { host } = setup({ pulls: [{ number: 9, body: "", head: { sha: "2".repeat(40) } }] });
  const h = createBuildHost({
    ...{ repo: "o/r", issue: 7, identity: "bot" },
    gh: () => ({
      status: 0,
      stdout: JSON.stringify([{ number: 9, body: "", head: { sha: "2".repeat(40) } }]),
      stderr: "",
    }),
    tracker: {
      readChecks: () => {
        throw new Error("none");
      },
    },
    git: () => ({ status: 0, stdout: "" }),
    fsx: {},
  });
  assert.equal(h.pull("b").ci, null);
  assert.ok(host);
});

test("a push needs the bundle's tip to be the head the entry names, and carries the token only on push", () => {
  const { host, gitCalls } = setup();
  assert.equal(
    host.push({
      bundle: "/o/b.bundle",
      base: "1".repeat(40),
      head: "3".repeat(40),
      branch: "factory/7/attempt-1",
      allowedPaths: ["docs/**"],
    }),
    false,
  );
  assert.ok(!gitCalls.some((c) => c.opts?.push), "nothing was pushed");
  assert.equal(
    host.push({
      bundle: "/o/b.bundle",
      base: "1".repeat(40),
      head: "2".repeat(40),
      branch: "factory/7/attempt-1",
      allowedPaths: ["docs/**"],
    }),
    true,
  );
  const push = gitCalls.find((c) => c.opts?.push);
  assert.deepEqual(push.args, [
    "push",
    "https://github.com/o/r.git",
    `${"2".repeat(40)}:refs/heads/factory/7/attempt-1`,
  ]);
  assert.equal(gitCalls.filter((c) => c.opts?.push).length, 1);
});

test("the security Fix pass pushes with no plan (null), and a push naming neither is refused", () => {
  const push = (allowedPaths, bundleFile) => {
    const { host, gitCalls } = setup({ bundleFile });
    const ok = host.push({
      bundle: "/o/b.bundle",
      base: "1".repeat(40),
      head: "2".repeat(40),
      branch: "factory/7/attempt-1",
      allowedPaths,
    });
    return { ok, pushed: gitCalls.some((c) => c.opts?.push) };
  };
  assert.deepEqual(push(null, "src/a.mjs"), { ok: true, pushed: true });
  // Read for its suggestions, a Fix pass patch on a protected path is still never pushed.
  assert.deepEqual(push(null, ".github/workflows/ci.yml"), { ok: false, pushed: false });
  assert.deepEqual(push(undefined, "docs/a.md"), { ok: false, pushed: false });
  assert.deepEqual(push("docs/**", "docs/a.md"), { ok: false, pushed: false });
});

test("a push reads the bundle again and refuses paths outside the plan's Allowed paths", () => {
  const { host, gitCalls } = setup({ bundleFile: "secret.txt" });
  assert.equal(
    host.push({
      bundle: "/o/b.bundle",
      base: "1".repeat(40),
      head: "2".repeat(40),
      branch: "factory/7/attempt-1",
      allowedPaths: ["docs/**"],
    }),
    false,
  );
  assert.ok(!gitCalls.some((c) => c.opts?.push), "nothing was pushed");
});

const BODY = [
  "## Why\n\nw\n",
  "## Summary\n\ns\n",
  "## Changes\n\nc\n",
  "## Issues\n\nCloses #7\n",
  "## Test plan\n\nt\n",
  "## Merge risk\n\n**Reversible:** no — not assessed\n",
].join("\n");

const WRITE = {
  branch: "factory/7/attempt-1",
  base: "main",
  baseSha: "1".repeat(40),
  head: "2".repeat(40),
  title: "t",
  body: BODY,
};

const writes = (calls) => calls.filter((c) => c.input !== undefined);

test("a new pull request is opened through the runner, ready for review, on the Attempt's branch", () => {
  const { host, calls, gitCalls } = setup();
  host.writePull(WRITE);
  assert.deepEqual(
    writes(calls).map((c) => c.args),
    [["api", "repos/o/r/pulls", "--input", "-"]],
  );
  assert.deepEqual(JSON.parse(writes(calls)[0].input), {
    title: "t",
    body: BODY,
    head: "factory/7/attempt-1",
    base: "main",
    draft: false,
  });
  // The merge base is proved against the Stage's base, not the clone's `origin`.
  assert.deepEqual(gitCalls.find((c) => c.args[0] === "merge-base").args, [
    "merge-base",
    "1".repeat(40),
    "2".repeat(40),
  ]);
  assert.ok(!gitCalls.some((c) => c.opts?.push || c.args[0] === "push"), "nothing is pushed");
});

test("an open pull request is rewritten through the runner, its text on stdin", () => {
  const { host, calls } = setup({ pulls: [{ number: 9 }] });
  host.writePull(WRITE);
  assert.deepEqual(
    writes(calls).map((c) => c.args),
    [["api", "-X", "PATCH", "repos/o/r/pulls/9", "--input", "-"]],
  );
  assert.deepEqual(JSON.parse(writes(calls)[0].input), { title: "t", body: BODY });
  assert.ok(!calls.some((c) => c.args?.join(" ").includes("Closes")));
});

test("the runner's checks stop a write: a body out of shape, or a head not cut from the base", () => {
  for (const [options, input, reason] of [
    [{}, { ...WRITE, body: "Closes #7" }, /the body is refused/],
    [{ mergeBase: "3".repeat(40) }, WRITE, /is not the merge base/],
  ]) {
    const { host, calls } = setup(options);
    assert.throws(() => host.writePull(input), reason);
    assert.equal(writes(calls).length, 0);
  }
});

test("the base is the default branch's head", () => {
  assert.deepEqual(setup().host.base(), { branch: "main", sha: "1".repeat(40) });
});
