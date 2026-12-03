// The build Stage's host (#522): its reads and writes of GitHub and git, over a fake `gh`
// and a fake `git`. Nothing here runs a real process.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createBuildHost } from "../cli/src/factory/build/host.mjs";

function setup({
  pulls = [],
  checks = { state: "success", contexts: [{ name: "ci", state: "success" }] },
} = {}) {
  const calls = [];
  const gh = (args, input) => {
    calls.push({ args, input });
    const url = args[1] ?? "";
    if (url.startsWith("repos/o/r/pulls?"))
      return { status: 0, stdout: JSON.stringify(pulls), stderr: "" };
    if (args[0] === "pr") return { status: 0, stdout: "", stderr: "" };
    if (url === "repos/o/r/pulls")
      return { status: 0, stdout: JSON.stringify({ number: 9 }), stderr: "" };
    if (url.startsWith("repos/o/r/git/ref/heads/"))
      return { status: 0, stdout: JSON.stringify({ object: { sha: "1".repeat(40) } }), stderr: "" };
    return { status: 0, stdout: "null", stderr: "" };
  };
  const gitCalls = [];
  const git = (args, opts) => {
    gitCalls.push({ args, opts });
    if (args.includes("rev-parse")) return { status: 0, stdout: `${"2".repeat(40)}\n`, stderr: "" };
    if (args.includes("cat-file")) return { status: 0, stdout: "", stderr: "" };
    if (args.includes("rev-list")) return { status: 0, stdout: `${"2".repeat(40)}\n`, stderr: "" };
    if (args.includes("diff-tree")) return { status: 0, stdout: "docs/a.md\0", stderr: "" };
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
    pulls: [{ number: 9, html_url: "u", body: "Closes #7", head: { sha: "2".repeat(40) } }],
  });
  const pull = host.pull("factory/7/attempt-1");
  assert.equal(pull.number, 9);
  assert.equal(pull.ci, "SUCCESS");
  assert.equal(pull.head, "2".repeat(40));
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

test("a body edit goes through a file, never an argument, and the file is removed", () => {
  const { host, calls, written } = setup();
  host.editPullBody(9, "Closes #7\n\n<!-- factory:rulings v=1 count=0 -->");
  const edit = calls.find((c) => c.args?.[0] === "pr");
  assert.deepEqual(edit.args.slice(0, 5), ["pr", "edit", "9", "--repo", "o/r"]);
  assert.ok(edit.args.includes("--body-file"));
  assert.ok(!edit.args.join(" ").includes("Closes"));
  assert.equal(written.size, 0);
});

test("a new pull request is opened ready for review, on the Attempt's branch", () => {
  const { host, calls } = setup();
  host.openPull({ branch: "factory/7/attempt-1", base: "main", title: "t", body: "Closes #7" });
  const open = calls.find((c) => c.args?.[1] === "repos/o/r/pulls");
  assert.deepEqual(JSON.parse(open.input), {
    title: "t",
    body: "Closes #7",
    head: "factory/7/attempt-1",
    base: "main",
    draft: false,
  });
});

test("the base is the default branch's head", () => {
  assert.deepEqual(setup().host.base(), { branch: "main", sha: "1".repeat(40) });
});
