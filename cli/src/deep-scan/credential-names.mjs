// The names of credentials, with no import. The Factory sweep bundle (cli/src/factory/bundle.mjs)
// joins every module a bundled file imports, so importing credential.mjs would pull the harness
// adapters and what they import into the bundle. Each list is a literal: a test in scripts/ holds
// it equal to the one computed from the harness adapters (CREDENTIAL_VARS, in credential.mjs)
// and to preflight.mjs's own.

/** Every harness's model credential variables: the harness adapters' `credentials.scrub`, together. */
export const CREDENTIAL_VARS = Object.freeze([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "CODEX_ACCESS_TOKEN",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "OPENCODE_API_KEY",
  "CURSOR_API_KEY",
]);

/** How every Anthropic credential starts: no other provider's key does. */
export const ANTHROPIC_PREFIX = "sk-ant-";

/** The GitHub token variables that must never reach the sandbox. */
export const GITHUB_TOKEN_VARS = Object.freeze(["GH_TOKEN", "GITHUB_TOKEN"]);
