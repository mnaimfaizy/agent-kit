// Contract for the `anthropic` provider profile
// (cli/src/model-proxy/profiles/anthropic.mjs, ADR 0023): its routes, its
// body filter and its usage reducer, through the proxy core in front of a
// local fake upstream.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import { startProxy } from "../cli/src/model-proxy/core.mjs";
import { modelCeiling } from "../cli/src/model-proxy/model-ceiling.mjs";
import {
  anthropic,
  FORWARDED_HEADERS,
  requestRefusal,
} from "../cli/src/model-proxy/profiles/anthropic.mjs";

const REAL = "sk-ant-api03-fake-real-key-for-profile-tests";
const SSE = "text/event-stream";
const JSON_TYPE = "application/json";
const TURN = { model: "claude-test", max_tokens: 100, messages: [] };

/** One stream event, as the Messages API writes it. */
const event = (data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;

/** Run `body` with the profile's proxy in front of a fake upstream answering `text`. */
async function withProxy({ type = JSON_TYPE, text = "{}", ...opts }, body) {
  const seen = [];
  const api = createServer((req, res) => {
    const call = { method: req.method, url: req.url, headers: req.headers, body: "" };
    seen.push(call);
    req.on("data", (c) => (call.body += c));
    req.on("end", () => res.writeHead(200, { "content-type": type }).end(text));
  });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  const proxy = await startProxy(anthropic, {
    credential: REAL,
    kind: "api-key",
    bind: "127.0.0.1",
    upstream: `http://127.0.0.1:${api.address().port}`,
    ...opts,
  });
  const send = ({ method = "POST", path = "/v1/messages", request = TURN, headers, raw } = {}) =>
    fetch(`http://127.0.0.1:${proxy.port}${path}`, {
      method,
      headers,
      ...(method === "GET" ? {} : { body: raw ?? JSON.stringify(request) }),
    });
  try {
    await body({ seen, proxy, send });
  } finally {
    await proxy.close();
    await new Promise((r) => api.close(r));
  }
}

describe("the anthropic profile's upstream, credentials and routes", () => {
  it("is a frozen description of the Messages API at api.anthropic.com", () => {
    assert.equal(anthropic.upstream, "https://api.anthropic.com");
    assert.ok(Object.isFrozen(anthropic));
  });

  it("writes an API key as x-api-key and a subscription token as a bearer value", () => {
    assert.deepEqual(anthropic.credentialKinds["api-key"]("k"), ["x-api-key", "k"]);
    assert.deepEqual(anthropic.credentialKinds.subscription("t"), ["authorization", "Bearer t"]);
  });

  it("forwards POST to the two Messages API paths, and nothing else", () =>
    withProxy({}, async ({ seen, send }) => {
      for (const path of ["/v1/messages?beta=true", "/v1/messages/count_tokens"]) {
        assert.equal((await send({ path })).status, 200, path);
      }
      for (const [method, path] of [
        ["GET", "/v1/models"],
        ["GET", "/v1/messages"],
        ["POST", "/v1/files"],
        ["POST", "/v1/complete"],
        ["POST", "/v1/messages/batches"],
        ["POST", "/api/oauth/profile"],
      ]) {
        assert.equal((await send({ method, path })).status, 403, `${method} ${path}`);
      }
      assert.deepEqual(
        seen.map((s) => s.url),
        ["/v1/messages?beta=true", "/v1/messages/count_tokens"],
      );
    }));
});

// Every header the pinned Claude Code (2.1.328) sent the stub model on its
// Messages API calls, on each credential path, with the value it sent: the
// API-key path (`--bare`) and the subscription path send the same headers but
// for their credential and their betas. `x-claude-code-session-id` and the
// `x-stainless-*` values depend on the run and its machine; the rest are as
// captured. The decision for each is recorded on #555; a pin bump captures
// them again.
const CAPTURED_BETAS = Object.freeze({
  "api-key": [
    "claude-code-20250219",
    "interleaved-thinking-2025-05-14",
    "context-management-2025-06-27",
    "per-turn-control-2026-07-01",
    "thinking-token-count-2026-05-13",
    "effort-2025-11-24",
  ].join(","),
  subscription: [
    "claude-code-20250219",
    "oauth-2025-04-20",
    "interleaved-thinking-2025-05-14",
    "context-management-2025-06-27",
    "per-turn-control-2026-07-01",
    "mid-conversation-tool-changes-2026-07-01",
    "thinking-token-count-2026-05-13",
    "effort-2025-11-24",
    "extended-cache-ttl-2025-04-11",
  ].join(","),
});
const claudeCodeHeaders = (kind) => ({
  ...CLAUDE_CODE_HEADERS,
  "anthropic-beta": CAPTURED_BETAS[kind],
});
const CLAUDE_CODE_HEADERS = Object.freeze({
  accept: "application/json",
  "content-type": "application/json",
  "anthropic-beta": CAPTURED_BETAS.subscription,
  "anthropic-version": "2023-06-01",
  "user-agent": "claude-cli/2.1.328 (external, sdk-cli)",
  "x-app": "cli",
  "x-claude-code-session-id": "4ef41b36-c4b3-47da-821e-70f5843182f3",
  "anthropic-dangerous-direct-browser-access": "true",
  "x-stainless-arch": "x64",
  "x-stainless-lang": "js",
  "x-stainless-os": "Linux",
  "x-stainless-package-version": "0.128.0",
  "x-stainless-retry-count": "0",
  "x-stainless-runtime": "node",
  "x-stainless-runtime-version": "v26.12.1",
  "x-stainless-timeout": "600",
});

/** Passed on: the call's own shape, its API version and betas, and who is calling. */
const PASSED = Object.freeze([
  "accept",
  "content-type",
  "anthropic-beta",
  "anthropic-version",
  "user-agent",
  "x-app",
  "x-claude-code-session-id",
]);

/** Dropped, each for a reason: none of them is needed by the Messages API. */
// Every header the pinned opencode (2.4.3) sent the stub model on an
// `anthropic/` model, with the value it sent; the trace and session ids
// change on every run.
const OPENCODE_HEADERS = Object.freeze({
  accept: "*/*",
  "content-type": "application/json",
  "anthropic-beta": "interleaved-thinking-2025-05-14,thinking-binding-controls-2026-08-01",
  "anthropic-version": "2023-06-01",
  "user-agent": "opencode/latest/2.4.3/cli",
  b3: "fe9fb9cd2f78c8b82667a87c53ae14ec-ef9b041f22e84eec-1-20bfdd51d2899209",
  traceparent: "00-fe9fb9cd2f78c8b82667a87c53ae14ec-ef9b041f22e84eec-01",
  "x-opencode-client": "cli",
  "x-opencode-project": "619422aaad69e4d1fb0eb3c5e2dc480865a6f7c9",
  "x-opencode-session": "ses_dc2113326ffeBiR5X43R2RuXzP",
  "x-opencode-session-id": "ses_dc2113326ffeBiR5X43R2RuXzP",
  "x-session-affinity": "ses_dc2113326ffeBiR5X43R2RuXzP",
  "x-session-id": "ses_dc2113326ffeBiR5X43R2RuXzP",
});

const DROPPED = Object.freeze({
  // Only a request from a browser, which sends an Origin, needs CORS allowed.
  "anthropic-dangerous-direct-browser-access": "a browser's request only",
  // The SDK's telemetry: the sandbox's platform and the SDK's own retry and timeout.
  "x-stainless-arch": "SDK telemetry",
  "x-stainless-lang": "SDK telemetry",
  "x-stainless-os": "SDK telemetry",
  "x-stainless-package-version": "SDK telemetry",
  "x-stainless-retry-count": "SDK telemetry",
  "x-stainless-runtime": "SDK telemetry",
  "x-stainless-runtime-version": "SDK telemetry",
  "x-stainless-timeout": "SDK telemetry",
  // opencode's tracing, and its own headers, for its own services: the Messages
  // API reads none of them, and the project header names the checkout.
  b3: "tracing",
  traceparent: "tracing",
  "x-opencode-client": "opencode's own",
  "x-opencode-project": "opencode's own, naming the project",
  "x-opencode-session": "opencode's own",
  "x-opencode-session-id": "opencode's own",
  "x-session-affinity": "opencode's own",
  "x-session-id": "opencode's own",
});

describe("the anthropic profile passes on only the headers it names", () => {
  it("names exactly the headers it passes on", () => {
    assert.deepEqual([...FORWARDED_HEADERS].sort(), [...PASSED].sort());
    assert.ok(Object.isFrozen(FORWARDED_HEADERS));
  });

  it("has a decision for every header the pinned Claude Code and opencode send", () => {
    for (const header of Object.keys({ ...CLAUDE_CODE_HEADERS, ...OPENCODE_HEADERS })) {
      assert.ok(PASSED.includes(header) !== Object.hasOwn(DROPPED, header), header);
    }
  });

  for (const header of PASSED) {
    it(`passes on ${header}`, () => assert.equal(anthropic.forwardsHeader(header), true));
  }
  for (const [header, why] of Object.entries(DROPPED)) {
    it(`drops ${header} (${why})`, () => assert.equal(anthropic.forwardsHeader(header), false));
  }

  it("drops its own credential header, an unknown header, and headers that pick an account", () => {
    for (const header of [
      "x-api-key",
      "x-unknown",
      "anthropic-client-platform",
      "anthropic-organization-id",
      "anthropic-workspace-id",
      "x-forwarded-for",
      "origin",
    ]) {
      assert.equal(anthropic.forwardsHeader(header), false, header);
    }
  });

  it("sends the fake upstream only opencode's headers that are named, and the key", () =>
    withProxy({}, async ({ seen, send }) => {
      const res = await send({
        headers: { ...OPENCODE_HEADERS, "x-api-key": "sk-ant-api03-the-sandbox-placeholder" },
      });
      assert.equal(res.status, 200);
      await res.text();
      const got = seen.at(-1).headers;
      const named = PASSED.filter((h) => Object.hasOwn(OPENCODE_HEADERS, h));
      const expected = [...named, "x-api-key", "content-length", "accept-encoding", "host"];
      const sent = Object.keys(got).filter((h) => h !== "connection");
      assert.deepEqual(sent.sort(), expected.sort());
      for (const header of named) assert.equal(got[header], OPENCODE_HEADERS[header], header);
      assert.equal(got["x-api-key"], REAL);
    }));

  for (const kind of ["api-key", "subscription"]) {
    it(`sends the fake upstream only the named headers and the credential, on the ${kind} path`, () =>
      withProxy({ kind }, async ({ seen, send }) => {
        const res = await send({
          headers: {
            ...claudeCodeHeaders(kind),
            "x-api-key": "sk-ant-api03-the-sandbox-placeholder",
            authorization: "Bearer sk-ant-oat01-the-sandbox-placeholder",
            "x-unknown": "dropped",
            cookie: "dropped=1",
          },
        });
        assert.equal(res.status, 200);
        await res.text();
        const got = seen.at(-1).headers;
        const credential = kind === "api-key" ? "x-api-key" : "authorization";
        const expected = [...PASSED, credential, "content-length", "accept-encoding", "host"];
        // Node's client adds `connection` on its own.
        const sent = Object.keys(got).filter((h) => h !== "connection");
        assert.deepEqual(sent.sort(), expected.sort());
        for (const header of PASSED) {
          assert.equal(got[header], claudeCodeHeaders(kind)[header], header);
        }
        assert.equal(
          got[credential],
          kind === "api-key" ? REAL : `Bearer ${REAL}`,
          "the real credential, never the sandbox's",
        );
        assert.equal(got["accept-encoding"], "identity");
        assert.equal(got["x-unknown"], undefined);
      }));
  }
});

describe("the anthropic profile's body filter lets only client tools through", () => {
  const clientTool = { name: "Read", input_schema: { type: "object" } };

  it("forwards a client tool, and refuses each way to make the API act, as an API error", () =>
    withProxy({}, async ({ seen, send }) => {
      assert.equal((await send({ request: { ...TURN, tools: [clientTool] } })).status, 200);
      for (const extra of [
        { tools: [{ type: "web_search_20250305", name: "web_search" }] },
        { tools: [clientTool, { type: "web_fetch_20250910", name: "web_fetch" }] },
        { mcp_servers: [] },
        { container: "c" },
        { system: [{ type: "text", text: "s", file_id: "f" }] },
        {
          messages: [
            { role: "user", content: [{ type: "image", source: { type: "url", url: "u" } }] },
          ],
        },
        { messages: [{ role: "assistant", content: [{ type: "server_tool_use" }] }] },
      ]) {
        const res = await send({ request: { ...TURN, ...extra } });
        assert.equal(res.status, 400, JSON.stringify(extra));
        const answer = await res.json();
        assert.equal(answer.type, "error");
        assert.equal(answer.error.type, "invalid_request_error");
      }
      assert.equal(seen.length, 1);
    }));
});

describe("the anthropic profile's body filter refuses a field that raises the price per token (#627)", () => {
  // Fast mode documents no standard request value, so any `speed` is refused.
  const REFUSED = [
    [{ speed: "fast" }, "a premium speed"],
    [{ speed: "standard" }, "a premium speed"],
    [{ speed: null }, "a premium speed"],
    [{ inference_geo: "us" }, "a premium inference_geo"],
    [{ inference_geo: "eu" }, "a premium inference_geo"],
    [{ inference_geo: null }, "a premium inference_geo"],
    [{ service_tier: "priority" }, "a premium service tier"],
    [{ service_tier: "flex" }, "a premium service tier"],
    [{ service_tier: 1 }, "a premium service tier"],
    [{ cache_control: { type: "ephemeral", ttl: "1h" } }, "a premium cache TTL"],
    [
      { system: [{ type: "text", text: "s", cache_control: { type: "ephemeral", ttl: "1h" } }] },
      "a premium cache TTL",
    ],
    [
      { tools: [{ name: "t", input_schema: {}, cache_control: { type: "ephemeral", ttl: "1h" } }] },
      "a premium cache TTL",
    ],
    [
      {
        messages: [
          { role: "user", content: [{ type: "text", text: "m", cache_control: { ttl: null } }] },
        ],
      },
      "a premium cache TTL",
    ],
  ];
  const ALLOWED = [
    {},
    { inference_geo: "global" },
    { service_tier: "auto" },
    { service_tier: "standard_only" },
    { service_tier: null },
    { system: [{ type: "text", text: "s", cache_control: { type: "ephemeral" } }] },
    { system: [{ type: "text", text: "s", cache_control: { type: "ephemeral", ttl: "5m" } }] },
  ];

  for (const [extra, reason] of REFUSED) {
    it(`refuses ${JSON.stringify(extra)} with a 400, and sends nothing upstream`, () =>
      withProxy({}, async ({ seen, send }) => {
        const res = await send({ request: { ...TURN, ...extra } });
        assert.equal(res.status, 400);
        const answer = await res.json();
        assert.equal(answer.type, "error");
        assert.equal(answer.error.type, "invalid_request_error");
        assert.match(answer.error.message, new RegExp(reason));
        assert.equal(seen.length, 0);
      }));
  }

  for (const extra of ALLOWED) {
    it(`forwards ${JSON.stringify(extra)}`, () =>
      withProxy({}, async ({ seen, send }) => {
        const res = await send({ request: { ...TURN, ...extra } });
        assert.equal(res.status, 200);
        await res.text();
        assert.equal(seen.length, 1);
      }));
  }
});

describe("the anthropic profile sends on the body it judged", () => {
  for (const [key, judged, other] of [
    ["max_tokens", "100", "5000000"],
    ["tools", "[]", '[{"type":"web_fetch_20250910","name":"web_fetch"}]'],
  ]) {
    it(`writes it out again, so ${key} given twice reaches the API once, as judged`, () =>
      withProxy({}, async ({ seen, send }) => {
        // JSON.parse keeps the last of a repeated key: the judged value goes last.
        const raw = `{"model":"claude-test","messages":[],"max_tokens":100,"${key}":${other},"${key}":${judged}}`;
        const res = await send({ raw });
        await res.text();
        assert.equal(res.status, 200);
        assert.equal(seen.length, 1);
        const sent = seen[0].body;
        assert.equal(sent.split(`"${key}"`).length - 1, 1, sent);
        assert.deepEqual(JSON.parse(sent)[key], JSON.parse(judged));
      }));
  }
});

describe("the anthropic profile's usage reducer counts each token once", () => {
  const usage = {
    input_tokens: 10,
    cache_creation_input_tokens: 20,
    cache_read_input_tokens: 30,
    output_tokens: 40,
    // Already inside the four above, or not tokens: never counted.
    cache_creation: { ephemeral_5m_input_tokens: 20 },
    server_tool_use: { web_search_requests: 9 },
  };

  it("sums the four kinds of a JSON answer, and names its model", () =>
    withProxy(
      { text: JSON.stringify({ type: "message", model: "claude-test-1", usage }) },
      async ({ proxy, send }) => {
        await (await send()).text();
        assert.equal(proxy.tokens(), 100);
        assert.deepEqual(proxy.usage(), {
          total: 100,
          kinds: { input: 10, "cache write": 20, "cache read": 30, output: 40, reserved: 0 },
        });
        assert.deepEqual(proxy.models(), ["claude-test-1"]);
      },
    ));

  it("counts a stream's cumulative usage at its highest value, and names message_start's model", () =>
    withProxy(
      {
        type: SSE,
        text: [
          event({
            type: "message_start",
            message: {
              model: "claude-test-2",
              usage: { input_tokens: 7, cache_read_input_tokens: 3, output_tokens: 1 },
            },
          }),
          event({ type: "message_delta", usage: { output_tokens: 12 } }),
          event({ type: "message_delta", usage: { input_tokens: 7, output_tokens: 25 } }),
        ].join(""),
      },
      async ({ proxy, send }) => {
        await (await send()).text();
        assert.equal(proxy.tokens(), 7 + 3 + 25);
        assert.deepEqual(proxy.usage(), {
          total: 7 + 3 + 25,
          kinds: { input: 7, "cache write": 0, "cache read": 3, output: 25, reserved: 0 },
        });
        assert.deepEqual(proxy.models(), ["claude-test-2"]);
        assert.deepEqual(proxy.usageByModel(), [
          {
            model: "claude-test-2",
            kinds: { input: 7, "cache write": 0, "cache read": 3, output: 25 },
          },
        ]);
      },
    ));

  it("settles each request to its real usage, refusing once that reaches the cap", () =>
    withProxy(
      { text: JSON.stringify({ usage: { input_tokens: 60, output_tokens: 40 } }), maxTokens: 150 },
      async ({ proxy, send }) => {
        // Each declares far more than the cap; only what was used is counted.
        const request = { ...TURN, max_tokens: 5000 };
        for (const [status, counted] of [
          [200, 100],
          [200, 200],
          [403, 200],
        ]) {
          const res = await send({ request });
          await res.text();
          assert.deepEqual([res.status, proxy.tokens()], [status, counted]);
        }
      },
    ));
});

describe("a body nested too deeply is refused for that, on either credential", () => {
  const nest = (n) => {
    let value = {};
    for (let i = 0; i < n; i++) value = { extra: value };
    return value;
  };
  const inText = (n) => ({
    messages: [{ role: "user", content: [{ type: "text", text: "m", ...nest(n) }] }],
  });
  const inSchema = (n) => ({ messages: [], tools: [{ name: "t", input_schema: nest(n) }] });

  for (const kind of ["api-key", "subscription"]) {
    it(`on ${kind}, content at the content walk's bound passes and past it keeps its reason`, () => {
      assert.equal(requestRefusal(inText(61), { kind }), null);
      assert.equal(requestRefusal(inText(62), { kind }), "content nested too deeply");
    });

    it(`on ${kind}, a tool schema past the same bound is refused as nested, not as a cache TTL`, () => {
      assert.equal(requestRefusal(inSchema(62), { kind }), null);
      assert.equal(requestRefusal(inSchema(63), { kind }), "a body nested too deeply");
    });
  }
});

describe("the model proxy refuses a model priced above the run's", () => {
  const RUN = "claude-opus-5-5";

  for (const model of ["claude-opus-5-5", "claude-haiku-5-5", "claude-haiku-4-5-20251001"]) {
    it(`forwards ${model} on a ${RUN} run`, () =>
      withProxy({ allowModel: modelCeiling(RUN) }, async ({ seen, send }) => {
        const res = await send({ request: { ...TURN, model } });
        await res.text();
        assert.equal(res.status, 200);
        assert.equal(seen.length, 1);
      }));
  }

  for (const model of [
    "claude-fable-5-1",
    "claude-opus-5",
    "claude-not-on-the-list",
    "gpt-4o-mini",
    7,
    undefined,
  ]) {
    it(`refuses ${JSON.stringify(model)} on a ${RUN} run, and sends nothing upstream`, () =>
      withProxy({ allowModel: modelCeiling(RUN) }, async ({ seen, send }) => {
        const res = await send({ request: { ...TURN, model } });
        assert.equal(res.status, 400);
        const answer = await res.json();
        assert.match(answer.error.message, /a model priced above the run's/);
        assert.equal(seen.length, 0);
      }));
  }

  it("reads the run's model past an opencode provider prefix", () => {
    const allow = modelCeiling(`anthropic/${RUN}`);
    assert.equal(allow(RUN), true);
    assert.equal(allow("claude-fable-5-1"), false);
  });

  it("finds a model by one of its Price list aliases, on either side", () => {
    const byAlias = modelCeiling("claude-sonnet-4-5");
    assert.ok(byAlias, "an alias run model is held to its price");
    assert.equal(byAlias("claude-sonnet-4-5-20250929"), true);
    assert.equal(byAlias("claude-sonnet-4-5"), true);
    assert.equal(byAlias("claude-fable-5-1"), false);
    const byKey = modelCeiling("claude-opus-4-5-20251101");
    assert.equal(byKey("claude-opus-4-5"), true);
    assert.equal(byKey("claude-sonnet-4-5"), true);
  });

  it("holds no request to a run model the Price list does not price", () => {
    assert.equal(modelCeiling("claude-not-on-the-list"), null);
    assert.equal(modelCeiling("auto"), null);
    assert.equal(modelCeiling(undefined), null);
  });
});

describe("on a subscription, the anthropic profile lets Claude Code's 1-hour cache TTL through", () => {
  it("forwards a 1-hour TTL with a subscription token, which bills plan quota", () =>
    withProxy({ kind: "subscription" }, async ({ seen, send }) => {
      const res = await send({
        request: {
          ...TURN,
          system: [{ type: "text", text: "s", cache_control: { type: "ephemeral", ttl: "1h" } }],
        },
      });
      await res.text();
      assert.equal(res.status, 200);
      assert.equal(seen.length, 1);
    }));
});
