// A Custom harness (ADR 0027): a Consumer's data-only file,
// `.agent-kit/harnesses/<name>.json`, selected as `custom:<name>`. Here are its
// check against the schema, its read from the trusted commit (never the
// checkout under review), and the adapter, facts and text built from it. It
// holds no command and names no host: it installs one npm package at an exact
// version, and its sandbox reaches the model proxy alone, through one of the
// three provider profiles.
//
// The file is the launch plan with four slots: `{model}`, `{effort}`,
// `{brief}` (the brief's path) and `{proxy_url}`. Each is replaced once, in the
// file's own text; a value is never searched for slots. In `argv`, a word (or a
// list of words) holding a slot with no value is left out whole, and so is an
// `env` entry; in a config file's text the slot becomes empty.

import { readFileSync } from "node:fs";
import { registerCustom } from "./custom/registry.mjs";
import { problems as schemaProblems } from "./custom/schema.mjs";

/** The repository folder the files sit in. */
export const CUSTOM_DIR = ".agent-kit/harnesses";

/** The schema's path in a kit tag, beside harnesses.json. */
export const SCHEMA_PATH = "cli/custom-harness.schema.json";

/** The largest file the kit reads. */
export const MAX_BYTES = 64 * 1024;

const NAME = /^custom:([A-Za-z0-9][A-Za-z0-9._-]*)$/;

/** The path `custom:<name>` is read from. */
export function customPath(harness) {
  const name = NAME.exec(harness)?.[1];
  if (name === undefined) throw new Error(`not a Custom harness: ${JSON.stringify(harness)}`);
  return `${CUSTOM_DIR}/${name}.json`;
}

/** The credential each provider profile takes. */
export const PROFILES = Object.freeze({
  anthropic: Object.freeze({
    displayName: "Anthropic",
    secret: "anthropic_api_key",
    env: "ANTHROPIC_API_KEY",
    whereToGet:
      "Create an API key in a dedicated Anthropic Console workspace with its own spend limit: https://console.anthropic.com/settings/keys.",
  }),
  openai: Object.freeze({
    displayName: "OpenAI",
    secret: "openai_api_key",
    env: "OPENAI_API_KEY",
    whereToGet:
      "Create an API key in the OpenAI platform, in a project with its own budget: https://platform.openai.com/api-keys.",
  }),
  "gemini-api": Object.freeze({
    displayName: "Gemini",
    secret: "gemini_api_key",
    env: "GEMINI_API_KEY",
    whereToGet:
      "Create an API key in Google AI Studio, in a project with its own budget: https://aistudio.google.com/apikey.",
  }),
});

const PLACEHOLDER = "agent-kit-deep-scan-placeholder";

/** The schema this version ships. */
export const readSchema = () =>
  JSON.parse(readFileSync(new URL("../../custom-harness.schema.json", import.meta.url), "utf8"));

/**
 * The file `text` holds, or why it is not a Custom harness file.
 * @param {string} text
 * @param {{ schema?: object }} [opts]  doctor passes the pinned tag's schema.
 * @returns {{ file: object } | { problems: string[] }}
 */
export function parseCustomHarness(text, { schema = readSchema() } = {}) {
  let file;
  try {
    file = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return { problems: ["the file: it is not JSON"] };
  }
  const found = schemaProblems(schema, file);
  if (found.length) return { problems: found };
  const { stdin, argv, files = [], env = {} } = file.launch;
  const words = [argv.flat(), files.map((f) => f.text), Object.values(env)].flat();
  if (stdin !== "{brief}" && !words.some((word) => word.includes("{brief}"))) {
    return {
      problems: [
        'launch: the harness never takes the brief: set stdin to "{brief}", or put {brief} in argv, a file or a variable',
      ],
    };
  }
  return { file };
}

const SLOT = /(?<!\$)\{(model|effort|brief|proxy_url)\}/g;

/** `word` with its slots filled, or null when one of them has no value. */
function filled(word, values) {
  let missing = false;
  const text = word.replace(SLOT, (_, slot) => {
    if (values[slot] === undefined) missing = true;
    return values[slot] ?? "";
  });
  return missing ? null : text;
}

/**
 * The Harness adapter of a Custom harness file: it takes a Stage request, as
 * the Claude Code adapter describes it, and returns the nine-part launch plan.
 * `maxTurns` is ignored, since no slot carries it, and the only
 * `credentialKind` is `api-key`.
 * @param {string} harness  `custom:<name>`
 * @param {object} file  one `parseCustomHarness` accepted
 */
