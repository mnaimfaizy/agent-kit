// Contract for the config reader: file lookup, defaults, and named problems.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  CONFIG_FILES,
  excluder,
  readConfig,
  readLedger,
} from "../../../skills/comment-audit/config.mjs";

const repo = (files) => (path) => files[path] ?? null;
const yaml = (...lines) => readConfig(repo({ "comment-audit.config.yml": lines.join("\n") }));

const FULL = [
  "# a comment",
  "exclude:",
  "  - docs/generated/**   # built",
  "  - 'bundle.mjs'",
  "ledger: kept.json",
  "rules:",
  "  references:",
  "    severity: fail",
  "  history:",
  "    severity: warn",
  "  header-length:",
  "    severity: fail",
  "    max_lines: 12",
  "custom_rules:",
  "- name: no-todo",
  "  pattern: [TODO, FIXME]",
  "  scope: inline",
  "  message: File an issue.",
  "  severity: fail",
];

describe("max_tickets_per_run", () => {
  it("is 5 unless the config says otherwise", () => {
    assert.equal(readConfig(repo({})).config.max_tickets_per_run, 5);
    assert.equal(yaml("max_tickets_per_run: 2").config.max_tickets_per_run, 2);
  });
});

describe("lookup", () => {
  it("reads .yml, then .yaml, then .json", () => {
    assert.deepEqual(CONFIG_FILES, [
      "comment-audit.config.yml",
      "comment-audit.config.yaml",
      "comment-audit.config.json",
    ]);
    const json = JSON.stringify({ ledger: "from-json" });
    const both = {
      "comment-audit.config.yaml": "ledger: from-yaml",
      "comment-audit.config.json": json,
    };
    assert.equal(readConfig(repo(both)).config.ledger, "from-yaml");
    assert.equal(
      readConfig(repo({ "comment-audit.config.json": json })).config.ledger,
      "from-json",
    );
  });

  it("switches every rule off when there is no file", () => {
    const { path, config, problems } = readConfig(repo({}));
    assert.equal(path, null);
    assert.deepEqual(problems, []);
    assert.deepEqual(
      Object.values(config.rules.builtin).map((rule) => rule.severity),
      ["off", "off", "off", "off", "off"],
    );
    assert.deepEqual(config.rules.custom, []);
  });
});

describe("keys", () => {
  it("reads a full YAML config", () => {
    const { config, problems } = yaml(...FULL);
    assert.deepEqual(problems, []);
    assert.deepEqual(config.exclude, ["docs/generated/**", "bundle.mjs"]);
    assert.equal(config.ledger, "kept.json");
    assert.deepEqual(config.rules.builtin["header-length"], { severity: "fail", max_lines: 12 });
    assert.equal(config.rules.builtin.history.severity, "warn");
    const [rule] = config.rules.custom;
    assert.equal(rule.name, "no-todo");
    assert.equal(rule.scope, "inline");
    assert.ok("a fixme here".match(rule.regex));
  });

  it("gives a missing key its default", () => {
    const { config, problems } = yaml(
      "rules:",
      "  header-length:",
      "    severity: fail",
      "custom_rules:",
      "  - name: x",
      "    pattern: x",
    );
    assert.deepEqual(problems, []);
    assert.deepEqual(config.exclude, []);
    assert.equal(config.ledger, "comment-audit.ledger.json");
    assert.equal(config.rules.builtin["header-length"].max_lines, 8);
    assert.equal(config.rules.builtin.references.severity, "off");
    const [rule] = config.rules.custom;
    assert.deepEqual(
      [rule.scope, rule.severity, rule.message],
      ["any", "warn", 'matches the "x" rule'],
    );
  });
});

