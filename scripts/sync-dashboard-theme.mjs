// Copies the dashboard theme, `skills/orchestrate/pages/theme.css`, into the Factory dashboard's
// module, `cli/src/factory/dashboard/theme.mjs`. The CLI's `src/` ships code only (ADR 0001), so
// its copy is a module whose string is the file, byte for byte; scripts/dashboard-theme.int.test.mjs
// fails when the two differ. Run it after changing theme.css: `node scripts/sync-dashboard-theme.mjs`.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE = new URL("../skills/orchestrate/pages/theme.css", import.meta.url);
const TARGET = new URL("../cli/src/factory/dashboard/theme.mjs", import.meta.url);

/** The module for a stylesheet: one template literal, so the CSS reads as it is. */
export function themeModule(css) {
  if (/[`\\]|\$\{/.test(css)) throw new Error("theme.css holds a backtick, a backslash or ${");
  return `// Generated from skills/orchestrate/pages/theme.css by scripts/sync-dashboard-theme.mjs: do not edit.
// The shared dashboard theme (docs/design/dashboard-foundation/README.md), byte for byte.
export const THEME = \`${css}\`;
`;
}

// Compared as paths, so a checkout path with a space, or on Windows, still runs it.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  writeFileSync(TARGET, themeModule(readFileSync(SOURCE, "utf8")));
  console.log(`wrote ${fileURLToPath(TARGET)}`);
}
