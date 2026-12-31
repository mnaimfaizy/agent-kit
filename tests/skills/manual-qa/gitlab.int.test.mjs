/**
 * `manual-qa` on GitLab, with `glab` alone: the commands of `trackers/gitlab.md`
 * run against a stub `glab` that answers with saved output. Nothing here ran
 * against a GitLab instance, which the tracker file's Check before use says.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "skills");
const REPORT = join(SKILL, "manual-qa", "report.mjs");
const NOTE = join(SKILL, "manual-qa", "note.mjs");
const HEAD = "a".repeat(40);

const hasJq = spawnSync("jq", ["--version"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "qa-gitlab-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** The first bash block under `### \`op\`` of a tracker file. */
function command(file, op) {
  const text = readFileSync(join(SKILL, ...file), "utf8");
  const start = text.indexOf(`\n### \`${op}\`\n`);
  assert.ok(start >= 0, op);
  const block = /```bash\n([\s\S]*?)```/.exec(text.slice(start));
  assert.ok(block, `a command for ${op}`);
  return block[1].trim();
}

let count = 0;
/**
 * A stub `glab`: each request maps to a saved output; an unknown one fails. A list given as an array
 * is oldest first, and the stub answers it newest first unless the request asks `sort=asc`, as GitLab does.
 */
function stub(answers) {
  const bin = join(dir, `bin${count++}`);
  const data = join(dir, `data${count}`);
  for (const d of [bin, data]) spawnSync("mkdir", ["-p", d]);
  for (const [path, out] of Object.entries(answers))
    if (Array.isArray(out))
      writeFileSync(join(data, `${path.replace(/[^a-z0-9]/gi, "_")}.list`), out.join("\n") + "\n");
    else writeFileSync(join(data, path.replace(/[^a-z0-9]/gi, "_")), out);
  const script = `#!/bin/sh
for last; do :; done
f="${data}/$(printf %s "$last" | tr -c 'a-zA-Z0-9\\n' _)"
l="${data}/$(printf %s "\${last%%\\?*}" | tr -c 'a-zA-Z0-9\\n' _).list"
if [ -f "$l" ]; then
  case "$last" in *sort=asc*) cat "$l" ;; *) tail -r "$l" 2>/dev/null || tac "$l" ;; esac
  exit 0
fi
[ -f "$f" ] || { echo "glab: 404" >&2; exit 1; }
cat "$f"
`;
  writeFileSync(join(bin, "glab"), script);
  chmodSync(join(bin, "glab"), 0o755);
  return bin;
}

function run(bin, cmd, input) {
  return spawnSync("bash", ["-c", `set -o pipefail\n${cmd}`], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    encoding: "utf8",
    input,
  });
}

const note = (id, username, body, system = false) =>
  JSON.stringify({ id, body, author: { username }, system });

const OWN = `<!-- qa-report -->\nQA Report: result=passed; commit=${HEAD}; left-for-person=0; deferred=0\n\n### Left for a person\n\nNone.\n`;

test(
  "find-pull-request gives the head and the target branch, which need not be the default",
  { skip: !hasJq },
  () => {
    const cmd = command(["manual-qa", "trackers", "gitlab.md"], "find-pull-request").replace(
      "<pr>",
      "7",
    );
    const bin = stub({
      "projects/:id/merge_requests/7": JSON.stringify({
        sha: HEAD,
        state: "opened",
        target_branch: "release/2",
      }),
    });
    const result = run(bin, cmd);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      headRefOid: HEAD,
      state: "opened",
      baseRefName: "release/2",
    });
  },
);

test(
  "a failed read of the merge request fails the pipe, and prints no head",
  { skip: !hasJq },
  () => {
    const cmd = command(["manual-qa", "trackers", "gitlab.md"], "find-pull-request").replace(
      "<pr>",
      "7",
    );
    const result = run(stub({}), cmd);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout.includes(HEAD), false);
  },
);

function find(notes, login) {
  const cmd = command(["manual-qa", "trackers", "gitlab.md"], "read-comments").replace("<pr>", "7");
  const bin = stub({
    "projects/:id/merge_requests/7/notes": notes,
  });
  const listed = run(bin, cmd);
  assert.equal(listed.status, 0, listed.stderr);
  const found = spawnSync(process.execPath, [REPORT, "find", "--login", login], {
    input: listed.stdout,
    encoding: "utf8",
  });
  assert.equal(found.status, 0, found.stderr);
  return JSON.parse(found.stdout);
}

