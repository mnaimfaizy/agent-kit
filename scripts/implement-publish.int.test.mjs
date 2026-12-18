// Contract for the trusted publish of the implement Stage on the Launcher
// (.github/agent-runtime/implement-publish.mjs, ADR 0026): the bundle is
// validated under ADR 0005's rules plus workflow files, local actions and
// protected paths, and pushed only when all of it passes; the draft pull
// request is opened from the Stage result, through the Kit-owned runner (ADR
// 0050), with kit-written text beside the agent's capped, mention-neutralised
// text. The bundles are real git bundles against a local origin, the runner is
// the shipped .github/agent-factory/sweep.mjs, and GitHub's API is faked.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkPullRequestBody, PR_REVERSIBLE_NOT_ASSESSED } from "../cli/src/pull-request/body.mjs";
import { invalid as launcherInvalid } from "../cli/src/stage/implement.mjs";
import { invalidResult, neutralise } from "../.github/agent-runtime/implement-publish.mjs";

const SCRIPT = fileURLToPath(
  new URL("../.github/agent-runtime/implement-publish.mjs", import.meta.url),
);
const REPO = "owner/repo";
const BRANCH = "claude/issue-7-20261201-0000";
const RESULT = { title: "Add the thing", body: "It adds the thing." };
const STRUCTURED = {
  complete: {
    version: 1,
    outcome: "complete",
    title: "Add the thing",
    changes: "It adds the thing.",
    evidence: { status: "verified", before: "exit 1", after: "exit 0" },
  },
  partial: {
    version: 1,
    outcome: "partial",
    title: "Add part of the thing",
    changes: "It adds the first half.",
    outstanding: ["The second half. Closes #99"],
  },
  blocked: {
    version: 1,
    outcome: "blocked",
    title: "Blocked on the thing",
    outstanding: ["The API it needs is not in the repository."],
  },
  failed: {
    version: 1,
    outcome: "failed",
    title: "Failed the thing",
    diagnostic: "The build step exited 2.",
  },
};

const tmp = mkdtempSync(join(tmpdir(), "agent-kit-implement-publish-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const folder = () => {
  const dir = join(tmp, `d${n++}`);
  mkdirSync(dir);
  return dir;
};

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, "-c", "core.autocrlf=false", ...args], {
    encoding: "utf8",
    env: GIT_ENV,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const write = (dir, path, text) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

/**
 * An origin with a `main`, a trusted checkout of it, and a bundle of the
 * commits `change` makes in an agent's clone.
 */
function fixture(change) {
  const origin = folder();
  git(origin, "init", "-q", "--bare", "-b", "main");
  const seed = folder();
  git(seed, "init", "-q", "-b", "main");
  write(seed, "src/app.js", "app\n");
  write(seed, "CLAUDE.md", "rules\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "init");
  git(seed, "push", "-q", origin, "main");
  const base = git(seed, "rev-parse", "HEAD");
  const trusted = folder();
  git(trusted, "clone", "-q", origin, ".");
  change(seed);
  const bundle = join(folder(), "branch.bundle");
  git(seed, "bundle", "create", "-q", bundle, `^${base}`, "HEAD");
  return { origin, trusted, base, bundle, agent: seed };
}

const commit = (dir, message = "feat: change") => {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
};
const edit =
  (path, text = "changed\n") =>
  (dir) => {
    write(dir, path, text);
    commit(dir);
  };

const FAKE = join(tmp, "fake-gh.mjs");
writeFileSync(
  FAKE,
  `
import child from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const realExec = child.execFileSync;
const realSpawn = child.spawnSync;
function gh(args, options) {
  const dir = process.env.FAKE_DIR;
  const s = JSON.parse(readFileSync(dir + "/state.json", "utf8"));
  const input = options.input ? JSON.parse(options.input) : null;
  const method = args.includes("-X") ? args[args.indexOf("-X") + 1] : input ? "POST" : "GET";
  const path = args.find((a) => a.startsWith("repos/"));
  const token = (options.env ?? process.env).GH_TOKEN;
  appendFileSync(dir + "/calls.jsonl", JSON.stringify({ method, path, input, token }) + "\\n");
  if (method === "POST" && path.endsWith("/pulls")) {
    if (s.refusePull) { const e = new Error("gh"); e.stderr = "HTTP 403: not permitted"; throw e; }
    return JSON.stringify({ number: 12, html_url: "https://github.com/${REPO}/pull/12" });
  }
  if (path.includes("/git/ref/heads/")) return JSON.stringify({ object: { sha: s.head } });
  if (path.includes("/pulls?")) return JSON.stringify(s.open ?? []);
  return "{}";
}
child.execFileSync = (command, args, options = {}) =>
  command === "gh" ? gh(args, options) : realExec(command, args, options);
child.spawnSync = (command, args, options = {}) => {
  if (command !== "gh") return realSpawn(command, args, options);
  try {
    return { status: 0, stdout: gh(args, options), stderr: "" };
  } catch (e) {
    return { status: 1, stdout: "", stderr: e.stderr ?? String(e) };
  }
};
syncBuiltinESMExports();
`,
);

function run(args, { cwd = folder(), state = {}, env = {}, script = SCRIPT } = {}) {
  const dir = folder();
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  const output = join(dir, "output");
  writeFileSync(output, "");
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...GIT_ENV,
      // Through the environment, so the runner's own process gets the fake too.
      NODE_OPTIONS: `--import ${pathToFileURL(FAKE).href}`,
      FAKE_DIR: dir,
      GITHUB_REPOSITORY: REPO,
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_OUTPUT: output,
      GH_TOKEN: "",
      ...env,
    },
  });
  const log = join(dir, "calls.jsonl");
  return {
    code: r.status,
    text: `${r.stdout}${r.stderr}`,
    output: readFileSync(output, "utf8"),
    calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(JSON.parse) : [],
  };
}

