// The `gemini-api` provider profile (ADR 0023): everything the model proxy's
// core (../core.mjs) knows about the Gemini API. The real key goes in as
// `x-goog-api-key`, and only the request headers Gemini CLI's client sends
// (Antigravity CLI's client is the same SDK's) pass on: a project header from the sandbox would pick what the real key
// bills to.
//
// What it lets through is only what the sandboxed Gemini CLI or Antigravity
// CLI needs:
// - only `POST` to a model's `generateContent`, `streamGenerateContent` and
//   `countTokens`, the model in the path, with no query string but a stream's
//   `alt=sse`. So the API's `key=` parameter, which would carry a key, never
//   goes on;
// - only a body with nothing that makes the API act outside the sandbox: only
//   the fields the CLI sends, at every level the API would read one, so no
//   server-side tool (Google Search, URL context, code execution) and no file
//   or URL for the API to fetch passes, under either of the two spellings the
//   API takes a field name in; one answer, of text; and a token count of
//   contents alone.
//
// The body sent on is the one judged, written out again, with an output limit
// where a spending request declared none.

/** The model API every forwarded request goes to. */
export const MODEL_API = "https://generativelanguage.googleapis.com";

/** A model's method path: the model's id is the one segment before the colon. */
const method = (name) => new RegExp(`^/v1beta/models/[A-Za-z0-9][A-Za-z0-9._-]*:${name}$`);

const ROUTES = Object.freeze([
  // A stream's answer is read as it comes only as server-sent events.
  Object.freeze({
    method: "POST",
    pattern: method("streamGenerateContent"),
    query: "alt=sse",
    spends: true,
  }),
  Object.freeze({ method: "POST", pattern: method("generateContent"), query: "", spends: true }),
  Object.freeze({ method: "POST", pattern: method("countTokens"), query: "", spends: false }),
]);

/** The largest request body the proxy reads, judges and forwards. */
export const MAX_REQUEST = 32 * 1024 * 1024;

/** The longest line of a stream the meter reads: an event holds a whole tool call. */
const MAX_STREAM_LINE = 32 * 1024 * 1024;

/** As the `anthropic` profile: fewer bytes per token than ordinary text takes. */
const BYTES_PER_TOKEN = 2;

// A request that declares no output limit is given one: written into the body
// sent on, so the API holds the answer to what the cap reserves for it. The
// API refuses a limit above the model's own ceiling, so it goes by the model.

/** The output ceiling of the Gemini 2.5 models and later. */
export const OUTPUT_CEILING = 65_536;

/** The limit for any other model, which every model that answers with tools takes. */
export const UNKNOWN_MODEL_OUTPUT = 8_192;

const CEILING_MODEL = /\/gemini-(2\.5|[3-9])[A-Za-z0-9._-]*:/;

/** The request headers passed on, by name. */
const FORWARDED_HEADERS = Object.freeze([
  "accept",
  "content-type",
  "user-agent",
  "x-goog-api-client",
]);

/** The error status and code for each of the proxy's own refusals. */
const ERRORS = Object.freeze({
  unauthenticated: [401, "UNAUTHENTICATED"],
  cap_reached: [403, "PERMISSION_DENIED"],
  invalid_request: [400, "INVALID_ARGUMENT"],
  too_large: [413, "INVALID_ARGUMENT"],
  busy: [429, "RESOURCE_EXHAUSTED"],
});

/** The body fields passed on. `cachedContent`, which names what the API holds, is not one. */
export const BODY_FIELDS = Object.freeze([
  "contents",
  "generationConfig",
  "safetySettings",
  "systemInstruction",
  "toolConfig",
  "tools",
]);

/** The generation settings passed on: none that makes an answer cost more than its limit says. */
export const GENERATION_SETTINGS = Object.freeze([
  "candidateCount",
  "frequencyPenalty",
  "maxOutputTokens",
  "mediaResolution",
  "presencePenalty",
  "responseJsonSchema",
  "responseMimeType",
  "responseModalities",
  "responseSchema",
  "seed",
  "stopSequences",
  "temperature",
  "thinkingConfig",
  "topK",
  "topP",
]);

