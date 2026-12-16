// Prettier does not read .git/info/exclude. Claude Code's sandbox follows the
// checkout's .claude/skills symlink, places those files for real, and hides
// them only there; the resolver may not edit them. The other built-in harnesses
// add no such files. A check of the copy must still pass.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { runnerFor } from "../cli/src/exec.mjs";
import { ADAPTERS } from "../cli/src/harness/adapters.mjs";
import { seedPack } from "../cli/src/stage/workspace.mjs";

const ROOT = join(import.meta.dirname, "..");
const PRETTIER = join(ROOT, "node_modules/prettier/bin/prettier.cjs");
/** The two copies that fail a check when only the tracked originals are ignored. */
const DIRTY = [
  ".claude/skills/explainer/examples/system-stage.html",
  ".claude/skills/orchestrate/pages/theme.css",
];

const commit = execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const runner = runnerFor("deep-scan");

/** `prettier --check .` in `cwd`. Empty when it passes; the report when it does not. */
function prettierCheck(cwd) {
  try {
    execFileSync(process.execPath, [PRETTIER, "--check", "--log-level", "warn", "."], {
      cwd,
      encoding: "utf8",
      // Keep the failing check's report in the return value. Otherwise it is
      // also printed, and a passing run's log shows that failure.
      stdio: ["pipe", "pipe", "pipe"],
    });
    return "";
  } catch (error) {
    return `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }
}

/** A checkout of `paths` as real files, with this repo's Prettier config and `ignore`. */
function materialize(paths, ignore) {
  const dir = mkdtempSync(join(tmpdir(), "prettier-sandbox-"));
  writeFileSync(join(dir, ".prettierignore"), ignore);
  cpSync(join(ROOT, ".prettierrc.json"), join(dir, ".prettierrc.json"));
  for (const path of paths) {
    const dest = join(dir, path);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(ROOT, path), dest);
  }
  return dir;
}

describe("prettier and the files a sandbox adds", () => {
  for (const [name, adapter] of Object.entries(ADAPTERS)) {
    it(`${name}: files the copy adds are ignored or already formatted`, async () => {
      const { checkoutConfig, instructionFiles } = adapter();
      const { added } = await seedPack({
        runner,
        root: ROOT,
        commit,
        trusted: commit,
        checkoutConfig,
        instructionFiles,
      });
      if (name !== "claude-code") {
        assert.deepEqual(added, [], `${name} adds files a formatter would see`);
        return;
      }
      assert.ok(added.length > 0);
      assert.ok(added.every((path) => path.startsWith(".claude/skills/")));
      for (const path of DIRTY) assert.ok(added.includes(path), path);

      const ignore = readFileSync(join(ROOT, ".prettierignore"), "utf8");
      const dir = materialize(added, ignore);
      try {
        assert.equal(prettierCheck(dir), "", "the injected copies fail prettier --check");
        const stripped = ignore
          .split("\n")
          .filter((line) => !line.includes(".claude/skills"))
          .join("\n");
        writeFileSync(join(dir, ".prettierignore"), stripped);
        const failed = prettierCheck(dir);
        for (const path of DIRTY) assert.match(failed, new RegExp(path.replaceAll(".", "\\.")));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it("still checks the tracked skill originals", async () => {
    const prettier = await import("prettier");
    const info = (path) => prettier.getFileInfo(path, { ignorePath: ".prettierignore" });
    for (const path of ["skills/explainer/SKILL.md", ".agents/skills/commit-change/SKILL.md"]) {
      assert.equal((await info(path)).ignored, false, path);
    }
    for (const path of [
      "skills/explainer/examples/system-stage.html",
      "skills/orchestrate/pages/theme.css",
    ]) {
      assert.equal((await info(path)).ignored, true, path);
    }
  });
});
