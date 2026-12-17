// The Price list and the one pure function that prices a run. The list is the data file `price-list.mjs` beside this one: a machine can
// update it without touching code (docs/factory/prices.md). The estimate is for the dashboard
// only. The sweep and the Daily cap must never import this module: scripts/factory-price.static.test.mjs
// holds that.

import { PRICE_LIST } from "./price-list.mjs";

/** The kinds a model's price may name, in the order the Token split lists them. */
export const PRICE_KINDS = Object.freeze(["input", "cacheWrite", "cacheRead", "output"]);

export const STALE_AFTER_DAYS = 45;

const DAY_MS = 86_400_000;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** The list Agent-kit ships with this release. */
export const SHIPPED_PRICE_LIST = Object.freeze(PRICE_LIST);

/** The shipped list with every provider's checked date set to `checked` (the demo and tests). */
export function withChecked(list, checked) {
  return {
    ...list,
    providers: Object.fromEntries(
      Object.entries(list.providers).map(([name, p]) => [name, { ...p, checked }]),
    ),
  };
}

/**
 * The problems of a factory config's `prices` value, one sentence each. An entry of a model the
 * list knows may name any of its kinds; a model it does not know needs all four, since no
 * provider says which kinds it bills.
 * @param {unknown} prices
 * @param {{ models: object }} [list]
 */
export function priceOverrideProblems(prices, list = SHIPPED_PRICE_LIST) {
  if (!isObject(prices)) return ["prices is not an object."];
  const problems = [];
  for (const [model, entry] of Object.entries(prices)) {
    if (!isObject(entry)) {
      problems.push(`prices.${model} is not an object.`);
      continue;
    }
    for (const [kind, value] of Object.entries(entry)) {
      if (!PRICE_KINDS.includes(kind))
        problems.push(`prices.${model}.${kind} is not a price kind.`);
      else if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        problems.push(`prices.${model}.${kind} must be a number of 0 or more.`);
      }
    }
    if (!Object.hasOwn(list.models, model)) {
      const missing = PRICE_KINDS.filter((k) => !(k in entry));
      if (missing.length) {
        problems.push(
          `prices.${model} is not in the Price list, so it needs ${missing.join(", ")} too.`,
        );
      }
    }
  }
  return problems;
}

/**
 * The overrides of the factory config's text: `{}` for a config that is absent, not JSON, or has
 * no valid `prices`. A malformed entry is dropped whole, never half applied; `doctor` names it.
 * @returns {Record<string, Record<string, number>>}
 */
export function pricesFromConfig(text, list = SHIPPED_PRICE_LIST) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return {};
  }
  if (!isObject(data) || !isObject(data.prices)) return {};
  return Object.fromEntries(
    Object.entries(data.prices).filter(
      ([model, entry]) => priceOverrideProblems({ [model]: entry }, list).length === 0,
    ),
  );
}

/** The list with each override laid over its one model; other entries are untouched. */
export function withOverrides(list, overrides = {}) {
  const models = { ...list.models };
  for (const [model, entry] of Object.entries(overrides)) {
    const base = models[model] ?? { provider: "config", retired: false };
    models[model] = { ...base, ...entry, overridden: true };
  }
  return { ...list, models };
}

/** A model's entry on the list, by its key or one of its `aliases`; null when it has none. */
export function entryOf(list, model) {
  if (Object.hasOwn(list.models, model)) return list.models[model];
  return Object.values(list.models).find((m) => m.aliases?.includes(model)) ?? null;
}

/**
 * What a run costs, from the Token split of each model that answered and how it was paid. Answers
 * `{ kind: "estimate", usd, byKind }`, `{ kind: "not-billed" }` (a subscription), or
 * `{ kind: "no-price", why }`: never a guess.
 * @param {{ split?: Record<string, number>, model?: string | null, models?: { model: string, split: Record<string, number> }[], credential: string | null, list: object }} run
 */
export function priceOf({ split, model, models = [{ model, split }], credential, list }) {
  if (credential === "subscription") return { kind: "not-billed" };
  if (credential !== "api-key") return { kind: "no-price", why: "credential" };
  const byKind = Object.fromEntries(PRICE_KINDS.map((kind) => [kind, 0]));
  for (const counts of models) {
    const entry = counts.model ? entryOf(list, counts.model) : null;
    if (!entry) return { kind: "no-price", why: "model" };
    for (const kind of PRICE_KINDS) {
      const tokens = counts.split[kind] ?? 0;
      if (tokens > 0 && typeof entry[kind] !== "number") return { kind: "no-price", why: "model" };
      byKind[kind] += (tokens * (entry[kind] ?? 0)) / 1e6;
    }
  }
  return {
    kind: "estimate",
    usd: PRICE_KINDS.reduce((sum, kind) => sum + byKind[kind], 0),
    byKind,
  };
}

/**
 * When the list was last checked, as the dashboard names it: the oldest provider's date, so one
 * provider left unchecked marks every estimate.
 * @returns {{ checked: string, ageDays: number, stale: boolean, providers: { name: string, checked: string }[] }}
 */
export function priceListAge({ list, now }) {
  // The source links stay in the file: the page loads nothing from outside and links nothing.
  const providers = Object.entries(list.providers).map(([name, p]) => ({
    name,
    checked: p.checked,
  }));
  const oldest = providers.map((p) => p.checked).sort()[0];
  // A check dated after the read (a clock behind) is fresh, never negative.
  const age = Math.floor((now - Date.parse(oldest)) / DAY_MS);
  // A date that cannot be read is as good as no check: stale, never "NaN days ago".
  if (!Number.isFinite(age))
    return { checked: String(oldest), ageDays: STALE_AFTER_DAYS + 1, stale: true, providers };
  const ageDays = Math.max(age, 0);
  return { checked: oldest, ageDays, stale: ageDays > STALE_AFTER_DAYS, providers };
}
