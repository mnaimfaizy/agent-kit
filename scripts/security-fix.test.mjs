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
function patched(
  files,
  { message = FIX_COMMIT_MESSAGE, author = FIX_IDENTITY, prepare, base } = {},
) {
  const dir = mkdtempSync(join(tmp, "repo-"));
  git(dir, ["init", "-q", "-b", "main"]);
  write(dir, { "src/app.js": "app\n", [LEDGER]: "ledger\n", [THREAT_MODEL]: "model\n" });
  base?.(dir);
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
    ["no header count", one.replace("- **Finding count:** 2\n", "")],
    ["an empty header count", one.replace("count:** 2", "count:**")],
    ...["### F1: x", "#### F1 — x", "### F1 – x", "### Finding 1"].map((heading) => [
      `a finding under "${heading}", which it does not read as one`,
      fixture("no-findings").replace(
        "None.\n",
        `${heading}\n\n- **Severity:** High\n- **Introduced:** yes\n`,
      ),
    ]),
    [
      "a severity under no finding it reads",
      fixture("no-findings").replace("None.\n", "### F1: x\n\n- **Severity:** High\n"),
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

  const linked = (link, target) => (dir) => {
    mkdirSync(dirname(join(dir, link)), { recursive: true });
    symlinkSync(target, join(dir, link));
  };

  for (const [why, path, power, base] of [
    [
      "behind the skill's link",
      "vendor/audit/SKILL.md",
      ".agents/skills/security-audit",
      linked(".agents/skills/security-audit", "../../vendor/audit"),
    ],
    [
      "behind a linked parent folder",
      "vendor/security-audit/SKILL.md",
      ".agents/skills/security-audit",
      linked(".agents/skills", "../vendor"),
    ],
    [
      "in the skill's folder under skills/, link or no link",
      "skills/security-audit/report-format.md",
      ".claude/skills/security-audit",
    ],
  ]) {
    it(`is suggest when the patch touches the audit skill ${why}`, () => {
      const patch = patched({ ...ORDINARY, [path]: "changed\n" }, { base });
      assert.equal(verdict(fixture("introduced-only"), patch, { power: [power] }), "suggest");
    });
  }

  it("refuses a patch to the ledger by the name a link gives it", () => {
    const patch = patched(
      { "records/ledger.md": "emptied\n" },
      { base: linked("security/linked-ledger.md", "../records/ledger.md") },
    );
    const ledger = "security/linked-ledger.md";
    assert.equal(verdict(fixture("introduced-only"), patch, { ledger }), "held");
  });

  it("hands on a bundle of the checked commit and nothing else the agent put in it", () => {
    const { cwd, head, bundle } = patched(ORDINARY);
    git(cwd, ["fetch", "-q", bundle, "+HEAD:refs/heads/fix"]);
    writeFileSync(join(cwd, "extra.txt"), "FINDING-TEXT-MARKER\n");
    git(cwd, ["add", "extra.txt"]);
    git(cwd, ["commit", "-qm", "FINDING-TITLE-MARKER"], identity(FIX_IDENTITY));
    const extra = git(cwd, ["rev-parse", "HEAD"]);
    git(cwd, ["branch", "FINDING-REF-MARKER"]);
    git(cwd, ["reset", "-q", "--hard", head]);
    git(cwd, ["symbolic-ref", "HEAD", "refs/heads/fix"]);
    git(cwd, ["bundle", "create", "-q", bundle, `^${head}`, "HEAD", "FINDING-REF-MARKER"]);
    git(cwd, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    const tip = git(cwd, ["rev-parse", "fix"]);

    assert.equal(verdict(fixture("introduced-only"), { cwd, head, bundle }), "fixed");

    const header = readFileSync(bundle).toString("latin1").split("\n\n")[0];
    assert.equal(header, `# v2 git bundle\n-${head}\n${tip} HEAD`);
    const clone = mkdtempSync(join(tmp, "clone-"));
    git(clone, ["init", "-q", "--bare"]);
    git(clone, ["fetch", "-q", cwd, head]);
    git(clone, ["fetch", "-q", bundle, "HEAD"]);
    assert.equal(git(clone, ["rev-parse", "FETCH_HEAD"]), tip);
    assert.throws(() => git(clone, ["cat-file", "-e", extra]));
  });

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
