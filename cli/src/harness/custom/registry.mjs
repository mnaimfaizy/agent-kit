// The Custom harnesses this process has loaded from a trusted commit, by their
// `custom:<name>`. Whatever looks a harness up by name finds a loaded one here
// beside the kit's own. It imports nothing, so anything may import it.

/** @type {Map<string, { adapter: Function, facts: object, text: object }>} */
const loaded = new Map();

/** Whether `harness` names a Custom harness. */
export const isCustom = (harness) => typeof harness === "string" && harness.startsWith("custom:");

/**
 * @param {string} harness  `custom:<name>`
 * @param {{ adapter: Function, facts: object, text: object }} entry
 */
export function registerCustom(harness, entry) {
  if (!isCustom(harness)) throw new Error(`not a Custom harness: ${JSON.stringify(harness)}`);
  loaded.set(harness, entry);
}

/** The loaded Custom harness `harness`, or undefined. */
export const loadedCustom = (harness) => loaded.get(harness);
