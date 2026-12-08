// Rulings in factory mode (#522, ADR 0040): which evidence counts, the trusted block the
// engine renders into the pull request body, and what the review Stage reads back.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  evidenceForm,
  parseRulingsBlock,
  renderRulingsBlock,
  rulingFindings,
} from "../cli/src/factory/outbox/rulings.mjs";

const DIR = new URL("./fixtures/factory/outbox/rulings/", import.meta.url);
for (const f of readdirSync(DIR)
  .filter((n) => n.endsWith(".json"))
  .sort()) {
  const fixture = JSON.parse(readFileSync(new URL(f, DIR), "utf8"));
  test(`evidence ${f.replace(/\.json$/, "")}`, () => {
    assert.equal(
      evidenceForm(fixture.text, { repo: fixture.repo, earlier: fixture.earlier }),
      fixture.form,
    );
  });
}

const sha = "d".repeat(40);
const ruling = (over = {}) => ({
  id: "R1",
  question: "Which store?",
  options: ["file", "db"],
  choice: "file",
  reason: "The ADR keeps state on disk. @octocat <!-- factory:claim -->",
  evidence: [`docs/adr/0039.md:3@${sha}`, "https://github.com/o/r/issues/5#issuecomment-9"],
  ...over,
});

test("the block carries each Ruling and reads back", () => {
  const block = renderRulingsBlock([ruling(), ruling({ id: "R2", evidence: ["R1"] })]);
  const back = parseRulingsBlock(`Closes #5\n\n${block}\n`);
  assert.deepEqual(
    back.map((r) => r.id),
    ["R1", "R2"],
  );
  assert.deepEqual(back[1].evidence, ["R1"]);
  assert.equal(back[0].choice, "file");
});

test("no Ruling, no block; a body with no block reads as null", () => {
  assert.equal(renderRulingsBlock([]), "");
  assert.equal(parseRulingsBlock("Closes #5"), null);
});

test("a Ruling's own text cannot pose as a marker or ping anyone", () => {
  const block = renderRulingsBlock([ruling()]);
  assert.equal(block.split("<!-- factory:rulings").length, 2);
  assert.doesNotMatch(block, /@octocat|<!-- factory:claim/);
});

test("the review Stage's reader finds a Ruling whose evidence GitHub does not show", () => {
  const good = renderRulingsBlock([ruling()]);
  assert.deepEqual(rulingFindings(good, { repo: "o/r" }), []);
  const bad = renderRulingsBlock([ruling({ evidence: ["tests passed locally"] })]);
  const found = rulingFindings(bad, { repo: "o/r" });
  assert.equal(found[0].id, "R1");
  assert.match(found[0].problem, /not evidence GitHub still shows/);
  // R2 may cite R1, never a Ruling made after it.
  const later = renderRulingsBlock([ruling({ evidence: ["R2"] }), ruling({ id: "R2" })]);
  assert.equal(rulingFindings(later, { repo: "o/r" }).length, 1);
  assert.deepEqual(rulingFindings("no block", { repo: "o/r" }), []);
});

test("the review publish step's copy reads Rulings exactly as this module does", async () => {
  // .github/agent-runtime/review-threads.mjs imports nothing from the repository, so it
  // carries a copy of evidenceForm and rulingFindings; the two must never drift apart.
  const copy = await import("../.github/agent-runtime/review-threads.mjs");
  for (const f of readdirSync(DIR).filter((n) => n.endsWith(".json"))) {
    const fixture = JSON.parse(readFileSync(new URL(f, DIR), "utf8"));
    const where = { repo: fixture.repo, earlier: fixture.earlier };
    assert.equal(
      copy.rulingEvidenceForm(fixture.text, where),
      evidenceForm(fixture.text, where),
      f,
    );
    // The same evidence inside a block reads the same way in both.
    const body = renderRulingsBlock([
      ...(fixture.earlier ?? []).map((id) => ruling({ id })),
      ruling({ id: `R${(fixture.earlier ?? []).length + 1}`, evidence: [fixture.text] }),
    ]);
    const mine = [...new Set(rulingFindings(body, { repo: fixture.repo }).map((x) => x.id))];
    assert.deepEqual(
      copy.unheldRulings(body, fixture.repo).map((x) => x.id),
      mine,
      f,
    );
  }
  const two = renderRulingsBlock([
    ruling({ evidence: ["local-output", "more-local-output"] }),
    ruling({ id: "R2", evidence: [`a.md:1@${sha}`] }),
  ]);
  assert.deepEqual(copy.unheldRulings(two, "o/r"), [
    { id: "R1", problem: "cites local-output, which is not evidence GitHub still shows" },
  ]);
  assert.deepEqual(copy.unheldRulings("Closes #1", "o/r"), []);
  // A body saved in GitHub's web editor comes back with CRLF line endings: both read it.
  const crlf = `Closes #1\r\n\r\n${renderRulingsBlock([ruling({ evidence: ["local-output"] })]).replace(/\n/g, "\r\n")}\r\n`;
  assert.deepEqual(
    copy.unheldRulings(crlf, "o/r").map((x) => x.id),
    [...new Set(rulingFindings(crlf, { repo: "o/r" }).map((x) => x.id))],
  );
  assert.deepEqual(
    parseRulingsBlock(crlf).map((r) => r.id),
    ["R1"],
  );
  assert.deepEqual(copy.unheldRulings(renderRulingsBlock([ruling({ evidence: [] })]), "o/r"), [
    { id: "R1", problem: "cites no evidence" },
  ]);
});
