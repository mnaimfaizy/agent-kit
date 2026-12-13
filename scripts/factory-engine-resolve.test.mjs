// The Orchestrate engine's resolve Stage, over real git repositories: the sweep's
// `resolve` Claim run on a detached worktree at the pull request head, the agent's merge and
// its questions taken through the Outbox, and the Workflow engine's own trusted steps
// (build/resolve.mjs) deciding what is pushed or asked. The fake Launcher's "agent" runs the
// resolve-merge-conflicts skill's own script; GitHub and the push are fakes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { STATES } from "../cli/src/factory/sweep/states.mjs";

import { widerPathsRequestFor } from "../cli/src/factory/build/notes.mjs";
import { parseDecisionRequest } from "../cli/src/factory/decision/request.mjs";
import { createLocalEngine } from "../cli/src/factory/engine/local-engine.mjs";
import { resolveStageSettings } from "../cli/src/factory/engine/resolve.mjs";
import { checkResolveEntry } from "../cli/src/factory/outbox/check.mjs";
import { createPipelines, TRUSTED_READS } from "../cli/src/factory/run/pipelines.mjs";
import { describeStageGaps, stageStartupGaps } from "../cli/src/factory/run/secrets.mjs";
import { createCheckouts } from "../cli/src/factory/run/worktree.mjs";
import { releaseClaimBody } from "../cli/src/factory/sweep/markers.mjs";
import { resolvedNotes, resolveFailed } from "../cli/src/factory/sweep/resolve-notes.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";
import { main } from "../cli/src/cli.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import { readTask, SKILL_FILES } from "../cli/src/stage/resolve-conflicts.mjs";

const SKILL = fileURLToPath(new URL("../skills/resolve-merge-conflicts", import.meta.url));
const SKILL_ON_DEFAULT_BRANCH = ".agents/skills/resolve-merge-conflicts/";
const DEV = "dev-user";
const BRANCH = "factory/7/attempt-1";
const TRUSTED = "c".repeat(40);
// The real path: the skill runs only when invoked by it, and macOS links /var to /private/var.
const root = realpathSync(mkdtempSync(join(tmpdir(), "factory-engine-resolve-")));
after(() => rmSync(root, { recursive: true, force: true }));

const runner = runnerFor("factory-run");
const gitIn = (cwd, args) => runner("git", args, { cwd });
const sh = (cwd, ...args) => {
  const r = gitIn(cwd, args);
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const put = (cwd, path, text) => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text);
};
const commitAll = (cwd, message) => {
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "-q", "-m", message);
  return sh(cwd, "rev-parse", "HEAD");
};
const identify = (cwd) => {
  sh(cwd, "config", "user.name", "t");
  sh(cwd, "config", "user.email", "t@example.test");
  sh(cwd, "config", "commit.gpgsign", "false");
};

let n = 0;
/**
 * GitHub's side: a pull request head and a base that conflict in `src/a.txt`. The engine's
 * clone (`repo`) is of the same repository, or, with `behind`, has the head and not the base.
 */
function conflicted({ behind = false } = {}) {
  const dir = join(root, `case-${++n}`);
  const upstream = join(dir, "upstream");
  mkdirSync(upstream, { recursive: true });
  sh(upstream, "init", "-q", "-b", "main");
  identify(upstream);
  put(upstream, "src/a.txt", "one\n");
  put(upstream, "docs/b.txt", "docs\n");
  put(upstream, ".gitignore", "node_modules\n");
  commitAll(upstream, "start");
  sh(upstream, "checkout", "-q", "-b", BRANCH);
  put(upstream, "src/a.txt", "from the branch\n");
  const head = commitAll(upstream, "branch change");
  sh(upstream, "checkout", "-q", "main");
  put(upstream, "src/a.txt", "from the base\n");
  const base = commitAll(upstream, "base change");
  const repo = join(dir, "repo");
  const only = behind ? ["--no-local", "--single-branch", "--branch", BRANCH] : [];
  sh(dir, "clone", "-q", ...only, upstream, repo);
  identify(repo);
  return { dir, upstream, repo, head, base };
}

const PLAN = [
  "<!-- agent-kit-plan plan=1 claim=c7 -->**Plan 1**",
  "```agent-kit-plan",
  JSON.stringify({
    plan_version: 1,
    risk: "low",
    risk_reason: "Small.",
    allowed_paths: ["src/**"],
    size: "s",
    qa: "none",
    test_plan: [{ criterion: "It works", check: "unit", how: "Run the tests." }],
  }),
  "```",
].join("\n");

const QUESTION = {
  question: "Which text stays?",
  options: ["The branch's", "The base's"],
  evidence: {
    branch: [{ path: "src/a.txt", quote: "from the branch" }],
    base: [{ path: "src/a.txt", quote: "from the base" }],
  },
  recommendation: { option: 2, why: "it is newer." },
};

