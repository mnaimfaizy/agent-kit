// The Price list and the Estimated cost: the shipped list's contract, the one
// pricing function, the config override, and the cost as the dashboard shows it, read through
// the demo fixtures. The estimate is display only: the last cases hold that nothing the sweep or
// the Daily cap runs imports it.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { configProblems } from "../cli/src/factory/doctor/files.mjs";
import {
  PRICE_KINDS,
  priceListAge,
  priceOf,
  pricesFromConfig,
  SHIPPED_PRICE_LIST,
  STALE_AFTER_DAYS,
  withOverrides,
} from "../cli/src/factory/prices/prices.mjs";
import {
  factoryScenarios,
  readFactoryScenario,
  renderFactoryScenario,
} from "./dashboard-demo/factory.mjs";

const list = SHIPPED_PRICE_LIST;
const SRC = fileURLToPath(new URL("../cli/src/factory/", import.meta.url));

test("every provider has a checked date and a source, and every model a price for each kind its provider bills", () => {
  assert.ok(Object.keys(list.providers).includes("anthropic"));
  assert.ok(Object.keys(list.providers).includes("openai"));
  for (const [name, p] of Object.entries(list.providers)) {
    assert.match(p.checked, /^\d{4}-\d{2}-\d{2}$/, `${name} checked`);
    assert.ok(Number.isFinite(Date.parse(p.checked)), `${name} checked is a date`);
    assert.match(p.source, /^https:\/\//, `${name} source`);
    assert.ok(p.kinds.length && p.kinds.every((k) => PRICE_KINDS.includes(k)), `${name} kinds`);
  }
  for (const [id, m] of Object.entries(list.models)) {
    const provider = list.providers[m.provider];
    assert.ok(provider, `${id} names a provider the list has`);
    for (const kind of provider.kinds) {
      assert.ok(
        Number.isFinite(m[kind]) && m[kind] >= 0,
        `${id} has a price for ${kind}, which ${m.provider} bills`,
      );
    }
    assert.equal(typeof m.retired, "boolean", `${id} says whether it is retired`);
  }
});

test("retired models are kept in the list, flagged, and still priced", () => {
  const retired = Object.entries(list.models).filter(([, m]) => m.retired);
  assert.ok(retired.length >= 1);
  for (const id of ["claude-opus-4-1-20250805", "claude-sonnet-4-20250514"]) {
    assert.equal(list.models[id]?.retired, true, `${id} is kept and retired`);
  }
  const split = { input: 1_000_000, cacheWrite: 0, cacheRead: 0, output: 0 };
  const run = priceOf({ split, model: "claude-opus-4-1-20250805", credential: "api-key", list });
  assert.deepEqual([run.kind, run.usd], ["estimate", 15]);
});

test("the Price list covers every model of the providers the proxy fronts that Kit docs name", () => {
  for (const id of [
    "claude-fable-5-2",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
  ]) {
    assert.ok(list.models[id], `${id} is priced`);
    assert.equal(list.models[id].retired, false, id);
  }
  assert.ok(Object.values(list.models).some((m) => m.provider === "openai" && !m.retired));
});

const split = { input: 100_000, cacheWrite: 200_000, cacheRead: 3_000_000, output: 50_000 };

test("a run paid by an API key with a priced model gets a figure, kind by kind, per million tokens", () => {
  const run = priceOf({ split, model: "claude-sonnet-5-5", credential: "api-key", list });
  assert.equal(run.kind, "estimate");
  // input 0.1M x $2, cache write 0.2M x $2.50, cache read 3M x $0.10, output 0.05M x $10
  assert.ok(Math.abs(run.usd - (0.2 + 0.5 + 0.3 + 0.5)) < 1e-9);
  assert.ok(Math.abs(run.byKind.cacheRead - 0.3) < 1e-9);
});

test("a subscription run is not billed per token, and a model or credential with no price gets no figure", () => {
  assert.deepEqual(
    priceOf({ split, model: "claude-sonnet-5-5", credential: "subscription", list }),
    {
      kind: "not-billed",
    },
  );
  assert.deepEqual(priceOf({ split, model: "acme-private-1", credential: "api-key", list }), {
    kind: "no-price",
    why: "model",
  });
  assert.deepEqual(priceOf({ split, model: "claude-sonnet-5-5", credential: null, list }), {
    kind: "no-price",
    why: "credential",
  });
});

test("a dateless alias prices as its model", () => {
  const a = priceOf({ split, model: "claude-opus-4-5", credential: "api-key", list });
  const b = priceOf({ split, model: "claude-opus-4-5-20251101", credential: "api-key", list });
  assert.equal(a.kind, "estimate");
  assert.equal(a.usd, b.usd);
});

test("a config override of one entry changes that entry's estimate only", () => {
  const text = JSON.stringify({ prices: { "claude-sonnet-5-5": { output: 20 } } });
  const merged = withOverrides(list, pricesFromConfig(text));
  const price = (l, model) => priceOf({ split, model, credential: "api-key", list: l }).usd;
  assert.ok(Math.abs(price(merged, "claude-sonnet-5-5") - (0.2 + 0.5 + 0.3 + 1)) < 1e-9);
  assert.equal(price(merged, "claude-opus-5-5"), price(list, "claude-opus-5-5"));
  assert.equal(list.models["claude-sonnet-5-5"].output, 10, "the shipped list is not changed");
});

test("the factory config's checks accept the override key and refuse a malformed one", () => {
  const ok = {
    prices: {
      "claude-sonnet-5-5": { output: 20 },
      "acme-1": { input: 1, cacheWrite: 1, cacheRead: 1, output: 2 },
    },
  };
  assert.deepEqual(configProblems(JSON.stringify(ok)), []);
  const bad = (prices) => configProblems(JSON.stringify({ prices }));
  assert.match(bad([]).join(" "), /prices is not an object/);
  assert.match(
    bad({ "claude-sonnet-5-5": 3 }).join(" "),
    /prices.claude-sonnet-5-5 is not an object/,
  );
  assert.match(bad({ "claude-sonnet-5-5": { cost: 3 } }).join(" "), /is not a price kind/);
  assert.match(bad({ "claude-sonnet-5-5": { output: -1 } }).join(" "), /number of 0 or more/);
  assert.match(bad({ "claude-sonnet-5-5": { output: "2" } }).join(" "), /number of 0 or more/);
  assert.match(bad({ "acme-1": { input: 1 } }).join(" "), /not in the Price list, so it needs/);
  // a malformed entry is dropped, never half applied
  assert.deepEqual(
    pricesFromConfig(JSON.stringify({ prices: { "claude-sonnet-5-5": { output: -1 } } })),
    {},
  );
});

test("estimates are marked out of date only after 45 days since the check", () => {
  const checked = Date.parse(list.providers.anthropic.checked);
  const oldest = Object.values(list.providers)
    .map((p) => Date.parse(p.checked))
    .sort()[0];
  const at = (days) => priceListAge({ list, now: oldest + days * 86_400_000 });
  assert.equal(STALE_AFTER_DAYS, 45);
  assert.equal(at(45).stale, false);
  assert.equal(at(46).stale, true);
  assert.equal(at(-3).ageDays, 0);
  assert.ok(checked > 0);
});

const page = (name) => {
  const fixture = factoryScenarios().find((f) => f.scenario === name);
  const { model, html } = renderFactoryScenario(fixture);
  // The page draws from the model in the browser: its fixed wording is in `html`, its figures in `panel`.
  return { fixture, panel: model.repos[fixture.repo].panels.budget, html };
};
const engineOf = (panel, name) => panel.engines.find((e) => e.engine === name);

test("the busy day estimates each API-key run and sums the day per engine, held tokens excluded", () => {
  const { panel, html } = page("busy");
  // issue 90 (opus 5.5): 0.1M x $4 + 0.1M x $5 + 0.6M x $0.20 + 0.05M x $20
  const workflow = engineOf(panel, "workflow");
  const costs = Object.fromEntries(workflow.runs.map((r) => [r.issue, r.cost]));
  assert.ok(Math.abs(costs[90].usd - 2.02) < 1e-9);
  assert.ok(Math.abs(workflow.estimate.usd - 2.02) < 1e-9);
  assert.equal(workflow.estimate.priced, 1);
  assert.equal(costs[91].kind, "not-billed");
  assert.equal(costs[93], null, "a QA run has no split to price");
  assert.equal(costs[94], null, "a split that does not add up is not priced");
  // issue 95 (gpt-5.5, input and output only): 2.8M x $5 + 0.3M x $30
  assert.ok(Math.abs(engineOf(panel, "orchestrate").estimate.usd - 23) < 1e-9);
  assert.equal(workflow.estimate.stale, false, "a fresh list is not marked");
  for (const text of ["Estimated cost", "no estimate for held tokens"])
    assert.ok(html.includes(text), text);
});

test("a subscription run says not billed per token, an unknown model says no price, and neither adds to the day", () => {
  const { panel, html } = page("subscription-day");
  const engine = engineOf(panel, "workflow");
  assert.equal(engine.estimate.priced, 0);
  assert.equal(engine.estimate.usd, 0);
  assert.equal(engine.estimate.notBilled, 1);
  assert.equal(engine.estimate.unpriced, 1);
  assert.ok(engine.runs.some((r) => r.cost?.kind === "not-billed"));
  assert.ok(engine.runs.some((r) => r.cost?.kind === "no-price" && r.cost.why === "model"));
  for (const text of ["not billed per token", "no price for this model"]) {
    assert.ok(html.includes(text), text);
  }
});

test("a Price list checked more than 45 days ago marks the tile, the foot and the Budget tile", () => {
  const { panel, html } = page("stale-prices");
  assert.equal(panel.priceList.stale, true);
  assert.equal(panel.priceList.checked, "2026-09-01");
  assert.ok(panel.priceList.ageDays > STALE_AFTER_DAYS);
  assert.ok(html.includes("prices may be out of date"));
  assert.ok(engineOf(panel, "workflow").estimate.stale);
});

test("the Price list tile names the checked date on a fresh day", () => {
  const { panel, html } = page("busy");
  assert.equal(panel.priceList.stale, false);
  assert.equal(panel.priceList.checked, "2026-11-20");
  assert.ok(html.includes("Price list"));
});

test("a factory config override reaches the dashboard's estimate for that model only", () => {
  const fixture = structuredClone(factoryScenarios().find((f) => f.scenario === "busy"));
  const config = fixture.tracker.readFile.json;
  config.prices = { "claude-opus-5-5": { output: 0 } };
  const panel = readFactoryScenario(fixture).state.model.repos[fixture.repo].panels.budget;
  // issue 90's output (0.05M tokens at $20) is now free
  assert.ok(Math.abs(engineOf(panel, "workflow").estimate.usd - (2.02 - 1)) < 1e-9);
});

test("a run's estimate never changes the Daily cap's figures", () => {
  const fixture = factoryScenarios().find((f) => f.scenario === "busy");
  const base = readFactoryScenario(fixture).state.model.repos[fixture.repo].panels.budget;
  const cheap = structuredClone(fixture);
  cheap.tracker.readFile.json.prices = {
    "claude-opus-5-5": { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 },
  };
  const other = readFactoryScenario(cheap).state.model.repos[fixture.repo].panels.budget;
  for (const [a, b] of base.engines.map((e, i) => [e, other.engines[i]])) {
    assert.deepEqual(
      [a.spent, a.reserved, a.free, a.answer],
      [b.spent, b.reserved, b.free, b.answer],
    );
  }
});

const sources = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const path = join(dir, f);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith(".mjs") ? [path] : [];
  });

