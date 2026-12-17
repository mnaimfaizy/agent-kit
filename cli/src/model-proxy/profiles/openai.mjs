// The `openai` provider profile (ADR 0023): everything the model proxy's core
// (../core.mjs) knows about the OpenAI API. The real key goes in as the bearer
// value of `Authorization`, and only the request headers Codex CLI sends pass
// on: an organization or project header from the sandbox would pick what the
// real key bills to.
//
// What it lets through is only what the sandboxed Codex CLI needs:
// - only `POST /v1/responses`, with no query string;
// - only a body with nothing that makes the API act outside the sandbox: only
//   the fields Codex CLI sends; `store` set to false, since the API keeps a
//   request that says nothing; no premium service tier; every declared tool a
//   client tool (a function, a custom tool, a namespace of those, or a tool
//   search the client runs), wherever it is declared; only the input items
//   Codex CLI sends, none naming something the API holds or ran; and no
//   content that names a file or URL for the API to fetch.
//
// The body sent on is the one judged, written out again, with an output limit
// where the request declared none.

/** The model API every forwarded request goes to. */
export const MODEL_API = "https://api.openai.com";

/** The Responses API's own path, which alone spends tokens, and alone is forwarded. */
export const RESPONSES_PATH = "/v1/responses";

const ROUTES = Object.freeze([
  Object.freeze({ method: "POST", path: RESPONSES_PATH, spends: true }),
]);

/** The largest request body the proxy reads, judges and forwards. */
export const MAX_REQUEST = 32 * 1024 * 1024;

/**
 * The longest line of a stream the meter reads. A stream's closing event holds
 * the whole answer beside its usage, so a line far over the core's default is
 * ordinary, and one left unread would leave its tokens uncounted.
 */
const MAX_STREAM_LINE = 32 * 1024 * 1024;

/** As the `anthropic` profile: fewer bytes per token than ordinary text takes. */
const BYTES_PER_TOKEN = 2;

// A request that declares no output limit, as Codex CLI's declare none, is
// given one: written into the body sent on, so the API holds the answer to what
// the cap reserves for it. The API refuses a limit above the model's own
// ceiling, so it goes by the model.

/** The output ceiling of the models in CEILING_MODELS. */
export const OUTPUT_CEILING = 128_000;

/**
 * The limit for any other model: low enough for every model that serves the
 * Responses API with tools, so a model the profile does not know still runs,
 * with shorter answers.
 */
export const UNKNOWN_MODEL_OUTPUT = 16_384;

/**
 * The models known to take OUTPUT_CEILING: those the pinned Codex CLI bundles
 * (`codex debug models --bundled`). A pin bump updates the list.
 */
export const CEILING_MODELS = Object.freeze([
  "codex-auto-review",
  "gpt-5.5",
  "gpt-5.6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-6-astra",
  "gpt-6-luna",
  "gpt-6-sol",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6.2-astra",
  "gpt-6.2-sol",
  "gpt-daybreak-blue-latest",
  "gpt-daybreak-red-latest",
]);

/** A model id's date, as a snapshot of a model is named. */
const SNAPSHOT = /-\d{4}-\d{2}-\d{2}$/;

/** The output limit for a request naming `model` and declaring none. */
const outputLimit = (model) =>
  typeof model === "string" && CEILING_MODELS.includes(model.replace(SNAPSHOT, ""))
    ? OUTPUT_CEILING
    : UNKNOWN_MODEL_OUTPUT;

/** How deep the body's input is walked; deeper is refused. */
const MAX_DEPTH = 64;

/** The request headers passed on, by name, beside those that start with one of the prefixes. */
const FORWARDED_HEADERS = Object.freeze([
  "accept",
  "content-type",
  "originator",
  "session-id",
  "thread-id",
  "user-agent",
  "x-client-request-id",
]);
const FORWARDED_PREFIXES = Object.freeze([
  "x-codex-",
  "x-openai-internal-codex-",
  "x-openai-subagent",
]);

