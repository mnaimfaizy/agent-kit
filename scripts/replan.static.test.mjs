// The replan rules live once in cli/src/plan/replan.mjs and are copied into the two runtime
// scripts a workflow stages alone. Each copy must read every fixture the same way, and its
// functions must be the CLI's, character for character.
//
// See ADR 0064.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import * as branch from "../.github/agent-runtime/implement-branch.mjs";
import * as publish from "../.github/agent-runtime/implement-publish.mjs";
import * as cli from "../cli/src/plan/replan.mjs";

const cases = JSON.parse(readFileSync(new URL("./fixtures/replan/cases.json", import.meta.url)));
const FUNCTIONS = [
  "replanLimit",
  "decideScopeStop",
  "findActiveBranch",
  "planRecovery",
  "humanCommits",
  "recheckAttempt",
  "checkpointRef",
];
const copies = { "implement-branch.mjs": branch };
// implement-publish.mjs holds the same functions without exporting them all, so its source is read.
const publishSource = readFileSync(
  new URL("../.github/agent-runtime/implement-publish.mjs", import.meta.url),
  "utf8",
);
const cliSource = readFileSync(new URL("../cli/src/plan/replan.mjs", import.meta.url), "utf8");

/** The text of one top-level function or constant, from its doc comment to its closing line. */
function declaration(source, name) {
  const start = source.search(new RegExp(`^export (?:function|const) ${name}\\b`, "m"));
  assert.notEqual(start, -1, `${name} is not declared`);
  const rest = source.slice(start);
  const end = (rest.startsWith("export function") ? /\n}\n/ : /;\n/).exec(rest);
  return rest.slice(0, end.index + end[0].length);
}

/** What a fixture's input becomes: the lists of paths turn into the predicates the callers pass. */
function prepared(fn, input) {
  if (fn !== "decideScopeStop") return input;
  const { allowed, forbidden, ...rest } = input;
  return {
    ...rest,
    isAllowed: (path) => allowed.includes(path),
    isForbidden: (path) => forbidden.includes(path),
  };
}

describe("the fixtures hold every copy of the replan rules to the CLI's", () => {
  for (const c of cases) {
    it(c.name, () => {
      for (const [where, module] of [["cli/src/plan/replan.mjs", cli], ...Object.entries(copies)]) {
        assert.deepEqual(module[c.fn](prepared(c.fn, c.input)), c.expect, where);
      }
    });
  }
});

describe("the copies are the CLI's text", () => {
  for (const name of FUNCTIONS) {
    it(`${name} is the same in implement-branch.mjs and implement-publish.mjs`, () => {
      const original = declaration(cliSource, name);
      assert.equal(
        declaration(
          readFileSync(
            new URL("../.github/agent-runtime/implement-branch.mjs", import.meta.url),
            "utf8",
          ),
          name,
        ),
        original,
      );
      assert.equal(declaration(publishSource, name), original);
    });
  }

  it("the constants the functions read are the CLI's", () => {
    for (const line of [
      "export const DEFAULT_REPLAN_LIMIT = 2;",
      "const MAX_REPLAN_LIMIT = 10;",
      'const TIERS = ["low", "medium", "high"];',
    ]) {
      assert.ok(cliSource.includes(line), line);
      assert.ok(publishSource.includes(line), `publish: ${line}`);
    }
  });

  it("the runtime exports what the fixtures run", () => {
    for (const name of FUNCTIONS) assert.equal(typeof branch[name], "function", name);
  });
});
