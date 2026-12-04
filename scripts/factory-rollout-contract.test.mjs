// Contract for the Rollout phases guide (#525, spec #500): the guide's phase
// values and bars are read from the docs and held to the code, `PHASES`,
// `STAGED_BAR` and `SHADOW_BAR`, and to the config `init --factory` writes. The
// Agent-kit page is held to its shape: a table ready to fill, the proving plan
// and the seven drills as a checklist. No network, no `gh`.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { renderConfig } from "../cli/src/factory/init/blueprint.mjs";
import { SHADOW_BAR } from "../cli/src/factory/report/gate-section.mjs";
import { matchPhase, PHASES, STAGED_BAR } from "../cli/src/factory/report/rollout.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(repoRoot, p), "utf8");
const guide = read("docs/factory/rollout.md");
const agentKit = read("docs/factory/rollout-agent-kit.md");

const cells = (line) =>
  line
    .split("|")
    .slice(1, -1)
    .map((c) => c.trim());
const rows = (text) => text.split("\n").filter((l) => l.startsWith("|"));

/** The guide's phase table: `| 0 Installed | off | `low` | `shadow` | `[low]` |`. */
function guidePhases() {
  return rows(guide)
    .map(cells)
    .filter((c) => /^\d /.test(c[0]) && c.length === 5)
    .map(([phase, kill, plan, mode, tiers]) => ({
      phase: Number(phase.split(" ")[0]),
      name: phase.replace(/^\d /, ""),
      // The guide says on/off; the code holds the variable's value as a string.
      kill: kill === "on" ? "true" : kill === "off" ? "false" : kill,
      plan: plan.replaceAll("`", ""),
      mode: mode.replaceAll("`", ""),
      tiers: tiers
        .replaceAll(/[`[\]]/g, "")
        .split(",")
        .map((t) => t.trim()),
    }));
}

describe("the guide's phase values", () => {
  it("are the code's, row for row", () => {
    assert.deepEqual(
      guidePhases(),
      PHASES.map((p) => ({ ...p, tiers: [...p.tiers] })),
    );
  });

  it("each match the phase the report names for them", () => {
    for (const p of guidePhases()) {
      const m = matchPhase({
        killSwitch: p.kill,
        planApproval: p.plan,
        mergeMode: p.mode,
        autoTiers: p.tiers,
      });
      assert.equal(m.phase, p.phase, `phase ${p.phase}`);
    }
  });

  it("start from what init --factory writes: Phase 1's values, the Kill switch off", () => {
    const config = JSON.parse(
      renderConfig(read("examples/factory/factory-config.json"), { notify: [] }),
    );
    const effective = {
      planApproval: config.plan_approval,
      mergeMode: config.merge.mode,
      autoTiers: config.merge.auto_tiers,
    };
    assert.equal(matchPhase({ ...effective, killSwitch: "false" }).phase, 0);
    assert.equal(matchPhase({ ...effective, killSwitch: "true" }).phase, 1);
    assert.match(guide, /Kill switch off, which is Phase 0/);
  });
});

describe("the guide's bars", () => {
  const pct = (x) => `${Math.round(x * 100)}%`;

  it("1 to 2 states the code's numbers", () => {
    const line = guide.split("\n").find((l) => l.startsWith("- **1 to 2:**"));
    assert.ok(line, "a 1 to 2 bar");
    for (const want of [
      `at least ${STAGED_BAR.terminal} terminal tasks`,
      `at least ${STAGED_BAR.days} days`,
      `merge rate at least ${pct(STAGED_BAR.merge_rate)}`,
      `first-pass success at least ${pct(STAGED_BAR.first_pass)}`,
      `escalation rate at most ${pct(STAGED_BAR.escalation)}`,
      "revert rate 0",
    ]) {
      assert.ok(line.includes(want), `1 to 2 says "${want}"`);
    }
  });

  it("2 to 3 and 3 to 4 state the shadow bar's numbers", () => {
    for (const lead of ["- **2 to 3:**", "- **3 to 4:**"]) {
      const line = guide.split("\n").find((l) => l.startsWith(lead));
      assert.ok(line, lead);
      assert.ok(line.includes(`at least ${SHADOW_BAR.decisions} decisions`), lead);
      assert.ok(line.includes(`at least ${SHADOW_BAR.days} days`), lead);
      assert.ok(line.includes(`${SHADOW_BAR.revert_days} days`), lead);
    }
  });

  it("names who moves a phase and what sends it back", () => {
    assert.match(guide, /Guarded-path approver/);
    assert.match(guide, /\*\*The owner\*\* turns the Kill switch on/);
    assert.match(guide, /trailing 30-day/);
    assert.match(guide, /only the trip demotes by itself/i);
  });
});

describe("the Agent-kit page", () => {
  const table = rows(agentKit)
    .map(cells)
    .filter((c) => /^\d to \d$/.test(c[0]));

  it("has a row per bar, each naming its factory report --json command", () => {
    assert.deepEqual(
      table.map((c) => c[0]),
      ["0 to 1", "1 to 2", "2 to 3", "3 to 4"],
    );
    for (const c of table) {
      assert.match(c[1], /factory report .*--json/, `${c[0]} names its command`);
      // 0 to 1 has no bar and no window; the others name the window `--since` stands in for.
      if (c[0] !== "0 to 1") assert.match(c[1], /--since/, `${c[0]} names its window`);
    }
  });

  it("writes out the fastapi_rbac proving plan", () => {
    for (const re of [
      /fastapi_rbac/,
      /on Linux with \[the host recipe\]/,
      /Reached Phase 3\*\* on Linux/,
      /at least 5 gate merges/,
      /structural parity/i,
      /preview marker/,
    ]) {
      assert.match(agentKit, re);
    }
  });

  it("keeps the columns a maintainer fills in", () => {
    const header = rows(agentKit)
      .map(cells)
      .find((c) => c[0] === "Bar");
    assert.deepEqual(header.slice(2), [
      "Date reached",
      "`factory report --json` output",
      "Pull request that moved the phase",
    ]);
  });

  it("lists the seven drills as a checklist", () => {
    const items = agentKit.split("\n").filter((l) => /^- \[ \] \*\*Drill \d:/.test(l));
    assert.equal(items.length, 7);
    for (const name of [
      "restart mid-build",
      "sleep during a Claim",
      "drain on stop",
      "Engine lease refusal",
      "answered Decision Request",
      "Kill switch drain",
      "`factory:paused` cancel",
    ]) {
      assert.ok(
        items.some((l) => l.includes(name)),
        name,
      );
    }
  });
});

describe("the links", () => {
  it("report.md and setup.md point at the guide, and the guide at the Agent-kit page", () => {
    assert.match(read("docs/factory/report.md"), /\]\(rollout\.md\)/);
    assert.match(read("docs/factory/setup.md"), /\]\(rollout\.md\)/);
    assert.match(guide, /\]\(rollout-agent-kit\.md\)/);
  });
});
