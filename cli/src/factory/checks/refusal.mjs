// The refusal vocabulary (#687, ADR 0038): why a Stage was refused before its
// Launcher started, for a reason only a maintainer can fix. Each Factory
// reusable's early check step sets its `refused` output to one value of this
// closed list (Kit-owned fixed strings, never text from the agent, a pull
// request or a log), or leaves it empty:
//
//   credential:<secret input name>   the harness's model credential was not passed
//   advisories-token                 the security audit's advisories token is missing or cannot write advisories
//   harness:<name>                   the harness is not wired for the Stage, or has no Launcher path
//
// The Stage check carries it as a fixed-template description, so the sweep
// reads it back from the engine's own check and nothing else:
//
//   needs secret <name>        needs advisories token        harness <name> not wired
//
// A value outside the list is no refusal: the Stage check keeps its generic
// description and the sweep retries as before. Contract suite:
// scripts/factory-refusal.test.mjs.

/** The secret inputs a harness's credential can be named by. */
export const REFUSAL_SECRETS = Object.freeze([
  "claude_code_oauth_token",
  "anthropic_api_key",
  "openai_api_key",
  "gemini_api_key",
  "cursor_api_key",
]);

/** The harness names a `harness:<name>` value can carry (`custom` stands for every `custom:<name>`). */
export const REFUSAL_HARNESSES = Object.freeze([
  "claude-code",
  "codex",
  "gemini",
  "antigravity",
  "opencode",
  "cursor",
  "custom",
]);

export const ADVISORIES_TOKEN_REFUSAL = "advisories-token";

/** Where a maintainer sets the secrets and variables: the setup page. */
const DOCS = "https://github.com/mnaimfaizy/agent-kit/blob/main/docs/factory";
export const SETUP_DOCS_URL = `${DOCS}/setup.md`;

/** A refusal value of the closed list, or null. Anything else (empty, unknown, padded) is no refusal. */
export function parseRefusal(value) {
  const text = String(value ?? "");
  if (text === ADVISORIES_TOKEN_REFUSAL) return { kind: "advisories-token" };
  const credential = /^credential:([a-z_]+)$/.exec(text);
  if (credential && REFUSAL_SECRETS.includes(credential[1])) {
    return { kind: "credential", name: credential[1] };
  }
  const harness = /^harness:([a-z-]+)$/.exec(text);
  if (harness && REFUSAL_HARNESSES.includes(harness[1])) {
    return { kind: "harness", name: harness[1] };
  }
  return null;
}

/** The Stage check's description for a refusal value, or null for a value outside the list. */
export function refusalDescription(value) {
  const refusal = parseRefusal(value);
  if (!refusal) return null;
  if (refusal.kind === "credential") return `needs secret ${refusal.name}`;
  if (refusal.kind === "advisories-token") return "needs advisories token";
  return `harness ${refusal.name} not wired`;
}

/**
 * The refusal value a description of `refusalDescription` stands for, or null.
 * The sweep reads this from an engine-created check only.
 */
export function refusalOfDescription(description) {
  const text = String(description ?? "");
  const secret = /^needs secret ([a-z_]+)$/.exec(text);
  if (secret) return parseRefusal(`credential:${secret[1]}`) ? `credential:${secret[1]}` : null;
  if (text === "needs advisories token") return ADVISORIES_TOKEN_REFUSAL;
  const harness = /^harness ([a-z-]+) not wired$/.exec(text);
  if (harness) return parseRefusal(`harness:${harness[1]}`) ? `harness:${harness[1]}` : null;
  return null;
}

/** What a maintainer does about a refusal, one fixed sentence. */
export function refusalFix(value) {
  const refusal = parseRefusal(value);
  if (!refusal) return null;
  if (refusal.kind === "credential") {
    return `Add the \`${refusal.name}\` repository secret and pass it in the Stage's Caller (or change the harness variable to one whose key is set).`;
  }
  if (refusal.kind === "advisories-token") {
    return "Add the `AGENT_KIT_ADVISORIES_TOKEN` repository secret, a token with repository security advisories write.";
  }
  return `Set a harness that runs this Stage in the Factory's harness variable: \`${refusal.name}\` is not wired for it.`;
}
