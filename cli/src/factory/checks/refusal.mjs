// The refusal vocabulary (#687, ADR 0038): why a Stage was refused before its
// Launcher started, for a reason only a maintainer can fix. Each Factory
// reusable's early check step sets its `refused` output to one value of this
// closed list (Kit-owned fixed strings, never text from the agent, a pull
// request or a log), or leaves it empty:
//
//   credential:<secret input name>   the harness's model credential was not passed
//   advisories-token                 the security audit's advisories token is missing or cannot write advisories
//   threat-pack                      the security audit's Threat pack is not on the trusted branch (#684)
//   harness:<name>                   the harness is not wired for the Stage, or has no Launcher path
//
// The Stage check carries it as a fixed-template description, so the sweep
// reads it back from the engine's own check and nothing else:
//
//   needs secret <name>   needs advisories token   needs threat pack   harness <name> not wired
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

/** The name the Workflow engine writes on its Claims; any other engine is the Orchestrate engine. */
const WORKFLOW_ENGINE = "workflow";

export const ADVISORIES_TOKEN_REFUSAL = "advisories-token";
export const THREAT_PACK_REFUSAL = "threat-pack";
// Not an early check's: the security audit's Launcher step sets it, from exit 20 with no transcript.
export const REPORTING_ELIGIBILITY_REFUSAL = "reporting-eligibility";

/** Where a maintainer sets the secrets and variables: the setup page. */
const DOCS = "https://github.com/mnaimfaizy/agent-kit/blob/main/docs/factory";
export const SETUP_DOCS_URL = `${DOCS}/setup.md`;

/** A refusal value of the closed list, or null. Anything else (empty, unknown, padded) is no refusal. */
export function parseRefusal(value) {
  const text = String(value ?? "");
  if (text === ADVISORIES_TOKEN_REFUSAL) return { kind: "advisories-token" };
  if (text === THREAT_PACK_REFUSAL) return { kind: "threat-pack" };
  if (text === REPORTING_ELIGIBILITY_REFUSAL) return { kind: "reporting-eligibility" };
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
  if (refusal.kind === "threat-pack") return "needs threat pack";
  if (refusal.kind === "reporting-eligibility") return "needs reporting eligibility";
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
  if (text === "needs threat pack") return THREAT_PACK_REFUSAL;
  if (text === "needs reporting eligibility") return REPORTING_ELIGIBILITY_REFUSAL;
  const harness = /^harness ([a-z-]+) not wired$/.exec(text);
  if (harness) return parseRefusal(`harness:${harness[1]}`) ? `harness:${harness[1]}` : null;
  return null;
}

/**
 * What a maintainer does about a refusal, one fixed sentence for the engine that raised it: the
 * Workflow engine's Caller and repository secrets (`engine` "workflow", the default), or the
 * Orchestrate engine's environment and token (any other name, as written on its Claims).
 */
export function refusalFix(value, engine = WORKFLOW_ENGINE, stage) {
  const refusal = parseRefusal(value);
  if (!refusal) return null;
  // The Orchestrate engine reads its model key from its own environment, and files the advisory
  // with its own token (AGENT_KIT_GITHUB_TOKEN): sending its maintainer to a repository secret
  // it never reads would be wrong.
  const workflow = engine === WORKFLOW_ENGINE;
  if (refusal.kind === "credential") {
    if (workflow) {
      return `Add the \`${refusal.name}\` repository secret and pass it in the Stage's Caller (or change the harness variable to one whose key is set).`;
    }
    const vars = Object.values(CREDENTIALS).find((c) => c.input === refusal.name)?.vars ?? [];
    return `Set one of ${vars.map((v) => `\`${v}\``).join(", ")} in the engine's environment (a key or an \`op://\` reference), or change the harness variable to one whose key is set.`;
  }
  if (refusal.kind === "advisories-token") {
    return workflow
      ? "Add the `AGENT_KIT_ADVISORIES_TOKEN` repository secret, a token with repository security advisories write."
      : "Give the engine's GitHub token (`AGENT_KIT_GITHUB_TOKEN`) the Repository security advisories: write permission.";
  }
  if (refusal.kind === "threat-pack") {
    // Files, not a secret or a variable. The Workflow engine's reusable reads them from
    // `trusted_branch` when the Caller sets it; the Orchestrate engine reads the default branch.
    const branch = workflow
      ? "the trusted branch (`trusted_branch`, else the default branch)"
      : "the default branch";
    return `Commit the Consumer's Threat pack (the threat model and the findings ledger the security Caller names) to ${branch}.`;
  }
  if (refusal.kind === "reporting-eligibility") {
    // The Launcher reads the policy at the commit it takes its trusted files from: the Workflow
    // engine's `pr` audit at the trusted branch (else the default branch), the Orchestrate engine
    // at the fetched default branch.
    const branch = workflow
      ? "the trusted branch (`trusted_branch`, else the default branch)"
      : "the default branch";
    return `Correct or remove \`.github/agent-kit/reporting-policy.json\` on ${branch}; the run's log names the reason.`;
  }
  const names = harnessVariables(workflow, stage);
  const where = workflow ? "the Factory's harness variable" : "the engine's environment";
  return `Set a harness that runs this Stage in ${where} (${names}): ${whyNotRun(refusal.name, stage)}.`;
}