/** The resolver in the sandbox: the skill's own script on a clone of the checkout it was given. */
function resolveInSandbox(c, launch, { forge } = {}) {
  const inputs = launch.inputPaths.map((path) => ({
    name: basename(path),
    data: readFileSync(path),
  }));
  const { task } = readTask(inputs);
  const box = join(c.dir, "sandbox");
  sh(c.dir, "clone", "-q", c.upstream, box);
  identify(box);
  sh(box, "checkout", "-q", "--detach", c.head);
  sh(box, "update-ref", `refs/heads/${task.branch}`, c.head);
  sh(box, "update-ref", `refs/remotes/origin/${task.base}`, task.base_sha);
  if (launch.setupPath) {
    const setup = spawnSync("bash", ["-e", launch.setupPath], { cwd: box });
    if (setup.error) throw setup.error;
    if (setup.status !== 0) return setup.status ?? 1;
  }
  const work = join(c.dir, "work");
  const script = launch.inputPaths.find((path) => basename(path) === "resolve.mjs");
  const skill = (...args) => {
    const r = runner(process.execPath, [script, ...args], { cwd: box });
    assert.equal(r.status, 0, r.stderr);
  };
  skill(
    ...["start", "--branch", task.branch, "--base", `origin/${task.base}`, "--dir", work],
    ...task.paths.flatMap((path) => ["--path", path]),
  );
  const dependencies = join(box, "node_modules");
  if (existsSync(dependencies)) symlinkSync(dependencies, join(work, "worktree", "node_modules"));
  writeFileSync(join(work, "worktree", "src/a.txt"), "from both\n");
  writeFileSync(
    join(c.dir, "notes.json"),
    JSON.stringify({ files: [{ path: "src/a.txt", kept: "Both." }], outside: [] }),
  );
  const verifyPath = launch.inputPaths.find((path) => basename(path) === "verify.sh");
  const command = verifyPath ? `bash '${verifyPath}'` : "true";
  const finished = runner(
    process.execPath,
    [script, "finish", "--dir", work, "--notes", join(c.dir, "notes.json"), "--test", command],
    { cwd: box },
  );
  if (finished.status !== 0) {
    if (verifyPath) return finished.status ?? 1;
    assert.equal(finished.status, 0, finished.stderr);
  }
  sh(box, "update-ref", "--no-deref", "HEAD", sh(box, "rev-parse", `refs/heads/${task.branch}`));
  const result = JSON.parse(readFileSync(join(work, "result.json"), "utf8"));
  forge?.({ box, result });
  sh(box, "bundle", "create", "-q", launch.bundlePath, "HEAD", `^${c.head}`, `^${c.base}`);
  writeFileSync(launch.resultPath, JSON.stringify(result));
}

/** A resolver that asks a person: a result, and no bundle, as it commits nothing. */
const asking = (c, kind, extra) => (launch) =>
  writeFileSync(
    launch.resultPath,
    JSON.stringify({
      version: 1,
      result: kind,
      branch: BRANCH,
      base: "origin/main",
      base_sha: c.base,
      from: c.head,
      head: c.head,
      ...extra,
    }),
  );

/**
 * One resolve Stage run over the real trusted steps. `agent(launch)` is what the sandbox
 * leaves; `code` is the Launcher's exit code.
 */
