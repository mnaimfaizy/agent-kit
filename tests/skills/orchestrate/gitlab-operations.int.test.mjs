// Run as written against a stub `glab`, since no GitLab instance is reached: a failed read must be a failure, never an empty answer.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { checksOf } from "../../../skills/orchestrate/relay.mjs";

const FILE = fileURLToPath(
  new URL("../../../skills/orchestrate/trackers/gitlab.md", import.meta.url),
);
const TEXT = readFileSync(FILE, "utf8");
const hasJq = spawnSync("jq", ["--version"]).status === 0;
const root = mkdtempSync(join(tmpdir(), "orch-gl-ops-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** The bash blocks of operation `id`, with `<placeholders>` filled. */
function blocks(id, values = {}) {
  const part = TEXT.split(/^### /m).find((section) => section.startsWith(`\`${id}\`\n`));
  assert.ok(part, id);
  return [...part.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) =>
    m[1].replace(/<([a-z]+)>/g, (all, key) => values[key] ?? all).trim(),
  );
}

let count = 0;
/** A `glab` answering each request by its last argument, query left off, from `answers`; any other fails. */
function stub(answers) {
  const dir = join(root, `world-${count++}`);
  mkdirSync(join(dir, "bin"), { recursive: true });
  mkdirSync(join(dir, "data"));
  for (const [path, body] of Object.entries(answers))
    writeFileSync(join(dir, "data", path.replace(/[^a-z0-9]/gi, "_")), body);
  writeFileSync(
    join(dir, "bin", "glab"),
    `#!/bin/bash\nfor a in "$@"; do p="$a"; done\nf="${dir}/data/$(printf %s "\${p%%\\?*}" | sed 's/[^a-zA-Z0-9]/_/g')"\n[ -f "$f" ] || { echo "404 Not Found" >&2; exit 1; }\ncat "$f"\n`,
  );
  chmodSync(join(dir, "bin", "glab"), 0o755);
  return {
    dir,
    run: (command) =>
      spawnSync("bash", ["-c", command], {
        env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}` },
        encoding: "utf8",
      }),
  };
}

const FORMS = [
  ["Closes #13", true],
  ["Closes #12, #13", true],
  ["Closes #12 and #13", true],
  ["Closes #12, and #13", true],
  ["Closes #12 #13", true],
  ["Fixes #12, resolves #13", true],
  ["Implements #13", true],
  ["Closes issue #13", true],
  ["Closes #130", false],
  ["Closes #12, #130", false],
  ["See #13", false],
  ["Closes #12", false],
];

test(
  "`pull-closes` reads each closing form, ticket 13 by its whole number",
  { skip: !hasJq },
  () => {
    const [command] = blocks("pull-closes", { mr: "7", n: "13" });
    for (const [description, closes] of FORMS) {
      const w = stub({ "projects/:id/merge_requests/7": JSON.stringify({ description }) });
      const result = w.run(command);
      assert.equal(result.stdout.trim(), String(closes), description);
    }
    const none = stub({ "projects/:id/merge_requests/7": JSON.stringify({ description: null }) });
    assert.equal(none.run(command).stdout.trim(), "false");
  },
);

test(
  "`merged` on another Base branch keeps the merge requests that close it, by each form",
  { skip: !hasJq },
  () => {
    const commands = blocks("merged", { n: "13", base: "feature" });
    const command = commands.find((block) => block.includes("target_branch"));
    assert.ok(command);
    const merge = (iid, description) =>
      JSON.stringify({ iid, state: "merged", merged_at: "2026-12-31T00:00:00Z", description });
    const w = stub({
      "projects/:id/merge_requests": [
        merge(1, "Closes #12, #13"),
        merge(2, "Closes #130"),
        merge(3, "Implements #13"),
        merge(4, "Closes #12 and #13"),
        merge(5, null),
      ].join("\n"),
    });
    const result = w.run(command);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
      result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).iid),
      [1, 3, 4],
    );
    const failed = stub({}).run(command);
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stdout, "");
  },
);

test(
  "`pull-closed-issues` lists each issue of a list once, and a failed read is no list",
  { skip: !hasJq },
  () => {
    const [command] = blocks("pull-closed-issues", { mr: "7" });
    const w = stub({
      "projects/:id/merge_requests/7": JSON.stringify({
        description: "Closes #12, #13\nand fixes #13\nSee #99",
      }),
    });
    assert.deepEqual(JSON.parse(w.run(command).stdout), [{ number: 12 }, { number: 13 }]);
    const failed = stub({}).run(command);
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stdout, "");
  },
);

test(
  "`pull-description` prints the description, and nothing, with a failure, when it cannot",
  { skip: !hasJq },
  () => {
    const [command] = blocks("pull-description", { mr: "7" });
    const w = stub({
      "projects/:id/merge_requests/7": JSON.stringify({ description: "R1 line\nx" }),
    });
    assert.equal(w.run(command).stdout, "R1 line\nx\n");
    const empty = stub({ "projects/:id/merge_requests/7": JSON.stringify({ description: null }) });
    assert.notEqual(empty.run(command).status, 0);
    assert.notEqual(stub({}).run(command).status, 0);
  },
);

test("`pull-approvals` lists who approved, and a failed read is no list", { skip: !hasJq }, () => {
  const [command] = blocks("pull-approvals", { mr: "7" });
  const w = stub({
    "projects/:id/merge_requests/7/approvals": JSON.stringify({
      approved_by: [{ user: { username: "ann" } }],
    }),
  });
  assert.deepEqual(JSON.parse(w.run(command).stdout), ["ann"]);
  const none = stub({
    "projects/:id/merge_requests/7/approvals": JSON.stringify({ approved_by: [] }),
  });
  assert.deepEqual(JSON.parse(none.run(command).stdout), []);
  const failed = stub({}).run(command);
  assert.notEqual(failed.status, 0);
  assert.equal(failed.stdout, "");
});

test(
  "`pull-threads` fails on a failed read, and lists only the open threads on a good one",
  { skip: !hasJq },
  () => {
    const [command] = blocks("pull-threads", { mr: "7" });
    assert.match(command, /^set -o pipefail\n/);
    const open = {
      id: "a",
      notes: [{ author: { username: "bot" }, body: "fix this", resolvable: true, resolved: false }],
    };
    const done = {
      id: "b",
      notes: [{ author: { username: "ann" }, body: "ok", resolvable: true, resolved: true }],
    };
    const w = stub({
      "projects/:id/merge_requests/7/discussions": `${JSON.stringify(open)}\n${JSON.stringify(done)}\n`,
    });
    const result = w.run(command);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { id: "a", author: "bot", body: "fix this" });
    const failed = stub({}).run(command);
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stdout, "");
  },
);

const pipelineJob = (id, name, status, pipeline, source) =>
  JSON.stringify({
    id,
    name,
    status,
    web_url: `https://x/${id}`,
    allow_failure: false,
    pipeline_id: pipeline,
    source,
  });

/** Runs `pull-checks`' command after the functions of `commit-checks`, for head `abc` and `<mr>` 7. */
function pullChecks(answers) {
  const w = stub(answers);
  const out = join(w.dir, "checks.ndjson");
  const [functions] = blocks("commit-checks");
  const [pull] = blocks("pull-checks", { sha: "abc", file: out, mr: "7" });
  const command = pull.replace(/<file>/g, out);
  return {
    out,
    run: () =>
      w.run(`${functions.replace(/\ncommit_checks <sha> "<file>"\s*$/, "\n")}\n${command}`),
  };
}

test(
  "`pull-checks` reads the merge request's own newest pipeline: a merged results pipeline that failed is not green",
  { skip: !hasJq },
  () => {
    const merged = {
      id: 9,
      source: "merge_request_event",
      sha: "temporary-merge-commit",
      ref: "refs/merge-requests/7/merge",
    };
    const w = pullChecks({
      "projects/:id/pipelines": '{"id":7,"source":"push"}\n',
      "projects/:id/pipelines/7/jobs": `${pipelineJob(1, "test", "success", 7, "push")}\n`,
      "projects/:id/pipelines/7/bridges": "",
      "projects/:id/merge_requests/7/pipelines": JSON.stringify([merged]),
      "projects/:id/repository/commits/temporary-merge-commit": JSON.stringify({
        parent_ids: ["main-tip", "abc"],
      }),
      "projects/:id/pipelines/9/jobs": `${pipelineJob(5, "test", "failed", 9, "merge_request_event")}\n`,
      "projects/:id/pipelines/9/bridges": "",
    });
    const result = w.run();
    assert.equal(result.status, 0, result.stderr);
    const text = readFileSync(w.out, "utf8");
    const { tracker, checks } = checksOf(text, "");
    assert.equal(tracker, "gitlab");
    assert.deepEqual(
      checks.map((c) => [c.name, c.conclusion]).sort(),
      [
        ["test", "failure"],
        ["test", "success"],
      ].sort(),
    );
  },
);

test(
  "`pull-checks` counts a pipeline once when the merge request's newest is also the head's",
  { skip: !hasJq },
  () => {
    const w = pullChecks({
      "projects/:id/pipelines": '{"id":7,"source":"merge_request_event"}\n',
      "projects/:id/pipelines/7/jobs": `${pipelineJob(1, "test", "success", 7, "merge_request_event")}\n`,
      "projects/:id/pipelines/7/bridges": "",
      "projects/:id/merge_requests/7/pipelines": JSON.stringify([
        { id: 7, source: "merge_request_event", sha: "abc", ref: "refs/merge-requests/7/head" },
      ]),
    });
    const result = w.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(w.out, "utf8").trim().split("\n").length, 1);
  },
);

test(
  "`pull-checks` leaves no file when the merge request's pipelines cannot be read",
  { skip: !hasJq },
  () => {
    const w = pullChecks({
      "projects/:id/pipelines": '{"id":7,"source":"push"}\n',
      "projects/:id/pipelines/7/jobs": `${pipelineJob(1, "test", "success", 7, "push")}\n`,
      "projects/:id/pipelines/7/bridges": "",
    });
    const result = w.run();
    assert.notEqual(result.status, 0);
    assert.throws(() => readFileSync(w.out), /ENOENT/);
  },
);

const mergedFor = (id, parents) => ({
  "projects/:id/merge_requests/7/pipelines": JSON.stringify([
    { id, source: "merge_request_event", sha: `merge-${id}`, ref: "refs/merge-requests/7/merge" },
  ]),
  [`projects/:id/repository/commits/merge-${id}`]: JSON.stringify({ parent_ids: parents }),
  [`projects/:id/pipelines/${id}/jobs`]: `${pipelineJob(id, "test", "success", id, "merge_request_event")}\n`,
  [`projects/:id/pipelines/${id}/bridges`]: "",
});

test(
  "`pull-checks` leaves out a merged results pipeline made for an older head: the new head has no result",
  { skip: !hasJq },
  () => {
    const w = pullChecks({
      "projects/:id/pipelines": "",
      ...mergedFor(9, ["main-tip", "older-head"]),
    });
    const result = w.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(w.out, "utf8"), "");
  },
);

test(
  "`pull-checks` keeps a merged results pipeline made for the head, green or failed",
  { skip: !hasJq },
  () => {
    const green = pullChecks({
      "projects/:id/pipelines": "",
      ...mergedFor(9, ["main-tip", "abc"]),
    });
    assert.equal(green.run().status, 0);
    assert.equal(JSON.parse(readFileSync(green.out, "utf8")).status, "success");
    const failed = pullChecks({
      "projects/:id/pipelines": "",
      ...mergedFor(9, ["main-tip", "abc"]),
      "projects/:id/pipelines/9/jobs": `${pipelineJob(5, "test", "failed", 9, "merge_request_event")}\n`,
    });
    assert.equal(failed.run().status, 0);
    assert.equal(JSON.parse(readFileSync(failed.out, "utf8")).status, "failed");
  },
);

test(
  "`pull-checks` leaves no file when the merged results commit cannot be read",
  { skip: !hasJq },
  () => {
    const answers = mergedFor(9, ["main-tip", "abc"]);
    delete answers["projects/:id/repository/commits/merge-9"];
    const w = pullChecks({ "projects/:id/pipelines": "", ...answers });
    assert.notEqual(w.run().status, 0);
    assert.throws(() => readFileSync(w.out), /ENOENT/);
  },
);
