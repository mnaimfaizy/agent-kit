// Factory mode of the orchestrate skill (#522, ADRs 0039 and 0040): FACTORY.md and
// harnesses/factory.md hold the steps kept, the eight Outbox kinds and no `relay` or
// `waiting`; SKILL.md adds only the `--factory` invocation, its parsing rule and a pointer;
// and what the files say matches what the engine's checker, Snapshot writer and Rulings
// code do.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { FACTORY_MODE, HARNESSES } from "../.claude/skills/orchestrate/config.mjs";
import { OUTBOX_KINDS, RESULTS } from "../cli/src/factory/outbox/check.mjs";
import { MARKER_FILE, SNAPSHOT_FILE } from "../cli/src/factory/snapshot/write.mjs";

const SKILL_DIR = new URL("../.claude/skills/orchestrate/", import.meta.url);
const read = (path) => readFileSync(new URL(path, SKILL_DIR), "utf8");
const SKILL = read("SKILL.md");
const FACTORY = read("FACTORY.md");
const HARNESS = read("harnesses/factory.md");
const HARNESSES_MD = read("HARNESSES.md");
const DESIGN = read("DESIGN.md");
const DOC = readFileSync(new URL("../docs/factory/orchestrate.md", import.meta.url), "utf8");

/** The text of a `## ` section, up to the next one. */
const section = (text, heading) => {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `${heading} exists`);
  const rest = text.slice(start + heading.length + 2);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
};

describe("the invocation", () => {
  it("SKILL.md lists `--factory <snapshot dir>` in its argument hint and its invocations", () => {
    assert.match(SKILL.split("\n")[4], /--factory <snapshot dir>/);
    assert.match(section(SKILL, "## Invocations"), /^- `\/orchestrate --factory <snapshot dir>`:/m);
  });

  it("the parsing rule takes one path and no other argument, and says `--status` and `--resume` are not taken", () => {
    const invocations = section(SKILL, "## Invocations");
    const rule = invocations.split("\n").find((l) => l.startsWith("`--spec` takes exactly"));
    assert.match(rule, /`--factory` takes exactly one path, the Snapshot folder, and nothing else/);
    assert.match(rule, /`--status`, `--resume`/);
  });

  it("SKILL.md points at FACTORY.md and harnesses/factory.md, and names the marker refusal", () => {
    assert.match(
      SKILL,
      /Load \[FACTORY\.md\]\(FACTORY\.md\) and \[harnesses\/factory\.md\]\(harnesses\/factory\.md\) for `--factory/,
    );
    assert.match(section(SKILL, "## Invocations"), /refuses to run without the engine's marker/);
  });

  it("FACTORY.md refuses without the marker the engine writes", () => {
    const refuse = section(FACTORY, "## Refuse without the marker");
    assert.ok(refuse.includes(`${"<snapshot dir>"}/${MARKER_FILE}`));
    assert.match(refuse, /"agent_kit_factory": 1/);
    assert.match(refuse, /"engine": "orchestrate"/);
    assert.match(refuse, /There is no `--status`, no `--resume`/);
  });
});

describe("the steps kept", () => {
  it("keeps steps 1, 2, 5, 6 and 7, and drops 3, 4, 8, 9 and 10", () => {
    const kept = section(FACTORY, "## The steps kept");
    for (const n of [1, 2, 5, 6, 7])
      assert.match(kept, new RegExp(`^- \\*\\*Step ${n}\\. `, "m"), `step ${n}`);
    for (const n of [3, 4, 8, 9, 10])
      assert.doesNotMatch(kept, new RegExp(`^- \\*\\*Step ${n}\\. `, "m"), `step ${n}`);
    assert.match(kept, /no analysis \(3\), no Dispatch Plan and no "go" \(4/);
    assert.match(kept, /conflicts between branches \(8\)/);
    assert.match(kept, /no QA Delegation \(9/);
    assert.match(kept, /no close-out \(10/);
  });

  it("the steps it keeps are SKILL.md's own, under the names it gives them", () => {
    for (const [n, name] of [
      [1, "Read the config"],
      [2, "Open the run"],
      [5, "Dispatch a wave"],
      [6, "Run the loop"],
      [7, "Verify each report"],
    ]) {
      assert.ok(SKILL.includes(`\n### ${n}. ${name}\n`), `SKILL.md step ${n}`);
    }
  });

  it("step 7 drops its review bullet", () => {
    const kept = section(FACTORY, "## The steps kept");
    const seven = kept.split("\n").find((l) => l.startsWith("- **Step 7. "));
    assert.match(seven, /without its review bullet/);
    assert.match(seven, /the review Stage reviews the head, never you/);
  });
});

