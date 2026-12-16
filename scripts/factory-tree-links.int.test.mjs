// The Orchestrate engine reads Kit files from the default branch's head by
// path (`readTrusted`, `git show <commit>:<path>`). In Agent-kit's own
// repository those paths run through symlinks (ADR 0049): `.claude/skills` ->
// `../.agents/skills`, `.agents/skills/<name>` -> `../../skills/<name>`.
// resolveTreeLinks follows them inside the commit's tree, and nothing else.
// The links are written as git objects, so the test needs no symlink support.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { readHandIn, SKILL_FILES } from "../cli/src/deep-scan/agent.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { resolveTreeLinks } from "../cli/src/factory/run/tree-links.mjs";

const ID = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"];

let dir;
let commit;
const git = (args) => systemRunner("git", ["-C", dir, ...ID, ...args]);
const ok = (args) => {
  const r = git(args);
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

before(() => {
  dir = mkdtempSync(join(tmpdir(), "agent-kit-tree-links-"));
  ok(["init", "-q"]);
  const blob = (text) => {
    const file = join(dir, `.blob-${Math.random().toString(36).slice(2)}`);
    writeFileSync(file, text);
    const oid = ok(["hash-object", "-w", "--", file]);
    rmSync(file);
    return oid;
  };
  const add = (mode, oid, path) =>
    ok(["update-index", "--add", "--cacheinfo", `${mode},${oid},${path}`]);
  add("100644", blob("# code review\n"), "skills/code-review/SKILL.md");
  add("120000", blob("../../skills/code-review"), ".agents/skills/code-review");
  for (const name of SKILL_FILES) {
    add("100644", blob(`# ${name}\n`), `skills/security-audit/${name}`);
  }
  add("120000", blob("../../skills/security-audit"), ".agents/skills/security-audit");
  add("120000", blob("../.agents/skills"), ".claude/skills");
  add("120000", blob("../../../outside"), ".agents/skills/escape");
  add("120000", blob("/etc"), ".agents/skills/absolute");
  add("120000", blob("loop"), ".agents/skills/loop");
  commit = ok(["commit-tree", ok(["write-tree"]), "-m", "tree"]);
});
after(() => rmSync(dir, { recursive: true, force: true }));

describe("resolveTreeLinks", () => {
  it("follows .claude/skills and the per-skill link to the source in skills/", () => {
    assert.equal(
      resolveTreeLinks(git, commit, ".claude/skills/code-review/SKILL.md"),
      "skills/code-review/SKILL.md",
    );
    assert.equal(
      systemRunner("git", ["-C", dir, "show", `${commit}:skills/code-review/SKILL.md`]).stdout,
      "# code review\n",
    );
  });

  it("leaves a path with no link on it as it is", () => {
    assert.equal(
      resolveTreeLinks(git, commit, "skills/code-review/SKILL.md"),
      "skills/code-review/SKILL.md",
    );
  });

  it("reads by path from the repository root when run from a subdirectory", () => {
    mkdirSync(join(dir, "skills"), { recursive: true });
    const fromSub = (args) => systemRunner("git", ["-C", join(dir, "skills"), ...args]);
    assert.equal(
      resolveTreeLinks(fromSub, commit, ".claude/skills/code-review/SKILL.md"),
      "skills/code-review/SKILL.md",
    );
  });

  it("refuses a link out of the repository, an absolute one, a loop, and a missing path", () => {
    assert.equal(resolveTreeLinks(git, commit, ".claude/skills/escape/x"), null);
    assert.equal(resolveTreeLinks(git, commit, ".claude/skills/absolute/passwd"), null);
    assert.equal(resolveTreeLinks(git, commit, ".agents/skills/loop/x"), null);
    assert.equal(resolveTreeLinks(git, commit, ".claude/skills/nope/SKILL.md"), null);
  });
});

describe("deep-scan readHandIn", () => {
  it("reads the security-audit skill through the .claude/skills link", () => {
    const res = readHandIn({ runner: systemRunner, root: dir, ref: commit, branch: "main" });
    // The fixture has no Threat pack, so the read stops there, after the skill.
    const refused = res.refused ?? [];
    assert.ok(
      refused.every((line) => !line.includes("security-audit skill")),
      refused.join("\n"),
    );
    if (res.handIn) assert.equal(res.handIn.skill["DEEP.md"], "# DEEP.md\n");
  });
});
