// The gVisor step of every flow with a `runner` input, run with fake tools. On
// a self-hosted machine it only checks: installing gVisor replaces a system
// file and restarts Docker, under whatever else runs there.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";

const ROOT = join(import.meta.dirname, "..");
const STEP = "Install gVisor (pinned, checksum-verified)";
const FLOWS = {
  "agent-implement": ["launch", "verify"],
  "agent-plan": ["plan"],
  "agent-resolve-conflicts": ["launch"],
  "agent-review": ["review"],
  "agent-review-response": ["launch"],
  "security-audit": ["security_audit"],
};
const temps = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const steps = Object.entries(FLOWS).flatMap(([flow, ids]) => {
  const { jobs } = parseYamlSubset(
    readFileSync(join(ROOT, `.github/workflows/${flow}-reusable.yml`), "utf8"),
  );
  const found = Object.entries(jobs).flatMap(([id, job]) =>
    job.steps
      .filter((s) => s.name === STEP)
      .map((s) => ({ name: `${flow}, ${id}`, id, run: s.run })),
  );
  assert.deepEqual(
    found.map((s) => s.id),
    ids,
    flow,
  );
  return found;
});

/** Run a step with fake tools; `changes` names the ones that would change the machine. */
function runStep(run, { environment, runsc = true, runtimes = '{"runc":{},"runsc":{}}' }) {
  const dir = mkdtempSync(join(tmpdir(), "agent-kit-runner-"));
  temps.push(dir);
  const log = join(dir, "changes");
  const tool = (name, body) => {
    writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  tool("sudo", `echo "sudo $*" >> '${log}'; exit 1`);
  tool("curl", `echo "curl" >> '${log}'; exit 22`);
  tool(
    "docker",
    `[ "$1" = info ] || { echo "docker $*" >> '${log}'; exit 1; }\necho '${runtimes}'`,
  );
  if (runsc) tool("runsc", "echo 'runsc version release-20261102.0'");
  const result = spawnSync("bash", ["-c", run], {
    encoding: "utf8",
    env: { PATH: `${dir}:/usr/bin:/bin`, RUNNER_TEMP: dir, RUNNER_ENVIRONMENT: environment },
  });
  return {
    code: result.status,
    text: result.stdout + result.stderr,
    changes: existsSync(log) ? readFileSync(log, "utf8") : "",
  };
}

describe("the gVisor step", () => {
  for (const { name, run } of steps) {
    it(`${name}: uses the gVisor of a self-hosted machine as it is`, () => {
      const r = runStep(run, { environment: "self-hosted" });
      assert.equal(r.code, 0, r.text);
      assert.match(r.text, /release-20261102/);
      assert.equal(r.changes, "");
    });

    it(`${name}: stops on a self-hosted machine without it, and changes nothing`, () => {
      for (const missing of [{ runsc: false }, { runtimes: '{"runc":{}}' }]) {
        const r = runStep(run, { environment: "self-hosted", ...missing });
        assert.equal(r.code, 1, r.text);
        assert.match(r.text, /::error title=gVisor is not ready::/);
        assert.match(r.text, /docs\/adopt\.md#your-own-runner/);
        assert.equal(r.changes, "");
      }
    });

    it(`${name}: still installs it on a GitHub-hosted machine`, () => {
      const r = runStep(run, { environment: "github-hosted" });
      assert.notEqual(r.code, 0);
      assert.equal(r.changes, "curl\n");
    });
  }
});