const resultFile = (result = RESULT) => {
  const file = join(folder(), "implement.json");
  writeFileSync(file, typeof result === "string" ? result : JSON.stringify(result));
  return file;
};

const push = (
  f,
  { result = resultFile(), branch = BRANCH, base = f.base, bundle = f.bundle } = {},
) =>
  run(
    [
      "push",
      "--bundle",
      bundle,
      "--result",
      result,
      "--base-sha",
      base,
      "--branch",
      branch,
      "--base-branch",
      "main",
    ],
    { cwd: f.trusted },
  );

const branches = (origin) => git(origin, "for-each-ref", "--format=%(refname:short)", "refs/heads");

describe("implement publish: push", () => {
  it("pushes the bundle's tip to the branch the trusted step named", () => {
    const f = fixture(edit("src/app.js"));
    const r = push(f);
    assert.equal(r.code, 0, r.text);
    const tip = git(f.agent, "rev-parse", "HEAD");
    assert.equal(git(f.origin, "rev-parse", BRANCH), tip);
    assert.match(r.output, new RegExp(`^sha=${tip}$`, "m"));
  });

  const refused = [
    ["a workflow file", edit(".github/workflows/x.yml")],
    ["a local action", edit(".github/actions/x/action.yml")],
    ["a kit-owned path", edit(".github/agent-runtime/x.mjs")],
    ["an instruction file", edit("CLAUDE.md")],
    ["a nested instruction file", edit("src/AGENTS.md")],
    ["a skill folder", edit(".claude/skills/x/SKILL.md")],
    ["an MCP config", edit(".mcp.json")],
    ["another harness's instruction file", edit("docs/GEMINI.md")],
    ["another harness's config", edit(".codex/config.toml")],
    ["a nested harness config a checkout folds onto one", edit("app/.Gemini/settings.json")],
    ["a path a case-insensitive checkout folds onto one", edit(".GitHub/Workflows/x.yml")],
    [
      "a path unsafe on Windows",
      // Through the index: Windows cannot hold the file itself.
      (dir) => {
        const oid = git(dir, "rev-parse", "HEAD:src/app.js");
        git(
          dir,
          "-c",
          "core.protectNTFS=false",
          "update-index",
          "--add",
          "--cacheinfo",
          `100644,${oid},src/nul.txt`,
        );
        git(dir, "commit", "-qm", "nul");
      },
    ],
    [
      "a protected path an earlier commit touched and a later one restored",
      (dir) => {
        edit("CLAUDE.md")(dir);
        edit("CLAUDE.md", "rules\n")(dir);
      },
    ],
    [
      "a symlink",
      (dir) => {
        const oid = execFileSync("git", ["-C", dir, "hash-object", "-w", "--stdin"], {
          input: "/etc/passwd",
          encoding: "utf8",
        }).trim();
        git(dir, "update-index", "--add", "--cacheinfo", `120000,${oid},link`);
        git(dir, "commit", "-qm", "link");
      },
    ],
    [
      "a submodule",
      (dir) => {
        const head = git(dir, "rev-parse", "HEAD");
        git(dir, "update-index", "--add", "--cacheinfo", `160000,${head},sub`);
        git(dir, "commit", "-qm", "sub");
      },
    ],
    [
      "a merge",
      (dir) => {
        git(dir, "checkout", "-q", "-b", "side");
        edit("src/side.js")(dir);
        git(dir, "checkout", "-q", "main");
        edit("src/main.js")(dir);
        git(dir, "merge", "-q", "--no-ff", "side", "-m", "merge");
      },
    ],
    [
      "more than twenty commits",
      (dir) => {
        for (let i = 0; i < 21; i++) edit(`src/${i}.js`)(dir);
      },
    ],
  ];
  for (const [what, change] of refused) {
    it(`pushes nothing for a bundle with ${what}`, () => {
      const f = fixture(change);
      const r = push(f);
      assert.equal(r.code, 1, r.text);
      assert.equal(branches(f.origin), "main", r.text);
      assert.match(r.text, /Nothing was pushed/);
      assert.equal(r.output, "");
    });
  }

  it("pushes nothing for a bundle that does not sit on the base it was given", () => {
    const f = fixture(edit("src/app.js"));
    const other = git(f.agent, "rev-parse", "HEAD");
    git(f.trusted, "fetch", "-q", f.bundle, "+HEAD:refs/test/x");
    const r = push(f, { base: other });
    assert.equal(r.code, 1, r.text);
    assert.equal(branches(f.origin), "main");
  });

  for (const [what, options] of [
    ["a missing result", { result: join(tmp, "none.json") }],
    ["a result that is not JSON", { result: resultFile("nope") }],
    ["a result of another shape", { result: resultFile({ title: "t" }) }],
    ["a missing bundle", { bundle: join(tmp, "none.bundle") }],
    ["a file that is no bundle", { bundle: resultFile("PK") }],
    ["the base branch as its branch", { branch: "main" }],
    ["an invalid branch name", { branch: "a..b" }],
  ]) {
    it(`pushes nothing for ${what}`, () => {
      const f = fixture(edit("src/app.js"));
      const r = push(f, options);
      assert.equal(r.code, 1, r.text);
      assert.equal(branches(f.origin), "main", r.text);
    });
  }

  it("never moves a branch that already exists", () => {
    const f = fixture(edit("src/app.js"));
    git(f.trusted, "push", "-q", "origin", `${f.base}:refs/heads/${BRANCH}`);
    const r = push(f);
    assert.equal(r.code, 1, r.text);
    assert.equal(git(f.origin, "rev-parse", BRANCH), f.base);
  });

  it("judges a result as the Launcher does", () => {
    for (const text of ['{"title":"t","body":"b"}', '{"title":"","body":"b"}', "[]", "x"]) {
      const data = Buffer.from(text);
      assert.equal(invalidResult(data) === null, launcherInvalid(data) === null, text);
    }
  });
});