/** The error type for each of the proxy's own refusals. */
const ERROR_TYPES = Object.freeze({
  unauthenticated: "authentication_error",
  cap_reached: "permission_error",
  invalid_request: "invalid_request_error",
  too_large: "invalid_request_error",
  busy: "rate_limit_error",
});

/**
 * The body fields passed on: those Codex CLI sends. Any other is refused, so a
 * field that names something the API holds (`prompt`, `conversation`,
 * `previous_response_id`), or one the API adds later, never passes unjudged.
 */
export const BODY_FIELDS = Object.freeze([
  "client_metadata",
  "include",
  "input",
  "instructions",
  "max_output_tokens",
  "model",
  "parallel_tool_calls",
  "prompt_cache_key",
  "reasoning",
  "service_tier",
  "store",
  "stream",
  "stream_options",
  "text",
  "tool_choice",
  "tools",
]);

/** The service tiers that bill a token at its ordinary price. */
const SERVICE_TIERS = Object.freeze(["auto", "default"]);

/**
 * The input items passed on: those Codex CLI sends, each its own or a call a
 * client ran. An item with no `type` is passed only as a message.
 */
export const INPUT_ITEMS = Object.freeze([
  "additional_tools",
  "agent_message",
  "compaction",
  "compaction_trigger",
  "configuration_update",
  "context_compaction",
  "custom_tool_call",
  "custom_tool_call_output",
  "function_call",
  "function_call_output",
  "local_shell_call",
  "message",
  "reasoning",
  "tool_search_call",
  "tool_search_output",
]);

