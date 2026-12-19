import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { planCorrective } from "../cli/src/ci-recovery/corrective.mjs";
import { resolveRecoveryPolicy } from "../cli/src/ci-recovery/policy.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const SOURCE = "cli/src/ci-recovery/corrective.mjs";

test("the fixture policy, a scope and a reproduction give a draft; without the scope, a suggestion", () => {
  const policy = resolveRecoveryPolicy({
    base: read("scripts/fixtures/ci-recovery/corrective/policy.yml"),
    repo: { defaultBranch: "main", branches: ["main"] },
    env: { AGENT_KIT_CI_RECOVERY_ENABLED: "true" },
  });
  const tip = "a".repeat(40);
  const base = {
    policy,
    workflow: "CI",
    incident: { id: "main|CI|unit|sig", branch: "main", status: "open" },
    live: { tip, correctiveCommits: null },
    evidence: { tip, reproduced: true },
  };
  const scope = { source: "trusted-policy", paths: ["cli/src/a.mjs"] };
  assert.equal(planCorrective({ ...base, scope }).action, "open-draft");
  assert.equal(planCorrective(base).action, "suggest");
});

test("no module here writes, spawns or reaches the network: every effect is an injected step", () => {
  assert.doesNotMatch(
    read(SOURCE),
    /node:(child_process|fs|net|http|https)|\bfetch\(|\bgh\b|\bspawn|\bexec/,
  );
});

test("the route never approves, marks ready or merges, and names no closing keyword", () => {
  const source = read(SOURCE);
  assert.doesNotMatch(source, /steps\.(approve|markReady|ready|merge)/i);
  assert.doesNotMatch(source, /`(Closes|Fixes|Resolves) #/i);
});

test("nothing calls the corrective route yet, so an installation behaves as it did", () => {
  const files = execFileSync("git", ["ls-files", "cli", ".github", "skills", "action.yml"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter((f) => f && f !== SOURCE && /\.(mjs|js|yml|yaml|json)$/.test(f));
  const callers = files.filter((f) =>
    /ci-recovery\/corrective|planCorrective|runCorrective/.test(read(f)),
  );
  assert.deepEqual(callers, []);
});
