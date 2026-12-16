// The `anthropic` provider profile (ADR 0023): everything the model proxy's
// core (../core.mjs) knows about the Anthropic API. The real credential goes
// in as `x-api-key` for an API key, or, on the subscription path (#375), as
// the bearer value of `Authorization`.
//
// Claude Code calls through it, and so does opencode on an `anthropic/` model.
// What it lets through is only what those sandboxed harnesses need:
// - only `POST` to the Messages API's own two paths (FORWARDED);
// - only the request headers the pinned harnesses' Messages API calls send
//   and need (FORWARDED_HEADERS), on either of Claude Code's credential paths;
//   any other is dropped;
// - only a body with nothing that makes the model API act outside the sandbox:
//   no server-side tool (any `tools` entry but a client tool with an
//   `input_schema`), no `mcp_servers` or `container`, and no content that
//   names a file or URL for the API to fetch. Every beta feature that acts on
//   the API's side is turned on through one of those body fields, so the beta
//   header itself passes as the harness sent it;
// - and no body field that raises the price per token (#627): fast mode
//   (`speed`), US-only inference (`inference_geo`) or a premium
//   `service_tier`. The token cap limits how many tokens a run spends, not
//   what each costs.

/** The model API every forwarded request goes to. */
export const MODEL_API = "https://api.anthropic.com";

/** A path must be under /v1/ and not UNCOUNTED_PATH before it is matched against ROUTES. */
const MODEL_PATH = /^\/v1\//;

/**
 * Paths whose spend an answer's `usage` would not show (a batch is billed
 * later, outside this run), so the token cap could not hold: refused.
 */
const UNCOUNTED_PATH = /^\/v1\/(messages\/batches|complete)(\/|$)/i;

/** The call that spends tokens, and the one that only counts them. */
const ROUTES = Object.freeze([
  Object.freeze({ method: "POST", path: "/v1/messages", spends: true }),
  Object.freeze({ method: "POST", path: "/v1/messages/count_tokens", spends: false }),
]);

/** The only requests forwarded, by decoded path, and only as `POST`: Claude Code's Messages API calls. */
export const FORWARDED = Object.freeze(ROUTES.map((r) => r.path));

/** The largest request body the proxy reads, judges and forwards. */
export const MAX_REQUEST = 32 * 1024 * 1024;

/**
 * A request's input tokens, estimated from its body for its reservation:
 * one token per this many bytes, which is fewer bytes than any ordinary text
 * takes per token, so the estimate is high rather than low.
 */
const BYTES_PER_TOKEN = 2;

/** How deep the body's messages and system blocks are walked; deeper is refused. */
const MAX_DEPTH = 64;

/** The `usage` fields the cap counts: every kind of token billed. */
export const COUNTED_USAGE = Object.freeze([
  "input_tokens",
  "cache_creation_input_tokens",
  "cache_read_input_tokens",
  "output_tokens",
]);

/** The header an API key goes in, as the caller sends its key and the proxy writes the real one. */
const API_KEY_HEADER = "x-api-key";

/**
 * The request headers passed on, by name: those the pinned Claude Code (on both
 * credential paths) and the pinned opencode send on their Messages API calls,
 * that the calls need. The core drops the hop-by-hop and credential headers,
 * `host` and `cookie` before this list is asked, and writes `content-length`
 * and `accept-encoding` itself. Their other headers are dropped: Claude Code's
 * SDK telemetry (`x-stainless-*`) and `anthropic-dangerous-direct-browser-access`,
 * which only a browser's request needs; opencode's tracing (`b3`,
 * `traceparent`) and its own client, project and session headers
 * (`x-opencode-*`, `x-session-id`, `x-session-affinity`), which the Messages
 * API does not read. The captures each name came from, and the reason for
 * each, are recorded on #555; a bump of either pin captures them again.
 */
