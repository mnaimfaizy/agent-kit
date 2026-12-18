// The normal implement path's trusted publish checks every commit of the
// bundle against the plan's Allowed paths before it pushes: an out-of-scope
// intermediate commit fails even when a later commit reverts it, and a
// forbidden file fails whatever a wildcard covers. Real git bundles against a
// local origin.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { IDENTITY } from "../cli/src/stage/implement.mjs";

const SCRIPT = fileURLToPath(
  new URL("../.github/agent-runtime/implement-publish.mjs", import.meta.url),
);
const tmp = mkdtempSync(join(tmpdir(), "agent-kit-plan-scope-publish-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const folder = () => {
  const dir = join(tmp, `d${n++}`);
  mkdirSync(dir);
  return dir;
};
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: IDENTITY.name,
  GIT_AUTHOR_EMAIL: IDENTITY.email,
  GIT_COMMITTER_NAME: IDENTITY.name,
  GIT_COMMITTER_EMAIL: IDENTITY.email,
};
const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, "-c", "core.autocrlf=false", ...args], {
    encoding: "utf8",
    env: ENV,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const write = (dir, path, text) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const commit = (dir) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "feat: change");
};

/** `steps` are functions that change the agent's clone, one commit each. */
function publish(steps, allowed) {
  const origin = folder();
  git(origin, "init", "-q", "--bare", "-b", "main");
  const seed = folder();
  git(seed, "init", "-q", "-b", "main");
  write(seed, "src/app.js", "app\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "init");
  git(seed, "push", "-q", origin, "main");
  const base = git(seed, "rev-parse", "HEAD");
  const trusted = folder();
  git(trusted, "clone", "-q", origin, ".");
  for (const step of steps) {
    step(seed);
    commit(seed);
  }
  const bundle = join(folder(), "branch.bundle");
  git(seed, "bundle", "create", "-q", bundle, `^${base}`, "HEAD");
  const out = folder();
  const result = join(out, "implement.json");
  writeFileSync(result, JSON.stringify({ title: "Add it", body: "It adds it." }));
  const paths = join(out, "allowed.txt");
  writeFileSync(paths, allowed.map((p) => `${p}\n`).join(""));
  const outputFile = join(out, "output");
  writeFileSync(outputFile, "");
  const r = spawnSync(
    process.execPath,
    [
      SCRIPT,
      "push",
      "--bundle",
      bundle,
      "--result",
      result,
      "--base-sha",
      base,
      "--branch",
      "claude/issue-7-20261201-0000",
      "--base-branch",
      "main",
      "--allowed-paths",
      paths,
    ],
    { cwd: trusted, encoding: "utf8", env: { ...ENV, GH_TOKEN: "", GITHUB_OUTPUT: outputFile } },
  );
  const pushed = git(origin, "for-each-ref", "--format=%(refname:short)", "refs/heads");
  return { code: r.status, text: `${r.stdout}${r.stderr}`, pushed };
}

const add = (path) => (dir) => write(dir, path, "x\n");
const remove = (path) => (dir) => rmSync(join(dir, path));

test("commits inside the plan's Allowed paths are pushed", () => {
  const r = publish([add("src/a.js"), add("src/b.js")], ["src/**"]);
  assert.equal(r.code, 0, r.text);
  assert.match(r.pushed, /claude\/issue-7/);
});

test("an out-of-scope intermediate commit a later commit reverts is refused, and nothing is pushed", () => {
  const r = publish(
    [add("src/a.js"), add("elsewhere/leak.txt"), remove("elsewhere/leak.txt")],
    ["src/**"],
  );
  assert.equal(r.code, 1);
  assert.match(r.text, /outside the plan's Allowed paths/);
  assert.doesNotMatch(r.pushed, /claude\/issue-7/);
});

test("a nested forbidden file under a wildcard Allowed path is refused", () => {
  const r = publish([add("docs/ok.md"), add("docs/deep/.env.local")], ["docs/**"]);
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.pushed, /claude\/issue-7/);
});

test("a plan with no Allowed paths is refused", () => {
  const r = publish([add("src/a.js")], []);
  assert.equal(r.code, 1);
  assert.match(r.text, /no Allowed paths/);
});
