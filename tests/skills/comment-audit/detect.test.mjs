// Contract for the detector: what each rule flags, and what the ledger silences.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { rulesFrom } from "../../../skills/comment-audit/config.mjs";
import { detect, fingerprint, suggestRules } from "../../../skills/comment-audit/detect.mjs";

const only = (name, settings = { severity: "fail" }) => rulesFrom({ rules: { [name]: settings } });
const custom = (rule) => rulesFrom({ custom_rules: [rule] });
const run = (lines, rules, ledger = [], path = "a.mjs") =>
  detect(path, lines.join("\n"), rules, ledger);
const at = (flags) => flags.map((flag) => [flag.rule, flag.line]);

describe("references", () => {
  const rules = only("references");

  it("flags issue, ADR and spec numbers inside comments", () => {
    const flags = run(
      [
        "const a = 1;",
        "// Fixes the case from #123.",
        "// As ADR 0010 says.",
        "// Required by spec #42.",
        "// See owner/repo#7 and ADR-0002.",
      ],
      rules,
    );
    assert.deepEqual(at(flags), [
      ["references", 2],
      ["references", 3],
      ["references", 4],
      ["references", 5],
      ["references", 5],
    ]);
    assert.equal(flags[0].severity, "fail");
    assert.equal(flags[0].match, "#123");
    assert.equal(flags[2].match, "spec #42");
  });

  it("ignores numbers in code, in URLs and in colour values", () => {
    const flags = run(
      ['const a = "#123";', "// https://example.com/page#12", "// the colour #1a2b3c"],
      rules,
    );
    assert.deepEqual(flags, []);
  });

  it("allows one `See ADR NNNN` line in a header, and no more", () => {
    const header = ["// Reads the file.", "// See ADR 0010.", "// See ADR 0011.", "", "run();"];
    assert.deepEqual(at(run(header, rules)), [["references", 3]]);
    assert.deepEqual(at(run(["run();", "// See ADR 0010."], rules)), [["references", 2]]);
  });
});

describe("references, written other ways", () => {
  const rules = only("references");

  it("flags an ADR number with no space, and not the word ADR alone", () => {
    assert.deepEqual(at(run(["x();", "// As ADR0010 says."], rules)), [["references", 2]]);
    assert.deepEqual(run(["x();", "// Follow the ADR process."], rules), []);
  });

  it("allows only a header line that is nothing but `See ADR NNNN`", () => {
    const header = (line) => run([line, "", "run();"], rules);
    assert.deepEqual(header("// See ADR0010"), []);
    assert.deepEqual(header("// See ADR 0010"), []);
    assert.deepEqual(at(header("// Also see ADR 0010.")), [["references", 1]]);
    assert.deepEqual(
      header("// See ADR 0010 and #5.").map((flag) => flag.match),
      ["ADR 0010", "#5"],
    );
  });

  it("covers only the line a hit ends on", () => {
    const [flag] = run(["x();", "// Kept for #5", "// on purpose."], rules);
    assert.deepEqual(flag.lines, [2]);
  });
});

describe("history", () => {
  const rules = only("history");

  it("flags comments that narrate what the code did before", () => {
    const flags = run(
      [
        "run();",
        "// Previously this retried.",
        "// It used to retry.",
        "// We no",
        "// longer retry.",
        "// Formerly `retry`.",
      ],
      rules,
    );
    assert.deepEqual(at(flags), [
      ["history", 2],
      ["history", 3],
      ["history", 4],
      ["history", 6],
    ]);
    assert.deepEqual(flags[2].lines, [4, 5]);
  });

  it("reads a phrase with more than one space in it", () => {
    const flags = run(["x();", "// We no  longer retry.", "// It  used  to retry."], rules);
    assert.deepEqual(at(flags), [
      ["history", 2],
      ["history", 3],
    ]);
    assert.deepEqual(run(["x();", "// The key is  used to sign."], rules), []);
  });

  it("does not read a purpose as history", () => {
    assert.deepEqual(run(["// The key is used to sign.", "// Ids are used to match."], rules), []);
  });
});

describe("header-length", () => {
  const header = (count) => [
    ...Array.from({ length: count }, (_, i) => `// line ${i}`),
    "",
    "x();",
  ];

  it("flags a header over the cap, which is 8 unless set", () => {
    const rules = only("header-length");
    assert.deepEqual(run(header(8), rules), []);
    const [flag] = run(header(9), rules);
    assert.equal(flag.rule, "header-length");
    assert.equal(flag.line, 1);
    assert.equal(flag.lines.length, 9);
    assert.match(flag.message, /9 lines.*8/);
  });

  it("takes the cap from max_lines, and leaves other long comments alone", () => {
    const rules = only("header-length", { severity: "warn", max_lines: 2 });
    assert.equal(run(header(3), rules)[0].severity, "warn");
    assert.deepEqual(run(["x();", "// a", "// b", "// c"], rules), []);
  });
});

