// Which harnesses a Factory Stage may run on (#515, spec #500 story 79): only
// one whose model traffic the Launcher's model proxy can front (ADR 0023), so
// every Stage's tokens are counted by the kit and its cap is enforced from
// outside the sandbox. A harness the proxy cannot front holds its own key in
// the sandbox and the proxy reads no usage, so it is refused here with a named
// reason, before the agent starts. Cursor CLI is the one built-in harness so
// refused (its requests all go through Cursor's own backend: cli/src/harness/cursor.mjs).
// A Custom harness names a provider profile, which the proxy fronts.

/** The built-in harnesses the model proxy fronts. */
export const PROXY_FRONTED = Object.freeze([
  "claude-code",
  "codex",
  "gemini",
  // Its Google sign-in cannot be fronted, so it takes the Gemini API key (ADR 0024).
  "antigravity",
  "opencode",
]);

/** The built-in harnesses it cannot, and why. */
export const REFUSED = Object.freeze({
  cursor:
    "Cursor CLI cannot be fronted by the model proxy: its requests go through Cursor's own backend and its key would sit in the sandbox, so its tokens cannot be counted or capped from outside it.",
});

const CUSTOM = /^custom:[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkFactoryHarness(harness) {
  const name = String(harness ?? "");
  if (PROXY_FRONTED.includes(name) || CUSTOM.test(name)) return { ok: true };
  if (Object.hasOwn(REFUSED, name)) return { ok: false, reason: REFUSED[name] };
  return {
    ok: false,
    reason: `${JSON.stringify(name.slice(0, 40))} is not a harness the Factory knows, so the model proxy cannot be said to front it.`,
  };
}