describe("a bad config", () => {
  const cases = [
    ["an unknown key", ["exclude: []", "rulez:"], /line 2: unknown key `rulez`/],
    [
      "a ticket cap of 0",
      ["max_tickets_per_run: 0"],
      /line 1: `max_tickets_per_run` must be a whole number above 0/,
    ],
    ["an unknown rule", ["rules:", "  dividers:"], /line 2: unknown key `rules\.dividers`/],
    [
      "an unknown severity",
      ["rules:", "  divider:", "    severity: error"],
      /line 3: `rules\.divider\.severity` must be off, warn or fail/,
    ],
    [
      "a failing restates-name",
      ["rules:", "  restates-name:", "    severity: fail"],
      /line 3: `rules\.restates-name\.severity` must be off or warn/,
    ],
    [
      "a cap that is no number",
      ["rules:", "  header-length:", "    max_lines: eight"],
      /line 3: `rules\.header-length\.max_lines` must be a whole number/,
    ],
    ["a rule with no mapping", ["rules:", "  divider: fail"], /line 2: `rules\.divider` must be/],
    ["an exclude that is no list", ["exclude: docs/**"], /line 1: `exclude` must be a list/],
    ["a custom rule with no pattern", ["custom_rules:", "  - name: x"], /line 2: .*`pattern`/],
    [
      "a broken regular expression",
      ["custom_rules:", "  - name: x", "    pattern: '/(/'"],
      /line 3: `custom_rules\[0\]\.pattern` is not a valid regular expression/,
    ],
    [
      "an unknown scope",
      ["custom_rules:", "  - name: x", "    pattern: x", "    scope: body"],
      /line 4: `custom_rules\[0\]\.scope` must be header, doc, inline or any/,
    ],
    ["a tab", ["rules:", "\tdivider:"], /line 2: indented with a tab/],
    ["a duplicate key", ["ledger: a", "ledger: b"], /line 2: duplicate key `ledger`/],
    ["a flow mapping", ["rules: {}"], /line 1: .*outside the YAML subset/],
    ["a line that is no key", ["rules"], /line 1: expected `key: value`/],
  ];
  for (const [what, lines, expected] of cases) {
    it(`names ${what} with its line`, () => {
      const { problems } = yaml(...lines);
      assert.match(problems.join("\n"), expected);
    });
  }

  it("names invalid JSON", () => {
    const { problems } = readConfig(repo({ "comment-audit.config.json": "{" }));
    assert.match(problems[0], /not valid JSON/);
  });

  it("names a bad value in JSON by its line", () => {
    const text = '{\n  "rules": {\n    "divider": { "severity": "loud" }\n  }\n}';
    const { problems } = readConfig(repo({ "comment-audit.config.json": text }));
    assert.match(problems[0], /line 3: `rules\.divider\.severity`/);
  });
});

describe("the ledger file", () => {
  const entry = { path: "a.mjs", fingerprint: "0123456789abcdef", reason: "why" };

  it("is empty when no ledger is set or the file is not there yet", () => {
    assert.deepEqual(readLedger(null, repo({})), { entries: [], problems: [] });
    assert.deepEqual(readLedger("kept.json", repo({})), { entries: [], problems: [] });
  });

  it("reads its entries", () => {
    const text = JSON.stringify({ entries: [entry] });
    assert.deepEqual(readLedger("kept.json", repo({ "kept.json": text })).entries, [entry]);
  });

  it("names a broken ledger", () => {
    const broken = [
      "{",
      "[]",
      '{"entries":[{"path":"a.mjs"}]}',
      '{"entries":[{"fingerprint":"0123456789abcdef"}]}',
      JSON.stringify({ entries: [entry, { path: "b.mjs" }] }),
    ];
    for (const text of broken) {
      const { problems } = readLedger("kept.json", repo({ "kept.json": text }));
      assert.match(problems[0], /^kept\.json: /);
    }
  });
});

describe("a value that could silently match nothing", () => {
  const custom = (pattern) => yaml("custom_rules:", "  - name: x", `    pattern: ${pattern}`);

  it("returns on a config that starts with a list item", () => {
    assert.match(yaml("- references").problems.join("\n"), /line 1: expected `key: value`/);
  });

  for (const [what, pattern] of [
    ["a regular expression with an unknown flag", "/TODO/g"],
    ["a regular expression cut short by an unquoted #", "/see #\\d+/"],
    ["a backslash in double quotes", '"/\\\\bTODO\\\\b/"'],
  ]) {
    it(`names ${what}`, () => {
      assert.match(custom(pattern).problems.join("\n"), /line 3: /);
    });
  }

  it("keeps a comma inside a quoted list item", () => {
    const { config, problems } = custom("['hello, world', \"b\"]");
    assert.deepEqual(problems, []);
    assert.ok("say hello, world".match(config.rules.custom[0].regex));
    assert.equal("hello".match(config.rules.custom[0].regex), null);
  });

  it("reads past a byte order mark", () => {
    assert.deepEqual(yaml("\uFEFFledger: a.json").problems, []);
  });
});

