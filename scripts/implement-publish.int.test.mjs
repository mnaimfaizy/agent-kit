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
import { checkPullRequestBody } from "../cli/src/pull-request/body.mjs";
import { IDENTITY, invalid as launcherInvalid } from "../cli/src/stage/implement.mjs";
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
  GIT_AUTHOR_NAME: IDENTITY.name,
  GIT_AUTHOR_EMAIL: IDENTITY.email,
  GIT_COMMITTER_NAME: IDENTITY.name,
  GIT_COMMITTER_EMAIL: IDENTITY.email,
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
  if (path.includes("/pulls?state=open&per_page=")) return JSON.stringify(s.pulls ?? []);
  if (path.includes("/pulls?")) return JSON.stringify(s.open ?? []);
  if (method === "GET" && path.endsWith("/comments?per_page=100")) return JSON.stringify(s.comments ?? []);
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

  it("never moves a branch that has moved since the run started", () => {
    const f = fixture(edit("src/app.js"));
    // A person's commit, pushed after the run began on the base.
    git(f.agent, "checkout", "-q", "--detach", f.base);
    edit("src/person.js", "person\n")(f.agent);
    const person = git(f.agent, "rev-parse", "HEAD");
    git(f.agent, "push", "-q", f.origin, `HEAD:refs/heads/${BRANCH}`);
    const r = push(f);
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /a push of a person's is kept/);
    assert.equal(git(f.origin, "rev-parse", BRANCH), person);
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
    // The runner assessed the diff: the kit's Merge risk sits in its managed block and ends in
    // the Reversible line, and the agent's own text is not in it.
    const risk = section(input.body, "Merge risk");
    assert.match(risk, /^<!-- agent-kit:managed v=1 id=merge-risk sha=[0-9a-f]{12} -->\n/);
    assert.match(
      risk,
      /\n\*\*Reversible:\*\* (?:yes|no) — [^\n]+\n<!-- \/agent-kit:managed id=merge-risk -->$/,
    );
    assert.doesNotMatch(risk, /trust me/);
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
    const risk = section(input.body, "Merge risk");
    assert.match(risk, /^<!-- agent-kit:managed v=1 id=merge-risk /);
    assert.doesNotMatch(risk, /trust me/);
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
    // The kit's own managed markers are the only comments, and the refresh's <details> the only tag.
    const own = created(r).input.body.replace(/<!-- \/?agent-kit:[^>]*-->/g, "");
    assert.doesNotMatch(own, /<[A-Za-z/!?]/);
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
    // The branch, open-pull-request and issue's-pull-request reads, the runner's read and the
    // creation GitHub refused, and the comment saying so.
    assert.deepEqual(
      r.calls.map((c) => [c.method, c.token]),
      [
        ["GET", "job-token"],
        ["GET", "job-token"],
        ["GET", "job-token"],
        ["GET", "app-token"],
        ["POST", "app-token"],
        ["POST", "job-token"],
      ],
    );
    assert.match(r.calls[4].path, /\/pulls$/);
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

describe("implement publish: scope modes", () => {
  const policyFile = (policy) => {
    const file = join(folder(), "implementation.json");
    writeFileSync(file, typeof policy === "string" ? policy : JSON.stringify(policy));
    return file;
  };
  const SUPERVISED = { version: 1, mode: "supervised", can_push_workflows: true };
  const scoped = (f, { policy, granted = false, token = "job", factory = false } = {}) =>
    run(
      [
        "push",
        "--bundle",
        f.bundle,
        "--result",
        resultFile(),
        "--base-sha",
        f.base,
        "--branch",
        BRANCH,
        "--base-branch",
        "main",
        ...(policy === undefined ? [] : ["--policy-file", policyFile(policy)]),
        "--granted",
        String(granted),
        "--token",
        token,
        "--factory",
        String(factory),
      ],
      { cwd: f.trusted },
    );
  const pushed = (f) => branches(f.origin).split("\n").includes(BRANCH);
  const sensitive = [
    ["an instruction file", "CLAUDE.md"],
    ["a nested instruction file", "src/AGENTS.md"],
    ["a skill folder", ".claude/skills/x/SKILL.md"],
    ["another harness's skill folder", ".agents/skills/x/SKILL.md"],
    ["the runtime", ".github/agent-runtime/x.mjs"],
    ["a local action", ".github/actions/x/action.yml"],
    ["the policy file itself", ".github/agent-kit/implementation.json"],
  ];

  it("restricted, with no policy file or an explicit one, refuses what a grant would allow", () => {
    for (const policy of [undefined, { version: 1 }, { version: 1, mode: "restricted" }]) {
      for (const [, path] of sensitive) {
        const f = fixture(edit(path));
        const r = scoped(f, { policy, granted: true, token: "app" });
        assert.equal(r.code, 1, `${path}: ${r.text}`);
        assert.match(r.text, /restricted mode cannot publish/);
        assert.equal(pushed(f), false);
      }
    }
  });

  it("restricted still publishes ordinary source", () => {
    const f = fixture(edit("src/app.js"));
    assert.equal(scoped(f).code, 0);
    assert.equal(pushed(f), true);
  });

  for (const [what, path] of sensitive) {
    it(`supervised publishes ${what} under a grant, and refuses it without one`, () => {
      const none = fixture(edit(path));
      const refused = scoped(none, { policy: SUPERVISED });
      assert.equal(refused.code, 1, refused.text);
      assert.match(refused.text, /needs a grant/);
      assert.equal(pushed(none), false);
      const f = fixture(edit(path));
      const r = scoped(f, { policy: SUPERVISED, granted: true });
      assert.equal(r.code, 0, r.text);
      assert.equal(git(f.origin, "rev-parse", BRANCH), git(f.agent, "rev-parse", "HEAD"));
    });
  }

  it("a workflow file needs the grant, an App token and a policy that declares it can push one", () => {
    const path = ".github/workflows/x.yml";
    const cases = [
      [SUPERVISED, "job", /platform cannot publish workflow changes/],
      [{ version: 1, mode: "supervised" }, "app", /platform cannot publish workflow changes/],
    ];
    for (const [policy, token, why] of cases) {
      const f = fixture(edit(path));
      const r = scoped(f, { policy, granted: true, token });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, why);
      assert.equal(pushed(f), false);
    }
    const f = fixture(edit(path));
    const r = scoped(f, { policy: SUPERVISED, granted: true, token: "app" });
    assert.equal(r.code, 0, r.text);
    assert.equal(pushed(f), true);
  });

  it("refuses secrets, .git, hooks and MCP config in every mode, grant or not", () => {
    const custom = { version: 1, mode: "custom", scope_paths: ["**"], can_push_workflows: true };
    for (const policy of [undefined, SUPERVISED, custom]) {
      for (const path of [
        ".env",
        "app/.env.local",
        ".husky/pre-commit",
        ".mcp.json",
        ".codex/c.toml",
        ".claude/settings.json",
      ]) {
        const f = fixture(edit(path));
        const r = scoped(f, { policy, granted: true, token: "app" });
        assert.equal(r.code, 1, `${path}: ${r.text}`);
        assert.match(r.text, /no scope grants|protected path/);
        assert.equal(pushed(f), false);
      }
    }
  });

  it("refuses a symlink or a closing keyword even for a granted path", () => {
    const link = fixture((dir) => {
      git(dir, "rm", "-q", "--cached", "CLAUDE.md");
      rmSync(join(dir, "CLAUDE.md"));
      symlinkSync("src/app.js", join(dir, "CLAUDE.md"));
      commit(dir);
    });
    assert.match(
      scoped(link, { policy: SUPERVISED, granted: true }).text,
      /symlink or a submodule/,
    );
    const closing = fixture((dir) => {
      write(dir, "CLAUDE.md", "x\n");
      commit(dir, "fix: closes #7");
    });
    assert.match(scoped(closing, { policy: SUPERVISED, granted: true }).text, /closes an issue/);
  });

  it("custom: a path outside the scope is refused whatever the grant, and one inside needs it", () => {
    const policy = { version: 1, mode: "custom", scope_paths: ["src", "CLAUDE.md"] };
    const outside = fixture(edit("docs/a.md"));
    const refused = scoped(outside, { policy, granted: true });
    assert.equal(refused.code, 1, refused.text);
    assert.match(refused.text, /custom scope does not cover/);
    const needs = fixture(edit("CLAUDE.md"));
    assert.match(scoped(needs, { policy }).text, /needs a grant/);
    const f = fixture(edit("CLAUDE.md"));
    assert.equal(scoped(f, { policy, granted: true }).code, 0);
    assert.equal(scoped(fixture(edit("src/app.js")), { policy }).code, 0);
  });

  it("a policy's own approval-required paths ask for the grant too", () => {
    const policy = { version: 1, mode: "supervised", approval_required_paths: ["infra/**"] };
    assert.match(scoped(fixture(edit("infra/main.tf")), { policy }).text, /needs a grant/);
    assert.equal(scoped(fixture(edit("infra/main.tf")), { policy, granted: true }).code, 0);
    assert.equal(scoped(fixture(edit("src/app.js")), { policy }).code, 0);
  });

  it("a policy change in the same diff cannot approve itself", () => {
    const wider = { version: 1, mode: "custom", scope_paths: ["**"], can_push_workflows: true };
    const diff = (dir) => {
      write(dir, ".github/agent-kit/implementation.json", JSON.stringify(wider));
      write(dir, "CLAUDE.md", "mine\n");
      commit(dir);
    };
    for (const policy of [undefined, SUPERVISED]) {
      const f = fixture(diff);
      const r = scoped(f, { policy });
      assert.equal(r.code, 1, r.text);
      assert.equal(pushed(f), false);
    }
    const f = fixture(diff);
    assert.equal(scoped(f, { policy: SUPERVISED, granted: true }).code, 0);
  });

  it("refuses when the policy cannot be trusted: invalid, or the Factory's grantless build", () => {
    for (const bad of [
      "not json",
      { version: 1, mode: "everything" },
      { version: 1, mode: "custom" },
    ]) {
      const f = fixture(edit("src/app.js"));
      const r = scoped(f, { policy: bad, granted: true });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, /implementation policy is refused/);
      assert.equal(pushed(f), false);
    }
    const f = fixture(edit("CLAUDE.md"));
    const r = scoped(f, { policy: SUPERVISED, granted: true, factory: true });
    assert.match(r.text, /Factory build does not carry a grant/);
    assert.equal(pushed(f), false);
    const none = fixture(edit("src/app.js"));
    assert.equal(scoped(none, { policy: SUPERVISED, factory: true }).code, 0);
  });

  it("a missing policy path is restricted mode, and an unreadable one stops the run", () => {
    const f = fixture(edit("CLAUDE.md"));
    const r = run(
      [
        "push",
        "--bundle",
        f.bundle,
        "--result",
        resultFile(),
        "--base-sha",
        f.base,
        "--branch",
        BRANCH,
        "--base-branch",
        "main",
        "--policy-file",
        join(folder(), "none.json"),
        "--granted",
        "true",
        "--token",
        "app",
        "--factory",
        "false",
      ],
      { cwd: f.trusted },
    );
    assert.match(r.text, /restricted mode cannot publish/);
    const dir = fixture(edit("src/app.js"));
    const unreadable = run(
      [
        "push",
        "--bundle",
        dir.bundle,
        "--result",
        resultFile(),
        "--base-sha",
        dir.base,
        "--branch",
        BRANCH,
        "--base-branch",
        "main",
        "--policy-file",
        folder(),
      ],
      { cwd: dir.trusted },
    );
    assert.equal(unreadable.code, 1);
    assert.match(unreadable.text, /could not be read/);
  });
});

