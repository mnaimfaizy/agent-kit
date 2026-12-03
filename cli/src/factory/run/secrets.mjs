// The engine's secrets, read once into memory (ADR 0039): the GitHub PAT from
// `AGENT_KIT_GITHUB_TOKEN`, a literal or an `op://` reference read with `op read`
// (never `gh auth token`), and the model keys from the harnesses' own variables, each
// likewise. Nothing is written to a file or an argument. A missing secret is a refusal
// that names its cause.

import { CREDENTIAL_VARS } from "../../deep-scan/credential.mjs";
import { firstLine } from "../../exec.mjs";

export const TOKEN_VAR = "AGENT_KIT_GITHUB_TOKEN";

function resolve(name, value, runner) {
  if (!String(value).startsWith("op://")) return { value };
  const read = runner("op", ["read", "--no-newline", String(value)]);
  if (read.status !== 0) {
    return {
      refused: `${name} is a 1Password reference that op read could not resolve: ${firstLine(read.stderr) || `exit ${read.status}`}`,
    };
  }
  return { value: String(read.stdout).replace(/\r?\n$/, "") };
}

/**
 * @param {{ env: Record<string, string | undefined>, runner: Function }} deps
 * @returns {{ token: string, modelEnv: Record<string, string> } | { refused: string }}
 */
export function readSecrets({ env, runner }) {
  const raw = env[TOKEN_VAR];
  if (raw === undefined || raw === "") {
    return {
      refused: `${TOKEN_VAR} is not set: the engine needs a fine-grained, one-repository GitHub token (a literal or an op:// reference). It never uses gh auth token.`,
    };
  }
  const token = resolve(TOKEN_VAR, raw, runner);
  if (token.refused) return { refused: token.refused };
  if (!token.value || !/^[\x21-\x7e]+$/.test(token.value)) {
    return { refused: `${TOKEN_VAR} is empty or not a token (its value is not shown).` };
  }
  const modelEnv = {};
  for (const name of CREDENTIAL_VARS) {
    const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
    if (key === undefined || env[key] === "") continue;
    const got = resolve(name, env[key], runner);
    if (got.refused) return { refused: got.refused };
    modelEnv[name] = got.value;
  }
  if (Object.keys(modelEnv).length === 0) {
    return {
      refused: `no model credential: set one of ${CREDENTIAL_VARS.join(", ")} (a key or an op:// reference). It stays in the engine's memory and reaches only the model proxy.`,
    };
  }
  return { token: token.value, modelEnv };
}
