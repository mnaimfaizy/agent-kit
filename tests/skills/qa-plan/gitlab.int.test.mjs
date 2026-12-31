/**
 * The commands in trackers/gitlab.md, run as written against a stub `glab`
 * that answers from saved GitLab responses. No GitLab instance is reached.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "skills", "qa-plan");
const FILE = readFileSync(join(SKILL, "trackers", "gitlab.md"), "utf8");
const hasJq = spawnSync("jq", ["--version"]).status === 0;
/** The commands pipe to `jq`, so a machine without it skips them, as the other GitLab suites do. */
const jqTest = (name, fn) => test(name, { skip: !hasJq }, fn);
const root = mkdtempSync(join(tmpdir(), "qa-glab-"));
after(() => rmSync(root, { recursive: true, force: true }));

const bin = join(root, "bin");
const fixtures = join(root, "fixtures");
const calls = join(root, "calls.log");
mkdirSync(bin);
mkdirSync(fixtures);
writeFileSync(
  join(bin, "glab"),
  `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + "\\n");
const path = args.find((a, i) => i > 0 && /^projects\\//.test(a));
const name = (path ?? "").replace(/[^A-Za-z0-9]/g, "_");
const file = ${JSON.stringify(fixtures)} + "/" + name;
if (fs.existsSync(file)) process.stdout.write(fs.readFileSync(file));
else if (args.includes("-X")) process.stdout.write("{}\\n");
else { process.stderr.write("404 " + path + "\\n"); process.exit(1); }
`,
);
chmodSync(join(bin, "glab"), 0o755);

const fixture = (path, value) =>
  writeFileSync(
    join(fixtures, path.replace(/[^A-Za-z0-9]/g, "_")),
    typeof value === "string" ? value : JSON.stringify(value),
  );

/** The bash blocks under `### \`op\``, with `<placeholders>` filled. */
function blocks(op, values = {}) {
  const body = FILE.split(/^### /m).find((part) => part.startsWith(`\`${op}\``));
  assert.ok(body, op);
  return [...body.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) =>
    m[1].replace(/<([a-z ]+)>/g, (all, key) => values[key] ?? all).trim(),
  );
}

function run(command) {
  const result = spawnSync("bash", ["-c", command], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    cwd: root,
  });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

const MR = {
  iid: 7,
  web_url: "https://gitlab.example/g/p/-/merge_requests/7",
  state: "opened",
  draft: false,
  target_branch: "feature-base",
  source_branch: "feat",
  sha: "a".repeat(40),
  description: "Part of the work.\nCloses #12 and fixes #13\nresolved #12",
};

jqTest(
  "find-pull-request reads the open merge request of a branch: head, target, state, number",
  () => {
    fixture("projects/:id/merge_requests?source_branch=feat&state=opened", [MR]);
    const [command] = blocks("find-pull-request", { branch: "feat" });
    const found = JSON.parse(run(command).out);
    assert.deepEqual(found, {
      number: 7,
      url: MR.web_url,
      state: "opened",
      isDraft: false,
      baseRefName: "feature-base",
      headRefName: "feat",
      headRefOid: "a".repeat(40),
    });
  },
);

jqTest("find-pull-request prints nothing for a branch with no open merge request", () => {
  fixture("projects/:id/merge_requests?source_branch=none&state=opened", []);
  const [command] = blocks("find-pull-request", { branch: "none" });
  const result = run(command);
  assert.equal(result.out, "");
  assert.equal(result.status, 0);
});

jqTest("find-pull-request reads a merge request the person named", () => {
  fixture("projects/:id/merge_requests/7", MR);
  const found = JSON.parse(run(blocks("find-pull-request", { pr: "7" })[1]).out);
  assert.equal(found.number, 7);
  assert.equal(found.headRefOid, "a".repeat(40));
});

const CLOSES = "projects/:id/merge_requests/7/closes_issues?per_page=100";
const ndjson = (items) => items.map((item) => JSON.stringify(item)).join("\n");

