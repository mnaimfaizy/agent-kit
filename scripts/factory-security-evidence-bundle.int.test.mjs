// The evidence function as the Dispatcher's bundle holds it, run out of the
// bundle's own text over the GitHub stand-in. Integration: it writes the
// bundle's modules, without its entry, to a temporary file and imports that.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { BUNDLE_PATH, ENTRY, REPO_ROOT } from "../cli/src/factory/bundle.mjs";
import * as evidence from "./execution-authority-fixtures.mjs";
import { createStandIn } from "./factory-github-stand-in.mjs";
import { APPROVAL_AT, approvalBytes, fileAnswer } from "./trusted-reads-fixtures.mjs";
import { input, ISSUE, RUN, SOURCE, WORKFLOW_AT, world } from "./workflow-run-fixtures.mjs";

const bundle = readFileSync(join(REPO_ROOT, BUNDLE_PATH), "utf8");
const parts = bundle.split(`\n// ---- ${ENTRY}\n`);
assert.equal(parts.length, 2, "the entry is the bundle's last part, and there once");
const folder = mkdtempSync(join(tmpdir(), "security-evidence-bundle-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const file = join(folder, "modules.mjs");
writeFileSync(file, `${parts[0]}\nexport { securityEvidence };\n`);
const { securityEvidence } = await import(pathToFileURL(file).href);

const facts = () => {
  const given = evidence.valid("workflow");
  return {
    ...given,
    implementation: WORKFLOW_AT,
    execution: [evidence.status()],
    delivery: evidence.receipt({
      execution: evidence.identity({ key: `workflow:${SOURCE}:${RUN}` }),
    }),
  };
};

test("the bundle's function reads the run and judges it, and holds no profile as shown", () => {
  const given = input();
  const { runs, history, approvals } = world();
  const atCommit = Object.fromEntries(
    Object.entries(approvals).map(([commit, release]) => [
      commit,
      { [APPROVAL_AT]: approvalBytes(release) },
    ]),
  );
  const standIn = createStandIn({
    repo: given.repository,
    id: SOURCE,
    runs,
    history,
    nowIso: new Date(evidence.CREATED).toISOString(),
    onCall: ({ target }) => fileAnswer(atCommit, target),
  });
  const answer = securityEvidence(
    { gh: standIn.gh, wait: () => assert.fail("no read is tried again") },
    { run: given, facts: facts() },
  );
  assert.deepEqual(standIn.unknown, []);
  // Nine of the reader, and a folder and a blob for the approval at each run's commit.
  assert.equal(standIn.calls.length, 13);
  assert.equal(answer.run.state, "found");
  assert.equal(answer.run.result, "pass");
  assert.equal(answer.run.item.key, `workflow:${SOURCE}:${RUN}`);
  assert.equal(facts().task.issue, ISSUE);
  assert.deepEqual(answer.authority, {
    version: 1,
    decision: "hold",
    reason: "attribution-unshown",
    authority: "unattributed",
    delivery: "confirmed",
  });
});
