// Contract for the `openai` provider profile
// (cli/src/model-proxy/profiles/openai.mjs, ADR 0023): its one route, its
// body filter, its header allowlist and its usage reducer, through the proxy
// core in front of a local fake upstream.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { request as httpRequest } from "node:http";
import { describe, it } from "node:test";
import { startProxy } from "../cli/src/model-proxy/core.mjs";
import { modelCeiling } from "../cli/src/model-proxy/model-ceiling.mjs";
import { FACTS } from "../cli/src/harness/codex.mjs";
import {
  CEILING_MODELS,
  OUTPUT_CEILING,
  openai,
  UNKNOWN_MODEL_OUTPUT,
} from "../cli/src/model-proxy/profiles/openai.mjs";

const REAL = "sk-proj-fake-real-key-for-profile-tests";
const CALLER = "agent-kit-deep-scan-placeholder-0123456789abcdef";
const SSE = "text/event-stream";
const JSON_TYPE = "application/json";
const TURN = { model: "gpt-test", stream: true, store: false, input: [] };

/** One stream event, as the Responses API writes it. */
const event = (data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;

/** A POST with exactly these headers, which `fetch` would not allow for all of them. */
function post(port, path, body, headers) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "POST", headers }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** Run `body` with the profile's proxy in front of a fake upstream answering `text`. */
async function withProxy({ type = JSON_TYPE, text = "{}", status = 200, ...opts }, body) {
  const seen = [];
  const api = createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    req.resume();
    req.on("end", () => res.writeHead(status, { "content-type": type }).end(text));
  });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  const proxy = await startProxy(openai, {
    credential: REAL,
    kind: "api-key",
    bind: "127.0.0.1",
    upstream: `http://127.0.0.1:${api.address().port}`,
    ...opts,
  });
  const send = ({ method = "POST", path = "/v1/responses", request = TURN, headers = {} } = {}) =>
    fetch(`http://127.0.0.1:${proxy.port}${path}`, {
      method,
      headers,
      ...(method === "GET" ? {} : { body: JSON.stringify(request) }),
    });
  try {
    await body({ seen, proxy, send });
  } finally {
    await proxy.close();
    await new Promise((r) => api.close(r));
  }
}

/** Run `body` behind the profile's proxy, with the bodies its upstream received. */
async function withBodies(body) {
  const bodies = [];
  const api = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      bodies.push(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200, { "content-type": JSON_TYPE }).end("{}");
    });
  });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  const proxy = await startProxy(openai, {
    credential: REAL,
    kind: "api-key",
    bind: "127.0.0.1",
    upstream: `http://127.0.0.1:${api.address().port}`,
  });
  try {
    await body({ bodies, proxy });
  } finally {
    await proxy.close();
    await new Promise((r) => api.close(r));
  }
}

describe("the openai profile's upstream, credential and route", () => {
  it("is a frozen description of the Responses API at api.openai.com", () => {
    assert.equal(openai.upstream, "https://api.openai.com");
    assert.ok(Object.isFrozen(openai));
    assert.deepEqual(Object.keys(openai.credentialKinds), ["api-key"]);
    assert.deepEqual(openai.credentialKinds["api-key"]("k"), ["authorization", "Bearer k"]);
  });

  it("forwards POST /v1/responses with the real key, and nothing else", () =>
    withProxy({ callerKey: CALLER }, async ({ seen, send }) => {
      const headers = { authorization: `Bearer ${CALLER}` };
      assert.equal((await send({ headers })).status, 200);
      for (const [method, path] of [
        ["GET", "/v1/models"],
        ["GET", "/v1/responses"],
        ["POST", "/v1/responses/compact"],
        ["POST", "/v1/responses/resp_1"],
        ["POST", "/v1/chat/completions"],
        ["POST", "/v1/files"],
        ["POST", "/v1/batches"],
        ["POST", "/v1/realtime/calls"],
        ["POST", "/v1/images/generations"],
        ["POST", "/v1/alpha/search"],
        ["POST", "/v1/memories/trace_summarize"],
        ["POST", "/responses"],
      ]) {
        const res = await send({ method, path, headers });
        assert.equal(res.status, 403, `${method} ${path}`);
      }
      assert.deepEqual(
        seen.map((s) => [s.method, s.url, s.headers.authorization]),
        [["POST", "/v1/responses", `Bearer ${REAL}`]],
      );
    }));

  it("refuses a query string, which Codex never sends", () =>
    withProxy({}, async ({ seen, send, proxy }) => {
      for (const path of ["/v1/responses?beta=true", "/v1/responses?key=x"]) {
        assert.equal((await send({ path })).status, 403, path);
      }
      // fetch can strip a trailing ?, so send the empty query as a raw request target.
      assert.equal(
        (await post(proxy.port, "/v1/responses?", JSON.stringify(TURN), {})).status,
        403,
      );
      assert.equal(seen.length, 0);
      assert.match(proxy.summary(), /refused 3/);
    }));

  it("refuses a caller without the run's key", () =>
    withProxy({ callerKey: CALLER }, async ({ seen, send }) => {
      const res = await send({ headers: { authorization: "Bearer someone-else" } });
      assert.equal(res.status, 401);
      assert.equal((await res.json()).error.type, "authentication_error");
      assert.equal(seen.length, 0);
    }));

  it("reports a refused credential when the API answers every request 401", () =>
    withProxy({ status: 401 }, async ({ send, proxy }) => {
      await (await send()).text();
      assert.equal(proxy.credentialRefused(), true);
    }));
});