jqTest("closes_issues lists the closed issues, every page of them", () => {
  fixture(CLOSES, ndjson([{ iid: 12 }, { iid: 14 }]));
  const [, , command] = blocks("find-pull-request", { pr: "7" });
  assert.match(command, /--paginate/);
  assert.deepEqual(JSON.parse(run(command).out), [{ number: 12 }, { number: 14 }]);
});

jqTest("a closes_issues read that fails exits non-zero, whatever it printed", () => {
  const failed = run(blocks("find-pull-request", { pr: "31" })[2]);
  assert.notEqual(failed.status, 0);
  const descriptionFailed = run(blocks("find-pull-request", { pr: "31" })[3]);
  assert.notEqual(descriptionFailed.status, 0);
});

jqTest("with closes_issues empty, the description names each issue once", () => {
  fixture(CLOSES, "");
  assert.equal(run(blocks("find-pull-request", { pr: "7" })[2]).out.trim(), "[]");
  const out = run(blocks("find-pull-request", { pr: "7" })[3]).out;
  assert.deepEqual(JSON.parse(out), [{ number: 12 }, { number: 13 }]);
});

jqTest("a closing word followed by a list names every issue in it", () => {
  fixture("projects/:id/merge_requests/10", {
    ...MR,
    iid: 10,
    description: "Closes #12, #13 and #14.\nImplements issue #20\nSee #99, closes: #15",
  });
  assert.deepEqual(JSON.parse(run(blocks("find-pull-request", { pr: "10" })[3]).out), [
    { number: 12 },
    { number: 13 },
    { number: 14 },
    { number: 15 },
    { number: 20 },
  ]);
});

jqTest("the separators of GitLab's default closing pattern all read as a list", () => {
  for (const [iid, text] of [
    [11, "Closes #12, and #13"],
    [12, "Closes #12 #13"],
    [13, "Closes #12,#13"],
    [14, "Closes #12 and #13"],
  ]) {
    fixture(`projects/:id/merge_requests/${iid}`, { ...MR, iid, description: text });
    assert.deepEqual(JSON.parse(run(blocks("find-pull-request", { pr: String(iid) })[3]).out), [
      { number: 12 },
      { number: 13 },
    ]);
  }
});

jqTest("a description that closes nothing gives an empty list", () => {
  fixture("projects/:id/merge_requests/8", { ...MR, iid: 8, description: null });
  assert.equal(run(blocks("find-pull-request", { pr: "8" })[3]).out.trim(), "[]");
});

test("child-issues reports none on GitLab Free, with no command", () => {
  assert.deepEqual(blocks("child-issues"), []);
  assert.match(FILE, /GitLab Free has no sub-issues/);
});

const PIPELINES = "projects/:id/merge_requests/7/pipelines?per_page=1";

jqTest("pull-checks maps the newest pipeline's jobs to checks", () => {
  fixture(PIPELINES, [{ id: 99, sha: "abc", ref: "refs/merge-requests/7/head" }]);
  fixture(
    "projects/:id/pipelines/99/jobs?per_page=100",
    [
      ["lint", "success", false],
      ["unit", "failed", false],
      ["flaky", "failed", true],
      ["e2e", "running", false],
      ["deploy", "manual", false],
      ["optional", "manual", true],
      ["gone", "canceled", false],
    ]
      .map(([name, status, allow_failure]) => JSON.stringify({ name, status, allow_failure }))
      .join("\n"),
  );
  fixture("projects/:id/pipelines/99/bridges?per_page=100", "");
  const result = run(blocks("pull-checks", { pr: "7", head: "abc" })[0]);
  assert.equal(result.status, 0, result.err);
  const states = Object.fromEntries(
    result.out
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .map((job) => [job.name, job.state]),
  );
  assert.deepEqual(states, {
    lint: "pass",
    unit: "fail",
    flaky: "pass",
    e2e: "pending",
    deploy: "pending",
    optional: "skipping",
    gone: "cancel",
  });
});