test("read-comments leaves system notes out and gives { id, body, user }", { skip: !hasJq }, () => {
  const cmd = command(["manual-qa", "trackers", "gitlab.md"], "read-comments").replace("<pr>", "7");
  const bin = stub({
    "projects/:id/merge_requests/7/notes": [note(1, "ann", "hello"), note(2, "ann", OWN, true)],
  });
  const result = run(bin, cmd);
  assert.deepEqual(
    result.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l)),
    [{ id: 1, body: "hello", user: "ann" }],
  );
});

test(
  "a second run edits the person's own report note, and a first run creates one",
  { skip: !hasJq },
  () => {
    assert.deepEqual(find([note(1, "ann", "hi")], "ann").report, { action: "create" });
    const second = find([note(1, "ann", "hi"), note(5, "ann", OWN)], "ann");
    assert.equal(second.report.action, "update");
    assert.equal(second.report.id, 5);
  },
);

test(
  "a report note someone else wrote is never edited, a Maintainer's too",
  { skip: !hasJq },
  () => {
    const result = find([note(5, "bob", OWN), note(6, "ann", "hi")], "ann");
    assert.deepEqual(result.report, { action: "create" });
    assert.deepEqual(result.others, [5]);
  },
);

test("a system note that looks like a report is not found", { skip: !hasJq }, () => {
  const result = find([note(5, "ann", OWN, true)], "ann");
  assert.deepEqual(result.report, { action: "create" });
  assert.deepEqual(result.others, []);
});

test("a failed read of the notes is no empty list", { skip: !hasJq }, () => {
  const cmd = command(["manual-qa", "trackers", "gitlab.md"], "read-comments").replace("<pr>", "7");
  const result = run(stub({}), cmd);
  assert.notEqual(result.status, 0);
});

test("the plan issue's description is read as its body", { skip: !hasJq }, () => {
  const cmd = command(["manual-qa", "trackers", "gitlab.md"], "read-plan-issue").replace(
    "<planIssue>",
    "3",
  );
  const bin = stub({ "projects/:id/issues/3": JSON.stringify({ description: "- [ ] S1" }) });
  assert.equal(run(bin, cmd).stdout.trim(), "- [ ] S1");
});

test("note.mjs of manual-qa refuses a report with a line that starts with `/`", () => {
  const file = join(dir, "bad.md");
  writeFileSync(file, `${OWN}\n/close\n`);
  const result = spawnSync(process.execPath, [NOTE, "check", file], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout).problems, [{ line: 8, text: "/close" }]);
  writeFileSync(file, OWN);
  assert.equal(spawnSync(process.execPath, [NOTE, "check", file]).status, 0);
});

test(
  "the plan issue's read fails on no description, and the notes are read oldest first",
  { skip: !hasJq },
  () => {
    const cmd = command(["manual-qa", "trackers", "gitlab.md"], "read-plan-issue").replace(
      "<planIssue>",
      "3",
    );
    const bin = stub({ "projects/:id/issues/3": JSON.stringify({ description: null }) });
    const result = run(bin, cmd);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(
      command(["manual-qa", "trackers", "gitlab.md"], "read-comments"),
      /sort=asc&order_by=created_at/,
    );
  },
);

test(
  "two report notes by the person: a re-run edits the oldest, and the newest is the duplicate",
  { skip: !hasJq },
  () => {
    const result = find([note(5, "ann", OWN), note(9, "ann", OWN)], "ann");
    assert.equal(result.report.id, 5);
    assert.deepEqual(result.report.duplicates, [9]);
  },
);

test("the stub lists newest first when a command asks for no order", { skip: !hasJq }, () => {
  const bin = stub({
    "projects/:id/merge_requests/7/notes": [note(5, "ann", OWN), note(9, "ann", OWN)],
  });
  const listed = run(bin, 'glab api "projects/:id/merge_requests/7/notes?per_page=100"');
  assert.deepEqual(
    listed.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).id),
    [9, 5],
  );
});
