import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SKILL } from "./repo.mjs";

test("the scripts hold no GitHub write and name no model harness", () => {
  for (const file of ["diagnose.mjs", "report.mjs"]) {
    const source = readFileSync(join(SKILL, file), "utf8");
    assert.doesNotMatch(
      source,
      /--method|"-X"|"-f"|"-F"|--field|--input|\b(?:POST|PATCH|PUT|DELETE)\b/,
      file,
    );
    assert.doesNotMatch(source, /\b(?:claude|codex|gemini|anthropic|openai)\b/i, file);
  }
});
