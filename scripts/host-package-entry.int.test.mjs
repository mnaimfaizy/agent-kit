// The host's package tool as it is started: what its own last lines print and
// which status they end with. Integration: the file runs as a process. No run
// reaches the protected place.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const TOOL = here("host-package.mjs");
const HOOK = pathToFileURL(here("host-package-entry-hook.mjs")).href;

function start(args, madeUp) {
  const hook = madeUp === undefined ? [] : ["--import", HOOK];
  const env = { PATH: process.env.PATH, MADE_UP: JSON.stringify(madeUp) };
  const run = spawnSync(process.execPath, [...hook, TOOL, ...args], { env, encoding: "utf8" });
  return [run.status, run.stdout, run.stderr];
}

describe("the host's package tool, started as a file", () => {
  it("gives a refusal its one line and exit 1", () => {
    for (const [args, detail] of [
      [[], "command"],
      [["engine"], "--"],
    ]) {
      assert.deepEqual(start(args), [1, "", `host-package: refused usage: ${detail}\n`]);
    }
  });

  it("ends with the status of the program that it started, and prints nothing", () => {
    for (const value of [0, 1, 7, 143]) {
      assert.deepEqual(start(["publisher", "--"], { value }), [value, "", ""]);
    }
  });

  it("prints the line of a check and exits 0", () => {
    assert.deepEqual(start(["check"], { value: "a made up line" }), [0, "a made up line\n", ""]);
  });

  it("says of any other error that it is internal, without its text", () => {
    assert.deepEqual(start(["check"], { error: "text that could come from a file" }), [
      1,
      "",
      "host-package: refused internal: unexpected error\n",
    ]);
  });
});
