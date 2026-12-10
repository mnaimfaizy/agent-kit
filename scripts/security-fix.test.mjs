// Contract for the trusted verdict of a `pr` security audit (ADR 0055):
// .github/agent-runtime/security-fix.mjs reads which findings the pull request
// Introduced, checks the Fix pass's patch as git objects and says one word,
// clean, held, fixed or suggest. Anything it cannot place is held. Nothing of
// a finding reaches its output.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  auditResult,
  FIX_COMMIT_MESSAGE,
  FIX_IDENTITY,
  placeFindings,
} from "../.github/agent-runtime/security-fix.mjs";
import * as stage from "../cli/src/stage/audit.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, ".github/agent-runtime/security-fix.mjs");
const fixture = (name) =>
  readFileSync(join(ROOT, "scripts/fixtures/security-fix", `${name}.md`), "utf8");

const LEDGER = "security/findings-ledger.md";
const THREAT_MODEL = "security/threat-model.md";

const tmp = mkdtempSync(join(tmpdir(), "security-fix-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const git = (cwd, args, env = {}) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...env } }).trim();

const identity = ({ name, email }) => ({
  GIT_AUTHOR_NAME: name,
  GIT_AUTHOR_EMAIL: email,
  GIT_COMMITTER_NAME: name,
  GIT_COMMITTER_EMAIL: email,
});

function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** A repository at the pull request's head, and a bundle of one commit changing `files` on it. */
function patched(files, { message = FIX_COMMIT_MESSAGE, author = FIX_IDENTITY, prepare } = {}) {
  const dir = mkdtempSync(join(tmp, "repo-"));
  git(dir, ["init", "-q", "-b", "main"]);
  write(dir, { "src/app.js": "app\n", [LEDGER]: "ledger\n", [THREAT_MODEL]: "model\n" });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "head"], identity(FIX_IDENTITY));
  const head = git(dir, ["rev-parse", "HEAD"]);
  write(dir, files);
  prepare?.(dir);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", message, "--allow-empty"], identity(author));
  const bundle = join(dir, "..", `${head}-${Math.random().toString(16).slice(2)}.bundle`);
  git(dir, ["bundle", "create", "-q", bundle, `^${head}`, "HEAD"]);
  git(dir, ["reset", "-q", "--hard", head]);
  return { cwd: dir, head, bundle };
}

const verdict = (report, patch = {}, more = {}) =>
  auditResult({ report, ledger: LEDGER, threatModel: THREAT_MODEL, ...patch, ...more });

const ORDINARY = { "src/app.js": "fixed\n" };

describe("the placement of a pr audit's findings", () => {
  for (const [name, placed] of [
    ["no-findings", "clean"],
    ["pre-existing-only", "clean"],
    ["introduced-only", "fix"],
    ["mixed", "fix"],
    ["unsure", "held"],
    ["unmarked", "held"],
  ]) {
    it(`reads ${name} as ${placed}, in the trusted script and the Launcher alike`, () => {
      assert.equal(placeFindings(fixture(name)), placed);
      assert.equal(stage.placeFindings(fixture(name)), placed);
    });
  }

  const one = fixture("pre-existing-only");
  for (const [why, report] of [
    ["a header count that is not the headings'", one.replace("count:** 2", "count:** 3")],
    ["a header count that is not a number", one.replace("count:** 2", "count:** two")],
    [
      "two Introduced lines on one finding",
      one.replace("- **Introduced:** no", "- **Introduced:** no\n- **Introduced:** yes"),
    ],
    [
      "a value outside the three",
      one.replace("- **Introduced:** no", "- **Introduced:** no, probably"),
    ],
  ]) {
    it(`holds on ${why}`, () => {
      assert.equal(placeFindings(report), "held");
      assert.equal(stage.placeFindings(report), "held");
    });
  }
});

