/**
 * Contract suite for where `web.mjs` lets a sign-in value go (ADAPTER.md "Where
 * a sign-in value may go"): only to a host the run has checked. Each test signs
 * in on a real page and asserts what a second server received.
 * See ADR 0082.
 *
 * It needs Playwright with Chromium, like the browser tests in `web.int.test.mjs`.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { findPlaywright } from "../../../skills/manual-qa/adapter.mjs";
import { main, runSequence } from "../../../skills/manual-qa/web.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PLAYWRIGHT = findPlaywright(ROOT);
const skip =
  PLAYWRIGHT.chromium || process.env.AGENT_KIT_REQUIRE_CHROMIUM === "1"
    ? false
    : "Playwright with Chromium is not installed in this repository";

const EMAIL = "Admin+qa@example.test";
const PASSWORD = 'Corr3ct "Horse" & Battery';
const ENV = { QA_A_EMAIL: EMAIL, QA_A_PASSWORD: PASSWORD };

/** Runs in the page: sends what was typed to `to`, the way `how` names. */
function send(how, to, email, password) {
  const post = (body, headers = {}) => fetch(to, { method: "POST", body, headers });
  const json = JSON.stringify({ user: { email, password } });
  const ways = {
    address: () => fetch(`${to}?p=${encodeURIComponent(password)}`),
    header: () => fetch(to, { headers: { "x-password": encodeURIComponent(password) } }),
    basic: () => fetch(to, { headers: { authorization: `Basic ${btoa(`${email}:${password}`)}` } }),
    form: () => post(new URLSearchParams({ email, password })),
    json: () => post(json, { "content-type": "application/json" }),
    nested: () => post(new URLSearchParams({ data: json })),
    multipart: () => {
      const form = new FormData();
      form.append("password", password);
      return post(form);
    },
    blob: () => post(new Blob([json])),
    lower: () => post(email.toLowerCase()),
    nothing: () => post(JSON.stringify({ event: "clicked" })),
    worker: () =>
      new Promise((done, failed) => {
        const worker = new Worker("/worker.js");
        worker.onmessage = ({ data }) => (data === "sent" ? done() : failed());
        worker.postMessage({ to, body: json });
      }),
    host: () => fetch(to.replace("tracker", email)),
    builtHost: () =>
      fetch(to.replace("tracker", ["horse", "battery"].join("")), { body: json, method: "POST" }),
    stream: () => {
      const body = new Blob(["no value here"]).stream();
      return fetch(to, { method: "POST", body, duplex: "half" });
    },
    popup: async () => {
      window.open(`${to}?p=${encodeURIComponent(password)}`);
    },
    leave: async () => {
      location.href = `${to}?p=${encodeURIComponent(password)}`;
    },
    frame: async () => {
      const frame = document.createElement("iframe");
      frame.src = `${to}?p=${encodeURIComponent(password)}`;
      document.body.append(frame);
      await new Promise((done) => setTimeout(done, 300));
    },
    socket: () =>
      new Promise((done, failed) => {
        const socket = new WebSocket(to.replace("http:", "ws:"));
        socket.onopen = () => {
          socket.send("hello");
          setTimeout(() => socket.send(new TextEncoder().encode(json)), 100);
        };
        socket.onmessage = () => done();
        socket.onclose = () => failed();
      }),
    protocol: () =>
      new Promise((done, failed) => {
        const socket = new WebSocket(to.replace("http:", "ws:"), [encodeURIComponent(password)]);
        socket.onclose = () => failed();
      }),
    path: () => fetch(`${to}/users/${email}`),
    upper: () => post(JSON.stringify({ user: email.toUpperCase() })),
    workerSocket: () =>
      new Promise((done, failed) => {
        const worker = new Worker("/worker.js");
        worker.onmessage = ({ data }) => (data === "sent" ? done() : failed());
        worker.postMessage({ socket: to.replace("http:", "ws:"), body: json });
      }),
    closed: async () => {
      const kept = ["SharedWorker", "WebTransport", "RTCPeerConnection"].filter((n) => n in window);
      await navigator.serviceWorker.register("/worker.js").catch(() => {});
      const workers = await navigator.serviceWorker.getRegistrations();
      return [...kept, ...workers.map(() => "service worker")].join(",") || "none";
    },
    beacon: async () => {
      navigator.sendBeacon(to, new Blob([json]));
      await new Promise((done) => setTimeout(done, 300));
    },
  };
  return ways[how]();
}

