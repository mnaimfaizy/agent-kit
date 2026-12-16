#!/usr/bin/env node
// `npm run test:unit`, `test:static` and `test:int`: the Node suites of one Test
// layer, told apart by file suffix. The files are listed here, not by a shell
// glob, because npm's shell on Windows expands none and no portable glob leaves
// the suffixed files out of the unit set.

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

const LAYERS = ["unit", "static", "int"];
const layer = process.argv[2];
if (!LAYERS.includes(layer)) {
  console.error(`usage: test-layer.mjs <${LAYERS.join("|")}>`);
  process.exit(2);
}

const suites = (dir) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".test.mjs"))
    .map((e) => `${dir}/${e.name}`);
const folders = (dir) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => `${dir}/${e.name}`);
const layerOf = (file) => /\.(static|int)\.test\.mjs$/.exec(file)?.[1] ?? "unit";

const chosen = [
  ...suites("scripts"),
  ...folders("tests/skills").flatMap(suites),
  ...folders("examples/patterns").flatMap(suites),
].filter((file) => layerOf(file) === layer);

const run = spawnSync(process.execPath, ["--test", ...chosen], { stdio: "inherit" });
process.exit(run.status ?? 1);