/** The parts passed on: text, bytes the request holds, and the client's own calls. */
const PART_FIELDS = Object.freeze([
  "functionCall",
  "functionResponse",
  "inlineData",
  "text",
  "thought",
  "thoughtSignature",
]);

/** A function response's fields: its `parts` hold content, so they are judged. */
const RESPONSE_FIELDS = Object.freeze([
  "id",
  "name",
  "parts",
  "response",
  "scheduling",
  "willContinue",
]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const only = (value, fields) => Object.keys(value).every((key) => fields.includes(key));

/** @param {unknown} tools @returns {string | null} */
function toolsRefusal(tools) {
  if (!Array.isArray(tools)) return "tools that are not a list";
  for (const tool of tools) {
    if (!isObject(tool)) return "a tool that is not an object";
    // A function is the client's to run. Every other kind of tool, the API runs.
    if (!only(tool, ["functionDeclarations"])) return "a server-side tool";
    const declared = tool.functionDeclarations;
    if (declared !== undefined && !Array.isArray(declared)) return "tools that are not a list";
  }
  return null;
}

/** @param {unknown} part @returns {string | null} */
function partRefusal(part) {
  if (!isObject(part)) return "a part that is not an object";
  if (Object.hasOwn(part, "fileData") || Object.hasOwn(part, "file_data")) {
    return "a file or URL for the model API to fetch";
  }
  if (!only(part, PART_FIELDS)) return "a part the sandbox does not send";
  const response = part.functionResponse;
  if (response === undefined) return null;
  if (!isObject(response) || !only(response, RESPONSE_FIELDS)) {
    return "a part the sandbox does not send";
  }
  return response.parts === undefined ? null : partsRefusal(response.parts);
}

/** @param {unknown} parts @returns {string | null} */
function partsRefusal(parts) {
  if (!Array.isArray(parts)) return "parts that are not a list";
  for (const part of parts) {
    const why = partRefusal(part);
    if (why) return why;
  }
  return null;
}

/** @param {unknown} content @returns {string | null} */
function contentRefusal(content) {
  if (!isObject(content)) return "a content that is not an object";
  if (!only(content, ["parts", "role"])) return "a content field the sandbox does not send";
  return content.parts === undefined ? null : partsRefusal(content.parts);
}

/** @param {unknown} config @returns {string | null} */
function generationRefusal(config) {
  if (!isObject(config) || !only(config, GENERATION_SETTINGS)) {
    return "a generation setting the sandbox does not send";
  }
  const { candidateCount, maxOutputTokens, responseModalities } = config;
  if (candidateCount !== undefined && candidateCount !== 1) return "more than one answer";
  if (
    responseModalities !== undefined &&
    !(Array.isArray(responseModalities) && responseModalities.every((m) => m === "TEXT"))
  ) {
    return "an answer that is not text";
  }
  if (
    maxOutputTokens !== undefined &&
    !(Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0)
  ) {
    return "an output limit that is not a positive whole number";
  }
  return null;
}

/**
 * Why a request body, a JSON object, is refused on `route`, or null.
 * @param {Record<string, unknown>} body
 * @param {{ route: { spends: boolean } }} on
 * @returns {string | null}  a short, fixed reason, never the sandbox's text
 */
export function requestRefusal(body, { route }) {
  if (!only(body, route.spends ? BODY_FIELDS : ["contents"])) {
    return "a request field the sandbox does not send";
  }
  const { contents, systemInstruction, tools, toolConfig, generationConfig } = body;
  if (contents !== undefined) {
    if (!Array.isArray(contents)) return "contents that are not a list";
    for (const content of contents) {
      const why = contentRefusal(content);
      if (why) return why;
    }
  }
  if (systemInstruction !== undefined) {
    const why = contentRefusal(systemInstruction);
    if (why) return why;
  }
  if (tools !== undefined) {
    const why = toolsRefusal(tools);
    if (why) return why;
  }
  if (
    toolConfig !== undefined &&
    !(isObject(toolConfig) && only(toolConfig, ["functionCallingConfig"]))
  ) {
    return "a tool setting the sandbox does not send";
  }
  return generationConfig === undefined ? null : generationRefusal(generationConfig);
}

/** A spending request's body, with an output limit where it declared none. */
function withLimit(body, { path, route }) {
  if (!route.spends || body.generationConfig?.maxOutputTokens !== undefined) return body;
  const maxOutputTokens = CEILING_MODEL.test(path) ? OUTPUT_CEILING : UNKNOWN_MODEL_OUTPUT;
  return { ...body, generationConfig: { ...body.generationConfig, maxOutputTokens } };
}

/**
 * The `usageMetadata` of one answer, each token counted once: its total, which
 * holds the prompt (the cached tokens among it), the tool-use prompt, the
 * thoughts and the answer; else those four parts. A stream's events repeat a
 * running total, so only its highest value counts.
 * It is all one kind, since a total cannot be split into parts that are sure to
 * add up to it.
 * @returns {(answer: any) => Record<string, number>}  the tokens the body or event
 *   newly reports
 */
function usageReducer() {
  let seen = 0;
  const count = (n) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);
  return (answer) => {
    const usage = answer?.usageMetadata;
    if (!usage || typeof usage !== "object") return {};
    const total =
      count(usage.totalTokenCount) ||
      count(usage.promptTokenCount) +
        count(usage.toolUsePromptTokenCount) +
        count(usage.thoughtsTokenCount) +
        count(usage.candidatesTokenCount);
    if (total <= seen) return {};
    const added = total - seen;
    seen = total;
    return { total: added };
  };
}