const SIGN_IN = `<!doctype html><title>t</title>
<label>Email <input id="email"></label>
<label>Password <input id="password" type="password"></label>
<button>Sign in</button><p role="status"></p>
<script>${send}
const query = new URLSearchParams(location.search);
document.querySelector("button").onclick = async () => {
  const value = (id) => document.getElementById(id).value;
  const said = await send(query.get("how"), query.get("to"), value("email"), value("password"))
    .then((text) => (typeof text === "string" ? text : "sent"), () => "failed");
  for (const id of ["email", "password"]) document.getElementById(id).value = "";
  document.querySelector("[role=status]").textContent = "done: " + said;
};</script>`;

/** Every request the second server received, preflights left out. */
const received = [];
let app;
let api;
let appPort;
let apiPort;
let dir;

before(async () => {
  app = createServer((req, res) => {
    const js = req.url === "/worker.js";
    res.writeHead(200, { "content-type": js ? "text/javascript" : "text/html" });
    res.end(
      js
        ? "onmessage = ({ data }) => { if (data.socket) {" +
            "  const socket = new WebSocket(data.socket);" +
            "  socket.onopen = () => socket.send(data.body);" +
            "  socket.onmessage = () => postMessage('sent');" +
            "  socket.onerror = () => postMessage('failed'); return; }" +
            " fetch(data.to, { method: 'POST', body: data.body })" +
            ".then(() => postMessage('sent'), () => postMessage('failed')); };"
        : SIGN_IN,
    );
  });
  api = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
      const headers = { ...cors, "access-control-allow-headers": "authorization, *" };
      if (req.method !== "OPTIONS") received.push({ url: req.url, headers: req.headers, body });
      const to = new URL(req.url, "http://x").searchParams.get("redirect");
      res.writeHead(to ? 307 : 200, to ? { ...headers, location: to } : headers);
      res.end();
    });
  });
  // Just enough of a WebSocket server: it keeps each message, and answers the ones with a value.
  api.on("upgrade", (req, socket) => {
    const accept = createHash("sha1")
      .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const protocol = req.headers["sec-websocket-protocol"];
    if (protocol) received.push({ url: req.url, protocol });
    socket.on("error", () => {});
    socket.unref();
    socket.on("data", (frame) => {
      if ((frame[0] & 0x0f) === 8) return socket.end();
      const length = frame[1] & 0x7f;
      const start = length === 126 ? 4 : 2;
      const mask = frame.subarray(start, start + 4);
      const text = Buffer.from(frame.subarray(start + 4).map((b, i) => b ^ mask[i % 4])).toString();
      received.push({ url: req.url, body: text });
      if (text.includes("password")) socket.write(Buffer.from([0x81, 2, 0x6f, 0x6b]));
    });
  });
  for (const server of [app, api]) await new Promise((done) => server.listen(0, done));
  appPort = app.address().port;
  apiPort = api.address().port;

  // The repository's own Playwright, with example hostnames answered by this machine.
  dir = mkdtempSync(join(tmpdir(), "web-hosts-"));
  const wrapped = join(dir, "node_modules", "playwright");
  mkdirSync(wrapped, { recursive: true });
  writeFileSync(join(dir, "package.json"), "{}");
  writeFileSync(
    join(wrapped, "index.js"),
    `const { chromium } = require(${JSON.stringify(join(ROOT, "node_modules", "playwright"))});
const args = ["--host-resolver-rules=MAP *.example.com 127.0.0.1, MAP *.example.org 127.0.0.1"];
module.exports = { chromium: {
  executablePath: () => chromium.executablePath(),
  launch: async (options) => {
    const browser = await chromium.launch({ ...options, args });
    if (!process.env.TEST_NO_SOCKET_PROTOCOLS) return browser;
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (given) => {
      const context = await newContext(given);
      const route = context.routeWebSocket.bind(context);
      context.routeWebSocket = (match, handler) =>
        route(match, (socket) => handler(Object.assign(socket, { protocols: undefined })));
      return context;
    };
    return browser;
  },
} };`,
  );
});

after(() => {
  for (const server of [app, api]) {
    server.closeAllConnections();
    server.close();
  }
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  received.length = 0;
});

/** A host no run has checked: it carries no test-environment label. */
const UNCHECKED = "tracker.example.com";
const at = (host, path = "/in") => `http://${host}:${apiPort}${path}`;

