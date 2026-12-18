// Contract for the trusted push of the Review response Stage on the Launcher
// (.github/agent-runtime/review-response-publish.mjs, ADR 0026): the Stage
// result is checked against the open threads as publish reads them, the bundle
// is validated under ADR 0005's rules plus local actions and every harness's
// files, and the tip is pushed to the pull request's branch only when all of it
// passes. A failure fails the run with nothing pushed. The bundles are real git
// bundles against a local origin; the posting of replies and Verdicts is
// review-response-contract.int.test.mjs's.

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkResult,
  headNote,
  NO_APP_MESSAGE,
  openThreads,
  parseWorkList,
  refreshPullRequestText,
} from "../.github/agent-runtime/review-response-publish.mjs";
import { IDENTITY } from "../cli/src/stage/implement.mjs";

const SCRIPT = fileURLToPath(
  new URL("../.github/agent-runtime/review-response-publish.mjs", import.meta.url),
);
const HEAD_REF = "feature/x";
const WORK_LIST = JSON.stringify({ items: [{ thread_id: "T1" }, { thread_id: "T2" }] });

const tmp = mkdtempSync(join(tmpdir(), "agent-kit-review-response-publish-"));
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
const commit = (dir) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "fix: change");
};
const edit =
  (path, text = "changed\n") =>
  (dir) => {
    write(dir, path, text);
    commit(dir);
  };

/**
 * An origin whose `feature/x` is the pull request's head, a trusted checkout of
 * it, and a bundle of the commits `change` makes in the agent's clone.
 */
