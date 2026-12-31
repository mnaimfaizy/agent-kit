/**
 * Contract test: each QA skill reaches its tracker through one file per
 * tracker, and each file maps every operation the skill's steps name.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { TRACKERS } from "../skills/qa-plan/adapter.mjs";

const SKILLS = join(dirname(fileURLToPath(import.meta.url)), "..", "skills");
const read = (...parts) => readFileSync(join(SKILLS, ...parts), "utf8");

const FILES = TRACKERS.filter((tracker) => tracker !== "none");

for (const skill of ["qa-plan", "manual-qa"]) {
  const text = read(skill, "SKILL.md");
  const section = text.match(/## Tracker operations\n([\s\S]*)$/)?.[1] ?? "";
  const operations = [...section.matchAll(/`([a-z]+(?:-[a-z]+)*)`/g)]
    .map((m) => m[1])
    .filter((name) => !["gitlab", "github", "none"].includes(name))
    .filter((name) => name.includes("-") || ["viewer"].includes(name));

  test(`${skill} names its tracker operations`, () => {
    assert.ok(operations.length >= 8, `${skill}: operations listed`);
  });

  for (const tracker of FILES)
    test(`${skill}/trackers/${tracker}.md maps every operation, in a tracker file's form`, () => {
      const file = read(skill, "trackers", `${tracker}.md`);
      assert.match(file, new RegExp(`^- \\*\\*Id:\\*\\* \`${tracker}\``, "m"));
      assert.match(file, /^- \*\*Support Level:\*\* `(?:documented|verified)`/m);
      assert.match(file, /^## Check before use$/m);
      for (const op of operations) assert.match(file, new RegExp(`^### \`${op}\`$`, "m"), op);
      const headings = [...file.matchAll(/^### `([^`]+)`$/gm)].map((m) => m[1]);
      for (const heading of headings)
        assert.ok(operations.includes(heading), `unlisted ${heading}`);
    });

  for (const op of operations)
    test(`${skill}'s steps use operation \`${op}\``, () => {
      const steps = text.slice(
        text.indexOf("\n## Workflow"),
        text.indexOf("\n## Tracker operations"),
      );
      assert.ok(steps.includes(`\`${op}\``), op);
    });

  test(`${skill}'s GitLab file posts no line that starts with \`/\``, () => {
    assert.match(read(skill, "trackers", "gitlab.md"), /starts with `\/`/);
  });
}

for (const skill of ["qa-plan", "manual-qa", "orchestrate"])
  test(`${skill}/trackers/gitlab.md: every read piped to jq fails when glab fails`, () => {
    const file = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "skills", skill, "trackers", "gitlab.md"),
      "utf8",
    );
    for (const [, block] of file.matchAll(/```bash\n([\s\S]*?)```/g))
      if (/glab api[^\n]*(\\\n\s*)?\|\s*jq/.test(block))
        assert.match(block, /set -o pipefail/, block.split("\n")[0]);
  });