jqTest("pull-checks reads a child pipeline through its bridge, named under the bridge", () => {
  fixture("projects/:id/merge_requests/8/pipelines?per_page=1", [
    { id: 60, sha: "abc", ref: "refs/merge-requests/7/head" },
  ]);
  fixture(
    "projects/:id/pipelines/60/jobs?per_page=100",
    JSON.stringify({ name: "build", status: "success", allow_failure: false }),
  );
  fixture(
    "projects/:id/pipelines/60/bridges?per_page=100",
    JSON.stringify({
      name: "child",
      status: "failed",
      allow_failure: false,
      downstream_pipeline: { id: 61 },
    }),
  );
  fixture(
    "projects/:id/pipelines/61/jobs?per_page=100",
    JSON.stringify({ name: "unit", status: "failed", allow_failure: false }),
  );
  fixture("projects/:id/pipelines/61/bridges?per_page=100", "");
  const result = run(blocks("pull-checks", { pr: "8", head: "abc" })[0]);
  assert.equal(result.status, 0, result.err);
  assert.deepEqual(
    result.out
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
    [
      { name: "build", state: "pass" },
      { name: "child", state: "fail" },
      { name: "child / unit", state: "fail" },
    ],
  );
});

jqTest("pull-checks prints nothing, and exits 0, for a merge request without a pipeline", () => {
  fixture("projects/:id/merge_requests/9/pipelines?per_page=1", []);
  const result = run(blocks("pull-checks", { pr: "9", head: "abc" })[0]);
  assert.equal(result.out, "");
  assert.equal(result.status, 0);
});

jqTest("pull-checks that fails anywhere prints no check at all and exits non-zero", () => {
  fixture("projects/:id/merge_requests/10/pipelines?per_page=1", [
    { id: 70, sha: "abc", ref: "refs/merge-requests/7/head" },
  ]);
  fixture(
    "projects/:id/pipelines/70/jobs?per_page=100",
    JSON.stringify({ name: "lint", status: "success", allow_failure: false }),
  );
  // No `bridges` answer: the stub answers 404, as GitLab does where the route is gone.
  const bridgesGone = run(blocks("pull-checks", { pr: "10", head: "abc" })[0]);
  assert.notEqual(bridgesGone.status, 0);
  assert.equal(bridgesGone.out, "");
  const noPipelines = run(blocks("pull-checks", { pr: "11", head: "abc" })[0]);
  assert.notEqual(noPipelines.status, 0);
  assert.equal(noPipelines.out, "");
});

jqTest("read-comments gives {id, body, user} lines and skips system notes", () => {
  fixture(
    "projects/:id/merge_requests/7/notes?sort=asc&order_by=created_at&per_page=100",
    [
      { id: 1, body: "added a commit", system: true, author: { username: "ci" } },
      {
        id: 2,
        body: "<!-- qa-plan format=5 subject=#12 -->\nplan",
        system: false,
        author: { username: "me" },
      },
    ]
      .map((note) => JSON.stringify(note))
      .join("\n"),
  );
  const lines = run(blocks("read-comments", { pr: "7" })[0])
    .out.trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(lines, [
    { id: 2, body: "<!-- qa-plan format=5 subject=#12 -->\nplan", user: "me" },
  ]);
});

test("post-comment creates one note; edit-comment puts the same note, and posts nothing", () => {
  writeFileSync(calls, "");
  run(blocks("post-comment", { pr: "7", file: "p.md" })[0]);
  run(blocks("edit-comment", { pr: "7", id: "2", file: "p.md" })[0]);
  const log = readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(log[0], [
    "api",
    "-X",
    "POST",
    "projects/:id/merge_requests/7/notes",
    "-F",
    "body=@p.md",
  ]);
  assert.deepEqual(log[1], [
    "api",
    "-X",
    "PUT",
    "projects/:id/merge_requests/7/notes/2",
    "-F",
    "body=@p.md",
  ]);
  assert.equal(log.length, 2);
});

