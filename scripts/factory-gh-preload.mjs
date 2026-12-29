// Loaded with `node --import` before the built bundle: its `gh` is then the
// GitHub stand-in over the state in FACTORY_STAND_IN, and git stays the real
// one. What was called is written beside that file when the process ends.

import childProcess from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

import { createStandIn, parseCall } from "./factory-github-stand-in.mjs";

const file = process.env.FACTORY_STAND_IN;
const standIn = createStandIn(JSON.parse(readFileSync(file, "utf8")));
const { spawnSync } = childProcess;
const git = [];
childProcess.spawnSync = (command, args, options) => {
  if (command === "gh") return standIn.gh(args, options?.input);
  if (command !== "git") throw new Error(`the sweep may not start ${command}`);
  git.push(args);
  return spawnSync(command, args, options);
};
syncBuiltinESMExports();
process.on("exit", () =>
  writeFileSync(
    `${file}.calls`,
    JSON.stringify({
      git,
      calls: standIn.calls,
      dispatches: standIn.calls
        .map((args) => parseCall(args))
        .filter((c) => /dispatches$/.test(c?.path)),
      unknown: standIn.unknown,
      comments: standIn.issues.map((i) => i.comments.map((c) => c.body)),
    }),
  ),
);
