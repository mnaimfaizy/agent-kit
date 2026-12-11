// Contract for the audit: what the report groups, separates and suggests.

import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { fingerprint } from "../../../skills/comment-audit/detect.mjs";
import { makeRepo } from "./make-repo.mjs";

const CONFIG = [
  "exclude:",
  "  - generated/**",
  "rules:",
  "  references:",
  "    severity: fail",
  "  header-length:",
  "    severity: fail",
  "    max_lines: 2",
  "  restates-name:",
  "    severity: warn",
  "",
].join("\n");
const HEADER = "// one\n// two\n// three\nimport x from 'x';\n";
const FILES = {
  "comment-audit.config.yml": CONFIG,
  "src/a.mjs": HEADER,
  "src/b.mjs": "x();\n// See #7.\n",
  "lib/c.py": "x = 1\n# See #8.\n",
  "lib/d.mjs": "x();\n// load user\nfunction loadUser() {}\n",
  "generated/e.mjs": "// #9\n",
};

/** The text under one `## ` heading. */
const section = (output, title) =>
  output.split(/^## /m).find((part) => part.startsWith(title)) ?? "";

describe("the whole repository", () => {
  it("groups flagged comments by folder, with line counts, largest first", () => {
    const { code, output } = makeRepo(FILES).run("audit.mjs");
    assert.equal(code, 0, output);
    const flagged = section(output, "Flagged comments");
    assert.match(flagged, /### src: 2 comments, 4 lines/);
    assert.match(flagged, /### lib: 1 comment, 1 line\n/);
    assert.ok(flagged.indexOf("### src") < flagged.indexOf("### lib"), flagged);
    assert.match(flagged, /src\/a\.mjs:1: fail \[header-length\]/);
    assert.match(flagged, /src\/b\.mjs:2: fail \[references\]/);
    assert.doesNotMatch(output, /generated\//);
  });

  it("keeps candidates apart from fail and warn hits", () => {
    const { output } = makeRepo(FILES).run("audit.mjs");
    assert.match(section(output, "Candidates"), /lib\/d\.mjs:2: warn \[restates-name\]/);
    assert.doesNotMatch(section(output, "Flagged comments"), /restates-name/);
  });

  it("suggests rules that are off and openings no rule covers", () => {
    const hacks = "// HACK: one\nx();\n// HACK: two\nx();\n// HACK: three\nx();\n";
    const { output } = makeRepo({ ...FILES, "src/h.mjs": `${hacks}// ----\n` }).run("audit.mjs");
    const suggested = section(output, "Suggested rules");
    assert.match(suggested, /`divider` is off: it would flag 1 comment, such as src\/h\.mjs:7/);
    assert.match(suggested, /3 comments open with "HACK:", such as src\/h\.mjs:1/);
    assert.doesNotMatch(suggested, /`references`/);
  });

  it("leaves out a comment the ledger holds", () => {
    const entry = { path: "src/b.mjs", fingerprint: fingerprint("See #7."), reason: "kept" };
    const repo = makeRepo({
      ...FILES,
      "comment-audit.ledger.json": JSON.stringify({ entries: [entry] }),
    });
    assert.doesNotMatch(repo.run("audit.mjs").output, /src\/b\.mjs/);
  });
});

describe("one folder", () => {
  it("reports only what is under it", () => {
    const { code, output } = makeRepo(FILES).run("audit.mjs", "lib/");
    assert.equal(code, 0, output);
    assert.match(output, /lib\/c\.py/);
    assert.doesNotMatch(output, /src\//);
  });

  it("exits 2 when no tracked file is under it", () => {
    const { code, output } = makeRepo(FILES).run("audit.mjs", "nowhere");
    assert.equal(code, 2, output);
  });
});

describe("a repository with no config", () => {
  it("gives suggestions only, and exits 0", () => {
    const repo = makeRepo({ "src/a.mjs": "x();\n// Added for #7.\n// ------\n" });
    const { code, output } = repo.run("audit.mjs");
    assert.equal(code, 0, output);
    assert.match(output, /no comment-audit config/);
    assert.match(section(output, "Suggested rules"), /`references` is off: it would flag 1/);
    assert.equal(section(output, "Flagged comments"), "");
    assert.equal(section(output, "Candidates"), "");
  });
});

describe("an unusual repository", () => {
  it("reads a file in a merge conflict once", () => {
    const repo = makeRepo({ "comment-audit.config.yml": CONFIG, "a.mjs": "x();\n" });
    const commit = () => repo.git("commit", "--quiet", "--no-verify", "-am", "x");
    commit();
    repo.git("switch", "--quiet", "-c", "other");
    repo.write("a.mjs", "// See #1.\n");
    commit();
    repo.git("switch", "--quiet", "main");
    repo.write("a.mjs", "// See #2.\n");
    commit();
    assert.throws(() => repo.git("merge", "--quiet", "other"));
    assert.match(repo.run("audit.mjs").output, /# Comment audit: 1 file read/);
  });

  it("says so when the config is a link, rather than reading none", (t) => {
    const repo = makeRepo({ "shared.yml": CONFIG });
    try {
      symlinkSync("shared.yml", join(repo.dir, "comment-audit.config.yml"), "file");
    } catch {
      return t.skip("no symbolic links here");
    }
    const { code, output } = repo.run("audit.mjs");
    assert.equal(code, 2, output);
    assert.match(output, /comment-audit\.config\.yml is a link/);
  });
});

describe("a broken setup", () => {
  it("exits 2 and names the problem", () => {
    const repo = makeRepo({ "comment-audit.config.yml": "rules: 3\n" });
    const { code, output } = repo.run("audit.mjs");
    assert.equal(code, 2, output);
    assert.match(output, /line 1/);
  });
});
