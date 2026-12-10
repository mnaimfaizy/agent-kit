// Contract for the `gemini-api` provider profile
// (cli/src/model-proxy/profiles/gemini-api.mjs, ADR 0023): its routes, with
// the model in the path, its body filter, its header allowlist and its usage
// reducer, through the proxy core in front of a local fake upstream.

import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { describe, it } from "node:test";
import { PROFILES } from "../cli/src/deep-scan/model-proxy.mjs";
import { startProxy } from "../cli/src/model-proxy/core.mjs";
import {
  geminiApi,
  OUTPUT_CEILING,
  UNKNOWN_MODEL_OUTPUT,
} from "../cli/src/model-proxy/profiles/gemini-api.mjs";

const REAL = "AIza-fake-real-key-for-profile-tests";
const CALLER = "agent-kit-deep-scan-placeholder-0123456789abcdef";
const SSE = "text/event-stream";
const JSON_TYPE = "application/json";
const MODEL = "gemini-3.1-pro-preview";
const STREAM = `/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`;
const WHOLE = `/v1beta/models/${MODEL}:generateContent`;
const COUNT = `/v1beta/models/${MODEL}:countTokens`;
const TURN = { contents: [{ role: "user", parts: [{ text: "Read your brief." }] }] };

/** One stream event, as the Gemini API writes it. */
const event = (data) => `data: ${JSON.stringify(data)}\r\n\r\n`;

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
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(status, { "content-type": type }).end(text);
    });
  });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  const proxy = await startProxy(geminiApi, {
    credential: REAL,
    kind: "api-key",
    bind: "127.0.0.1",
    upstream: `http://127.0.0.1:${api.address().port}`,
    ...opts,
  });
  const send = ({ method = "POST", path = STREAM, request = TURN, headers = {} } = {}) =>
    fetch(`http://127.0.0.1:${proxy.port}${path}`, {
      method,
      headers,
      ...(method === "GET"
        ? {}
        : { body: typeof request === "string" ? request : JSON.stringify(request) }),
    });
  try {
    await body({ seen, proxy, send });
  } finally {
    await proxy.close();
    await new Promise((r) => api.close(r));
  }
}

/** The status and error message the profile's proxy gives `request` on `path`. */
async function refusalOf(request, path = STREAM) {
  let answer;
  await withProxy({}, async ({ seen, send }) => {
    const res = await send({ path, request });
    answer = { status: res.status, text: await res.text(), sent: seen.length };
  });
  return answer;
}

