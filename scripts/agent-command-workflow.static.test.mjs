// The workflows around `/agent` commands keep their promises: the comment's text is data for the
// trusted handler and never an expression, an approval resumes the implement workflow by the
// handler's output alone, and the implement run holds a plan that needs approval until a grant
// stands.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (name) =>
  readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
const caller = read("agent-command.yml");
const reusable = read("agent-command-reusable.yml");
const implement = read("agent-implement-reusable.yml");

test("the caller runs on a new issue comment, never on a pull request's", () => {
  assert.match(caller, /^on:\n(?:  #.*\n)*  issue_comment:.*\n    types: \[created\]/m);
  assert.match(caller, /if: \$\{\{ !github\.event\.issue\.pull_request \}\}/);
  assert.doesNotMatch(
    caller,
    /github\.event\.comment\./,
    "the comment's text is read by the handler",
  );
});

test("the caller starts the implement workflow only from the handler's output", () => {
  assert.match(
    caller,
    /implement:\n    needs: command\n    if: \$\{\{ needs\.command\.outputs\.resume == 'true' \}\}/,
  );
  assert.match(caller, /issue_number: \$\{\{ needs\.command\.outputs\.issue \}\}/);
  assert.match(caller, /trigger_label: ""/);
  assert.match(caller, /kill_switch: \$\{\{ vars\.AGENT_KIT_AGENT_FLOW_ENABLED != 'true'/);
});

test("the handler's job runs trusted code with issue comments as its only write", () => {
  assert.match(
    reusable,
    /command:\n    if: \$\{\{ !inputs\.kill_switch \}\}[\s\S]*permissions:\n      contents: read\n      issues: write/,
  );
  assert.doesNotMatch(reusable, /github\.event\.comment|github\.event\.issue\.(title|body)/);
  assert.match(reusable, /run: node \.github\/agent-runtime\/agent-command\.mjs handle/);
  assert.match(reusable, /persist-credentials: false/);
  for (const output of ["resume", "issue", "decision"]) {
    assert.match(
      reusable,
      new RegExp(
        `      ${output}:\\n        description: .*\\n        value: \\$\\{\\{ jobs\\.command\\.outputs\\.${output} \\}\\}`,
      ),
    );
  }
  assert.match(
    reusable,
    /group: agent-kit-command-\$\{\{ github\.event\.issue\.number \}\}\n  cancel-in-progress: false/,
  );
});

test("the implement run checks the grant after freshness and before the agent starts", () => {
  const fresh = implement.indexOf("id: fresh");
  const approval = implement.indexOf("id: approval");
  const status = implement.indexOf("id: status");
  assert.ok(fresh > 0 && approval > fresh && status > approval);
  assert.match(implement, /agent-command\.mjs check-grant --issue "\$ISSUE"/);
  const step = implement.slice(approval, status);
  assert.match(
    step,
    /if: \$\{\{ !inputs\.factory && steps\.path\.outputs\.launcher == 'true' \}\}/,
  );
  assert.match(step, /APPROVERS: \$\{\{ inputs\.approvers \}\}/);
  assert.match(
    implement,
    /agent-runtime\/agent-command\.mjs agent-runtime\/plan-evaluate\.mjs; do/,
  );
});

test("both workflows take the same approver settings", () => {
  for (const name of ["approvers", "approver_teams"]) {
    assert.match(reusable, new RegExp(`      ${name}:\\n`));
    assert.match(implement, new RegExp(`      ${name}:\\n`));
  }
});

test("the handler judges a plan by the default branch's policy file, and the implement run by its tip", () => {
  assert.match(
    reusable,
    /IMPLEMENTATION_POLICY_FILE: \.github\/agent-kit\/implementation\.json\n\s+shell: bash\n\s+run: node \.github\/agent-runtime\/agent-command\.mjs handle/,
  );
  // The checkout is the default branch's latest commit: nothing the comment names reaches the path.
  assert.doesNotMatch(reusable, /ref:/);
  assert.match(implement, /policy_sha: \$\{\{ steps\.default\.outputs\.sha \}\}/);
  assert.match(
    implement,
    /IMPLEMENTATION_POLICY_FILE: \$\{\{ steps\.policy\.outputs\.file \}\}\n\s+shell: bash\n\s+run: \|\n\s+set -euo pipefail\n\s+RC=0\n\s+node \.github\/agent-runtime\/agent-command\.mjs check-grant/,
  );
});
