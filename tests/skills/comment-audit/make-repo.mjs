import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "node:test";
import { fileURLToPath } from "node:url";

const SKILL = fileURLToPath(new URL("../../../skills/comment-audit/", import.meta.url));

const made = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A throwaway repository, with `files` added to its index. */
export function makeRepo(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "comment-audit-"));
  made.push(dir);
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
    git("add", "--", path);
  };
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Test Person");
  git("config", "core.autocrlf", "false");
  for (const [path, text] of Object.entries(files)) write(path, text);
  const run = (script, ...args) => {
    const done = spawnSync(process.execPath, [join(SKILL, script), ...args, "--repo", dir], {
      encoding: "utf8",
    });
    return { code: done.status, output: done.stdout + done.stderr };
  };
  const read = (path) => readFileSync(join(dir, path), "utf8");
  return { dir, git, write, read, run };
}
