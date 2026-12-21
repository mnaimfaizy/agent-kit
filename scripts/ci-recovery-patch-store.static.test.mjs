import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const code = (path) => read(path).replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
const FILE = "cli/src/ci-recovery/artifact-patch-store.mjs";

test("the artifact store imports only node built-ins and reaches GitHub through the runner", () => {
  const imports = [...read(FILE).matchAll(/from "([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ["node:crypto", "node:fs", "node:os", "node:path"]);
  assert.doesNotMatch(
    code(FILE),
    /child_process|\bspawn|\bexec(?:File)?Sync?\b|\bfetch\(|node:net|node:http/,
  );
});

test("the store has no upload: its one write call is the artifact delete", () => {
  const source = code(FILE);
  assert.doesNotMatch(
    source,
    /upload|ACTIONS_RUNTIME|ACTIONS_RESULTS_URL|"-X",\s*"(?:POST|PUT|PATCH)"/i,
  );
  assert.equal([...source.matchAll(/"-X"/g)].length, 1);
  assert.match(source, /"-X", "DELETE"/);
});

test("nothing outside the tests refers to the artifact store yet", () => {
  for (const path of [
    ".github/agent-runtime/agent-command.mjs",
    ".github/agent-runtime/implement-publish.mjs",
    ".github/agent-factory/sweep.mjs",
    ".github/workflows/dogfood-review-response.yml",
    "cli/src/ci-recovery/proposal.mjs",
    "cli/src/ci-recovery/publish.mjs",
  ])
    assert.doesNotMatch(read(path), /artifact-patch-store/);
});

test("the security model names the module, its permissions and its retention", () => {
  const section = read("docs/security-model.md").split("## CI recovery store")[1].split("\n## ")[0];
  assert.match(section, /artifact-patch-store\.mjs/);
  assert.match(section, /`actions: read`/);
  assert.match(section, /`actions: write`/);
  assert.match(section, /retention-days/);
});
