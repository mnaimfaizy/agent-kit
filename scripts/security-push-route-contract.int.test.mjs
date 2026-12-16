// The same-repository rule is written twice: in shell, where the audit job
// refuses a Fix pass it cannot push (security-audit-reusable.yml), and in
// security-push.mjs's route(), where the push job decides to push. One that
// drifts from the other either fails an audit that would only suggest, or
// pushes with no token checked for. This holds them to the same answer.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { route } from "../.github/agent-runtime/security-push.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW = readFileSync(join(ROOT, ".github/workflows/security-audit-reusable.yml"), "utf8");
const tmp = mkdtempSync(join(tmpdir(), "route-contract-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** The shell lines from reading the pull request's head repository to the refusal's `fi`. */
function shellRule() {
  const lines = WORKFLOW.split("\n");
  const start = lines.findIndex((line) => line.trim().startsWith('head_repo="$(gh api'));
  assert.ok(start >= 0, "the workflow no longer reads the head repository");
  const end = lines.findIndex((line, at) => at > start && line.trim() === "fi");
  assert.ok(end > start, "the same-repository rule has no end");
  return lines
    .slice(start, end + 1)
    .map((line) => line.trim())
    .join("\n");
}

function refuses({ head, repository, hasToken }) {
  const bin = join(tmp, "bin");
  const stub = join(bin, "gh");
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' "$HEAD_FULL_NAME"\n`);
  chmodSync(stub, 0o755);
  const run = spawnSync("bash", ["-c", shellRule()], {
    encoding: "utf8",
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_REPOSITORY: repository,
      PR_NUMBER: "1",
      HAS_FIX_TOKEN: String(hasToken),
      HEAD_FULL_NAME: head,
    },
  });
  assert.ok([0, 1].includes(run.status), run.stderr);
  return run.status === 1;
}

const REPOSITORY = "Acme/Widgets";
const CASES = [
  ["the same name", "Acme/Widgets"],
  ["the same name in another case", "acme/WIDGETS"],
  ["a fork", "mallory/Widgets"],
  ["a fork named like the repository", "Acme/Widgets-fork"],
  ["a deleted fork", ""],
];

describe("the same-repository rule", () => {
  for (const [name, head] of CASES) {
    it(`gives the shell check and route() one answer for ${name}`, () => {
      const pushes =
        route({
          pull: {
            state: "open",
            head: { sha: "a".repeat(40), ref: "topic", repo: head ? { full_name: head } : null },
            base: { repo: { default_branch: "main" } },
          },
          repository: REPOSITORY,
          head: "a".repeat(40),
          result: "fixed",
          trustedBranch: "main",
        }) === "push";
      assert.equal(refuses({ head, repository: REPOSITORY, hasToken: false }), pushes);
      assert.equal(refuses({ head, repository: REPOSITORY, hasToken: true }), false);
    });
  }
});