function fixture(change) {
  const origin = folder();
  git(origin, "init", "-q", "--bare", "-b", "main");
  const seed = folder();
  git(seed, "init", "-q", "-b", HEAD_REF);
  write(seed, "src/app.js", "app\n");
  write(seed, "CLAUDE.md", "rules\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "init");
  git(seed, "push", "-q", origin, HEAD_REF);
  const start = git(seed, "rev-parse", "HEAD");
  const trusted = folder();
  git(trusted, "clone", "-q", origin, ".");
  let bundle = null;
  if (change) {
    change(seed);
    bundle = join(folder(), "round.bundle");
    git(seed, "bundle", "create", "-q", bundle, `^${start}`, "HEAD");
  }
  return { origin, trusted, start, bundle, agent: seed };
}

const sha = (dir) => git(dir, "rev-parse", "HEAD");
const response = (agent, extra = []) =>
  JSON.stringify({
    findings: [
      { thread_id: "T1", verdict: "fixed", commit: sha(agent), reply: "Fixed." },
      { thread_id: "T2", verdict: "declined", reply: "No." },
      ...extra,
    ],
  });
const file = (text, name = "f.json") => {
  const path = join(folder(), name);
  writeFileSync(path, text);
  return path;
};

function run(
  f,
  { result, workList = WORK_LIST, bundle = f.bundle, env = {}, start = f.start, extra = [] },
) {
  const dir = folder();
  const output = join(dir, "output");
  writeFileSync(output, "");
  const notes = join(dir, "notes.txt");
  const out = join(dir, "round.json");
  const args = [
    SCRIPT,
    "push",
    ...(bundle ? ["--bundle", bundle] : []),
    "--result",
    typeof result === "string" && existsSync(result) ? result : file(result),
    "--work-list",
    file(workList, "work-list.json"),
    "--start",
    start,
    "--head-ref",
    HEAD_REF,
    "--out",
    out,
    "--notes",
    notes,
    ...extra,
  ];
  const r = spawnSync(process.execPath, args, {
    cwd: f.trusted,
    encoding: "utf8",
    env: {
      ...GIT_ENV,
      GITHUB_OUTPUT: output,
      GITHUB_SERVER_URL: "https://github.com",
      GH_TOKEN: "",
      ...env,
    },
  });
  return {
    code: r.status,
    text: `${r.stdout}${r.stderr}`,
    output: readFileSync(output, "utf8"),
    notes: existsSync(notes) ? readFileSync(notes, "utf8") : "",
    round: existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null,
  };
}

const branch = (origin) => git(origin, "rev-parse", HEAD_REF);

describe("Review response publish: push", () => {
  it("pushes the bundle's tip to the pull request's branch", () => {
    const f = fixture(edit("src/app.js"));
    const r = run(f, { result: response(f.agent) });
    assert.equal(r.code, 0, r.text);
    assert.equal(branch(f.origin), sha(f.agent));
    assert.match(r.output, new RegExp(`^tip=${sha(f.agent)}$`, "m"));
    assert.equal(r.round.commits.length, 1);
    assert.equal(r.notes, "");
  });

  it("passes a round of replies alone: no bundle, nothing pushed", () => {
    const f = fixture(null);
    const r = run(f, {
      result: JSON.stringify({
        findings: [{ thread_id: "T1", verdict: "declined", reply: "No." }],
      }),
    });
    assert.equal(r.code, 0, r.text);
    assert.equal(branch(f.origin), f.start);
    assert.equal(r.round, null);
    assert.equal(r.output, "");
  });

  it("drops the reply for a thread resolved mid-round, leaves no second note, and still pushes the rest", () => {
    const f = fixture(edit("src/app.js"));
    const list = JSON.stringify({ items: [{ thread_id: "T1" }], reviewer_threads: ["T1", "T2"] });
    const r = run(f, { result: response(f.agent), workList: list });
    assert.equal(r.code, 0, r.text);
    assert.equal(branch(f.origin), sha(f.agent));
    assert.equal(r.notes, "", "the summary counts the dropped entry once, not this note too");
    const foreign = run(f, {
      result: response(f.agent),
      workList: JSON.stringify({ items: [{ thread_id: "T1" }] }),
    });
    assert.notEqual(foreign.code, 0);
  });

  it("with --no-push checks the result alone: nothing is pushed, a foreign thread still fails", () => {
    const f = fixture(edit("src/app.js"));
    const ok = run(f, { result: response(f.agent), extra: ["--no-push", "true"] });
    assert.equal(ok.code, 0, ok.text);
    assert.equal(branch(f.origin), f.start);
    assert.equal(ok.output, "");
    const bad = run(f, {
      result: JSON.stringify({
        findings: [{ thread_id: "T9", verdict: "declined", reply: "No." }],
      }),
      extra: ["--no-push", "true"],
    });
    assert.notEqual(bad.code, 0);
  });

  it("sends the token in one git command's environment, never in a log or a file", () => {
    const f = fixture(edit("src/app.js"));
    const r = run(f, { result: response(f.agent), env: { GH_TOKEN: "ghs_TOKEN-MARKER" } });
    // The local origin ignores the header; the token must be nowhere it can leak.
    assert.doesNotMatch(r.text + r.output + r.notes, /TOKEN-MARKER/);
    assert.doesNotMatch(readFileSync(join(f.trusted, ".git", "config"), "utf8"), /TOKEN-MARKER/);
  });

  describe("fails the run, with nothing pushed, on a result that", () => {
    const bad = [
      ["is not JSON", () => "done\n", /does not match the schema/],
      ["has another key", () => '{"findings":[],"x":1}', /schema/],
      [
        "names a thread that is not an open one beside an open one",
        () =>
          JSON.stringify({
            findings: [
              { thread_id: "T1", verdict: "declined", reply: "No." },
              { thread_id: "T9", verdict: "declined", reply: "Elsewhere." },
            ],
          }),
        /not an open thread/,
      ],
      [
        "replaces an open thread with an unknown one",
        () => JSON.stringify({ findings: [{ thread_id: "T9", verdict: "declined", reply: "r" }] }),
        /not an open thread/,
      ],
      [
        "is over the size cap",
        () => JSON.stringify({ findings: [], pad: "x".repeat(150_001) }),
        /over the size cap/,
      ],
    ];
    for (const [why, make, message] of bad) {
      it(why, () => {
        const f = fixture(edit("src/app.js"));
        const r = run(f, { result: make(f.agent) });
        assert.equal(r.code, 1, r.text);
        assert.match(r.text, message);
        assert.match(r.text, /Nothing was pushed or posted/);
        assert.equal(branch(f.origin), f.start);
      });
    }

    it("is missing", () => {
      const f = fixture(edit("src/app.js"));
      const r = run(f, { result: folder() });
      assert.equal(r.code, 1, r.text);
      assert.match(r.text, /no result file/);
      assert.equal(branch(f.origin), f.start);
    });
  });

  describe("fails the run, with nothing pushed, on a bundle that", () => {
    const refused = [
      ["touches a workflow file", edit(".github/workflows/x.yml")],
      ["touches a local action", edit(".github/actions/x/action.yml")],
      ["touches a kit-owned path", edit(".github/agent-runtime/x.mjs")],
      ["touches an instruction file", edit("CLAUDE.md")],
      ["touches a nested instruction file", edit("src/AGENTS.md")],
      ["touches another harness's instruction file", edit("docs/GEMINI.md")],
      ["touches another harness's config", edit(".codex/config.toml")],
      [
        "touches a path a case-insensitive checkout folds onto a harness's",
        edit("a/.Gemini/s.json"),
      ],
      [
        "adds a merge",
        (dir) => {
          git(dir, "checkout", "-q", "-b", "side");
          write(dir, "side.txt", "s\n");
          commit(dir);
          git(dir, "checkout", "-q", HEAD_REF);
          write(dir, "main.txt", "m\n");
          commit(dir);
          git(dir, "merge", "-q", "--no-ff", "-m", "merge", "side");
        },
      ],
    ];
    for (const [why, change] of refused) {
      it(why, () => {
        const f = fixture(change);
        const r = run(f, { result: response(f.agent) });
        assert.equal(r.code, 1, r.text);
        assert.match(r.text, /bundle failed validation/);
        assert.equal(branch(f.origin), f.start);
      });
    }

    it("is no git bundle", () => {
      const f = fixture(edit("src/app.js"));
      const r = run(f, { result: response(f.agent), bundle: file("not a bundle\n") });
      assert.equal(r.code, 1, r.text);
      assert.equal(branch(f.origin), f.start);
    });
  });

  it("pushes nothing, and notes it, when the branch moved while the round ran", () => {
    const f = fixture(edit("src/app.js"));
    const other = folder();
    git(other, "clone", "-q", "-b", HEAD_REF, f.origin, ".");
    write(other, "other.txt", "o\n");
    commit(other);
    git(other, "push", "-q", "origin", HEAD_REF);
    const moved = branch(f.origin);
    const r = run(f, { result: response(f.agent) });
    assert.equal(r.code, 0, r.text);
    assert.equal(branch(f.origin), moved);
    assert.match(r.notes, /branch moved while the round ran/);
    assert.equal(r.round, null);
  });

  it("notes a push GitHub rejects, and posts on", () => {
    const f = fixture(edit("src/app.js"));
    const hook = join(f.origin, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    const r = run(f, { result: response(f.agent) });
    assert.equal(r.code, 0, r.text);
    assert.equal(branch(f.origin), f.start);
    assert.match(r.notes, /GitHub rejected the push/);
    assert.equal(r.round, null);
  });
});

describe("Review response publish: Factory mode", () => {
  const ISSUE = "12";
  const APP = "ghs_APP-TOKEN-MARKER";

  /**
   * A GitHub API stand-in in a process of its own (the script runs under
   * spawnSync, which blocks this one): it answers every request with `status`
   * and appends each request, as JSON, to `log`; a 2xx also creates `noted`.
   */
  async function api(status = 201) {
    const dir = folder();
    const log = join(dir, "requests.jsonl");
    const noted = join(dir, "noted");
    const code = `
      const http = require("node:http");
      const fs = require("node:fs");
      http.createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ url: req.url, auth: req.headers.authorization, body }) + "\\n");
          if (${status} < 300) fs.writeFileSync(${JSON.stringify(noted)}, "");
          res.writeHead(${status}, { "content-type": "application/json" });
          res.end("{}");
        });
      }).listen(0, "127.0.0.1", function () { console.log(this.address().port); });`;
    const server = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    const port = await new Promise((resolve) =>
      server.stdout.once("data", (d) => resolve(String(d).trim())),
    );
    after(() => server.kill());
    return {
      url: `http://127.0.0.1:${port}`,
      noted,
      requests: () =>
        existsSync(log)
          ? readFileSync(log, "utf8")
              .trim()
              .split("\n")
              .filter(Boolean)
              .map((l) => JSON.parse(l))
          : [],
    };
  }

  const allowed = (...paths) => file(`${paths.join("\n")}\n`, "allowed-paths.txt");
  const factoryRun = (f, server, extra = {}) =>
    run(f, {
      result: response(f.agent),
      extra: [
        "--factory",
        "true",
        "--issue",
        ISSUE,
        "--allowed-paths",
        extra.paths ?? allowed("src/**"),
      ],
      env: {
        GITHUB_REPOSITORY: "o/r",
        GITHUB_API_URL: server.url,
        GH_TOKEN: "ghs_JOB-TOKEN",
        APP_TOKEN: APP,
        ...extra.env,
      },
    });

  it("leaves the head note on the task's issue as the engine, then pushes the tip with the App", async () => {
    const f = fixture(edit("src/app.js"));
    const server = await api();
    // The origin accepts a push only once the note has been written.
    const hook = join(f.origin, "hooks", "pre-receive");
    writeFileSync(hook, `#!/bin/sh\ntest -f "${server.noted.replaceAll("\\", "/")}"\n`);
    chmodSync(hook, 0o755);
    const r = factoryRun(f, server);
    assert.equal(r.code, 0, r.text);
    assert.equal(branch(f.origin), sha(f.agent));
    const [request] = server.requests();
    assert.equal(request.url, `/repos/o/r/issues/${ISSUE}/comments`);
    assert.equal(request.auth, "Bearer ghs_JOB-TOKEN", "the note is the job token's: the engine's");
    assert.equal(JSON.parse(request.body).body, headNote(f.start, sha(f.agent)));
    assert.match(
      headNote("a".repeat(40), "b".repeat(40)),
      /^<!-- factory:review-response v=1 head=a{40} next=b{40} -->$/,
    );
    assert.doesNotMatch(r.text + r.output + r.notes, /TOKEN-MARKER/);
  });

  it("pushes nothing when the note cannot be written", async () => {
    const f = fixture(edit("src/app.js"));
    const server = await api(500);
    const r = factoryRun(f, server);
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /its note on the task's issue could not be written/);
    assert.equal(branch(f.origin), f.start);
    assert.equal(server.requests().length, 3, "three tries");
  });

  it("refuses a round with no App token, naming the fix, before a note or a push", async () => {
    const f = fixture(edit("src/app.js"));
    const server = await api();
    const r = factoryRun(f, server, { env: { APP_TOKEN: "" } });
    assert.equal(r.code, 1, r.text);
    assert.ok(r.text.includes(NO_APP_MESSAGE), r.text);
    assert.match(NO_APP_MESSAGE, /AGENT_KIT_APP_ID/);
    assert.equal(branch(f.origin), f.start);
    assert.equal(server.requests().length, 0);
  });

  it("refuses a bundle with a path outside the plan's Allowed paths: no note, no push", async () => {
    const f = fixture(edit("docs/guide.md"));
    const server = await api();
    const r = factoryRun(f, server);
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /outside the plan's Allowed paths/);
    assert.equal(branch(f.origin), f.start);
    assert.equal(server.requests().length, 0);
  });

  it("refuses one path outside among paths inside", async () => {
    const f = fixture((dir) => {
      write(dir, "src/app.js", "a\n");
      write(dir, "tools/x.js", "x\n");
      commit(dir);
    });
    const server = await api();
    assert.equal(factoryRun(f, server).code, 1);
    assert.equal(branch(f.origin), f.start);
    assert.equal(server.requests().length, 0);
  });

  it("pushes no note and nothing else when the branch moved while the round ran", async () => {
    const f = fixture(edit("src/app.js"));
    const other = folder();
    git(other, "clone", "-q", "-b", HEAD_REF, f.origin, ".");
    write(other, "other.txt", "o\n");
    commit(other);
    git(other, "push", "-q", "origin", HEAD_REF);
    const moved = branch(f.origin);
    const server = await api();
    const r = factoryRun(f, server);
    assert.equal(r.code, 0, r.text);
    assert.equal(branch(f.origin), moved);
    assert.match(r.notes, /branch moved/);
    assert.equal(server.requests().length, 0);
  });

  it("outside Factory mode the Allowed paths, the note and the App are not asked for", async () => {
    const f = fixture(edit("docs/guide.md"));
    const r = run(f, { result: response(f.agent) });
    assert.equal(r.code, 0, r.text);
    assert.equal(branch(f.origin), sha(f.agent));
  });

  describe("check, which runs before any token is minted", () => {
    const check = (f, paths) =>
      spawnSync(
        process.execPath,
        [
          SCRIPT,
          "check",
          "--bundle",
          f.bundle,
          "--start",
          f.start,
          "--head-ref",
          HEAD_REF,
          "--allowed-paths",
          paths,
        ],
        {
          cwd: f.trusted,
          encoding: "utf8",
          env: { ...GIT_ENV, GITHUB_SERVER_URL: "https://github.com", GH_TOKEN: "" },
        },
      );

    it("passes a bundle inside the Allowed paths", () => {
      const f = fixture(edit("src/app.js"));
      const r = check(f, allowed("src/**"));
      assert.equal(r.status, 0, r.stderr);
    });

    it("fails a bundle with a path outside them, and still checks the protected paths", () => {
      const outside = fixture(edit("docs/guide.md"));
      const refused = check(outside, allowed("src/**"));
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /outside the plan's Allowed paths/);
      const protectedPath = fixture(edit("CLAUDE.md"));
      const r = check(protectedPath, allowed("**"));
      assert.equal(r.status, 1);
      assert.match(r.stderr, /bundle failed validation/);
    });

    it("fails with no Allowed paths handed over", () => {
      const f = fixture(edit("src/app.js"));
      const r = check(f, file("\n", "empty.txt"));
      assert.equal(r.status, 1);
      assert.match(r.stderr, /no Allowed paths/);
    });
  });
});

describe("Review response publish: the docs", () => {
  it("shows the head note in the format the script writes", () => {
    const doc = readFileSync(
      join(dirname(SCRIPT), "..", "..", "docs", "review-response.md"),
      "utf8",
    );
    assert.ok(doc.includes(headNote("<old>", "<new>")));
  });
});

describe("Review response publish: the checks as functions", () => {
  const threads = openThreads(WORK_LIST);

  it("names the open threads of a Work list, and refuses one that is no list", () => {
    assert.deepEqual([...threads], ["T1", "T2"]);
    assert.throws(() => openThreads("nope"), /not JSON/);
    assert.throws(() => openThreads("{}"), /no items/);
    assert.throws(() => openThreads('{"items":[{}]}'), /no thread_id/);
  });

  it("names none of the agent's text in what it refuses", () => {
    const text = '{"findings":[{"thread_id":"AGENT-TEXT","verdict":"declined","reply":"r"}]}';
    assert.throws(
      () => checkResult(Buffer.from(text), threads),
      (e) => !/AGENT-TEXT/.test(e.message),
    );
  });

  it("accepts a result naming some of the open threads", () => {
    const { entries, stale } = checkResult(
      Buffer.from('{"findings":[{"thread_id":"T2","verdict":"declined","reply":"r"}]}'),
      threads,
    );
    assert.equal(entries.length, 1);
    assert.equal(stale, 0);
  });

  it("drops an entry for a reviewer thread resolved mid-round, and refuses a thread never in the list", () => {
    const { open, reviewer } = parseWorkList(
      JSON.stringify({ items: [{ thread_id: "T1" }], reviewer_threads: ["T1", "T2"] }),
    );
    const one = (id) =>
      Buffer.from(`{"findings":[{"thread_id":"${id}","verdict":"declined","reply":"r"}]}`);
    const stale = checkResult(one("T2"), open, reviewer);
    assert.deepEqual([stale.entries.length, stale.stale], [0, 1]);
    assert.throws(() => checkResult(one("T9"), open, reviewer), /not an open thread/);
  });
});

describe("Review response publish: the brief on the Launcher", () => {
  const skill = "SKILL TEXT";
  const list = { items: [], not_attempted: [], answered: [] };
  it("renders no reviewer_threads: the brief lists only items, not_attempted and answered", async () => {
    const { renderBrief } = await import("../.github/agent-review-response/review-response.mjs");
    const brief = renderBrief(
      { ...list, reviewer_threads: ["RESOLVED-THREAD-ID"] },
      { pr: 7, headRef: "feature/x", skill },
    );
    assert.doesNotMatch(brief, /RESOLVED-THREAD-ID/);
  });

  it("names the Stage result's path in place of the repository root", async () => {
    const { renderBrief } = await import("../.github/agent-review-response/review-response.mjs");
    const own = renderBrief(list, {
      pr: 7,
      headRef: "feature/x",
      skill,
      responseFile: "/agent-kit/out/review-response.json",
    });
    assert.match(own, /write `\/agent-kit\/out\/review-response\.json`, as the skill/);
    assert.doesNotMatch(own, /in the repository root, as/);
    const root = renderBrief(list, { pr: 7, headRef: "feature/x", skill });
    assert.match(root, /write `review-response\.json` in the repository root/);
    assert.throws(
      () => renderBrief(list, { pr: 7, headRef: "feature/x", skill, responseFile: "a b`" }),
      /unsafe/,
    );
  });
});

describe("refreshPullRequestText, after a Factory push", () => {
  const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
  const env = { GITHUB_REPOSITORY: "o/r", GH_TOKEN: "t" };
  const exists = () => true;

  it("finds the pull request by its branch and refreshes it with the bundle", () => {
    const calls = [];
    const run = (cmd, args) => {
      calls.push([cmd, ...args]);
      return cmd === "gh" ? ok(JSON.stringify([{ number: 12 }])) : ok();
    };
    const out = refreshPullRequestText({ headRef: "factory/7/attempt-1", env, run, exists });
    assert.deepEqual(out, { refreshed: true });
    assert.match(calls[0][2], /repos\/o\/r\/pulls\?state=open&head=o:factory%2F7%2Fattempt-1/);
    assert.deepEqual(calls[1].slice(1), [
      ".github/agent-factory/sweep.mjs",
      "open-pr",
      "--refresh-pr",
      "12",
    ]);
  });

  it("says why when it cannot, and never throws: the push is done", () => {
    const none = () => ok("[]");
    assert.match(refreshPullRequestText({ headRef: "b", env, run: none, exists }).why, /not found/);
    assert.match(
      refreshPullRequestText({ headRef: "b", env, run: none, exists: () => false }).why,
      /not on the default branch/,
    );
    assert.match(
      refreshPullRequestText({ headRef: "b", env: {}, run: none, exists }).why,
      /repository/,
    );
    const refused = (cmd) =>
      cmd === "gh" ? ok(JSON.stringify([{ number: 3 }])) : { status: 1, stdout: "", stderr: "x" };
    assert.match(
      refreshPullRequestText({ headRef: "b", env, run: refused, exists }).why,
      /refused or failed/,
    );
    const garbage = () => ok("not json");
    assert.equal(
      refreshPullRequestText({ headRef: "b", env, run: garbage, exists }).refreshed,
      false,
    );
  });
});
