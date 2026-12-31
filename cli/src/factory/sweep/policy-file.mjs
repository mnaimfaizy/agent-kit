// The Git read of the reporting policy's file, apart from the sweep's question
// about it: the bundler joins this module, and what it imports, in a scope of
// their own, because their names clash with the sweep's.
// See ADR 0075

import { readPolicyAt } from "../../security/policy-at.mjs";

export function policyFileAt(opts) {
  return readPolicyAt(opts);
}