test("write-plan-issue edits with PUT, or creates with POST and the rule's label", () => {
  writeFileSync(calls, "");
  const [edit, create] = blocks("write-plan-issue", {
    m: "20",
    n: "12",
    title: "T",
    plan: "p.md",
    label: "qa-plan",
  });
  run(edit);
  run(create);
  const log = readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(log[0].slice(0, 4), ["api", "-X", "PUT", "projects/:id/issues/20"]);
  assert.equal(log[1][2], "POST");
  assert.ok(log[1].includes("labels=qa-plan"));
});

jqTest(
  "find-plan-issue and read-comments exit non-zero when a read fails, so no second plan is made",
  () => {
    for (const command of [
      ...blocks("find-plan-issue", { label: "none-such" }),
      ...blocks("read-comments", { pr: "41" }),
    ]) {
      assert.match(command, /^set -o pipefail\n/);
      const failed = run(command);
      assert.notEqual(failed.status, 0, command);
      assert.equal(failed.out, "");
    }
  },
);

test("open-pull-request sends the checked description from a file, into the base branch, as a draft", () => {
  assert.doesNotMatch(FILE, /glab mr create|--fill/);
  const [command] = blocks("open-pull-request", {
    branch: "feat",
    base: "feature-base",
    title: "T",
    file: "d.md",
  });
  writeFileSync(calls, "");
  run(command);
  const [call] = readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(call, [
    "api",
    "-X",
    "POST",
    "projects/:id/merge_requests",
    "-F",
    "source_branch=feat",
    "-F",
    "target_branch=feature-base",
    "-F",
    "title=Draft: T",
    "-F",
    "description=@d.md",
  ]);
  assert.match(FILE, /node "<skill>\/note\.mjs" check <file>/);
});

const mergedResults = (pr, id, parents) => {
  fixture(`projects/:id/merge_requests/${pr}/pipelines?per_page=1`, [
    { id, sha: `merge-${id}`, ref: `refs/merge-requests/${pr}/merge` },
  ]);
  fixture(`projects/:id/repository/commits/merge-${id}`, { parent_ids: ["tip", ...parents] });
  fixture(
    `projects/:id/pipelines/${id}/jobs?per_page=100`,
    JSON.stringify({ name: "test", status: "success", allow_failure: false }),
  );
  fixture(`projects/:id/pipelines/${id}/bridges?per_page=100`, "");
};

jqTest(
  "pull-checks reads a merged results pipeline only when it was made for the plan's head",
  () => {
    mergedResults(21, 81, ["abc"]);
    const own = run(blocks("pull-checks", { pr: "21", head: "abc" })[0]);
    assert.equal(own.status, 0, own.err);
    assert.deepEqual(JSON.parse(own.out), { name: "test", state: "pass" });
    mergedResults(22, 82, ["older"]);
    const older = run(blocks("pull-checks", { pr: "22", head: "abc" })[0]);
    assert.equal(older.status, 0, older.err);
    assert.equal(older.out, "");
  },
);

jqTest("pull-checks that cannot read the merged results commit fails and prints nothing", () => {
  fixture("projects/:id/merge_requests/23/pipelines?per_page=1", [
    { id: 83, sha: "merge-83", ref: "refs/merge-requests/23/merge" },
  ]);
  const failed = run(blocks("pull-checks", { pr: "23", head: "abc" })[0]);
  assert.notEqual(failed.status, 0);
  assert.equal(failed.out, "");
});

jqTest(
  "find-pull-request exits non-zero when either read fails, so no branch is taken for one without a merge request",
  () => {
    for (const command of blocks("find-pull-request", { branch: "gone", pr: "404" }).slice(0, 2)) {
      assert.match(command, /^set -o pipefail\n/);
      const failed = run(command);
      assert.notEqual(failed.status, 0, command);
      assert.equal(failed.out, "");
    }
    assert.match(FILE, /A read that exits non-zero is no answer: stop, say so/);
  },
);
