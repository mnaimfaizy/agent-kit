// `doctor`'s Factory file checks: what the Consumer's checkout says about the Factory,
// read from files alone, so they run in CI mode too and `upgrade` runs them after it has
// written. Each is a function over injected reads (`read(path)` is a file's text or null;
// `list(dir)` its file names), never the disk or GitHub, so a contract case drives it with
// a fixture tree. The rules are the ones the sweep itself applies, read through the same
// modules. The ids are listed in FACTORY_FILE_CHECKS below.

import { result } from "../../checks/result.mjs";
import { versionForTag } from "../../tags.mjs";
import { budgetFromConfig, budgetStageCap } from "../budget/budget.mjs";
import { planApprovalFromConfig } from "../decision/plan.mjs";
import { resolveConfig } from "../engine/resolve-config.mjs";
import { CONTROL_PATHS, TRUST_ANCHOR_PATHS } from "../gate/guarded.mjs";
import { mergeFromConfig } from "../gate/config.mjs";
import { ciRepairEnabled } from "../ci-repair/enabled.mjs";
import { CONFIG_PATH, RISK_RULES_PATH } from "../init/blueprint.mjs";
import { LIMIT_STAGES, stageLimits, TASK_SIZES } from "../limits/limits.mjs";
import { taskCapShare } from "./task-caps.mjs";
import { qaAppPathsFromConfig } from "../qa/decide.mjs";
import { sweepKnobsFromConfig } from "../sweep/knobs.mjs";
import { priceOverrideProblems } from "../prices/prices.mjs";
import { parseRiskRules, riskTier } from "../plan/risk.mjs";

export const FACTORY_FILE_CHECKS = Object.freeze([
  ["factory-config", "Factory config is valid"],
  ["factory-caps", "Per-Stage token caps fit the Daily cap"],
  ["factory-task-caps", "One task's caps leave room for more than one a day"],
  ["factory-auto-tiers", "Auto-merge tiers exclude high"],
  ["factory-risk-rules", "Risk rules make every Guarded path high"],
  ["factory-callers", "Factory Callers are present and pinned"],
]);
const TITLE = Object.fromEntries(FACTORY_FILE_CHECKS);
const make = (id, status, summary, opts) => result(id, TITLE[id], status, summary, opts);

/** The Callers the Workflow engine's blueprint ships, one per Stage plus the Dispatcher and the merge job. */
export const FACTORY_CALLERS = Object.freeze([
  "factory-dispatcher",
  "factory-plan",
  "factory-build",
  "factory-review",
  "factory-review-respond",
  "factory-qa",
  "factory-security",
  "factory-resolve",
  "factory-merge",
]);
const WORKFLOWS_DIR = ".github/workflows";
const FACTORY_DIR = ".github/factory";

const TOP_KEYS = [
  "max_running",
  "max_attempts",
  "max_resolutions",
  "review_respond",
  "inherited_holds",
  "ci_repair",
  "plan_approval",
  "limits",
  "budget",
  "prices",
  "merge",
  "qa",
  "resolve",
];
const BUDGET_KEYS = ["daily_tokens", "notify"];
const MERGE_KEYS = ["mode", "auto_tiers", "method"];
const QA_KEYS = ["app_paths"];
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const whole = (v) => Number.isSafeInteger(v) && v >= 1;

const CALLER_FILE = /^factory-[a-z][a-z0-9-]*\.ya?ml$/;

/**
 * Whether the checkout has a Factory: the Consumer's own Factory files, which is its
 * `.github/factory/` folder (config, risk rules, ruleset) or any `factory-*.yml` Caller.
 * The bundle `.github/agent-factory/` does not count: it is a Kit-owned path that `init`
 * and `upgrade` copy for every Consumer. A checkout with no Factory is not checked, so
 * `doctor` and `upgrade` behave there exactly as they did before the Factory.
 * @param {{ exists: (path: string) => boolean, list: (dir: string) => string[] }} reads
 */
export function factoryPresent({ exists, list }) {
  return exists(FACTORY_DIR) || list(WORKFLOWS_DIR).some((f) => CALLER_FILE.test(f));
}

/** The engine the checkout is set up for: the Workflow engine has Callers, the Orchestrate engine none. */
export function engineOf({ list }) {
  return list(WORKFLOWS_DIR).some((f) => CALLER_FILE.test(f)) ? "workflow" : "orchestrate";
}

function parseJson(text) {
  try {
    return { data: JSON.parse(text) };
  } catch {
    return { error: "is not JSON" };
  }
}

