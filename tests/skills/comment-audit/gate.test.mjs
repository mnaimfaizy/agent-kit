// Contract for the gate: only added or changed lines count, and the exit code
// is 0 clean, 1 on a failing hit, 2 on a config problem.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { fingerprint } from "../../../skills/comment-audit/detect.mjs";

const GATE = fileURLToPath(new URL("../../../skills/comment-audit/gate.mjs", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./fixtures/header-with-issue.diff", import.meta.url));

const CONFIG = [
  "exclude:",
  "  - generated/**",
  "  - '**/*.min.js'",
  "ledger: kept.json",
  "rules:",
  "  references:",
  "    severity: fail",
  "  history:",
  "    severity: warn",
  "",
].join("\n");

const made = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeRepo(files = { "comment-audit.config.yml": CONFIG }) {
  const dir = mkdtempSync(join(tmpdir(), "comment-audit-"));
  made.push(dir);
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
    git("add", "--", path);
  };
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Test");
  git("config", "core.autocrlf", "false");
  git("config", "commit.gpgsign", "false");
  const commit = () => git("commit", "--quiet", "--allow-empty", "--no-verify", "-m", "x");
  for (const [path, text] of Object.entries(files)) write(path, text);
  commit();
  const gate = (...args) => {
    const run = spawnSync(process.execPath, [GATE, "--repo", dir, ...args], { encoding: "utf8" });
    return { code: run.status, output: run.stdout + run.stderr };
  };
  return { dir, git, write, commit, gate };
}

const OLD = "// Added for #1.\nexport const a = 1;\n";

describe("the staged diff", () => {
  it("fails on an added comment, and names the line and the rule", () => {
    const repo = makeRepo();
    repo.write("a.mjs", "export const a = 1;\n// See #7.\n");
    const { code, output } = repo.gate("--staged");
    assert.equal(code, 1, output);
    assert.match(output, /a\.mjs:2: fail \[references\]/);
    assert.match(output, new RegExp(fingerprint("See #7.")));
  });

  it("leaves existing comments alone", () => {
    const repo = makeRepo({ "comment-audit.config.yml": CONFIG, "a.mjs": OLD });
    repo.write("a.mjs", `${OLD}export const b = 2;\n`);
    assert.equal(repo.gate("--staged").code, 0);
    repo.write("a.mjs", OLD.replace("#1", "#2"));
    assert.equal(repo.gate("--staged").code, 1, "a changed comment line is checked");
  });

  it("does not count the lines of a renamed file", () => {
    const repo = makeRepo({ "comment-audit.config.yml": CONFIG, "a.mjs": OLD });
    repo.git("mv", "a.mjs", "b c.mjs");
    const { code, output } = repo.gate("--staged");
    assert.equal(code, 0, output);
  });

  it("reads the index, not the working tree", () => {
    const repo = makeRepo();
    repo.write("a.mjs", "x();\n");
    writeFileSync(join(repo.dir, "a.mjs"), "x();\n// See #7.\n");
    assert.equal(repo.gate("--staged").code, 0);
  });

  it("prints a warning and passes", () => {
    const repo = makeRepo();
    repo.write("a.py", "x = 1\n# We used to retry.\n");
    const { code, output } = repo.gate("--staged");
    assert.equal(code, 0, output);
    assert.match(output, /a\.py:2: warn \[history\]/);
  });

  it("skips excluded paths and unknown file types", () => {
    const repo = makeRepo();
    repo.write("generated/deep/a.mjs", "// #1\n");
    repo.write("vendor/lib.min.js", "// #1\n");
    repo.write("notes.md", "# #1\n");
    const { code, output } = repo.gate("--staged");
    assert.equal(code, 0, output);
  });

  it("skips a comment the ledger holds", () => {
    const repo = makeRepo();
    const entry = { path: "a.sh", fingerprint: fingerprint("Required by #9."), reason: "kept" };
    repo.write("kept.json", JSON.stringify({ entries: [entry] }));
    repo.write("a.sh", "set -e\n# Required by #9.\n");
    const { code, output } = repo.gate("--staged");
    assert.equal(code, 0, output);
  });

  it("checks a long change far into a long file", () => {
    const lines = (from, to) =>
      Array.from({ length: to - from + 1 }, (_, i) => `export const value${from + i} = ${i};\n`);
    const before = lines(1, 12).join("");
    const repo = makeRepo({ "comment-audit.config.yml": CONFIG, "a.mjs": before });
    repo.write("a.mjs", `${before}${lines(13, 24).join("")}// See #7.\n`);
    const { code, output } = repo.gate("--staged");
    assert.equal(code, 1, output);
    assert.match(output, /a\.mjs:25: fail \[references\]/);
  });

  it("fails when a new line makes an existing header too long", () => {
    const config = "rules:\n  header-length:\n    severity: fail\n    max_lines: 2\n";
    const repo = makeRepo({
      "comment-audit.config.yml": config,
      "a.mjs": "// One.\n// Two.\nx();\n",
    });
    repo.write("a.mjs", "// One.\n// Two.\n// Three.\nx();\n");
    const { code, output } = repo.gate("--staged");
    assert.equal(code, 1, output);
  });

  it("during a merge, does not count lines the other side brings", () => {
    const repo = makeRepo({ "comment-audit.config.yml": CONFIG, "a.mjs": "x();\n" });
    repo.git("switch", "--quiet", "-c", "other");
    repo.write("a.mjs", "// Theirs, #1.\nx();\n");
    repo.commit();
    repo.git("switch", "--quiet", "main");
    repo.write("b.mjs", "y();\n");
    repo.commit();
    repo.git("merge", "--no-commit", "--no-ff", "--quiet", "other");
    const clean = repo.gate("--staged");
    assert.equal(clean.code, 0, clean.output);
    repo.write("b.mjs", "y();\n// Mine, #2.\n");
    assert.equal(repo.gate("--staged").code, 1);
  });
});

describe("against a base", () => {
  it("fails on a diff that adds a header comment with an issue number", () => {
    const repo = makeRepo();
    repo.git("switch", "--quiet", "-c", "topic");
    repo.git("apply", "--index", FIXTURE);
    repo.commit();
    const { code, output } = repo.gate("--base", "main");
    assert.equal(code, 1, output);
    assert.match(output, /src\/retry\.mjs:1: fail \[references\] comment cites #123/);
  });

  it("compares with the merge base, so the base moving on does not count", () => {
    const repo = makeRepo({ "comment-audit.config.yml": CONFIG, "a.mjs": OLD });
    repo.git("switch", "--quiet", "-c", "topic");
    repo.write("b.mjs", "x();\n");
    repo.commit();
    repo.git("switch", "--quiet", "main");
    repo.write("a.mjs", "export const a = 1;\n");
    repo.commit();
    repo.git("switch", "--quiet", "topic");
    const { code, output } = repo.gate("--base", "main");
    assert.equal(code, 0, output);
  });

  it("reads the committed files, not the index", () => {
    const repo = makeRepo();
    repo.git("switch", "--quiet", "-c", "topic");
    repo.write("a.mjs", "x();\n// See #7.\n");
    repo.commit();
    repo.write("a.mjs", "x();\n");
    const { code, output } = repo.gate("--base", "main");
    assert.equal(code, 1, output);
  });

  it("exits 2 on a base that does not exist", () => {
    const { code, output } = makeRepo().gate("--base", "nowhere");
    assert.equal(code, 2, output);
  });
});

describe("the config", () => {
  it("flags nothing without a config file", () => {
    const repo = makeRepo({});
    repo.write("a.mjs", "// ---- previously #1 ----\nx();\n");
    const { code, output } = repo.gate("--staged");
    assert.equal(code, 0, output);
    assert.match(output, /no comment-audit config/);
  });

  it("exits 2 on a bad config and names the line", () => {
    const repo = makeRepo();
    repo.write("comment-audit.config.yml", "rules:\n  divider:\n    severity: loud\n");
    const { code, output } = repo.gate("--staged");
    assert.equal(code, 2, output);
    assert.match(output, /comment-audit\.config\.yml: line 3: `rules\.divider\.severity`/);
  });

  it("exits 2 on a bad ledger", () => {
    const repo = makeRepo();
    repo.write("kept.json", "{");
    assert.equal(repo.gate("--staged").code, 2);
  });

  it("exits 2 without being told what to compare", () => {
    const { code, output } = makeRepo().gate();
    assert.equal(code, 2, output);
    assert.match(output, /usage:/);
  });
});

describe("what git is set up to do", () => {
  it("ignores a setting that joins hunks across untouched lines", () => {
    const repo = makeRepo({ "comment-audit.config.yml": CONFIG, "a.mjs": `a();\n${OLD}` });
    repo.git("config", "diff.interHunkContext", "3");
    repo.write("a.mjs", `b();\n${OLD.replace("= 1", "= 2")}`);
    const { code, output } = repo.gate("--staged");
    assert.equal(code, 0, output);
  });

  it("checks a file git would call binary", () => {
    const repo = makeRepo();
    repo.write("a.js", 'const nul = "\0";\n// See #7.\n');
    assert.equal(repo.gate("--staged").code, 1);
  });

  it("checks the first commit of a repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "comment-audit-"));
    made.push(dir);
    execFileSync("git", ["-C", dir, "init", "--quiet"]);
    writeFileSync(join(dir, "comment-audit.config.yml"), CONFIG);
    writeFileSync(join(dir, "a.mjs"), "// See #7.\n");
    execFileSync("git", ["-C", dir, "add", "."], { stdio: "pipe" });
    const run = spawnSync(process.execPath, [GATE, "--repo", dir, "--staged"], {
      encoding: "utf8",
    });
    assert.equal(run.status, 1, run.stdout + run.stderr);
  });
});