describe("the YAML it reads", () => {
  const rule = (...lines) => [
    "custom_rules:",
    "  - name: x",
    ...lines.map((line) => `    ${line}`),
  ];

  it("gives a key with nothing below it no value", () => {
    const { config, problems } = yaml("exclude:", "rules:", "  divider:", "ledger: kept.json");
    assert.deepEqual(problems, []);
    assert.deepEqual(config.exclude, []);
    assert.equal(config.rules.builtin.divider.severity, "off");
    assert.equal(config.ledger, "kept.json");
  });

  it("reads a key after a list at its own indent", () => {
    const { config, problems } = yaml("exclude:", "- a/**", "ledger: kept.json");
    assert.deepEqual(problems, []);
    assert.deepEqual(config.exclude, ["a/**"]);
    assert.equal(config.ledger, "kept.json");
  });

  it("reads the block under a key that has only a comment", () => {
    const { config, problems } = yaml("rules: # the rules", "  divider:", "    severity: warn");
    assert.deepEqual(problems, []);
    assert.equal(config.rules.builtin.divider.severity, "warn");
  });

  it("allows a comment after a closing quote", () => {
    const { config, problems } = yaml("ledger: 'kept.json'   # where");
    assert.deepEqual(problems, []);
    assert.equal(config.ledger, "kept.json");
  });

  it("keeps a backslash in single quotes", () => {
    const { config, problems } = yaml(...rule("pattern: '/\\bTODO\\b/'"));
    assert.deepEqual(problems, []);
    assert.ok("a TODO here".match(config.rules.custom[0].regex));
    assert.equal("TODOS".match(config.rules.custom[0].regex), null);
  });

  it("reads a double-quoted list item of several characters", () => {
    const { config, problems } = yaml(...rule('pattern: ["two words"]'));
    assert.deepEqual(problems, []);
    assert.ok("say two words".match(config.rules.custom[0].regex));
  });

  it("keeps a dash or a tab inside a value", () => {
    const { config, problems } = yaml(...rule("pattern: x", "message: use a - b\tor c"));
    assert.deepEqual(problems, []);
    assert.equal(config.rules.custom[0].message, "use a - b\tor c");
  });

  it("reads a file of only comments as an empty config", () => {
    assert.deepEqual(yaml("# nothing yet").problems, []);
  });

  const cases = [
    ["an unterminated quote", ["ledger: 'kept.json"], 1],
    ["text after a closing quote", ["ledger: 'a' b"], 1],
    ["a list in brackets left open", ["exclude: [a, b"], 1],
    ["an unreadable list item", ["exclude: ['a' b]"], 1],
    ["a backslash in a double-quoted list item", ['exclude: ["a\\b"]'], 1],
    ["a literal block", ["exclude: []", "ledger: |"], 2],
    ["a folded block", ["exclude: []", "ledger: >-"], 2],
    ["a key of two words", ["exclude: []", "my ledger: kept.json"], 2],
    ["a key with no space before its value", ["exclude: []", "ledger:kept.json"], 2],
    ["a key indented under a scalar", ["ledger: a", "  exclude: []"], 2],
    ["a list item indented under another", ["exclude:", "  - a", "    - b"], 3],
  ];
  for (const [what, lines, line] of cases) {
    it(`names ${what} by its line`, () => {
      assert.match(yaml(...lines).problems.join("\n"), new RegExp(`^line ${line}: `, "m"));
    });
  }
});

