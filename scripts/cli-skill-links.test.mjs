// Contract for the Kit-owned skill links (ADR 0052): a Consumer's Portable
// skills live once in .agents/skills/, and a Harness with its own skill
// folder (Claude Code's .claude/skills/) gets one relative link per skill.
// Covers --skills-for parsing and defaults, link planning and writing, and
// doctor's link findings. The init and upgrade flows are covered in their
// own contracts.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { linkProblems } from "../cli/src/checks/kit-owned-trees.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { applyPlan, planLinks, Refusal } from "../cli/src/local-writes.mjs";
import {
  defaultSkillsFor,
  inspectLink,
  linkTarget,
  parseSkillsFor,
  pickedOnDisk,
  skillHarness,
  strayLinks,
  symlinkProblem,
} from "../cli/src/skill-links.mjs";

const CAN_LINK = symlinkProblem({ runner: systemRunner, root: process.cwd() }) === null;
const SKILLS = ["code-review", "qa-plan"];
const TARGET = "../../.agents/skills/code-review";

let tmp;
let n = 0;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-skill-links-"));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** A git repository with the canonical skills in .agents/skills/. */
function repo() {
  const dir = join(tmp, `r${++n}`);
  mkdirSync(dir);
  systemRunner("git", ["-C", dir, "init", "-q"]);
  for (const s of SKILLS) {
    mkdirSync(join(dir, ".agents/skills", s), { recursive: true });
    writeFileSync(join(dir, ".agents/skills", s, "SKILL.md"), `# ${s}\n`);
  }
  return dir;
}

const link = (dir, path, target) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  symlinkSync(
    process.platform === "win32" ? target.replace(/\//g, "\\") : target,
    join(dir, path),
    "dir",
  );
};

describe("--skills-for", () => {
  it("takes the npx skills ids, in a fixed order, and init's gemini name", () => {
    assert.deepEqual(parseSkillsFor("codex, claude-code,codex"), {
      value: ["claude-code", "codex"],
    });
    assert.equal(skillHarness("gemini"), "gemini-cli");
  });

  it("refuses an unknown or empty list", () => {
    assert.match(parseSkillsFor("claude-code,vim").error, /got "vim"/);
    assert.match(parseSkillsFor("").error, /--skills-for takes/);
  });

  it("defaults to the CI harness and every harness whose folder the repository has", () => {
    const dir = join(tmp, "defaults");
    mkdirSync(join(dir, ".cursor"), { recursive: true });
    assert.deepEqual(defaultSkillsFor({ root: dir, harness: "codex" }), ["codex", "cursor"]);
    mkdirSync(join(dir, ".claude"));
    assert.deepEqual(defaultSkillsFor({ root: dir, harness: "gemini" }), [
      "claude-code",
      "cursor",
      "gemini-cli",
    ]);
  });

  it("links from .claude/skills/<name> up two folders into .agents/skills/<name>", () => {
    assert.equal(linkTarget(".claude/skills", "code-review"), TARGET);
  });
});

