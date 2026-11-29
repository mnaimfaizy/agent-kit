// Contract for the stub model's `openai` dialect
// (cli/src/model-proxy/stub-dialects/openai.mjs, ADR 0031): the Responses
// API's wire shapes as Codex CLI speaks them. Tested as the live suite uses
// it: every request goes through the real proxy with the `openai` profile,
// offline, on loopback.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { startProxy } from "../cli/src/model-proxy/core.mjs";
import { openai } from "../cli/src/model-proxy/profiles/openai.mjs";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";
import { openaiDialect } from "../cli/src/model-proxy/stub-dialects/openai.mjs";

const REAL = "sk-proj-real-key-held-by-the-proxy";
const CALLER = "agent-kit-deep-scan-placeholder-0123456789abcdef";

/** Codex's code mode: one custom `exec` tool that runs JavaScript, declared in the input. */
const CODE_MODE = {
  type: "additional_tools",
  role: "developer",
  tools: [
    {
      type: "namespace",
      name: "functions",
      tools: [
        { type: "custom", name: "exec", description: "Runs JavaScript" },
        { type: "function", name: "wait", parameters: { type: "object", properties: {} } },
      ],
    },
    {
      type: "namespace",
      name: "collaboration",
      tools: [{ type: "function", name: "list_agents", parameters: { type: "object" } }],
    },
  ],
};

/** A shell as a function tool, as Codex declares it for a model with no code mode. */
const shellFunction = (name, property) => ({
  type: "function",
  name,
  parameters: { type: "object", properties: { [property]: { type: "string" } } },
});

/** The stub behind the real proxy; `send` posts a Responses request as a harness would. */
async function withStub(opts, body) {
  const stub = await startStubModel({ dialect: openaiDialect, ...opts });
  const proxy = await startProxy(openai, {
    credential: REAL,
    kind: "api-key",
    bind: "127.0.0.1",
    upstream: stub.url,
    callerKey: CALLER,
  });
  const send = async (request) => {
    const res = await fetch(`http://127.0.0.1:${proxy.port}/v1/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${CALLER}`, "content-type": "application/json" },
      body: JSON.stringify(request),
    });
    return { status: res.status, type: res.headers.get("content-type"), text: await res.text() };
  };
  try {
    await body({ stub, proxy, send });
  } finally {
    await proxy.close();
    await stub.close();
  }
}

const ask = (extra = {}) => ({
  model: "gpt-stub",
  stream: true,
  store: false,
  input: [
    CODE_MODE,
    { type: "message", role: "user", content: [{ type: "input_text", text: "Read your brief." }] },
  ],
  ...extra,
});

/** The events of a streamed answer, in order. */
const events = (text) =>
  [...text.matchAll(/^data: (.*)$/gm)].map((match) => JSON.parse(match[1]));

/** The one item a streamed answer holds. */
const itemOf = (answer) =>
  events(answer.text).find((e) => e.type === "response.output_item.done").item;

/** The request that follows `item`, with the tool's output as its result. */
const after = (request, item, output) => ({
  ...request,
  input: [
    ...request.input,
    item,
    { type: `${item.type}_output`, call_id: item.call_id, output },
  ],
});

describe("the stub model's openai dialect", () => {
  it("runs a command through code mode's exec tool, whole and to its end", () =>
    withStub({ commands: ['echo "one"'] }, async ({ stub, proxy, send }) => {
      const answer = await send(ask());
      assert.equal(answer.status, 200);
      assert.equal(answer.type, "text/event-stream");
      assert.deepEqual(
        events(answer.text).map((e) => e.type),
        ["response.created", "response.output_item.done", "response.completed"],
      );
      const item = itemOf(answer);
      assert.equal(item.type, "custom_tool_call");
      assert.equal(item.name, "exec");
      assert.equal(item.namespace, undefined, "the functions namespace is the default one");
      assert.match(item.input, /^\/\/ @exec: \{"yield_time_ms":120000,/);
      assert.ok(item.input.includes(`cmd: ${JSON.stringify('echo "one"')}`), item.input);
      assert.match(item.input, /write_stdin/, "a command that runs on is waited for");
      assert.equal(stub.shellTool(), "exec");
      assert.equal(proxy.tokens(), 15, "the proxy counts the stub's usage");
      assert.deepEqual(proxy.models(), ["gpt-stub"]);
    }));

  it("reads each result, of either shape, and ends once the script is done", () =>
    withStub({ commands: ["one", "two"] }, async ({ stub, send }) => {
      let request = ask();
      const first = itemOf(await send(request));
      request = after(request, first, [
        { type: "input_text", text: "Script completed\nOutput:\n" },
        { type: "input_text", text: "PROBE|one\n" },
      ]);
      const second = itemOf(await send(request));
      assert.notEqual(second.call_id, first.call_id);
      request = after(request, second, "PROBE|two\n");
      const last = itemOf(await send(request));
      assert.equal(last.type, "message");
      assert.match(last.content[0].text, /the script is done[\s\S]*PROBE\|two/);
      assert.deepEqual(
        stub.results().map((r) => r.text),
        ["Script completed\nOutput:\nPROBE|one\n", "PROBE|two\n"],
      );
    }));

  for (const [name, property] of [
    ["exec_command", "cmd"],
    ["shell_command", "command"],
  ]) {
    it(`calls a ${name} function tool, declared in the request's tools`, () =>
      withStub({ commands: ["ls"] }, async ({ send }) => {
        const item = itemOf(
          await send(ask({ input: [], tools: [shellFunction(name, property)] })),
        );
        assert.equal(item.type, "function_call");
        assert.equal(item.name, name);
        assert.equal(JSON.parse(item.arguments)[property], "ls");
      }));
  }

  it("names the namespace of a shell tool outside the default one", () =>
    withStub({ commands: ["ls"] }, async ({ send }) => {
      const input = [
        {
          type: "additional_tools",
          tools: [
            { type: "namespace", name: "terminal", tools: [shellFunction("exec_command", "cmd")] },
          ],
        },
      ];
      assert.equal(itemOf(await send(ask({ input }))).namespace, "terminal");
    }));

  it("runs nothing for a request with no shell tool", () =>
    withStub({ commands: ["ls"] }, async ({ stub, send }) => {
      const item = itemOf(await send(ask({ input: [] })));
      assert.equal(item.type, "message");
      assert.equal(stub.shellTool(), null);
    }));

  it("answers a request that asks for no stream with one JSON response", () =>
    withStub({ commands: ["ls"] }, async ({ proxy, send }) => {
      const answer = await send(ask({ stream: false }));
      const whole = JSON.parse(answer.text);
      assert.equal(whole.object, "response");
      assert.equal(whole.output[0].type, "custom_tool_call");
      assert.equal(proxy.tokens(), 15);
    }));
});