describe("divider", () => {
  const rules = only("divider");

  it("flags separator lines in every comment style", () => {
    const flags = run(
      [
        "// ----",
        "a();",
        "// ── Helpers ──",
        "b();",
        "// === Setup",
        "c();",
        "/* ********** */",
        "d();",
        "////////////",
      ],
      rules,
    );
    assert.deepEqual(
      flags.map((flag) => flag.line),
      [1, 3, 5, 7, 9],
    );
    assert.equal(run(["#-----------", "x = 1"], rules, [], "a.py").length, 1);
    assert.equal(run(["###########", "x=1"], rules, [], "a.sh").length, 1);
  });

  it("leaves flags and arrows in prose alone", () => {
    assert.deepEqual(run(["// --base wins", "// a -> b", "// -- end of options"], rules), []);
  });

  it("flags a run at its shortest, and leaves shorter runs and runs inside prose alone", () => {
    assert.deepEqual(
      run(["x();", "// ==="], rules).map((flag) => flag.line),
      [2],
    );
    const prose = [
      "x();",
      "// a ---- b",
      "// == b",
      "// ~ 5 ms",
      "// _ b",
      "// *** b",
      "// ### b",
      "// ─ b",
      "// ---x",
    ];
    assert.deepEqual(run(prose, rules), []);
    assert.deepEqual(run(["x = 1", "# /// b"], rules, [], "a.py"), []);
  });
});

describe("restates-name", () => {
  const rules = only("restates-name", { severity: "warn" });

  it("flags a comment whose every word is in the next line's names, as a candidate", () => {
    const [flag] = run(["x();", "// The user name", "const userName = read();"], rules);
    assert.equal(flag.rule, "restates-name");
    assert.equal(flag.candidate, true);
    assert.equal(flag.severity, "warn");
    assert.deepEqual(
      run(["# Load users", "def load_user():", "    pass"], rules, [], "a.py").map((f) => f.line),
      [],
      "the top comment is a header, not a restatement",
    );
    assert.equal(
      run(["import os", "# Load users", "def load_user():", "    pass"], rules, [], "a.py").length,
      1,
    );
  });

  it("keeps quiet when the comment adds a word, or sits above no code", () => {
    assert.deepEqual(
      run(["x();", "// The user name, lowercased", "const userName = a;"], rules),
      [],
    );
    assert.deepEqual(run(["x();", "// user name", "", "const userName = a;"], rules), []);
  });

  it("ignores a, an, the and of, and splits names at capitals", () => {
    const flagged = (comment, code) => run(["x();", comment, code], rules).length;
    assert.equal(flagged("// The size of a file", "const fileSize = 0;"), 1);
    assert.equal(flagged("// Make an id", "const makeId = 0;"), 1);
    assert.equal(flagged("// The HTTP server", "const HTTPServer = 0;"), 1);
  });

  it("keeps quiet on a comment of two lines, of only small words, or with a word of its own", () => {
    const flagged = (comment, code) => run(["x();", ...comment, code], rules).length;
    assert.equal(flagged(["// The user", "// name"], "const userName = a;"), 0);
    assert.equal(flagged(["// The"], "const a = 1;"), 0);
    assert.equal(flagged(["// The user id"], "const userName = a;"), 0);
    assert.equal(flagged(["// Set its"], "const setIt = 1;"), 0);
  });
});

describe("repo-written rules", () => {
  const source = [
    "// TODO header",
    "",
    "x();",
    "/** TODO doc */",
    "function f() {",
    "  // todo inline",
    "  // mentions todos",
    "}",
  ];
  const rule = { name: "no-todo", pattern: ["TODO"], message: "File an issue.", severity: "fail" };

  it("matches words whole and in any case", () => {
    const flags = run(source, custom(rule));
    assert.deepEqual(at(flags), [
      ["no-todo", 1],
      ["no-todo", 4],
      ["no-todo", 6],
    ]);
    assert.equal(flags[0].message, "File an issue.");
    assert.equal(flags[0].severity, "fail");
  });

  it("matches a phrase across a wrapped line", () => {
    const flags = run(
      ["x();", "// for the time", "// being"],
      custom({ ...rule, pattern: "time being" }),
    );
    assert.deepEqual(flags[0].lines, [2, 3]);
  });

  it("flags nothing for a regular expression that matches an empty string", () => {
    const rules = custom({ ...rule, pattern: "/x*/" });
    assert.deepEqual(run(["y();", "// no letter after w here", "// x marks it"], rules).length, 1);
  });

  it("matches a regular expression written between slashes", () => {
    const rules = custom({ ...rule, pattern: "/TODO (header|doc)/" });
    assert.deepEqual(
      run(source, rules).map((flag) => flag.line),
      [1, 4],
    );
  });

  for (const [scope, line] of [
    ["header", 1],
    ["doc", 4],
    ["inline", 6],
  ]) {
    it(`looks only at ${scope} comments when scoped to them`, () => {
      assert.deepEqual(
        run(source, custom({ ...rule, scope })).map((flag) => flag.line),
        [line],
      );
    });
  }
});

