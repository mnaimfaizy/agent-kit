/**
 * What `relay.mjs` reads from the repository: the board's state names in RUN.md, and a recorded
 * `gh api .../check-runs --paginate` response.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { STATE_ANSWERS, checksFrom, latestRuns } from "../../../skills/orchestrate/relay.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("every state RUN.md gives is mapped, so a new state fails here", () => {
  const section = read("../../../skills/orchestrate/RUN.md").split("\n## States\n")[1];
  const table = section.slice(0, section.indexOf("\n## "));
  const names = [...table.matchAll(/^\| `([^`]+)`\s+\|/gm)].map((m) => m[1]);
  assert.ok(names.length >= 19, "found the state rows");
  assert.deepEqual(
    [...STATE_ANSWERS.keys()].sort(),
    [...names].sort(),
    "relay.mjs maps exactly the board's states",
  );
});

test("a recorded paginated response is read as one list of check runs", () => {
  const text = read("./fixtures/check-runs/head-paginated.txt");
  const runs = latestRuns(text, "recorded");
  assert.equal(runs.size, 4);
  const [first] = checksFrom(text, text);
  assert.match(first.link, /^https:\/\/github\.com\/.+\/job\/\d+$/);
  assert.equal(first.conclusion, "skipped");
  assert.equal(first.baseConclusion, "skipped");
});
