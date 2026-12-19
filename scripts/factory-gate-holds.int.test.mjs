// The merge gate's holds on pull request state, through the sweep shell on both
// Factory engines (the Workflow engine's dispatch and the Orchestrate engine's
// in-process merge): a draft, partial work, high risk, required evidence not
// met and text written for another head hold in every mode that could merge,
// a changed head is judged again, and a mode that does not merge still does
// not. The same fixture merges when nothing holds, so each case is the one
// fact that differs. Nothing reaches GitHub.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { createLocalEngine } from "../cli/src/factory/engine/local-engine.mjs";
import { createWorkflowEngine } from "../cli/src/factory/engine/workflow-engine.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";
import { kitBody } from "./fixtures/factory/gate/kit-body.mjs";

const STAGES = ["plan", "build", "review", "qa", "security", "resolve", "review-respond"];
const BOT = "github-actions[bot]";
const H = "a".repeat(40);
const OLD = "b".repeat(40);
const NOW = Date.parse("2026-12-03T00:00:00Z");
const fixture = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/factory/sweep/gate-on-with-no-trip-dispatches-the-merge.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const record = JSON.parse(
  readFileSync(new URL("./fixtures/evidence/records/verified.json", import.meta.url), "utf8"),
);
const onThisHead = { ...structuredClone(record), head: { ...record.head, revision: H } };

function baseTracker({ pull = {}, files, issueLabels, engineName = "workflow" } = {}) {
  const calls = [];
  const stored = [];
  const issue = structuredClone(fixture.read.issues[0]);
  if (issueLabels) issue.labels = [...issue.labels, ...issueLabels];
  const gate = fixture.read.gate.byIssue["7"];
  for (const c of issue.comments)
    c.body = c.body.replace("engine=workflow", `engine=${engineName}`);
  return {
    calls,
    stored,
    readState: () => ({ issues: [structuredClone(issue)], truncated: [] }),
    readHeadStatuses: () => structuredClone(fixture.read.statuses),
    readPull: () => ({
      ...structuredClone(gate.pull),
      draft: false,
      body: kitBody({ head: pull.head ?? gate.pull.head }),
      ...(files ? { files } : {}),
      ...pull,
    }),
    readComments: () => structuredClone(stored),
    readFile: () => gate.rulesText,
    readCompare: () => ({ aheadBy: 1, behindBy: 0, files: [] }),
    readRequiredContexts: () => gate.required,
    readChecks: (expr) => ({ state: "success", contexts: gate.headChecks, expr }),
    readControl: () => ({ number: 3, comments: [] }),
    readWriters: () => ["maintainer"],
    postComment(n, body) {
      calls.push(["postComment", n]);
      stored.push({ id: 900 + calls.length, author: BOT, body });
      return { id: 900 + calls.length };
    },
    editComment() {},
    setState(...a) {
      calls.push(["setState", ...a]);
    },
  };
}

