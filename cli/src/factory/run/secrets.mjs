// The engine's secrets, read once into memory (ADR 0039): the GitHub PAT from
// `AGENT_KIT_GITHUB_TOKEN`, a literal or an `op://` reference read with `op read`
// (never `gh auth token`), and the model keys from the harnesses' own variables, each
// likewise. Nothing is written to a file or an argument. A missing secret is a refusal
// that names its cause.

import { CREDENTIAL_VARS } from "../../deep-scan/credential.mjs";
import { firstLine } from "../../exec.mjs";
import { SUPPORT_LEVELS, SUPPORT_TABLE } from "../../harness/support-levels.mjs";
import { CREDENTIALS, credentialRefusal, harnessRefusal } from "../checks/refusal.mjs";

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

/**
 * The Stages the engine runs an agent in, with the variables that pick each one's harness, in
 * order, and the harness each runs on when none is set. The ONE place a Stage's harness is
 * resolved: the Stages (plan, build, review, security) and the start-up check below both read it,
 * so they cannot disagree. The security audit reads `AGENT_KIT_FACTORY_SECURITY_HARNESS` alone
 * (#674), never `AGENT_KIT_HARNESS`. QA runs no agent.
 */
export const STAGE_HARNESS_VARS = Object.freeze({
  plan: ["AGENT_KIT_PLAN_HARNESS", "AGENT_KIT_HARNESS"],
  build: ["AGENT_KIT_BUILD_HARNESS", "AGENT_KIT_HARNESS"],
  review: ["AGENT_KIT_REVIEW_HARNESS", "AGENT_KIT_HARNESS"],
  security: ["AGENT_KIT_FACTORY_SECURITY_HARNESS"],
});
export const DEFAULT_STAGE_HARNESS = "claude-code";

/**
 * The harness `stage` runs on in `env`, and the variable that set it (null: the default).
 * @returns {{ harness: string, variable: string | null }}
 */
export function resolveStageHarness(env, stage) {
  const variable = STAGE_HARNESS_VARS[stage].find((name) => env?.[name]);
  return variable
    ? { harness: String(env[variable]), variable }
    : { harness: DEFAULT_STAGE_HARNESS, variable: null };
}

/** The harness `stage` runs on in `env`. */
export const stageHarness = (env, stage) => resolveStageHarness(env, stage).harness;

/** The harnesses at Support Level `tried` or above for `stage`, which a security Stage needs (ADR 0028). */
const provenFor = (stage) =>
  Object.keys(SUPPORT_TABLE).filter(
    (harness) =>
      SUPPORT_LEVELS.indexOf(SUPPORT_TABLE[harness][stage].level) >=
      SUPPORT_LEVELS.indexOf("tried"),
  );

/**
 * The harnesses the engine runs each Stage on, where the Stage runs only some. The security audit's
 * are the Support Level table's: those at `tried` or above. The Stage's own
 * refusal (`harness:<name>`, pipelines.mjs, security/audit.mjs, review/brief.mjs) reads these same
 * lists, so start-up and the Stage cannot disagree. Plan and build name none: no list narrows them.
 */
export const STAGE_WIRED_HARNESSES = Object.freeze({
  review: Object.freeze(["claude-code", "codex", "gemini", "antigravity"]),
  security: Object.freeze(provenFor("security-audit")),
});

/**
 * What would stop a Stage at start-up, found before the first Claim (#681) so it is named then,
 * not when the Stage is reached: a known harness the Stage does not run (`kind: "harness"`),
 * or a wired one whose model key the engine does not hold (`kind: "credential"`). A harness the
 * Stage refuses as a typo (not a known name) is not judged here, nor is one with no entry in the
 * credential table (opencode, a custom harness) on a Stage with no list: the Stage refuses those
 * itself. Reads names only, never a value.
 * @param {Record<string, string | undefined>} env  the Stages' environment: the model keys and the harness settings
 * @returns {{ kind: "harness" | "credential", stage: string, harness: string, variable: string | null, vars?: string[], refusal: string }[]}
 */
export function stageStartupGaps(env) {
  const gaps = [];
  for (const stage of Object.keys(STAGE_HARNESS_VARS)) {
    const { harness, variable } = resolveStageHarness(env, stage);
    const wired = STAGE_WIRED_HARNESSES[stage];
    if (wired) {
      const refusal = harnessRefusal(harness, wired);
      if (refusal) {
        gaps.push({ kind: "harness", stage, harness, variable, wired, refusal });
        continue;
      }
      if (!wired.includes(harness)) continue;
    }
    const refusal = credentialRefusal(env, harness);
    if (refusal) {
      gaps.push({
        kind: "credential",
        stage,
        harness,
        variable,
        vars: CREDENTIALS[harness].vars,
        refusal,
      });
    }
  }
  return gaps;
}