const runDriver = (sequence, { host = "localhost", env = ENV, flags = [] } = {}) => {
  const out = mkdtempSync(join(dir, "out-"));
  const file = join(out, "sequence.json");
  writeFileSync(file, JSON.stringify(sequence));
  const argv = ["run", file, "--base", `http://${host}:${appPort}`, "--out", join(out, "web")];
  return main([...argv, ...flags], { env, cwd: dir }).then(({ code, out: stdout }) => ({
    code,
    stdout,
    folder: join(out, "web"),
  }));
};

/** Signs in on the page, which sends the values `how` to `to`, and reads what the run recorded. */
async function signIn(how, to, options = {}) {
  const path = `/sign-in?${new URLSearchParams({ how, to })}`;
  const actions = [
    { goto: path },
    { fill: { label: "Email" }, value: "{{env:QA_A_EMAIL}}" },
    { fill: { label: "Password" }, value: "{{env:QA_A_PASSWORD}}" },
    { click: { role: "button", name: "Sign in" } },
    { step: "The answer", subject: { text: "done:" } },
  ].map((action) => ({ session: "A", ...action }));
  const { code, stdout, folder } = await runDriver({ actions }, options);
  const written = readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .map((name) => readFileSync(join(folder, name), "utf8"))
    .join("\n");
  for (const value of Object.values(options.env ?? ENV))
    for (const form of [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)])
      for (const text of [stdout, written])
        assert.ok(!text.toLowerCase().includes(form.toLowerCase()), `${how}: a value was written`);
  const steps = JSON.parse(readFileSync(join(folder, "steps.json"), "utf8"));
  const summary = JSON.parse(stdout);
  assert.deepEqual(
    summary.blocked ?? [],
    steps.blocked,
    "the summary says what the step file says",
  );
  // A request can leave just after its click returned, while the next action runs.
  const blocked = steps.blocked.map(({ step, ...entry }) => {
    assert.ok([4, 5].includes(step), `${how}: step ${step}`);
    return entry;
  });
  return { code, blocked, said: steps.steps[0]?.text };
}

for (const [how, variables] of [
  ["address", ["QA_A_PASSWORD"]],
  ["header", ["QA_A_PASSWORD"]],
  ["basic", ["QA_A_EMAIL", "QA_A_PASSWORD"]],
  ["form", ["QA_A_EMAIL", "QA_A_PASSWORD"]],
  ["json", ["QA_A_EMAIL", "QA_A_PASSWORD"]],
  ["nested", ["QA_A_EMAIL", "QA_A_PASSWORD"]],
  ["multipart", ["QA_A_PASSWORD"]],
  ["blob", ["QA_A_EMAIL", "QA_A_PASSWORD"]],
  ["lower", ["QA_A_EMAIL"]],
  ["beacon", ["QA_A_EMAIL", "QA_A_PASSWORD"]],
  ["worker", ["QA_A_EMAIL", "QA_A_PASSWORD"]],
])
  test(`a sign-in value sent to an unchecked host is blocked: ${how}`, { skip }, async () => {
    const { code, blocked, said } = await signIn(how, at(UNCHECKED));
    assert.deepEqual(received, []);
    assert.deepEqual(blocked, [{ session: "A", host: `${UNCHECKED}:${apiPort}`, variables }]);
    assert.equal(said, how === "beacon" ? "done: sent" : "done: failed");
    assert.equal(code, 0, "a block fails the request, not the run");
  });

test("a sign-in from one local port to another still works", { skip }, async () => {
  for (const host of ["localhost", "127.0.0.1", "api.localhost"]) {
    received.length = 0;
    const { blocked, said } = await signIn("json", at(host));
    assert.equal(said, "done: sent", host);
    assert.deepEqual(blocked, []);
    assert.equal(JSON.parse(received[0].body).user.password, PASSWORD);
  }
});

test("a request with no sign-in value goes to any host as before", { skip }, async () => {
  const { blocked, said } = await signIn("nothing", at(UNCHECKED));
  assert.equal(said, "done: sent");
  assert.deepEqual(blocked, []);
  assert.deepEqual(
    received.map(({ body }) => body),
    ['{"event":"clicked"}'],
  );
});

test(
  "a host confirmed on a `url` run, and an allowed sign-in service, are let through",
  { skip },
  async () => {
    for (const [host, flags, options] of [
      ["api.qa.example.com", ["--sign-in-host", "api.qa.example.com"], { host: "qa.example.com" }],
      ["qa.example.com", [], { host: "qa.example.com" }],
      ["acme.example.org", ["--sign-in-service", "acme.example.org"], {}],
    ]) {
      received.length = 0;
      const { blocked, said } = await signIn("json", at(host), { ...options, flags });
      assert.equal(said, "done: sent", host);
      assert.deepEqual(blocked, []);
      assert.equal(received.length, 1);
    }
  },
);

