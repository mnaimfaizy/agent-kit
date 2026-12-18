// The trusted check reads a build bundle as git objects. A path an intermediate
// commit touched is changed even when the next commit reverts it, so the
// bundle's changed paths hold it and the Allowed paths check refuses it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { checkAllowedPaths } from "../cli/src/factory/checks/allowed-paths.mjs";
import { IDENTITY } from "../cli/src/stage/implement.mjs";
import { bundleChangedPaths } from "../cli/src/factory/build/command.mjs";

const sh = (cwd, args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

function build(steps) {
  const dir = mkdtempSync(join(tmpdir(), "scope-"));
  sh(dir, ["init", "-q", "-b", "main"]);
  sh(dir, ["config", "user.name", IDENTITY.name]);
  sh(dir, ["config", "user.email", IDENTITY.email]);
  sh(dir, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(dir, "seed.txt"), "seed\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-q", "-m", "base"]);
  const base = sh(dir, ["rev-parse", "HEAD"]);
  sh(dir, ["checkout", "-q", "-b", "work"]);
  steps.forEach((step, i) => {
    step(dir);
    sh(dir, ["add", "-A"]);
    sh(dir, ["commit", "-q", "-m", `step ${i}`]);
  });
  const bundle = join(dir, "..", `${dir.split("/").pop()}.bundle`);
  sh(dir, ["bundle", "create", "-q", bundle, `^${base}`, "HEAD"]);
  const git = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  return { dir, base, bundle, git };
}

const write = (path, text) => (dir) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const remove = (path) => (dir) => rmSync(join(dir, path));

test("an out-of-scope intermediate commit is refused even when a later commit reverts it", () => {
  const b = build([
    write("src/ok.mjs", "1\n"),
    write("outside/leak.txt", "x\n"),
    remove("outside/leak.txt"),
  ]);
  const changed = bundleChangedPaths({
    git: b.git,
    bundle: b.bundle,
    baseSha: b.base,
    kind: "build",
  });
  assert.ok(changed.paths.includes("outside/leak.txt"));
  const verdict = checkAllowedPaths({ allowedPaths: ["src/**"], changedPaths: changed.paths });
  assert.deepEqual(verdict, { ok: false, outside: ["outside/leak.txt"] });
});

test("a nested env file under a wildcard Allowed path is refused", () => {
  const b = build([write("docs/note.md", "n\n"), write("docs/sub/.env.local", "K=1\n")]);
  const changed = bundleChangedPaths({
    git: b.git,
    bundle: b.bundle,
    baseSha: b.base,
    kind: "fix",
  });
  const verdict = checkAllowedPaths({ allowedPaths: ["docs/**"], changedPaths: changed.paths });
  assert.deepEqual(verdict, { ok: false, outside: ["docs/sub/.env.local"] });
});

test("commits inside the scope pass", () => {
  const b = build([write("src/a.mjs", "1\n"), write("src/b.mjs", "2\n")]);
  const changed = bundleChangedPaths({
    git: b.git,
    bundle: b.bundle,
    baseSha: b.base,
    kind: "build",
  });
  assert.deepEqual(checkAllowedPaths({ allowedPaths: ["src/**"], changedPaths: changed.paths }), {
    ok: true,
    outside: [],
  });
});