describe("the openai profile's header allowlist", () => {
  const SENT = {
    "content-type": "application/json",
    accept: "text/event-stream",
    "user-agent": "codex_exec/0.0.0",
    originator: "codex_exec",
    "session-id": "s",
    "thread-id": "t",
    "x-client-request-id": "r",
    "x-codex-turn-metadata": "{}",
    "x-openai-internal-codex-responses-lite": "true",
  };

  it("passes the headers Codex sends and no other, the account's among those dropped", () =>
    withProxy({}, async ({ seen, proxy }) => {
      const res = await post(proxy.port, "/v1/responses", JSON.stringify(TURN), {
        ...SENT,
        "openai-organization": "org-other",
        "openai-project": "proj-other",
        "openai-beta": "something=v1",
        "x-api-key": "k",
        "x-unknown": "u",
        cookie: "c=1",
      });
      assert.equal(res.status, 200);
      const got = seen[0].headers;
      for (const [header, value] of Object.entries(SENT)) assert.equal(got[header], value, header);
      for (const header of [
        "openai-organization",
        "openai-project",
        "openai-beta",
        "x-api-key",
        "x-unknown",
        "cookie",
      ]) {
        assert.equal(got[header], undefined, header);
      }
    }));
});

describe("the openai profile's body filter lets only client tools through", () => {
  const fn = { type: "function", name: "exec_command", parameters: { type: "object" } };
  const custom = { type: "custom", name: "exec", format: { type: "grammar" } };
  const namespace = { type: "namespace", name: "functions", tools: [custom, fn] };
  const search = { type: "tool_search", execution: "client", parameters: {} };
  const additional = (tools) => ({ type: "additional_tools", role: "developer", tools });

  it("forwards client tools, declared in the request or in its input", () =>
    withProxy({}, async ({ seen, send }) => {
      for (const extra of [
        { tools: [fn, custom, namespace, search] },
        { input: [additional([namespace])] },
        {
          input: [
            {
              type: "message",
              role: "user",
              content: [
                { type: "input_text", text: "t" },
                { type: "input_image", image_url: "data:image/png;base64,AAAA" },
              ],
            },
            { type: "function_call", call_id: "c", name: "f", arguments: '{"file_id":"x"}' },
            { type: "custom_tool_call_output", call_id: "c", output: [] },
            { type: "reasoning", encrypted_content: "e", summary: [] },
          ],
        },
        // A client tool's own schema may name a property file_id.
        {
          input: [
            additional([
              {
                ...fn,
                parameters: { type: "object", properties: { file_id: { type: "string" } } },
              },
            ]),
          ],
        },
        { tool_choice: "auto" },
        { input: "a plain string" },
        { service_tier: "default", instructions: "be brief" },
        { input: [{ role: "user", content: "no type" }] },
      ]) {
        const res = await send({ request: { ...TURN, ...extra } });
        assert.equal(res.status, 200, JSON.stringify(extra));
      }
      assert.equal(seen.length, 8);
    }));

  it("refuses each way to make the API act or fetch, as an API error", () =>
    withProxy({}, async ({ seen, send }) => {
      const message = (content) => ({
        input: [{ type: "message", role: "user", content: [content] }],
      });
      for (const extra of [
        { tools: [{ type: "web_search" }] },
        { tools: [{ type: "web_search_preview" }] },
        { tools: [fn, { type: "image_generation" }] },
        { tools: [{ type: "file_search", vector_store_ids: ["v"] }] },
        { tools: [{ type: "code_interpreter", container: { type: "auto" } }] },
        { tools: [{ type: "mcp", server_url: "https://example.com" }] },
        { tools: [{ type: "computer_use_preview" }] },
        { tools: [{ type: "shell" }] },
        { tools: [{ type: "tool_search" }] },
        { tools: [{ type: "tool_search", execution: "server" }] },
        { tools: [{ type: "namespace", name: "n", tools: [{ type: "web_search" }] }] },
        { tools: [{ type: "namespace", name: "n" }] },
        { tools: [{ name: "typeless" }] },
        { tools: "all" },
        { tools: [null] },
        { tool_choice: { type: "web_search" } },
        { input: [additional([{ type: "web_search" }])] },
        { input: [{ type: "tool_search_output", tools: [{ type: "mcp" }] }] },
        { input: [{ type: "item_reference", id: "msg_1" }] },
        { input: [{ type: "web_search_call", id: "w" }] },
        { input: [{ type: "image_generation_call", id: "i" }] },
        { input: [{ type: "mcp_approval_response", id: "m" }] },
        message({ type: "input_image", image_url: "https://example.com/a.png" }),
        message({ type: "input_image", image_url: { url: "data:," } }),
        message({ type: "input_image", file_id: "file_1" }),
        message({ type: "input_file", file_url: "https://example.com/a.pdf" }),
        message({ type: "input_audio", audio_url: "https://example.com/a.wav" }),
        { previous_response_id: "resp_1" },
        { conversation: "conv_1" },
        { prompt: { id: "pmpt_1" } },
        { background: true },
        { store: true },
        { store: undefined },
        { store: null },
        { prompt_cache_retention: "24h" },
        { metadata: {} },
        { service_tier: "priority" },
        { instructions: [{ type: "input_text", text: "t" }] },
        { input: [{ id: "msg_1" }] },
        { input: [{ type: "shell_call", environment: { type: "container_reference" } }] },
        { input: [{ type: "tool_search_call", execution: "server" }] },
        { input: ["text"] },
        { input: {} },
      ]) {
        const res = await send({ request: { ...TURN, ...extra } });
        assert.equal(res.status, 400, JSON.stringify(extra));
        const answer = await res.json();
        assert.equal(answer.error.type, "invalid_request_error");
        assert.match(answer.error.message, /refused/);
      }
      assert.equal(seen.length, 0);
    }));

  it("refuses content nested past its depth limit", () =>
    withProxy({}, async ({ send }) => {
      let content = [];
      for (let i = 0; i < 80; i += 1) content = [content];
      assert.equal((await send({ request: { ...TURN, input: content } })).status, 400);
    }));
});