test("allowing one host opens no other", { skip }, async () => {
  const flags = ["--sign-in-host", "qa.example.com", "--sign-in-service", "acme.example.org"];
  for (const host of ["api.qa.example.com", "other.example.org"]) {
    const { blocked } = await signIn("json", at(host), { flags });
    assert.equal(blocked[0].host, `${host}:${apiPort}`);
  }
  assert.deepEqual(received, []);
});

test("a host the host rule refuses cannot be given on the command line", { skip }, async () => {
  for (const [flag, host] of [
    ["--sign-in-host", "acme.example.org"],
    ["--sign-in-host", "staging.prod.example.com"],
    ["--sign-in-service", "live.example.org"],
    ["--sign-in-service", "203.0.113.7"],
    ["--sign-in-service", "https://user:pw@acme.example.org"],
  ]) {
    const { code, stdout, folder } = await runDriver(
      { actions: [{ session: "A", goto: "/" }] },
      { flags: [flag, host] },
    );
    assert.equal(code, 2, host);
    assert.match(stdout, new RegExp(`^${flag}: `));
    assert.ok(!stdout.includes("user:pw"));
    assert.equal(existsSync(folder), false);
  }
  for (const flags of [["--sign-in-host"], ["--sign-in-service", "--video"]])
    assert.equal((await runDriver({ actions: [] }, { flags })).code, 2);
});

test(
  "a redirect that would resend a sign-in value to an unchecked host is blocked",
  { skip },
  async () => {
    for (const how of ["json", "worker"]) {
      received.length = 0;
      const { blocked, said } = await signIn(
        how,
        at("localhost", `/first?redirect=${encodeURIComponent(at(UNCHECKED))}`),
      );
      assert.equal(said, "done: failed", how);
      assert.deepEqual(
        received.map(({ url }) => url.split("?")[0]),
        ["/first"],
      );
      assert.equal(blocked[0].host, `${UNCHECKED}:${apiPort}`);
    }
  },
);

test(
  "a frame, a popup or a navigation that carries a value away is blocked and recorded",
  { skip },
  async () => {
    for (const how of ["frame", "popup", "leave"]) {
      const { code, blocked } = await signIn(how, at(UNCHECKED));
      assert.deepEqual(received, [], how);
      assert.equal(code, how === "frame" ? 0 : 1, how);
      assert.deepEqual(blocked, [
        { session: "A", host: `${UNCHECKED}:${apiPort}`, variables: ["QA_A_PASSWORD"] },
      ]);
    }
  },
);

test(
  "a page's WebSocket to an unchecked host is closed at the message that carries a value",
  { skip },
  async () => {
    const { blocked, said } = await signIn("socket", at(UNCHECKED));
    assert.equal(said, "done: failed");
    assert.deepEqual(
      received.map(({ body }) => body),
      ["hello"],
    );
    assert.equal(blocked.length, 1);
    assert.equal(blocked[0].host, `${UNCHECKED}:${apiPort}`);
    assert.deepEqual(blocked[0].variables, ["QA_A_EMAIL", "QA_A_PASSWORD"]);
    received.length = 0;
    assert.equal((await signIn("socket", at("localhost"))).said, "done: sent");
    assert.equal(received.length, 2);
  },
);

test("a WebSocket whose subprotocol carries a value is not opened", { skip }, async () => {
  const { blocked, said } = await signIn("protocol", at(UNCHECKED));
  assert.equal(said, "done: failed");
  assert.deepEqual(received, []);
  assert.deepEqual(blocked, [
    { session: "A", host: `${UNCHECKED}:${apiPort}`, variables: ["QA_A_PASSWORD"] },
  ]);
});

test(
  "a Playwright that does not say a WebSocket's subprotocols opens none to an unchecked host",
  { skip },
  async () => {
    process.env.TEST_NO_SOCKET_PROTOCOLS = "1";
    try {
      const { blocked, said } = await signIn("protocol", at(UNCHECKED));
      assert.equal(said, "done: failed");
      assert.deepEqual(received, []);
      assert.deepEqual(blocked, [{ session: "A", host: `${UNCHECKED}:${apiPort}`, variables: [] }]);
      assert.equal((await signIn("socket", at("localhost"))).said, "done: sent");
    } finally {
      delete process.env.TEST_NO_SOCKET_PROTOCOLS;
    }
  },
);

