// Contract for a sandbox whose Launcher is killed before its teardown, on
// Docker Engine: its entrypoint exits once the run's own limits and a margin
// have passed, every resource carries when it expires, and the next run
// removes the expired ones and leaves the rest alone.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EXPIRES_LABEL,
  lifetimeSeconds,
  removeExpired,
} from "../cli/src/deep-scan/docker-driver.mjs";
import {
  flagValues,
  isSandboxRun,
  lifecycle,
  makeRepo,
  run,
  VALID,
} from "./cli-deep-scan-fixtures.mjs";

/**
 * A fake `docker` that lists `listed[kind]` (an image's expiry as
 * `listed.imageLabels`), refuses to remove an id in `refuse` once, and
 * records every call.
 */
function fakeDocker(listed, { failList = false, refuse = [] } = {}) {
  const calls = [];
  const refused = new Set();
  const runner = (cmd, args) => {
    calls.push(args);
    const kind = args[0] === "ps" ? "container" : args[1] === "inspect" ? "imageLabels" : args[0];
    if (args.includes("--format")) {
      return failList ? { status: 1, stdout: "" } : { status: 0, stdout: listed[kind] ?? "" };
    }
    const id = args.at(-1);
    if (refuse.includes(id) && !refused.has(id)) {
      refused.add(id);
      return { status: 1, stdout: "" };
    }
    return { status: 0, stdout: "" };
  };
  return { calls, runner };
}

describe("removeExpired", () => {
  const now = () => 2_000_000_000_000;
  const at = (offset) => String(2_000_000_000 + offset);

  it("removes the containers with their volumes, then the images and networks whose expiry has passed", () => {
    const { calls, runner } = fakeDocker({
      container: `aaa ${at(-1)}\nbbb ${at(60)}\n`,
      image: "iii\njjj\niii\n",
      imageLabels: `${at(-1)}\n${at(60)}\n`,
      network: `ccc ${at(0)}\n`,
    });
    const removed = removeExpired({ runner, now });
    assert.deepEqual(removed, ["container aaa", "image iii", "network ccc"]);
    const removes = calls.filter((a) => !a.includes("--format"));
    // An image's VOLUME lines make volumes with no label: they go with the container.
    assert.deepEqual(removes, [
      ["rm", "-f", "--volumes", "aaa"],
      ["image", "rm", "-f", "iii"],
      ["network", "rm", "ccc"],
    ]);
    assert.ok(!calls.some((a) => a[0] === "volume"));
    assert.ok(calls[0].includes(`label=${EXPIRES_LABEL}`));
    assert.deepEqual(calls.find((a) => a[1] === "inspect").slice(-2), ["iii", "jjj"]);
  });

  it("removes an image another was built from once that one is gone", () => {
    const { runner } = fakeDocker(
      { image: "base\nlayer\n", imageLabels: `${at(-1)}\n${at(-1)}\n` },
      { refuse: ["base"] },
    );
    assert.deepEqual(removeExpired({ runner, now }), ["image layer", "image base"]);
  });

  it("leaves a live run's resources, and any whose label is not a time", () => {
    const { calls, runner } = fakeDocker({
      container: `live ${at(1)}\nodd soon\nbad;id ${at(-1)}\n`,
    });
    assert.deepEqual(removeExpired({ runner, now }), []);
    assert.equal(calls.filter((a) => !a.includes("--format")).length, 0);
  });

  it("removes nothing when Docker's list cannot be read", () => {
    const { calls, runner } = fakeDocker({}, { failList: true });
    assert.deepEqual(removeExpired({ runner, now }), []);
    assert.equal(calls.length, 1);
  });
});

describe("a Deep scan's sandbox on Docker Engine ends on its own", () => {
  it("sleeps for the run's setup and scan limits plus the margin, and labels its expiry", async () => {
    const repo = makeRepo({ committed: { ".security/scan-recipe.yml": VALID } });
    const res = await run(repo, ["--setup-minutes", "5", "--scan-minutes", "10"]);
    assert.equal(res.code, 0, res.text);
    const started = lifecycle(res).find(isSandboxRun);
    assert.equal(lifetimeSeconds(15), (15 + 30) * 60);
    assert.equal(started.at(-1), String(lifetimeSeconds(15)));
    assert.equal(started[started.indexOf("--entrypoint") + 1], "sleep");
    const [expires] = flagValues(started, "--label").filter((l) =>
      l.startsWith(`${EXPIRES_LABEL}=`),
    );
    assert.ok(expires, "the sandbox carries its expiry");
    const seconds = Number(expires.split("=")[1]);
    const nowSeconds = Math.floor(Date.now() / 1000);
    assert.ok(seconds > nowSeconds && seconds <= nowSeconds + lifetimeSeconds(15), expires);
  });

  it("looks for expired resources before it starts anything", async () => {
    const res = await run(makeRepo({ committed: { ".security/scan-recipe.yml": VALID } }));
    assert.equal(res.code, 0, res.text);
    const calls = lifecycle(res);
    assert.deepEqual(
      calls.slice(0, 3).map((a) => a.slice(0, 2)),
      [
        ["ps", "-a"],
        ["image", "ls"],
        ["network", "ls"],
      ],
    );
    assert.equal(calls[3][0], "pull");
  });
});
