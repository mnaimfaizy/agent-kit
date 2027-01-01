// Loads the host's package tool from its own file with another factory behind
// it, so that the lines which run when the file is started can be tested
// without the protected place. `MADE_UP` says what that factory's run does.

import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const TOOL = new URL("host-package.mjs", import.meta.url).href;
const SHIPPED = "export function createHostPackage(";
const MADE_UP = `
export function createHostPackage() {
  return async () => {
    const { value, error } = JSON.parse(process.env.MADE_UP);
    if (error !== undefined) throw new Error(error);
    return value;
  };
}
`;

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url !== TOOL) return loaded;
    const parts = readFileSync(new URL(url), "utf8").split(SHIPPED);
    if (parts.length !== 2) throw new Error("the tool's factory is not where this looks");
    return { ...loaded, source: parts.join("function shippedHostPackage(") + MADE_UP };
  },
});
