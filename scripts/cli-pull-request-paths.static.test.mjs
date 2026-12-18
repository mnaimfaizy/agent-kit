// The four ways a pull request is opened, from one Stage result: the normal
// workflow and a local session or Orchestrate Delegation through the runner's
// `--result-file`, and the Factory through its own build-pr text. The runner
// runs over a scripted `git` and a fake `gh`; nothing reaches GitHub.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { factoryPullRequestText } from "../cli/src/factory/build/pull-request.mjs";
import { checkPullRequestBody } from "../cli/src/pull-request/body.mjs";
import { runOpenPr } from "../cli/src/pull-request/command.mjs";
import { PR_SOURCES } from "../cli/src/pull-request/structured.mjs";

const MERGE_BASE = "a".repeat(40);
const fixture = (dir, name) => new URL(`./fixtures/${dir}/${name}`, import.meta.url);
const FILES = new Map();
const text = (name, value) => {
  FILES.set(name, Buffer.from(typeof value === "string" ? value : JSON.stringify(value)));
  return name;
};

/** A `git` that answers the way a clean clone one commit ahead of main does. */
function git(args) {
  const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
  const [a, b] = args;
  if (a === "rev-parse") return { status: 1, stdout: "", stderr: "" };
  if (a === "symbolic-ref") return { status: 1, stdout: "", stderr: "" };
  if (a === "branch") return ok("feat/x\n");
  if (a === "remote") return ok("git@github.com:o/r.git\n");
  if (a === "ls-remote") return ok(b === "--symref" ? "ref: refs/heads/main\tHEAD\n" : "");
  if (a === "merge-base") return ok(`${MERGE_BASE}\n`);
  if (a === "rev-list") return ok("1\n");
  return ok();
}

