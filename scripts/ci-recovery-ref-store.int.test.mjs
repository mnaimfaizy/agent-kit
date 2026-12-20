import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import { createRefStore } from "../cli/src/ci-recovery/ref-store.mjs";
import { runnerFor } from "../cli/src/exec.mjs";

const WORKER = fileURLToPath(new URL("./fixtures/ci-recovery/store/worker.mjs", import.meta.url));
const WRITERS = 6;
const root = mkdtempSync(join(tmpdir(), "agent-kit-ref-race-"));
after(() => rmSync(root, { recursive: true, force: true }));

const line = (child) =>
  new Promise((resolve) => {
    let text = "";
    child.stdout.on("data", (chunk) => {
      text += chunk;
      if (text.includes("\n")) resolve(text.trim());
    });
    child.on("close", () => resolve(text.trim()));
  });

// Every writer has read before any writes, then all are released together.
async function race(remote, name, mode) {
  const children = Array.from({ length: WRITERS }, (_, i) =>
    spawn(
      process.execPath,
      [WORKER, remote, join(root, `${name}-${i}`), name, mode, String(i + 1)],
      {
        stdio: ["pipe", "pipe", "inherit"],
      },
    ),
  );
  const ready = await Promise.all(children.map(line));
  assert.deepEqual(new Set(ready), new Set(["ready"]));
  const results = children.map(line);
  for (const child of children) child.stdin.write("go\n");
  return (await Promise.all(results)).map((text) => JSON.parse(text));
}

describe("real simultaneous writers", () => {
  const remote = join(root, "remote.git");
  execFileSync("git", ["init", "--bare", "--quiet", "-b", "main", remote]);
  const seed = join(root, "seed");
  execFileSync("git", ["init", "--quiet", seed]);
  execFileSync("git", ["remote", "add", "origin", remote], { cwd: seed });
  const kinds = { note: { parse: (v) => typeof v?.n === "number", removable: () => false } };
  const refs = createRefStore({ runner: runnerFor("factory-run"), cwd: seed, kinds });

  for (let round = 1; round <= 3; round += 1) {
    it(`create round ${round}: one writer wins and the rest lose without an error`, async () => {
      const results = await race(remote, `c${round}`, "create");
      assert.deepEqual(
        results.filter((r) => r.error),
        [],
      );
      assert.equal(results.filter((r) => r.won).length, 1);
      const winner = refs.read("note", `c${round}`).value.n;
      assert.ok(winner >= 1 && winner <= WRITERS);
    });

    it(`update round ${round}: one writer wins and the rest lose without an error`, async () => {
      refs.write("note", `u${round}`, { n: 0 });
      const results = await race(remote, `u${round}`, "update");
      assert.deepEqual(
        results.filter((r) => r.error),
        [],
      );
      assert.equal(results.filter((r) => r.won).length, 1);
      assert.ok(refs.read("note", `u${round}`).value.n >= 1);
    });
  }
});
