import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HARNESSES } from "../.claude/skills/orchestrate/config.mjs";

test("the harness support table agrees with every harness catalog entry", () => {
  const doc = readFileSync(new URL("../docs/orchestrate.md", import.meta.url), "utf8");
  const section = doc.split("## Harnesses\n")[1].split("\n## ")[0];
  for (const [id, entry] of Object.entries(HARNESSES)) {
    const row = section
      .split("\n")
      .find((line) => line.startsWith("|") && line.includes(`\`${id}\``));
    assert.ok(row, `${id} is listed`);
    assert.equal(row.split("|")[2].trim(), `\`${entry.level}\``, id);
  }
});