/**
 * Why a Stage does not run a harness. The security audit refuses one by its Support Level, and a
 * Custom harness whatever it attests; every other Stage refuses by its wiring.
 */
function whyNotRun(name, stage) {
  if (stage !== "security") return `\`${name}\` is not wired for it`;
  if (name === "custom") return "the Factory runs no Custom harness on this Stage";
  return `\`${name}\` is not at Support Level tried or above for it`;
}

/**
 * The variables that pick a Stage's harness, as Markdown code: the Caller's repository variables on
 * the Workflow engine, the engine's environment on the Orchestrate engine. The security audit reads
 * `AGENT_KIT_FACTORY_SECURITY_HARNESS` alone on both; a Stage not named falls back to the generic pair.
 */
function harnessVariables(workflow, stage) {
  if (stage === "security") return "`AGENT_KIT_FACTORY_SECURITY_HARNESS`";
  // The repair Stage falls back through three variables, which the one-variable table below cannot name.
  if (stage === "ci-repair") {
    return "`AGENT_KIT_FACTORY_CI_REPAIR_HARNESS`, `AGENT_KIT_CI_RECOVERY_HARNESS` or `AGENT_KIT_HARNESS`";
  }
  const own = {
    plan: "AGENT_KIT_PLAN_HARNESS",
    build: workflow ? "AGENT_KIT_IMPLEMENT_HARNESS" : "AGENT_KIT_BUILD_HARNESS",
    review: "AGENT_KIT_REVIEW_HARNESS",
    resolve: "AGENT_KIT_RESOLVE_HARNESS",
  }[stage];
  return own
    ? `\`${own}\` or \`AGENT_KIT_HARNESS\``
    : "`AGENT_KIT_<STAGE>_HARNESS` or `AGENT_KIT_HARNESS`";
}

/**
 * The refusals the engine knows from its own environment, before the Launcher starts (#687,
 * checks/refusal.mjs): a harness the Stage is not wired for, and a model credential the engine
 * does not hold. The engine writes them on its Stage check as the reusables do (`--refused`), and
 * the sweep it shares with the Workflow engine pauses the task: Claim released `paused`,
 * `factory:paused`, one comment. Nothing else is a refusal: a typo, a bad model or an effort is
 * not on the closed list and keeps today's `error`.
 */
export const CREDENTIALS = Object.freeze({
  "claude-code": {
    input: "claude_code_oauth_token",
    vars: ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
  },
  codex: {
    input: "openai_api_key",
    vars: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"],
  },
  gemini: {
    input: "gemini_api_key",
    vars: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
  },
  antigravity: {
    input: "gemini_api_key",
    vars: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
  },
});

/** `harness:<name>` for a harness the Stage refused as not wired, or null (a typo is no refusal). */
export function harnessRefusal(harness, wired) {
  if (wired.includes(harness)) return null;
  const name = /^custom:[A-Za-z0-9][A-Za-z0-9._-]*$/.test(harness) ? "custom" : harness;
  return REFUSAL_HARNESSES.includes(name) ? `harness:${name}` : null;
}

/** `credential:<input>` when the engine holds no model key of the resolved harness, or null. */
export function credentialRefusal(env, harness) {
  const wanted = CREDENTIALS[harness];
  if (!wanted || wanted.vars.some((name) => env?.[name])) return null;
  return `credential:${wanted.input}`;
}
