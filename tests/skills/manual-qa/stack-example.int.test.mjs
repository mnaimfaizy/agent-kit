/**
 * Runs ADAPTER.md's worked `up` and `down` as written, with free ports in
 * place of its fixed ones and a stand-in for `docker`.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ADAPTER = join(HERE, "..", "..", "..", "skills", "manual-qa", "ADAPTER.md");
const example = /```js\n(\/\/ scripts\/qa-stack\.mjs[\s\S]*?)```/.exec(
  readFileSync(ADAPTER, "utf8").replace(/\r\n/g, "\n"),
)?.[1];

const listen = (port) =>
  new Promise((done, fail) => {
    const server = createServer((_, res) => res.end("the developer's own"));
    server.once("error", fail);
    server.listen(port, "localhost", () => done(server));
  });
const close = (server) => new Promise((done) => server.close(done));

async function freePorts() {
  const servers = [await listen(0), await listen(0)];
  const ports = servers.map((server) => server.address().port);
  await Promise.all(servers.map(close));
  return ports;
}

const SERVER = `import { createServer } from "node:http";
const port = Number(process.env.PORT ?? process.argv[process.argv.indexOf("--port") + 1]);
const host = process.env.VITE_API_URL ? "localhost" : "127.0.0.1";
createServer((_, res) => res.end(process.env.VITE_API_URL ?? "api")).listen(port, host);
`;

/** What the server on `port` sends, on whichever loopback address it took. */
const get = (port) =>
  Promise.any(
    ["127.0.0.1", "[::1]"].map(async (host) => (await fetch(`http://${host}:${port}`)).text()),
  );

/** A repository with an API and a development server, and the example's script. */
function repository(api, web) {
  const repo = mkdtempSync(join(tmpdir(), "qa-stack-"));
  const write = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  write("package.json", JSON.stringify({ private: true, workspaces: ["api", "web"] }));
  write("node_modules/.keep", "");
  write("api/package.json", JSON.stringify({ name: "api", scripts: { start: "node s.mjs" } }));
  write("web/package.json", JSON.stringify({ name: "web", scripts: { dev: "node s.mjs" } }));
  write("api/s.mjs", SERVER);
  write("web/s.mjs", SERVER);
  write("bin/docker", '#!/bin/sh\necho "$@" >> docker.log\n');
  chmodSync(join(repo, "bin/docker"), 0o755);
  write("scripts/qa-stack.mjs", example.replaceAll("4000", api).replaceAll("5173", web));
  const run = (step) =>
    spawnSync(process.execPath, ["scripts/qa-stack.mjs", step], {
      cwd: repo,
      encoding: "utf8",
      timeout: 90_000,
      env: { ...process.env, PATH: `${join(repo, "bin")}${delimiter}${process.env.PATH}` },
    });
  return { repo, run };
}

const skip = process.platform === "win32" ? "the docker stand-in is a POSIX script" : false;

test(
  "the worked example starts both servers, prints the address and stops both",
  { skip },
  async () => {
    assert.ok(example, "ADAPTER.md holds the example");
    const [api, web] = await freePorts();
    const { repo, run } = repository(api, web);
    try {
      const up = run("up");
      assert.equal(up.status, 0, up.stderr);
      assert.match(up.stdout, new RegExp(`http://localhost:${web}`));
      assert.equal(await get(web), `http://localhost:${api}`, "the app calls the stack's own API");

      const down = run("down");
      assert.equal(down.status, 0, down.stderr);
      for (const port of [api, web]) await assert.rejects(get(port));
      assert.match(readFileSync(join(repo, "docker.log"), "utf8"), /-p myapp-qa down/);
    } finally {
      run("down");
      rmSync(repo, { recursive: true, force: true });
    }
  },
);

test(
  "the worked example refuses a port another server holds, and leaves it up",
  { skip },
  async () => {
    const [api, web] = await freePorts();
    const { repo, run } = repository(api, web);
    const own = await listen(web);
    try {
      const up = run("up");
      assert.equal(up.status, 1);
      assert.match(up.stderr, new RegExp(`${web}.*in use`));
      assert.equal(own.listening, true);
    } finally {
      await close(own);
      rmSync(repo, { recursive: true, force: true });
    }
  },
);