describe("a value it checks", () => {
  const pattern = (value) => yaml("custom_rules:", "  - name: x", `    pattern: ${value}`);

  it("matches the words of a list literally", () => {
    const { config, problems } = pattern("[C++]");
    assert.deepEqual(problems, []);
    assert.ok("in C++ here".match(config.rules.custom[0].regex));
    assert.equal("in C here".match(config.rules.custom[0].regex), null);
  });

  it("reads a ledger in a subdirectory", () => {
    const { config, problems } = yaml("ledger: docs/kept.json");
    assert.deepEqual(problems, []);
    assert.equal(config.ledger, "docs/kept.json");
  });

  const cases = [
    ["an empty list of words", pattern("[]"), 3],
    ["a blank word in a list", pattern("[a, ' ']"), 3],
    ["an empty pattern", pattern("'  '"), 3],
    ["an empty ledger", yaml("exclude: []", "ledger: ''"), 2],
    ["a ledger on a drive", yaml("ledger: C:/kept.json"), 1],
    ["a ledger above the repository, written with backslashes", yaml("ledger: '..\\kept.json'"), 1],
    ["a ledger that is the parent directory", yaml("ledger: .."), 1],
    ["a cap on a rule that has none", yaml("rules:", "  divider:", "    max_lines: 3"), 3],
    ["a negative ticket cap", yaml("max_tickets_per_run: -3"), 1],
    ["a ticket cap with text after it", yaml("max_tickets_per_run: 3x"), 1],
  ];
  for (const [what, { problems }, line] of cases) {
    it(`names ${what} by its line`, () => {
      assert.match(problems.join("\n"), new RegExp(`^line ${line}: `, "m"));
    });
  }
});

describe("the exclude globs", () => {
  const excluded = (glob, path) => excluder({ exclude: [glob] })(path);

  it("keeps * and ? within one directory, and ** across them", () => {
    assert.ok(excluded("src/*.mjs", "src/a.mjs"));
    assert.ok(!excluded("src/*.mjs", "src/deep/a.mjs"));
    assert.ok(excluded("src/**", "src/deep/a.mjs"));
    assert.ok(excluded("src/?.mjs", "src/a.mjs"));
    assert.ok(!excluded("src/?.mjs", "src/ab.mjs"));
    assert.ok(!excluded("src/?.mjs", "src//.mjs"));
  });

  it("matches every other character literally", () => {
    assert.ok(excluded("a.min.js", "a.min.js"));
    assert.ok(!excluded("a.min.js", "a-min.js"));
  });
});

describe("the JSON it reads", () => {
  const json = (text) => readConfig(repo({ "comment-audit.config.json": text }));

  it("reads lists, several keys and numbers", () => {
    const text = JSON.stringify({
      exclude: ["a/**", "b/**"],
      ledger: "kept.json",
      max_tickets_per_run: 12,
      rules: { references: { severity: "fail" }, "header-length": { max_lines: 10 } },
    });
    const { config, problems } = json(text);
    assert.deepEqual(problems, []);
    assert.deepEqual(config.exclude, ["a/**", "b/**"]);
    assert.equal(config.ledger, "kept.json");
    assert.equal(config.max_tickets_per_run, 12);
    assert.equal(config.rules.builtin.references.severity, "fail");
    assert.equal(config.rules.builtin["header-length"].max_lines, 10);
  });

  it("names a duplicate key by its line", () => {
    const { problems } = json('{\n  "ledger": "a",\n  "ledger": "b"\n}');
    assert.match(problems.join("\n"), /^line 3: /m);
  });
});

describe("the starter config", () => {
  const text = readFileSync(
    new URL("../../../skills/comment-audit/starter.config.yml", import.meta.url),
    "utf8",
  );
  const { config, problems } = readConfig(repo({ "comment-audit.config.yml": text }));

  it("reads with no problem", () => {
    assert.deepEqual(problems, []);
  });

  it("writes out every built-in rule, switched off, and adds no rule of its own", () => {
    for (const [name, settings] of Object.entries(config.rules.builtin)) {
      assert.match(text, new RegExp(`^  ${name}:\\n    severity: off$`, "m"), name);
      assert.equal(settings.severity, "off", name);
    }
    assert.deepEqual(config.rules.custom, []);
    assert.deepEqual(config.exclude, []);
  });
});