describe("implement publish: one active branch and a stop before extra scope", () => {
  const ALLOWED = ["docs/a.md", "docs/b.md", "src/app.js"];
  const allowedFile = (paths = ALLOWED) => {
    const file = join(folder(), "allowed.txt");
    writeFileSync(file, `${paths.join("\n")}\n`);
    return file;
  };
  const request = (paths, reason = "needs it") => ({
    title: "wider-paths: the fourth file",
    body: `\`\`\`agent-kit-wider-paths\n${JSON.stringify({ paths, reason })}\n\`\`\`\n`,
  });
  const plan = (n) => ({
    user: { login: "planner" },
    body: `<!-- agent-kit-plan-summary -->**Plan ${n} · Ready**\n`,
  });
  const stop = (f, { result, paths = ALLOWED, comments = [plan(1)], extra = [], env = {} } = {}) =>
    run(
      [
        "push",
        "--bundle",
        f.bundle,
        "--result",
        resultFile(result),
        "--base-sha",
        f.base,
        "--branch",
        BRANCH,
        "--base-branch",
        "main",
        "--allowed-paths",
        allowedFile(paths),
        "--issue",
        "7",
        ...extra,
      ],
      { cwd: f.trusted, state: { comments }, env: { TRUSTED_PLAN_AUTHOR: "planner", ...env } },
    );
  const checkpoint = (f) => {
    try {
      return git(f.origin, "rev-parse", `refs/heads/agent-kit/checkpoints/issue-7`);
    } catch {
      return null;
    }
  };
  const noBranch = (f) => assert.equal(branches(f.origin).split("\n").includes(BRANCH), false);

  describe("a request for a fourth path", () => {
    it("stops before the push, keeps the validated work and asks for a replan", () => {
      const f = fixture(edit("src/app.js"));
      const r = stop(f, { result: request(["src/fourth.js"]) });
      assert.equal(r.code, 1, r.text);
      assert.match(
        r.text,
        /Nothing was pushed: the implementer asked for 1 path\(s\) outside the plan; a person may re-run planning within its revision budget/,
      );
      assert.match(r.output, /^stopped=scope-request$/m);
      assert.match(r.output, /^replan=replan$/m);
      noBranch(f);
      assert.equal(checkpoint(f), git(f.agent, "rev-parse", "HEAD"));
      assert.match(r.output, new RegExp(`^checkpoint=${checkpoint(f)}$`, "m"));
    });

    it("reads the plan's revisions on the job token, which the App's cannot replace", () => {
      const f = fixture(edit("src/app.js"));
      const r = stop(f, {
        result: request(["src/fourth.js"]),
        env: { GH_TOKEN: "app-token", JOB_TOKEN: "job-token" },
      });
      const comments = r.calls.filter((c) => c.path.endsWith("/issues/7/comments?per_page=100"));
      assert.deepEqual(
        comments.map((c) => c.token),
        ["job-token"],
      );
    });

    it("keeps no checkpoint when the run reused the pull request's branch", () => {
      const f = fixture(edit("src/app.js"));
      git(f.agent, "push", "-q", f.origin, `HEAD:refs/heads/${BRANCH}`);
      const r = stop(f, { result: request(["src/fourth.js"]) });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, /no checkpoint was kept: the pull request's own branch is reused/);
      assert.equal(checkpoint(f), null);
    });

    it("keeps the checkpoint on a branch of its own, never the run's branch", () => {
      const f = fixture(edit("src/app.js"));
      stop(f, { result: request(["src/fourth.js"]) });
      assert.deepEqual(branches(f.origin).split("\n").sort(), [
        "agent-kit/checkpoints/issue-7",
        "main",
      ]);
    });

    it("names no path of the agent's in what it prints", () => {
      const f = fixture(edit("src/app.js"));
      const r = stop(f, { result: request(["src/secret-name.js"], "reason text") });
      assert.doesNotMatch(r.text, /secret-name|reason text/);
    });

    it("asks a person, whatever the revisions, when the paths need an approval", () => {
      const f = fixture(edit("src/app.js"));
      const r = stop(f, { result: request([".github/workflows/x.yml"]) });
      assert.match(r.output, /^replan=ask$/m);
    });

    it("asks a person too when a wildcard could stand for a sensitive folder", () => {
      for (const glob of [".github/**", ".github/*/ci.yml", ".*/skills/**", "**/CLAUDE.md"]) {
        const f = fixture(edit("src/app.js"));
        const r = stop(f, { result: request([glob]) });
        assert.match(r.output, /^replan=ask$/m, glob);
      }
      const f = fixture(edit("src/app.js"));
      assert.match(stop(f, { result: request(["docs/*.md"]) }).output, /^replan=replan$/m);
    });

    it("refuses a path no plan can allow", () => {
      const f = fixture(edit("src/app.js"));
      const r = stop(f, { result: request([".env"]) });
      assert.match(r.output, /^replan=refuse$/m);
      assert.match(r.text, /can never be allowed/);
    });

    it("is no request when every path is already allowed", () => {
      const f = fixture(edit("src/app.js"));
      const r = stop(f, { result: request(["docs/a.md"]) });
      assert.equal(r.code, 1);
      assert.match(r.text, /already allows/);
      assert.equal(checkpoint(f), null);
    });

    it("refuses a request it cannot read", () => {
      const f = fixture(edit("src/app.js"));
      for (const result of [
        { title: "wider-paths: x", body: "no block" },
        request(["../escape"]),
        request([]),
        { title: "wider-paths: x", body: '```agent-kit-wider-paths\n{"paths":["a"]}\n```' },
        {
          version: 1,
          outcome: "partial",
          title: "wider-paths: x",
          changes: "c",
          outstanding: ["o"],
        },
      ]) {
        const r = stop(f, { result });
        assert.equal(r.code, 1, JSON.stringify(result));
        assert.match(r.text, /not readable/);
        assert.equal(r.output.includes("replan="), false);
      }
      assert.equal(checkpoint(f), null);
    });

    it("needs the plan's Allowed paths to compare with", () => {
      const f = fixture(edit("src/app.js"));
      const r = run(
        [
          "push",
          "--bundle",
          f.bundle,
          "--result",
          resultFile(request(["x/y.js"])),
          "--base-sha",
          f.base,
          "--branch",
          BRANCH,
          "--base-branch",
          "main",
        ],
        { cwd: f.trusted },
      );
      assert.equal(r.code, 1);
      assert.match(r.text, /no Allowed paths/);
    });
  });

  describe("the automatic revision limit", () => {
    const replan = (f, comments, extra) =>
      /^replan=(\w+)$/m.exec(
        stop(f, { result: request(["src/fourth.js"]), comments, extra }).output,
      )?.[1];

    it("replans after the first plan and after the second", () => {
      const f = fixture(edit("src/app.js"));
      assert.equal(replan(f, [plan(1)]), "replan");
      assert.equal(replan(f, [plan(2)]), "replan");
    });

    it("asks at the limit of two revisions", () => {
      const f = fixture(edit("src/app.js"));
      assert.equal(replan(f, [plan(3)]), "ask");
      assert.equal(replan(f, [plan(1), plan(5)]), "ask");
    });

    it("takes the Consumer's own limit", () => {
      const f = fixture(edit("src/app.js"));
      assert.equal(replan(f, [plan(3)], ["--replan-limit", "3"]), "replan");
      assert.equal(replan(f, [plan(1)], ["--replan-limit", "0"]), "ask");
      assert.equal(replan(f, [plan(3)], ["--replan-limit", "nonsense"]), "ask");
    });

    it("asks when the plan's revision cannot be read", () => {
      const f = fixture(edit("src/app.js"));
      assert.equal(replan(f, []), "ask");
      assert.equal(replan(f, [{ user: { login: "someone" }, body: "**Plan 1 · Ready**" }]), "ask");
    });

    it("reads no revision from a comment of anyone but the plan's author", () => {
      const f = fixture(edit("src/app.js"));
      const forged = { user: { login: "someone" }, body: "**Plan 9 · Ready**" };
      assert.equal(replan(f, [plan(1), forged]), "replan");
    });
  });

  describe("recovering a checkpoint", () => {
    it("keeps no checkpoint for work outside the plan, even when a later commit puts it back", () => {
      const f = fixture((dir) => {
        edit("src/outside.js")(dir);
        git(dir, "rm", "-q", "src/outside.js");
        commit(dir, "revert");
      });
      const r = stop(f, { result: request(["src/fourth.js"]) });
      assert.match(r.text, /no checkpoint was kept: the work did not pass the checks/);
      assert.equal(checkpoint(f), null);
      assert.match(r.output, /^checkpoint=$/m);
    });

    it("stops without a checkpoint when the bundle is missing", () => {
      const f = fixture(edit("src/app.js"));
      rmSync(f.bundle);
      const r = stop(f, { result: request(["src/fourth.js"]) });
      assert.equal(r.code, 1);
      assert.match(r.text, /no checkpoint was kept/);
      assert.match(r.output, /^replan=replan$/m);
    });

    it("replaces the checkpoint of an earlier stop only when it still holds what was read", () => {
      const f = fixture(edit("src/app.js"));
      stop(f, { result: request(["src/fourth.js"]) });
      const first = checkpoint(f);
      // A later Attempt's validated work: the bundle on the same base, one more commit.
      edit("docs/a.md", "more\n")(f.agent);
      const next = join(folder(), "next.bundle");
      git(f.agent, "bundle", "create", "-q", next, `^${f.base}`, "HEAD");
      const r = run(
        [
          "push",
          "--bundle",
          next,
          "--result",
          resultFile(request(["src/fourth.js"])),
          "--base-sha",
          f.base,
          "--branch",
          BRANCH,
          "--base-branch",
          "main",
          "--allowed-paths",
          allowedFile(),
          "--issue",
          "7",
        ],
        { cwd: f.trusted, state: { comments: [plan(1)] }, env: { TRUSTED_PLAN_AUTHOR: "planner" } },
      );
      assert.equal(r.code, 1, r.text);
      assert.notEqual(checkpoint(f), first);
      assert.equal(checkpoint(f), git(f.agent, "rev-parse", "HEAD"));
    });
  });

  describe("building on a recovered checkpoint", () => {
    /** A run that stopped and kept its work, then the next run's bundle on top of that checkpoint. */
    function recovered() {
      const f = fixture(edit("src/app.js"));
      stop(f, { result: request(["src/fourth.js"]) });
      const saved = checkpoint(f);
      git(f.trusted, "fetch", "-q", "origin");
      edit("docs/a.md", "next\n")(f.agent);
      const bundle = join(folder(), "next.bundle");
      git(f.agent, "bundle", "create", "-q", bundle, `^${saved}`, "HEAD");
      return { ...f, saved, bundle };
    }
    const resume = (f, paths = [...ALLOWED, "src/fourth.js"]) =>
      run(
        [
          "push",
          "--bundle",
          f.bundle,
          "--result",
          resultFile(),
          "--base-sha",
          f.saved,
          "--branch",
          BRANCH,
          "--base-branch",
          "main",
          "--allowed-paths",
          allowedFile(paths),
          "--issue",
          "7",
        ],
        { cwd: f.trusted },
      );

    it("opens the issue's branch on the saved work and the new commits", () => {
      const f = recovered();
      const r = resume(f);
      assert.equal(r.code, 0, r.text);
      assert.equal(git(f.origin, "rev-parse", BRANCH), git(f.agent, "rev-parse", "HEAD"));
      assert.equal(git(f.origin, "rev-list", "--count", `main..${BRANCH}`), "2");
    });

    it("removes the checkpoint once the branch is pushed, so closed work is never restored", () => {
      const f = recovered();
      assert.equal(resume(f).code, 0);
      assert.equal(checkpoint(f), null);
    });

    it("reads the saved work again against the revised plan, and refuses what it no longer allows", () => {
      const f = recovered();
      const r = resume(f, ["docs/**"]);
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, /does not allow: restart from the plan/);
      assert.equal(branches(f.origin).split("\n").includes(BRANCH), false);
    });

    it("refuses saved work that touches a protected path", () => {
      const f = fixture(edit("src/app.js"));
      git(f.agent, "checkout", "-q", "-b", "saved");
      edit(".codex/config.toml", "mine\n")(f.agent);
      git(f.agent, "push", "-q", f.origin, "HEAD:refs/heads/agent-kit/checkpoints/issue-7");
      const saved = git(f.agent, "rev-parse", "HEAD");
      git(f.trusted, "fetch", "-q", "origin");
      edit("docs/a.md", "next\n")(f.agent);
      const bundle = join(folder(), "next.bundle");
      git(f.agent, "bundle", "create", "-q", bundle, `^${saved}`, "HEAD");
      const r = resume({ ...f, saved, bundle });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, /no scope grants/);
    });
  });

  describe("reusing the active branch", () => {
    /** The branch an earlier Attempt pushed, and a bundle of the next Attempt's commit on it. */
    function second() {
      const f = fixture(edit("src/app.js"));
      git(f.agent, "push", "-q", f.origin, `HEAD:refs/heads/${BRANCH}`);
      const head = git(f.agent, "rev-parse", "HEAD");
      // The publish job's checkout has full history, so it holds the branch the run started on.
      git(f.trusted, "fetch", "-q", "origin");
      edit("docs/a.md", "second\n")(f.agent);
      const bundle = join(folder(), "second.bundle");
      git(f.agent, "bundle", "create", "-q", bundle, `^${head}`, "HEAD");
      return { ...f, head, bundle, tip: git(f.agent, "rev-parse", "HEAD") };
    }
    const next = (f, base = f.head) => push(f, { base, bundle: f.bundle });

    it("adds the next Attempt's commits to the branch, as a fast-forward", () => {
      const f = second();
      const r = next(f);
      assert.equal(r.code, 0, r.text);
      assert.equal(git(f.origin, "rev-parse", BRANCH), f.tip);
      assert.equal(git(f.origin, "merge-base", "--is-ancestor", f.head, BRANCH) || "ok", "ok");
      assert.equal(git(f.origin, "rev-list", "--count", `${f.head}..${BRANCH}`), "1");
    });

    it("keeps a person's push made after the run started, and overwrites nothing", () => {
      const f = second();
      const other = folder();
      git(other, "clone", "-q", f.origin, ".");
      git(other, "checkout", "-q", BRANCH);
      write(other, "src/person.js", "mine\n");
      commit(other, "person: my fix");
      git(other, "push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`);
      const person = git(other, "rev-parse", "HEAD");
      const r = next(f);
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, /a push of a person's is kept/);
      assert.equal(git(f.origin, "rev-parse", BRANCH), person);
      assert.equal(r.output.includes("sha="), false);
    });

    it("refuses a bundle that starts anywhere but the branch's head", () => {
      const f = second();
      const r = next(f, f.base);
      assert.equal(r.code, 1, r.text);
      assert.equal(git(f.origin, "rev-parse", BRANCH), f.head);
    });

    it("never passes a force option to the push", () => {
      assert.doesNotMatch(readFileSync(SCRIPT, "utf8"), /["']--force["']|["']-f["']|"\+HEAD|`\+/);
    });
  });
});

describe("implement publish: one pull request per issue", () => {
  const repo = (() => {
    const f = fixture(edit("src/app.js"));
    git(f.agent, "push", "-q", f.origin, `HEAD:refs/heads/${BRANCH}`);
    const sha = git(f.agent, "rev-parse", "HEAD");
    git(f.agent, "checkout", "-q", "--detach", f.base);
    git(f.trusted, "fetch", "-q", "origin");
    return { ...f, sha };
  })();
  const other = (over = {}) => ({
    number: 5,
    html_url: `https://github.com/${REPO}/pull/5`,
    head: { ref: "claude/issue-7-earlier", sha: "e".repeat(40), repo: { full_name: REPO } },
    user: { login: "github-actions[bot]", type: "Bot" },
    body: "## Issues\n\nCloses #7\n",
    ...over,
  });
  const open = (pulls) =>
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
        repo.sha,
        "--result",
        resultFile(),
        "--verified",
        "passed",
      ],
      { cwd: repo.trusted, state: { head: repo.sha, pulls } },
    );
  const created = (r) => r.calls.some((c) => c.method === "POST" && c.path.endsWith("/pulls"));

  it("opens none when an earlier run's branch already has one, and names that one", () => {
    const r = open([other()]);
    assert.equal(r.code, 0, r.text);
    assert.equal(created(r), false);
    assert.match(r.output, /^number=5$/m);
    assert.match(r.output, /^url=https:\/\/github\.com\/owner\/repo\/pull\/5$/m);
  });

  it("finds partial work, whose body says Related to", () => {
    assert.equal(created(open([other({ body: "Related to #7\n" })])), false);
  });

  it("opens none beside a person's pull request for the issue", () => {
    const r = open([other({ user: { login: "dana", type: "User" } })]);
    assert.equal(r.code, 0, r.text);
    assert.equal(created(r), false);
    assert.equal(r.output.includes("number="), false);
  });

  it("opens none beside another bot's pull request for the issue either", () => {
    const r = open([other({ user: { login: "dependabot[bot]", type: "Bot" } })]);
    assert.equal(r.code, 0, r.text);
    assert.equal(created(r), false);
    assert.equal(r.output.includes("number="), false);
  });

  it("opens one when the open pull requests are for other issues", () => {
    assert.equal(created(open([other({ body: "Closes #70" })])), true);
  });

  it("does not open a second for simultaneous retries once the first exists", () => {
    const first = open([]);
    const second = open([
      other({ number: 12, head: { ref: BRANCH, sha: repo.sha, repo: { full_name: REPO } } }),
    ]);
    assert.equal(created(first), true);
    assert.equal(created(second), false);
  });
});
