#!/usr/bin/env node
// PROTOTYPE, throwaway: the Daily cap section with a token split and an estimated cost, in three
// variants (A in place, B run ledger, C two lenses), on the real page and demo fixtures. The
// split, models, prices and typical use do not exist yet, so they are stubbed from each fixture's
// release comments. Chosen: B. Kept on prototype/factory-cost-dashboard, never on main.
//
//   npm run prototype:cost-dashboard     # serves http://127.0.0.1:7710/
//   ?variant=A|B|C  ?scenario=busy|cap-reached|busy-your-config  ?paid=api|sub  ?prices=current|stale

import { readFileSync } from "node:fs";
import { createServer } from "node:http";

import { DEFAULT_STAGE_LIMITS } from "../../cli/src/factory/limits/limits.mjs";
import { factoryScenarios, renderFactoryScenario } from "./factory.mjs";

const PORT = Number(process.env.PORT) || 7710;
const SCENARIOS = ["busy", "cap-reached", "busy-your-config"];
// The busy day read under this repository's own factory config (its 8M Daily cap and its caps).
const OWN_CONFIG = JSON.parse(
  readFileSync(new URL("../../.github/factory/config.json", import.meta.url), "utf8"),
);
const CLIENT = readFileSync(new URL("./cost-prototype.client.js", import.meta.url), "utf8");

// Sample prices per million tokens, made up for the prototype: never real ones.
const PRICES = {
  "claude-opus-5-5": { input: 5, cw: 6.25, cr: 0.5, out: 25 },
  "claude-sonnet-5-5": { input: 3, cw: 3.75, cr: 0.3, out: 15 },
};
// Stubbed shares of each kind per Stage: cache reads dominate an agent run.
const SHARES = {
  plan: { input: 0.06, cw: 0.14, cr: 0.76, out: 0.04 },
  build: { input: 0.04, cw: 0.1, cr: 0.83, out: 0.03 },
  review: { input: 0.07, cw: 0.15, cr: 0.74, out: 0.04 },
  security: { input: 0.05, cw: 0.12, cr: 0.8, out: 0.03 },
  resolve: { input: 0.04, cw: 0.1, cr: 0.83, out: 0.03 },
};
const MODEL = { plan: "claude-opus-5-5" };
// Stubbed typical use: the median of the last 30 days' finished runs, and how many there were.
const TYPICAL = {
  plan: [740_000, 23],
  "build s": [1_120_000, 9],
  "build m": [2_050_000, 11],
  "build l": [4_900_000, 2],
  review: [360_000, 21],
  security: [1_480_000, 14],
  resolve: [1_300_000, 1],
};
const KINDS = ["input", "cw", "cr", "out"];

const RELEASE =
  /<!-- factory:release v=1 claim=\S+ stage=([a-z]+) attempt=\d+ outcome=\S+ tokens=([0-9]+|unknown) -->/;