/** The refusal line for `stageStartupGaps`: Stage, harness, where it came from, what to do. */
export function describeStageGaps(gaps) {
  const lines = gaps.map(({ kind, stage, harness, variable, vars, wired }) => {
    const from = variable ? `${variable} is ${harness}` : `${harness} is its default`;
    if (kind === "harness") {
      const why =
        stage === "security"
          ? "which is not at Support Level tried or above for the security audit"
          : "which it is not wired for";
      return (
        `the ${stage} Stage runs on ${harness} (${from}), ${why}: ` +
        `it runs ${wired.join(", ")}. Set ${variable ?? STAGE_HARNESS_VARS[stage][0]} to one of them`
      );
    }
    return (
      `the ${stage} Stage runs on ${harness} (${from}) and none of ${vars.join(", ")} is set: ` +
      "set a key in the engine's environment (a key or an op:// reference), or change the harness variable to one whose key is set"
    );
  });
  return `${lines.join("; ")}.`;
}

export const RECORDS_SINK_VAR = "AGENT_KIT_RECORDS_SINK";
export const RECORDS_TOKEN_VAR = "AGENT_KIT_RECORDS_TOKEN";
export const S3_KEY_ID_VAR = "ORCHESTRATE_S3_ACCESS_KEY_ID";
export const S3_SECRET_VAR = "ORCHESTRATE_S3_SECRET_ACCESS_KEY";
const RAW_VARS = Object.freeze({
  endpoint: "AGENT_KIT_RAW_SINK_ENDPOINT",
  bucket: "AGENT_KIT_RAW_SINK_BUCKET",
  region: "AGENT_KIT_RAW_SINK_REGION",
});

/**
 * The Sinks' settings and credentials (#523), read once into memory, from the environment
 * only (a literal or an `op://` reference), and never written, logged or passed to a child.
 *
 *   records  `AGENT_KIT_RECORDS_SINK` (owner/name of a private repository) and
 *            `AGENT_KIT_RECORDS_TOKEN`: both, or the engine keeps no Run Record (`notice`).
 *   raw      `AGENT_KIT_RAW_SINK_ENDPOINT`, `_BUCKET`, `_REGION` and the S3 key pair
 *            `ORCHESTRATE_S3_ACCESS_KEY_ID` / `ORCHESTRATE_S3_SECRET_ACCESS_KEY`: read only
 *            with `--upload-raw`, which needs all five (`refused` names what is missing).
 *
 * @returns {{ records: {repo: string, token: string} | null, raw: object | null, notice?: string, refused?: string }}
 */
export function readSinks({ env, runner, uploadRaw }) {
  const out = { records: null, raw: null };
  const get = (name) => {
    const value = env[name];
    if (value === undefined || value === "") return { missing: true };
    const got = resolve(name, value, runner);
    return got.refused ? { refused: got.refused } : { value: got.value };
  };
  const repo = String(env[RECORDS_SINK_VAR] ?? "");
  const token = get(RECORDS_TOKEN_VAR);
  if (token.refused) return { ...out, refused: token.refused };
  if (repo && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) && !token.missing)
    out.records = { repo, token: token.value };
  else
    out.notice = `no Run Record will be kept: ${
      repo === ""
        ? `${RECORDS_SINK_VAR} is not set`
        : token.missing
          ? `${RECORDS_TOKEN_VAR} is not set`
          : `${RECORDS_SINK_VAR} is not owner/name`
    }`;
  if (!uploadRaw) return out;
  const raw = {};
  const missing = [];
  for (const [key, name] of Object.entries(RAW_VARS)) {
    if (env[name] === undefined || env[name] === "") missing.push(name);
    else raw[key] = String(env[name]);
  }
  for (const [key, name] of [
    ["accessKeyId", S3_KEY_ID_VAR],
    ["secretAccessKey", S3_SECRET_VAR],
  ]) {
    const got = get(name);
    if (got.refused) return { ...out, refused: got.refused };
    if (got.missing) missing.push(name);
    else raw[key] = got.value;
  }
  if (missing.length)
    return {
      ...out,
      refused: `--upload-raw needs ${missing.join(", ")} (a value or an op:// reference)`,
    };
  let url;
  try {
    url = new URL(raw.endpoint);
  } catch {
    return { ...out, refused: `${RAW_VARS.endpoint} is not a URL` };
  }
  const plainHost = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (
    !(url.protocol === "https:" || (url.protocol === "http:" && plainHost)) ||
    url.username ||
    url.password ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.search
  )
    return {
      ...out,
      refused: `${RAW_VARS.endpoint} is an https URL with no path, query or password`,
    };
  if (!/^[a-z0-9][a-z0-9.-]{1,62}$/.test(raw.bucket))
    return { ...out, refused: `${RAW_VARS.bucket} is not a bucket name` };
  if (!/^[a-z0-9-]+$/.test(raw.region))
    return { ...out, refused: `${RAW_VARS.region} is not a region` };
  return { ...out, raw };
}
