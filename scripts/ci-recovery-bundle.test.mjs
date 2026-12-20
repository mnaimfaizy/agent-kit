import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildBundle, ENTRY, REPO_ROOT } from "../cli/src/factory/bundle.mjs";
import {
  ANTHROPIC_PREFIX as SHARED_PREFIX,
  CREDENTIAL_VARS as SHARED_VARS,
  GITHUB_TOKEN_VARS as SHARED_TOKENS,
} from "../cli/src/deep-scan/credential-names.mjs";
import { ANTHROPIC_PREFIX, CREDENTIAL_VARS } from "../cli/src/deep-scan/credential.mjs";
import { GITHUB_TOKEN_VARS } from "../cli/src/deep-scan/preflight.mjs";
import { ADAPTERS } from "../cli/src/harness/adapters.mjs";
import * as recover from "../cli/src/ci-recovery/recover.mjs";

const PROBE = "probe-entry.mjs";
const RECOVERY = ["cli/src/ci-recovery/evidence.mjs", "cli/src/ci-recovery/recover.mjs"];

// A probe entry reaches the sweep and both recovery modules together, since a collision shows only when they share one bundle; it writes nothing.
const read = (path) => {
  if (path === PROBE) {
    return [ENTRY, ...RECOVERY].map((p) => `import "./${p}";\n`).join("");
  }
  const file = join(REPO_ROOT, path);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
};

test("the bundler accepts the sweep together with evidence.mjs and recover.mjs", () => {
  const text = buildBundle({ entry: PROBE, read });
  for (const path of RECOVERY) assert.match(text, new RegExp(`// ---- ${path}\\n`));
});

test("the shared credential names equal the ones computed from the harness adapters", () => {
  const computed = [...new Set(Object.values(ADAPTERS).flatMap((a) => a().credentials.scrub))];
  assert.deepEqual([...SHARED_VARS].sort(), computed.sort());
  assert.deepEqual([...CREDENTIAL_VARS], [...SHARED_VARS]);
  assert.equal(ANTHROPIC_PREFIX, SHARED_PREFIX);
  assert.deepEqual([...GITHUB_TOKEN_VARS], [...SHARED_TOKENS]);
});

test("the shared names module has no import", () => {
  const text = readFileSync(join(REPO_ROOT, "cli/src/deep-scan/credential-names.mjs"), "utf8");
  assert.doesNotMatch(text, /^\s*import\s/m);
  assert.doesNotMatch(text, /^export\s*\{/m);
});

test("recover.mjs exports the retry gate", () => {
  assert.equal(typeof recover.gateRetry, "function");
});