describe("planning and writing the links", { skip: !CAN_LINK && "no symbolic links here" }, () => {
  it("writes one relative link per skill for Claude Code, and nothing for the others", () => {
    const dir = repo();
    const plan = planLinks({
      runner: systemRunner,
      root: dir,
      skills: SKILLS,
      skillsFor: ["claude-code"],
    });
    assert.deepEqual(
      plan.links.map((l) => l.path),
      [".claude/skills/code-review", ".claude/skills/qa-plan"],
    );
    applyPlan(dir, { writes: [], links: plan.links });
    assert.equal(readlinkSync(join(dir, ".claude/skills/code-review")).replace(/\\/g, "/"), TARGET);
    assert.equal(inspectLink(dir, ".claude/skills/code-review", TARGET).state, "ok");
    assert.deepEqual(pickedOnDisk(dir, SKILLS), ["claude-code"]);
    const none = planLinks({
      runner: systemRunner,
      root: repo(),
      skills: SKILLS,
      skillsFor: ["codex"],
    });
    assert.deepEqual(none.links, []);
  });

  it("leaves a right link alone, replaces a wrong one, and removes it when the harness is dropped", () => {
    const dir = repo();
    link(dir, ".claude/skills/code-review", TARGET);
    link(dir, ".claude/skills/qa-plan", "../../elsewhere");
    const plan = planLinks({
      runner: systemRunner,
      root: dir,
      skills: SKILLS,
      skillsFor: ["claude-code"],
    });
    assert.deepEqual(plan.unchanged, [".claude/skills/code-review"]);
    assert.deepEqual(plan.unlinks, [".claude/skills/qa-plan"]);
    applyPlan(dir, { writes: [], unlinks: plan.unlinks, links: plan.links });
    assert.equal(
      inspectLink(dir, ".claude/skills/qa-plan", linkTarget(".claude/skills", "qa-plan")).state,
      "ok",
    );
    const drop = planLinks({
      runner: systemRunner,
      root: dir,
      skills: SKILLS,
      skillsFor: ["cursor"],
    });
    applyPlan(dir, { writes: [], unlinks: drop.unlinks });
    assert.deepEqual(pickedOnDisk(dir, SKILLS), []);
    // Only the link went: the canonical copy stays.
    assert.equal(inspectLink(dir, ".agents/skills/code-review", "x").state, "folder");
  });

  it("counts a real folder where a link goes as a conflict, and replaces it only with force", () => {
    const dir = repo();
    mkdirSync(join(dir, ".claude/skills/code-review"), { recursive: true });
    writeFileSync(join(dir, ".claude/skills/code-review/SKILL.md"), "# a copy\n");
    const plan = planLinks({
      runner: systemRunner,
      root: dir,
      skills: SKILLS,
      skillsFor: ["claude-code"],
    });
    assert.match(plan.conflicts[0], /\.claude\/skills\/code-review \(a folder where the link/);
    const forced = planLinks({
      runner: systemRunner,
      root: dir,
      skills: SKILLS,
      skillsFor: ["claude-code"],
      force: true,
    });
    assert.deepEqual(forced.deletes, [".claude/skills/code-review"]);
    applyPlan(dir, { deletes: forced.deletes, writes: [], links: forced.links });
    assert.equal(inspectLink(dir, ".claude/skills/code-review", TARGET).state, "ok");
  });

  it("refuses, saying how to turn links on, when git stores links as plain files", () => {
    const dir = repo();
    systemRunner("git", ["-C", dir, "config", "core.symlinks", "false"]);
    assert.throws(
      () =>
        planLinks({ runner: systemRunner, root: dir, skills: SKILLS, skillsFor: ["claude-code"] }),
      (err) =>
        err instanceof Refusal &&
        /core\.symlinks set to false/.test(err.message) &&
        err.details.some((d) => /Developer Mode/.test(d)) &&
        err.details.some((d) => /--skills-for/.test(d)),
    );
    // Without Claude Code no link is needed, so nothing is refused.
    planLinks({ runner: systemRunner, root: dir, skills: SKILLS, skillsFor: ["codex"] });
  });
});

describe(
  "a dropped skill and a linked Harness folder",
  {
    skip: !CAN_LINK && "no symbolic links here",
  },
  () => {
    it("removes the links of a skill the new tag drops, and leaves the Consumer's own links", () => {
      const dir = repo();
      for (const s of SKILLS) link(dir, `.claude/skills/${s}`, linkTarget(".claude/skills", s));
      mkdirSync(join(dir, ".agents/skills/mine"), { recursive: true });
      link(dir, ".claude/skills/mine", linkTarget(".claude/skills", "mine"));
      const plan = planLinks({
        runner: systemRunner,
        root: dir,
        skills: ["code-review"],
        skillsFor: ["claude-code"],
        dropped: SKILLS,
      });
      assert.deepEqual(plan.unlinks, [".claude/skills/qa-plan"]);
      assert.deepEqual(plan.unchanged, [".claude/skills/code-review"]);
    });

    it("writes nothing into a .claude/skills that links into .agents/skills, and does not count it as picked", () => {
      const dir = repo();
      mkdirSync(join(dir, ".claude"));
      link(dir, ".claude/skills", "../.agents/skills");
      assert.deepEqual(pickedOnDisk(dir, SKILLS), []);
      for (const skillsFor of [["claude-code"], ["codex"]]) {
        const plan = planLinks({ runner: systemRunner, root: dir, skills: SKILLS, skillsFor });
        assert.deepEqual([plan.links, plan.unlinks, plan.conflicts], [[], [], []]);
      }
      assert.deepEqual(linkProblems(dir, SKILLS).bad, []);
    });

    it("refuses Claude Code on a .claude/skills linked elsewhere, but not another Harness", () => {
      const dir = repo();
      mkdirSync(join(dir, "shared"));
      mkdirSync(join(dir, ".claude"));
      link(dir, ".claude/skills", "../shared");
      assert.throws(
        () =>
          planLinks({
            runner: systemRunner,
            root: dir,
            skills: SKILLS,
            skillsFor: ["claude-code"],
          }),
        (err) =>
          err instanceof Refusal &&
          /\.claude\/skills is itself reached through a symbolic link/.test(err.message) &&
          err.details.some((d) => /--skills-for codex/.test(d)),
      );
      const plan = planLinks({
        runner: systemRunner,
        root: dir,
        skills: SKILLS,
        skillsFor: ["codex"],
      });
      assert.deepEqual([plan.links, plan.unlinks], [[], []]);
      assert.deepEqual(linkProblems(dir, SKILLS).bad, []);
    });
  },
);

describe("doctor's link findings", { skip: !CAN_LINK && "no symbolic links here" }, () => {
  it("finds nothing when no harness folder holds a link (Claude Code not picked)", () => {
    assert.deepEqual(linkProblems(repo(), SKILLS).bad, []);
  });

  it("finds nothing when every link is exactly right", () => {
    const dir = repo();
    for (const s of SKILLS) link(dir, `.claude/skills/${s}`, linkTarget(".claude/skills", s));
    assert.deepEqual(linkProblems(dir, SKILLS).bad, []);
  });

  it("reports a missing, absolute, dangling, copied or plain-file link, each in its own words", () => {
    const dir = repo();
    link(dir, ".claude/skills/code-review", join(dir, ".agents/skills/code-review"));
    let found = linkProblems(dir, SKILLS);
    assert.match(
      found.bad.join("\n"),
      /code-review: links to .*an absolute link, as npx skills makes/,
    );
    assert.match(
      found.bad.join("\n"),
      /qa-plan: missing \(expected a link to \.\.\/\.\.\/\.agents\/skills\/qa-plan\)/,
    );

    const copy = repo();
    mkdirSync(join(copy, ".claude/skills/code-review"), { recursive: true });
    link(copy, ".claude/skills/qa-plan", linkTarget(".claude/skills", "qa-plan"));
    found = linkProblems(copy, SKILLS);
    assert.match(found.bad.join("\n"), /code-review: a copy, where a link/);
    assert.equal(found.force, true);

    const plain = repo();
    mkdirSync(join(plain, ".claude/skills"), { recursive: true });
    writeFileSync(join(plain, ".claude/skills/code-review"), TARGET);
    link(plain, ".claude/skills/qa-plan", linkTarget(".claude/skills", "qa-plan"));
    found = linkProblems(plain, SKILLS);
    assert.match(found.bad.join("\n"), /code-review: a plain file.*without symbolic links/);
    assert.equal(found.symlinks, true);

    const dangling = repo();
    for (const s of SKILLS) link(dangling, `.claude/skills/${s}`, linkTarget(".claude/skills", s));
    rmSync(join(dangling, ".agents/skills/qa-plan"), { recursive: true });
    found = linkProblems(dangling, SKILLS);
    assert.match(
      found.bad.join("\n"),
      /qa-plan: links to \.\.\/\.\.\/\.agents\/skills\/qa-plan, which does not exist/,
    );

    // A leftover link to a skill the tag no longer ships.
    assert.deepEqual(
      strayLinks(dangling, ["code-review"]).map((l) => l.path),
      [".claude/skills/qa-plan"],
    );
    found = linkProblems(dangling, ["code-review"]);
    assert.match(found.bad.join("\n"), /qa-plan: links to .*a skill this tag does not ship/);
  });
});