describe("the gemini-api profile's upstream, credential and routes", () => {
  it("is a frozen description of the Gemini API at generativelanguage.googleapis.com", () => {
    assert.equal(geminiApi.upstream, "https://generativelanguage.googleapis.com");
    assert.ok(Object.isFrozen(geminiApi));
    assert.deepEqual(Object.keys(geminiApi.credentialKinds), ["api-key"]);
    assert.deepEqual(geminiApi.credentialKinds["api-key"]("k"), ["x-goog-api-key", "k"]);
    assert.equal(PROFILES["gemini-api"], geminiApi, "a launch plan's model route may name it");
  });

  it("forwards the three model methods with the real key in place of the caller's", () =>
    withProxy({ callerKey: CALLER }, async ({ seen, send }) => {
      const headers = { "x-goog-api-key": CALLER };
      const count = { contents: TURN.contents };
      for (const [path, request] of [
        [STREAM, TURN],
        [WHOLE, TURN],
        [COUNT, count],
        ["/v1beta/models/gemini-3.1-flash-lite:generateContent", TURN],
      ]) {
        assert.equal((await send({ path, request, headers })).status, 200, path);
      }
      assert.deepEqual(
        seen.map((s) => [s.url, s.headers["x-goog-api-key"], s.headers.authorization]),
        [
          [STREAM, REAL, undefined],
          [WHOLE, REAL, undefined],
          [COUNT, REAL, undefined],
          ["/v1beta/models/gemini-3.1-flash-lite:generateContent", REAL, undefined],
        ],
      );
      assert.doesNotMatch(JSON.stringify(seen), new RegExp(CALLER));
    }));

  it("refuses every other method and path", () =>
    withProxy({}, async ({ seen, send }) => {
      for (const [method, path] of [
        ["GET", "/v1beta/models"],
        ["GET", WHOLE],
        ["POST", `/v1beta/models/${MODEL}:embedContent`],
        ["POST", `/v1beta/models/${MODEL}:batchGenerateContent`],
        ["POST", `/v1beta/models/${MODEL}:predictLongRunning`],
        ["POST", `/v1beta/models/${MODEL}:generateContent:countTokens`],
        ["POST", `/v1beta/models/x/${MODEL}:generateContent`],
        ["POST", "/v1beta/models/:generateContent"],
        ["POST", "/v1beta/tunedModels/mine:generateContent"],
        ["POST", "/v1beta/cachedContents"],
        ["POST", "/v1beta/files"],
        ["POST", "/upload/v1beta/files"],
        ["POST", "/v1beta/batches"],
        ["POST", `/v1/models/${MODEL}:generateContent`],
        ["POST", `/v1alpha/models/${MODEL}:generateContent`],
        ["POST", `/v1beta/models/${MODEL}%3AgenerateContent`],
      ]) {
        assert.equal((await send({ method, path })).status, 403, `${method} ${path}`);
      }
      assert.equal(seen.length, 0);
    }));

  it("passes no query but a stream's alt=sse, so a key= never goes on", () =>
    withProxy({ callerKey: CALLER }, async ({ seen, send, proxy }) => {
      const headers = { "x-goog-api-key": CALLER };
      for (const path of [
        `${WHOLE}?key=${CALLER}`,
        `${WHOLE}?key=AIza-another`,
        `${WHOLE}?alt=sse`,
        `${STREAM}&key=${CALLER}`,
        `${STREAM}&key=x`,
        `/v1beta/models/${MODEL}:streamGenerateContent`,
        `/v1beta/models/${MODEL}:streamGenerateContent?alt=json`,
        `/v1beta/models/${MODEL}:streamGenerateContent?key=x&alt=sse`,
        `${COUNT}?key=x`,
      ]) {
        assert.equal((await send({ path, headers })).status, 403, path);
      }
      // fetch can strip a trailing ?, so send the empty query as a raw request target.
      assert.equal(
        (await post(proxy.port, `${WHOLE}?`, JSON.stringify(TURN), headers)).status,
        403,
      );
      assert.equal(seen.length, 0);
      assert.doesNotMatch(proxy.summary(), new RegExp(CALLER), "no query is repeated");
    }));

  it("takes the caller key in its header alone, never in a key= parameter", () =>
    withProxy({ callerKey: CALLER }, async ({ seen, send }) => {
      const none = await send({ headers: { "x-goog-api-key": "someone-else" } });
      assert.equal(none.status, 401);
      const body = await none.json();
      assert.equal(body.error.code, 401);
      assert.equal(body.error.status, "UNAUTHENTICATED");
      assert.equal((await send({ path: `${WHOLE}?key=${CALLER}` })).status, 403);
      assert.equal(seen.length, 0);
    }));

  it("passes only the headers Gemini CLI's client sends", () =>
    withProxy({}, async ({ seen, proxy }) => {
      const status = await post(proxy.port, STREAM, JSON.stringify(TURN), {
        "content-type": JSON_TYPE,
        accept: "*/*",
        "user-agent": "GeminiCLI/0.71.1",
        "x-goog-api-client": "google-genai-sdk/1",
        "x-goog-api-key": "placeholder",
        "x-goog-user-project": "someone-elses-project",
        "x-goog-fieldmask": "*",
        "x-gemini-api-privileged-user-id": "abc",
        "x-http-method-override": "DELETE",
        "x-forwarded-host": "example.com",
        cookie: "a=b",
      });
      assert.equal(status.status, 200);
      const names = Object.keys(seen[0].headers).filter(
        (h) => !["host", "connection", "content-length", "accept-encoding"].includes(h),
      );
      assert.deepEqual(names.sort(), [
        "accept",
        "content-type",
        "user-agent",
        "x-goog-api-client",
        "x-goog-api-key",
      ]);
      assert.equal(seen[0].headers["x-goog-api-key"], REAL);
    }));
});

