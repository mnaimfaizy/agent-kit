// Contract for what `agent-kit stage audit` copies into the sandbox (ADR
// 0025): the checkout's commit, read from git's objects so nothing in the tree
// can hide a file; none of the executable harness config the adapter lists; the
// instruction files the harness loads by itself from the trusted commit alone;
// and untracked files only when asked for.

import assert from "node:assert/strict";
import { rmSync, symlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, it } from "node:test";
import { runnerFor } from "../cli/src/exec.mjs";
import { claudeCode } from "../cli/src/harness/claude-code.mjs";
import { seedPack } from "../cli/src/stage/workspace.mjs";
import { copiedIn, git, REAL_KEY, writeTree } from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, OPENAI_KEY, runStage, workspaceOf } from "./cli-stage-fixtures.mjs";

const CODEX = { PATH: "/usr/bin", OPENAI_API_KEY: OPENAI_KEY };

/** Commit `files` over what `dir` has, and return the new commit. */
function commit(dir, files) {
  writeTree(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "change");
  return git(dir, "rev-parse", "HEAD");
}

/** Commit `links` (path to target) straight into the index, so a Windows host can too. */
function commitLinks(dir, links) {
  for (const [path, target] of Object.entries(links)) {
    writeTree(dir, { "link-target.tmp": target });
    const oid = git(dir, "hash-object", "-w", "link-target.tmp");
    git(dir, "update-index", "--add", "--cacheinfo", `120000,${oid},${path}`);
  }
  rmSync(join(dir, "link-target.tmp"));
  git(dir, "commit", "-qm", "add links");
  return git(dir, "rev-parse", "HEAD");
}

/** The files of the copy under `.claude/skills`. */
const skillsOf = (ws) =>
  Object.fromEntries(Object.entries(ws).filter(([p]) => p.startsWith(".claude/skills/")));

/** What a writing Stage seeds its repository with, as Claude Code's copy has it. */
function seedOf(dir, head, trusted) {
  const { checkoutConfig, instructionFiles } = claudeCode();
  const runner = runnerFor("deep-scan");
  return seedPack({ runner, root: dir, commit: head, trusted, checkoutConfig, instructionFiles });
}