function run(
  c,
  {
    agent = (launch) => resolveInSandbox(c, launch),
    code = 0,
    env = { ANTHROPIC_API_KEY: "sk-test" },
    comments = [],
    skill = true,
    pushStatus = 0,
    postStatus = 0,
    cancel = false,
    compareFiles = [],
    config = null,
  } = {},
) {
  const posted = [];
  const pushes = [];
  const calls = [];
  const logs = [];
  const launches = [];
  const controller = new AbortController();
  const runDir = join(c.dir, "run");
  const all = () => [{ author: DEV, body: PLAN }, ...comments].map((x, id) => ({ id, ...x }));
  const checkouts = createCheckouts({
    runner,
    cwd: c.repo,
    tmpDir: join(c.dir, "state"),
    fetchUrl: c.upstream,
  });
  const ctx = {
    repo: "o/r",
    identity: DEV,
    issue: 7,
    stage: "resolve",
    attempt: 1,
    claim: "n7a1",
    signal: controller.signal,
    trace: {},
    env,
    gh: (args, input) => {
      if (input !== undefined) {
        posted.push({ path: args[1], body: JSON.parse(input).body });
        return { status: postStatus, stdout: "{}", stderr: "" };
      }
      const path = args.at(-1);
      const pull = {
        number: 12,
        state: "open",
        head: { ref: BRANCH, sha: c.head, repo: { full_name: "o/r" } },
        base: { ref: "main" },
      };
      if (path.includes("/compare/")) {
        return { status: 0, stdout: JSON.stringify({ files: compareFiles }), stderr: "" };
      }
      const body = path.includes("/pulls?") ? [[pull]] : { object: { sha: c.base } };
      return { status: 0, stdout: JSON.stringify(body), stderr: "" };
    },
    git: (args, opts = {}) => {
      if (args[0] === "push") {
        pushes.push({ args, opts });
        return { status: pushStatus, stdout: "", stderr: "" };
      }
      calls.push(["git", args.join(" "), opts]);
      const url = "https://github.com/o/r.git";
      return gitIn(
        c.repo,
        args.map((a) => (a === url ? c.upstream : a)),
      );
    },
    tracker: {
      readComments: all,
      readWriters: () => ["maintainer"],
      readFile: (path, ref) => {
        assert.equal(path, ".github/factory/config.json");
        assert.equal(ref, TRUSTED);
        return config;
      },
    },
    checkout: checkouts,
    runDir: () => runDir,
    trustedCommit: () => TRUSTED,
    readTrusted: (path) => {
      if (!skill || !path.startsWith(SKILL_ON_DEFAULT_BRANCH)) {
        throw new Error(`${path} is not on the default branch`);
      }
      return readFileSync(join(SKILL, path.slice(SKILL_ON_DEFAULT_BRANCH.length)), "utf8");
    },
    writeFile: (path, text, { mode = 0o600 } = {}) => {
      rmSync(path, { force: true });
      writeFileSync(path, text, { mode });
    },
    runScript: (file, args, extraEnv) => {
      calls.push(["script", args[0], extraEnv]);
      return runner(process.execPath, [file, ...args], { env: extraEnv });
    },
    log: (line) => logs.push(line),
    launch: async (launch) => {
      const at = {
        head: sh(launch.cwd, "rev-parse", "HEAD"),
        detached: gitIn(launch.cwd, ["symbolic-ref", "-q", "HEAD"]).status !== 0,
        brief: readFileSync(launch.briefPath, "utf8"),
        setup: launch.setupPath && readFileSync(launch.setupPath, "utf8"),
        inputs: Object.fromEntries(
          launch.inputPaths.map((p) => [basename(p), readFileSync(p, "utf8")]),
        ),
      };
      launches.push({ ...launch, at });
      if (cancel) controller.abort();
      const agentCode = await agent(launch);
      writeFileSync(launch.usagePath, '{"tokens":42,"stopped":null}');
      return agentCode ?? code;
    },
  };
  const commands = {
    limits: ({ args, appendOutput }) => (
      calls.push(["limits", args.join(" ")]),
      appendOutput("flags=--max-turns 5 --max-tokens 900 --scan-minutes 3"),
      0
    ),
    release: ({ args }) => (calls.push(["release", args.join(" ")]), 0),
  };
  const go = () => createPipelines(commands).resolve(ctx);
  const released = () => calls.find((x) => x[0] === "release")?.[1];
  const outbox = () => JSON.parse(readFileSync(join(runDir, "outbox", "001.json"), "utf8"));
  return { go, ctx, commands, posted, pushes, calls, logs, launches, released, outbox, runDir };
}

const engineAuthor = (login) => login === DEV;
const asComments = (posted) => posted.map((p, id) => ({ id, author: DEV, body: p.body }));
const onIssue = (posted) => posted.filter((p) => p.path === "repos/o/r/issues/7/comments");

/** Nothing pushed, and the issue holds the failure note the sweep counts as one Attempt. */
function failedAttempt(got, reason) {
  assert.deepEqual(got.pushes, []);
  assert.ok(resolveFailed(asComments(onIssue(got.posted)), engineAuthor, "n7a1"));
  if (reason) assert.match(got.posted.at(-1).body, reason);
  assert.match(got.released(), /--stage resolve --exit-code [1-9]/);
}

const worktreeGone = (launch) => assert.equal(existsSync(launch.cwd), false, "worktree removed");

test("the resolve Stage runs on a detached worktree at the pull request head, removed when it ends", async () => {
  const c = conflicted();
  const got = run(c);
  const before = sh(c.repo, "rev-parse", "HEAD");
  assert.deepEqual(await got.go(), { outcome: "done" }, got.logs.join("\n"));
  const [launch] = got.launches;
  assert.equal(launch.stage, "resolve");
  assert.notEqual(launch.cwd, c.repo);
  assert.equal(launch.at.head, c.head);
  assert.equal(launch.at.detached, true);
  assert.equal(launch.setupPath, undefined);
  worktreeGone(launch);
  assert.equal(sh(c.repo, "rev-parse", "HEAD"), before, "the host's checkout never moves");
});

