// Contract for the `runner` input of the reusable workflows: which machine a
// flow's jobs run on is the Caller's choice, the same for every job of the
// flow, and GitHub's own when nothing is chosen.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";

const ROOT = join(import.meta.dirname, "..");
const read = (path) => readFileSync(join(ROOT, path), "utf8");

const FLOWS = {
  "agent-command": null,
  "agent-implement": "plan-implement-review-caller.yml",
  "agent-plan": "plan-implement-review-caller.yml",
  "agent-resolve-conflicts": "resolve-conflicts-caller.yml",
  "agent-review": "plan-implement-review-caller.yml",
  "agent-review-response": "review-response-caller.yml",
  "comment-audit": "comment-audit-caller.yml",
  "security-audit": "security-audit-caller.yml",
};
const RUNS_ON =
  "${{ startsWith(inputs.runner, '[') && fromJSON(inputs.runner) || inputs.runner || 'ubuntu-latest' }}";

describe("the runner input", () => {
  // A Deep scan attacks a running target, so its machine is thrown away afterwards.
  it("deep-scan: has none, and stays on GitHub's own machine", () => {
    const { on, jobs } = parseYamlSubset(read(".github/workflows/deep-scan-reusable.yml"));
    assert.equal(on.workflow_call.inputs.runner, undefined);
    for (const job of Object.values(jobs)) assert.equal(job["runs-on"], "ubuntu-latest");
  });

  for (const [flow, example] of Object.entries(FLOWS)) {
    const file = `.github/workflows/${flow}-reusable.yml`;

    it(`${flow}: is optional and empty by default`, () => {
      const { runner } = parseYamlSubset(read(file)).on.workflow_call.inputs;
      assert.equal(runner?.type, "string");
      assert.equal(runner.required, "false");
      assert.equal(runner.default, "");
    });

    it(`${flow}: chooses the machine of every job`, () => {
      const jobs = Object.entries(parseYamlSubset(read(file)).jobs);
      assert.ok(jobs.length > 0);
      for (const [id, job] of jobs) assert.equal(job["runs-on"], RUNS_ON, id);
    });

    if (example !== null) {
      it(`${flow}: its example Caller shows the input, commented out`, () => {
        const text = read(`examples/${example}`);
        const from = text.indexOf(`/${flow}-reusable.yml@`);
        assert.ok(from > 0);
        const job = text.slice(from, text.indexOf("\n    secrets:", from) + 1 || undefined);
        assert.match(job, /^ {6}# runner: '\["self-hosted", "linux", "x64"\]'$/m);
      });
    }
  }
});
