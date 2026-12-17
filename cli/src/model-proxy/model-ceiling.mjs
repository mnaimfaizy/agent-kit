// The token cap counts tokens, not their price, so without this a run could
// spend its cap on the dearest model its key reaches.

import { PRICE_LIST } from "../factory/prices/price-list.mjs";
import { entryOf } from "../factory/prices/prices.mjs";

const KINDS = Object.freeze(["input", "cacheWrite", "cacheRead", "output"]);

/**
 * Which models a run's model proxy forwards a request for: the run's own, or
 * one the shipped Price list prices at or below it for every kind of token.
 * A model is found by its key or one of its `aliases`.
 * @param {string | undefined} runModel  the run's model, with or without an
 *   opencode-style `provider/` prefix
 * @param {{ models: Record<string, any> }} [list]
 * @returns {((asked: unknown) => boolean) | null}  null when the run's model
 *   is not on the list, so there is no price to hold a request to
 */
export function modelCeiling(runModel, list = PRICE_LIST) {
  if (typeof runModel !== "string") return null;
  const top = entryOf(list, runModel.replace(/^[a-z0-9-]+\//, ""));
  if (!top) return null;
  return (asked) => {
    const price = typeof asked === "string" ? entryOf(list, asked) : null;
    if (!price) return false;
    if (price === top) return true;
    if (price.provider !== top.provider) return false;
    return KINDS.every(
      (kind) =>
        typeof price[kind] !== "number" ||
        typeof top[kind] !== "number" ||
        price[kind] <= top[kind],
    );
  };
}