/**
 * Whether an answer says the API does not accept the key, beside a 401 or 403:
 * a mistyped or expired one is answered `400`, its reason `API_KEY_INVALID`.
 * @param {number} status @param {any} answer  one error, or a list of them
 */
function refusesCredential(status, answer) {
  if (status !== 400) return false;
  return [answer]
    .flat()
    .some(
      (one) =>
        Array.isArray(one?.error?.details) &&
        one.error.details.some((detail) => detail?.reason === "API_KEY_INVALID"),
    );
}

/** @type {Readonly<import("../core.mjs").ProviderProfile>} */
export const geminiApi = Object.freeze({
  upstream: MODEL_API,
  credentialKinds: Object.freeze({
    "api-key": (credential) => ["x-goog-api-key", credential],
  }),
  keyHeaders: Object.freeze(["x-goog-api-key"]),
  forwardsHeader: (header) => FORWARDED_HEADERS.includes(header),
  inScope: (path, decoded) => path === decoded && decoded.startsWith("/v1beta/"),
  routes: ROUTES,
  rewrite: withLimit,
  refusals: Object.freeze({
    scope: "only the model API's /v1beta/ paths",
    route:
      "only POST to a model's generateContent, streamGenerateContent (with alt=sse) or countTokens, with no other query string",
  }),
  maxRequestBytes: MAX_REQUEST,
  maxStreamLine: MAX_STREAM_LINE,
  requestRefusal,
  refusesCredential,
  inputEstimate: (body) => Math.ceil(body.length / BYTES_PER_TOKEN),
  declaredLimit: (body) => body.generationConfig?.maxOutputTokens,
  errorBody: (kind, message) => {
    const [code, status] = ERRORS[kind];
    return { error: { code, message, status } };
  },
  streamHint: /"(usageMetadata|modelVersion)"/,
  answeringModel: (answer) => answer?.modelVersion,
  usageKinds: Object.freeze([Object.freeze({ key: "total", label: "total" })]),
  usageReducer,
});