/** The config's problems, one sentence each; none when it is a valid factory config. */
export function configProblems(text) {
  const parsed = parseJson(text);
  if (parsed.error) return [`${CONFIG_PATH} ${parsed.error}.`];
  const data = parsed.data;
  if (!isObject(data)) return [`${CONFIG_PATH} is not an object.`];
  const problems = [];
  for (const key of Object.keys(data)) {
    if (!TOP_KEYS.includes(key)) problems.push(`${key} is not a factory config key.`);
  }
  for (const key of ["max_running", "max_attempts", "max_resolutions"]) {
    if (key in data && !whole(data[key]))
      problems.push(`${key} must be a whole number of 1 or more.`);
  }
  if ("review_respond" in data) {
    // The sweep's own reader names a bad value; only its review_respond problems belong here.
    if (isObject(data.review_respond)) {
      for (const key of Object.keys(data.review_respond)) {
        if (key !== "findings") problems.push(`review_respond.${key} is not a review_respond key.`);
      }
    }
    for (const p of sweepKnobsFromConfig(text).problems) {
      if (p.startsWith("review_respond")) problems.push(`${p}.`);
    }
  }
  if ("inherited_holds" in data) {
    if (isObject(data.inherited_holds)) {
      for (const key of Object.keys(data.inherited_holds)) {
        if (!["enabled", "escalate_after_hours"].includes(key))
          problems.push(`inherited_holds.${key} is not an inherited_holds key.`);
      }
    }
    for (const p of sweepKnobsFromConfig(text).problems) {
      if (p.startsWith("inherited_holds")) problems.push(`${p}.`);
    }
  }
  if ("ci_repair" in data) {
    if (isObject(data.ci_repair)) {
      for (const key of Object.keys(data.ci_repair)) {
        if (!["enabled", "evidence", "rounds_per_attempt", "rounds_per_task"].includes(key))
          problems.push(`ci_repair.${key} is not a ci_repair key.`);
      }
    }
    for (const p of sweepKnobsFromConfig(text).problems) {
      if (p.startsWith("ci_repair")) problems.push(`${p}.`);
    }
  }
  const approval = planApprovalFromConfig(text);
  if (approval.problem) problems.push(`${approval.problem}.`);
  if ("limits" in data) {
    if (!isObject(data.limits)) problems.push("limits is not an object.");
    else {
      for (const key of Object.keys(data.limits)) {
        if (!LIMIT_STAGES.includes(key)) problems.push(`limits.${key} is not a Stage.`);
      }
      for (const stage of LIMIT_STAGES) {
        const sizes = stage === "build" ? TASK_SIZES : [undefined];
        for (const size of sizes) {
          const read = stageLimits({ configText: text, stage, size });
          if (read.error) problems.push(`${read.error}.`);
        }
      }
      const build = data.limits.build;
      if (isObject(build)) {
        for (const key of Object.keys(build)) {
          if (!TASK_SIZES.includes(key)) problems.push(`limits.build.${key} is not a Task size.`);
        }
      }
    }
  }
  if ("budget" in data) {
    if (!isObject(data.budget)) problems.push("budget is not an object.");
    else {
      for (const key of Object.keys(data.budget)) {
        if (!BUDGET_KEYS.includes(key)) problems.push(`budget.${key} is not a budget key.`);
      }
      const budget = budgetFromConfig(text);
      if (budget.problem) problems.push(`${budget.problem}.`);
    }
  }
  if ("prices" in data) problems.push(...priceOverrideProblems(data.prices));
  if ("merge" in data) {
    if (!isObject(data.merge)) problems.push("merge is not an object.");
    else {
      for (const key of Object.keys(data.merge)) {
        if (!MERGE_KEYS.includes(key)) problems.push(`merge.${key} is not a merge key.`);
      }
      // `high` in auto_tiers is its own check: the gate drops it, doctor names it.
      const merge = mergeFromConfig(text);
      if (merge.problem) problems.push(`${merge.problem}.`);
    }
  }
  if ("qa" in data) {
    // The QA path rule: a list of non-empty globs (a missing rule holds every QA Report).
    if (isObject(data.qa)) {
      for (const key of Object.keys(data.qa)) {
        if (!QA_KEYS.includes(key)) problems.push(`qa.${key} is not a qa key.`);
      }
    }
    const rule = qaAppPathsFromConfig(text);
    if (rule.problem) problems.push(`${rule.problem}.`);
  }
  const resolve = resolveConfig(data);
  if (resolve.error) problems.push(`${resolve.error}.`);
  return [...new Set(problems)];
}