test("nothing but the dashboard and doctor imports the pricing module", () => {
  const importers = sources(SRC)
    .filter((f) => /prices\/prices\.mjs"|prices\.mjs"/.test(readFileSync(f, "utf8")))
    .map((f) => f.slice(SRC.length));
  for (const f of importers) {
    assert.ok(
      f.startsWith("dashboard/") || f === "doctor/files.mjs" || f.startsWith("prices/"),
      `${f} imports the pricing module`,
    );
  }
  assert.ok(importers.some((f) => f.startsWith("dashboard/")));
});

test("the sweep bundle and budgetOf() never reach the pricing module or the list", () => {
  const bundle = readFileSync(
    new URL("../.github/agent-factory/sweep.mjs", import.meta.url),
    "utf8",
  );
  for (const word of [
    "priceOf",
    "price-list",
    "SHIPPED_PRICE_LIST",
    "factory-price-list",
    "withOverrides",
  ]) {
    assert.ok(!bundle.includes(word), `the sweep bundle holds ${word}`);
  }
  for (const dir of ["sweep", "budget", "claims", "limits"]) {
    for (const f of sources(join(SRC, dir))) {
      assert.ok(!/prices/.test(readFileSync(f, "utf8")), `${f} mentions prices`);
    }
  }
});

test("a checked date that cannot be read counts as stale, never as NaN days", () => {
  const broken = { providers: { anthropic: { checked: "not-a-date", source: "https://x" } } };
  const age = priceListAge({ list: broken, now: Date.parse("2026-12-14T00:00:00Z") });
  assert.equal(age.stale, true);
  assert.ok(Number.isInteger(age.ageDays));
});
