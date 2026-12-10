/**
 * Contract suite for what `orchestrate` tells a Delegation that has to merge
 * the default branch into its branch: steps 8 and 10 send it to the
 * `resolve-merge-conflicts` skill, its brief names that skill and the paths it
 * may change, and each way the skill can end has somewhere to go in the run.
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";

const SKILLS = new URL("../../../skills/", import.meta.url);
const read = (path) => readFileSync(new URL(path, SKILLS), "utf8");

const SKILL = read("orchestrate/SKILL.md");
const BRIEF = read("orchestrate/BRIEF.md");
const NAME = "`resolve-merge-conflicts`";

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

/** The one line of `text` that starts with `start`. */
function line(text, start) {
  const found = text.split("\n").filter((l) => l.startsWith(start));
  assert.equal(found.length, 1, `one line starts with ${start}`);
  return found[0];
}

const step8 = section(SKILL, "### 8. Find conflicts between finished branches");
const step10 = section(SKILL, "### 10. Close out");
const merging = section(SKILL, "#### Merging the default branch in");
const option2 = line(step10, "2. **The Delegation merges the default branch in**");

describe("steps 8 and 10 send the merge to the skill", () => {
  test("step 8 has the Delegation follow it when it merges the default branch in", () => {
    assert.match(
      line(step8, "For each pair of verified branches"),
      /merge the default branch into its own branch afterwards, following `resolve-merge-conflicts`/,
    );
  });

  test("step 10's conflict and its option 2 both have the Delegation follow it", () => {
    assert.ok(line(step10, "2. **The merge:**").includes(`following ${NAME}`));
    assert.ok(option2.includes(NAME));
  });

  test("both link to the one section that says how", () => {
    const link = "(#merging-the-default-branch-in)";
    assert.ok(step8.split("#### ")[0].includes(link), "step 8 links it");
    assert.ok(line(step10, "2. **The merge:**").includes(link), "step 10's conflict links it");
    assert.ok(option2.includes(link), "step 10's option 2 links it");
  });

  test("the new head still goes back to step 7, and QA for the old head is void", () => {
    assert.match(
      step8,
      /new head: the branch goes back to step 7, and any QA for its old head is `void`/,
    );
    assert.match(
      option2,
      /new head: the row goes back to step 7, and any QA for the old head is `void`/,
    );
    assert.match(merging, /goes back to step 7/);
  });
});

describe("what the Delegation is told", () => {
  test("its brief names the skill and the paths it may change", () => {
    const item = line(BRIEF, "5. **Command routes.** How to commit");
    assert.ok(item.includes(NAME), "names the skill");
    assert.match(item, /the paths it may change: the globs of its scope fence \(item 4\)/);
  });

  test("the message that sends it to merge names the skill and the paths too", () => {
    assert.match(merging, /names the skill, the base .* and the paths it may change/);
    assert.match(merging, /`--path`/);
  });
});

describe("each way the skill ends has somewhere to go", () => {
  test("`needs-decision` is a Decision Request, or a Ruling under the evidence bar", () => {
    const item = line(merging, "- **`needs-decision`:**");
    assert.match(item, /Decision Request/);
    assert.match(item, /\[BRIEF\.md\]\(BRIEF\.md#decision-request\)/);
    assert.match(item, /in an autonomous run.*Ruling/);
    assert.match(item, /\[the evidence bar\]\(#autonomous-runs\)/);
  });

  test("`wider-paths` is the human's, never a Ruling", () => {
    const item = line(merging, "- **`wider-paths`:**");
    assert.match(item, /Decision Request/);
    assert.match(item, /never a Ruling/);
  });

  test("a merge with no conflict is still made, since the skill makes none", () => {
    assert.match(line(merging, "- **`clean`:**"), /`git merge/);
  });

  test("a branch that already holds the base has nothing to merge", () => {
    assert.match(line(merging, "- **`up-to-date`:**"), /nothing to merge/);
  });

  test("a run that ends with no result is a Decision Request", () => {
    assert.match(
      line(merging, "When the skill cannot run or ends with no result"),
      /Decision Request/,
    );
  });

  test("the skill's one test command leaves out the known failures", () => {
    assert.match(merging, /one test command, which has to exit 0.*`&&`.*known failure/);
  });

  const resolver = new URL("resolve-merge-conflicts/RESULT.md", SKILLS);

  test(
    "every result the skill's schema allows is handled",
    { skip: !existsSync(resolver) && "resolve-merge-conflicts is not beside this skill" },
    () => {
      const schema = readFileSync(resolver, "utf8").match(/"result": \{ "enum": (\[[^\]]*\]) \}/);
      assert.ok(schema, "RESULT.md's schema lists the results");
      for (const result of JSON.parse(schema[1])) line(merging, `- **\`${result}\`:**`);
    },
  );
});
