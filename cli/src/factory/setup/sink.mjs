// The optional Run Record sink's names and the one rule setup, doctor and the
// wizard share: the sink is a private repository, named owner/name. The record
// job (cli/src/factory/records/) reads the two settings below and refuses a
// sink that is not private, with no override; this file only names them.

import { REPO_PATTERN } from "../../checks/result.mjs";

export const SINK_VARIABLE = "AGENT_KIT_RECORDS_SINK";
export const SINK_TOKEN = "AGENT_KIT_RECORDS_TOKEN";
export const SINK_DOCS = "docs/factory/setup.md#run-records-optional";
/** What the token holds: a fine-grained PAT, on the sink repository only. */
export const SINK_TOKEN_SCOPE =
  "a fine-grained personal access token on the sink repository only, with Contents: Read and write";

/** Whether `value` is an owner/name that is safe to put in a gh argument or an API path. */
export function isSinkRepo(value) {
  const name = String(value ?? "").split("/")[1];
  return REPO_PATTERN.test(String(value ?? "")) && name !== "." && name !== "..";
}

/** A token the prompt may hand to `gh`: one line of printable characters, no spaces. */
export const isTokenShaped = (value) => /^[\x21-\x7e]+$/.test(String(value ?? ""));
