// The workflow's form, its little power, the programs its script may start,
// and what the pull request's bytes may reach in it. Read as text.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { PARSED, STEP, TEXT } from "./release-approval-compare-fixtures.mjs";

const TOOL = readFileSync(
  fileURLToPath(new URL("./release-approval.mjs", import.meta.url)),
  "utf8",
);
const SCRIPT = STEP.run;
const CODE = SCRIPT.replace(/^ *#.*\n/gm, "");
const constant = (name) => new RegExp(`^readonly ${name}=(.*)$`, "m").exec(SCRIPT)[1];
const plain = (text) => text.replace(/^'(.*)'$/, "$1");

const PROGRAMS = ["cmp", "gh", "grep", "jq", "mktemp", "sed", "stat"];
const BUILTINS = [
  ...["[", "[[", "case", "declare", "echo", "esac", "exec", "exit", "export", "for"],
  ...["local", "mapfile", "printf", "readonly", "return", "set", "shift", ":", "true"],
];

test("the workflow is called alone, with no input, secret or output", () => {
  assert.deepEqual(Object.keys(PARSED).sort(), ["jobs", "name", "on", "permissions"]);
  assert.deepEqual(PARSED.on, { workflow_call: null });
  assert.doesNotMatch(TEXT, /\bsecrets\b|\binputs\b|\bvars\./);
});

test("it has one job with one step, no condition, no action and no right but to read", () => {
  assert.deepEqual(PARSED.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(PARSED.jobs), ["compare"]);
  const { steps, ...job } = PARSED.jobs.compare;
  assert.deepEqual(
    { ...job, "timeout-minutes": Number(job["timeout-minutes"]) },
    { "runs-on": "ubuntu-latest", "timeout-minutes": 5, permissions: { contents: "read" } },
  );
  assert.equal(steps.length, 1);
  assert.deepEqual(Object.keys(STEP).sort(), ["env", "name", "run", "shell"]);
  assert.equal(STEP.shell, "bash");
  assert.doesNotMatch(TEXT, /continue-on-error|checkout/);
});

test("four values reach the script, each through env, and no expression stands in it", () => {
  assert.deepEqual(STEP.env, {
    GH_TOKEN: "${{ github.token }}",
    HEAD_SHA: "${{ github.event.pull_request.head.sha }}",
    BASE_REF: "${{ github.event.pull_request.base.ref }}",
    DEFAULT_BRANCH: "${{ github.event.repository.default_branch }}",
  });
  assert.equal(TEXT.match(/\$\{\{/g).length, 4);
  assert.ok(!SCRIPT.includes("${{"));
  assert.ok(SCRIPT.startsWith("set -euo pipefail\nexport LC_ALL=C\n"));
  const runner = [...new Set(CODE.match(/\b(?:GITHUB|RUNNER|ACTIONS)_\w+/g))].sort();
  assert.deepEqual(runner, [
    ...["GITHUB_EVENT_NAME", "GITHUB_REPOSITORY", "GITHUB_SHA", "GITHUB_STEP_SUMMARY"],
    ...["GITHUB_WORKFLOW_REF", "RUNNER_TEMP"],
  ]);
});

const KEYWORDS = new Set("if then elif else fi while do done ! { }".split(" "));

/** The first word of each command, also in `$( … )`, in the shell forms the script uses. */
function commandsOf(code) {
  const found = new Set();
  let at = 0;
  const upTo = (sign) => {
    const end = code.indexOf(sign, at);
    assert.ok(end >= 0, `no ${sign} after: ${code.slice(at, at + 40)}`);
    at = end + sign.length;
  };
  const substitution = () => {
    at += 1;
    if (code[at] === "'") {
      at += 1;
      upTo("'");
    } else if (code.startsWith("((", at)) upTo("))");
    else if (code[at] === "(") {
      at += 1;
      commands(")");
    } else if (code[at] === "{") {
      for (at += 1; code[at] !== "}";) piece();
      at += 1;
    }
  };
  const piece = () => {
    assert.ok(at < code.length && code[at] !== "`", "a form that this reader does not know");
    if (code[at] === "\\") at += 2;
    else if (code[at] === "$") substitution();
    else if (code[at] === "'") {
      at += 1;
      upTo("'");
    } else if (code[at] === '"') {
      at += 1;
      while (code[at] !== '"') {
        if (code[at] === "\\") at += 2;
        else if (code[at] === "$") substitution();
        else at += 1;
      }
      at += 1;
    } else at += 1;
  };
  const word = () => {
    const start = at;
    while (at < code.length && !/[\s;|&()<>]/.test(code[at])) piece();
    const text = code.slice(start, at);
    if (text.endsWith("=") && code[at] === "(") {
      for (at += 1; code[at] !== ")";) piece();
      at += 1;
    }
    return text;
  };
  function commands(end) {
    let first = true;
    const patterns = () => {
      at += /^\s*/.exec(code.slice(at))[0].length;
      if (!code.startsWith("esac", at)) upTo(")");
    };
    while (at < code.length) {
      const sign = code[at];
      if (sign === end) {
        at += 1;
        return;
      }
      if (code.startsWith(";;", at)) {
        at += 2;
        patterns();
        first = true;
      } else if (sign === "#") {
        at += /^.*/.exec(code.slice(at))[0].length;
      } else if (/[\n;|&()]/.test(sign)) {
        at += 1;
        first = true;
      } else if (/[<>]/.test(sign)) {
        at += /^[<>]+&? */.exec(code.slice(at))[0].length;
        word();
      } else if (/\s/.test(sign)) at += 1;
      else if (sign === "\\" && code[at + 1] === "\n") at += 2;
      else {
        const text = word();
        assert.notEqual(text, "", code.slice(at, at + 40));
        if (!first || KEYWORDS.has(text) || /^\w+(?:\[\w+\])?\+?=/.test(text)) continue;
        if (code.startsWith("() {", at)) {
          at += 4;
          continue;
        }
        found.add(text);
        first = false;
        if (text === "[[") upTo(" ]]");
        if (text === "case") {
          upTo(" in\n");
          patterns();
          first = true;
        }
      }
    }
    assert.equal(end, undefined);
  }
  commands();
  return found;
}

const functions = [...CODE.matchAll(/^(\w+)\(\) \{/gm)].map((match) => match[1]);

test("the script starts no other program than these", () => {
  const known = new Set([...BUILTINS, ...functions]);
  const others = (code) => [...commandsOf(code)].filter((word) => !known.has(word)).sort();
  assert.deepEqual(others(CODE), PROGRAMS);
  for (const planted of [
    "curl x",
    'x="$(curl x)"',
    'x="a ${y:-$(curl x)}"',
    "if curl x; then :; fi",
    "true | curl",
    "gh x || curl x",
    "case a in\n  a) curl x ;;\nesac",
    "while ! curl x; do :; done",
    'A=1 curl "x"',
    "f() {\n  curl\n}",
    "[[ a = b ]] && curl",
    "mapfile -t x < <(curl)",
  ]) {
    assert.ok(others(`${CODE}\n${planted}\n`).includes("curl"), planted);
  }
  assert.ok(CODE.includes("\nexec 2>/dev/null\n"));
  assert.equal(CODE.match(/\bexec\b/g).length, 1);
});

test("GitHub is only read, through these three calls", () => {
  const calls = CODE.replace(/\\\n\s*/g, "")
    .match(/^.*\bgh .*$/gm)
    .map((line) => line.trim());
  assert.deepEqual(calls, [
    'gh api --method GET "repos/${REPOSITORY[$1]}$2" > "$work/answer" || refuse read',
    'gh api --method GET "repos/${REPOSITORY[$1]}/git/trees/$2$3" > "$listing" || refuse read',
    "gh api --method GET -H 'Accept: application/vnd.github.raw' " +
      '"repos/${REPOSITORY[$1]}/git/blobs/${2% *}" > "$bytes" || refuse read',
  ]);
  assert.match(
    CODE,
    /^declare -rA REPOSITORY=\(\[own\]="\$GITHUB_REPOSITORY" \[kit\]=mnaimfaizy\/agent-kit\)$/m,
  );
  assert.equal(constant("KIT_ID"), "1339324633");
});

test("a file of the pull request is only ever named as data", () => {
  // Every use of `$bytes`, the one name such a file has: the last operand of a
  // reading program, or an argument of a function that hands it on so.
  const uses = CODE.split("\n")
    .filter((line) => /\$\{?(?:bytes|mine)\b/.test(line))
    .map((line) => line.trim());
  const allowed = [
    /^if \[ -e "\$bytes" \]; then return; fi$/,
    /^"repos\/[^"]+" > "\$bytes" \|\| refuse read$/,
    /^size="\$\(stat -c %s "\$bytes"\)" \|\| refuse read$/,
    /^line_in "\$bytes" "\$(?:CHECK|AUDIT)"$/,
    /^sed -E "s\|\^\(\$CALLS\$CHECK@v\)\$VERSION\\\$\|\\1\|" "\$bytes" > "\$work\/caller-(?:after|before)" \|\| refuse read$/,
    /^version="\$\(jq -s '[^']*' "\$bytes"\)" \|\| refuse approval$/,
    /^state="\$\(jq -rs '[^']*' "\$bytes"\)" \|\| refuse published$/,
    /^mine="\$bytes"$/,
    /^cmp -s "\$mine" "\$bytes" \|\| refuse differs$/,
  ];
  assert.deepEqual(
    uses.filter((line) => !allowed.some((form) => form.test(line))),
    [],
  );
  assert.ok(uses.length >= 13);
  // In the two functions that are handed one, `$1` is the file.
  assert.ok(CODE.includes('count="$(grep "$2" -e "$3" "$1")" || status=$?'));
  assert.ok(
    CODE.includes('line="$(sed -nE "s|^$CALLS$2@v($VERSION)\\$|\\1|p" "$1")" || refuse read'),
  );
  // No option of jq, sed or grep takes its program or its patterns from a file.
  assert.doesNotMatch(
    CODE,
    /\b(?:jq|sed|grep) [^\n]*(?:--from-file|--file|--slurpfile|--rawfile|\s-\w*f\b)/,
  );
  // A jq filter in double quotes takes one constant of the script.
  const filters = [...CODE.matchAll(/jq -\w+ "([^\n]*?)" "\$work/g)].map((match) => match[1]);
  assert.deepEqual(filters, ["if length == 1 then .[0] | $3 else empty end"]);
  assert.deepEqual(
    [...CODE.matchAll(/^\s*value_of (\S+) ("[^"]*"|\S+) ('[^']*'|\S+) /gm)].map((m) => m[3]),
    [
      `'"\\(.sha) \\(.tree.sha)"'`,
      ".merge_base_commit.sha",
      `'"\\(.id) \\(.full_name)"'`,
      `'"\\(.ref) \\(.object.type) \\(.object.sha)"'`,
    ],
  );
});

test("the seven paths, the limits and the version's form are the tool's", () => {
  const verifier = /^const VERIFIER_PATHS = \[([^\]]*)\];/m.exec(TOOL)[1];
  const paths = [...verifier.matchAll(/"([^"]+)"/g)].map((match) => `verifier/${match[1]}`);
  const listed = /^readonly SET_FILES=\(([^)]*)\)$/m.exec(SCRIPT)[1].trim().split(/\s+/);
  assert.deepEqual(listed, ["approval.json", "expected.json", ...paths]);
  const limit = (name) =>
    new RegExp(`^const ${name} = ([\\d *]+);$`, "m")
      .exec(TOOL)[1]
      .split("*")
      .reduce((product, factor) => product * Number(factor), 1);
  assert.equal(Number(constant("MAX_APPROVAL")), limit("MAX_APPROVAL"));
  assert.equal(Number(constant("MAX_FILE")), limit("MAX_FILE"));
  assert.equal(Number(constant("MAX_CALLER")), 64 * 1024);
  assert.equal(Number(constant("MAX_AUDIT_CALLER")), 1024 * 1024);
  const form = /^const PIN_VERSION = \/\^(.*)\$\/;$/m.exec(TOOL)[1];
  const posix = form.replaceAll("\\d", "[0-9]").replaceAll("(?:", "(");
  assert.equal(plain(constant("VERSION")), posix);
  assert.equal(constant("PUBLISHED"), /^const PUBLISHED = "(.*)";$/m.exec(TOOL)[1]);
});

test("nothing is printed but by the one function, and only versions and a commit vary", () => {
  assert.equal(CODE.match(/\becho\b/g).length, 1);
  assert.equal(CODE.match(/\bprintf\b/g).length, 1);
  const varied = [...CODE.matchAll(/^\s*say \w+ "([^\n]*)"(?: \|\| exit 1)?$/gm)].map((m) => m[1]);
  assert.equal(varied.length, CODE.match(/^\s*say \w+ /gm).length);
  const names = new Set(varied.flatMap((text) => text.match(/\$\w+/g) ?? []));
  assert.deepEqual([...names].sort(), ["$1", "$line", "$main", "$new_check", "$pin", "$version"]);
  const words = [...CODE.matchAll(/\brefuse (\S+)/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(words)].sort(), [
    ...["approval", "caller", "differs", "event", "pin", "published", "read", "set-files"],
    ...["unpublished", "version", "withdrawn"],
  ]);
});