export function customAdapter(harness, file) {
  const { profile, version } = file;
  const { secret, env: variable } = PROFILES[profile];
  const displayName = file.display_name ?? harness;
  return function custom({
    model = file.default_model,
    effort,
    credentialKind = "api-key",
    proxyUrl,
    briefPath,
    kitDir = "/agent-kit",
    callerKey,
  } = {}) {
    if (credentialKind !== "api-key") {
      throw new Error(`${displayName} has no credential kind ${JSON.stringify(credentialKind)}`);
    }
    const placeholder = callerKey ?? PLACEHOLDER;
    const values = {
      model,
      effort: effort === "" ? undefined : effort,
      brief: briefPath,
      proxy_url: proxyUrl,
    };
    const inText = (text) => text.replace(SLOT, (_, slot) => values[slot] ?? "");
    const argv = file.launch.argv.flatMap((item) => {
      const group = [item].flat().map((word) => filled(word, values));
      return group.includes(null) ? [] : group;
    });
    const own = Object.entries(file.launch.env ?? {}).flatMap(([name, word]) => {
      const value = filled(word, values);
      return value === null ? [] : [`${name}=${value}`];
    });
    return {
      identity: {
        name: harness,
        displayName,
        version,
        major: Number(version.split(".")[0]),
      },
      // The Launcher installs this on the sandbox image, at run time.
      installLayer: { npm: `${file.package}@${version}`, env: [], run: [] },
      modelRoute: { profile },
      credentials: {
        accepted: { "api-key": { secret, env: variable, placeholder } },
        scrub: [variable],
      },
      launch: {
        argv,
        stdin: file.launch.stdin && briefPath !== undefined ? { file: briefPath } : null,
        files: (file.launch.files ?? []).map(({ path, text }) => ({
          // The schema holds every file under /agent-kit/custom/.
          path: `${kitDir}${path.slice("/agent-kit".length)}`,
          text: inText(text),
        })),
        env: [
          `${variable}=${placeholder}`,
          ...own,
          ...(proxyUrl !== undefined ? [`AGENT_KIT_MODEL_PROXY_URL=${proxyUrl}`] : []),
        ],
        removeCheckoutConfig: true,
      },
      checkoutConfig: [...file.checkout_config],
      instructionFiles: [...file.instruction_files],
      stops: { turnCap: null },
      transcript: { path: `${kitDir}/logs/agent.log` },
    };
  };
}

/**
 * The file's facts, in the shape `harnesses.json` gives a built-in harness.
 * `custom` marks the Support Levels as the Consumer's attestation: a Stage the
 * file names none for is at `documented`.
 * @param {string} harness
 * @param {object} file
 * @param {readonly string[]} stages
 */
export function customFacts(harness, file, stages) {
  const { secret, whereToGet } = PROFILES[file.profile];
  const effortValues = file.effort_values ?? [];
  return {
    displayName: file.display_name ?? harness,
    secrets: [{ name: secret, whereToGet }],
    effortValues,
    noEffort: effortValues.length === 0,
    defaultModel: file.default_model,
    custom: true,
    supportLevels: Object.fromEntries(
      stages.map((stage) => [
        stage,
        file.support_levels?.[stage] ?? { level: "documented", run: null },
      ]),
    ),
  };
}

/** What a run says of a Custom harness (deep-scan/harness-text.mjs's shape). */
function customText(file) {
  const { displayName } = PROFILES[file.profile];
  return Object.freeze({
    webOff:
      "the harness's own web tools are whatever its file's launch leaves; the sandbox reaches the model proxy alone",
    agentStep: () =>
      "a Custom harness, a placeholder key, the checkout config its file lists removed",
    turnLimit: false,
    needsKey: `deep-scan on a Custom harness with the ${file.profile} profile needs the ${displayName} API key`,
    keyRefused: `Check that the ${displayName} API key is current and its account is active`,
    ...(file.profile === "gemini-api"
      ? { refusedAs: "401, 403 or, for a key it does not know, 400" }
      : {}),
  });
}

/**
 * The blob at `path` in `commit`, or null when the commit has no such path.
 * Throws, in words fit for a refusal, for anything but a plain, small file.
 */
function blobAt({ runner, root, commit, path }) {
  const git = (...args) => {
    const r = runner("git", ["-C", root, ...args]);
    if (r.status !== 0) throw new Error(`git could not read ${path}`);
    return r.stdout;
  };
  const listed = git("ls-tree", "--full-tree", "-z", commit, "--", path);
  const entry = listed.split("\0").find((e) => e.endsWith(`\t${path}`));
  if (entry === undefined) return null;
  const [mode, type, oid] = entry.slice(0, entry.indexOf("\t")).split(" ");
  if (type !== "blob" || mode === "120000") throw new Error(`${path} is not a plain file`);
  if (Number(git("cat-file", "-s", oid).trim()) > MAX_BYTES) {
    throw new Error(`${path} is larger than ${MAX_BYTES / 1024} KiB`);
  }
  return git("cat-file", "blob", oid);
}

/**
 * Read `harness`'s file as `commit` has it, check it, and register its
 * adapter, facts and text under the name.
 * @param {{
 *   harness: string,
 *   runner: import("../exec.mjs").Runner,
 *   root: string,
 *   commit: string,
 *   at: string,
 *   stages: readonly string[],
 * }} opts  `at` is what the refusals call the commit.
 * @returns {{ file: object, text: string } | { refused: string[] }}
 */
export function loadCustomFile({ harness, runner, root, commit, at, stages }) {
  const path = customPath(harness);
  let text;
  try {
    text = blobAt({ runner, root, commit, path });
  } catch (e) {
    return { refused: [`Cannot read ${harness} at ${at}: ${e.message}.`] };
  }
  if (text === null) {
    return {
      refused: [
        `${path} is not in ${at}, the trusted commit ${harness} is read from: a file in the checkout alone is never read. Commit it there (and push it), then run again.`,
      ],
    };
  }
  const used = useCustomText({ harness, text, stages });
  if ("problems" in used) {
    return { refused: [`${path} at ${at} is invalid:`, ...used.problems.map((p) => `  - ${p}`)] };
  }
  return { file: used.file, text };
}

/**
 * Check `text` and register what it builds under `harness`'s name.
 * @param {{ harness: string, text: string, stages: readonly string[] }} opts
 * @returns {{ file: object } | { problems: string[] }}
 */
export function useCustomText({ harness, text, stages }) {
  const parsed = parseCustomHarness(text);
  if ("problems" in parsed) return parsed;
  const { file } = parsed;
  registerCustom(harness, {
    adapter: customAdapter(harness, file),
    facts: customFacts(harness, file, stages),
    text: customText(file),
  });
  return { file };
}
