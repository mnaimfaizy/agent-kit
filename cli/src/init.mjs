// `agent-kit init --tag vX`: adopt Agent-kit in a Consumer from one tag. It
// copies the Kit-owned paths, writes a Caller per chosen flow from the tag's
// examples/ with its placeholders filled in, writes the Threat pack skeleton
// and (if there is none) .github/dependabot.yml, then prints the GitHub-side
// steps as `gh` commands for the Consumer to run. It writes only local files.
// The steps for the chosen harness come from the tag's cli/harnesses.json
// (ADR 0030); nothing about a harness is written into a Caller.
//
// Plan first, then write: every file is read and every refusal checked
// before anything on disk changes.

import { join } from "node:path";
import { DEFAULT_KIT_REPO } from "./callers.mjs";
import { command } from "./checks/result.mjs";
import { RENAMED_VARIABLES } from "./checks/secrets-and-variables.mjs";
import { fileAndPinChecks, printFileAndPinChecks } from "./doctor.mjs";
import { firstLine } from "./exec.mjs";
import { openKitTag, PreManifestTagError, serverFromEnv } from "./kit-tag.mjs";
import { localTreeHashes } from "./local-tree.mjs";
import {
  applyPlan,
  checkDeletable,
  checkLocalPath,
  kitFileWrites,
  listed,
  lstatOrNull,
  planLinks,
  printLinkPlan,
  Refusal,
  reportRefusal,
  stageFileModes,
  uncommittedChanges,
} from "./local-writes.mjs";
import { runFactoryInit } from "./factory/init/index.mjs";
import { fillInLine, keptLine } from "./factory/security/threat-pack.mjs";
import { caseCollisions, checkSafePath, fileDirConflicts } from "./safe-paths.mjs";
import { defaultSkillsFor, parseSkillsFor } from "./skill-links.mjs";
import { CLI_VERSION, isReleaseTag } from "./tags.mjs";
import {
  COMMENT_AUDIT_CONFIGS,
  COMMENT_AUDIT_STARTER,
  DEFAULT_THREAT_PACK_DIR,
  FLOWS,
  renderCaller,
  TemplateError,
  THREAT_PACK_FILES,
} from "./templates.mjs";

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:\[bot\])?$/;
const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/;
const PRESET = /^[a-z0-9][a-z0-9-]*$/;
// Tab and newline are allowed in --verify; every other control character is not.
// eslint-disable-next-line no-control-regex
const VERIFY_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/;
const DEPENDABOT_FILES = [".github/dependabot.yml", ".github/dependabot.yaml"];

export const DEPENDABOT_BLOCK = `version: 2
updates:
  - package-ecosystem: github-actions
    directory: "/"
    schedule:
      interval: weekly
    ignore:
      - dependency-name: "*"
        versions:
          - "*-alpha.*"
          - "*-beta.*"
          - "*-rc.*"
`;

const LABELS = [
  ["agent:plan", "1D76DB", "Agent-kit: plan this issue"],
  ["agent:implement", "0E8A16", "Agent-kit: implement the Verified plan"],
  ["agent:review", "5319E7", "Agent-kit: review this PR"],
];
const RESPONSE_LABEL = [
  "agent:address-review",
  "FBCA04",
  "Agent-kit: answer the review on this PR",
];

const RESOLVE_LABEL = [
  "agent:resolve-conflicts",
  "D93F0B",
  "Agent-kit: resolve merge conflicts on this PR",
];

const DEFAULT_HARNESS = "claude-code";
const HARNESS_NAME = /^[a-z][a-z0-9-]*$/;
const SECRET_INPUT = /^[a-z][a-z0-9_]*$/;
const HARNESS_FILE = "cli/harnesses.json";
/** The first tag that ships `cli/harnesses.json`: older ones run claude-code alone. */
const FIRST_HARNESS_TAG = "v1.0.0-beta.14"; // release:history
/** The page that describes the Custom harness file. */
const CUSTOM_DOCS_URL = `https://github.com/${DEFAULT_KIT_REPO}/blob/v${CLI_VERSION}/docs/adr/0027-a-harness-adapter-returns-a-launch-plan-as-data.md`;

/** The Stages each flow runs, and how a reason names each one. */
const FLOW_STAGES = {
  pipeline: ["plan", "implement", "review"],
  audit: ["security-audit"],
  "review-response": ["review-response"],
  resolve: ["resolve"],
};
const STAGE_NAMES = {
  plan: "plan",
  implement: "implement",
  review: "review",
  "security-audit": "static security audit",
  "review-response": "Review response",
  resolve: "conflict resolution",
};
/** The Stages that need a pair at `tried` or above (ADR 0028). */
const SECURITY_STAGES = new Set(["security-audit"]);
const LEVELS = ["documented", "tried", "verified"];

/** The `init` answers, as flags name them, with what each one asks. */
export const QUESTIONS = [
  { key: "tag", flag: "--tag <vX>", ask: "Agent-kit tag to adopt (for example v1.0.0)" },
  {
    key: "flows",
    flag: "--flows pipeline,audit,review-response,resolve",
    ask: "Flows to set up (pipeline, audit, review-response, resolve)",
  },
  {
    key: "actors",
    flag: "--actors <login,...>",
    ask: "Allowlist: GitHub logins allowed to trigger runs",
  },
  { key: "defaultBranch", flag: "--default-branch <name>", ask: "Default branch" },
  {
    key: "verify",
    flag: "--verify <commands>",
    ask: "verify_commands (lint/tests/typecheck; use \\n between commands)",
    only: ["pipeline", "review-response", "resolve"],
  },
  {
    key: "preset",
    flag: "--preset <name|none>",
    ask: "setup_commands preset (python, node, mixed, or none)",
    only: ["pipeline", "review-response", "resolve"],
  },
  {
    key: "threatPackDir",
    flag: "--threat-pack-dir <dir>",
    ask: "Folder for the Threat pack",
    only: ["audit"],
  },
  { key: "harness", flag: "--harness <name>", ask: "Harness for every Stage" },
];