/** Fields that name content for the API to fetch: any value but `data:` is a fetch. */
const FETCHED_URL = Object.freeze(["image_url", "audio_url", "file_url"]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Why a list of declared tools is refused, or null: each must be one the
 * client runs.
 * @param {unknown} tools @param {number} depth @returns {string | null}
 */
function toolsRefusal(tools, depth) {
  if (!Array.isArray(tools)) return "tools that are not a list";
  if (depth > MAX_DEPTH) return "content nested too deeply";
  for (const tool of tools) {
    if (!isObject(tool)) return "a tool that is not an object";
    if (tool.type === "function" || tool.type === "custom") continue;
    if (tool.type === "tool_search" && tool.execution === "client") continue;
    if (tool.type !== "namespace") return "a server-side tool";
    const why = toolsRefusal(tool.tools, depth + 1);
    if (why) return why;
  }
  return null;
}

/** @param {unknown} value @param {number} depth @returns {string | null} */
function contentRefusal(value, depth) {
  if (value === null || typeof value !== "object") return null;
  if (depth > MAX_DEPTH) return "content nested too deeply";
  if (Array.isArray(value)) {
    for (const item of value) {
      const why = contentRefusal(item, depth + 1);
      if (why) return why;
    }
    return null;
  }
  if (value.file_id !== undefined && value.file_id !== null) return "a file reference";
  for (const key of FETCHED_URL) {
    const url = value[key];
    if (url === undefined || url === null) continue;
    if (typeof url !== "string" || !url.startsWith("data:")) return "a URL to fetch";
  }
  for (const [key, child] of Object.entries(value)) {
    // A declaration of tools is judged as one: a tool's schema may well name a
    // property `file_id`.
    const why = key === "tools" ? toolsRefusal(child, depth + 1) : contentRefusal(child, depth + 1);
    if (why) return why;
  }
  return null;
}

/**
 * Why the body's input is refused, or null: a string, or a list of the items
 * passed on, with nothing in them to fetch.
 * @param {unknown} input @returns {string | null}
 */
function inputRefusal(input) {
  if (input === undefined || typeof input === "string") return null;
  if (!Array.isArray(input)) return "an input that is neither text nor a list";
  for (const item of input) {
    if (!isObject(item)) return "an input item that is not an object";
    const message = item.type === undefined && "role" in item && "content" in item;
    if (!message && !INPUT_ITEMS.includes(item.type)) {
      return "an input item the sandbox does not send";
    }
    if (item.type?.startsWith("tool_search_") && (item.execution ?? "client") !== "client") {
      return "a tool search the model API runs";
    }
  }
  return contentRefusal(input, 0);
}

/**
 * Why a Responses API request body, a JSON object, is refused, or null.
 * @param {Record<string, unknown>} body
 * @returns {string | null}  a short, fixed reason, never the sandbox's text
 */
export function requestRefusal(body) {
  if (!Object.keys(body).every((key) => BODY_FIELDS.includes(key))) {
    return "a request field the sandbox does not send";
  }
  if (body.store !== false) return "a request the model API would keep (store is not false)";
  const tier = body.service_tier;
  if (tier !== undefined && tier !== null && !SERVICE_TIERS.includes(tier)) {
    return "a premium service tier";
  }
  const limit = body.max_output_tokens;
  if (limit !== undefined && limit !== null && !(Number.isSafeInteger(limit) && limit > 0)) {
    return "an output limit that is not a positive whole number";
  }
  const instructions = body.instructions;
  if (instructions !== undefined && instructions !== null && typeof instructions !== "string") {
    return "instructions that are not text";
  }
  if (Object.hasOwn(body, "tools")) {
    const why = toolsRefusal(body.tools, 0);
    if (why) return why;
  }
  // An object here would name one tool, a server-side one among them.
  if (body.tool_choice !== undefined && typeof body.tool_choice !== "string") {
    return "a tool choice that names a tool";
  }
  return inputRefusal(body.input);
}

/**
 * The `usage` of one answer, each token counted once: its input and its output
 * tokens, from a JSON body or from a stream's closing event. The cached and
 * the reasoning tokens are parts of those two, and so is the total. A figure
 * repeated counts its highest value once.
 * @returns {(answer: any) => Record<string, number>}  the tokens the body or event
 *   newly reports, by kind
 */
function usageReducer() {
  const seen = { input_tokens: 0, output_tokens: 0 };
  return (answer) => {
    const usage = answer?.usage ?? answer?.response?.usage;
    if (!usage || typeof usage !== "object") return {};
    const added = {};
    for (const key of Object.keys(seen)) {
      const n = usage[key];
      if (typeof n === "number" && Number.isFinite(n) && n > seen[key]) {
        added[key] = n - seen[key];
        seen[key] = n;
      }
    }
    return added;
  };
}

/** @type {Readonly<import("../core.mjs").ProviderProfile>} */
export const openai = Object.freeze({
  upstream: MODEL_API,
  credentialKinds: Object.freeze({
    "api-key": (credential) => ["authorization", `Bearer ${credential}`],
  }),
  // The sandbox carries its caller key as a bearer value, which the core reads.
  keyHeaders: Object.freeze([]),
  forwardsHeader: (header) =>
    FORWARDED_HEADERS.includes(header) ||
    FORWARDED_PREFIXES.some((prefix) => header.startsWith(prefix)),
  inScope: (path, decoded) => path === decoded && decoded.startsWith("/v1/"),
  routes: ROUTES,
  refusesQuery: true,
  rewrite: (body) => ({
    ...body,
    max_output_tokens: body.max_output_tokens ?? outputLimit(body.model),
  }),
  refusals: Object.freeze({
    scope: "only the model API's /v1/ paths",
    route: "only POST to the Responses API, with no query string",
  }),
  maxRequestBytes: MAX_REQUEST,
  maxStreamLine: MAX_STREAM_LINE,
  requestRefusal,
  requestModel: (body) => body.model,
  inputEstimate: (body) => Math.ceil(body.length / BYTES_PER_TOKEN),
  declaredLimit: (body) => body.max_output_tokens,
  errorBody: (kind, message) => ({
    error: { message, type: ERROR_TYPES[kind], code: kind },
  }),
  streamHint: /"(usage|model)"/,
  // A JSON body names its model, and so does each of a stream's `response` events.
  answeringModel: (answer) => answer?.model ?? answer?.response?.model,
  usageKinds: Object.freeze([
    Object.freeze({ key: "input_tokens", label: "input" }),
    Object.freeze({ key: "output_tokens", label: "output" }),
  ]),
  usageReducer,
});