describe("agent-kit stage audit: the copy of the checkout", () => {
  it("is the checked-out commit, not the working tree", async () => {
    const dir = auditRepo();
    writeTree(dir, { "src/app.js": "uncommitted\n", "scratch.txt": "untracked\n" });
    const res = await runStage(dir);
    assert.equal(res.code, 0, res.text);
    const ws = workspaceOf(res);
    assert.equal(ws["src/app.js"], "app code\n");
    assert.equal(ws["scratch.txt"], undefined);
    assert.ok(!Object.keys(ws).some((p) => p.startsWith(".git/")));
  });

  it("hides nothing a .gitattributes tells git to leave out or rewrite", async () => {
    const dir = auditRepo({
      ".gitattributes": "secret.js export-ignore\nsubst.js export-subst\n",
      "secret.js": "payload\n",
      "subst.js": "$Format:%H$\n",
    });
    const ws = workspaceOf(await runStage(dir));
    assert.equal(ws["secret.js"], "payload\n");
    assert.equal(ws["subst.js"], "$Format:%H$\n");
  });

  it("keeps a path longer than a tar header holds", async () => {
    const path = `${"deep/".repeat(30)}file.js`;
    const res = await runStage(auditRepo({ [path]: "deep\n" }));
    assert.equal(res.code, 0, res.text);
    const call = res.shims.find((c) => JSON.stringify(c).includes("stdin"));
    assert.ok(call);
    const all = copiedIn(res)
      .map((e) => e.data.toString("utf8"))
      .join("");
    assert.match(all, /deep\n/);
  });

  for (const [harness, env, removed] of [
    [
      "claude-code",
      { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY },
      [".claude/settings.json", ".claude/settings.local.json", ".mcp.json", ".agents/skills/s.md"],
    ],
    ["codex", CODEX, [".codex/config.toml", ".agents/plugins/p.json", ".agents/skills/s.md"]],
  ]) {
    it(`leaves out the executable config ${harness} would load, at any depth`, async () => {
      const files = Object.fromEntries(
        removed.flatMap((path) => [
          [path, "planted\n"],
          [`pkg/${path}`, "planted\n"],
        ]),
      );
      const res = await runStage(auditRepo(files), ["--harness", harness], { env });
      assert.equal(res.code, 0, res.text);
      const ws = workspaceOf(res);
      for (const path of Object.keys(files)) assert.equal(ws[path], undefined, path);
      assert.equal(ws["src/app.js"], "app code\n");
    });
  }

  it("places the harness's instruction files from the trusted commit alone", async () => {
    const dir = auditRepo({
      "CLAUDE.md": "trusted\n",
      "docs/CLAUDE.md": "trusted docs\n",
      ".claude/rules/r.md": "trusted rule\n",
      ".claude/skills/own/SKILL.md": "trusted skill\n",
    });
    const trusted = git(dir, "rev-parse", "HEAD");
    commit(dir, {
      "CLAUDE.md": "injected\n",
      "src/CLAUDE.md": "injected\n",
      "CLAUDE.local.md": "injected\n",
      ".claude/rules/extra.md": "injected\n",
      ".claude/skills/x/SKILL.md": "injected\n",
      ".claude/skills/own/SKILL.md": "injected\n",
    });
    const res = await runStage(dir, ["--trusted-ref", trusted]);
    assert.equal(res.code, 0, res.text);
    const ws = workspaceOf(res);
    assert.equal(ws["CLAUDE.md"], "trusted\n");
    assert.equal(ws["docs/CLAUDE.md"], "trusted docs\n");
    assert.equal(ws[".claude/rules/r.md"], "trusted rule\n");
    assert.equal(ws[".claude/skills/own/SKILL.md"], "trusted skill\n");
    for (const path of [
      "src/CLAUDE.md",
      "CLAUDE.local.md",
      ".claude/rules/extra.md",
      ".claude/skills/x/SKILL.md",
    ]) {
      assert.equal(ws[path], undefined, path);
    }
    assert.ok(!JSON.stringify(ws).includes("injected"));
  });

  it("omits changed and linked branch skills from the archive and writing seed", async () => {
    const dir = auditRepo({
      ".agents/skills/kit/SKILL.md": "original\n",
      "pkg/.agents/skills/kit/SKILL.md": "original nested\n",
      "target.txt": "ordinary content\n",
    });
    const trusted = git(dir, "rev-parse", "HEAD");
    commit(dir, {
      ".agents/skills/kit/SKILL.md": "edited\n",
      "pkg/.agents/skills/kit/SKILL.md": "edited nested\n",
      ".agents/skills/added/SKILL.md": "added\n",
      "pkg/.agents/skills/added/SKILL.md": "added nested\n",
    });
    // Add inert Git symlinks directly to the index, including on Windows hosts.
    const oid = git(dir, "hash-object", "-w", "target.txt");
    for (const path of [".agents/skills/link", "pkg/.agents/skills/link"]) {
      git(dir, "update-index", "--add", "--cacheinfo", `120000,${oid},${path}`);
    }
    git(dir, "commit", "-qm", "add links");
    const head = git(dir, "rev-parse", "HEAD");
    const res = await runStage(dir, ["--trusted-ref", trusted]);
    assert.equal(res.code, 0, res.text);
    const paths = copiedIn(res).map((entry) => entry.name);
    assert.ok(!paths.some((path) => path.includes(".agents/skills/")));
    const { checkoutConfig, instructionFiles } = claudeCode();
    const seed = await seedPack({
      runner: runnerFor("deep-scan"),
      root: dir,
      commit: head,
      trusted,
      checkoutConfig,
      instructionFiles,
    });
    for (const prefix of [".agents/skills", "pkg/.agents/skills"]) {
      for (const suffix of ["kit/SKILL.md", "added/SKILL.md", "link"]) {
        assert.ok(seed.skip.includes(`${prefix}/${suffix}`), `${prefix}/${suffix}`);
      }
    }
  });

  it("places a trusted instruction link as the trusted file it names", async (t) => {
    const dir = auditRepo({ "NOTES.md": "trusted notes\n" });
    try {
      symlinkSync("NOTES.md", join(dir, "CLAUDE.md"), "file");
    } catch {
      return t.skip("this host cannot make a symbolic link");
    }
    const trusted = commit(dir, {});
    commit(dir, { "NOTES.md": "injected\n" });
    const res = await runStage(dir, ["--trusted-ref", trusted]);
    assert.equal(res.code, 0, res.text);
    const ws = workspaceOf(res);
    assert.equal(ws["CLAUDE.md"], "trusted notes\n");
    assert.equal(ws["NOTES.md"], "injected\n", "the file under audit is the checkout's");
  });

  it("places a trusted directory link as the files of the trusted folder it names", async () => {
    const dir = auditRepo({
      ".agents/skills/kit/SKILL.md": "trusted kit\n",
      ".agents/skills/kit/ref/notes.md": "trusted notes\n",
      ".agents/skills/kit/.mcp.json": "planted\n",
      "skills/portable/SKILL.md": "trusted portable\n",
    });
    const trusted = commitLinks(dir, {
      ".claude/skills/kit": "../../.agents/skills/kit",
      // A link to a folder through a link to a folder, as Agent-kit's own tree has.
      ".claude/skills/portable": "../../.agents/skills/portable/",
      ".agents/skills/portable": "../../skills/portable",
    });
    commit(dir, {
      ".agents/skills/kit/SKILL.md": "injected\n",
      ".agents/skills/kit/added.md": "injected\n",
      ".claude/skills/kit/SKILL.md": "injected\n",
      ".claude/skills/kit/extra.md": "injected\n",
    });
    // `git add -A` drops a link that is only in the index: put these two back,
    // so the head tracks a link where the copy holds a folder.
    const head = commitLinks(dir, {
      ".claude/skills/portable": "../../.agents/skills/portable/",
      ".agents/skills/portable": "../../skills/portable",
    });
    const res = await runStage(dir, ["--trusted-ref", trusted]);
    assert.equal(res.code, 0, res.text);
    const ws = workspaceOf(res);
    assert.deepEqual(skillsOf(ws), {
      ".claude/skills/kit/SKILL.md": "trusted kit\n",
      ".claude/skills/kit/ref/notes.md": "trusted notes\n",
      ".claude/skills/portable/SKILL.md": "trusted portable\n",
    });
    assert.ok(!Object.keys(ws).some((p) => p.startsWith(".agents/skills/")));

    const seed = await seedOf(dir, head, trusted);
    // The head still tracks this link where the copy holds a folder.
    assert.ok(seed.skip.includes(".claude/skills/portable"), "skip the link");
    assert.ok(seed.added.includes(".claude/skills/portable/SKILL.md"));
    assert.ok(seed.skip.includes(".claude/skills/kit/SKILL.md"));
  });

  it("places one link to the whole skill tree", async () => {
    const dir = auditRepo({
      ".agents/skills/kit/SKILL.md": "trusted kit\n",
      "skills/portable/SKILL.md": "trusted portable\n",
    });
    const trusted = commitLinks(dir, {
      ".claude/skills": "../.agents/skills",
      ".agents/skills/portable": "../../skills/portable",
    });
    const res = await runStage(dir, ["--trusted-ref", trusted]);
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(skillsOf(workspaceOf(res)), {
      ".claude/skills/kit/SKILL.md": "trusted kit\n",
      ".claude/skills/portable/SKILL.md": "trusted portable\n",
    });
    const seed = await seedOf(dir, trusted, trusted);
    assert.ok(seed.skip.includes(".claude/skills"), "skip the link");
    assert.ok(seed.added.includes(".claude/skills/kit/SKILL.md"));
    assert.ok(seed.added.includes(".claude/skills/portable/SKILL.md"));
  });

  it("refuses a directory link that leaves the trusted tree or leads back to itself", async () => {
    const dir = auditRepo({ ".agents/skills/kit/SKILL.md": "trusted kit\n" });
    const trusted = commitLinks(dir, {
      ".claude/skills/kit": "../../.agents/skills/kit",
      ".claude/skills/absolute": "/etc",
      ".claude/skills/above": "../../../outside",
      // Out of the tree and back in by the name the checkout happens to have.
      ".claude/skills/around": `../../../${basename(dir)}/.agents/skills/kit`,
      ".claude/skills/root": "../..",
      ".claude/skills/gone": "../../.agents/skills/gone",
      ".claude/skills/loop": "../skills",
    });
    const res = await runStage(dir, ["--trusted-ref", trusted]);
    assert.equal(res.code, 0, res.text);
    const paths = Object.keys(skillsOf(workspaceOf(res)));
    for (const name of ["absolute", "above", "around", "root", "gone"]) {
      assert.ok(!paths.some((p) => p.startsWith(`.claude/skills/${name}`)), name);
    }
    assert.ok(paths.includes(".claude/skills/kit/SKILL.md"));
    // The loop holds the folder it names once, and never itself again.
    assert.ok(!paths.some((p) => p.startsWith(".claude/skills/loop/loop")));
  });

  it("lets no file of the checkout stand where a trusted instruction file's folder goes", async () => {
    const dir = auditRepo({ "docs/CLAUDE.md": "trusted docs\n" });
    const trusted = git(dir, "rev-parse", "HEAD");
    git(dir, "rm", "-qr", "docs");
    commit(dir, { docs: "a file now\n" });
    const res = await runStage(dir, ["--trusted-ref", trusted]);
    assert.equal(res.code, 0, res.text);
    const ws = workspaceOf(res);
    assert.equal(ws["docs/CLAUDE.md"], "trusted docs\n");
    assert.equal(ws.docs, undefined);
  });

  it("drops a link that would stand in for a config folder", async (t) => {
    const dir = auditRepo({ "elsewhere/config.toml": "planted\n" });
    try {
      symlinkSync("elsewhere", join(dir, ".codex"), "dir");
    } catch {
      return t.skip("this host cannot make a symbolic link");
    }
    commit(dir, {});
    const res = await runStage(dir, ["--harness", "codex"], { env: CODEX });
    assert.equal(res.code, 0, res.text);
    assert.equal(workspaceOf(res)[".codex"], undefined);
    assert.ok(!copiedIn(res).some((e) => e.name === "workspace/.codex"));
  });

  it("adds untracked files, ignored ones too, with --untracked, under the same rules", async () => {
    const dir = auditRepo({ ".gitignore": "scan-out/\n" });
    writeTree(dir, {
      "scan-out/report.json": "scanner\n",
      "security-audit-dependabot.json": "[]\n",
      ".mcp.json": "planted\n",
      "CLAUDE.md": "planted\n",
    });
    const res = await runStage(dir, ["--untracked"]);
    assert.equal(res.code, 0, res.text);
    const ws = workspaceOf(res);
    assert.equal(ws["scan-out/report.json"], "scanner\n");
    assert.equal(ws["security-audit-dependabot.json"], "[]\n");
    assert.equal(ws[".mcp.json"], undefined);
    assert.equal(ws["CLAUDE.md"], undefined);
  });

  it("refuses a trusted ref the checkout does not have", async () => {
    const res = await runStage(auditRepo(), ["--trusted-ref", "f".repeat(40)]);
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /trusted/);
    assert.deepEqual(res.shims, []);
  });
});