function open(args, { existing = [] } = {}) {
  const calls = [];
  const out = [];
  const err = [];
  const code = runOpenPr({
    gh: (a, input) => {
      calls.push({ args: a, input: input === undefined ? undefined : JSON.parse(input) });
      const path = a.find((x) => x.startsWith("repos/")) ?? "";
      const body = path.includes("/pulls?")
        ? existing
        : { number: 9, html_url: "https://github.com/o/r/pull/9" };
      return { status: 0, stdout: JSON.stringify(body), stderr: "" };
    },
    git,
    env: { GITHUB_REPOSITORY: "o/r" },
    args: ["--merge-base", MERGE_BASE, "--base", "main", ...args],
    readFile: (path) => FILES.get(path) ?? null,
    appendOutput: () => {},
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  const created = calls.find((c) => c.input !== undefined && c.args.at(-3)?.endsWith("/pulls"));
  return { code, err: err.join("\n"), out: out.join("\n"), created: created?.input, calls };
}

const result = (name) =>
  JSON.parse(readFileSync(fixture("stage-result/valid", `${name}.json`), "utf8"));
const section = (body, title) => body.split(`## ${title}\n\n`)[1].split("\n\n## ")[0].trim();
const headings = (body) => [...body.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

/** The path's body for one result, as each opens it. */
function bodies(value) {
  const file = text("result.json", value);
  const viaRunner = (source) => {
    const r = open(["--result-file", file, "--issue", "7", "--source", source]);
    assert.equal(r.code, 0, r.err);
    return r.created;
  };
  const factory = factoryPullRequestText({ issue: 7, result: value });
  return {
    normal: viaRunner("normal"),
    local: viaRunner("local"),
    orchestrate: viaRunner("orchestrate"),
    factory: { ...factory, draft: false },
  };
}

describe("the four paths from one Stage result", () => {
  for (const name of ["complete", "partial", "blocked", "failed"]) {
    it(`${name}: same sections in the same order, safe, and a closing keyword only for complete work`, () => {
      const all = bodies(result(name));
      const orders = Object.values(all).map((p) => headings(p.body).join());
      assert.equal(new Set(orders).size, 1, orders.join(" | "));
      for (const [path, pull] of Object.entries(all)) {
        assert.deepEqual(checkPullRequestBody(pull.body), [], path);
        const closes = /^Closes #7$/m.test(pull.body);
        assert.equal(closes, name === "complete", path);
        if (name !== "complete") {
          assert.match(section(pull.body, "Issues"), /^Related to #7\n/, path);
        }
        assert.ok(section(pull.body, "Changes").includes(PR_SOURCES[path].opened), path);
      }
    });
  }

  it("reads a legacy result the same way on every path", () => {
    const all = bodies(result("legacy"));
    for (const [path, pull] of Object.entries(all)) {
      assert.deepEqual(checkPullRequestBody(pull.body), [], path);
      assert.equal(section(pull.body, "Issues"), "Closes #7", path);
      assert.match(section(pull.body, "Changes"), /^> It adds the thing\.$/m, path);
    }
  });

  it("opens only complete work as the caller asked, and anything else as a draft", () => {
    const complete = text("complete.json", result("complete"));
    const ready = open(["--result-file", complete, "--issue", "7", "--source", "local"]);
    assert.equal(ready.created.draft, false);
    const asked = open(["--result-file", complete, "--issue", "7", "--draft"]);
    assert.equal(asked.created.draft, true);
    for (const name of ["partial", "blocked", "failed"]) {
      const file = text(`${name}.json`, result(name));
      for (const source of ["local", "orchestrate"]) {
        const r = open(["--result-file", file, "--issue", "7", "--source", source]);
        assert.equal(r.created.draft, true, `${name} ${source}`);
      }
    }
  });

  it("takes the title from the result unless the caller gives one", () => {
    const file = text("t.json", result("complete"));
    assert.equal(
      open(["--result-file", file, "--issue", "7"]).created.title,
      "Name the missing plan",
    );
    assert.equal(
      open(["--result-file", file, "--issue", "7", "--title", "fix: x"]).created.title,
      "fix: x",
    );
  });

  it("defaults to a local session's attribution", () => {
    const file = text("d.json", result("complete"));
    const { body } = open(["--result-file", file, "--issue", "7"]).created;
    assert.ok(body.includes(PR_SOURCES.local.opened));
  });
});

describe("a pull request that is already open", () => {
  it("is updated for any outcome while it is a draft, and refused for non-complete work once it is ready", () => {
    const partial = text("p.json", result("partial"));
    const args = ["--result-file", partial, "--issue", "7"];
    assert.equal(open(args, { existing: [{ number: 9, draft: true }] }).code, 0);
    const ready = open(args, { existing: [{ number: 9, draft: false }] });
    assert.equal(ready.code, 1);
    assert.match(ready.err, /convert it to a draft/);
    assert.equal(ready.calls.filter((c) => c.input !== undefined).length, 0);
    const done = text("c.json", result("complete"));
    const update = open(["--result-file", done, "--issue", "7"], {
      existing: [{ number: 9, draft: false }],
    });
    assert.equal(update.code, 0, update.err);
  });
});

describe("the runner's refusals of a Stage result", () => {
  const good = () => text("good.json", result("complete"));

  it("is a usage error to give both a body file and a result file", () => {
    text("body.md", "x");
    const r = open(["--result-file", good(), "--body-file", "body.md", "--issue", "7"]);
    assert.equal(r.code, 2);
    assert.match(r.err, /pass one/);
    assert.equal(r.calls.length, 0);
  });

  for (const [why, args, message] of [
    ["no issue", [], /--issue/],
    ["an issue that is no number", ["--issue", "7; rm"], /--issue/],
    ["an issue of zero", ["--issue", "0"], /--issue/],
    ["a source it does not know", ["--issue", "7", "--source", "web"], /--source/],
    ["the Factory's source", ["--issue", "7", "--source", "factory"], /--source/],
    ["a verified value it does not know", ["--issue", "7", "--verified", "yes"], /--verified/],
  ]) {
    it(`refuses ${why} and opens nothing`, () => {
      const r = open(["--result-file", good(), ...args]);
      assert.equal(r.code, 2, r.err);
      assert.match(r.err, message);
      assert.equal(r.calls.length, 0);
    });
  }

  it("refuses a file that is missing or not a Stage result, without quoting it", () => {
    const missing = open(["--result-file", "nowhere.json", "--issue", "7"]);
    assert.equal(missing.code, 2);
    assert.match(missing.err, /cannot be read/);
    for (const content of ["AGENT-TEXT", '{"title":"AGENT-TEXT","body":3}', "null"]) {
      const file = text("bad.json", content);
      const r = open(["--result-file", file, "--issue", "7"]);
      assert.equal(r.code, 1, content);
      assert.match(r.err, /refused/);
      assert.doesNotMatch(r.err, /AGENT-TEXT/);
      assert.equal(r.calls.length, 0);
    }
  });

  it("still needs a merge base, and a title and body file without a result file", () => {
    const r = runOpenPr({
      args: ["--result-file", good(), "--issue", "7"],
      env: {},
      err: () => {},
    });
    assert.equal(r, 2);
    assert.equal(open(["--title", "t"]).code, 2);
  });
});
