// Contract for what `agent-kit stage audit` copies into the sandbox (ADR
// 0025): the checkout's commit, read from git's objects so nothing in the tree
// can hide a file; none of the executable harness config the adapter lists; the
// instruction files the harness loads by itself from the trusted commit alone;
// and untracked files only when asked for.

import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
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
      [".claude/settings.json", ".claude/settings.local.json", ".mcp.json"],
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
    });
    const trusted = git(dir, "rev-parse", "HEAD");
    commit(dir, {
      "CLAUDE.md": "injected\n",
      "src/CLAUDE.md": "injected\n",
      "CLAUDE.local.md": "injected\n",
      ".claude/rules/extra.md": "injected\n",
      ".claude/skills/x/SKILL.md": "injected\n",
    });
    const res = await runStage(dir, ["--trusted-ref", trusted]);
    assert.equal(res.code, 0, res.text);
    const ws = workspaceOf(res);
    assert.equal(ws["CLAUDE.md"], "trusted\n");
    assert.equal(ws["docs/CLAUDE.md"], "trusted docs\n");
    assert.equal(ws[".claude/rules/r.md"], "trusted rule\n");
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
