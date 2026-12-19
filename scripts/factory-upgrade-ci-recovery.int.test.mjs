// A pinned Consumer, with and without the Factory, upgraded and rolled back with a customised CI
// recovery policy: every file of theirs stays byte for byte, no permission or budget rises, and nothing
// is turned on. git runs for real against local repositories; no `gh` call is made.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { main } from "../cli/src/cli.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { ALLOWED_SHAPE } from "../cli/src/kit-owned-paths.mjs";
import { openKitRepo } from "../cli/src/kit-tag.mjs";
import {
  parsePolicy,
  CI_RECOVERY_POLICY_PATH,
  renderPreset,
  resolveRecoveryPolicy,
} from "../cli/src/ci-recovery/policy.mjs";
import {
  callerText,
  git,
  makeConsumer,
  makeKit,
  OLD_TAG,
  TAG,
} from "./fixtures/doctor/factory-harness.mjs";

let tmp;
let kitUrl;
const openRepo = (opts) => openKitRepo({ ...opts, remoteUrl: kitUrl });
const LISTS_POLICY_TAG = "v1.0.0-beta.17";

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-upgrade-ci-recovery-"));
  kitUrl = makeKit(tmp);
  const kit = join(tmp, "kit");
  writeFileSync(
    join(kit, "kit-owned-paths.txt"),
    `.github/agent-factory/\n${CI_RECOVERY_POLICY_PATH}\n`,
  );
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "lists the policy");
  git(kit, "tag", "-a", LISTS_POLICY_TAG, "-m", LISTS_POLICY_TAG);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

// A policy the Consumer edited: another workflow, a narrower repair, an excluded job and more evidence.
const POLICY = `${renderPreset("supervised", { workflows: ["CI", "Release"], defaultBranch: "main" })}jobs:
  - name: "publish"
    recover: false
restrictions:
  protected_paths:
    - "migrations/**"
  max_files: 2
  max_lines: 40
`;
const FACTORY_CONFIG = `${JSON.stringify(
  {
    plan_approval: "none",
    ci_repair: { enabled: true, rounds_per_attempt: 1, rounds_per_task: 1 },
    budget: { daily_tokens: 9000000 },
  },
  null,
  2,
)}\n`;
const MINE = {
  [CI_RECOVERY_POLICY_PATH]: POLICY,
  "src/app.mjs": "export const mine = 1;\n",
  ".github/workflows/ci.yml":
    "name: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: true\n",
};
const AUDIT = (tag) =>
  `name: Security audit\non: pull_request\npermissions:\n  contents: read\njobs:\n  audit:\n    uses: mnaimfaizy/agent-kit/.github/workflows/security-audit-reusable.yml@${tag}\n`;

const read = (dir, p) => readFileSync(join(dir, p), "utf8");
const pins = (text) =>
  text
    .replaceAll(/(@mnaimfaizy\/agent-kit)@[0-9][0-9A-Za-z.+-]*/g, "$1@PIN")
    .replaceAll(/(\.ya?ml)@v[0-9][^\s"'#]*/g, "$1@PIN");

async function upgrade(dir, args) {
  const out = [];
  const runner = (cmd, argv, opts) => {
    assert.notEqual(cmd, "gh", "upgrade writes local files only: it makes no gh call");
    return systemRunner(cmd, argv, opts);
  };
  const code = await main(["upgrade", ...args], {
    cwd: dir,
    stdout: (s) => out.push(s),
    stderr: (s) => out.push(s),
    runner,
    openRepo,
  });
  return { code, text: out.join("\n") };
}
const commit = (dir) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "upgrade");
};

const CONSUMERS = {
  "with the Factory": () =>
    makeConsumer(tmp, {
      tag: OLD_TAG,
      bundle: "// bundle v1\n",
      files: {
        ...MINE,
        ".github/factory/config.json": FACTORY_CONFIG,
        ".github/workflows/factory-ci-repair.yml": callerText("ci-repair", OLD_TAG),
      },
    }),
  "without the Factory": () =>
    makeConsumer(tmp, {
      tag: OLD_TAG,
      base: { ".github/workflows/security-audit.yml": AUDIT(OLD_TAG) },
      files: MINE,
    }),
};