describe("the audit's result", () => {
  it("is clean for no findings, and for Pre-existing findings alone", () => {
    assert.equal(verdict(fixture("no-findings")), "clean");
    assert.equal(verdict(fixture("pre-existing-only")), "clean");
  });

  it("is fixed for Introduced findings with a patch on ordinary paths", () => {
    assert.equal(verdict(fixture("introduced-only"), patched(ORDINARY)), "fixed");
    assert.equal(verdict(fixture("mixed"), patched(ORDINARY)), "fixed");
  });

  it("holds an unplaced finding, patch or not", () => {
    assert.equal(verdict(fixture("unsure"), patched(ORDINARY)), "held");
  });

  it("holds Introduced findings with no patch", () => {
    const { cwd, head } = patched(ORDINARY);
    assert.equal(verdict(fixture("introduced-only"), { cwd, head }), "held");
    assert.equal(
      verdict(fixture("introduced-only"), { cwd, head, bundle: join(cwd, "absent") }),
      "held",
    );
  });

  for (const path of [
    ".github/workflows/ci.yml",
    ".github/actions/setup/action.yml",
    ".github/agent-runtime/hook.mjs",
    ".github/security-audit/prompt.md",
    "CLAUDE.md",
    "docs/AGENTS.md",
    ".claude/settings.json",
    "GEMINI.md",
    "packages/x/.codex/config.toml",
    "opencode.json",
    ".cursorrules",
    THREAT_MODEL,
    "skills/security-audit/SKILL.md",
  ]) {
    it(`is suggest when the patch touches ${path}`, () => {
      const patch = patched({ ...ORDINARY, [path]: "changed\n" });
      const power = ["skills/security-audit"];
      assert.equal(verdict(fixture("introduced-only"), patch, { power }), "suggest");
    });
  }

  for (const [why, files, opts] of [
    ["touches the findings ledger", { [LEDGER]: "emptied\n" }],
    ["touches the ledger in other letter case", { "Security/Findings-Ledger.md": "x\n" }],
    [
      "adds a symbolic link",
      {},
      { prepare: (dir) => symlinkSync("/etc/passwd", join(dir, "link")) },
    ],
    ["adds a path unsafe to check out", { "a:b.txt": "x\n" }],
    ["changes nothing", {}],
    ["carries another commit message", ORDINARY, { message: "fix: FINDING-TEXT-MARKER" }],
    ["carries another author", ORDINARY, { author: { name: "x", email: "x@example.com" } }],
  ]) {
    it(`refuses a patch that ${why}: held`, () => {
      const patch = patched({ ...(why.startsWith("touches") ? ORDINARY : {}), ...files }, opts);
      assert.equal(verdict(fixture("introduced-only"), patch), "held");
    });
  }

  it("holds a patch that is more than one commit on the head", () => {
    const { cwd, head } = patched(ORDINARY);
    for (const text of ["one\n", "two\n"]) {
      write(cwd, { "src/app.js": text });
      git(cwd, ["add", "-A"]);
      git(cwd, ["commit", "-qm", FIX_COMMIT_MESSAGE], identity(FIX_IDENTITY));
    }
    const bundle = join(tmp, "two.bundle");
    git(cwd, ["bundle", "create", "-q", bundle, `^${head}`, "HEAD"]);
    assert.equal(verdict(fixture("introduced-only"), { cwd, head, bundle }), "held");
  });
});

describe("the script, as the trusted step runs it", () => {
  function run(report, patch) {
    const out = join(mkdtempSync(join(tmp, "out-")), "output");
    writeFileSync(out, "");
    const file = `${out}.report.md`;
    writeFileSync(file, report);
    const r = spawnSync(
      process.execPath,
      [
        SCRIPT,
        `--report=${file}`,
        `--bundle=${patch.bundle}`,
        `--head=${patch.head}`,
        `--ledger=${LEDGER}`,
        `--threat-model=./${THREAT_MODEL}`,
      ],
      { cwd: patch.cwd, encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: out } },
    );
    return { ...r, output: readFileSync(out, "utf8") };
  }

  it("writes the one word to GITHUB_OUTPUT and prints nothing", () => {
    const r = run(fixture("introduced-only"), patched(ORDINARY));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.output, "result=fixed\n");
    assert.equal(r.stdout + r.stderr, "");
  });

  it("reads ./ paths as the repository's", () => {
    const r = run(fixture("introduced-only"), patched({ [THREAT_MODEL]: "x\n" }));
    assert.equal(r.output, "result=suggest\n");
  });

  it("says held, and nothing else, when it cannot judge", () => {
    const patch = patched(ORDINARY);
    writeFileSync(patch.bundle, "# v2 git bundle\nFINDING-TEXT-MARKER\n");
    const r = run(fixture("introduced-only"), patch);
    assert.equal(r.status, 0);
    assert.equal(r.output, "result=held\n");
    assert.equal(r.stdout + r.stderr, "");
  });
});
