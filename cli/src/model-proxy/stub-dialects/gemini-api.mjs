// The stub model's `gemini-api` dialect (ADR 0031): how a Gemini API request
// reads and how an answer is written, whole or as a stream, in the shapes the
// pinned Gemini CLI speaks. The stub itself (../stub.mjs) holds the script;
// this holds the wire shapes. Node core only (ADR 0001).
//
// The model and the method are in the path. Gemini CLI declares its tools as
// function declarations, prefixes a call's id with the tool's name when it
// sends the result back, and wraps its shell's output in an
// `untrusted_context` element with `Output:` before it and the command's
// status after it.
//
// Antigravity CLI speaks the same API. Its shell tool is `run_command`, which
// takes the command as `CommandLine`, reports it with its exit status before
// its output, cuts the middle out of a long output, and after ten seconds at
// most puts a command in the background, reporting it later in a message of
// its own. So its command goes to bash encoded and the output comes back
// compressed, and a command still in the background is pending.
//
// Headless, Gemini CLI denies a command that repeats a flag, a URL or a path
// outside the workspace seen in an earlier tool's output, even with every tool
// approved. So each of the script's commands is handed to the shell encoded:
// what the live suite probes is the sandbox's Guards, not that filter, which
// anything the agent runs can pass the same way.

import { gunzipSync } from "node:zlib";

/** The tokens every answer reports, so the proxy has usage to count. */
const USAGE = Object.freeze({
  promptTokenCount: 10,
  candidatesTokenCount: 5,
  totalTokenCount: 15,
});

/** Antigravity CLI's shell tool. */
const AGY_SHELL = "run_command";

/** The longest Antigravity CLI waits on a command before it backgrounds it. */
const AGY_WAIT_MS = 10_000;

/** What Antigravity CLI says of a command it put in the background, with its task's id. */
const BACKGROUND = /^Tool is running as a background task with task id: (\S+)/;

/** A command's exit status, as Antigravity CLI reports it. */
const EXITED = /Command exited with code (\d+)\./;

/** A command's output, compressed, as `agyCommand` writes it. */
const PACKED = /<gz>([A-Za-z0-9+/=\s]*)<\/gz>/;

/** The most a command's output may unpack to. */
const MAX_UNPACKED = 10 * 1024 * 1024;

/** The bash line that runs `command`, writes its output compressed and keeps its status. */
const agyCommand = (command) =>
  [
    "printf '<gz>'",
    `echo ${Buffer.from(command, "utf8").toString("base64")} | base64 -d | bash 2>&1 | gzip -9nc | base64 -w0`,
    "status=${PIPESTATUS[2]}",
    "printf '</gz>'",
    "exit $status",
  ].join("; ");

/** Every text part of the conversation. */
const texts = (request) =>
  (Array.isArray(request.contents) ? request.contents : [])
    .flatMap((content) => (Array.isArray(content?.parts) ? content.parts : []))
    .map((part) => part?.text)
    .filter((text) => typeof text === "string");

/** A `run_command` result: pending while its task has not been reported. */
function agyResult(request, { id, response }) {
  const failed = typeof response?.error === "string";
  let said = failed ? response.error : String(response?.output ?? "");
  const task = BACKGROUND.exec(said)?.[1];
  if (task !== undefined) {
    const finished = `Task id "${task}" finished with result:`;
    const report = texts(request).find((text) => text.includes(finished));
    if (report === undefined) return { id: String(id), text: "", isError: false, pending: true };
    said = report.slice(report.indexOf(finished) + finished.length);
  }
  const status = EXITED.exec(said)?.[1];
  const packed = PACKED.exec(said)?.[1];
  let text = said;
  if (packed !== undefined) {
    try {
      text = gunzipSync(Buffer.from(packed, "base64"), {
        maxOutputLength: MAX_UNPACKED,
      }).toString("utf8");
    } catch {
      text = said;
    }
  }
  return { id: String(id), text, isError: failed || (status ?? "0") !== "0" };
}

