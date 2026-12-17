// Contract for the host builds on Docker Engine: `docker build`
// runs on the host's engine under its default runtime, outside the sandbox
// runtime, so no build reaches the network, bar a Custom harness's layer on
// the kit's base (Debian's packages), and a Custom harness's npm package is
// installed inside the sandbox before anything is copied in. The runtimes are
// fake shims behind the CLI's real process allowlist.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { connect, createServer } from "node:net";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { startEgressProxy } from "../cli/src/deep-scan/egress.mjs";
import {
  gvisorWith,
  lifecycle,
  makeRepo,
  recipe,
  run,
  stdinOf,
  VALID,
} from "./cli-deep-scan-fixtures.mjs";

const FILE = readFileSync(
  fileURLToPath(new URL("./fixtures/custom-harness/valid.json", import.meta.url)),
  "utf8",
);
const PATH = ".agent-kit/harnesses/mine.json";
const ENV = { PATH: "/usr/bin", OPENAI_API_KEY: "sk-proj-fake-openai-key-for-tests-only-0123" };
const HARNESS = ["--harness", "custom:mine"];
const ATTESTED = JSON.stringify({
  ...JSON.parse(FILE),
  support_levels: { "deep-scan": { level: "tried", run: "https://github.com/o/r/actions/runs/2" } },
});

const builds = (res) => lifecycle(res).filter((a) => a[0] === "build");
const tagOf = (args) => args[args.indexOf("--tag") + 1];
const offline = (args) => {
  const i = args.indexOf("--network");
  return i >= 0 && args[i + 1] === "none";
};

describe("host builds on Docker Engine reach no network", () => {
  it("builds a recipe's Dockerfile, the harness layer and the relay with --network none", async () => {
    const text = recipe({ drop: ["image"], add: "dockerfile: scan.Dockerfile" });
    const dir = makeRepo({
      committed: { ".security/scan-recipe.yml": text, "scan.Dockerfile": "FROM node:22\n" },
    });
    const res = await run(dir);
    assert.equal(res.code, 0, res.text);
    const all = builds(res);
    assert.equal(all.length, 3, JSON.stringify(all));
    for (const b of all) assert.ok(offline(b), JSON.stringify(b));
    assert.match(res.out, /Image: building scan\.Dockerfile .*with no network/);
  });

  it("builds the harness layer on a recipe's image with --network none", async () => {
    const res = await run(makeRepo({ committed: { ".security/scan-recipe.yml": VALID } }));
    assert.equal(res.code, 0, res.text);
    const layer = builds(res).find((b) => !tagOf(b).endsWith("-relay"));
    assert.ok(offline(layer), JSON.stringify(layer));
  });
});

describe("a Custom harness on Docker Engine is installed in the sandbox", () => {
  const custom = (text) =>
    run(makeRepo({ committed: { ".security/scan-recipe.yml": text, [PATH]: ATTESTED } }), HARNESS, {
      env: ENV,
      provingRun: false,
    });

  it("installs it after the sandbox starts and before anything is copied in, never in a build", async () => {
    const res = await custom(VALID);
    assert.equal(res.code, 0, res.text);
    const calls = lifecycle(res);
    const layer = builds(res).find((b) => !tagOf(b).endsWith("-relay"));
    assert.ok(offline(layer), JSON.stringify(layer));
    const layerText = stdinOf(res, (a) => a[0] === "build" && tagOf(a) === tagOf(layer)).toString(
      "utf8",
    );
    assert.doesNotMatch(layerText, /npm install/);
    const started = calls.findIndex(
      (a) => a[0] === "run" && a.includes("--detach") && a.includes("sleep"),
    );
    const installs = calls.findIndex(
      (a) => a[0] === "exec" && /npm install --global .*'@openai\/codex@0\.172\.0'/.test(a.at(-1)),
    );
    const copiedIn = calls.findIndex((a) => a[0] === "exec" && a.includes("-i"));
    assert.ok(
      started >= 0 && started < installs && installs < copiedIn,
      String([started, installs, copiedIn]),
    );
    assert.ok(calls[installs].some((a) => /^HTTPS_PROXY=http:\/\//.test(a)));
    assert.ok(calls[installs].includes("0:0"));
    assert.match(
      res.out,
      /installed from npm inside the sandbox, with only registry\.npmjs\.org reachable/,
    );
  });

  it("keeps the network for the kit's base alone, which installs Debian's packages", async () => {
    const res = await custom(recipe({ drop: ["image"] }));
    assert.equal(res.code, 0, res.text);
    const layer = builds(res).find((b) => !tagOf(b).endsWith("-relay"));
    assert.ok(!offline(layer), JSON.stringify(layer));
    const layerText = stdinOf(res, (a) => a[0] === "build" && tagOf(a) === tagOf(layer)).toString(
      "utf8",
    );
    assert.match(layerText, /apt-get install/);
    assert.doesNotMatch(layerText, /npm install/);
  });

  it("ends before anything is copied in when the install fails", async () => {
    const dir = makeRepo({ committed: { ".security/scan-recipe.yml": VALID, [PATH]: ATTESTED } });
    const res = await run(dir, HARNESS, {
      env: ENV,
      provingRun: false,
      host: gvisorWith({ "~npm install --global": { status: 1, stderr: "E404" } }),
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /FAILED {2}installing @openai\/codex@0\.172\.0 in the sandbox/);
    assert.ok(!lifecycle(res).some((a) => a[0] === "exec" && a.includes("-i")));
  });
});

describe("the setup proxy, narrowed", () => {
  it("ends every open tunnel and refuses a host it no longer allows", async () => {
    const echo = createServer((s) => s.pipe(s));
    await new Promise((resolve) => echo.listen(0, "127.0.0.1", resolve));
    const port = echo.address().port;
    const other = createHttpServer((_, res) => res.end("ok"));
    await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
    const otherPort = other.address().port;
    const proxy = await startEgressProxy({
      registries: [`127.0.0.1:${port}`],
      bind: "127.0.0.1",
    });
    const tunnel = (to) =>
      new Promise((resolve, reject) => {
        const s = connect(proxy.port, "127.0.0.1", () => {
          s.write(`CONNECT 127.0.0.1:${to} HTTP/1.1\r\nHost: 127.0.0.1:${to}\r\n\r\n`);
        });
        s.once("data", (d) => resolve({ s, answer: d.toString("utf8") }));
        s.on("error", reject);
      });
    try {
      const open = await tunnel(port);
      assert.match(open.answer, /^HTTP\/1\.1 200/);
      const closed = new Promise((resolve) => open.s.once("close", resolve));
      proxy.narrow([`127.0.0.1:${otherPort}`]);
      await closed;
      const refused = await tunnel(port);
      assert.match(refused.answer, /^HTTP\/1\.1 403/);
      refused.s.destroy();
      const allowed = await tunnel(otherPort);
      assert.match(allowed.answer, /^HTTP\/1\.1 200/);
      allowed.s.destroy();
    } finally {
      await proxy.close();
      await new Promise((resolve) => echo.close(resolve));
      await new Promise((resolve) => other.close(resolve));
    }
  });
});