/** Each engine, and how to read what it was asked to merge. */
const ENGINES = {
  workflow() {
    const dispatches = [];
    const gh = (args) => {
      if (args.some((a) => String(a).includes("factory-merge.yml/dispatches"))) {
        dispatches.push(
          Object.fromEntries(
            args
              .filter((a) => /^inputs\[/.test(a))
              .map((a) => a.replace(/^inputs\[(\w+)\]=?/, "$1=").split("=")),
          ),
        );
      }
      return { status: 0, stdout: "{}", stderr: "" };
    };
    return {
      engine: createWorkflowEngine({ gh, repo: "o/r", ref: () => "main" }),
      merged: () => dispatches,
    };
  },
  orchestrate() {
    const merges = [];
    return {
      engine: createLocalEngine({
        identity: BOT,
        pipelines: Object.fromEntries(STAGES.map((stage) => [stage, async () => {}])),
        context: () => ({}),
        merge: (m) => merges.push(m),
      }),
      merged: () => merges,
    };
  },
};

const sweep = (t, engine, mode = "on", merge = {}) =>
  runSweep({
    tracker: t,
    engine,
    config: { merge: { mode, auto_tiers: ["low"], method: "squash", ...merge } },
    killSwitch: "true",
    clock: () => NOW,
    run: "1",
    nonce: () => "n",
    readTripEvidence: () => ({ issues: [] }),
    log: () => {},
  });
const comment = (t) => t.stored.at(-1)?.body ?? "";

for (const [name, make] of Object.entries(ENGINES)) {
  describe(`the ${name} engine`, () => {
    const tracker = (options = {}) =>
      baseTracker({ ...options, engineName: name === "orchestrate" ? "orchestrate" : "workflow" });
    const merges = (t = tracker(), mode = "on", merge) => {
      const { engine, merged } = make();
      sweep(t, engine, mode, merge);
      return { merged: merged(), t };
    };

    it("merges the exact head when nothing holds, so each hold below is the one fact that differs", () => {
      const { merged } = merges();
      assert.equal(merged.length, 1);
      assert.match(JSON.stringify(merged), new RegExp(H));
    });

    it("holds a draft pull request", () => {
      const { merged, t } = merges(tracker({ pull: { draft: true } }));
      assert.deepEqual(merged, []);
      assert.match(comment(t), /draft pull request/);
    });

    for (const outcome of ["partial", "blocked", "failed"]) {
      it(`holds ${outcome} work`, () => {
        const { merged, t } = merges(tracker({ pull: { body: kitBody({ head: H, outcome }) } }));
        assert.deepEqual(merged, []);
        assert.match(comment(t), new RegExp(`${outcome} work: a person decides`));
      });
    }

    it("holds high risk, even when the config lists high as an auto tier", () => {
      const t = tracker({ issueLabels: ["risk:high"] });
      const { merged } = merges(t, "on", { auto_tiers: ["low", "medium", "high"] });
      assert.deepEqual(merged, []);
      assert.match(comment(t), /tier high/);
    });

    it("holds a risk found higher than the text records, and tells the person to refresh it", () => {
      const t = tracker({ files: ["src/a.mjs", ".github/workflows/ci.yml"] });
      const { merged } = merges(t);
      assert.deepEqual(merged, []);
      assert.match(comment(t), /risk rose to high since the text was written/);
    });

    it("holds required evidence that is missing, outdated or only partial", () => {
      for (const [records, why] of [
        [[], /cli-output \(no record\)/],
        [[record], /cli-output \(outdated: taken on another head\)/],
      ]) {
        const t = tracker({
          pull: { body: kitBody({ head: H, required: ["cli-output"], records }) },
        });
        const { merged } = merges(t);
        assert.deepEqual(merged, []);
        assert.match(comment(t), why);
      }
    });

    it("merges when the required evidence is verified on this head", () => {
      const t = tracker({
        pull: { body: kitBody({ head: H, required: ["cli-output"], records: [onThisHead] }) },
      });
      assert.equal(merges(t).merged.length, 1);
    });

    it("holds text with no state line, and a body or draft flag the tracker could not give", () => {
      for (const pull of [
        { body: "A person's own text." },
        { body: undefined },
        { draft: undefined },
      ]) {
        const { merged } = merges(tracker({ pull }));
        assert.deepEqual(merged, [], JSON.stringify(Object.keys(pull)));
      }
    });

    it("judges a changed head again: text for the old head holds, and the refreshed text merges", () => {
      const moved = tracker({ pull: { head: H, body: kitBody({ head: OLD }) } });
      const first = merges(moved);
      assert.deepEqual(first.merged, []);
      assert.match(comment(first.t), /pull request text is for bbbbbbb, not this head/);
      const refreshed = tracker({ pull: { head: H, body: kitBody({ head: H }) } });
      assert.equal(merges(refreshed).merged.length, 1);
    });

    it("keeps the existing modes: off and shadow comment and merge nothing", () => {
      for (const mode of ["off", "shadow"]) {
        const t = tracker();
        const { merged } = merges(t, mode);
        assert.deepEqual(merged, [], mode);
        assert.match(comment(t), mode === "off" ? /Mode is off/ : /Would merge at/);
      }
    });

    it("holds in shadow too, with the same reasons", () => {
      const t = tracker({ pull: { draft: true } });
      merges(t, "shadow");
      assert.match(comment(t), /draft pull request/);
    });
  });
}
