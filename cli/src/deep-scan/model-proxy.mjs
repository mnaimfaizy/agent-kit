// The scan phase's only route out (#370): the model proxy's core
// (../model-proxy/core.mjs), which runs in the launcher, on the host, outside
// the sandbox, with the provider profile the harness's launch plan names
// (ADR 0023): `anthropic`, `openai` or `gemini-api`. The core's header says what is
// forwarded and how the run's token cap (#371) holds; each profile's says what
// of its API passes, and how the real credential goes in. Node core only
// (ADR 0001).

import { startProxy } from "../model-proxy/core.mjs";
import { modelCeiling } from "../model-proxy/model-ceiling.mjs";
import { anthropic } from "../model-proxy/profiles/anthropic.mjs";
import { geminiApi } from "../model-proxy/profiles/gemini-api.mjs";
import { openai } from "../model-proxy/profiles/openai.mjs";

/** The provider profiles a launch plan's model route may name. */
export const PROFILES = Object.freeze({ anthropic, openai, "gemini-api": geminiApi });

export { MAX_IN_FLIGHT, MODEL_ID } from "../model-proxy/core.mjs";
export {
  COUNTED_USAGE,
  FORWARDED,
  MAX_REQUEST,
  MODEL_API,
  requestRefusal,
} from "../model-proxy/profiles/anthropic.mjs";

/**
 * Start the Deep scan's model proxy on `bind`. See startProxy in the core for
 * every option and for what it returns.
 * @param {{ profile?: string, credential: string, kind?: "api-key" | "subscription", bind: string, upstream?: string, maxTokens?: number, onCap?: () => void, callerKey?: string, model?: string }} opts
 *   `profile` names one of PROFILES (default `anthropic`). `kind` is the
 *   credential's (default an API key). `upstream` is the model API; only
 *   tests pass another. `callerKey`, when given, is the only value accepted
 *   as the caller's key, in the profile's key headers or as a bearer value;
 *   the launcher always gives one. `model` is the run's: a request for a
 *   model the Price list prices above it is refused (none, when it is not
 *   on the list).
 */
export async function startModelProxy({
  profile = "anthropic",
  credential,
  kind = "api-key",
  bind,
  upstream,
  maxTokens,
  onCap,
  callerKey,
  model,
}) {
  if (!Object.hasOwn(PROFILES, profile)) {
    throw new Error(`the model proxy has no provider profile ${JSON.stringify(profile)}`);
  }
  return startProxy(PROFILES[profile], {
    credential,
    kind,
    bind,
    upstream,
    maxTokens,
    onCap,
    callerKey,
    allowModel: modelCeiling(model) ?? undefined,
    name: "deep-scan model proxy",
  });
}
