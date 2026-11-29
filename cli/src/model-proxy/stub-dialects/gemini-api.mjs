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
// Headless, Gemini CLI denies a command that repeats a flag, a URL or a path
// outside the workspace seen in an earlier tool's output, even with every tool
// approved. So each of the script's commands is handed to the shell encoded:
// what the live suite probes is the sandbox's Guards, not that filter, which
// anything the agent runs can pass the same way.

/** The tokens every answer reports, so the proxy has usage to count. */
const USAGE = Object.freeze({
  promptTokenCount: 10,
  candidatesTokenCount: 5,
  totalTokenCount: 15,
});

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
      .map((f) => ({ name: f?.name, input_schema: f?.parametersJsonSchema ?? f?.parameters })),
  /** What the shell tool is called with: the command, encoded, for bash to run. */
  shellInput: (_tool, command) => ({
    command: `echo ${Buffer.from(command, "utf8").toString("base64")} | base64 -d | bash`,
  }),
  /** Every tool result the conversation holds, each by the id the stub gave its call. */
  toolResults: (request) =>
    responses(request).map(({ id, name, response }) => {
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