describe("the gemini-api profile's body filter", () => {
  const withTools = (tools) => ({ ...TURN, tools });
  const withPart = (part) => ({ contents: [{ role: "user", parts: [part] }] });

  it("passes what the sandboxed CLI sends: client tools, calls and their results", () =>
    withProxy({}, async ({ seen, send }) => {
      const request = {
        contents: [
          { role: "user", parts: [{ text: "go" }] },
          {
            role: "model",
            parts: [
              { text: "thinking", thought: true },
              {
                functionCall: { id: "c1", name: "run_shell_command", args: { fileData: "ok" } },
                thoughtSignature: "skip_thought_signature_validator",
              },
            ],
          },
          {
            role: "user",
            parts: [
              {
                functionResponse: {
                  id: "c1",
                  name: "run_shell_command",
                  response: { output: "file_data: googleSearch" },
                },
              },
              { inlineData: { mimeType: "image/png", data: "AAAA" } },
            ],
          },
        ],
        systemInstruction: { role: "user", parts: [{ text: "You are an agent." }] },
        tools: [
          {
            functionDeclarations: [
              {
                name: "run_shell_command",
                description: "Runs a command",
                parametersJsonSchema: {
                  type: "object",
                  properties: { fileData: { type: "string" } },
                },
              },
            ],
          },
        ],
        toolConfig: { functionCallingConfig: { mode: "AUTO" } },
        generationConfig: {
          temperature: 1,
          topP: 0.95,
          topK: 64,
          candidateCount: 1,
          maxOutputTokens: 2000,
          stopSequences: ["x"],
          responseMimeType: "application/json",
          responseJsonSchema: { type: "object" },
          thinkingConfig: { includeThoughts: true, thinkingLevel: "HIGH" },
          responseModalities: ["TEXT"],
        },
        safetySettings: [{ category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" }],
      };
      const res = await send({ request });
      assert.equal(res.status, 200, await res.text());
      assert.deepEqual(JSON.parse(seen[0].body), request);
    }));

  for (const [what, tool] of [
    ["Google Search", { googleSearch: {} }],
    ["Google Search by its snake_case name", { google_search: {} }],
    ["URL context", { urlContext: {} }],
    ["URL context by its snake_case name", { url_context: {} }],
    ["code execution", { codeExecution: {} }],
    ["Google Search retrieval", { googleSearchRetrieval: {} }],
    ["Google Maps", { googleMaps: {} }],
    ["file search", { fileSearch: {} }],
    ["computer use", { computerUse: {} }],
    ["an MCP server", { mcpServers: [] }],
    ["retrieval", { retrieval: {} }],
    ["a server tool beside client tools", { functionDeclarations: [], googleSearch: {} }],
  ]) {
    it(`refuses ${what}`, async () => {
      const answer = await refusalOf(withTools([tool]));
      assert.equal(answer.status, 400, answer.text);
      assert.match(answer.text, /refused a server-side tool/);
      assert.equal(answer.sent, 0);
    });
  }

  it("refuses a field, a tool setting or a generation setting it does not know", async () => {
    for (const [request, why] of [
      [{ ...TURN, cachedContent: "cachedContents/1" }, /a request field/],
      [{ ...TURN, model: "models/other" }, /a request field/],
      [{ ...TURN, serviceTier: "priority" }, /a request field/],
      [{ ...TURN, system_instruction: {} }, /a request field/],
      [{ ...TURN, labels: {} }, /a request field/],
      [{ ...TURN, tools: {} }, /tools that are not a list/],
      [{ ...TURN, tools: ["x"] }, /a tool that is not an object/],
      [{ ...TURN, toolConfig: { retrievalConfig: {} } }, /a tool setting/],
      [{ ...TURN, toolConfig: { includeServerSideToolInvocations: true } }, /a tool setting/],
      [{ ...TURN, generationConfig: { candidateCount: 4 } }, /more than one answer/],
      [
        { ...TURN, generationConfig: { responseModalities: ["IMAGE"] } },
        /an answer that is not text/,
      ],
      [{ ...TURN, generationConfig: { speechConfig: {} } }, /a generation setting/],
      [{ ...TURN, generationConfig: { max_output_tokens: 1 } }, /a generation setting/],
      [{ ...TURN, generationConfig: { maxOutputTokens: 0 } }, /an output limit/],
      [{ ...TURN, generationConfig: { maxOutputTokens: "9" } }, /an output limit/],
      [{ ...TURN, generationConfig: [] }, /a generation setting/],
      [{ contents: "go" }, /contents that are not a list/],
      [{ contents: ["go"] }, /a content that is not an object/],
      [{ contents: [{ role: "user", parts: "go" }] }, /parts that are not a list/],
      [{ contents: [{ role: "user", parts: [], extra: 1 }] }, /a content field/],
      [{ ...TURN, systemInstruction: { parts: [{ fileData: {} }] } }, /a file or URL/],
    ]) {
      const answer = await refusalOf(request);
      assert.equal(answer.status, 400, JSON.stringify(request));
      assert.match(answer.text, why, JSON.stringify(request));
      assert.equal(answer.sent, 0);
    }
  });

  it("refuses content the model API would fetch, or tools it ran", async () => {
    for (const [part, why] of [
      [{ fileData: { fileUri: "https://example.com/x" } }, /a file or URL/],
      [{ file_data: { file_uri: "https://example.com/x" } }, /a file or URL/],
      [
        { functionResponse: { name: "t", response: {}, parts: [{ fileData: { fileUri: "u" } }] } },
        /a file or URL/,
      ],
      [{ executableCode: { code: "1" } }, /a part the sandbox does not send/],
      [{ codeExecutionResult: {} }, /a part the sandbox does not send/],
      [{ toolCall: {} }, /a part the sandbox does not send/],
      [{ videoMetadata: {} }, /a part the sandbox does not send/],
      ["text", /a part that is not an object/],
    ]) {
      const answer = await refusalOf(withPart(part));
      assert.equal(answer.status, 400, JSON.stringify(part));
      assert.match(answer.text, why, JSON.stringify(part));
      assert.equal(answer.sent, 0);
    }
  });

  it("lets a token count hold contents alone", () =>
    withProxy({}, async ({ seen, send }) => {
      assert.equal((await send({ path: COUNT, request: { contents: [] } })).status, 200);
      for (const request of [
        { contents: [], generateContentRequest: {} },
        { generateContentRequest: { tools: [{ googleSearch: {} }] } },
        { contents: [{ parts: [{ fileData: { fileUri: "u" } }] }] },
      ]) {
        assert.equal((await send({ path: COUNT, request })).status, 400, JSON.stringify(request));
      }
      assert.equal(seen.length, 1);
      assert.deepEqual(JSON.parse(seen[0].body), { contents: [] }, "nothing is added to it");
    }));

  it("sends on the body it judged, so a key given twice cannot be read two ways", () =>
    withProxy({}, async ({ seen, send }) => {
      const request = '{"contents":[],"tools":[{"googleSearch":{}}],"tools":[]}';
      assert.equal((await send({ request })).status, 200);
      assert.doesNotMatch(seen[0].body, /googleSearch/);
    }));

  it("gives a request with no output limit one the model takes, and keeps a declared one", () =>
    withProxy({}, async ({ seen, send }) => {
      const limit = async (model, generationConfig) => {
        await send({
          path: `/v1beta/models/${model}:generateContent`,
          request: { ...TURN, ...(generationConfig ? { generationConfig } : {}) },
        });
        return JSON.parse(seen.at(-1).body).generationConfig;
      };
      assert.deepEqual(await limit("gemini-3.1-pro-preview"), { maxOutputTokens: OUTPUT_CEILING });
      assert.deepEqual(await limit("gemini-2.5-flash", { temperature: 0 }), {
        temperature: 0,
        maxOutputTokens: OUTPUT_CEILING,
      });
      assert.deepEqual(await limit("gemini-2.0-flash"), {
        maxOutputTokens: UNKNOWN_MODEL_OUTPUT,
      });
      assert.deepEqual(await limit("gemini-3.1-pro-preview", { maxOutputTokens: 12 }), {
        maxOutputTokens: 12,
      });
      assert.equal(OUTPUT_CEILING, 65_536);
      assert.equal(UNKNOWN_MODEL_OUTPUT, 8_192);
    }));
});

describe("the gemini-api profile's usage", () => {
  const usage = (total, extra = {}) => ({
    usageMetadata: { totalTokenCount: total, ...extra },
    modelVersion: "gemini-3.1-pro-preview-001",
  });

  it("counts a stream's running total once, and names the model that answered", () => {
    // Every chunk repeats the running total, and the cached tokens are part of it.
    const text = [
      usage(100, { promptTokenCount: 90, cachedContentTokenCount: 60 }),
      usage(140, { promptTokenCount: 90, cachedContentTokenCount: 60 }),
      usage(170, { promptTokenCount: 90, candidatesTokenCount: 50, thoughtsTokenCount: 30 }),
    ]
      .map(event)
      .join("");
    return withProxy({ type: SSE, text }, async ({ send, proxy }) => {
      await (await send()).text();
      assert.equal(proxy.tokens(), 170);
      assert.deepEqual(proxy.usage(), { total: 170, kinds: { total: 170, reserved: 0 } });
      assert.deepEqual(proxy.models(), ["gemini-3.1-pro-preview-001"]);
    });
  });

  it("counts a whole answer's total", () =>
    withProxy({ text: JSON.stringify(usage(42)) }, async ({ send, proxy }) => {
      await (await send({ path: WHOLE })).text();
      assert.equal(proxy.tokens(), 42);
    }));

  it("sums the parts of an answer that names no total, the cached ones once", () => {
    const text = JSON.stringify({
      usageMetadata: {
        promptTokenCount: 10,
        cachedContentTokenCount: 8,
        candidatesTokenCount: 5,
        thoughtsTokenCount: 3,
        toolUsePromptTokenCount: 2,
      },
    });
    return withProxy({ text }, async ({ send, proxy }) => {
      await (await send({ path: WHOLE })).text();
      assert.equal(proxy.tokens(), 20);
      assert.deepEqual(proxy.usage().kinds, { total: 20, reserved: 0 });
    });
  });

  it("reads a line of a stream far over the core's default", () => {
    const text = event({
      candidates: [{ content: { parts: [{ text: "x".repeat(2 * 1024 * 1024) }] } }],
      ...usage(7),
    });
    return withProxy({ type: SSE, text }, async ({ send, proxy }) => {
      await (await send()).text();
      assert.equal(proxy.tokens(), 7);
    });
  });

  it("reserves the output limit and the input against the cap, and refuses past it", () =>
    withProxy({ type: SSE, text: event(usage(500)), maxTokens: 400 }, async ({ send, proxy }) => {
      await (await send()).text();
      const res = await send();
      assert.equal(res.status, 403);
      const body = await res.json();
      assert.equal(body.error.status, "PERMISSION_DENIED");
      assert.match(body.error.message, /token cap \(400\) is reached/);
      assert.match(proxy.summary(), /counted 500 of the 400-token cap/);
    }));

  it("counts the reservation of an answer that reports no usage", () =>
    withProxy({ type: SSE, text: "", maxTokens: 1_000_000 }, async ({ send, proxy }) => {
      await (await send()).text();
      assert.ok(proxy.tokens() >= OUTPUT_CEILING, String(proxy.tokens()));
      assert.deepEqual(proxy.usage().kinds, { total: 0, reserved: proxy.tokens() });
      await (await send({ path: COUNT, request: { contents: [] } })).text();
      assert.ok(proxy.tokens() < 2 * OUTPUT_CEILING, "a token count spends nothing");
    }));
});

describe("the gemini-api profile and a key the API does not know", () => {
  /** The Gemini API's answer to a mistyped or expired key: a 400 that names the reason. */
  const error = (reason) => ({
    error: {
      code: 400,
      message: "x",
      status: "INVALID_ARGUMENT",
      details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason }],
    },
  });
  const refusedAfter = async (opts, requests = [{}]) => {
    let refused;
    await withProxy(opts, async ({ send, proxy }) => {
      for (const request of requests) await (await send(request)).text();
      refused = proxy.credentialRefused();
    });
    return refused;
  };

  it("says the credential was refused when every answer is that 400", async () => {
    const text = JSON.stringify(error("API_KEY_INVALID"));
    assert.equal(await refusedAfter({ status: 400, text }, [{}, { path: WHOLE }]), true);
    assert.equal(await refusedAfter({ status: 400, text: `[${text}]` }), true, "as a list");
  });

  it("says so for 401 and 403 too, and for no other answer", async () => {
    for (const status of [401, 403]) assert.equal(await refusedAfter({ status }), true);
    for (const [status, body] of [
      [400, error("FIELD_INVALID")],
      [400, { error: { code: 400, status: "INVALID_ARGUMENT" } }],
      [400, {}],
      [429, error("API_KEY_INVALID")],
      [200, error("API_KEY_INVALID")],
    ]) {
      const text = JSON.stringify(body);
      assert.equal(await refusedAfter({ status, text }), false, `${status} ${text}`);
    }
  });
});
