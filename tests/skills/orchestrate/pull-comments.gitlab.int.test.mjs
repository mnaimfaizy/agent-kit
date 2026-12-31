/**
 * The GitLab file's `pull-comments` operation, run against a stub `glab` that answers with saved
 * output: system notes are left out, each note is `{id, body, user}`, and a failed read is a failure,
 * never an empty list of comments.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "skills",
  "orchestrate",
  "trackers",
  "gitlab.md",
);
const hasJq = spawnSync("jq", ["--version"]).status === 0;
const dir = mkdtempSync(join(tmpdir(), "orch-comments-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const text = readFileSync(FILE, "utf8");
const start = text.indexOf("\n### `pull-comments`\n");
const COMMAND = /```bash\n([\s\S]*?)```/.exec(text.slice(start))?.[1].trim() ?? "";

/** A stub `glab` that prints `output` for the request the command makes, and fails with none. */
function stub(output) {
  const bin = mkdtempSync(join(dir, "bin-"));
  mkdirSync(bin, { recursive: true });
  const body =
    output === null
      ? "echo 'glab: 404' >&2; exit 1"
      : `case "$*" in *sort=asc*) cat <<'EOF'\n${output}EOF\n;; *) cat <<'EOF'\n${output.trim().split("\n").reverse().join("\n")}\nEOF\n;; esac`;
  writeFileSync(join(bin, "glab"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, "glab"), 0o755);
  return bin;
}

const run = (bin) =>
  spawnSync("bash", ["-c", COMMAND.replace("<mr>", "7")], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    encoding: "utf8",
  });
const note = (id, username, body, system = false) =>
  `${JSON.stringify({ id, body, author: { username }, system })}\n`;

test("it reads the merge request's notes with `glab` alone, oldest first", () => {
  assert.match(COMMAND, /sort=asc&order_by=created_at/);
  assert.match(COMMAND, /^set -o pipefail\nglab api --paginate --output ndjson /);
  assert.match(COMMAND, /projects\/:id\/merge_requests\/<mr>\/notes/);
});

test("it gives { id, body, user } and leaves the system notes out", { skip: !hasJq }, () => {
  const result = run(
    stub(
      note(1, "ann", "hello") +
        note(2, "ann", "<!-- qa-report -->\nx", true) +
        note(3, "bob", "hi"),
    ),
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
    [
      { id: 1, body: "hello", user: "ann" },
      { id: 3, body: "hi", user: "bob" },
    ],
  );
});

test("a failed read fails, and prints no list", { skip: !hasJq }, () => {
  const result = run(stub(null));
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
});
