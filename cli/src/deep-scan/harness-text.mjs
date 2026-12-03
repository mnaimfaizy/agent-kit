// What a Deep scan says that differs by harness: in the brief, in its output
// and in its refusals. Everything else comes from the harness's launch plan
// (ADR 0027) and `cli/harnesses.json`.

import { TEXT as cursorText } from "../harness/cursor.mjs";
import { loadedCustom } from "../harness/custom/registry.mjs";
import { PROVIDERS, providerOf } from "../harness/opencode.mjs";

/**
 * @typedef {{
 *   webOff: string,
 *   agentStep: (kind: string) => string,
 *   turnLimit: boolean,
 *   needsKey: string,
 *   keyRefused: string,
 *   refusedAs?: string,
 *   noSubscription?: string,
 * }} HarnessText  `webOff` says that what of the harness's own reaches the web
 *   is off. `agentStep` is what the agent step's line says the harness runs
 *   with. `turnLimit` is whether it takes a turn limit. `needsKey` is what a
 *   run with no API key is told it needs, and `keyRefused` what to check when
 *   the model API refuses the key. `refusedAs` names the statuses its API
 *   refuses one with, where they are not 401 and 403. `noSubscription` says why
 *   `--credential subscription` is refused, where there is more to say than
 *   that the harness takes none.
 */

/** @type {Readonly<Record<string, Readonly<HarnessText>>>} */
export const HARNESS_TEXT = Object.freeze({
  "claude-code": Object.freeze({
    webOff: "the web tools (WebFetch, WebSearch) are off",
    agentStep: (kind) =>
      `${kind === "subscription" ? "no --bare: the subscription path, with a placeholder token; project settings and MCP servers not loaded" : "--bare, a placeholder key"}, web tools off`,
    turnLimit: true,
    needsKey: "deep-scan needs an Anthropic API key",
    keyRefused: "Check that the key is current and its Anthropic Console workspace is active",
  }),
  codex: Object.freeze({
    webOff: "Codex CLI's web search is off",
    agentStep: () =>
      "a placeholder key, web search off, the checkout's Codex config removed and no AGENTS.md loaded",
    turnLimit: false,
    needsKey: "deep-scan on Codex CLI needs an OpenAI API key",
    keyRefused: "Check that the key is current and its OpenAI project is active",
  }),
  gemini: Object.freeze({
    webOff: "Gemini CLI's web search and web fetch tools are off",
    agentStep: () => "a placeholder key, web tools off, the checkout's Gemini config removed",
    turnLimit: true,
    needsKey: "deep-scan on Gemini CLI needs a Gemini API key",
    keyRefused: "Check that the key is current and its Google Cloud project is active",
    refusedAs: "401, 403 or, for a key it does not know, 400",
  }),
  antigravity: Object.freeze({
    webOff: "Antigravity CLI's web search tool is off",
    agentStep: () =>
      "a placeholder key, an agent with local tools alone, the checkout's Antigravity config removed",
    turnLimit: false,
    needsKey: "deep-scan on Antigravity CLI needs a Gemini API key",
    noSubscription:
      "A Google sign-in cannot stay outside the sandbox: signed in, Antigravity CLI calls a Google host the model proxy cannot front, and Google's Antigravity terms bar access through third-party software.",
    keyRefused: "Check that the key is current and its Google Cloud project is active",
    refusedAs: "401, 403 or, for a key it does not know, 400",
  }),
  opencode: Object.freeze({
    webOff: "opencode's web search, web fetch, image and video tools are off",
    agentStep: () => "a placeholder key, web tools off, the checkout's opencode config removed",
    turnLimit: false,
    // textFor names the provider the run's model picks.
    needsKey: "deep-scan on opencode needs the API key of its model's provider",
    keyRefused: "Check that the key is current and its provider's account is active",
  }),
  cursor: cursorText,
});

/**
 * `harness`'s text for a run on `model`: on opencode, whose model picks the
 * provider, the key it names is that provider's, and so are the statuses its
 * API refuses a key with.
 * @param {string} harness
 * @param {string} [model]
 * @returns {Readonly<HarnessText>}
 */
export function textFor(harness, model) {
  const text = loadedCustom(harness)?.text ?? HARNESS_TEXT[harness];
  if (harness !== "opencode") return text;
  const chosen = providerOf(model);
  if ("refused" in chosen) return text;
  const { displayName } = PROVIDERS[chosen.provider];
  return {
    ...text,
    needsKey: `deep-scan on opencode needs the ${displayName} API key its ${chosen.provider}/ model runs on`,
    keyRefused: `Check that the ${displayName} API key is current and its account is active`,
    // The Gemini API refuses a key it does not know with a 400 too.
    ...(chosen.provider === "google"
      ? { refusedAs: "401, 403 or, for a key the Gemini API does not know, 400" }
      : {}),
  };
}
