// Contract for two gaps in agent confinement.
//
// Glob expands brace groups itself, so the read-confinement hook judges every
// expansion of a pattern, not the raw string: a brace group can hide an
// absolute, climbing, or .git alternative from a segment-by-segment check.
//
// Claude Code reads permission rules from the checkout's project settings, and
// an agent that holds Write could change them mid-session. So the implementer's
// write hook refuses the settings files and .mcp.json on the resolved path,
// while .claude/skills stays editable.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { decide } from "../.github/agent-runtime/confine-reads-to-workspace.mjs";
import { decideWrite } from "../.github/agent-runtime/confine-writes-to-worktree.mjs";

const glob = (pattern, path) => ({
  tool_name: "Glob",
  tool_input: path === undefined ? { pattern } : { pattern, path },
});
const write = (file_path) => ({ tool_name: "Write", tool_input: { file_path } });

describe("Glob brace patterns", () => {
  let ws;
  before(() => {
    ws = mkdtempSync(join(tmpdir(), "glob-braces-"));
    mkdirSync(join(ws, "src"));
  });
  after(() => rmSync(ws, { recursive: true, force: true }));

  it("refuses a brace alternative that is absolute, climbs, or enters .git", () => {
    for (const pattern of [
      "{..,..}/x",
      "{/,/}etc/*",
      "{/proc/self/*,x}",
      "{.git/*,x}",
      "{x,.git}/config",
      "src/{..,x}/../y",
      "{a,{b,/etc}}/*",
      "{~,x}/.ssh/*",
      "{C:,x}/Windows/*",
    ]) {
      for (const path of [undefined, "src"]) {
        assert.match(
          decide(glob(pattern, path), ws) ?? "",
          /outside GITHUB_WORKSPACE|inside \.git|braces/,
          `${pattern} (path ${path})`,
        );
      }
    }
  });

  it("refuses braces it cannot judge: a sequence, unbalanced, or too many expansions", () => {
    for (const pattern of [
      "{-..0}etc/*",
      "{a..z}",
      "{a,b",
      "a,b}",
      "}{",
      "{a,b}{c,d}{e,f}{g,h}{i,j}{k,l}{m,n}{o,p}{q,r}",
    ]) {
      assert.match(decide(glob(pattern), ws) ?? "", /braces/, pattern);
    }
  });

  it("allows ordinary brace patterns inside the tree", () => {
    for (const pattern of [
      "*.{js,ts}",
      "src/**/*.{mjs,cjs,json}",
      "{src,docs}/*.md",
      "{a,{b,c}}/*",
      "{x}",
      "{a,}b",
    ]) {
      assert.equal(decide(glob(pattern), ws), null, pattern);
    }
  });
});

describe("project settings", () => {
  describe("the implementer's write hook", () => {
    let ws;
    let linked = true;
    before(() => {
      ws = mkdtempSync(join(tmpdir(), "settings-write-"));
      mkdirSync(join(ws, ".claude", "skills"), { recursive: true });
      try {
        symlinkSync(join(ws, ".claude"), join(ws, "claude-link"), "dir");
      } catch {
        linked = false;
      }
    });
    after(() => rmSync(ws, { recursive: true, force: true }));

    it("refuses the settings files and .mcp.json", () => {
      for (const target of [
        ".claude/settings.json",
        ".claude/settings.local.json",
        "./.claude/../.claude/settings.json",
        ".mcp.json",
      ]) {
        assert.match(decideWrite(write(target), ws) ?? "", /project settings/, target);
      }
    });

    it("refuses a link that resolves to a settings file", (t) => {
      if (!linked) return t.skip("symlinks unavailable on this machine");
      assert.match(decideWrite(write("claude-link/settings.json"), ws) ?? "", /project settings/);
    });

    it("still allows other files under .claude/", () => {
      for (const target of [
        ".claude/skills/x/SKILL.md",
        ".claude/agents/a.md",
        "src/settings.json",
      ]) {
        assert.equal(decideWrite(write(target), ws), null, target);
      }
    });
  });
});