test("the Launcher gets the Workflow engine's brief and inputs, the limits and the Snapshot", async () => {
  const c = conflicted();
  const got = run(c);
  await got.go();
  const [launch] = got.launches;
  assert.equal(launch.harness, "claude-code");
  assert.equal(launch.model, "claude-opus-5-5");
  assert.equal(launch.effort, undefined);
  assert.equal(launch.trustedRef, TRUSTED);
  assert.deepEqual(launch.limitFlags, {
    "max-turns": "5",
    "max-tokens": "900",
    "scan-minutes": "3",
  });
  assert.match(
    got.calls.find((x) => x[0] === "limits")[1],
    /--stage resolve --harness claude-code/,
  );
  assert.deepEqual(Object.keys(launch.at.inputs).sort(), [
    "RESULT.md",
    "SKILL.md",
    "resolve-task.json",
    "resolve.mjs",
    "result.mjs",
    "snapshot.json",
  ]);
  assert.deepEqual(JSON.parse(launch.at.inputs["resolve-task.json"]), {
    branch: BRANCH,
    base: "main",
    base_sha: c.base,
    paths: ["src/**"],
  });
  assert.deepEqual(JSON.parse(launch.at.inputs["snapshot.json"]), {
    version: 1,
    repo: "o/r",
    issue: 7,
    claim: "n7a1",
    pull: { number: 12, branch: BRANCH, head: c.head },
    base: { ref: "main", sha: c.base },
    allowed_paths: ["src/**"],
  });
  assert.match(launch.at.brief, /# Conflict resolution: pull request #12/);
  assert.match(launch.at.brief, /\/agent-kit\/in\/snapshot\.json/);
});

test("the resolve Stage passes the default branch's checks to the Launcher", async () => {
  const got = run(conflicted(), {
    agent: () => {},
    config: JSON.stringify({
      resolve: {
        test_command: "npm test\r\nnpm run lint",
        setup_commands: "npm ci\r\nnpm run prepare-tests",
        setup_registries: "registry.npmjs.org\nregistry.example.test",
        setup_paths: "/opt/test-cache\n/root/.cache/ms-playwright",
      },
    }),
  });
  await got.go();
  const [launch] = got.launches;
  assert.equal(launch.at.inputs["verify.sh"], "set -eo pipefail\nnpm test\nnpm run lint\n");
  assert.equal(
    launch.at.setup,
    "export npm_config_ignore_scripts=true YARN_ENABLE_SCRIPTS=false\nnpm ci\nnpm run prepare-tests\n",
  );
  assert.equal(launch.setupRegistries, "registry.npmjs.org\nregistry.example.test");
  assert.equal(launch.setupPaths, "/opt/test-cache\n/root/.cache/ms-playwright");
});

const RESOLVE_SETUP = "mkdir -p node_modules\nprintf ready > node_modules/resolve-fixture";
const RESOLVE_TEST =
  'test "$(cat node_modules/resolve-fixture)" = ready\ngrep -qx "from both" src/a.txt';

test("the resolve Stage can push when the configured tests pass with setup's dependencies", async () => {
  const got = run(conflicted(), {
    config: JSON.stringify({
      resolve: { setup_commands: RESOLVE_SETUP, test_command: RESOLVE_TEST },
    }),
  });
  assert.deepEqual(await got.go(), { outcome: "done" }, got.logs.join("\n"));
  assert.equal(got.pushes.length, 1);
});

for (const [name, resolve] of [
  ["setup fails", { setup_commands: "exit 7", test_command: RESOLVE_TEST }],
  ["the configured tests fail", { setup_commands: RESOLVE_SETUP, test_command: "exit 7" }],
]) {
  test(`the resolve Stage records a failed Attempt when ${name}`, async () => {
    const got = run(conflicted(), { config: JSON.stringify({ resolve }) });
    assert.equal((await got.go()).outcome, "failed");
    assert.match(got.logs.join("\n"), /the Launcher exited [1-9]/);
    failedAttempt(got);
  });
}

test("invalid resolve settings stop the Stage before launching", async () => {
  const got = run(conflicted(), { config: '{"resolve":{"test_command":false}}' });
  assert.equal((await got.go()).outcome, "failed");
  assert.deepEqual(got.launches, []);
  assert.match(got.logs.join("\n"), /resolve\.test_command must be a string/);
  failedAttempt(got);
});

test("a resolution goes through the Outbox and is pushed as one merge commit of the base into the head", async () => {
  const c = conflicted();
  const got = run(c);
  await got.go();
  assert.equal(got.pushes.length, 1);
  const [{ args, opts }] = got.pushes;
  assert.deepEqual(args.slice(0, 2), ["push", "https://github.com/o/r.git"]);
  assert.equal(opts.push, true);
  const [commit, ref] = args[2].split(":");
  assert.equal(ref, `refs/heads/${BRANCH}`);
  assert.equal(
    sh(c.repo, "rev-list", "--parents", "-n", "1", commit),
    `${commit} ${c.head} ${c.base}`,
  );
  assert.deepEqual(got.outbox(), {
    kind: "push",
    branch: BRANCH,
    base: c.head,
    bundle: "branch.bundle",
  });
  assert.deepEqual(
    resolvedNotes(asComments(onIssue(got.posted)), engineAuthor).map((r) => [r.claim, r.head]),
    [["n7a1", commit]],
  );
  const comment = got.posted.find((p) => p.path === "repos/o/r/issues/12/comments");
  assert.match(comment.body, /agent-kit:conflict-resolution v=1 result=resolved/);
  assert.match(got.released(), /--stage resolve --exit-code 0 --usage /);
});

test("a base that changes workflow files asks a person before the Launcher, and spends no token", async () => {
  const c = conflicted();
  const got = run(c, { compareFiles: [{ filename: ".github/workflows/ci.yml" }] });
  assert.deepEqual(await got.go(), { outcome: "asked" }, got.logs.join("\n"));
  assert.deepEqual(got.launches, []);
  assert.deepEqual(got.pushes, []);
  const [request] = onIssue(got.posted);
  assert.equal(parseDecisionRequest(request.body)?.claim, "n7a1");
  assert.match(request.body, /\.github\/workflows\/ci\.yml/);
  assert.match(got.released(), /--stage resolve --exit-code 0 --usage /);
  const usage = got.released().split("--usage ")[1].split(" ")[0];
  assert.deepEqual(JSON.parse(readFileSync(usage, "utf8")), { stopped: null, tokens: 0 });
});

test("the run leaves the Run Record the head it resolved and the Launcher's exit code", async () => {
  const c = conflicted();
  const got = run(c);
  await got.go();
  assert.deepEqual(got.ctx.trace, { head: c.head, launcherCode: 0 });
});

test("the checks run the skill's script without the engine's token", async () => {
  const c = conflicted();
  const got = run(c);
  await got.go();
  const scripts = got.calls.filter((x) => x[0] === "script");
  assert.ok(scripts.length);
  for (const [, , env] of scripts) assert.equal(env.GH_TOKEN, "");
});

test("a base the engine's clone does not have is fetched by URL before the Launcher", async () => {
  const c = conflicted({ behind: true });
  assert.notEqual(gitIn(c.repo, ["cat-file", "-e", c.base]).status, 0);
  const got = run(c);
  assert.deepEqual(await got.go(), { outcome: "done" }, got.logs.join("\n"));
  const fetch = got.calls.find((x) => x[0] === "git" && x[1].startsWith("fetch "));
  assert.match(fetch[1], /https:\/\/github\.com\/o\/r\.git/);
  assert.deepEqual(fetch[2], { push: true });
});

test("a push of anything but one merge commit is refused: nothing pushed, one failed Attempt", async () => {
  const c = conflicted();
  const oneParent = ({ box }) => {
    sh(box, "checkout", "-q", "--force", "--detach", c.head);
    put(box, "src/a.txt", "again\n");
    commitAll(box, "one parent");
  };
  const got = run(c, { agent: (l) => resolveInSandbox(c, l, { forge: oneParent }) });
  assert.equal((await got.go()).outcome, "failed");
  failedAttempt(got, /not one merge commit/);
  worktreeGone(got.launches[0]);
});

test("a push that changes a path outside the Allowed paths is refused", async () => {
  const c = conflicted();
  const wider = ({ box, result }) => {
    sh(box, "checkout", "-q", "--force", "--detach", "HEAD");
    sh(box, "clean", "-q", "-fd");
    const parents = sh(box, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").slice(1);
    put(box, "docs/b.txt", "changed\n");
    sh(box, "add", "-A");
    const tree = sh(box, "write-tree");
    const merge = sh(box, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "x");
    sh(box, "update-ref", "--no-deref", "HEAD", merge);
    result.outside = [{ path: "docs/b.txt", why: "The build needs it." }];
  };
  const got = run(c, { agent: (l) => resolveInSandbox(c, l, { forge: wider }) });
  await got.go();
  failedAttempt(got, /outside the plan's Allowed paths/);
});

test("the Outbox takes a push to the task's attempt branch only, and only a checked one", () => {
  const known = { issue: 7, branch: BRANCH, head: "a".repeat(40), ending: "ok" };
  const push = { kind: "push", branch: BRANCH, base: "a".repeat(40), bundle: "branch.bundle" };
  assert.deepEqual(checkResolveEntry(push, known), { ok: true });
  for (const [entry, state, reason] of [
    [{ ...push, branch: "main" }, { ...known, branch: "main" }, /attempt branch/],
    [{ ...push, branch: "factory/8/attempt-1" }, known, /attempt branch/],
    [push, { ...known, branch: "factory/8/attempt-1" }, /attempt branch/],
    [{ ...push, base: "b".repeat(40) }, known, /head this Stage resolved/],
    [push, { ...known, ending: "failed" }, /did not pass/],
    [push, { ...known, ending: "question" }, /did not pass/],
    [{ kind: "decision" }, known, /did not pass/],
    [{ kind: "ruling" }, known, /push or decision/],
    [{ ...push, force: true }, known, /no key "force"/],
    [null, known, /an object/],
  ]) {
    const got = checkResolveEntry(entry, state);
    assert.equal(got.ok, false, JSON.stringify(entry));
    assert.match(got.reason, reason);
  }
  assert.deepEqual(checkResolveEntry({ kind: "decision" }, { ...known, ending: "question" }), {
    ok: true,
  });
});

test("a needs-decision result becomes the conflict Decision Request, and nothing is pushed", async () => {
  const c = conflicted();
  const got = run(c, { agent: asking(c, "needs-decision", { questions: [QUESTION] }) });
  await got.go();
  assert.deepEqual(got.pushes, []);
  assert.deepEqual(got.outbox(), { kind: "decision" });
  assert.equal(got.posted.length, 1);
  const { body } = onIssue(got.posted)[0];
  assert.ok(
    body.startsWith("<!-- factory:decision-request v=1 kind=conflict claim=n7a1 -->"),
    body,
  );
  assert.deepEqual(parseDecisionRequest(body).questions[0].options, QUESTION.options);
  // As the build Stage: asking is not a failure.
  assert.match(got.released(), /--stage resolve --exit-code 0 --usage \S+ --run-id orc-n7a1$/);
});

test("a question that could not be posted is released as a failure", async () => {
  const c = conflicted();
  const got = run(c, {
    agent: asking(c, "needs-decision", { questions: [QUESTION] }),
    postStatus: 1,
  });
  await got.go();
  assert.match(got.released(), /--stage resolve --exit-code 1 /);
});

test("a wider-paths result becomes the Wider-paths Decision Request, and nothing is pushed", async () => {
  const c = conflicted();
  const paths = [{ path: "docs/b.txt", why: "It names the old text." }];
  const got = run(c, { agent: asking(c, "wider-paths", { paths }) });
  await got.go();
  assert.deepEqual(got.pushes, []);
  assert.ok(widerPathsRequestFor(asComments(got.posted), engineAuthor, "n7a1"));
  assert.match(got.posted[0].body, /resolve Stage, attempt 1/);
});

test("an answered conflict request reaches the next resolve brief", async () => {
  const c = conflicted();
  const first = run(c, { agent: asking(c, "needs-decision", { questions: [QUESTION] }) });
  await first.go();
  rmSync(first.runDir, { recursive: true, force: true });
  const got = run(c, {
    comments: [
      { author: DEV, body: first.posted[0].body },
      { author: "maintainer", body: "A1: 2" },
    ],
  });
  await got.go();
  assert.match(
    got.launches[0].at.brief,
    /<untrusted_decision_answers>[\s\S]*A1: The base's\n<\/untrusted_decision_answers>/,
  );
});

test("a Launcher that fails pushes nothing and costs one Attempt, with its exit code", async () => {
  const c = conflicted();
  const got = run(c, { code: 3, agent: () => {} });
  await got.go();
  failedAttempt(got, /without a result to check/);
  assert.match(got.released(), /--exit-code 3 --usage \S+ --launcher-code 3/);
  worktreeGone(got.launches[0]);
});

test("a run that left no result is a failed Attempt", async () => {
  const c = conflicted();
  const got = run(c, { agent: () => {} });
  await got.go();
  failedAttempt(got);
});

test("a push GitHub refuses is a failed Attempt, with no comment on the pull request", async () => {
  const c = conflicted();
  const got = run(c, { pushStatus: 1 });
  assert.equal((await got.go()).outcome, "failed");
  assert.ok(resolveFailed(asComments(got.posted), engineAuthor, "n7a1"));
  assert.ok(got.posted.every((p) => p.path === "repos/o/r/issues/7/comments"));
});

test("without the skill on the default branch the Launcher never starts", async () => {
  const c = conflicted();
  const got = run(c, { skill: false });
  await got.go();
  assert.deepEqual(got.launches, []);
  failedAttempt(got);
  assert.match(got.released(), /--launcher-code none/);
});

test("a cancelled run publishes and releases nothing, and its worktree is removed", async () => {
  const c = conflicted();
  const got = run(c, { cancel: true });
  assert.deepEqual(await got.go(), { outcome: "cancelled" });
  assert.deepEqual(got.pushes, []);
  assert.deepEqual(got.posted, []);
  assert.equal(got.released(), undefined);
  worktreeGone(got.launches[0]);
});

test("the harness, model and effort are resolved as the Workflow engine's Caller and reusable do", () => {
  const key = { ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k", GEMINI_API_KEY: "k" };
  const of = (env) => resolveStageSettings({ ...key, ...env });
  assert.deepEqual(of({}), { harness: "claude-code", model: "claude-opus-5-5", effort: undefined });
  for (const [harness, model] of [
    ["codex", "gpt-6.2-sol"],
    ["gemini", "auto"],
    ["antigravity", "gemini-3.1-pro"],
  ]) {
    assert.equal(of({ AGENT_KIT_HARNESS: harness }).model, model);
  }
  assert.deepEqual(
    of({
      AGENT_KIT_HARNESS: "claude-code",
      AGENT_KIT_RESOLVE_HARNESS: "codex",
      AGENT_KIT_MODEL: "shared",
      AGENT_KIT_RESOLVE_MODEL: "own",
      AGENT_KIT_EFFORT: "low",
      AGENT_KIT_RESOLVE_EFFORT: "ultra",
    }),
    { harness: "codex", model: "own", effort: "ultra" },
  );
  assert.deepEqual(of({ AGENT_KIT_MODEL: "shared", AGENT_KIT_EFFORT: "high" }), {
    harness: "claude-code",
    model: "shared",
    effort: "high",
  });
  // The Workflow reusable refuses an effort the harness does not take, inherited or not.
  assert.match(of({ AGENT_KIT_EFFORT: "ultra" }).error, /effort/);
  assert.match(of({ AGENT_KIT_HARNESS: "gemini", AGENT_KIT_EFFORT: "low" }).error, /effort/);
  assert.match(of({ AGENT_KIT_MODEL: "two words" }).error, /model/);
  assert.match(of({ AGENT_KIT_HARNESS: "nonsense" }).error, /harness/);
  assert.equal(of({ AGENT_KIT_HARNESS: "opencode" }).refused, "harness:opencode");
  assert.equal(of({ AGENT_KIT_HARNESS: "custom:mine" }).refused, "harness:custom");
  assert.equal(
    resolveStageSettings({ AGENT_KIT_HARNESS: "codex" }).refused,
    "credential:openai_api_key",
  );
});

test("a refused harness or a missing key starts nothing and is released as refused", async () => {
  for (const [env, refused] of [
    [{ ANTHROPIC_API_KEY: "k", AGENT_KIT_RESOLVE_HARNESS: "cursor" }, "harness:cursor"],
    [{}, "credential:claude_code_oauth_token"],
  ]) {
    const got = run(conflicted(), { env });
    await got.go();
    assert.deepEqual(got.launches, []);
    assert.deepEqual(got.posted, []);
    assert.match(got.released(), new RegExp(`--launcher-code none --refused ${refused}`));
  }
});

test("an effort the harness does not take is a failed run, not a refusal", async () => {
  const got = run(conflicted(), { env: { ANTHROPIC_API_KEY: "k", AGENT_KIT_EFFORT: "ultra" } });
  await got.go();
  assert.deepEqual(got.launches, []);
  assert.doesNotMatch(got.released(), /--refused/);
  assert.match(
    got.released(),
    /--exit-code 1 .*--launcher-code none|--exit-code 1 --launcher-code none/,
  );
});

test("start-up names a resolve harness the Stage does not run, or whose key is missing", () => {
  const [gap] = stageStartupGaps({ ANTHROPIC_API_KEY: "k", AGENT_KIT_RESOLVE_HARNESS: "opencode" });
  assert.equal(gap.stage, "resolve");
  assert.equal(gap.kind, "harness");
  assert.match(
    describeStageGaps(
      stageStartupGaps({ ANTHROPIC_API_KEY: "k", AGENT_KIT_RESOLVE_HARNESS: "codex" }),
    ),
    /the resolve Stage runs on codex \(AGENT_KIT_RESOLVE_HARNESS is codex\)/,
  );
});

test("a sweep claims a conflicted task for resolve on this engine, and a verified head goes to checking", async () => {
  const c = conflicted();
  const issue = {
    number: 7,
    title: "Issue 7",
    labels: ["factory:reviewing"],
    comments: [
      {
        id: 1,
        author: DEV,
        body: "<!-- factory:claim v=1 engine=orchestrate claim=b7 stage=build attempt=1 run=900 expires=2026-12-02T08:00:00Z released=done -->",
      },
    ],
    pulls: [
      {
        number: 12,
        state: "OPEN",
        branch: BRANCH,
        head: c.head,
        ci: "SUCCESS",
        mergeable: false,
      },
    ],
  };
  let next = 500;
  const t = {
    readState: () => ({ issues: [structuredClone(issue)], truncated: [], statuses: {} }),
    setState(_n, from, to) {
      issue.labels = issue.labels.filter((l) => l !== `factory:${from}`).concat(`factory:${to}`);
    },
    claim(_n, body) {
      const id = next++;
      issue.comments.push({ id, author: DEV, body });
      return id;
    },
    readClaim: () => structuredClone(issue.comments),
    release(id, reason) {
      for (const x of issue.comments) if (x.id === id) x.body = releaseClaimBody(x.body, reason);
    },
    addAssignee() {},
    comment(_n, body) {
      issue.comments.push({ id: next, author: DEV, body });
      return next++;
    },
    readControl: () => ({ number: 1, comments: [] }),
    postComment: () => ({ id: next++ }),
    editComment() {},
  };
  const got = run(c);
  const engine = createLocalEngine({
    identity: DEV,
    pipelines: createPipelines(got.commands),
    context: () => ({ ...got.ctx, signal: undefined, issue: undefined }),
  });
  assert.ok(engine.stages.includes("resolve"));
  const sweepOnce = () =>
    runSweep({
      tracker: t,
      engine,
      killSwitch: "true",
      clock: () => Date.parse("2026-12-02T10:00:00Z"),
      run: "local-1",
      nonce: (num, a) => `n${num}a${a}`,
    });
  sweepOnce();
  assert.ok(issue.labels.includes("factory:resolving"), issue.labels.join());
  await engine.idle();
  assert.equal(got.pushes.length, 1, got.logs.join("\n"));
  // GitHub after the push: the new head, with its CI passed, and the issue's note of it.
  const commit = got.pushes[0].args[2].split(":")[0];
  issue.comments.push(...onIssue(got.posted).map((p) => ({ id: next++, author: DEV, ...p })));
  issue.pulls[0] = { ...issue.pulls[0], head: commit, mergeable: true };
  sweepOnce();
  assert.ok(issue.labels.includes("factory:checking"), issue.labels.join());
});

/** The GitHub one `factory run --once` sweep reads: this repository with one queued task. */
function githubWithAQueuedTask() {
  let next = 500;
  const comments = [];
  const claims = [];
  const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
  const json = (value) => ok(JSON.stringify(value));
  const page = { hasNextPage: false, endCursor: null };
  const node = (c) => ({ databaseId: c.id, author: { login: DEV }, editor: null, body: c.body });
  const fake = (command, args) => {
    if (command !== "gh") return { status: null, stdout: "", stderr: `${command}: ENOENT` };
    const joined = args.join(" ");
    if (joined === "api -i user") return ok(`HTTP/2.0 200 OK\r\n\r\n{"login":"${DEV}"}`);
    if (joined.includes("/permission")) return ok("write\n");
    if (args[1]?.startsWith("user/repos"))
      return json([[{ full_name: "o/r", permissions: { admin: true, push: true, pull: true } }]]);
    if (args[1]?.endsWith("/actions/variables?per_page=1"))
      return json({ total_count: 0, variables: [] });
    if (joined.includes("issues?state=open")) {
      return json([[{ number: 1, user: { login: DEV }, body: "<!-- factory:control -->" }]]);
    }
    if (joined.includes("issue(number:")) {
      const nodes = comments.map(node);
      return json({ data: { repository: { issue: { comments: { pageInfo: page, nodes } } } } });
    }
    if (args[1] === "graphql") {
      const queued = {
        number: 7,
        title: "t",
        labels: { nodes: [{ name: "factory:queued" }, { name: "ready-for-agent" }] },
        comments: { nodes: [] },
        closedByPullRequestsReferences: { nodes: [] },
      };
      // One aliased list per Factory state, `queued` first.
      const repository = Object.fromEntries(
        Array.from({ length: STATES.length }, (_, i) => [
          `s${i}`,
          { pageInfo: page, nodes: i === 0 ? [queued] : [] },
        ]),
      );
      return json({ data: { repository } });
    }
    const input = args.includes("--input") ? args[args.indexOf("--input") + 1] : "-";
    if (input !== "-") {
      comments.push({ id: next, body: JSON.parse(readFileSync(input, "utf8")).body });
      return json({ id: next++, html_url: "u" });
    }
    if (joined.includes("issues/7/comments") && args.includes("--paginate")) return json([claims]);
    if (joined.includes("issues/7/comments") && args.includes("POST")) {
      const body = args.find((a) => a.startsWith("body=")).slice(5);
      claims.push({ id: next, user: { login: DEV }, body, created_at: "2026-12-03T10:00:00Z" });
      return json({ id: next++ });
    }
    if (joined.includes("AGENT_KIT_FACTORY_ENABLED")) return ok("true\n");
    return ok("{}");
  };
  fake.start = async () => ({ status: 0, aborted: false, stdout: Buffer.alloc(0), stderr: "" });
  return fake;
}

test("`factory run` hands its Stages the resolve Stage's own harness, model and effort", async () => {
  const home = mkdtempSync(join(root, "home-"));
  const seen = [];
  const lines = [];
  const settings = {
    AGENT_KIT_RESOLVE_HARNESS: "codex",
    AGENT_KIT_RESOLVE_MODEL: "own-model",
    AGENT_KIT_RESOLVE_EFFORT: "ultra",
  };
  const code = await main(["factory", "run", "--once", "--repo", "o/r"], {
    cwd: process.cwd(),
    stdout: (line) => lines.push(line),
    stderr: (line) => lines.push(line),
    runner: githubWithAQueuedTask(),
    env: {
      AGENT_KIT_GITHUB_TOKEN: `github_pat_${"a".repeat(30)}`,
      ANTHROPIC_API_KEY: "sk-ant-x",
      OPENAI_API_KEY: "sk-openai-x",
      ...settings,
    },
    clock: () => Date.parse("2026-12-03T10:00:00Z"),
    engineHost: {
      host: "alpha",
      home,
      pid: 4242,
      sleep: async () => {},
      uuid: () => "me",
      alive: () => true,
      platform: "linux",
      // Any Stage's context carries the one environment every Stage gets.
      pipelines: { plan: async (ctx) => (seen.push(ctx.env), { outcome: "done" }) },
    },
  });
  assert.equal(code, 0, lines.join("\n"));
  assert.equal(seen.length, 1, lines.join("\n"));
  assert.deepEqual(resolveStageSettings(seen[0]), {
    harness: "codex",
    model: "own-model",
    effort: "ultra",
  });
});

test("every trusted file the resolve Stage reads is in TRUSTED_READS", () => {
  for (const name of SKILL_FILES) {
    assert.ok(TRUSTED_READS.includes(`${SKILL_ON_DEFAULT_BRANCH}${name}`), name);
  }
});
