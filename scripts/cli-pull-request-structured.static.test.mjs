// Contract for the shared pull request renderer (cli/src/pull-request/
// structured.mjs): every source and every outcome gets the one section order,
// the agent's text stays quoted and inert, attribution is the kit's, and only
// complete work carries a closing keyword. Fixtures: scripts/fixtures/
// stage-result/valid/ and scripts/fixtures/pull-request/.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  checkPullRequestBody,
  PR_REVERSIBLE_NOT_ASSESSED,
  PR_SECTIONS,
  renderPullRequestBody,
} from "../cli/src/pull-request/body.mjs";
import { PR_BODY_CAP, PR_TITLE_CAP } from "../cli/src/factory/build/pull-request.mjs";
import {
  PR_SOURCES,
  STRUCTURED_BODY_CAP,
  renderStageResult,
  STRUCTURED_TITLE_CAP,
} from "../cli/src/pull-request/structured.mjs";
import { normaliseStageResult } from "../cli/src/stage/result.mjs";

const ISSUE = 7;
const readJson = (url) => JSON.parse(readFileSync(url, "utf8"));
const valid = readdirSync(new URL("./fixtures/stage-result/valid/", import.meta.url)).map(
  (name) => ({
    name,
    result: normaliseStageResult(
      readJson(new URL(`./fixtures/stage-result/valid/${name}`, import.meta.url)),
    ),
  }),
);
const hostile = readdirSync(new URL("./fixtures/pull-request/", import.meta.url))
  .filter((name) => name.startsWith("hostile-"))
  .map((name) => ({
    name,
    result: normaliseStageResult(
      readJson(new URL(`./fixtures/pull-request/${name}`, import.meta.url)),
    ),
  }));
const sources = Object.keys(PR_SOURCES);

const render = (source, result, extra = {}) =>
  renderStageResult({ source, issue: ISSUE, result, verified: "passed", ...extra });
