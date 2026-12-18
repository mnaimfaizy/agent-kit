// Reads a checkout's workflows and prints the dry run. It opens files for reading only.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { discover, proposeConfiguration } from "./discover.mjs";

const WORKFLOW_DIR = ".github/workflows";

export function readWorkflows(root) {
  let names;
  try {
    names = readdirSync(join(root, WORKFLOW_DIR));
  } catch {
    return [];
  }
  return names
    .filter((n) => /\.ya?ml$/.test(n))
    .map((n) => ({
      path: `${WORKFLOW_DIR}/${n}`,
      text: readFileSync(join(root, WORKFLOW_DIR, n), "utf8"),
    }));
}

export function dryRun(root, options) {
  const discovery = discover(readWorkflows(root));
  return { discovery, proposal: proposeConfiguration(discovery, options) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const root = process.argv[2] ?? ".";
  process.stdout.write(`${JSON.stringify(dryRun(root), null, 2)}\n`);
}
