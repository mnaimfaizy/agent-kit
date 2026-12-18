import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SKILL } from "./repo.mjs";

const read = (file) => readFileSync(join(SKILL, file), "utf8");

test("the scripts hold no GitHub write and name no model harness", () => {
  for (const file of ["diagnose.mjs", "report.mjs", "correct.mjs", "rules.mjs"]) {
    const source = read(file);
    assert.doesNotMatch(
      source,
      /--method|"-X"|"-f"|"-F"|--field|--input|\b(?:POST|PATCH|PUT|DELETE)\b/,
      file,
    );
    assert.doesNotMatch(source, /\b(?:claude|codex|gemini|anthropic|openai)\b/i, file);
  }
});

test("a correction cannot publish: no GitHub, no network, and no git verb that records or sends work", () => {
  for (const file of ["correct.mjs", "rules.mjs"]) {
    const source = read(file);
    assert.doesNotMatch(source, /"gh"|node:(?:https?|net|dgram|tls)|\bfetch\(/, file);
    assert.doesNotMatch(
      source,
      /"(?:commit|push|stash|checkout|switch|merge|rebase|fetch|pull|tag|branch|restore)"/,
      file,
    );
  }
});

test("a hard reset or clean only ever runs in the scratch checkout", () => {
  const source = read("correct.mjs");
  assert.doesNotMatch(source, /(?:mustGit|git)\((?!scratch)[^)]*"(?:reset|clean)"/);
  assert.match(source, /mustGit\(scratch, "reset"/);
});
