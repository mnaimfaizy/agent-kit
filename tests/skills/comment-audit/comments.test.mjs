// Contract for the comment reader: which text counts as a comment in each language.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { languageOf, readComments } from "../../../skills/comment-audit/comments.mjs";

const read = (path, lines) => readComments(path, lines.join("\n"));
const brief = (comments) => comments.map((c) => [c.scope, c.start, c.end, c.text]);

describe("languageOf", () => {
  it("knows JavaScript, Python and shell, and nothing else", () => {
    assert.equal(languageOf("a/b.mjs"), "js");
    assert.equal(languageOf("a/b.js"), "js");
    assert.equal(languageOf("a/b.cjs"), "js");
    assert.equal(languageOf("a/b.py"), "python");
    assert.equal(languageOf("a/b.sh"), "shell");
    assert.equal(languageOf("a/b.bash"), "shell");
    assert.equal(languageOf("a/b.md"), null);
    assert.equal(languageOf("Makefile"), null);
    assert.equal(languageOf("a/b.js.map"), null);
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

const texts = (path, lines) => read(path, lines).map((comment) => comment.text);

describe("syntax that looks like something else", () => {
  it("counts a later header group above an import toward the header", () => {
    const comments = read("a.mjs", ["// One.", "", "// Two.", 'import x from "x";']);
    assert.deepEqual(brief(comments), [["header", 1, 3, "One.\nTwo."]]);
    assert.equal(read("a.py", ["# One.", "", "# Two.", "import os"])[0].length, 2);
    assert.equal(read("a.sh", ["# One.", "", "# Two.", "set -e"])[0].length, 2);
  });

  it("reads a slash after ++, -- or a property named like a keyword as division", () => {
    assert.deepEqual(texts("a.js", ["const a = i++ / 2; // a"]), ["a"]);
    assert.deepEqual(texts("a.js", ["const b = i-- / 2; /* b */"]), ["b"]);
    assert.deepEqual(texts("a.js", ["const c = o.of / 2; // c"]), ["c"]);
  });

  it("reads a slash after the condition of an if or a loop as a regular expression", () => {
    assert.deepEqual(texts("a.js", ["if (ok) /'/.test(s); // a"]), ["a"]);
    assert.deepEqual(texts("a.js", ["while (f(x)) /`/.test(s);", "// b"]), ["b"]);
    assert.deepEqual(texts("a.js", ["if (ok) /\\/*/.test(s);", "foo(); // c"]), ["c"]);
    assert.deepEqual(texts("a.js", ["const d = (a + b) / 2; // d"]), ["d"]);
  });

  it("does not read a shift inside shell arithmetic as a heredoc", () => {
    assert.deepEqual(texts("a.sh", ["x=1", "mask=$((1 << bits))", "# a"]), ["a"]);
    assert.deepEqual(texts("a.sh", ["x=1", "(( v = (1<<n) ))", "# b"]), ["b"]);
  });

  it("reads a heredoc delimiter with a dot", () => {
    assert.deepEqual(texts("a.sh", ["cat <<EOF.txt", "# no", "EOF.txt", "# yes"]), ["yes"]);
  });

  it("reads an escaped quote inside shell ANSI-C quoting", () => {
    assert.deepEqual(texts("a.sh", ["q=$'it\\'s'", "# a"]), ["a"]);
    assert.deepEqual(texts("a.sh", ["q=$'it\\'s'", "echo ' # no'"]), []);
  });
});

describe("JavaScript that the scanner must step over", () => {
  it("skips a marker that sits after other text in a string", () => {
    assert.deepEqual(texts("a.mjs", ['const a = "see // no";', "const b = 'a /* no */'; // yes"]), [
      "yes",
    ]);
  });

  it("skips an escaped quote inside a string", () => {
    assert.deepEqual(texts("a.mjs", ['const a = "x\\" // no"; // yes']), ["yes"]);
  });

  it("skips a lone $ or { and an escaped backtick inside a template", () => {
    assert.deepEqual(texts("a.mjs", ["const t = `cost $5 // no`; // a"]), ["a"]);
    assert.deepEqual(texts("a.mjs", ["const t = `{ // no }`; // b"]), ["b"]);
    assert.deepEqual(texts("a.mjs", ["const t = `x \\` // no`; // c"]), ["c"]);
  });

  it("reads a star outside a comment as code", () => {
    assert.deepEqual(texts("a.mjs", ["const a = b * c; // d"]), ["d"]);
  });

  it("reads a condition after other code, and a call whose name starts with if", () => {
    assert.deepEqual(texts("a.js", ["x(); if (ok) /'/.test(s); // a"]), ["a"]);
    assert.deepEqual(texts("a.js", ["const y = ifs(a) / 2; // b"]), ["b"]);
  });

  it("reads a regular expression at the start of a file", () => {
    assert.deepEqual(texts("a.js", ["/'/.test(s); // a"]), ["a"]);
  });

  it("ends an unclosed regular expression or block comment where the scanner can", () => {
    assert.deepEqual(texts("a.js", ["const r = /abc", "// c"]), ["c"]);
    assert.deepEqual(texts("a.js", ["x(); /* open"]), ["open"]);
  });
});

describe("what counts as a declaration below a comment", () => {
  const scope = (path, lines) => read(path, lines).map((comment) => comment.scope);

  it("treats a JSDoc block at the top as a doc comment over any declaration form", () => {
    for (const code of [
      "const add = 1;",
      "export default function f() {}",
      "async function f() {}",
      "export async function f() {}",
    ])
      assert.deepEqual(scope("a.mjs", ["/** Adds. */", code]), ["doc"], code);
    assert.deepEqual(scope("a.mjs", ["/** About. */", "run(myclass);"]), ["header"]);
  });

  it("reads Python and shell definitions in each of their forms", () => {
    assert.deepEqual(scope("a.py", ["x = 1", "# Runs.", "async def run():", "    pass"]), ["doc"]);
    assert.deepEqual(scope("a.py", ["x = 1", "# Multiplies.", "print(a @ my_class)"]), ["inline"]);
    assert.deepEqual(scope("a.sh", ["x=1", "# Runs.", "function run {", "}"]), ["doc"]);
    assert.deepEqual(scope("a.sh", ["x=1", "# Runs.", "run () {", "}"]), ["doc"]);
    assert.deepEqual(scope("a.sh", ["x=1", "# Prints.", "echo 'run()'"]), ["inline"]);
  });
});

describe("strings, classes and nesting the scanners must track", () => {
  it("skips a slash or quote inside a regular expression class, and ends the class", () => {
    assert.deepEqual(texts("a.mjs", ['const r = /[a/"]/; // a']), ["a"]);
    assert.deepEqual(texts("a.mjs", ["const r = /[a]/.test(s); // b"]), ["b"]);
  });

  it("keeps braces inside a template substitution apart from the one that closes it", () => {
    assert.deepEqual(texts("a.mjs", ["const t = `${ {a: 1}.a // yes", "}`;", "x(); // after"]), [
      "yes",
      "after",
    ]);
  });

  it("skips a Python marker after text in a string, or after an escaped quote", () => {
    assert.deepEqual(texts("a.py", ['x = "a # no"  # yes']), ["yes"]);
    assert.deepEqual(texts("a.py", ['x = "a\\" # no"  # yes']), ["yes"]);
    assert.deepEqual(texts("a.py", ['x = "abc', "# yes"]), ["yes"]);
  });

  it("reads shell escapes, $( ), $' ' and single quotes as the shell does", () => {
    assert.deepEqual(texts("a.sh", ['echo \\" # yes']), ["yes"]);
    assert.deepEqual(texts("a.sh", ['echo "$(printf "a # no")"']), []);
    assert.deepEqual(texts("a.sh", ['echo "a(b # no" # yes']), ["yes"]);
    assert.deepEqual(texts("a.sh", ["echo a'x\\' # yes"]), ["yes"]);
    assert.deepEqual(texts("a.sh", ["echo $x # yes"]), ["yes"]);
  });

  it("reads a heredoc word in double quotes, and a heredoc inside a subshell", () => {
    assert.deepEqual(texts("a.sh", ['cat <<"EOF"', "# no", "EOF", "# yes"]), ["yes"]);
    assert.deepEqual(texts("a.sh", ["( cat <<EOF", "# no", "EOF", ")", "# yes"]), ["yes"]);
  });

  it("reads a heredoc after arithmetic has closed", () => {
    assert.deepEqual(texts("a.sh", ["(( x = 1 ))", "cat <<EOF", "# no", "EOF", "# yes"]), ["yes"]);
  });
});

describe("where a comment starts and ends", () => {
  it("reads a file of another language as having no comments", () => {
    assert.deepEqual(readComments("a.md", "# Title\n"), []);
  });

  it("reads CRLF and lone CR line endings as line breaks", () => {
    assert.deepEqual(brief(readComments("a.mjs", "x();\r\n// a\r\ny();\r\n")), [
      ["inline", 2, 2, "a"],
    ]);
    assert.deepEqual(brief(readComments("a.mjs", "x();\r// a\ry();\r")), [["inline", 2, 2, "a"]]);
  });

  it("ends a block comment on its last line", () => {
    const [comment] = read("a.mjs", ["x();", "/*", "a", "*/", "y();"]);
    assert.deepEqual([comment.start, comment.end, comment.length], [2, 4, 3]);
    assert.equal(comment.nextCode, "y();");
  });

  it("joins indented line comments, but not a block comment after them", () => {
    assert.deepEqual(brief(read("a.mjs", ["x();", "  // a", "  // b", "y();"])), [
      ["inline", 2, 3, "a\nb"],
    ]);
    assert.deepEqual(brief(read("a.mjs", ["x();", "// a", "/* b */", "y();"])), [
      ["inline", 2, 2, "a"],
      ["inline", 3, 3, "b"],
    ]);
  });

  it("does not take a block comment with code after it as the header", () => {
    assert.deepEqual(
      read("a.mjs", ["/* a */ const x = 1;"]).map((comment) => comment.scope),
      ["inline"],
    );
  });
});

describe("the prose of a comment, without its markers", () => {
  it("strips every leading slash or hash", () => {
    assert.deepEqual(texts("a.mjs", ["x();", "/// a"]), ["a"]);
    assert.deepEqual(texts("a.py", ["x = 1", "## a"]), ["a"]);
  });

  it("keeps a run of markers that is not at the start", () => {
    assert.deepEqual(texts("a.mjs", ["x();", "// see ////"]), ["see ////"]);
    assert.deepEqual(texts("a.py", ["x = 1", "# see ####"]), ["see ####"]);
  });

  it("strips block markers and stars only where they frame the text", () => {
    assert.deepEqual(texts("a.mjs", ["x(); /*a*/"]), ["a"]);
    assert.deepEqual(texts("a.mjs", ["x(); /* a **/"]), ["a"]);
    assert.deepEqual(texts("a.mjs", ["x();", "/*", " a * b", "*/"]), ["a * b"]);
    assert.deepEqual(texts("a.mjs", ["x();", "/**", "* a", " *b", "*/"]), ["a\nb"]);
  });
});

describe("shell heredocs and markers, at their edges", () => {
  it("reads a comment with no space after the hash", () => {
    assert.deepEqual(texts("a.sh", ["x=1 #yes"]), ["yes"]);
  });

  it("reads a comment on the line that opens a heredoc", () => {
    assert.deepEqual(texts("a.sh", ["cat <<EOF # yes", "# no", "EOF"]), ["yes"]);
  });

  it("ends a heredoc only on its word, with tabs stripped only after <<-", () => {
    assert.deepEqual(texts("a.sh", ["cat <<EOF", "\tEOF", "# no", "EOF", "# yes"]), ["yes"]);
    assert.deepEqual(texts("a.sh", ["cat <<-EOF", "# no", "\t\tEOF", "# yes"]), ["yes"]);
  });
});

describe("the header and the scope of what follows it", () => {
  it("joins header groups above each kind of preamble", () => {
    for (const [path, lines] of [
      ["a.py", ["# One.", "", "# Two.", "from os import path"]],
      ["a.mjs", ["// One.", "", "// Two.", '"use strict";']],
      ["a.sh", ["# One.", "", "# Two.", "set +x"]],
    ])
      assert.equal(read(path, lines)[0].length, 2, lines.at(-1));
  });

  it("does not join a group above code that only mentions import", () => {
    assert.deepEqual(
      brief(read("a.mjs", ["// One.", "", "// Two.", 'const x = await import("y");'])),
      [
        ["header", 1, 1, "One."],
        ["inline", 3, 3, "Two."],
      ],
    );
  });

  it("joins groups split by a line of spaces, but not a comment after code", () => {
    assert.deepEqual(brief(read("a.mjs", ["// One.", "   ", "// Two.", "", "x();"])), [
      ["header", 1, 3, "One.\nTwo."],
    ]);
    assert.deepEqual(brief(read("a.mjs", ["// One.", "", "x(); // two"])), [
      ["header", 1, 1, "One."],
      ["inline", 3, 3, "two"],
    ]);
  });

  it("does not join a line comment onto a block comment above it", () => {
    assert.deepEqual(brief(read("a.mjs", ["x();", "/* a */", "// b", "y();"])), [
      ["inline", 2, 2, "a"],
      ["inline", 3, 3, "b"],
    ]);
  });

  it("joins the prose lines of a block comment without its blank ones", () => {
    assert.deepEqual(texts("a.mjs", ["x();", "/**", " * One.", " *", " * Two.", " */"]), [
      "One.\nTwo.",
    ]);
  });

  it("gives a Python comment a doc scope only on its own line above a definition", () => {
    const scope = (lines) => read("a.py", lines).map((comment) => comment.scope);
    assert.deepEqual(scope(["x = 1  # a", "def f():", "    pass"]), ["inline"]);
    assert.deepEqual(scope(["x = 1", "# end"]), ["inline"]);
  });

  it("sees the next line of code only below a comment on its own line", () => {
    const next = (lines) => read("a.mjs", lines).map((comment) => comment.nextCode);
    assert.deepEqual(next(["x(); // a", "y();"]), [""]);
    assert.deepEqual(next(["x();", "// a", "y(); // b"]), ["y(); // b", ""]);
  });
});

describe("edges a second Stryker pass found", () => {
  it("reads a keyword on a new line after a name as the start of a regular expression", () => {
    assert.deepEqual(texts("a.js", ["x = b", "return /'/.test(s) // c"]), ["c"]);
  });

  it("reads a slash after a string as division", () => {
    assert.deepEqual(texts("a.js", ['const n = "10" / 2; // c']), ["c"]);
  });

  it("skips an unbalanced brace inside a template", () => {
    assert.deepEqual(texts("a.js", ["const t = `a { // no`; // c"]), ["c"]);
  });

  it("reads a block comment that opens with /*/", () => {
    assert.deepEqual(texts("a.js", ["x(); /*/ a */ // c"]), ["/ a", "c"]);
  });

  it("reads a heredoc with a one-letter word, and << with no word after it", () => {
    assert.deepEqual(texts("a.sh", ["cat <<E", "# no", "E", "# yes"]), ["yes"]);
    assert.deepEqual(texts("a.sh", ["echo << # c"]), ["c"]);
  });
});