describe("the eight Outbox kinds", () => {
  it("the checker has exactly the eight", () => {
    assert.deepEqual(
      [...OUTBOX_KINDS],
      ["delegate", "message", "cancel", "push", "pr", "reply", "ruling", "result"],
    );
  });

  it("FACTORY.md has a row for each kind, and for no other", () => {
    const outbox = section(FACTORY, "## The Outbox");
    const rows = [...outbox.matchAll(/^\| `([a-z]+)` +\|/gm)].map((m) => m[1]);
    assert.deepEqual(rows, [...OUTBOX_KINDS]);
    assert.match(outbox, /\*\*eight kinds\*\* and no other/);
    assert.match(outbox, /nothing writes a label, an issue comment, a status or a merge/);
  });

  it("a refusal comes back in the next Snapshot and is not an Attempt", () => {
    const outbox = section(FACTORY, "## The Outbox");
    assert.match(outbox, /next Snapshot lists it under `refusals`/);
    assert.match(outbox, /A refusal is never an Attempt/);
  });

  it("the results the file names are the checker's", () => {
    const ending = section(FACTORY, "## Ending");
    for (const result of RESULTS) assert.match(ending, new RegExp(`\\*\\*\`${result}\`\\.`));
    assert.match(ending, /verified head/);
    assert.match(ending, /not a failed Attempt/);
    assert.match(ending, /released `question`|Claim is released `question`/);
  });
});

describe("the Snapshot and the Rulings", () => {
  it("FACTORY.md names the Snapshot's files, and that a read it lacks is a read the agent cannot make", () => {
    const snapshot = section(FACTORY, "## The Snapshot");
    for (const file of [MARKER_FILE, SNAPSHOT_FILE, "untrusted/*.md"])
      assert.ok(snapshot.includes(`\`${file}\``), file);
    assert.match(snapshot, /a read it lacks is a read you cannot make/);
  });

  it("a Ruling cites path:line@SHA, a tracker permalink, a check or run link, or an earlier Ruling, and no local output", () => {
    const rulings = section(FACTORY, "## Rulings");
    assert.match(rulings, /`path:line@SHA`/);
    assert.match(rulings, /tracker permalink/);
    assert.match(rulings, /check or Actions run link/);
    assert.match(rulings, /earlier Ruling's id/);
    assert.match(rulings, /Command output saved in your sandbox is \*\*not\*\* evidence/);
    assert.match(rulings, /review Stage\*\* holds each Ruling/);
  });

  it("Delegations are sibling sandboxes, never processes inside the Chief of Staff's", () => {
    assert.match(FACTORY, /\*\*sibling sandbox\*\*/);
    assert.match(HARNESS, /sibling sandbox/);
    assert.match(HARNESS, /never a process or a sub-agent inside this sandbox/);
  });
});

describe("no relay, no waiting", () => {
  for (const [name, text] of [
    ["FACTORY.md", FACTORY],
    ["harnesses/factory.md", HARNESS],
  ]) {
    it(`${name} never names the \`relay\` authority or a \`waiting\` Delegation`, () => {
      assert.doesNotMatch(text, /\brelay\b/i);
      assert.doesNotMatch(text, /\bwaiting\b/i);
    });
  }

  it("DESIGN.md says why factory mode never waits", () => {
    const why = section(DESIGN, "## Factory mode never waits");
    assert.match(why, /no `relay` run and no `waiting` Delegation/);
    assert.match(why, /`result: questions`/);
    assert.match(
      FACTORY,
      /\(DESIGN\.md#factory-mode-never-waits\)|DESIGN\.md#factory-mode-never-waits/,
    );
  });
});

describe("the harness row", () => {
  it("HARNESSES.md has one `factory` row, linking its file", () => {
    assert.match(HARNESSES_MD, /^\| `factory` +\|.*\(harnesses\/factory\.md\)/m);
    assert.equal(HARNESSES_MD.match(/^\| `factory` /gm).length, 1);
  });

  it("factory mode is no harness: the catalog leaves it out, and no config names it", () => {
    assert.equal(FACTORY_MODE, "factory");
    assert.ok(!Object.hasOwn(HARNESSES, "factory"));
  });

  it("harnesses/factory.md has the lines the other harness files have", () => {
    assert.match(HARNESS, /^- \*\*Id:\*\* `factory`$/m);
    assert.match(HARNESS, /^- \*\*Notify:\*\* \S/m);
    for (const heading of ["## Verbs", "## Limits", "## Check before use"])
      assert.ok(HARNESS.includes(`\n${heading}\n`), heading);
  });
});

describe("the docs", () => {
  it("docs/factory/orchestrate.md names the same eight kinds and the Snapshot's marker", () => {
    for (const kind of OUTBOX_KINDS) assert.ok(DOC.includes(`\`${kind}\``), kind);
    assert.ok(DOC.includes(MARKER_FILE));
  });
});
