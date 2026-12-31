/**
 * Contract suite for how `orchestrate` relays a red head to the original builder: the Chief of Staff
 * verifies and relays but never fixes, the relay carries check names and links as data, the
 * builder's brief points at the same section, and the owner claim matches the merged routing code.
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";

const ROUTE = new URL("../../../cli/src/ci-recovery/route.mjs", import.meta.url);
const read = (path) => readFileSync(new URL(`../../../skills/${path}`, import.meta.url), "utf8");
const SKILL = read("orchestrate/SKILL.md");
const BRIEF = read("orchestrate/BRIEF.md");

/** The text under `heading`, up to the next heading of its level or higher. */
function section(text, heading) {
  const lines = text.split("\n");
  const start = lines.indexOf(heading);
  assert.ok(start >= 0, `has the heading ${heading}`);
  const level = heading.indexOf(" ");
  const end = lines.findIndex(
    (line, i) => i > start && /^#+ /.test(line) && line.indexOf(" ") <= level,
  );
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

const relay = section(SKILL, "#### Relaying a red head");

describe("the relay", () => {
  test("step 6 sends a red head to the builder through this section", () => {
    assert.match(
      SKILL,
      /\*\*CI red on a building Delegation's head:\*\* relay it to that Delegation's builder, never fix it \(\[below\]\(#relaying-a-red-head\)\)/,
    );
  });

  test("the decision is the script's, and each of its answers has an action", () => {
    assert.match(relay, /node "<skill>\/relay\.mjs" check/);
    for (const answer of ["relay", "void-moved", "hold", "report", "refused"])
      assert.ok(relay.includes(`\`${answer}\`:`), `${answer} is handled`);
    assert.match(relay, /this section adds no rule of its own/);
  });

  test("the Chief of Staff diagnoses, patches, reruns, pushes and labels nothing", () => {
    assert.match(relay, /does not diagnose, patch, rerun a job, push or label/);
    assert.match(relay, /rerun nothing/);
  });

  test("a log line, step output or command is never copied into the message", () => {
    assert.match(relay, /A log line, step output or command is never copied into it/);
  });

  test("the builder diagnoses with fix-ci, edits inside its fence itself and never runs correct.mjs", () => {
    assert.match(relay, /`fix-ci` skill's diagnosis/);
    assert.match(relay, /does not run `correct\.mjs`/);
    assert.match(relay, /outside the fence is a Decision Request and nothing is changed/);
    assert.doesNotMatch(relay, /this relay is the ask/);
  });

  test("it names the exact commands that save the facts, and that statuses are not read", () => {
    assert.match(relay, /`commit-checks` operation/);
    assert.match(relay, /head-runs\.json/);
    assert.match(relay, /newest decides/);
    assert.match(relay, /never read as green/);
    const github = read("orchestrate/trackers/github.md");
    assert.match(github, /commits\/<sha>\/check-runs\?per_page=100" --paginate/);
    assert.match(github, /Commit statuses are not check runs/);
    assert.doesNotMatch(relay, /gh pr checks|gh api/);
  });

  test("a push is left to the existing rules for a moved head", () => {
    assert.match(relay, /rules for a moved head apply as written/);
    assert.doesNotMatch(relay, /set its building row back/);
  });

  test("the brief gives the builder the same route", () => {
    const item5 = BRIEF.split("\n").find((l) => l.startsWith("5. **Command routes.**"));
    assert.ok(item5.includes("(SKILL.md#relaying-a-red-head)"));
    assert.match(item5, /`fix-ci` skill \(diagnosis only/);
    assert.match(item5, /never runs `correct\.mjs` on a relay/);
    assert.doesNotMatch(item5, /as `--allow`/);
  });
});

describe("relay.mjs", () => {
  test("imports nothing but Node, so the skill runs without the Kit's sources", () => {
    const specifiers = [...read("orchestrate/relay.mjs").matchAll(/^import .* from "([^"]+)";$/gm)];
    assert.ok(specifiers.length > 0);
    for (const [, specifier] of specifiers) assert.match(specifier, /^node:/);
  });

  test("runs no write: no gh and no model", () => {
    const code = read("orchestrate/relay.mjs");
    assert.doesNotMatch(code, /spawnSync\("(?!git")/);
    assert.doesNotMatch(code, /writeFile|execSync|exec\(/);
  });
});

describe("no duplicate recovery", () => {
  test(
    "the owner comes from a trusted record only, as the text says",
    { skip: !existsSync(ROUTE) && "the routing code is not beside this skill" },
    async () => {
      const { resolveProvenance } = await import(ROUTE.href);
      const pr = { number: 7, draft: false, head: { repo: "o/r" }, base: { repo: "o/r" } };
      assert.equal(resolveProvenance(pr).owner.kind, "pull-request");
      const owned = resolveProvenance(pr, { orchestrate: { 7: "d1028" } });
      assert.equal(owned.owner.kind, "orchestrate-delegation");
    },
  );

  test("the text says plainly that nothing enforces it yet", () => {
    assert.match(relay, /nothing in the merged code writes that record from a run/);
    assert.match(relay, /no code stops ordinary recovery from also acting/);
  });
});