export const FORWARDED_HEADERS = Object.freeze([
  // The body's type, and the answer's: JSON, or a stream.
  "accept",
  "content-type",
  // The API version, and the betas Claude Code's body uses (the OAuth beta on
  // the subscription path among them).
  "anthropic-beta",
  "anthropic-version",
  // Who is calling, as the harness names itself (`x-app` and the session id are
  // Claude Code's).
  "user-agent",
  "x-app",
  "x-claude-code-session-id",
]);

/** The Messages API's error type for each of the proxy's own refusals. */
const ERROR_TYPES = Object.freeze({
  unauthenticated: "authentication_error",
  cap_reached: "permission_error",
  invalid_request: "invalid_request_error",
  too_large: "request_too_large",
  busy: "rate_limit_error",
});

/** Content sources that make the model API fetch something: a URL, or a file it holds. */
const FETCHED_SOURCE = new Set(["url", "file"]);

/** Content blocks that hand the model API something to act on outside the request. */
const ACTING_BLOCK = new Set(["container_upload", "mcp_tool_use", "server_tool_use"]);

/** The `inference_geo` values billed at the ordinary price: `"us"` bills at 1.1x. */
const INFERENCE_GEOS = Object.freeze(["global"]);

/** The prompt cache lifetime written at the ordinary cache-write price: the 1-hour one costs more. */
const CACHE_TTLS = Object.freeze(["5m"]);

/** The service tiers that bill a token at its ordinary price, as the `openai` profile's check. */
const SERVICE_TIERS = Object.freeze(["auto", "standard_only"]);

/**
 * Why a Messages API request body is refused, or null. The body must be a
 * JSON object; no `mcp_servers` or `container`; no `speed` (fast mode has no
 * documented standard value, so any is refused), no `inference_geo` but
 * `"global"` and no `service_tier` but `auto` or `standard_only`; every `tools` entry a
 * client tool (no `type`, or `custom`, and an `input_schema` object), so no
 * server-side tool; and nothing in `messages` or `system` that names a URL
 * or a file for the API to fetch, or an upload or server-side call; nothing
 * nested more than 65 levels below the body; and, on
 * an API key, no `cache_control` TTL but the default 5 minutes, anywhere in
 * the body. A subscription is billed in plan quota, not per token, and
 * Claude Code asks for the 1-hour TTL on it.
 * @param {unknown} body
 * @param {{ kind?: string }} [on]  the credential kind the proxy forwards with
 * @returns {string | null}  a short, fixed reason, never the sandbox's text
 */
export function requestRefusal(body, { kind } = {}) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return "a body that is not a JSON object";
  }
  for (const key of ["mcp_servers", "container"]) {
    if (Object.hasOwn(body, key)) return `a request with ${key}`;
  }
  if (Object.hasOwn(body, "speed")) return "a premium speed";
  if (Object.hasOwn(body, "inference_geo") && !INFERENCE_GEOS.includes(body.inference_geo)) {
    return "a premium inference_geo";
  }
  const tier = body.service_tier;
  if (tier !== undefined && tier !== null && !SERVICE_TIERS.includes(tier)) {
    return "a premium service tier";
  }
  if (Object.hasOwn(body, "tools")) {
    if (!Array.isArray(body.tools)) return "tools that are not a list";
    for (const tool of body.tools) {
      if (tool === null || typeof tool !== "object" || Array.isArray(tool)) {
        return "a tool that is not an object";
      }
      if (tool.type !== undefined && tool.type !== "custom") return "a server-side tool";
      if (tool.input_schema === null || typeof tool.input_schema !== "object") {
        return "a tool with no input_schema";
      }
    }
  }
  for (const key of ["messages", "system"]) {
    if (!Object.hasOwn(body, key)) continue;
    const why = contentRefusal(body[key], 0);
    if (why) return why;
  }
  // `messages` and `system` sit one level below the body, so content the walk
  // above accepts is within this bound, and keeps its own reason past it.
  if (nestedPast(body, MAX_DEPTH + 1)) return "a body nested too deeply";
  if (kind !== "subscription" && premiumCache(body)) return "a premium cache TTL";
  return null;
}