/** Answers with a default: asked about only on a terminal, never required. */
const DEFAULTS = {
  preset: "none",
  threatPackDir: DEFAULT_THREAT_PACK_DIR,
  harness: DEFAULT_HARNESS,
};

const split = (s) =>
  String(s)
    .split(/[\s,]+/)
    .filter(Boolean);

/**
 * Check and normalise one answer. Returns { value } or { error }.
 */
export function parseAnswer(key, raw, { prompted = false } = {}) {
  const s = String(raw ?? "");
  switch (key) {
    case "tag":
      return isReleaseTag(s)
        ? { value: s }
        : {
            error: `--tag must be a Release-line tag (vX.Y.Z or vX.Y.Z-stage.N), got ${JSON.stringify(s)}`,
          };
    case "flows": {
      const flows = [...new Set(split(s))];
      const bad = flows.filter((f) => !(f in FLOWS));
      if (flows.length === 0 || bad.length) {
        return {
          error: `--flows takes pipeline, audit, review-response and/or resolve, got ${JSON.stringify(s)}`,
        };
      }
      return { value: Object.keys(FLOWS).filter((f) => flows.includes(f)) };
    }
    case "actors": {
      const actors = [...new Set(split(s))];
      const bad = actors.filter((a) => !LOGIN.test(a));
      if (actors.length === 0 || bad.length) {
        return { error: `--actors takes GitHub logins, got ${JSON.stringify(bad[0] ?? s)}` };
      }
      return { value: actors };
    }
    case "defaultBranch":
      return BRANCH.test(s) && !s.includes("..") && !/\.lock(?:\/|$)/.test(s) && !s.endsWith(".")
        ? { value: s }
        : { error: `--default-branch is not a branch name this CLI accepts: ${JSON.stringify(s)}` };
    case "verify": {
      // A prompt takes one line, so there \n separates commands; a flag keeps it.
      let v = s.replace(/\r\n?/g, "\n");
      if (prompted) v = v.replace(/\\n/g, "\n");
      v = v.replace(/^\n+|\s+$/g, "");
      if (!v.trim()) return { error: "--verify must not be empty" };
      if (VERIFY_CONTROL.test(v)) return { error: "--verify contains a control character" };
      if (v.includes("${{")) {
        return {
          error:
            "--verify must not contain ${{ }}: GitHub would expand it into the script. " +
            "Read values from environment variables instead.",
        };
      }
      return { value: v };
    }
    case "preset":
      if (s === "none") return { value: null };
      return PRESET.test(s)
        ? { value: s }
        : { error: `--preset takes a preset name or none, got ${JSON.stringify(s)}` };
    case "threatPackDir": {
      const dir = s.replace(/\/+$/, "");
      try {
        checkSafePath(dir, "--threat-pack-dir");
      } catch (err) {
        return { error: err.message };
      }
      const lower = dir.toLowerCase();
      if (lower === ".github/workflows" || lower.startsWith(".github/workflows/")) {
        return { error: "--threat-pack-dir must not be inside .github/workflows" };
      }
      return { value: dir };
    }
    case "harness":
      // Which names exist is the tag's to say, so planInit checks that.
      if (s.startsWith("custom:")) {
        return {
          error:
            "--harness takes a built-in harness. A Custom harness is a file you write " +
            `deliberately, so init does not set one up: see ${CUSTOM_DOCS_URL}`,
        };
      }
      return HARNESS_NAME.test(s)
        ? { value: s }
        : { error: `--harness takes a harness name, got ${JSON.stringify(s)}` };
    default:
      throw new Error(`unknown answer ${key}`);
  }
}

/**
 * Gather every answer from flags, then (on a terminal, without --yes) by
 * asking. Returns { answers } or { missing: [flags] } or { error }.
 *
 * @param {{ flags: Record<string, string | undefined>, prompt: ((q: string) => Promise<string>) | null, yes: boolean, defaultBranch: string }} opts
 */
export async function collectAnswers({ flags, prompt, yes, defaultBranch }) {
  const interactive = Boolean(prompt) && !yes;
  const answers = {};
  const missing = [];
  for (const q of QUESTIONS) {
    if (q.only && answers.flows && !q.only.some((f) => answers.flows.includes(f))) continue;
    let raw = flags[q.key];
    let prompted = false;
    const fallback = q.key === "defaultBranch" ? defaultBranch : DEFAULTS[q.key];
    if (raw === undefined && interactive) {
      const hint = fallback !== undefined ? ` [${fallback}]` : "";
      raw = (await prompt(`${q.ask}${hint}: `)) || fallback;
      prompted = true;
    }
    if (raw === undefined) raw = fallback;
    if (raw === undefined || raw === "") {
      // Asked on a terminal and left empty: say so now, rather than asking on
      // (later questions depend on this one) or claiming there is no terminal.
      if (prompted) return { error: `${q.ask} is required (${q.flag}).` };
      missing.push(q.flag);
      continue;
    }
    const parsed = parseAnswer(q.key, raw, { prompted });
    if (parsed.error) return { error: parsed.error };
    answers[q.key] = parsed.value;
  }
  if (missing.length) return { missing };
  return { answers };
}

/**
 * The default branch to suggest: origin's HEAD, else main. Never the current
 * branch, which is often the adoption branch itself.
 */