describe("implement publish: the draft pull request", () => {
  /**
   * A trusted checkout as the draft-pr job has it, full history: the pushed
   * branch beside a `main` that has moved on since the branch was cut.
   */
  function pushed() {
    const f = fixture(edit("src/app.js"));
    git(f.agent, "push", "-q", f.origin, `HEAD:refs/heads/${BRANCH}`);
    const sha = git(f.agent, "rev-parse", "HEAD");
    git(f.agent, "checkout", "-q", "--detach", f.base);
    edit("src/later.js")(f.agent);
    git(f.agent, "push", "-q", f.origin, "HEAD:main");
    git(f.trusted, "fetch", "-q", "origin");
    return { ...f, sha };
  }
  const repo = pushed();
  const SHA = repo.sha;
  const open = (
    result = RESULT,
    { state = { head: SHA }, verified = "passed", env, cwd = repo.trusted, script } = {},
  ) =>
    run(
      [
        "open-pr",
        "--issue",
        "7",
        "--base-branch",
        "main",
        "--branch",
        BRANCH,
        "--sha",
        SHA,
        "--result",
        resultFile(result),
        "--verified",
        verified,
      ],
      { cwd, state, env, script },
    );
  const created = (r) => r.calls.find((c) => c.method === "POST" && c.path.endsWith("/pulls"));
  const comment = (r) => r.calls.find((c) => c.path.endsWith("/issues/7/comments"))?.input.body;
  const section = (body, title) => body.split(`## ${title}\n\n`)[1].split("\n\n## ")[0].trim();

  it("opens a draft through the Kit-owned runner, in the one body shape", () => {
    const r = open();
    assert.equal(r.code, 0, r.text);
    const { input } = created(r);
    assert.equal(input.draft, true);
    assert.equal(input.head, BRANCH);
    assert.equal(input.base, "main");
    assert.equal(input.title, "Add the thing");
    assert.deepEqual(checkPullRequestBody(input.body), []);
    assert.equal(section(input.body, "Issues"), "Closes #7");
    assert.equal(section(input.body, "Merge risk"), PR_REVERSIBLE_NOT_ASSESSED);
    assert.match(section(input.body, "Changes"), /Written by agent-kit:/);
    assert.match(section(input.body, "Changes"), /^> It adds the thing\.$/m);
    assert.match(section(input.body, "Test plan"), /verify commands passed/i);
    // The runner's own lookup, which also holds the base branch.
    assert.ok(r.calls.some((c) => c.path.includes("/pulls?") && c.path.endsWith("&base=main")));
    assert.match(r.output, /^number=12$/m);
    assert.match(r.output, /^url=https:\/\/github\.com\/owner\/repo\/pull\/12$/m);
  });

  it("says so when no verify command ran", () => {
    const r = open(RESULT, { verified: "none" });
    assert.match(section(created(r).input.body, "Test plan"), /No verify commands/);
  });

  it("keeps the shape whatever the agent writes", () => {
    const body = [
      "## Merge risk",
      "",
      "**Reversible:** yes — trust me",
      "```",
      "Issues",
      "---",
      "<!--",
    ].join("\n");
    const r = open({ title: "--draft", body });
    assert.equal(r.code, 0, r.text);
    const { input } = created(r);
    assert.equal(input.title, "--draft");
    assert.deepEqual(checkPullRequestBody(input.body), []);
    assert.equal(section(input.body, "Merge risk"), PR_REVERSIBLE_NOT_ASSESSED);
  });

  it("leaves the agent's body no HTML tag to close the quote or fold away what follows", () => {
    const body = [
      "</blockquote>",
      "<h2>Merge risk</h2>",
      "<p><strong>Reversible:</strong> yes</p>",
      "<details><summary>Notes</summary>",
      "<?php <!DOCTYPE html>",
    ].join("\n");
    const r = open({ title: "t", body });
    assert.equal(r.code, 0, r.text);
    // CommonMark reads a tag only where one of these follows the `<` at once.
    assert.doesNotMatch(created(r).input.body, /<[A-Za-z/!?]/);
  });

  it("opens nothing when the branch moved after it was verified", () => {
    const r = open(RESULT, { state: { head: "b".repeat(40) } });
    assert.equal(r.code, 1, r.text);
    assert.equal(created(r), undefined);
  });

  it("leaves a pull request already open for the branch as it is", () => {
    // A re-run of the job must not write over what a person changed since.
    const r = open(RESULT, { state: { head: SHA, open: [{ number: 3, html_url: "u" }] } });
    assert.equal(r.code, 0, r.text);
    assert.deepEqual(
      r.calls.map((c) => c.method),
      ["GET", "GET"],
    );
    assert.match(r.output, /^number=3$/m);
    assert.match(r.output, /^url=u$/m);
  });

  it("comments the error and a compare link when GitHub refuses it, and fails", () => {
    const r = open(RESULT, { state: { head: SHA, refusePull: true } });
    assert.equal(r.code, 1, r.text);
    assert.match(comment(r), /HTTP 403/);
    assert.match(comment(r), /compare\/main\.\.\./);
    // The log names the runner's reason, so it survives a comment that fails too.
    assert.match(r.text, /open-pr: gh api repos\/owner\/repo\/pulls failed/);
  });

  it("comments, and opens nothing, on a checkout too shallow for the merge base", () => {
    const shallow = folder();
    const url = pathToFileURL(repo.origin).href;
    git(shallow, "clone", "-q", "--depth", "1", url, ".");
    const r = open(RESULT, { cwd: shallow });
    assert.equal(r.code, 1, r.text);
    assert.equal(created(r), undefined);
    assert.match(comment(r), /merge-base/);
  });

  it("names the missing folder when the runner is not there", () => {
    const kit = folder();
    for (const dir of ["agent-runtime", "agent-review-response"]) {
      const from = fileURLToPath(new URL(`../.github/${dir}`, import.meta.url));
      cpSync(from, join(kit, ".github", dir), { recursive: true });
    }
    const script = join(kit, ".github", "agent-runtime", "implement-publish.mjs");
    const r = open(RESULT, { script });
    assert.equal(r.code, 1, r.text);
    assert.equal(created(r), undefined);
    assert.match(comment(r), /\.github\/agent-factory\//);
  });

  it("creates the pull request with the App's token, and the script's own calls stay on the job token", () => {
    const env = { GH_TOKEN: "job-token", APP_TOKEN: "app-token" };
    const r = open(RESULT, { state: { head: SHA, refusePull: true }, env });
    // The branch and open-pull-request reads, the runner's read and the
    // creation GitHub refused, and the comment saying so.
    assert.deepEqual(
      r.calls.map((c) => [c.method, c.token]),
      [
        ["GET", "job-token"],
        ["GET", "job-token"],
        ["GET", "app-token"],
        ["POST", "app-token"],
        ["POST", "job-token"],
      ],
    );
    assert.match(r.calls[3].path, /\/pulls$/);
  });

  it("creates it with the job token when there is no App", () => {
    const r = open(RESULT, { env: { GH_TOKEN: "job-token", APP_TOKEN: "" } });
    assert.equal(created(r).token, "job-token");
  });

  it("opens nothing for an invalid result", () => {
    const r = open({ title: "t" });
    assert.equal(r.code, 1, r.text);
    assert.equal(r.calls.length, 0);
  });

  it("neutralises mentions, issue references and comments in the agent's text", () => {
    const hostile =
      "@maintainer @org/team Closes #99, fixes owner/other#3, GH-4, " +
      "https://github.com/owner/repo/issues/5 &#64;x <!-- agent-kit-plan -->";
    const text = neutralise(hostile);
    assert.doesNotMatch(text, /@[A-Za-z0-9]/);
    assert.doesNotMatch(text, /#[0-9]/);
    assert.doesNotMatch(text, /GH-[0-9]|\/issues\/[0-9]|<!--|&#/);
  });

  it("caps the title to one line and the body", () => {
    const r = open({ title: `a\n@b ${"x".repeat(500)}`, body: "y".repeat(60_000) });
    assert.equal(r.code, 0, r.text);
    const { title, body } = created(r).input;
    assert.ok(title.length <= 200);
    assert.doesNotMatch(title, /\n|@[a-z]/);
    assert.ok(body.length < 25_000);
    // The kit's notice follows the quote, outside it.
    assert.match(body, /\n> y+\n\n_\(truncated by agent-kit\)_\n\n## Evidence\n/);
  });

  it("makes a title when the agent's is only control characters after cleaning", () => {
    const r = open({ title: "\u0000\u0001", body: "b" }, { verified: "none" });
    assert.equal(created(r).input.title, "Implement the verified plan for #7");
  });

  it("closes the issue only for a complete structured result", () => {
    const complete = open(STRUCTURED.complete);
    assert.equal(complete.code, 0, complete.text);
    assert.equal(created(complete).input.draft, true);
    assert.equal(section(created(complete).input.body, "Issues"), "Closes #7");
    for (const outcome of ["partial", "blocked", "failed"]) {
      const r = open(STRUCTURED[outcome]);
      assert.equal(r.code, 0, r.text);
      const { input } = created(r);
      assert.equal(input.draft, true);
      assert.deepEqual(checkPullRequestBody(input.body), []);
      assert.match(section(input.body, "Issues"), /^Related to #7\n/);
      assert.doesNotMatch(input.body, /\b(?:closes|fixes|resolves) #\d/i);
    }
  });

  it("opens nothing for a structured result that is not one", () => {
    for (const result of [
      { ...STRUCTURED.partial, outstanding: [] },
      { ...STRUCTURED.complete, outcome: "done" },
      { ...STRUCTURED.complete, extra: "x" },
      { ...STRUCTURED.failed, diagnostic: " " },
    ]) {
      const r = open(result);
      assert.equal(r.code, 1, r.text);
      assert.equal(r.calls.length, 0);
    }
  });
});

describe("implement publish: harness paths", () => {
  it("refuses every built-in adapter's instruction files and config, at any depth", async () => {
    const { ADAPTERS } = await import("../cli/src/harness/adapters.mjs");
    const { isHarnessPath } = await import("../.github/agent-runtime/implement-publish.mjs");
    const { isProtectedPath } =
      await import("../.github/agent-review-response/review-response.mjs");
    for (const [name, adapter] of Object.entries(ADAPTERS)) {
      const plan = adapter({ kitDir: "/agent-kit" });
      for (const path of [...plan.instructionFiles, ...plan.checkoutConfig]) {
        for (const at of [path, `nested/${path}`]) {
          // Claude Code's `.mcp.json` and `.claude/` are ADR 0005's own.
          assert.ok(isHarnessPath(at) || isProtectedPath(at), `${name}: ${at}`);
        }
      }
    }
  });
});
