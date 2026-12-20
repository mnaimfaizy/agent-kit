// The contract of the place a repair's patch lives while a proposal waits for a person, and an
// in-memory version for tests. The patch never goes into a record: a proposal holds the reference
// this store hands back and the patch's digest, and every fetch is checked against that digest by
// the proposal module. The real, short-lived artifact behind this contract is a later ticket's.

/**
 * @returns {PatchStore & { map: Map<string, { patch: string, expiresMs: number }>, puts: number }}
 */
export function memoryPatchStore() {
  let counter = 0;
  const map = new Map();
  const store = {
    map,
    puts: 0,
    async put({ patch, expiresMs }) {
      await Promise.resolve();
      if (typeof patch !== "string" || !Number.isSafeInteger(expiresMs))
        throw new Error("not a patch");
      counter += 1;
      store.puts += 1;
      const ref = `memory:patch/${counter}`;
      map.set(ref, { patch, expiresMs });
      return { ref };
    },
    async get(ref) {
      await Promise.resolve();
      const held = map.get(ref);
      if (!held) return null;
      return { ...held };
    },
    async delete(ref) {
      await Promise.resolve();
      map.delete(ref);
    },
  };
  return store;
}

/**
 * @typedef {object} PatchStore
 * @property {(input: { patch: string, expiresMs: number }) => Promise<{ ref: string }>} put
 *   Keep `patch` until `expiresMs` and answer a reference (letters, digits and `._:/=-`, at most
 *   200 characters). The same patch may be put twice and gets two references.
 * @property {(ref: string) => Promise<{ patch: string, expiresMs: number } | null>} get
 *   The patch and its expiry, or null when it is not there. A store that has already dropped an
 *   expired patch answers null; one that still holds it may answer it with its past expiry, and
 *   the caller refuses it. It throws only when it cannot be reached.
 * @property {(ref: string) => Promise<void>} delete
 *   Drop a patch; one that is already gone is not an error.
 */
