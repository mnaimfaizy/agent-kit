// Contract: the values the comment audit's docs spell out are the code's.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { DEFAULT_MAX_TICKETS } from "../skills/comment-audit/config.mjs";
import { LABEL, MAX_FILES, MAX_LINES, QUEUEING } from "../skills/comment-audit/tickets.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const states = (path, ...phrases) => {
  const text = read(path);
  for (const phrase of phrases) assert.ok(text.includes(phrase), `${path} should say: ${phrase}`);
};

describe("the comment audit's documented values", () => {
  it("in the guide", () => {
    states(
      "docs/comment-audit.md",
      `more than ${MAX_FILES} flagged files, or more than ${MAX_LINES} flagged lines`,
      `A single file past ${MAX_LINES} lines`,
      `(default ${DEFAULT_MAX_TICKETS})`,
      `is labelled \`${LABEL}\``,
      `never adds ${QUEUEING.map((label) => `\`${label}\``).join(" or ")}`,
    );
  });

  it("in the skill's design notes", () => {
    states(
      "skills/comment-audit/DESIGN.md",
      `adds only \`${LABEL}\``,
      `past ${MAX_FILES} files or ${MAX_LINES} flagged lines`,
    );
  });

  it("as the default of max_tickets_per_run", () => {
    const written = new RegExp(`^max_tickets_per_run: ${DEFAULT_MAX_TICKETS}$`, "m");
    const adapter = read("skills/comment-audit/ADAPTER.md");
    assert.match(adapter, written);
    assert.match(
      adapter,
      new RegExp(`^\\| \`max_tickets_per_run\` +\\| \`${DEFAULT_MAX_TICKETS}\` +\\|`, "m"),
    );
    assert.match(read("skills/comment-audit/starter.config.yml"), written);
  });
});
