// The Estimated cost labels that docs/factory/prices.md and dashboard.md quote by hand are the page's and
// the Price list's own: a label or the stale threshold changed in code fails here until the docs follow.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { renderPage } from "../cli/src/factory/dashboard/page.mjs";
import { STALE_AFTER_DAYS } from "../cli/src/factory/prices/prices.mjs";

const doc = (name) => readFileSync(new URL(`../docs/factory/${name}`, import.meta.url), "utf8");
const prices = doc("prices.md");
const dashboard = doc("dashboard.md");

// The labels live in the page's client script, so they are read from the page it renders.
const script = renderPage({
  state: { model: { repos: {} }, stale: false, error: null },
  mode: "once",
});
const between = (from, to) =>
  script.slice(script.indexOf(from), script.indexOf(to, script.indexOf(from)));

const costCellLabels = [
  ...between("const costCell", "const NOTES").matchAll(/muted\("([^"\\]+)"\)/g),
].map((m) => m[1]);
const notes = JSON.parse(/const NOTES = (\{.*?\});/.exec(script)[1]);
const stale = JSON.parse(/const STALE = ("[^"]*");/.exec(script)[1]);

test("the labels are found in the page", () => {
  assert.deepEqual(costCellLabels, ["not billed per token", "no price for this model"]);
  assert.equal(Object.keys(notes).length, 4);
  assert.equal(stale, "prices may be out of date");
});

test("prices.md and dashboard.md hold the cost cell labels the page shows", () => {
  for (const label of costCellLabels) {
    assert.ok(prices.includes(`"${label}"`), `prices.md lacks "${label}"`);
    assert.ok(dashboard.includes(`"${label}"`), `dashboard.md lacks "${label}"`);
  }
});

test("dashboard.md holds the note labels the ledger shows", () => {
  for (const label of Object.values(notes)) {
    assert.ok(dashboard.includes(`"${label}"`), `dashboard.md lacks "${label}"`);
  }
});

test("both pages hold the stale text and the days after which it shows", () => {
  for (const [name, text] of [
    ["prices.md", prices],
    ["dashboard.md", dashboard],
  ]) {
    assert.ok(text.includes(`"${stale}"`), `${name} lacks "${stale}"`);
    assert.ok(
      text.toLowerCase().includes(`more than ${STALE_AFTER_DAYS} days after`),
      `${name} lacks the ${STALE_AFTER_DAYS} days`,
    );
  }
});
