// Which models a run's model proxy forwards a request for: the run's own,
// or one the shipped Price list prices at or below it for every kind of
// token, so a harness's cheaper helper model still answers and a dearer one
// is refused. The token cap counts tokens, not their price.

import { PRICE_LIST } from "../factory/prices/price-list.mjs";

const KINDS = Object.freeze(["input", "cacheWrite", "cacheRead", "output"]);

/**
 * @param {string | undefined} runModel  the run's model, with or without an
 *   opencode-style `provider/` prefix
 * @param {{ models: Record<string, any> }} [list]
 * @returns {((asked: unknown) => boolean) | null}  null when the run's model
 *   is not on the list, so there is no price to hold a request to
 */
export function modelCeiling(runModel, list = PRICE_LIST) {
  if (typeof runModel !== "string") return null;
  const own = runModel.replace(/^[a-z0-9-]+\//, "");
  if (!Object.hasOwn(list.models, own)) return null;
  const top = list.models[own];
  return (asked) => {
    if (asked === own) return true;
    if (typeof asked !== "string" || !Object.hasOwn(list.models, asked)) return false;
    const price = list.models[asked];
    if (price.provider !== top.provider) return false;
    return KINDS.every(
      (kind) =>
        typeof price[kind] !== "number" ||
        typeof top[kind] !== "number" ||
        price[kind] <= top[kind],
    );
  };
}
