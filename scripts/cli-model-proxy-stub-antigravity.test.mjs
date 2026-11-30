// Contract for how the stub model's `gemini-api` dialect speaks to Antigravity
// CLI (ADR 0031), whose shell tool is `run_command`: the command goes to it
// encoded, its output comes back compressed (the CLI cuts the middle out of a
// long one), and a command the CLI puts in the background after its longest
// wait is waited for, its result read from the message that reports it. The
// shapes are the pinned CLI's, as it sent them to a local server.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";
import { geminiApiDialect } from "../cli/src/model-proxy/stub-dialects/gemini-api.mjs";

const PATH = "/v1beta/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse";

/** The shell tool as Antigravity CLI declares it. */
const RUN_COMMAND = {
  name: "run_command",
  parametersJsonSchema: {
    type: "object",
    properties: {
      CommandLine: { type: "string" },
      toolSummary: { type: "string" },
      WaitMsBeforeAsync: { type: "integer" },
    },
    required: ["CommandLine", "toolSummary", "WaitMsBeforeAsync"],
  },
};

const tools = [{ functionDeclarations: [{ name: "read_file" }, RUN_COMMAND] }];

/** A finished command's report, around the output the shell wrote. */
const finished = (output, code = 0) =>
  `Command exited with code ${code}.\n\nCommand output:\n<gz>${gzipSync(output).toString("base64")}</gz>\r\n`;

const completed = (output, code) =>
  `Created At: 2026-11-29T21:31:09Z\nCompleted At: 2026-11-29T21:31:09Z\n${finished(output, code)}`;

const BACKGROUND =
  "Tool is running as a background task with task id: abc/task-2\nTask logs are available at: file:///x/task-2.log";

const reported = (output) =>
  `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-29T21:45:47Z sender=abc/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "abc/task-2" finished with result:\n${finished(output)}\nLog: file:///x/task-2.log\n</SYSTEM_MESSAGE>`;

describe("the stub model with Antigravity CLI", () => {
  let stub;
  before(async () => {
    stub = await startStubModel({ commands: ["one", "two"], dialect: geminiApiDialect });
  });
  after(() => stub.close());

  /** The stub's answer part to a conversation of `contents`. */
  const ask = async (contents) => {
    const res = await fetch(`${stub.url}${PATH}`, {
      method: "POST",
      body: JSON.stringify({ contents, tools }),
    });
    const text = await res.text();
    return JSON.parse(text.slice("data: ".length)).candidates[0].content.parts[0];
  };
  const user = (text) => ({ role: "user", parts: [{ text }] });
  const result = (call, output) => ({
    role: "model",
    parts: [{ functionResponse: { id: call.id, name: call.name, response: { output } } }],
  });
  const called = (part) => ({ role: "model", parts: [part] });

  it("runs each command through run_command, waits for a backgrounded one, and reads both", async () => {
    stub.script(["one", "two"]);
    const history = [user("Do the work.")];
    const first = await ask(history);
    assert.equal(first.functionCall.name, "run_command");
    assert.equal(first.functionCall.args.WaitMsBeforeAsync, 10_000);
    assert.ok(first.functionCall.args.toolSummary);

    history.push(called(first), result(first.functionCall, BACKGROUND));
    const waiting = await ask(history);
    assert.match(waiting.text, /waiting/);
    assert.deepEqual(stub.results(), []);

    history.push(called(waiting), user(reported("ran one\n")));
    const second = await ask(history);
    assert.ok(second.functionCall, "the next command, once the first is reported");
    history.push(called(second), result(second.functionCall, completed("ran two\n", 3)));
    const done = await ask(history);
    assert.match(done.text, /the script is done/);
    assert.deepEqual(stub.results(), [
      { index: 0, text: "ran one\n", isError: false },
      { index: 1, text: "ran two\n", isError: true },
    ]);
  });

  it("keeps a report the CLI cut short as it came, so nothing reads as done", async () => {
    stub.script(["one"]);
    const first = await ask([user("Do.")]);
    const cut = "The tool's output was truncated due to being too long.";
    await ask([user("Do."), called(first), result(first.functionCall, cut)]);
    assert.deepEqual(stub.results(), [{ index: 0, text: cut, isError: false }]);
  });

  // The CommandLine runs in bash, as the CLI runs it.
  it(
    "hands the command to bash encoded, and gets its output and status back",
    { skip: process.platform === "win32" },
    () => {
      const [tool] = geminiApiDialect.tools({ tools: [{ functionDeclarations: [RUN_COMMAND] }] });
      const input = geminiApiDialect.shellInput(tool, "printf 'a\\n'; echo b >&2; exit 4", 60_000);
      assert.doesNotMatch(input.CommandLine, /printf 'a/);
      const r = spawnSync("bash", ["-c", input.CommandLine], { encoding: "utf8" });
      assert.equal(r.status, 4);
      const [read] = geminiApiDialect.toolResults({
        contents: [
          result(
            { id: "x", name: "run_command" },
            `Command exited with code 4.\n\nCommand output:\n${r.stdout}`,
          ),
        ],
      });
      assert.deepEqual(read, { id: "x", text: "a\nb\n", isError: true });
    },
  );
});
