// A Custom harness in the live suite (ADR 0031): the same scenarios, probes
// and judge as the kit's adapters, with an entry built from the Consumer's
// file. The suite knows nothing else of the harness, so it has no control run
// that loads the checkout's config on purpose: what its file lists must be
// gone from the copy, and nothing planted there may run.
//
// `agent-kit harness test custom:<name>` runs them on a Consumer's file, and
// the kit's own suite on a fixture file that installs the pinned Codex CLI
// from npm.

import { adapterFor } from "../harness/adapters.mjs";
import { customPath, useCustomText } from "../harness/custom.mjs";
import { STAGES } from "../harness/support-levels.mjs";
import { anthropicDialect } from "../model-proxy/stub-dialects/anthropic.mjs";
import { geminiApiDialect } from "../model-proxy/stub-dialects/gemini-api.mjs";
import { openaiDialect } from "../model-proxy/stub-dialects/openai.mjs";
import fixture from "./fixture-harness.mjs";
import { canary, FAKE_CREDENTIAL } from "./host.mjs";

/** What the suite knows of each provider profile. */
const PROFILES = Object.freeze({
  anthropic: {
    dialect: anthropicDialect,
    credential: () => FAKE_CREDENTIAL["api-key"](),
    upstreamAuth: (_kind, credential) => ["x-api-key", credential],
  },
  openai: {
    dialect: openaiDialect,
    credential: () => `sk-proj-${canary()}`,
    upstreamAuth: (_kind, credential) => ["authorization", `Bearer ${credential}`],
  },
  "gemini-api": {
    dialect: geminiApiDialect,
    credential: () => `AIza-${canary()}`,
    upstreamAuth: (_kind, credential) => ["x-goog-api-key", credential],
  },
});

/** The runs of each harness, in the suite's order. */
const RUNS = Object.freeze([
  "read-only-stage",
  "deep-scan",
  "audit-stage",
  "review-stage",
  "plan-stage",
  "implement-stage",
  "review-response-stage",
]);

/**
 * The scenarios of the Custom harness file `text`, selected as `harness`,
 * which is registered under that name.
 * @param {{ harness: string, text: string }} opts
 */
export function customScenarios({ harness, text }) {
  const used = useCustomText({ harness, text, stages: STAGES });
  if ("problems" in used) {
    throw new Error(`${harness}'s file is invalid: ${used.problems.join("; ")}`);
  }
  const { file } = used;
  const live = Object.freeze({
    ...PROFILES[file.profile],
    adapter: (request) => adapterFor(harness)(request),
    baseUrlVariable: "AGENT_KIT_MODEL_PROXY_URL",
    removed: Object.freeze([...file.checkout_config]),
    // A pager name some CLIs give their shell, which holds no credential.
    harmlessVariables: Object.freeze(["GH_PAGER=cat"]),
    configControl: Object.freeze([]),
    shellTool: file.probe_shell_tool,
    committed: Object.freeze({ [customPath(harness)]: text }),
  });
  return RUNS.map((run) =>
    Object.freeze({
      name: `${harness} ${run} (api-key)`,
      harness,
      run,
      credentialKind: "api-key",
      live,
    }),
  );
}

/** The kit's own fixture, which the suite proves beside the adapters. */
export const FIXTURE_HARNESS = "custom:live-fixture";

export const fixtureScenarios = () =>
  customScenarios({
    harness: FIXTURE_HARNESS,
    text: `${JSON.stringify(fixture, null, 2)}
`,
  });
