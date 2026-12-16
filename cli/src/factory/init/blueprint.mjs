// The Factory blueprint `init --factory` writes (ADR 0043): pure functions from
// the tag's `examples/factory/` and the Consumer's answers to file contents.
// Nothing here touches the disk or GitHub. The files are the Consumer's after
// the first copy; the Kit-owned bundle is copied by init's own Kit-owned step.

import { qaAppPathsFromConfig } from "../qa/decide.mjs";

export const FACTORY_DIR = ".github/factory";
export const CONFIG_PATH = `${FACTORY_DIR}/config.json`;
export const RISK_RULES_PATH = `${FACTORY_DIR}/risk-rules.json`;
export const RULESET_PATH = `${FACTORY_DIR}/ruleset.json`;
export const BUNDLE_PATH = ".github/agent-factory/";
export const CONFIG_EXAMPLE = "examples/factory/factory-config.json";
export const RISK_RULES_EXAMPLE = "examples/factory/risk-rules.json";
export const CALLERS_DIR = "examples/factory/";
export const RULESET_NAME = "Agent-kit Factory: default branch";
export const CONTROL_MARKER = "<!-- factory:control v=1 -->";
/** The control issue's body marker, of this version or the previous one (no `v`). */
export const CONTROL_MARKER_PATTERN = /<!-- factory:control(?: v=1)? -->/;
export const isControlBody = (body) => CONTROL_MARKER_PATTERN.test(String(body ?? ""));

const CALLER_NAME = /^factory-[a-z][a-z0-9-]*\.yml$/;
const KIT_PIN =
  /(\/agent-kit\/\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml)@v\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?(?=$|[\s"'#])/gm;

export class BlueprintError extends Error {}

/**
 * A Caller's text with every `uses:` pin of the kit's reusable workflows moved
 * to `tag`. A Caller that calls none has nothing to pin and is copied as it is.
 */
export function pinCaller(text, tag) {
  return text.replace(KIT_PIN, (_, path) => `${path}@${tag}`);
}

/** The blueprint Callers the tag ships: `factory-*.yml` in `examples/factory/`. */
export function callerNames(files) {
  return files.map((f) => f.replace(/^.*\//, "")).filter((n) => CALLER_NAME.test(n));
}

/** The factory config: the tag's blueprint (Phase 1 values), `budget.notify` set to the owners to mention. */
export function renderConfig(text, { notify }) {
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    throw new BlueprintError(`${CONFIG_EXAMPLE} is not JSON.`);
  }
  if (config === null || typeof config !== "object" || Array.isArray(config) || !config.budget) {
    throw new BlueprintError(`${CONFIG_EXAMPLE} is not a factory config.`);
  }
  // The QA path rule (`qa.app_paths`, ADR 0048): without it every QA Report is held for a
  // person, so the blueprint always carries one. `["**"]` makes every path an app path;
  // the maintainers narrow it to say which paths a person must review.
  if (qaAppPathsFromConfig(text).value === null) {
    throw new BlueprintError(`${CONFIG_EXAMPLE} has no \`qa.app_paths\` list of path globs.`);
  }
  config.budget.notify = notify;
  return `${JSON.stringify(config, null, 2)}\n`;
}

/** Whether `text` is JSON that is an object (the risk rules are copied as they are). */
export function checkRiskRules(text) {
  try {
    const rules = JSON.parse(text);
    if (!Array.isArray(rules?.rules)) throw new Error("no rules");
  } catch {
    throw new BlueprintError(`${RISK_RULES_EXAMPLE} is not a risk-rules file.`);
  }
  return text;
}

/**
 * The default-branch ruleset: pull requests and the Consumer's CI required,
 * force-push and deletion blocked, no bypass actors. It never requires a
 * `factory/*` context: the merge gate checks the Stage checks itself, by
 * creator, and a ruleset would block every pull request that is not a
 * factory one (ADR 0041).
 */
export function buildRuleset({ ciChecks }) {
  if (!ciChecks.length) throw new BlueprintError("the ruleset needs at least one CI check.");
  return {
    name: RULESET_NAME,
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    bypass_actors: [],
    rules: [
      { type: "deletion" },
      { type: "non_fast_forward" },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: 0,
          dismiss_stale_reviews_on_push: false,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: false,
        },
      },
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: false,
          required_status_checks: ciChecks.map((context) => ({ context })),
        },
      },
    ],
  };
}

export const renderRuleset = (answers) => `${JSON.stringify(buildRuleset(answers), null, 2)}\n`;

/** The Guarded paths a person must approve (the gate never auto-merges a change to them). */
export const GUARDED_PATTERNS = [
  "/.github/workflows/",
  "/.github/factory/",
  "/.github/agent-factory/",
  "/.security/",
  "/.agent-kit/harnesses/",
  "/security/threat-model.md",
  "/security/findings-ledger.md",
];

/**
 * `CODEOWNERS` with a line for each Guarded path that has none. Existing
 * lines are never changed. Returns the new text, or null when nothing is added.
 */
export function addCodeowners(existing, owners) {
  const have = new Set(
    String(existing ?? "")
      .split("\n")
      .filter((l) => l.trim() && !l.trim().startsWith("#"))
      .map((l) => l.trim().split(/\s+/)[0]),
  );
  const missing = GUARDED_PATTERNS.filter((p) => !have.has(p));
  if (!missing.length) return null;
  const base = String(existing ?? "");
  const lead = base === "" ? "" : base.endsWith("\n") ? "\n" : "\n\n";
  return (
    `${base}${lead}# Agent-kit Factory: Guarded paths. The merge gate never auto-merges a change here.\n` +
    `${missing.map((p) => `${p} ${owners.join(" ")}`).join("\n")}\n`
  );
}

const OWNER = /^@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\/[A-Za-z0-9_.-]+)?$/;

/** Owners as `--codeowners` takes them: `@login` or `@org/team`, separated by commas or spaces. */
export function parseOwners(raw) {
  const owners = [
    ...new Set(
      String(raw)
        .split(/[\s,]+/)
        .filter(Boolean),
    ),
  ];
  const bad = owners.find((o) => !OWNER.test(o));
  if (!owners.length || bad !== undefined) {
    return { error: `--codeowners takes @login or @org/team, got ${JSON.stringify(bad ?? raw)}` };
  }
  return { value: owners };
}

const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** CI check names as `--ci-checks` takes them: comma-separated, none of them a `factory/*` context. */
export function parseCiChecks(raw) {
  const names = [
    ...new Set(
      String(raw)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  const bad = names.find((n) => CONTROL.test(n) || n.length > 200 || /^factory\//i.test(n));
  if (!names.length || bad !== undefined) {
    return {
      error:
        `--ci-checks takes your CI's check names, comma-separated, never a factory/* context ` +
        `(the merge gate checks those itself), got ${JSON.stringify(bad ?? raw)}`,
    };
  }
  return { value: names };
}