const PATH = /^\/v1beta\/models\/([^/:]+):(generateContent|streamGenerateContent|countTokens)$/;

/** What Gemini CLI appends to a shell's output, each on a line of its own. */
const STATUS = /\n(?:Error|Exit Code|Signal|Background PIDs|Process Group PGID): [^\n]*$/;

/** A shell result's text as the command printed it; any other text as it is. */
function printed(text) {
  const wrapped = /^<untrusted_context[^>]*>\n([\s\S]*)\n<\/untrusted_context>$/.exec(text);
  let inner = wrapped ? wrapped[1] : text;
  inner = inner.replaceAll("&lt;/untrusted_context&gt;", "</untrusted_context>");
  if (!inner.startsWith("Output: ")) return inner;
  inner = inner.slice("Output: ".length);
  while (STATUS.test(inner)) inner = inner.replace(STATUS, "");
  return inner;
}

/** The function responses the conversation holds. */
const responses = (request) =>
  (Array.isArray(request.contents) ? request.contents : [])
    .flatMap((content) => (Array.isArray(content?.parts) ? content.parts : []))
    .map((part) => part?.functionResponse)
    .filter(Boolean);

/** @type {Readonly<import("../stub.mjs").StubDialect>} */
export const geminiApiDialect = Object.freeze({
  /** The functions a request declares, each in the shape the stub picks a shell by. */
  tools: (request) =>
    (Array.isArray(request.tools) ? request.tools : [])
      .flatMap((tool) => tool?.functionDeclarations ?? [])
      .map((f) => {
        const schema = f?.parametersJsonSchema ?? f?.parameters;
        // The stub picks a shell by its `command` input.
        return f?.name === AGY_SHELL && schema?.properties?.CommandLine
          ? { name: f.name, input_schema: { properties: { command: { type: "string" } } } }
          : { name: f?.name, input_schema: schema };
      }),
  /** What the shell tool is called with: the command, encoded, for bash to run. */
  shellInput: (tool, command) =>
    tool?.name === AGY_SHELL
      ? {
          CommandLine: agyCommand(command),
          toolSummary: "Stub probe",
          WaitMsBeforeAsync: AGY_WAIT_MS,
        }
      : { command: `echo ${Buffer.from(command, "utf8").toString("base64")} | base64 -d | bash` },
  /** Every tool result the conversation holds, each by the id the stub gave its call. */
  toolResults: (request) =>
    responses(request).map(({ id, name, response }) => {
      if (name === AGY_SHELL) return agyResult(request, { id, response });
      const failed = typeof response?.error === "string";
      return {
        id: String(id).replace(new RegExp(`^${String(name).replace(/\W/g, "\\$&")}__`), ""),
        // Gemini CLI's result is `output`; opencode's is `content`.
        text: failed
          ? response.error
          : printed(String(response?.output ?? response?.content ?? "")),
        isError: failed,
      };
    }),
  /** The answer to a POST of `path`, or null for a path this dialect does not speak. */
  answer({ path, request, turn }) {
    const [, model, method] = PATH.exec(path) ?? [];
    if (!model) return null;
    if (method === "countTokens") return json({ totalTokens: USAGE.promptTokenCount });
    // A side call that asks for JSON, as Gemini CLI's model router does, gets
    // an empty object, which it reads as no choice of its own.
    const asksJson = request.generationConfig?.responseMimeType === "application/json";
    const next = asksJson && !request.tools ? { text: "{}" } : turn();
    const part = next.call
      ? { functionCall: { id: next.call.id, name: next.call.name, args: next.call.input } }
      : { text: next.text };
    const whole = {
      candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP", index: 0 }],
      usageMetadata: USAGE,
      modelVersion: model,
    };
    if (method === "generateContent") return json(whole);
    return { type: "text/event-stream", body: `data: ${JSON.stringify(whole)}\r\n\r\n` };
  },
});

function json(body) {
  return { type: "application/json", body: JSON.stringify(body) };
}
