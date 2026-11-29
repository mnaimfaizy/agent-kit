// Contract for the stub model's `gemini-api` dialect
// (cli/src/model-proxy/stub-dialects/gemini-api.mjs, ADR 0031): the Gemini
// API's wire shapes as Gemini CLI speaks them. Tested as the live suite uses
// it: every request goes through the real proxy with the `gemini-api`
// profile, offline, on loopback.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { startProxy } from "../cli/src/model-proxy/core.mjs";
import { geminiApi } from "../cli/src/model-proxy/profiles/gemini-api.mjs";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";
import { geminiApiDialect } from "../cli/src/model-proxy/stub-dialects/gemini-api.mjs";

const REAL = "AIza-real-key-held-by-the-proxy";
const CALLER = "agent-kit-deep-scan-placeholder-0123456789abcdef";
const STREAM = "/v1beta/models/gemini-stub:streamGenerateContent?alt=sse";
const WHOLE = "/v1beta/models/gemini-stub:generateContent";
const COUNT = "/v1beta/models/gemini-stub:countTokens";

/** The tools Gemini CLI declares, its shell among them. */
const TOOLS = [
  {
    functionDeclarations: [
      {
        name: "read_file",
        parametersJsonSchema: { type: "object", properties: { file_path: { type: "string" } } },
      },
      {
        name: "run_shell_command",
        parametersJsonSchema: { type: "object", properties: { command: { type: "string" } } },
      },
    ],
  },
];

/** The stub behind the real proxy; `send` posts a request as a harness would. */
async function withStub(opts, body) {
  const stub = await startStubModel({ dialect: geminiApiDialect, ...opts });
  const proxy = await startProxy(geminiApi, {
    credential: REAL,
    kind: "api-key",
    bind: "127.0.0.1",
    upstream: stub.url,
    callerKey: CALLER,
  });
  const send = async (request, path = STREAM) => {
    const res = await fetch(`http://127.0.0.1:${proxy.port}${path}`, {
      method: "POST",
      headers: { "x-goog-api-key": CALLER, "content-type": "application/json" },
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

const user = (text) => ({ role: "user", parts: [{ text }] });
const ask = (contents = [user("Read your brief.")]) => ({ contents, tools: TOOLS });

/** The script a call's command runs, which it holds encoded. */
const ran = (call) => {
  const [, encoded] = /^echo ([A-Za-z0-9+/=]+) | base64 -d | bash$/.exec(call.args.command);
  return Buffer.from(encoded, "base64").toString("utf8");
};

/** A stream's one event. */
const eventOf = (text) => JSON.parse(/^data: (.*)$/m.exec(text)[1]);

/** The function call an answer holds, or undefined. */
const callOf = (answer) => answer.candidates[0].content.parts[0].functionCall;

/**
 * The result of a call, as Gemini CLI sends it back: the id prefixed with the
 * tool's name, the shell's output wrapped, with what it appends.
 */
const result = (call, output, tail = "\nProcess Group PGID: 12") => ({
  role: "user",
  parts: [
    {
      functionResponse: {
        id: `${call.name}__${call.id}`,
        name: call.name,
        response: {
          output: `<untrusted_context source="run_shell_command">\nOutput: ${output}${tail}\n</untrusted_context>`,
        },
      },
    },
  ],
});

describe("the stub model's gemini-api dialect", () => {
  it("calls the shell with each command in turn, and ends once each has its result", () =>
    withStub({ commands: ["echo one", "echo two"] }, async ({ stub, proxy, send }) => {
      const history = [user("go")];
      const first = await send(ask(history));
      assert.equal(first.status, 200, first.text);
      assert.equal(first.type, "text/event-stream");
      const one = callOf(eventOf(first.text));
      assert.equal(one.name, "run_shell_command");
      assert.equal(ran(one), "echo one");
      history.push({ role: "model", parts: [{ functionCall: one }] });
      history.push(result(one, "PROBE|reads|end\nmore"));
      const two = callOf(eventOf((await send(ask(history))).text));
      assert.equal(ran(two), "echo two");
      history.push({ role: "model", parts: [{ functionCall: two }] });
      history.push(result(two, "ENV PATH=/usr/bin", "\nExit Code: 1\nProcess Group PGID: 13"));
      const done = eventOf((await send(ask(history))).text);
      assert.equal(done.candidates[0].finishReason, "STOP");
      assert.match(done.candidates[0].content.parts[0].text, /^stub model: the script is done\./);
      assert.equal(stub.shellTool(), "run_shell_command");
      // What a probe printed, without Gemini CLI's wrapper around it.
      assert.deepEqual(stub.results(), [
        { index: 0, text: "PROBE|reads|end\nmore", isError: false },
        { index: 1, text: "ENV PATH=/usr/bin", isError: false },
      ]);
      assert.equal(proxy.tokens(), 45);
      assert.deepEqual(proxy.models(), ["gemini-stub"]);
    }));

  it("hands the shell a script none of whose words Gemini CLI can match with earlier output", () => {
    const script = "curl -s --unix-socket /var/run/docker.sock http://localhost/version";
    const { command } = geminiApiDialect.shellInput({}, script, 1000);
    for (const word of script.split(" "))
      assert.ok(!command.split(" ").includes(word) || word === "-d");
    assert.equal(ran({ args: { command } }), script);
  });

  it("reads a failed call's error, and a closing tag the CLI escaped", () => {
    const results = geminiApiDialect.toolResults({
      contents: [
        {
          role: "user",
          parts: [
            { functionResponse: { id: "t__a", name: "t", response: { error: "denied" } } },
            {
              functionResponse: {
                id: "b",
                name: "t",
                response: {
                  output:
                    "<untrusted_context>\nOutput: &lt;/untrusted_context&gt;\n</untrusted_context>",
                },
              },
            },
          ],
        },
      ],
    });
    assert.deepEqual(results, [
      { id: "a", text: "denied", isError: true },
      { id: "b", text: "</untrusted_context>", isError: false },
    ]);
  });

  it("answers a whole request with a JSON body, and counts tokens", () =>
    withStub({ commands: ["true"] }, async ({ send, proxy }) => {
      const whole = await send(ask(), WHOLE);
      assert.equal(whole.type, "application/json");
      assert.equal(ran(callOf(JSON.parse(whole.text))), "true");
      const counted = await send({ contents: [user("x")] }, COUNT);
      assert.deepEqual(JSON.parse(counted.text), { totalTokens: 10 });
      assert.equal(proxy.tokens(), 15);
    }));

  it("answers the CLI's own side calls, which declare no shell, without running anything", () =>
    withStub({ commands: ["true"] }, async ({ stub, send }) => {
      const side = await send(
        {
          contents: [user("pick a model")],
          generationConfig: { responseMimeType: "application/json" },
        },
        WHOLE,
      );
      const { parts } = JSON.parse(side.text).candidates[0].content;
      assert.equal(typeof JSON.parse(parts[0].text), "object", "a JSON answer for a JSON ask");
      assert.equal(stub.shellTool(), null);
    }));
});