/** @param {unknown} value @param {number} left @returns {boolean} */
function nestedPast(value, left) {
  if (value === null || typeof value !== "object") return false;
  if (left < 0) return true;
  return Object.values(value).some((child) => nestedPast(child, left - 1));
}

// A `cache_control` may sit at the top level, on a tool, or on any content block.
function premiumCache(value) {
  if (value === null || typeof value !== "object") return false;
  if (!Array.isArray(value) && Object.hasOwn(value, "cache_control")) {
    const ttl = value.cache_control?.ttl;
    if (ttl !== undefined && !CACHE_TTLS.includes(ttl)) return true;
  }
  return Object.values(value).some(premiumCache);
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
  if (typeof value.type === "string" && ACTING_BLOCK.has(value.type)) {
    return `a ${value.type} block`;
  }
  if (Object.hasOwn(value, "file_id")) return "a file reference";
  const source = value.source;
  if (source && typeof source === "object" && FETCHED_SOURCE.has(source.type)) {
    return `a ${source.type} source`;
  }
  for (const child of Object.values(value)) {
    const why = contentRefusal(child, depth + 1);
    if (why) return why;
  }
  return null;
}

/**
 * The `usage` of one answer, each token counted once: each kind in
 * COUNTED_USAGE, from a JSON body or from a stream's `message_start` and
 * `message_delta` events. A stream's usage is cumulative, so each kind counts
 * its highest value once.
 * @returns {(answer: any) => Record<string, number>}  the tokens the body or event
 *   newly reports, by kind
 */
function usageReducer() {
  const seen = Object.fromEntries(COUNTED_USAGE.map((k) => [k, 0]));
  return (answer) => {
    const usage = answer?.usage ?? answer?.message?.usage;
    if (!usage || typeof usage !== "object") return {};
    const added = {};
    for (const key of COUNTED_USAGE) {
      const n = usage[key];
      if (typeof n === "number" && Number.isFinite(n) && n > seen[key]) {
        added[key] = n - seen[key];
        seen[key] = n;
      }
    }
    return added;
  };
}

/** What the log calls each kind in COUNTED_USAGE. */
const KIND_LABELS = Object.freeze({
  input_tokens: "input",
  cache_creation_input_tokens: "cache write",
  cache_read_input_tokens: "cache read",
  output_tokens: "output",
});

/** @type {Readonly<import("../core.mjs").ProviderProfile>} */
export const anthropic = Object.freeze({
  upstream: MODEL_API,
  credentialKinds: Object.freeze({
    "api-key": (credential) => [API_KEY_HEADER, credential],
    subscription: (credential) => ["authorization", `Bearer ${credential}`],
  }),
  keyHeaders: Object.freeze([API_KEY_HEADER]),
  forwardsHeader: (header) => FORWARDED_HEADERS.includes(header),
  inScope: (path, decoded) =>
    MODEL_PATH.test(path) && MODEL_PATH.test(decoded) && !UNCOUNTED_PATH.test(decoded),
  routes: ROUTES,
  refusals: Object.freeze({
    scope: "only the model API's /v1/ paths",
    route: "only POST to the Messages API",
  }),
  maxRequestBytes: MAX_REQUEST,
  requestRefusal,
  requestModel: (body) => body.model,
  // The body sent on is the one judged, written out again, so a key given twice
  // cannot be judged by one reading and acted on by another.
  rewrite: (body) => body,
  inputEstimate: (body) => Math.ceil(body.length / BYTES_PER_TOKEN),
  declaredLimit: (body) => body.max_tokens,
  errorBody: (kind, message) => ({
    type: "error",
    error: { type: ERROR_TYPES[kind], message },
  }),
  streamHint: /"(usage|model)"/,
  // A JSON body names its model, and so does a stream's `message_start`.
  answeringModel: (answer) => answer?.model ?? answer?.message?.model,
  usageKinds: Object.freeze(
    COUNTED_USAGE.map((key) => Object.freeze({ key, label: KIND_LABELS[key] })),
  ),
  usageReducer,
});