describe("the openai profile sends on the body it judged", () => {
  it("writes it out again, so a key given twice reaches the API once", () =>
    withBodies(async ({ bodies, proxy }) => {
      const sent = '{"model":"m","store":true,"store":false,"max_output_tokens":5}';
      const res = await post(proxy.port, "/v1/responses", sent, { "content-type": JSON_TYPE });
      assert.equal(res.status, 200);
      assert.deepEqual(bodies, ['{"model":"m","store":false,"max_output_tokens":5}']);
    }));
});

describe("the openai profile's usage reducer counts each token once", () => {
  const usage = {
    input_tokens: 100,
    // Already inside input_tokens and output_tokens: never counted again.
    input_tokens_details: { cached_tokens: 80, cache_write_tokens: 10 },
    output_tokens: 40,
    output_tokens_details: { reasoning_tokens: 30 },
    total_tokens: 140,
  };

  it("sums input and output of a JSON answer, and names its model", () =>
    withProxy(
      { text: JSON.stringify({ object: "response", model: "gpt-test-1", usage }) },
      async ({ proxy, send }) => {
        await (await send()).text();
        assert.equal(proxy.tokens(), 140);
        assert.deepEqual(proxy.usage(), {
          total: 140,
          kinds: { input: 100, output: 40, reserved: 0 },
        });
        assert.deepEqual(proxy.models(), ["gpt-test-1"]);
      },
    ));

  for (const type of ["response.completed", "response.incomplete", "response.failed"]) {
    it(`counts the usage of a stream's ${type} once, and names its model`, () =>
      withProxy(
        {
          type: SSE,
          text: [
            event({ type: "response.created", response: { model: "gpt-test-2", usage: null } }),
            event({ type, response: { model: "gpt-test-2", usage } }),
            event({ type, response: { model: "gpt-test-2", usage } }),
          ].join(""),
        },
        async ({ proxy, send }) => {
          await (await send()).text();
          assert.equal(proxy.tokens(), 140);
          assert.deepEqual(proxy.usage().kinds, { input: 100, output: 40, reserved: 0 });
          assert.deepEqual(proxy.models(), ["gpt-test-2"]);
          assert.deepEqual(proxy.usageByModel(), [
            { model: "gpt-test-2", kinds: { input: 100, output: 40 } },
          ]);
        },
      ));
  }

  it("reads the usage of a closing event far longer than 1 MiB", () =>
    withProxy(
      {
        type: SSE,
        text: event({
          type: "response.completed",
          response: { model: "gpt-test", output: [{ text: "x".repeat(3 * 1024 * 1024) }], usage },
        }),
      },
      async ({ proxy, send }) => {
        await (await send()).text();
        assert.equal(proxy.tokens(), 140);
      },
    ));

  it("refuses an output limit that is not a positive whole number", () =>
    withProxy({}, async ({ seen, proxy }) => {
      // As text, so a number too large to hold reaches the proxy as sent.
      for (const limit of ["0", "-1", "1.5", '"9999"', "1e20", "1e400", "{}", "true"]) {
        const sent = `{"model":"m","store":false,"max_output_tokens":${limit}}`;
        const res = await post(proxy.port, "/v1/responses", sent, { "content-type": JSON_TYPE });
        assert.equal(res.status, 400, limit);
      }
      assert.equal(seen.length, 0);
    }));

  it("sends on the limit it reserves where the request declares none, and else its own", () => {
    const limits = [];
    return withBodies(async ({ bodies, proxy }) => {
      for (const extra of ["", ',"max_output_tokens":null', ',"max_output_tokens":7']) {
        const sent = `{"model":"m","store":false${extra}}`;
        const res = await post(proxy.port, "/v1/responses", sent, { "content-type": JSON_TYPE });
        assert.equal(res.status, 200, extra);
      }
      for (const body of bodies) limits.push(JSON.parse(body).max_output_tokens);
      // `m` is no model the profile knows.
      assert.deepEqual(limits, [UNKNOWN_MODEL_OUTPUT, UNKNOWN_MODEL_OUTPUT, 7]);
      assert.equal(openai.declaredLimit(JSON.parse(bodies[0])), UNKNOWN_MODEL_OUTPUT);
    });
  });

  it("writes each model it knows its ceiling, and any other the limit every model takes", () => {
    const sent = (model) =>
      openai.declaredLimit(openai.rewrite({ ...(model === undefined ? {} : { model }) }));
    assert.equal(OUTPUT_CEILING, 128_000);
    assert.equal(UNKNOWN_MODEL_OUTPUT, 16_384);
    assert.ok(CEILING_MODELS.includes(FACTS.defaultModel), "the pinned Codex's own default");
    for (const model of CEILING_MODELS) {
      assert.equal(sent(model), OUTPUT_CEILING, model);
      assert.equal(sent(`${model}-2026-01-31`), OUTPUT_CEILING, `a dated ${model}`);
    }
    // A smaller sibling, a longer name or a look-alike is not the model known.
    for (const model of [
      "gpt-4o-mini",
      "gpt-5.5-mini",
      "gpt-5.5-2026",
      "my-gpt-5.5",
      "GPT-5.5",
      "constructor",
      "",
      7,
      null,
      undefined,
    ]) {
      assert.equal(sent(model), UNKNOWN_MODEL_OUTPUT, String(model));
    }
  });

  it("reserves exactly the limit it sends on, for a known model too", () =>
    withProxy({ type: SSE, text: event({ type: "response.created" }) }, async ({ proxy, send }) => {
      const request = { ...TURN, model: FACTS.defaultModel };
      await (await send({ request })).text();
      // The input's estimate, from the body sent on, and the ceiling.
      const sentOn = JSON.stringify({ ...request, max_output_tokens: OUTPUT_CEILING });
      assert.equal(proxy.tokens(), Math.ceil(Buffer.byteLength(sentOn) / 2) + OUTPUT_CEILING);
    }));

  it("charges the limit it sent on when an answer reports no usage", () =>
    withProxy({ type: SSE, text: event({ type: "response.created" }) }, async ({ proxy, send }) => {
      await (await send()).text();
      assert.ok(proxy.tokens() > UNKNOWN_MODEL_OUTPUT, String(proxy.tokens()));
      assert.ok(proxy.tokens() < OUTPUT_CEILING, String(proxy.tokens()));
      assert.deepEqual(proxy.usage().kinds, { input: 0, output: 0, reserved: proxy.tokens() });
    }));

  it("settles each request to its real usage, refusing once that reaches the cap", () =>
    withProxy(
      { text: JSON.stringify({ usage: { input_tokens: 60, output_tokens: 40 } }), maxTokens: 150 },
      async ({ proxy, send }) => {
        for (const [status, counted] of [
          [200, 100],
          [200, 200],
          [403, 200],
        ]) {
          const res = await send({});
          await res.text();
          assert.deepEqual([res.status, proxy.tokens()], [status, counted]);
        }
      },
    ));
});

describe("the openai profile names a request's model, so the run's ceiling holds it", () => {
  it("reads the body's model", () => {
    assert.equal(openai.requestModel({ ...TURN, model: "gpt-5.4-mini" }), "gpt-5.4-mini");
  });

  it("lets a gpt-6.2-sol run call a cheaper model and refuses a dearer one", () => {
    const allow = modelCeiling("gpt-6.2-sol");
    assert.equal(allow("gpt-6.2-sol"), true);
    assert.equal(allow("gpt-5.4-mini"), true);
    assert.equal(allow("gpt-5.5-pro"), false);
    assert.equal(allow("claude-haiku-5-5"), false);
  });
});