describe("rules that are off", () => {
  it("flags nothing without any rule switched on", () => {
    const noisy = ["// ----", "// Previously #1, used to restate.", "x();"];
    assert.deepEqual(run(noisy, rulesFrom({})), []);
    assert.deepEqual(run(noisy, only("references", { severity: "off" })), []);
  });

  it("flags nothing for a repo-written rule switched off", () => {
    const rule = { name: "no-todo", pattern: "TODO", severity: "off" };
    assert.deepEqual(run(["x();", "// TODO later"], custom(rule)), []);
  });
});

describe("the order of hits", () => {
  it("is line order, whichever rule found them", () => {
    const rules = rulesFrom({
      rules: { references: { severity: "fail" }, history: { severity: "warn" } },
    });
    const flags = run(["x();", "// Previously this retried,", "// see #5."], rules);
    assert.deepEqual(at(flags), [
      ["history", 2],
      ["references", 3],
    ]);
  });
});

describe("the ledger", () => {
  const rules = only("references");
  const source = ["x();", "// Kept on purpose,", "// see #5."];

  it("silences a comment by path and fingerprint, ignoring spacing", () => {
    const entry = { path: "a.mjs", fingerprint: fingerprint("Kept  on purpose, see\n#5.") };
    assert.deepEqual(run(source, rules, [entry]), []);
    assert.equal(run(source, rules)[0].fingerprint, entry.fingerprint);
  });

  it("keeps the fingerprints ledgers already hold", () => {
    assert.equal(fingerprint("Kept on purpose, see #5."), "6feb48945d135989");
  });

  it("does not silence another file or a changed comment", () => {
    const print = fingerprint("Kept on purpose, see #5.");
    assert.equal(run(source, rules, [{ path: "b.mjs", fingerprint: print }]).length, 1);
    assert.equal(
      run(["x();", "// Kept on purpose, see #6."], rules, [{ path: "a.mjs", fingerprint: print }])
        .length,
      1,
    );
  });
});

describe("suggested rules", () => {
  const files = [
    { path: "a.mjs", text: "x();\n// HACK: one\ny();\n// HACK: two\n" },
    { path: "b.py", text: "x = 1\n# HACK: three\ny = 2  # once\n" },
  ];

  it("reports a frequent label that no rule covers, and flags nothing", () => {
    const rules = rulesFrom({});
    assert.deepEqual(suggestRules(files, rules, []), [
      { pattern: "HACK:", count: 3, example: { path: "a.mjs", line: 2 } },
    ]);
    assert.deepEqual(detect(files[0].path, files[0].text, rules, []), []);
  });

  it("reports only labels at the start that reach the minimum, most frequent first", () => {
    const text = [
      "x();",
      "// NOTE: a",
      "y();",
      "// NOTE: b",
      "z();",
      "// Why: a",
      "w();",
      "// Why: b",
      "v();",
      "// Why: c",
      "u();",
      "// Rare: once",
      "t();",
      "// plain words, see NOTE: here",
      "s();",
      "// plain",
      "r();",
      "// plain",
    ].join("\n");
    const found = suggestRules([{ path: "a.mjs", text }], rulesFrom({}), [], { minimum: 2 });
    assert.deepEqual(
      found.map((entry) => [entry.pattern, entry.count]),
      [
        ["Why:", 3],
        ["NOTE:", 2],
      ],
    );
  });

  it("drops a pattern a rule already covers", () => {
    const rules = custom({ name: "no-hack", pattern: "HACK", severity: "warn" });
    assert.deepEqual(suggestRules(files, rules, []), []);
  });
});

describe("numbers that are not references", () => {
  it("ignores a colour with a leading zero and an HTML entity", () => {
    assert.deepEqual(
      run(["x();", "// background is #000000", "// escaped as &#39;"], only("references")),
      [],
    );
  });
});