export function detectDefaultBranch(runner, cwd) {
  const r = runner("git", [
    "-C",
    cwd,
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  const name = r.status === 0 ? r.stdout.trim().replace(/^origin\//, "") : "";
  return name && parseAnswer("defaultBranch", name).value ? name : "main";
}

/** Text from the tag that will be inlined into YAML or written as a file. */
function tagText(snap, path) {
  const text = snap.readFile(path);
  if (text === null) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\r\ufffd\u0085\u2028\u2029]|[\u0000-\u0008\u000b-\u001f]/.test(text)) {
    throw new Refusal(`${path} at ${snap.tag} is not plain UTF-8 text with LF line endings.`);
  }
  return text;
}

/**
 * A preset's Caller inputs (ADRs 0029 and 0047): its script as
 * `setup_commands`, and the `sandbox_image`, `setup_registries` and, where it
 * names any, `setup_paths` its header names, which are taken out of the
 * script. An older tag's preset names no image or registries: null.
 * @returns {{ script: string, sandbox: { image: string, registries: string[], paths: string[] } | null }}
 */
function presetParts(text) {
  const named = (input) => new RegExp(`^# ${input}:(.*)\n`, "m");
  const image = named("sandbox_image").exec(text);
  const registries = named("setup_registries").exec(text);
  if (!image || !registries) return { script: text, sandbox: null };
  const paths = named("setup_paths").exec(text);
  return {
    script: text
      .replace(named("sandbox_image"), "")
      .replace(named("setup_registries"), "")
      .replace(named("setup_paths"), ""),
    sandbox: {
      image: image[1].trim(),
      registries: registries[1].split(/\s+/).filter(Boolean),
      paths: paths ? paths[1].split(/\s+/).filter(Boolean) : [],
    },
  };
}

/**
 * The Caller with the preset's `sandbox_image`, `setup_registries` and any
 * `setup_paths` before its `setup_commands`: the implement Stage's Caller and
 * the Review response's both take them.
 */
function withSandbox(text, sandbox, { preset, tag }) {
  const { image, registries, paths } = sandbox;
  // The values go into YAML as written, so their shape is checked.
  const plain = /^[A-Za-z0-9._/:@-]*$/;
  if (![image, ...registries].every((value) => plain.test(value))) {
    throw new Refusal(
      `examples/setup-presets/${preset}.sh at ${tag} names a sandbox_image or setup_registries that cannot be written into the Caller.`,
    );
  }
  if (!paths.every((path) => /^(\/[A-Za-z0-9._@+-]+)+$/.test(path))) {
    throw new Refusal(
      `examples/setup-presets/${preset}.sh at ${tag} names setup_paths that cannot be written into the Caller.`,
    );
  }
  return text.replace(/^( *)setup_commands: \|$/m, (line, indent) =>
    [
      `${indent}sandbox_image: "${image}"`,
      ...(registries.length
        ? [`${indent}setup_registries: |`, ...registries.map((host) => `${indent}  ${host}`)]
        : [`${indent}setup_registries: ""`]),
      ...(paths.length
        ? [`${indent}setup_paths: |`, ...paths.map((path) => `${indent}  ${path}`)]
        : []),
      line,
    ].join("\n"),
  );
}

function presetText(snap, name) {
  const path = `examples/setup-presets/${name}.sh`;
  const text = tagText(snap, path);
  if (text === null) {
    let known = [];
    try {
      known = snap
        .listFiles("examples/setup-presets/")
        .map((f) => f.path.replace(/^.*\//, "").replace(/\.sh$/, ""));
    } catch {
      // No list to offer; the refusal still names the preset.
    }
    throw new Refusal(
      `${snap.tag} has no setup preset ${JSON.stringify(name)}` +
        (known.length ? `; it has: ${known.join(", ")}, or none.` : "."),
    );
  }
  // The same rules scripts/setup-presets-contract.test.py holds presets to.
  // A first line that starts with a space would change the block's indentation.
  if (text.includes("${{") || text.includes("<<") || /^[ \t]/.test(text)) {
    throw new Refusal(`${path} at ${snap.tag} cannot be inlined into setup_commands safely.`);
  }
  return text;
}

/** Files that say which packages a folder needs, for the installers a Consumer may use. */
const DEPENDENCY_FILES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "requirements.txt",
  "uv.lock",
  "poetry.lock",
  "pdm.lock",
  "Pipfile.lock",
];
/** The flows whose Caller takes `setup_commands`. */
const SETUP_FLOWS = ["pipeline", "review-response", "resolve"];

/**
 * The committed dependency files that `script`, the `setup_commands` init
 * writes (null for none), does not install. A preset reads the repository's
 * top folder only and skips a file that is not there, so setup succeeds and
 * `verify_commands` fails later, after the agent's run is paid for.
 */
function uninstalledDependencies({ runner, root, script }) {
  const r = runner("git", [
    "-C",
    root,
    // Quoted, a path with a control character prints as one plain line.
    "-c",
    "core.quotePath=true",
    "ls-files",
    "--",
    ...DEPENDENCY_FILES.map((name) => `:(glob)**/${name}`),
  ]);
  if (r.status !== 0) return [];
  return r.stdout
    .split("\n")
    .filter((path) => path && !(DEPENDENCY_FILES.includes(path) && script?.includes(path)));
}

/** A line of text that prints as one line, as it is. */
const isLine = (v) => typeof v === "string" && v !== "" && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(v);

/** Whether init can go by a harness's entry, and print its text as it is. */
const readable = (h) =>
  isLine(h?.displayName) &&
  // It starts a printed line, which must not look like a `$` command.
  /^[\p{L}\p{N}]/u.test(h.displayName) &&
  Array.isArray(h.secrets) &&
  h.secrets.length > 0 &&
  h.secrets.every(
    (x) => typeof x?.name === "string" && SECRET_INPUT.test(x.name) && isLine(x.whereToGet),
  ) &&
  typeof h.supportLevels === "object" &&
  h.supportLevels !== null;

/**
 * The harnesses in the tag's `cli/harnesses.json`, or null for a tag from
 * before it. The tag's file, never the installed CLI's adapters; its shape
 * only grows, so fields this CLI does not know are ignored.
 */
function tagHarnesses(snap) {
  const text = tagText(snap, HARNESS_FILE);
  if (text === null) return null;
  let harnesses;
  try {
    harnesses = JSON.parse(text)?.harnesses;
  } catch {
    // Refused below, with every other shape this CLI cannot read.
  }
  if (
    !harnesses ||
    !Object.hasOwn(harnesses, DEFAULT_HARNESS) ||
    !Object.keys(harnesses).every((name) => HARNESS_NAME.test(name))
  ) {
    throw unreadableHarnesses(snap);
  }
  return harnesses;
}

const unreadableHarnesses = (snap) =>
  new Refusal(`${HARNESS_FILE} at ${snap.tag} is not a harness list this CLI can read.`);

/**
 * Why `stage` cannot run on `harness` at `tag`, as sentences, or null if it
 * can. `fallback` is the default harness, which the Stage would stay on.
 */
function cannotRun(harness, fallback, stage, tag) {
  const { level, wired } = harness.supportLevels[stage] ?? {};
  const name = harness.displayName;
  if (!LEVELS.includes(level)) {
    return `${name} has no Support Level for it at ${tag}, so it cannot run there.`;
  }
  // A tag whose file does not say is judged by the Support Level alone.
  if (wired !== undefined && wired !== true) return `${tag} does not run it on ${name} yet.`;
  if (level !== "documented" || !SECURITY_STAGES.has(stage)) return null;
  const why = `${name} is at Support Level documented on it, and a security Stage needs tried.`;
  // The default harness may sit below the same bar; do not imply it meets it.
  return fallback.supportLevels[stage]?.level === "documented"
    ? `${why} ${fallback.displayName} is documented on it too, and runs it as the default harness.`
    : why;
}

/**
 * What the chosen harness means for the chosen flows: the Stages kept on
 * claude-code, and the harnesses a Stage then runs on. Null for a tag with no
 * `cli/harnesses.json`, which takes claude-code only.
 */
function planHarness(snap, { harness: chosen = DEFAULT_HARNESS, flows }) {
  const harnesses = tagHarnesses(snap);
  if (harnesses === null) {
    if (chosen === DEFAULT_HARNESS) return null;
    throw new Refusal(
      `${snap.tag} has no ${HARNESS_FILE}: it predates harness choice, so init accepts only ` +
        `${DEFAULT_HARNESS} with it. Harness choice starts with ${FIRST_HARNESS_TAG}.`,
    );
  }
  if (!Object.hasOwn(harnesses, chosen)) {
    throw new Refusal(
      `${snap.tag} has no harness ${JSON.stringify(chosen)}; it has: ` +
        `${Object.keys(harnesses).join(", ")}.`,
    );
  }
  const fallback = harnesses[DEFAULT_HARNESS];
  if (![harnesses[chosen], fallback].every(readable)) throw unreadableHarnesses(snap);
  const stages = flows.flatMap((flow) => FLOW_STAGES[flow]);
  const pins =
    chosen === DEFAULT_HARNESS
      ? []
      : stages.flatMap((stage) => {
          const why = cannotRun(harnesses[chosen], fallback, stage, snap.tag);
          if (!why) return [];
          return [
            { stage, reason: `${STAGE_NAMES[stage]} stays on ${fallback.displayName}: ${why}` },
          ];
        });
  const used = [
    ...(pins.length < stages.length ? [chosen] : []),
    ...(pins.length ? [DEFAULT_HARNESS] : []),
  ];
  return { chosen, pins, used: used.map((name) => harnesses[name]) };
}

/**
 * The secrets of a harness a new Consumer's run reads. A harness's secrets are
 * alternatives, but where each names a `provider` (opencode's), a run reads
 * only the one its model's `provider/model` names, and no model variable is
 * set yet: the default model's.
 */
function readBy({ secrets, defaultModel }) {
  const provider = isLine(defaultModel) ? /^([^/]+)\/./.exec(defaultModel)?.[1] : undefined;
  const matched = secrets.filter((s) => provider !== undefined && s.provider === provider);
  return matched.length ? { secrets: matched, model: defaultModel } : { secrets };
}

/**
 * The Secrets step's lines for one harness: its preferred credential and the
 * alternatives, each under the repository secret the written Callers pass.
 * Where the model picks the credential, the default model's alone.
 */
function secretLines(harness, callers) {
  const { displayName } = harness;
  const { secrets, model } = readBy(harness);
  const passed = secrets.flatMap(({ name, whereToGet }) => {
    const read = new RegExp(`^\\s*${name}:\\s*\\$\\{\\{\\s*secrets\\.([A-Za-z_]\\w*)`, "m");
    const secret = read.exec(callers)?.[1];
    return secret ? [{ secret, whereToGet }] : [];
  });
  // Callers that pass none of them: name each secret after its input.
  const offered = passed.length
    ? passed
    : secrets.map(({ name, whereToGet }) => ({ secret: name.toUpperCase(), whereToGet }));
  const [preferred, ...others] = offered;
  return [
    { note: `${displayName}, ${preferred.secret}: ${preferred.whereToGet}` },
    command("gh", "secret", "set", preferred.secret),
    ...others.map((x) => ({ note: `  or set ${x.secret} instead: ${x.whereToGet}` })),
    ...(model === undefined
      ? []
      : [
          {
            note: `  Its default model is ${model}. For another provider's model, set AGENT_KIT_MODEL to it, as provider/model, and set that provider's secret instead.`,
          },
        ]),
  ];
}

/**
 * The Kit-owned paths `init` copies whole. One that already matches the tag
 * (an earlier init, adding a flow now) is left as it is; any other existing
 * one is an earlier adoption, replaced only with `force`. `skip` names
 * Kit-owned paths to leave out (the Orchestrate engine carries no bundle).
 * `skillsFor` picks the Harnesses whose own skill folder gets a link to each
 * Portable skill (ADR 0052); by default the Claude Code one and every
 * Harness whose folder the repository has.
 * @returns {{ conflicts: string[], deletes: string[], writes: object[], unchanged: string[], links: object[], unlinks: string[], skillsFor: string[] }}
 */
export function planKitOwned({ runner, root, snap, force, skip = [], skillsFor }) {
  const conflicts = [];
  const deletes = [];
  const owned = snap.kitOwnedPaths.filter((p) => !skip.includes(p));
  const exists = (rel) => lstatOrNull(join(root, rel)) !== null;
  const existing = owned.filter((p) => {
    checkLocalPath(root, p.replace(/\/$/, ""));
    return exists(p.replace(/\/$/, ""));
  });
  const local = existing.length
    ? localTreeHashes({ runner, cwd: root, paths: existing }).hashes
    : new Map();
  const unchanged = existing.filter((p) => {
    const hash = local.get(p);
    return hash !== null && hash !== undefined && hash === snap.treeHash(p);
  });
  for (const p of existing.filter((x) => !unchanged.includes(x))) {
    if (!force) conflicts.push(`${p} (Kit-owned path)`);
    else {
      const rel = p.replace(/\/$/, "");
      checkDeletable(root, rel);
      deletes.push(rel);
    }
  }
  const writes = kitFileWrites({ ...snap, kitOwnedPaths: owned }).filter(
    (w) => !unchanged.some((p) => w.path.startsWith(p)),
  );
  const picked = skillsFor ?? defaultSkillsFor({ root, harness: "claude-code" });
  const linkPlan = planLinks({ runner, root, skills: snap.skills ?? [], skillsFor: picked, force });
  conflicts.push(...linkPlan.conflicts);
  deletes.push(...linkPlan.deletes);
  return {
    conflicts,
    deletes,
    writes,
    unchanged,
    links: linkPlan.links,
    unlinks: linkPlan.unlinks,
    skillsFor: picked,
  };
}

/**
 * The comment audit's starter config, written only when the Consumer asks for
 * it: by the flag, or a yes to `ask`. A config that exists is theirs, so it is
 * kept even with --force.
 * @returns {Promise<{ write?: { path: string, bytes: Buffer }, note?: string }>}
 */
async function planCommentAuditStarter({ root, snap, wanted, ask }) {
  const present = COMMENT_AUDIT_CONFIGS.find((p) => lstatOrNull(join(root, p)) !== null);
  if (present) {
    return wanted ? { note: `${present} already exists, so init left it alone.` } : {};
  }
  const text = tagText(snap, COMMENT_AUDIT_STARTER);
  if (text === null) {
    return wanted
      ? { note: `${snap.tag} has no comment audit starter config, so none was written.` }
      : {};
  }
  const [path] = COMMENT_AUDIT_CONFIGS;
  const question = `Add a starter ${path} for the comment audit, with every rule off? [y/N] `;
  if (!wanted && !(ask && (await ask(question)))) return {};
  checkLocalPath(root, path);
  return { write: { path, bytes: Buffer.from(text, "utf8") } };
}

/**
 * Work out everything init would write and throw Refusal for anything that
 * stops it. Touches nothing on disk.
 */
export function planInit({ runner, root, snap, answers, force }) {
  const { tag } = snap;
  const conflicts = [];
  const deletes = [];
  const writes = [];
  const notes = [];
  const overwrites = [];
  const kept = [];
  const exists = (rel) => lstatOrNull(join(root, rel)) !== null;
  // A Caller or Threat pack file: refused while planning if something other
  // than a regular file is in the way, so the write cannot fail half-way.
  // Returns whether the file already exists.
  const fileTarget = (rel, what) => {
    checkLocalPath(root, rel);
    const st = lstatOrNull(join(root, rel));
    if (st && !st.isFile()) {
      throw new Refusal(`${rel} exists and is not a file, so init cannot write the ${what} there.`);
    }
    return Boolean(st);
  };

  const kitPlan = planKitOwned({
    runner,
    root,
    snap,
    force,
    skillsFor: answers.skillsFor ?? defaultSkillsFor({ root, harness: answers.harness }),
  });
  const { unchanged, links, unlinks, skillsFor } = kitPlan;
  conflicts.push(...kitPlan.conflicts);
  deletes.push(...kitPlan.deletes);
  writes.push(...kitPlan.writes);

  const dir = answers.threatPackDir ?? DEFAULT_THREAT_PACK_DIR;
  // Case-insensitive: on Windows and macOS `.Claude/skills/x` is `.claude/skills/x`.
  const lowerDir = `${dir.toLowerCase()}/`;
  // Only a folder inside a Kit-owned path is replaced by upgrade; a parent
  // such as .github is fine (.github/workflows is checked on its own).
  const kitOwned = snap.kitOwnedPaths.find((p) => lowerDir.startsWith(p.toLowerCase()));
  if (answers.flows.includes("audit") && kitOwned) {
    throw new Refusal(
      `--threat-pack-dir ${dir} overlaps the Kit-owned path ${kitOwned}, which upgrade replaces.`,
    );
  }

  const harness = planHarness(snap, answers);

  const preset = answers.preset ? presetParts(presetText(snap, answers.preset)) : null;
  const values = {
    actors: answers.actors,
    tag,
    defaultBranch: answers.defaultBranch,
    verify: answers.verify ?? "",
    preset: preset?.script ?? null,
    threatPackDir: dir,
  };
  for (const flow of answers.flows) {
    const { example, caller } = FLOWS[flow];
    const text = tagText(snap, example);
    if (text === null) throw new Refusal(`${tag} has no ${example}.`);
    let rendered;
    try {
      rendered = renderCaller(flow, text, values);
    } catch (err) {
      if (err instanceof TemplateError) throw new Refusal(err.message);
      throw err;
    }
    if (SETUP_FLOWS.includes(flow) && preset?.sandbox) {
      rendered = withSandbox(rendered, preset.sandbox, { preset: answers.preset, tag });
    }
    if (fileTarget(caller, "Caller")) {
      conflicts.push(`${caller} (Caller)`);
      overwrites.push(caller);
    }
    writes.push({ path: caller, bytes: Buffer.from(rendered, "utf8") });
  }

  const setupCallers = answers.flows
    .filter((flow) => SETUP_FLOWS.includes(flow))
    .map((flow) => FLOWS[flow].caller);
  const uninstalled = setupCallers.length
    ? uninstalledDependencies({ runner, root, script: values.preset })
    : [];

  if (answers.flows.includes("audit")) {
    const files = THREAT_PACK_FILES.map((f) => [f, tagText(snap, `examples/threat-pack/${f}`)]);
    if (files.some(([, text]) => text === null)) {
      notes.push(
        `${tag} has no examples/threat-pack/, so no Threat pack was written: create ` +
          `${dir}/threat-model.md and ${dir}/findings-ledger.md by hand (Getting started, step 7).`,
      );
    } else {
      for (const [f, text] of files) {
        const path = `${dir}/${f}`;
        // The Threat pack is the Consumer's data (the ledger may hold
        // findings): an existing file is kept, even with --force.
        if (fileTarget(path, "Threat pack")) kept.push(path);
        else writes.push({ path, bytes: Buffer.from(text, "utf8") });
      }
    }
  }

  const dependabot = DEPENDABOT_FILES.find(exists) ?? null;
  if (!dependabot) {
    checkLocalPath(root, DEPENDABOT_FILES[0]);
    writes.push({ path: DEPENDABOT_FILES[0], bytes: Buffer.from(DEPENDABOT_BLOCK, "utf8") });
  }

  if (conflicts.length && !force) {
    throw new Refusal(
      `${conflicts.length} path(s) init would write already exist, and init does not overwrite them. ` +
        "To add a flow to an existing adoption, run init with only the new flow: Kit-owned paths " +
        `that already match ${tag} are left as they are. To move an existing adoption to another ` +
        `tag, run \`npx @mnaimfaizy/agent-kit upgrade --tag ${tag}\`. To overwrite anyway, run ` +
        "init again with --force.",
      listed(conflicts),
    );
  }
  const paths = writes.map((w) => w.path);
  const clash = caseCollisions(paths);
  if (clash.length) {
    throw new Refusal(`Two files differ only in case: ${clash[0].join(" and ")}.`);
  }
  const fileDir = fileDirConflicts(paths);
  if (fileDir.length) {
    throw new Refusal(`${fileDir[0][0]} would be both a file and a folder (${fileDir[0][1]}).`);
  }
  if (kept.length) {
    notes.push(keptLine(kept));
  }
  if (unchanged.length) {
    notes.push(`Left as they are (they already match ${tag}): ${unchanged.join(", ")}.`);
  }
  // --force discards whatever is uncommitted in the Kit-owned paths it
  // replaces and the Callers it overwrites: list it first, as upgrade does.
  const replaced = [...deletes, ...overwrites];
  const { changed: dirty, ignored } = replaced.length
    ? uncommittedChanges({ runner, root, paths: replaced })
    : { changed: [], ignored: [] };
  return {
    deletes,
    writes,
    conflicts,
    notes,
    dependabot,
    dirty,
    ignored,
    unchanged,
    harness,
    links,
    unlinks,
    skillsFor,
    setupCallers,
    uninstalled,
  };
}

/**
 * The variable the written Callers read for `name`: an older tag's Callers read
 * the name it replaced, and setting the newer one would turn nothing on.
 */
function variableRead(name, callers) {
  const reads = (n) => new RegExp(`\\bvars\\.${n}\\b`).test(callers);
  if (reads(name)) return name;
  const old = Object.keys(RENAMED_VARIABLES).find((n) => RENAMED_VARIABLES[n] === name && reads(n));
  return old ?? name;
}

/**
 * The GitHub-side steps init does not take, as POSIX-shell commands built
 * with checks/result.mjs `command()` (every argument fixed or allowlisted).
 * `harness` is planInit's, or null for a tag without cli/harnesses.json.
 */
export function manualSteps({ flows, tag, kitRepo, serverUrl, callers = "", harness = null }) {
  const pipeline = flows.includes("pipeline");
  const audit = flows.includes("audit");
  const response = flows.includes("review-response");
  const resolve = flows.includes("resolve");
  const lines = [];
  let n = 0;
  // A command prints after `$`; a `{ note }` prints as text between commands.
  const step = (title, ...cmds) => {
    lines.push(`${++n}. ${title}`);
    for (const c of cmds) lines.push(typeof c === "string" ? `  $ ${c}` : `  ${c.note}`);
  };
  // Offered only when the Callers pass it; an older tag's do not.
  const apiKey = /\bsecrets\.ANTHROPIC_API_KEY\b/.test(callers)
    ? ", or set ANTHROPIC_API_KEY instead"
    : "";
  const setVariable = (name, value) =>
    command("gh", "variable", "set", variableRead(name, callers), "--body", value);
  if (harness && harness.chosen !== DEFAULT_HARNESS) {
    step(
      `Harness (repository variables; unset is ${DEFAULT_HARNESS}):`,
      {
        note:
          "AGENT_KIT_HARNESS applies to every Stage of every Caller, the Deep scan and flows " +
          "you add later included; the pins here cover only the flows of this run.",
      },
      setVariable("AGENT_KIT_HARNESS", harness.chosen),
      ...harness.pins.flatMap(({ stage, reason }) => [
        { note: reason },
        setVariable(
          `AGENT_KIT_${stage.toUpperCase().replaceAll("-", "_")}_HARNESS`,
          DEFAULT_HARNESS,
        ),
      ]),
    );
  }
  // The audit's own two: private delivery, and pushing a pr audit's fix.
  const advisories = audit
    ? ["AGENT_KIT_ADVISORIES_TOKEN", "AGENT_KIT_SECURITY_FIX_TOKEN"].map((name) =>
        command("gh", "secret", "set", name),
      )
    : [];
  if (harness) {
    step(
      "Secrets (gh asks for each value):",
      ...harness.used.flatMap((h) => secretLines(h, callers)),
      ...advisories,
    );
  } else {
    step(
      `Secrets (gh asks for each value; CLAUDE_CODE_OAUTH_TOKEN comes from \`claude setup-token\`${apiKey}):`,
      command("gh", "secret", "set", "CLAUDE_CODE_OAUTH_TOKEN"),
      ...advisories,
    );
  }
  const labels = [
    ...(pipeline ? LABELS : []),
    ...(response ? [RESPONSE_LABEL] : []),
    ...(resolve ? [RESOLVE_LABEL] : []),
  ];
  if (labels.length) {
    step(
      "Trigger labels:",
      ...labels.map(([name, color, description]) =>
        command("gh", "label", "create", name, "--color", color, "--description", description),
      ),
    );
  }
  if (pipeline) {
    // Text only: GitHub's docs do not say that a PUT of can_approve_pull_request_reviews
    // alone leaves default_workflow_permissions as it is, so no command is offered.
    step(
      "Allow GitHub Actions to create and approve pull requests (Settings → Actions → " +
        "General → Workflow permissions), so the trusted draft-pr job can open the pull " +
        "request; a pull request your own GitHub App opens does not need it. See " +
        `${serverUrl}/${kitRepo}/blob/${tag}/docs/plan-implement-review.md`,
    );
  }
  if (pipeline) {
    step(
      "Implementation scope is `restricted` until you say otherwise: the agent may change ordinary " +
        "source, never workflows, instruction files, skills or the runtime. To allow those under a " +
        "person's approval, commit .github/agent-kit/implementation.json to the default branch " +
        '(`"mode": "supervised"`, or `"custom"` with `scope_paths`). Pull requests are assessed for ' +
        "risk only once .github/factory/risk-rules.json exists on the default branch. `doctor` " +
        `reports both. See ${serverUrl}/${kitRepo}/blob/${tag}/docs/plan-implement-review.md#scope-modes`,
    );
  }
  // Offered only where a Caller names it: an older tag's workflows take none.
  const appInCallers = (pipeline || response) && /\bAGENT_KIT_APP_ID\b/.test(callers);
  const callerNames = `the ${[...(pipeline ? ["pipeline"] : []), ...(response ? ["Review response"] : [])].join(" and ")} ${pipeline && response ? "Callers" : "Caller"}`;
  if (resolve) {
    step(
      "Required for the resolve flow, your own GitHub App (a push made with the job token starts " +
        `no CI): create an App with ${appInCallers ? "Contents and Pull requests" : "Contents"}: ` +
        "read and write (https://github.com/settings/apps/new), install it on this repository, " +
        (appInCallers
          ? `uncomment app_id and app_private_key in ${callerNames} (the resolve Caller passes them already), `
          : "") +
        "then set both (one without the other fails the run), as " +
        `${serverUrl}/${kitRepo}/blob/${tag}/docs/resolve-conflicts.md says:`,
      command("gh", "variable", "set", "AGENT_KIT_APP_ID"),
      command("gh", "secret", "set", "AGENT_KIT_APP_PRIVATE_KEY"),
      { note: "The secret is a file: append < path/to/your-app.private-key.pem to that command." },
    );
  } else if (appInCallers) {
    step(
      "Recommended, your own GitHub App, so CI starts on agent pushes with no approval (skip it " +
        "to use the job token and ci_workflow): create an App with Contents and Pull requests: " +
        "read and write (https://github.com/settings/apps/new), install it on this repository, " +
        "uncomment app_id and app_private_key in the Callers, then set both (one without the " +
        "other fails the run):",
      command("gh", "variable", "set", "AGENT_KIT_APP_ID"),
      command("gh", "secret", "set", "AGENT_KIT_APP_PRIVATE_KEY"),
      { note: "The secret is a file: append < path/to/your-app.private-key.pem to that command." },
    );
  }
  if ((pipeline || response) && /\bci_workflow:/.test(callers)) {
    step(
      "Without your own GitHub App: uncomment ci_workflow in the Callers and name your CI " +
        "workflow, one with a pull_request trigger, so the kit starts its held run. With " +
        'neither, CI on each agent push waits for "Approve workflows to run".',
    );
  }
  step(
    "Rulesets no GitHub App can bypass: list yours, then follow " +
      `${serverUrl}/${kitRepo}/blob/${tag}/docs/repository-hardening.md`,
    command("gh", "api", "repos/{owner}/{repo}/rulesets"),
  );
  step(
    "Last, after you have reviewed and pushed the Callers, turn the flows on (Kill switch variables):",
    ...(pipeline ? [setVariable("AGENT_KIT_AGENT_FLOW_ENABLED", "true")] : []),
    ...(audit ? [setVariable("AGENT_KIT_SECURITY_AUDIT_ENABLED", "true")] : []),
    ...(response ? [setVariable("AGENT_KIT_REVIEW_RESPONSE_ENABLED", "true")] : []),
    ...(resolve ? [setVariable("AGENT_KIT_RESOLVE_ENABLED", "true")] : []),
  );
  if (response) {
    step(
      "Optional, Review response auto mode (a finished review starts a round): first give your " +
        "review Caller response_mode and response_workflow, as " +
        `${serverUrl}/${kitRepo}/blob/${tag}/docs/review-response.md#auto-mode says, then:`,
      setVariable("AGENT_KIT_REVIEW_RESPONSE_MODE", "auto"),
    );
  }
  return lines;
}

/**
 * @param {{
 *   cwd: string,
 *   runner: import("./exec.mjs").Runner,
 *   flags: Record<string, string | undefined>,
 *   force?: boolean,
 *   yes?: boolean,
 *   commentAuditConfig?: boolean,
 *   prompt?: ((question: string) => Promise<string>) | null,
 *   confirm?: ((question: string) => Promise<boolean>) | null,
 *   out: (text: string) => void,
 *   err: (text: string) => void,
 *   openTag?: typeof openKitTag,
 *   env?: NodeJS.ProcessEnv,
 * }} opts
 * @returns {Promise<number>} exit code
 */
export async function runInit({
  cwd,
  runner,
  flags,
  force = false,
  yes = false,
  commentAuditConfig = false,
  prompt = null,
  confirm = null,
  out,
  err,
  openTag = openKitTag,
  env = process.env,
  factory = null,
}) {
  let skillsFor;
  if (flags.skillsFor !== undefined) {
    const parsed = parseSkillsFor(flags.skillsFor);
    if (parsed.error) {
      err(parsed.error);
      return 2;
    }
    skillsFor = parsed.value;
  }
  if (factory) {
    return runFactoryInit({
      cwd,
      runner,
      flags: { ...factory.flags, tag: flags.tag },
      engine: factory.engine,
      skillsFor,
      force,
      yes,
      prompt,
      confirm,
      out,
      err,
      openTag,
      env,
      planKitOwned,
    });
  }
  const refuse = (e) => reportRefusal(out, e);

  const collected = await collectAnswers({
    flags,
    prompt,
    yes,
    defaultBranch: detectDefaultBranch(runner, cwd),
  });
  if (collected.error) {
    err(collected.error);
    return 2;
  }
  if (collected.missing) {
    const why = prompt && yes ? "--yes asks nothing" : "there is no terminal to ask on";
    const needed = [...collected.missing, ...(prompt || yes ? [] : ["--yes"])];
    err(`agent-kit init: ${why}, so pass ${needed.join(" and ")}.`);
    return 2;
  }
  if (!prompt && !yes) {
    err("agent-kit init: there is no terminal to confirm on, so pass --yes.");
    return 2;
  }
  const { answers } = collected;
  if (skillsFor) answers.skillsFor = skillsFor;
  const bots = answers.actors.filter((a) => a.endsWith("[bot]"));
  if (bots.length) {
    out(
      `Note: the Allowlist includes ${bots.join(", ")}. Anything that acts as that app can then ` +
        "trigger the flows; list people unless you mean it.",
    );
  }

  const top = runner("git", ["-C", cwd, "rev-parse", "--show-toplevel"]);
  if (top.status !== 0) return refuse(new Refusal(`${cwd} is not a git repository.`));
  const root = top.stdout.trim();
  const serverUrl = serverFromEnv(env);
  out(`Adopting ${DEFAULT_KIT_REPO}@${answers.tag} (${answers.flows.join(", ")}) in ${root}.`);
  if (answers.flows.includes("pipeline")) {
    out(`Default branch in the Callers: ${answers.defaultBranch} (--default-branch to change).`);
  }

  let snap;
  try {
    snap = openTag({
      runner,
      repo: DEFAULT_KIT_REPO,
      tag: answers.tag,
      serverUrl,
      forDeletion: true,
    });
  } catch (e) {
    if (e instanceof PreManifestTagError) return refuse(e);
    return refuse(new Refusal(firstLine(e?.message ?? e)));
  }
  try {
    let plan;
    try {
      plan = planInit({ runner, root, snap, answers, force });
      const starter = await planCommentAuditStarter({
        root,
        snap,
        wanted: commentAuditConfig,
        ask: prompt && !yes ? confirm : null,
      });
      if (starter.write) plan.writes.push(starter.write);
      if (starter.note) plan.notes.push(starter.note);
    } catch (e) {
      if (e instanceof Refusal) return refuse(e);
      return refuse(new Refusal(firstLine(e?.message ?? e)));
    }

    out("");
    out(`Write (from ${answers.tag}):`);
    for (const p of snap.kitOwnedPaths.filter((x) => !plan.unchanged.includes(x))) {
      const n = plan.writes.filter((w) => w.path.startsWith(p)).length;
      out(
        `  ${p} (${n} file${n === 1 ? "" : "s"}${plan.deletes.includes(p.replace(/\/$/, "")) ? ", replacing the existing copy" : ""})`,
      );
    }
    for (const w of plan.writes.filter(
      (x) => !snap.kitOwnedPaths.some((p) => x.path.startsWith(p)),
    )) {
      out(`  ${w.path}`);
    }
    printLinkPlan(out, plan);
    if (plan.conflicts.length) {
      out(`--force: overwriting ${plan.conflicts.length} existing path(s):`);
      for (const c of listed(plan.conflicts)) out(`  ${c}`);
    }
    if (plan.dirty.length) {
      out(`--force: discarding uncommitted changes in ${plan.dirty.length} file(s):`);
      for (const d of listed(plan.dirty)) out(`  ${d}`);
    }
    if (plan.ignored.length) {
      out(`Also deleted: ${plan.ignored.length} ignored file(s) or folder(s) in those paths:`);
      for (const d of listed(plan.ignored)) out(`  ${d}`);
    }
    out("");

    if (!yes && !(confirm && (await confirm("Go ahead? [y/N] ")))) {
      out("Stopped. Nothing was changed.");
      return 1;
    }
    try {
      applyPlan(root, plan);
    } catch (e) {
      if (e instanceof Refusal) return refuse(e);
      out(`FAILED  init stopped part-way: ${firstLine(e?.message ?? e)}`);
      out("      See `git status`; remove what was written and run init again.");
      return 1;
    }
    out(
      `Wrote ${plan.writes.length} file(s)` +
        (plan.links.length ? ` and ${plan.links.length} skill link(s).` : "."),
    );
    const note = stageFileModes({ runner, root, writes: plan.writes });
    if (note) out(note);
    for (const n of plan.notes) out(n);
    if (plan.dependabot) {
      out("");
      out(
        `${plan.dependabot} already exists, so init left it alone. Merge this block into it by hand:`,
      );
      out(DEPENDABOT_BLOCK.replace(/\n$/, ""));
    }
    if (plan.writes.some((w) => w.path === `${answers.threatPackDir}/threat-model.md`)) {
      out("");
      out(fillInLine(`${answers.threatPackDir}/threat-model.md`));
    }
    if (plan.uninstalled.length) {
      out("");
      out(
        `${plan.uninstalled.length} dependency file(s) are not installed by setup_commands ` +
          `(${answers.preset ? `the ${answers.preset} preset does not cover them` : "none were written, --preset none"}). ` +
          `If verify_commands need them, add their install commands in ${plan.setupCallers.join(", ")}:`,
      );
      for (const path of listed(plan.uninstalled)) out(`  ${path}`);
    }

    out("");
    const failed = printFileAndPinChecks(out, fileAndPinChecks({ runner, root, snap }));

    out("");
    out(
      "Still to do on GitHub (init changed nothing there). Lines starting with $ are POSIX shell commands for you to run:",
    );
    for (const line of manualSteps({
      flows: answers.flows,
      tag: answers.tag,
      kitRepo: DEFAULT_KIT_REPO,
      serverUrl,
      harness: plan.harness,
      callers: answers.flows
        .map((flow) => FLOWS[flow].caller)
        .map((path) => plan.writes.find((w) => w.path === path).bytes.toString("utf8"))
        .join("\n"),
    })) {
      out(line);
    }
    out("");
    out(
      failed
        ? "Result: a check failed (exit 1)."
        : "Result: done. Review `git status` and `git diff`, commit, then run `npx @mnaimfaizy/agent-kit doctor` for the GitHub-side checks.",
    );
    return failed ? 1 : 0;
  } finally {
    snap.cleanup();
  }
}