for (const [name, make] of Object.entries(CONSUMERS)) {
  describe(`a pinned Consumer ${name}, with a customised CI recovery policy`, () => {
    const owned = (dir) =>
      Object.keys(MINE).concat(
        existsSync(join(dir, ".github/factory/config.json")) ? [".github/factory/config.json"] : [],
      );

    it("is upgraded and every file of theirs is byte for byte as it was", async () => {
      const dir = make();
      const before = Object.fromEntries(owned(dir).map((p) => [p, read(dir, p)]));
      const res = await upgrade(dir, ["--tag", TAG, "--yes"]);
      assert.equal(res.code, 0, res.text);
      for (const [path, text] of Object.entries(before)) assert.equal(read(dir, path), text, path);
      assert.equal(read(dir, CI_RECOVERY_POLICY_PATH), POLICY);
    });

    it("changes only the pins of a Caller: no permission, input or switch moves", async () => {
      const dir = make();
      const callers = git(dir, "ls-files", ".github/workflows")
        .split("\n")
        .filter((f) => /factory-|security-audit/.test(f));
      assert.ok(callers.length > 0);
      const before = Object.fromEntries(callers.map((p) => [p, read(dir, p)]));
      let moved = 0;
      await upgrade(dir, ["--tag", TAG, "--yes"]);
      for (const [path, text] of Object.entries(before)) {
        if (pins(text) !== text) {
          assert.notEqual(read(dir, path), text, `${path} should have moved to the new tag`);
          moved++;
        }
        assert.equal(pins(read(dir, path)), pins(text), path);
      }
      assert.ok(moved > 0);
    });

    it("resolves the same policy before and after, with the same limits and permissions", async () => {
      const dir = make();
      const repo = { defaultBranch: "main", branches: ["main"] };
      const env = { AGENT_KIT_CI_RECOVERY_ENABLED: "true" };
      const wasText = read(dir, CI_RECOVERY_POLICY_PATH);
      await upgrade(dir, ["--tag", TAG, "--yes"]);
      const was = resolveRecoveryPolicy({ base: wasText, repo, env });
      const now = resolveRecoveryPolicy({ base: read(dir, CI_RECOVERY_POLICY_PATH), repo, env });
      assert.equal(now.status, "valid");
      assert.deepEqual(now, was);
      assert.equal(now.policy.restrictions.maxFiles, 2);
      assert.equal(now.policy.restrictions.maxLines, 40);
      assert.deepEqual(now.policy.restrictions.protectedPaths, ["migrations/**"]);
      assert.equal(parsePolicy(read(dir, CI_RECOVERY_POLICY_PATH)).status, "valid");
    });

    it("writes no policy file, preset or switch for an installation that had none", async () => {
      const dir = makeConsumer(tmp, {
        tag: OLD_TAG,
        bundle: "// bundle v1\n",
        base:
          name === "with the Factory"
            ? undefined
            : { ".github/workflows/security-audit.yml": AUDIT(OLD_TAG) },
      });
      const res = await upgrade(dir, ["--tag", TAG, "--yes"]);
      assert.equal(res.code, 0, res.text);
      assert.equal(existsSync(join(dir, CI_RECOVERY_POLICY_PATH)), false);
      assert.equal(existsSync(join(dir, "examples/ci-recovery-presets")), false);
      assert.doesNotMatch(res.text.replaceAll(dir, ""), /ci-recovery|CI recovery|AGENT_KIT_CI_/);
    });

    it("goes back to the older tag and keeps what is theirs", async () => {
      const dir = make();
      const before = Object.fromEntries(owned(dir).map((p) => [p, read(dir, p)]));
      assert.equal((await upgrade(dir, ["--tag", TAG, "--yes"])).code, 0);
      commit(dir);
      const back = await upgrade(dir, ["--tag", OLD_TAG, "--yes"]);
      assert.equal(back.code, 0, back.text);
      for (const [path, text] of Object.entries(before)) assert.equal(read(dir, path), text, path);
      const callers = git(dir, "ls-files", ".github/workflows")
        .split("\n")
        .filter((f) => /security-audit|factory-plan/.test(f));
      for (const path of callers)
        assert.match(read(dir, path), new RegExp(OLD_TAG.replaceAll(".", "\\.")));
    });
  });
}

describe("a tag cannot take the Consumer's policy", () => {
  it("is refused when its manifest lists ci-recovery.config.yml, and the file stays", async () => {
    const dir = makeConsumer(tmp, { tag: OLD_TAG, bundle: "// bundle v1\n", files: MINE });
    const res = await upgrade(dir, ["--tag", LISTS_POLICY_TAG, "--yes", "--from", OLD_TAG]);
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /ci-recovery\.config\.yml/);
    assert.equal(read(dir, CI_RECOVERY_POLICY_PATH), POLICY);
  });

  it("is outside every shape a manifest may delete, the policy file and the presets included", () => {
    for (const path of [
      CI_RECOVERY_POLICY_PATH,
      "examples/ci-recovery-presets/",
      "ci-recovery.config.yml/",
    ]) {
      assert.equal(ALLOWED_SHAPE.test(path), false, path);
    }
  });
});