test("a worker's WebSocket reaches a checked host only", { skip }, async () => {
  assert.equal((await signIn("workerSocket", at(UNCHECKED))).said, "done: failed");
  assert.deepEqual(received, []);
  assert.equal((await signIn("workerSocket", at("localhost"))).said, "done: sent");
});

test(
  "the ways out the driver cannot read are closed, only when a sign-in value is filled",
  { skip },
  async () => {
    assert.equal((await signIn("closed", at("localhost"))).said, "done: none");
    const { stdout, folder } = await runDriver({
      actions: [
        { session: "A", goto: "/sign-in?how=closed" },
        { session: "A", click: { role: "button", name: "Sign in" } },
        { session: "A", step: "The answer", subject: { text: "done:" } },
      ],
    });
    assert.equal(JSON.parse(stdout).completed, true);
    const { steps } = JSON.parse(readFileSync(join(folder, "steps.json"), "utf8"));
    assert.equal(steps[0].text, "done: SharedWorker,WebTransport,RTCPeerConnection,service worker");
  },
);

test("a username is held back as a whole value, not as part of a word", { skip }, async () => {
  const env = { QA_A_EMAIL: EMAIL, QA_A_PASSWORD: PASSWORD, QA_A_USERNAME: "clicked" };
  const fill = async (value, how = "nothing") => {
    received.length = 0;
    const query = new URLSearchParams({ how, to: at(UNCHECKED) });
    const { folder } = await runDriver(
      {
        actions: [
          { session: "A", goto: `/sign-in?${query}` },
          { session: "A", fill: { label: "Email" }, value: "{{env:QA_A_USERNAME}}" },
          { session: "A", click: { role: "button", name: "Sign in" } },
          { session: "A", step: "The answer", subject: { text: "done:" } },
        ],
      },
      { env: { ...env, QA_A_USERNAME: value } },
    );
    return JSON.parse(readFileSync(join(folder, "steps.json"), "utf8")).blocked;
  };
  assert.deepEqual((await fill("clicked"))[0].variables, ["QA_A_USERNAME"]);
  assert.deepEqual(received, []);
  for (const how of ["path", "upper"]) {
    assert.deepEqual((await fill("qa-buyer", how))[0]?.variables, ["QA_A_USERNAME"], how);
    assert.deepEqual(received, [], how);
  }
  assert.deepEqual(await fill("click"), []);
  assert.equal(received.length, 1);
});

test("a host that holds the value itself is redacted in the record", { skip }, async () => {
  const env = { ...ENV, QA_A_EMAIL: "horsebattery" };
  const { blocked } = await signIn("host", at(UNCHECKED), { env });
  assert.equal(blocked[0].host, `[redacted:QA_A_EMAIL].example.com:${apiPort}`);
  const unfilled = { ...ENV, QA_B_SECRET: "HorseBattery" };
  const second = await signIn("builtHost", at(UNCHECKED), { env: unfilled });
  assert.equal(second.blocked[0].host, `[redacted:QA_B_SECRET].example.com:${apiPort}`);
});

test("a body the driver cannot read is blocked, and names no variable", { skip }, async () => {
  const { blocked, said } = await signIn("stream", at(UNCHECKED));
  assert.equal(said, "done: failed");
  assert.deepEqual(received, []);
  assert.deepEqual(blocked, [{ session: "A", host: `${UNCHECKED}:${apiPort}`, variables: [] }]);
});

test("a Playwright that cannot read a WebSocket signs nobody in", async () => {
  const out = mkdtempSync(join(tmpdir(), "web-old-playwright-"));
  let fills = 0;
  const page = {
    getByLabel: () => ({ evaluate: async () => ({}), fill: async () => (fills += 1) }),
  };
  const context = {
    setDefaultTimeout: () => {},
    setDefaultNavigationTimeout: () => {},
    newPage: async () => page,
    close: async () => {},
  };
  const browser = { newContext: async () => context, close: async () => {} };
  try {
    const result = await runSequence(
      { actions: [{ session: "A", fill: { label: "Password" }, value: "{{env:QA_A_PASSWORD}}" }] },
      {
        base: "http://localhost:3000",
        env: ENV,
        out,
        video: false,
        playwright: { chromium: { launch: async () => browser } },
      },
    );
    assert.equal(result.completed, false);
    assert.match(result.error.why, /cannot read what a WebSocket sends, so nobody signs in/);
    assert.equal(fills, 0);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