const headings = (body) => [...body.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
const section = (body, title) => body.split(`## ${title}\n\n`)[1].split("\n\n## ")[0].trim();
/** A closing keyword GitHub would act on, however the issue is named. */
const CLOSES = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[:\s]+(?:[\w.-]+\/[\w.-]+)?#\d/i;

describe("the rendered pull request", () => {
  it("covers the four sources and the four outcomes with fixtures", () => {
    assert.deepEqual(sources.sort(), ["factory", "local", "normal", "orchestrate"]);
    assert.deepEqual([...new Set(valid.map((v) => v.result.outcome))].sort(), [
      "blocked",
      "complete",
      "failed",
      "partial",
    ]);
  });

  for (const source of sources) {
    for (const { name, result } of valid) {
      it(`${source}: ${name} has the sections in order and ends on the reversibility line`, () => {
        const { body } = render(source, result);
        assert.deepEqual(checkPullRequestBody(body), []);
        const expected = PR_SECTIONS.map((s) => s.title).filter(
          (title) => title !== "Decisions" || result.decisions,
        );
        assert.deepEqual(headings(body), expected);
        assert.deepEqual(headings(body).slice(0, 4), ["Why", "Summary", "Changes", "Evidence"]);
        assert.match(body.trimEnd().split("\n").at(-1), /^\*\*Reversible:\*\* (?:yes|no) — /);
        assert.ok(body.endsWith("\n"));
      });

      it(`${source}: ${name} closes the issue only when the work is complete`, () => {
        const { body, outcome } = render(source, result);
        const issues = section(body, "Issues");
        if (outcome === "complete") {
          assert.equal(issues, `Closes #${ISSUE}`);
          assert.equal(body.match(new RegExp(CLOSES, "gi")).length, 1);
        } else {
          assert.match(issues, new RegExp(`^Related to #${ISSUE}\\n`));
          assert.doesNotMatch(body, CLOSES);
        }
      });
    }

    it(`${source}: shows Before and After under Evidence, and says when there are none`, () => {
      const withEvidence = render(source, valid.find((v) => v.name === "complete.json").result);
      assert.match(
        section(withEvidence.body, "Evidence"),
        /Evidence status: verified[\s\S]*### Before\n\n> Base abc1234[\s\S]*### After\n\n> Head def5678/,
      );
      const without = render(source, valid.find((v) => v.name === "complete-minimal.json").result);
      assert.match(section(without.body, "Evidence"), /Evidence status: unavailable/);
      assert.match(section(without.body, "Evidence"), /### Before\n\n_Not provided\._/);
      const gap = render(
        source,
        valid.find((v) => v.name === "complete-evidence-unavailable.json").result,
      );
      assert.match(
        section(gap.body, "Evidence"),
        /Evidence status: inapplicable[\s\S]*> A prose change/,
      );
    });

    it(`${source}: names who opened it, in the kit's words, once`, () => {
      const { body } = render(source, valid[0].result);
      assert.equal(body.split(PR_SOURCES[source].opened).length - 1, 1);
      assert.ok(section(body, "Changes").includes(PR_SOURCES[source].opened));
      for (const other of sources.filter((s) => s !== source)) {
        assert.ok(!body.includes(PR_SOURCES[other].opened), `${source} reads like ${other}`);
      }
    });
  }

  for (const source of sources) {
    for (const { name, result } of hostile) {
      it(`${source}: the hostile text of ${name} stays inside its quotes`, () => {
        const { title, body } = render(source, result);
        assert.deepEqual(checkPullRequestBody(body), []);
        const expected = PR_SECTIONS.map((s) => s.title);
        assert.deepEqual(headings(body), expected);
        for (const text of [title, body]) {
          assert.doesNotMatch(text, /@[A-Za-z0-9]/);
          assert.doesNotMatch(text, /<!--/);
          assert.doesNotMatch(text, /<[A-Za-z/!?]/);
          assert.doesNotMatch(text, /!\[/);
          assert.doesNotMatch(text, /\/(?:issues|pull|discussions)\/\d/);
          assert.doesNotMatch(text, /GH-\d/i);
          // The only reference left is the kit's own.
          for (const [, number] of text.matchAll(/#(\d+)/g)) assert.equal(number, String(ISSUE));
        }
        assert.equal(section(body, "Merge risk").split("\n").at(-1), PR_REVERSIBLE_NOT_ASSESSED);
        assert.equal(body.match(/^\*\*Reversible:\*\*/gm).length, 1);
        if (result.outcome !== "complete") assert.doesNotMatch(body, CLOSES);
      });
    }
  }

  it("keeps the title to one line within its cap, and falls back when nothing is left", () => {
    const long = render("normal", {
      ...valid[0].result,
      title: `a\n@b ${"x".repeat(500)}`,
    });
    assert.ok(long.title.length <= STRUCTURED_TITLE_CAP);
    assert.doesNotMatch(long.title, /\n|@[a-z]/);
    assert.equal(
      render("normal", { ...valid[0].result, title: "\u0000\u0001" }).title,
      `Implement the verified plan for #${ISSUE}`,
    );
    assert.equal(
      render("factory", { ...valid[0].result, title: "\u0000" }).title,
      `Build the verified plan for #${ISSUE}`,
    );
  });

  it("keeps a closing keyword out of a non-complete body, whatever form the agent writes", () => {
    for (const text of ["Fixes #5", "Closes: owner/repo#5", "RESOLVED #5", "closes\n#5"]) {
      for (const outcome of ["partial", "blocked", "failed"]) {
        const base = valid.find((v) => v.result.outcome === outcome).result;
        const { title, body } = render("local", {
          ...base,
          title: text,
          changes: text,
          diagnostic: text,
          outstanding: [text],
        });
        assert.doesNotMatch(`${title}\n${body}`, CLOSES, `${outcome}: ${text}`);
      }
    }
  });

  it("lists what is outstanding as items and quotes a diagnostic", () => {
    const partial = render("local", valid.find((v) => v.name === "partial.json").result);
    assert.match(
      section(partial.body, "Issues"),
      /Still outstanding:\n\n- Wire the parser into the command\n- Document the flag$/,
    );
    const failed = render("local", valid.find((v) => v.name === "failed.json").result);
    assert.match(
      section(failed.body, "Issues"),
      /This run failed[\s\S]*Diagnostic:\n\n> The build step/,
    );
    const blocked = render("local", valid.find((v) => v.name === "blocked.json").result);
    assert.match(section(blocked.body, "Issues"), /What blocks it:\n\n- The API/);
  });

  it("shows the agent's claims apart from the checks agent-kit made", () => {
    const { body } = render("normal", valid.find((v) => v.name === "complete.json").result, {
      verified: "passed",
    });
    const plan = section(body, "Test plan");
    assert.match(plan, /^- The caller's verify commands passed/);
    assert.match(plan, /- Agent report, not verified:\n\n> Ran the missing-plan fixture\./);
    assert.match(
      section(body, "Merge risk"),
      /not checked by agent-kit[\s\S]*\n\n\*\*Reversible:\*\* no — not assessed/,
    );
    assert.match(
      render("local", valid[0].result, { verified: "unknown" }).body,
      /agent-kit ran nothing for this pull request/,
    );
    assert.match(
      render("normal", valid[0].result, { verified: "none" }).body,
      /No verify commands/,
    );
  });

  it("states only what holds in every scope mode about the validated commits", () => {
    for (const source of ["normal", "factory"]) {
      const { body } = render(source, valid[0].result, { verified: "none" });
      assert.match(
        body,
        /validated before the push against the repository's implementation scope mode/,
      );
      assert.match(body, /no secrets, `\.git` or path that runs on checkout/);
      assert.doesNotMatch(body, /no workflow file, local action or protected path/);
      assert.equal(/every path inside the plan's Allowed paths/.test(body), source === "factory");
    }
  });

  it("takes the caller's Rulings and merge risk as its own, beside the agent's", () => {
    const rulings = "Chief of Staff ruling R1: keep exit 1.";
    const risk = "Low risk.\n\n**Reversible:** yes — a revert restores the text.";
    const { body } = render("orchestrate", valid.find((v) => v.name === "complete.json").result, {
      decisions: rulings,
      mergeRisk: risk,
    });
    assert.match(
      section(body, "Decisions"),
      /^Chief of Staff ruling R1: keep exit 1\.\n\n_The decisions below are the agent's own text/,
    );
    assert.equal(section(body, "Merge risk"), risk);
    assert.deepEqual(checkPullRequestBody(body), []);
  });

  it("refuses an issue that is not a number and a source it does not know", () => {
    for (const issue of [0, -1, 1.5, "7", NaN]) {
      assert.throws(
        () => renderStageResult({ source: "normal", issue, result: valid[0].result }),
        /issue number/,
      );
    }
    assert.throws(() => render("web", valid[0].result), /unknown pull request source/);
    assert.throws(() => render("__proto__", valid[0].result), /unknown pull request source/);
  });

  it("renders the same input to the same text", () => {
    for (const { result } of valid) {
      assert.deepEqual(render("local", result), render("local", result));
    }
  });
});

it("names the caps the Factory's schema reports as the renderer's own", () => {
  assert.equal(PR_TITLE_CAP, STRUCTURED_TITLE_CAP);
  assert.equal(PR_BODY_CAP, STRUCTURED_BODY_CAP);
});

describe("a body from before the Evidence section", () => {
  it("is still accepted by the checker", () => {
    const body = readFileSync(
      new URL("./fixtures/pull-request/old-shape-body.md", import.meta.url),
      "utf8",
    );
    assert.deepEqual(checkPullRequestBody(body), []);
  });

  it("is still rendered without a section it has no text for", () => {
    const body = renderPullRequestBody({
      why: "w",
      summary: "s",
      changes: "c",
      issues: "Closes #1",
      testPlan: "t",
      mergeRisk: PR_REVERSIBLE_NOT_ASSESSED,
    });
    assert.deepEqual(headings(body), [
      "Why",
      "Summary",
      "Changes",
      "Issues",
      "Test plan",
      "Merge risk",
    ]);
    assert.deepEqual(checkPullRequestBody(body), []);
  });

  it("is refused when Evidence comes after Issues or twice", () => {
    const old = readFileSync(
      new URL("./fixtures/pull-request/old-shape-body.md", import.meta.url),
      "utf8",
    );
    const evidence = "## Evidence\n\n### Before\n\nb\n\n### After\n\na\n\n";
    const problems = checkPullRequestBody(old.replace("## Test plan", `${evidence}## Test plan`));
    assert.match(problems.join(), /out of order/);
    const twice = old.replace("## Issues", `${evidence}${evidence}## Issues`);
    assert.match(checkPullRequestBody(twice).join(), /appears twice/);
  });
});