function checkConfig(configText) {
  if (configText === null) {
    return make("factory-config", "fail", `${CONFIG_PATH} does not exist.`, {
      details: [
        "Write it with `agent-kit init --factory`, or copy examples/factory/factory-config.json.",
      ],
    });
  }
  const problems = configProblems(configText);
  if (problems.length) {
    return make("factory-config", "fail", `${CONFIG_PATH} is not a valid factory config.`, {
      details: problems,
    });
  }
  return make("factory-config", "pass", `${CONFIG_PATH} is a valid factory config.`);
}

function checkCaps(configText) {
  if (configText === null || configProblems(configText).length) {
    return make("factory-caps", "skip", "Needs a valid factory config: fix factory-config first.");
  }
  const data = JSON.parse(configText);
  const cap = data.budget?.daily_tokens;
  if (cap === undefined) {
    return make(
      "factory-caps",
      "pass",
      "budget.daily_tokens is not set: there is no Daily cap to exceed.",
    );
  }
  const over = [];
  for (const stage of LIMIT_STAGES) {
    const sizes = stage === "build" ? TASK_SIZES : [undefined];
    for (const size of sizes) {
      const tokens = budgetStageCap({ limits: data.limits, stage, size });
      if (tokens !== null && tokens > cap) {
        const name = size ? `limits.build.${size}` : `limits.${stage}`;
        over.push(`${name}.tokens is ${tokens}, over budget.daily_tokens ${cap}.`);
      }
    }
  }
  if (over.length) {
    return make("factory-caps", "fail", "A per-Stage token cap is over the Daily cap.", {
      details: [...over, "A Stage that could not fit under the Daily cap would never be claimed."],
    });
  }
  return make(
    "factory-caps",
    "pass",
    `Every per-Stage token cap is at most the Daily cap (${cap}).`,
  );
}

const percent = (share) => Math.round(share * 100);

function checkTaskCaps(configText) {
  if (configText === null || configProblems(configText).length) {
    return make(
      "factory-task-caps",
      "skip",
      "Needs a valid factory config: fix factory-config first.",
    );
  }
  const data = JSON.parse(configText);
  const cap = data.budget?.daily_tokens;
  const { tokens, share, warn } = taskCapShare({ limits: data.limits, dailyTokens: cap });
  if (share === null) {
    return make(
      "factory-task-caps",
      "pass",
      "budget.daily_tokens is not set: there is no Daily cap for a task to fill.",
    );
  }
  const sentence = `One size-m task's per-run caps (plan, build m, review, security) are ${tokens} tokens, ${percent(share)}% of budget.daily_tokens ${cap}.`;
  if (warn) {
    return make("factory-task-caps", "warn", sentence, {
      details: [
        "Each running Stage holds its full cap against the Daily cap, so the Daily cap has room for about one task a day.",
        "Consider raising budget.daily_tokens or lowering the per-run caps toward typical use.",
      ],
    });
  }
  return make("factory-task-caps", "pass", sentence);
}

function checkAutoTiers(configText) {
  if (configText === null) return make("factory-auto-tiers", "skip", "Needs the factory config.");
  const parsed = parseJson(configText);
  const tiers = parsed.data?.merge?.auto_tiers;
  if (parsed.error || !isObject(parsed.data)) {
    return make("factory-auto-tiers", "skip", "Needs a factory config that is JSON.");
  }
  if (Array.isArray(tiers) && tiers.includes("high")) {
    return make("factory-auto-tiers", "fail", "merge.auto_tiers lists `high`.", {
      details: [
        "The merge gate never auto-merges a `high` task (ADR 0041), so the entry does nothing but mislead.",
        "Remove `high` from merge.auto_tiers.",
      ],
    });
  }
  return make("factory-auto-tiers", "pass", "merge.auto_tiers has no `high`.");
}

function checkRiskRules(rulesText) {
  const parsed = parseRiskRules(rulesText);
  if (parsed.status === "missing") {
    return make("factory-risk-rules", "fail", `${RISK_RULES_PATH} does not exist.`, {
      details: ["Without it every plan is `high`. Copy examples/factory/risk-rules.json."],
    });
  }
  if (parsed.status === "unreadable") {
    return make("factory-risk-rules", "fail", `${RISK_RULES_PATH} does not parse as risk rules.`, {
      details: [
        "Every plan is `high` until it does. Each rule is { id, tier, when: paths | size | label }.",
      ],
    });
  }
  const below = (glob) =>
    riskTier({ planner: "low", parsed, allowedPaths: [glob], size: "s" }).risk !== "high";
  const uncovered = CONTROL_PATHS.filter(below);
  if (uncovered.length) {
    return make(
      "factory-risk-rules",
      "fail",
      "A Guarded path is not made `high` by the risk rules.",
      {
        details: [
          ...uncovered.map((g) => `${g} is judged below \`high\`.`),
          "Add a `high` rule whose paths cover it, as the blueprint's `workflows` and `factory-config` rules do.",
        ],
      },
    );
  }
  const anchors = TRUST_ANCHOR_PATHS.filter(below);
  if (anchors.length) {
    return make(
      "factory-risk-rules",
      "warn",
      "A trust-anchor Guarded path is not made `high` by the risk rules.",
      {
        details: [
          ...anchors.map((g) => `${g} is judged below \`high\`.`),
          "The merge gate still holds it for a person. Add the blueprint's `trust-anchors` rule so its plans are `high` too.",
        ],
      },
    );
  }
  return make(
    "factory-risk-rules",
    "pass",
    `${parsed.rules.length} risk rule${parsed.rules.length === 1 ? "" : "s"} parse and make every Guarded path high.`,
  );
}

