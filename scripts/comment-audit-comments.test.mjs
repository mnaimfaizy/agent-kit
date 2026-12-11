// Contract for the comment reader: which text counts as a comment in each language.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { languageOf, readComments } from "./comment-audit/comments.mjs";

const read = (path, lines) => readComments(path, lines.join("\n"));
const brief = (comments) => comments.map((c) => [c.scope, c.start, c.end, c.text]);

describe("languageOf", () => {
  it("knows JavaScript, Python and shell, and nothing else", () => {
    assert.equal(languageOf("a/b.mjs"), "js");
    assert.equal(languageOf("a/b.js"), "js");
    assert.equal(languageOf("a/b.cjs"), "js");
    assert.equal(languageOf("a/b.py"), "python");
    assert.equal(languageOf("a/b.sh"), "shell");
    assert.equal(languageOf("a/b.md"), null);
  });
});

describe("JavaScript comments", () => {
  it("reads line, block and JSDoc comments with their scope", () => {
    const comments = read("a.mjs", [
      "#!/usr/bin/env node",
      "// File header,",
      "// second line.",
      "",
      'import x from "x";',
      "",
      "/** Doc for f. */",
      "export function f() {",
      "  // inside",
      "  return x; /* trailing */",
      "}",
    ]);
    assert.deepEqual(brief(comments), [
      ["header", 2, 3, "File header,\nsecond line."],
      ["doc", 7, 7, "Doc for f."],
      ["inline", 9, 9, "inside"],
      ["inline", 10, 10, "trailing"],
    ]);
  });

  it("strips the stars of a multi-line block and keeps its line numbers", () => {
    const [comment] = read("a.js", ["/**", " * One.", " *", " * Two.", " */", "", "run();"]);
    assert.equal(comment.scope, "header");
    assert.deepEqual(comment.lines, [
      { line: 1, text: "" },
      { line: 2, text: "One." },
      { line: 3, text: "" },
      { line: 4, text: "Two." },
      { line: 5, text: "" },
    ]);
  });

  it("joins header groups split by a blank line, but not the comment on the first code", () => {
    const comments = read("a.mjs", ["// One.", "", "// Two.", "", "// About x.", "const x = 1;"]);
    assert.deepEqual(brief(comments), [
      ["header", 1, 3, "One.\nTwo."],
      ["inline", 5, 5, "About x."],
    ]);
    assert.equal(comments[0].length, 2);
  });

  it("treats a JSDoc block sitting on a declaration at the top as a doc comment", () => {
    const [comment] = read("a.mjs", ["/** Adds. */", "export const add = (a, b) => a + b;"]);
    assert.equal(comment.scope, "doc");
  });

  it("ignores comment markers inside strings, templates and regular expressions", () => {
    const comments = read("a.mjs", [
      'const a = "// no";',
      "const b = '/* no */';",
      "const c = `// no ${d /* yes */} // no ${`# ${e}`}",
      "// still template`;",
      "const f = /\\/\\/ no [/*]/g;",
      "const g = h / 2; // yes too",
      "return /'/.test(i); // and this",
    ]);
    assert.deepEqual(
      comments.map((c) => c.text),
      ["yes", "yes too", "and this"],
    );
  });
});

describe("Python comments", () => {
  it("reads # comments, skipping the shebang and strings", () => {
    const comments = read("a.py", [
      "#!/usr/bin/env python",
      "# Header.",
      "",
      "import os",
      "",
      "# Doc for f.",
      "def f():",
      '    x = "# no"',
      "    y = '''",
      "# no",
      "    '''",
      '    z = """a \\""" # no"""',
      "    return x  # yes",
    ]);
    assert.deepEqual(brief(comments), [
      ["header", 2, 2, "Header."],
      ["doc", 6, 6, "Doc for f."],
      ["inline", 13, 13, "yes"],
    ]);
  });
});

describe("shell comments", () => {
  it("reads # comments, not parameter syntax, strings or heredocs", () => {
    const comments = read("a.sh", [
      "#!/usr/bin/env bash",
      "# Header.",
      "set -euo pipefail",
      "echo \"$# ${#x} # no\" '# no' a#b",
      "cat <<-'EOF'",
      "# no",
      "\tEOF",
      'echo "$(printf "# no")"',
      "grep x <<<y # yes",
      "# Doc for run.",
      "run() {",
      "  :;# also",
      "}",
    ]);
    assert.deepEqual(brief(comments), [
      ["header", 2, 2, "Header."],
      ["inline", 9, 9, "yes"],
      ["doc", 10, 10, "Doc for run."],
      ["inline", 12, 12, "also"],
    ]);
  });
});