function costData(fixture, model, { paid, prices }) {
  const repo = Object.values(model.repos)[0];
  const budget = repo.panels.budget;
  const orchestrateLogin = repo.panels.running.orchestrate.identity;
  const now = Date.parse(fixture.now);
  const midnight = now - (now % 86_400_000);
  const sub = paid === "sub";
  const config = fixture.tracker.readFile?.json ?? {};
  const daily = budget.status === "ok" ? budget.engines[0].cap : config.budget?.daily_tokens;
  const engines = {};
  for (const e of budget.engines ?? []) {
    const runs = [];
    for (const c of fixture.tracker.readReleases ?? []) {
      if (Date.parse(c.createdAt) < midnight) continue;
      const engine = c.author === orchestrateLogin ? "orchestrate" : "workflow";
      if (engine !== e.engine) continue;
      const m = RELEASE.exec(c.body);
      if (!m) continue;
      const stage = m[1];
      const run = { issue: c.issue, stage, endedAt: c.createdAt };
      if (m[2] === "unknown") {
        const cap =
          stage === "build"
            ? DEFAULT_STAGE_LIMITS.build.l.tokens
            : DEFAULT_STAGE_LIMITS[stage]?.tokens;
        Object.assign(run, { kind: "unknown", total: cap, label: "no total: charged at its cap" });
      } else if (Number(m[2]) === 0) {
        Object.assign(run, { kind: "noagent", total: 0, label: "no agent ran" });
      } else {
        const total = Number(m[2]);
        const share = SHARES[stage] ?? SHARES.build;
        const split = Object.fromEntries(KINDS.map((k) => [k, Math.round(total * share[k])]));
        split.cr += total - KINDS.reduce((a, k) => a + split[k], 0);
        const modelId = MODEL[stage] ?? "claude-sonnet-5-5";
        // The stale state also shows a run whose model is not in the Price list.
        const named =
          prices === "stale" &&
          stage === "build" &&
          runs.every((r) => r.model !== "model-not-in-list")
            ? "model-not-in-list"
            : modelId;
        const p = PRICES[named];
        const cost = !sub && p ? KINDS.reduce((a, k) => a + (split[k] * p[k]) / 1e6, 0) : null;
        const costByKind =
          cost == null ? null : Object.fromEntries(KINDS.map((k) => [k, (split[k] * p[k]) / 1e6]));
        Object.assign(run, {
          kind: "split",
          total,
          split,
          model: named,
          credential: sub ? "subscription" : "API key",
          cost,
          costByKind,
          label: sub ? "not billed per token" : p ? null : "no price for this model",
        });
      }
      runs.push(run);
    }
    runs.sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt));
    const split = runs.filter((r) => r.kind === "split");
    const kinds = Object.fromEntries(
      KINDS.map((k) => [k, split.reduce((a, r) => a + r.split[k], 0)]),
    );
    const costs = Object.fromEntries(
      KINDS.map((k) => [k, split.reduce((a, r) => a + (r.costByKind?.[k] ?? 0), 0)]),
    );
    const splitTotal = KINDS.reduce((a, k) => a + kinds[k], 0);
    const byStage = {};
    for (const r of split) {
      byStage[r.stage] ??= { tokens: 0, cost: 0 };
      byStage[r.stage].tokens += r.total;
      byStage[r.stage].cost += r.cost ?? 0;
    }
    engines[e.engine] = {
      runs,
      kinds,
      costs,
      byStage,
      noSplit: Math.max((e.spent ?? 0) - splitTotal, 0),
      costTotal: sub ? null : split.reduce((a, r) => a + (r.cost ?? 0), 0),
      priced: split.filter((r) => r.cost != null).length,
      unpriced: sub ? 0 : split.filter((r) => r.cost == null).length,
    };
  }
  const caps = [
    ["plan", DEFAULT_STAGE_LIMITS.plan.tokens],
    ["build s", DEFAULT_STAGE_LIMITS.build.s.tokens],
    ["build m", DEFAULT_STAGE_LIMITS.build.m.tokens],
    ["build l", DEFAULT_STAGE_LIMITS.build.l.tokens],
    ["review", DEFAULT_STAGE_LIMITS.review.tokens],
    ["security", DEFAULT_STAGE_LIMITS.security.tokens],
    ["resolve", DEFAULT_STAGE_LIMITS.resolve.tokens],
  ].map(([stage, cap]) => ({ stage, cap, typical: TYPICAL[stage][0], runs: TYPICAL[stage][1] }));
  const holdM = ["plan", "build m", "review", "security"].reduce(
    (a, s) => a + caps.find((c) => c.stage === s).cap,
    0,
  );
  const typicalM = ["plan", "build m", "review", "security"].reduce(
    (a, s) => a + caps.find((c) => c.stage === s).typical,
    0,
  );
  return {
    daily,
    paid,
    engines,
    caps,
    oneTask: { hold: holdM, typical: typicalM },
    priceList:
      prices === "stale"
        ? { checked: "2026-10-15", age: 49, stale: true }
        : { checked: "2026-12-01", age: 2, stale: false },
  };
}

function page(url) {
  const q = url.searchParams;
  const scenario = SCENARIOS.includes(q.get("scenario")) ? q.get("scenario") : "busy";
  const paid = q.get("paid") === "sub" ? "sub" : "api";
  const prices = q.get("prices") === "stale" ? "stale" : "current";
  const base = factoryScenarios().find(
    (f) => f.scenario === (scenario === "busy-your-config" ? "busy" : scenario),
  );
  const fixture =
    scenario === "busy-your-config"
      ? { ...base, tracker: { ...base.tracker, readFile: { json: OWN_CONFIG } } }
      : base;
  const { html, model } = renderFactoryScenario(fixture);
  const data = {
    ...costData(fixture, model, { paid, prices }),
    scenario,
    scenarios: SCENARIOS,
    prices,
  };
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  // The page's own `summary` becomes reassignable, so a variant can redraw the tiles.
  return html
    .replace("const summary = (repo) =>", "let summary = (repo) =>")
    .replace(
      "</body>",
      `<script type="application/json" id="cost-proto">${json}</script>\n<script>${CLIENT}</script>\n</body>`,
    );
}

createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (url.pathname !== "/") return res.writeHead(404).end("not found\n");
  try {
    res
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
      .end(page(url));
  } catch (error) {
    res.writeHead(500, { "Content-Type": "text/plain" }).end(String(error.stack ?? error));
  }
}).listen(PORT, "127.0.0.1", () =>
  console.log(`PROTOTYPE cost dashboard: http://127.0.0.1:${PORT}/?variant=A`),
);
