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
import { policyText } from "./reporting-eligibility-fixtures.mjs";
import { APPROVAL_AT, approvalBytes, fileAnswer, POLICY_AT } from "./trusted-reads-fixtures.mjs";
import { DESTINATION, input, ISSUE, SOURCE, WORKFLOW_AT, world } from "./workflow-run-fixtures.mjs";

const bundle = readFileSync(join(REPO_ROOT, BUNDLE_PATH), "utf8");
const parts = bundle.split(`\n// ---- ${ENTRY}\n`);
assert.equal(parts.length, 2, "the entry is the bundle's last part, and there once");
const folder = mkdtempSync(join(tmpdir(), "security-evidence-bundle-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const file = join(folder, "modules.mjs");
writeFileSync(file, `${parts[0]}\nexport { securityEvidence, createEvidenceReads };\n`);
const { securityEvidence, createEvidenceReads } = await import(pathToFileURL(file).href);

const BODY = [
  "<!-- factory:claim -->",
  `<!-- factory:claim-head v=1 head=${evidence.HEAD} -->`,
  `<!-- factory:claim-delivery v=1 confidential base=${evidence.BASE} -->`,
].join("\n");

test("the bundle's function reads the run and judges it, and holds no profile as shown", () => {
  const given = input();
  const { runs, history, approvals } = world();
  const atCommit = Object.fromEntries(
    Object.entries({ ...approvals, main: WORKFLOW_AT }).map(([ref, release]) => [
      ref,
      { [APPROVAL_AT]: approvalBytes(release), [POLICY_AT]: policyText() },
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
  const wait = () => assert.fail("no read is tried again");
  const { gh } = standIn;
  const lines = [];
  const answer = securityEvidence(
    {
      gh,
      wait,
      reads: createEvidenceReads({ gh, wait }, given.repository),
      now: evidence.CREATED + 3_600_000,
      log: (line) => lines.push(line),
    },
    {
      repository: given.repository,
      source: SOURCE,
      branch: "main",
      issue: ISSUE,
      claim: given.claim,
      body: BODY,
      head: evidence.HEAD,
      status: { targetUrl: `https://example.invalid/r#${evidence.NONCE}` },
      policy: { state: "confidential", destination: DESTINATION },
      carry: null,
    },
  );
  assert.deepEqual(standIn.unknown, []);
  // Nine of the reader, a folder and a blob for the approval at each run's commit and at the
  // default branch, and two for the policy at the audit run's commit.
  assert.equal(standIn.calls.length, 17);
  // The made-up receipt is another delivery's, so it is refused.
  assert.deepEqual(answer, {
    state: "judged",
    authority: "unattributed",
    delivery: "unconfirmed",
    completed: true,
    executed: null,
    result: "no-pass",
    reason: "foreign-receipt",
  });
});