const CLI_PIN = /@mnaimfaizy\/agent-kit@([0-9][0-9A-Za-z.+-]*)/g;

/** The `@mnaimfaizy/agent-kit@<version>` pins of a Caller's text, with their version. */
export const cliPinsOf = (text) => [...String(text).matchAll(CLI_PIN)].map((m) => m[1]);

/** The Caller of the repair Stage, required only once the config turns repairs on. */
const REPAIR_CALLER = "factory-ci-repair";

function checkCallers({ engine, list, read, tag, repair }) {
  if (engine === "orchestrate") {
    return make(
      "factory-callers",
      "skip",
      "The Orchestrate engine runs from the CLI: it has no Callers (its prompt files come with the Kit-owned bundle folder).",
    );
  }
  const have = new Set(
    list(WORKFLOWS_DIR)
      .filter((f) => CALLER_FILE.test(f))
      .map((f) => f.replace(/\.ya?ml$/, "")),
  );
  // A Caller present without the opt-in is accepted, and pinned like the others.
  const callers = [
    ...FACTORY_CALLERS,
    ...(repair || have.has(REPAIR_CALLER) ? [REPAIR_CALLER] : []),
  ];
  const missing = callers.filter((n) => !have.has(n));
  if (missing.length) {
    return make("factory-callers", "fail", `${missing.length} Factory Caller(s) are missing.`, {
      details: [
        ...missing.map((n) => `${WORKFLOWS_DIR}/${n}.yml is not there.`),
        "Copy it from the tag's examples/factory/ (`agent-kit init --factory` writes them all).",
      ],
    });
  }
  if (!tag) {
    return make("factory-callers", "skip", "No single pinned tag to compare the Callers against.");
  }
  const version = versionForTag(tag);
  const problems = [];
  let pinned = 0;
  for (const name of callers) {
    const path = `${WORKFLOWS_DIR}/${name}.yml`;
    const text = read(path) ?? read(`${WORKFLOWS_DIR}/${name}.yaml`) ?? "";
    for (const m of text.matchAll(
      /\/agent-kit\/\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml@(\S+)/gi,
    )) {
      pinned++;
      if (m[1] !== tag) problems.push(`${path} pins a reusable workflow at ${m[1]}, not ${tag}.`);
    }
    for (const v of cliPinsOf(text)) {
      pinned++;
      if (v !== version)
        problems.push(`${path} installs the CLI at ${v}, not ${version} (${tag}).`);
    }
  }
  if (problems.length) {
    return make("factory-callers", "fail", "A Factory Caller is not pinned to the tag.", {
      details: [...problems, "`agent-kit upgrade --tag <tag>` moves every pin."],
    });
  }
  if (pinned === 0) {
    return make("factory-callers", "fail", "No Factory Caller is pinned.", {
      details: ["The Callers should call the Kit's reusable workflows at a Release-line tag."],
    });
  }
  return make(
    "factory-callers",
    "pass",
    `All ${callers.length} Factory Callers are present, and their ${pinned} pins name ${tag}.`,
  );
}

/**
 * The Factory's file checks.
 * @param {{ read: (path: string) => string | null, exists: (path: string) => boolean, list: (dir: string) => string[], tag?: string | null }} input
 */
export function factoryFileChecks({ read, exists, list, tag = null }) {
  const configText = read(CONFIG_PATH);
  const engine = engineOf({ exists, list });
  return [
    checkConfig(configText),
    checkCaps(configText),
    checkTaskCaps(configText),
    checkAutoTiers(configText),
    checkRiskRules(read(RISK_RULES_PATH)),
    checkCallers({ engine, list, read, tag, repair: ciRepairEnabled(configText) }),
  ];
}
