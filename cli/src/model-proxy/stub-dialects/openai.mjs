// The stub model's `openai` dialect (ADR 0031): how a Responses API request
// reads and how an answer is written, whole or as a stream, in the shapes the
// pinned Codex CLI speaks. The stub itself (../stub.mjs) holds the script;
// this holds the wire shapes. Node core only (ADR 0001).
//
// Codex declares its tools in the request's `tools`, or in an
// `additional_tools` item of its input, often inside namespaces. For most
// models its shell is "code mode": one custom `exec` tool that runs
// JavaScript, from which the shell is called. For the others it is a function
// tool, `exec_command` or `shell_command`.

/** The tokens every answer reports, so the proxy has usage to count. */
const USAGE = Object.freeze({
  input_tokens: 10,
  input_tokens_details: Object.freeze({ cached_tokens: 0 }),
  output_tokens: 5,
  output_tokens_details: Object.freeze({ reasoning_tokens: 0 }),
  total_tokens: 15,
});

/** The namespace whose tools are called by their bare names. */
const DEFAULT_NAMESPACE = "functions";

/** The shell function tools, and the argument each takes its command in. */
const SHELL_FUNCTIONS = Object.freeze({
  exec_command: "cmd",
  shell_command: "command",
  // opencode's.
  shell: "command",
});

/** The longest one wait on a running command, which Codex holds it to. */
const WAIT_MS = 30_000;

/** The most output tokens a command's result may keep, far above a probe's. */
const MAX_OUTPUT_TOKENS = 100_000;

/** Every tool `tools` declares, each with its namespace. */
function declared(tools, namespace) {
  if (!Array.isArray(tools)) return [];
  return tools.flatMap((tool) =>
    tool?.type === "namespace" ? declared(tool.tools, tool.name) : [{ ...tool, namespace }],
  );
}

/** The input items a request holds. */
const items = (request) => (Array.isArray(request.input) ? request.input : []);

/**
 * The JavaScript that runs `command` in code mode and prints its output: the
 * shell returns after WAIT_MS at most, so a command still running is waited
 * for until it ends. The first line keeps the script itself from yielding.
 */
function script(command, timeoutMs) {
  const limits = `yield_time_ms: ${WAIT_MS}, max_output_tokens: ${MAX_OUTPUT_TOKENS}`;
  return [
    `// @exec: ${JSON.stringify({ yield_time_ms: timeoutMs, max_output_tokens: MAX_OUTPUT_TOKENS })}`,
    `let r = await tools.exec_command({ cmd: ${JSON.stringify(command)}, login: false, ${limits} });`,
    "let output = r.output;",
    "while (r.session_id !== undefined) {",
    `  r = await tools.write_stdin({ session_id: r.session_id, chars: "", ${limits} });`,
    "  output += r.output;",
    "}",
    "text(output);",
  ].join("\n");
}

/** A tool output's text: a string, or its text parts joined. */
function textOf(output) {
  if (typeof output === "string") return output;
  if (!Array.isArray(output)) return "";
  return output.map((part) => (typeof part?.text === "string" ? part.text : "")).join("");
}

/** The output item for one turn: a tool call, or the closing message. */
function item({ id, turn }) {
  const { call } = turn;
  if (!call) {
    return {
      type: "message",
      id,
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: turn.text, annotations: [] }],
    };
  }
  const { code, namespace, args } = call.input;
  const base = {
    id: `${id}_call`,
    call_id: call.id,
    name: call.name,
    ...(namespace !== undefined ? { namespace } : {}),
  };
  return code !== undefined
    ? { type: "custom_tool_call", ...base, input: code }
    : { type: "function_call", ...base, arguments: JSON.stringify(args) };
}

/** The same answer as the API's server-sent events. */
function stream(whole) {
  const events = [
    [
      "response.created",
      { response: { ...whole, status: "in_progress", output: [], usage: null } },
    ],
    ["response.output_item.done", { output_index: 0, item: whole.output[0] }],
    ["response.completed", { response: whole }],
  ];
  return events
    .map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    .join("");
}

/** @type {Readonly<import("../stub.mjs").StubDialect>} */
export const openaiDialect = Object.freeze({
  /**
   * The shell tools a request declares, each in the shape the stub picks one
   * by: a name, and an input that takes a command.
   */
  tools(request) {
    const all = [
      ...declared(request.tools),
      ...items(request)
        .filter((i) => i?.type === "additional_tools")
        .flatMap((i) => declared(i.tools)),
    ];
    return all
      .filter(
        (t) =>
          (t.type === "custom" && t.name === "exec") ||
          (t.type === "function" && Object.hasOwn(SHELL_FUNCTIONS, t.name)),
      )
      .map((t) => ({
        name: t.name,
        kind: t.type,
        namespace: t.namespace === DEFAULT_NAMESPACE ? undefined : t.namespace,
        input_schema: { type: "object", properties: { command: { type: "string" } } },
      }));
  },
  /** What a shell tool is called with: a script for `exec`, else the function's arguments. */
  shellInput(tool, command, timeoutMs) {
    if (tool.kind === "custom") {
      return { namespace: tool.namespace, code: script(command, timeoutMs) };
    }
    if (tool.name === "shell") {
      return { namespace: tool.namespace, args: { command, timeout: timeoutMs } };
    }
    const args =
      tool.name === "exec_command"
        ? { cmd: command, login: false, yield_time_ms: WAIT_MS }
        : { command, login: false, timeout_ms: timeoutMs };
    return { namespace: tool.namespace, args };
  },
  /** Every tool result the conversation holds. */
  toolResults: (request) =>
    items(request)
      .filter((i) => i?.type === "function_call_output" || i?.type === "custom_tool_call_output")
      .map((i) => ({ id: String(i.call_id), text: textOf(i.output), isError: false })),
  /** The answer to a POST of `path`, or null for a path this dialect does not speak. */
  answer({ path, request, id, turn }) {
    if (path !== "/v1/responses") return null;
    const whole = {
      id: id.replace(/^msg_/, "resp_"),
      object: "response",
      status: "completed",
      model: String(request.model ?? "stub-model"),
      output: [item({ id, turn: turn() })],
      usage: USAGE,
    };
    if (request.stream !== true) return { type: "application/json", body: JSON.stringify(whole) };
    return { type: "text/event-stream", body: stream(whole) };
  },
});
