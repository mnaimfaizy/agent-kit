import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dryRun } from "../cli/src/ci-recovery/discover-run.mjs";
import { simulate } from "../cli/src/ci-recovery/discover-simulate.mjs";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";
import { CI_RECOVERY_POLICY_PATH } from "../cli/src/ci-recovery/policy.mjs";

const FIXTURES = new URL("./fixtures/ci-recovery/discover/", import.meta.url);

function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else
        out[path.slice(root.length)] = createHash("sha256")
          .update(readFileSync(path))
          .digest("hex");
    }
  };
  walk(root);
  return out;
}

test("a dry run over a checkout changes no file, adds no policy and reaches no model", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ci-discover-"));
  const stub = await startStubModel();
  t.after(async () => {
    await stub.close();
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, ".github"));
  cpSync(new URL("workflows/", FIXTURES), join(root, ".github/workflows"), { recursive: true });
  const before = snapshot(root);

  const { discovery, proposal } = dryRun(root, { preset: "assisted" });
  const input = JSON.parse(readFileSync(new URL("runs.json", FIXTURES), "utf8"));
  const out = simulate({ ...input, policy: proposal.text, discovery });

  assert.deepEqual(snapshot(root), before);
  assert.equal(existsSync(join(root, CI_RECOVERY_POLICY_PATH)), false);
  assert.deepEqual(stub.requests, []);
  assert.equal(proposal.enabled, false);
  assert.equal(out.policyStatus, "valid");

  const [prFailure, fork, release] = out.runs;
  assert.equal(prFailure.checks[0].verdicts.suggest.allowed, true);
  assert.equal(prFailure.checks[0].verdicts["repair-code"].allowed, false);
  assert.deepEqual(fork.checks[0].verdicts.suggest.reasons, ["fork recovery is off"]);
  const [publish, build] = release.checks;
  assert.equal(publish.job, "publish");
  assert.equal(publish.verdicts.investigate.allowed, false);
  assert.equal(build.verdicts.investigate.allowed, true);
});

test("a checkout with no workflows proposes nothing", () => {
  const root = mkdtempSync(join(tmpdir(), "ci-discover-empty-"));
  try {
    const { proposal } = dryRun(root);
    assert.equal(proposal.text, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
