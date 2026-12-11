// The harness checks: each Stage a Caller runs, checked the way its run's
// preflight does (ADRs 0027, 0028 and 0030). A Stage's harness, model and
// effort are what the Caller job's `with:` resolves to from the repository
// variables. The harness facts are the pinned tag's cli/harnesses.json, read
// as data: doctor never runs code it fetched from a tag. The effort and
// Support Level rules are preflight's own.

import { secretNames } from "../callers.mjs";
import { effortFor, supportFor } from "../harness/facts.mjs";
import { isMapping, parseYamlSubset } from "../yaml-subset.mjs";
import { checkCustomHarness, harnessVariableValues } from "./custom-harness.mjs";
import { command, NAME_PATTERN, result } from "./result.mjs";
import { isFactoryJob, listNames, setCommand } from "./secrets-and-variables.mjs";

/** Where every kit tag with harness choice publishes its harness facts. */
export const HARNESSES_PATH = "cli/harnesses.json";

/** The checks that need the pinned tag's harness facts. */
export const STAGE_CHECKS = [
  ["stage-harness", "Each Stage's harness, model and effort"],
  ["stage-credential", "Each Stage's harness has its credential"],
  ["stage-effort", "Each Stage's effort is one its harness accepts"],
  ["stage-model", "The global model stays on the global harness"],
  ["stage-support", "Each Stage may run on its harness"],
];
const TITLES = Object.fromEntries(STAGE_CHECKS);

/** The reusable workflow each Stage runs in. */
const STAGE_OF = {
  "agent-plan-reusable.yml": "plan",
  "agent-implement-reusable.yml": "implement",
  "agent-review-reusable.yml": "review",
  "agent-review-response-reusable.yml": "review-response",
  "security-audit-reusable.yml": "security-audit",
  "deep-scan-reusable.yml": "deep-scan",
  "agent-resolve-conflicts-reusable.yml": "resolve",
  "factory-resolve-reusable.yml": "resolve",
};

/** A Factory-only reusable, so its Caller jobs pass no `factory: true`. */
const FACTORY_REUSABLE = "factory-resolve-reusable.yml";

// The accepted names, as every reusable workflow's first step checks them.
const HARNESS_NAMES = ["claude-code", "codex", "gemini", "antigravity", "opencode", "cursor"];
const CUSTOM_NAME = /^custom:[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DEFAULT_HARNESS = "claude-code";
/** Cursor CLI's weaker form is offered on these Stages only (ADR 0025). */
const CURSOR_STAGES = ["plan", "implement", "review"];

// A `uses:` of the action, not a comment that names it.
const ACTION_STEP = /^\s*(?:-\s+)?uses:\s*anthropics\/claude-code-action@/m;

/**
 * Whether the tag's static security audit still has a claude-code-action step:
 * its default harness runs there rather than on the Launcher, so until it
 * moves that run is not refused below `tried`, and doctor says no more than the
 * run does. Any other harness the audit runs is on the Launcher, which refuses.
 */
const auditOnAction = (snapshot) =>
  ACTION_STEP.test(snapshot.readFile(".github/workflows/security-audit-reusable.yml") ?? "");

// The first step of a reusable workflow that runs one harness names it so.
const WIRED = /^\s*wired=([a-z0-9-]+)\s*$/m;

/**
 * The one harness the tag's reusable workflow `file` runs, or null when it
 * names none and the tag's facts decide. harnesses.json lists a harness as soon
 * as any Stage runs it, so a Stage not yet wired for it still refuses the run.
 */
function wiredHarness(snapshot, file) {
  return WIRED.exec(snapshot.readFile(`.github/workflows/${file}`) ?? "")?.[1] ?? null;
}

const isHarnessName = (name) => HARNESS_NAMES.includes(name) || CUSTOM_NAME.test(name);

/** `REVIEW_RESPONSE` in `AGENT_KIT_REVIEW_RESPONSE_MODEL`. */
const stageVariable = (stage, setting) =>
  `AGENT_KIT_${stage.replaceAll("-", "_").toUpperCase()}_${setting}`;

/**
 * The pinned tag's harness facts, or null when the tag has no harnesses.json,
 * which means it predates harness choice. Throws when the file is not what
 * doctor can read. Its shape only grows, so unknown fields are ignored.
 */
export function readHarnessFacts(snapshot) {
  const text = snapshot.readFile(HARNESSES_PATH);
  if (text === null) return null;
  const data = JSON.parse(text);
  const readable = (h) =>
    isMapping(h) &&
    typeof h.displayName === "string" &&
    Array.isArray(h.secrets) &&
    h.secrets.every((s) => typeof s?.name === "string") &&
    Array.isArray(h.effortValues) &&
    typeof h.defaultModel === "string" &&
    isMapping(h.supportLevels);
  if (!isMapping(data?.harnesses) || !Object.values(data.harnesses).every(readable)) {
    throw new Error("a harness entry lacks a field doctor reads");
  }
  return data;
}

/**
 * Every repository variable's value as a workflow run sees it, by upper-case
 * name: the repository's, else the organization's.
 */
function listValues(github, repo, ownerType) {
  const values = new Map();
  const add = (endpoint, scope) => {
    for (const line of github.getLines(endpoint, ".variables[] | [.name, .value] | @json")) {
      const [name, value] = JSON.parse(line);
      values.set(String(name).toUpperCase(), { value: String(value), scope });
    }
  };
  let orgNote = null;
  if (ownerType === "Organization") {
    try {
      add(`repos/${repo}/actions/organization-variables`, "organization");
    } catch {
      orgNote =
        "Organization variables could not be read; a setting shown here may be set at the organization.";
    }
  }
  add(`repos/${repo}/actions/variables`, "repository");
  return { values, orgNote };
}

// One operand of an `a || b` chain: `vars.NAME` or a quoted string.
const OPERAND = /\s*(?:vars\.([A-Za-z_][A-Za-z0-9_]*)|'((?:[^']|'')*)')\s*(\|\||$)/y;

/**
 * What a Caller's `with:` value resolves to. It evaluates the form the example
 * Callers use, a chain of variables and quoted strings; anything else is
 * `unreadable`, never guessed at.
 * @returns {{ value: string, variable?: string, scope?: string, passed: boolean, reads: string[] } |
 *   { unreadable: string, why?: string }}
 */
function evaluate(raw, values) {
  if (raw === undefined || raw === null) return { value: "", passed: false, reads: [] };
  if (typeof raw !== "string") return { unreadable: JSON.stringify(raw) };
  const text = raw.trim();
  // A YAML alias or anchor, which the reader leaves unresolved.
  if (/^[*&]/.test(text)) return { unreadable: text };
  if (!text.includes("${{")) return { value: text, passed: true, reads: [] };
  const expression = /^\$\{\{([\s\S]*)\}\}$/.exec(text)?.[1].trim();
  if (!expression) return { unreadable: text };
  const operands = [];
  OPERAND.lastIndex = 0;
  let more = true;
  while (more) {
    const m = OPERAND.exec(expression);
    if (!m) return { unreadable: text };
    operands.push(m);
    more = m[3] === "||";
  }
  const reads = operands.filter((m) => m[1]).map((m) => m[1].toUpperCase());
  for (const [, variable, literal] of operands) {
    if (variable) {
      const set = values.get(variable.toUpperCase());
      if (set?.value) {
        return {
          value: set.value,
          variable: variable.toUpperCase(),
          scope: set.scope,
          passed: true,
          reads,
        };
      }
    } else if (literal) {
      return { value: literal.replaceAll("''", "'"), passed: true, reads };
    }
  }
  return { value: "", passed: true, reads };
}

const from = (setting) =>
  setting.variable
    ? `${setting.scope} variable ${setting.variable}`
    : // A literal, the last part of the chain or the whole value.
      setting.reads.length
      ? "the Caller's default"
      : "written in the Caller";

/**
 * Why a job's `with:`, as written, hides what it passes from doctor's reader,
 * or null. Read as "no inputs", it would check the job against claude-code.
 */
export function hiddenInputs(written) {
  const block = written?.with;
  if (block === undefined || block === null || block === "") {
    return written && "<<" in written
      ? "the job uses a merge key (<<), which may hold its `with:`"
      : null;
  }
  if (!isMapping(block)) {
    return `\`with:\` is not a block mapping doctor can read: ${JSON.stringify(block)}`;
  }
  return "<<" in block ? "`with:` uses a merge key (<<)" : null;
}

/** Each Caller job that runs a Stage, with its settings resolved. */
function stageJobs(callers, values, facts) {
  const jobs = [];
  for (const caller of callers) {
    // The jobs as written: `caller.jobs` reads an unparsed `with:` as empty.
    const written = parseYamlSubset(caller.text).jobs;
    for (const job of caller.jobs) {
      const stage = STAGE_OF[job.uses.file];
      if (!stage) continue;
      const hidden = hiddenInputs(written?.[job.name]);
      const input = (name) =>
        hidden ? { unreadable: name, why: hidden } : evaluate(job.with[name], values);
      const harness = input("harness");
      // The reusable workflow reads an empty harness as claude-code.
      const name = "unreadable" in harness ? null : harness.value || DEFAULT_HARNESS;
      const valid = name !== null && isHarnessName(name);
      jobs.push({
        stage,
        job,
        label: `${stage} (${caller.path}:${job.name})`,
        harness,
        model: input("model"),
        effort: input("effort"),
        name,
        valid,
        entry: valid && Object.hasOwn(facts.harnesses, name) ? facts.harnesses[name] : null,
        // Whether the Caller runs the Stage as the Factory's (`factory: true`, or the
        // Factory's own resolve reusable).
        factory: job.uses.file === FACTORY_REUSABLE || (!hidden && isFactoryJob(job)),
      });
    }
  }
  return jobs;
}

/** One check's result: a failure outranks a warning, which outranks a part left unchecked. */
function verdict(
  id,
  { failed = [], warned = [], unchecked = [], notes = [], fix = [] },
  summaries,
) {
  const status = failed.length
    ? "fail"
    : warned.length
      ? "warn"
      : unchecked.length
        ? "skip"
        : "pass";
  const count = { fail: failed, warn: warned, skip: unchecked, pass: [] }[status].length;
  const summary = status === "pass" ? summaries.pass : summaries[status](count);
  return result(id, TITLES[id], status, summary, {
    details: [...failed, ...warned, ...unchecked, ...notes],
    fix: [...new Set(fix)],
  });
}

const unreadableNote = (setting, what) =>
  `${what} unknown: ` +
  (setting.why ?? `doctor cannot evaluate ${JSON.stringify(setting.unreadable)}`);

function checkHarness(jobs) {
  const failed = [];
  const unchecked = [];
  const notes = [];
  for (const { label, harness, model, effort, name, valid, entry } of jobs) {
    let shownHarness;
    if ("unreadable" in harness) shownHarness = unreadableNote(harness, "harness");
    else {
      let source = harness.value ? from(harness) : "the reusable workflow's default";
      if (!harness.passed) {
        source = "default: the Caller passes no harness input, so no variable changes it";
      }
      shownHarness = `harness ${name} (${source})`;
    }
    let shownModel;
    if ("unreadable" in model) shownModel = unreadableNote(model, "model");
    else if (model.value) shownModel = `model ${model.value} (${from(model)})`;
    else if (entry) shownModel = `model ${entry.defaultModel} (${name}'s default model)`;
    else shownModel = "model empty (the harness's default)";
    let shownEffort;
    if ("unreadable" in effort) shownEffort = unreadableNote(effort, "effort");
    else if (effort.value) shownEffort = `effort ${effort.value} (${from(effort)})`;
    else shownEffort = "effort none (the model's own default)";
    const line = `${label}: ${shownHarness}; ${shownModel}; ${shownEffort}`;
    if (name !== null && !valid) {
      const accepted = `${HARNESS_NAMES.join(", ")} or custom:<name>`;
      failed.push(`${line} — not a harness: use ${accepted}`);
    } else if ([harness, model, effort].some((s) => "unreadable" in s)) unchecked.push(line);
    else notes.push(line);
  }
  return verdict(
    "stage-harness",
    { failed, unchecked, notes },
    {
      pass: `${jobs.length} Stage job(s) resolved.`,
      fail: (n) => `${n} Stage job(s) name an unknown harness.`,
      skip: (n) => `${n} Stage job(s) have a setting doctor could not resolve.`,
    },
  );
}

/** Why a job's harness has no facts to check it against. */
const noFacts = ({ label, name }) =>
  `${label}: not checked, as ${
    name === null ? "its harness could not be resolved" : `there are no facts for harness ${name}`
  }`;

/** The provider a `provider/model` id names, or undefined. */
const providerNamed = (model) => /^([^/]+)\/./.exec(model)?.[1];

/**
 * The secrets a Stage job's run reads. A harness's secrets are alternatives,
 * but where each names a `provider` (opencode's), the run reads only the one
 * the model's `provider/model` names: the Stage's model as the Caller
 * resolves it, else the harness's default. As the Deep scan workflow does, an
 * inherited AGENT_KIT_MODEL that names none of those providers gives way to
 * the default.
 * @returns {{ secrets: object[], provider?: string } | { unread: object } | { refused: string }}
 */
function secretsFor({ stage, model, entry }, values) {
  if (!entry.secrets.some((s) => typeof s.provider === "string")) return { secrets: entry.secrets };
  if ("unreadable" in model) return { unread: model };
  const of = (id) => {
    const provider = providerNamed(id);
    return { provider, secrets: entry.secrets.filter((s) => s.provider === provider) };
  };
  const found = of(model.value || entry.defaultModel);
  if (found.secrets.length) return found;
  const inherited =
    !values.get(stageVariable(stage, "MODEL"))?.value &&
    model.value.toLowerCase() === values.get("AGENT_KIT_MODEL")?.value.toLowerCase();
  const fallback = inherited ? of(entry.defaultModel) : found;
  if (fallback.secrets.length) return fallback;
  return {
    refused: `its model names no provider ${entry.displayName} runs on, so the run is refused`,
  };
}

/** The names of `secrets`, the one to set first leading. */
function preferredSecrets(stage, secrets) {
  const names = secrets.map((s) => s.name);
  // The Deep scan's supported path is the API key, not a subscription token.
  if (stage !== "deep-scan") return names;
  return [...names].sort(
    (a, b) => Number(b === "anthropic_api_key") - Number(a === "anthropic_api_key"),
  );
}

/**
 * One Stage job's model credential, judged: the one rule `stage-credential` and the "still to set"
 * list of `factory setup` share, so they cannot disagree.
 * @returns {{ state: "ok" } |
 *   { state: "unchecked", text: string } |
 *   { state: "failed", text: string, notes?: string[], secret?: string, secrets?: string[] }}
 *   `secret` is the one to set (a Caller job's own name for it), `secrets` the inputs the harness accepts
 */
function judgeCredential(item, { values, isSet, orgNote }) {
  const { stage, label, job, name, entry } = item;
  if (!entry) return { state: "unchecked", text: noFacts(item) };
  if (job.secretsUnsupported) {
    return { state: "unchecked", text: `${label}: not checked: ${job.secretsUnsupported}` };
  }
  const read = secretsFor(item, values);
  if ("unread" in read) {
    return {
      state: "unchecked",
      text: `${label}: not checked: ${unreadableNote(read.unread, "model")}`,
    };
  }
  if ("refused" in read) return { state: "failed", text: `${label}: ${read.refused}` };
  const accepted = preferredSecrets(stage, read.secrets);
  // Each accepted input the job passes, with the secrets that fill it.
  const passed = accepted.flatMap((input) => {
    if (job.secrets === "inherit") return [{ input, names: [input.toUpperCase()] }];
    const key = Object.keys(job.secrets).find((k) => k.toLowerCase() === input.toLowerCase());
    const names = key === undefined ? [] : secretNames(job.secrets[key]);
    return names.length ? [{ input, names }] : [];
  });
  const set = passed.flatMap((p) => p.names.find(isSet) ?? []);
  // The Deep scan on claude-code takes exactly one of its two credentials.
  if (stage === "deep-scan" && name === "claude-code" && set.length > 1) {
    return {
      state: "failed",
      text:
        `${label}: two model credentials set: ${set.join(" and ")}; every run fails. ` +
        "Delete one: the API key is the supported path.",
    };
  }
  if (set.length) return { state: "ok" };
  // What it passes may be set where doctor could not look.
  if (passed.length && orgNote) {
    const names = passed.flatMap((p) => p.names).join(" or ");
    return {
      state: "unchecked",
      text: `${label}: not checked: ${names} is not among the secrets doctor could list`,
    };
  }
  const secret = passed[0]?.names[0] ?? accepted[0].toUpperCase();
  const notes = read.secrets
    .filter((s) => typeof s.whereToGet === "string")
    .map((s) => `${s.name}: ${s.whereToGet}`);
  return {
    state: "failed",
    secret,
    secrets: accepted,
    notes,
    text:
      `${label}: harness ${name}${read.provider ? ` on a ${read.provider}/ model` : ""} needs ` +
      `${accepted.join(" or ")}, passed by the Caller job and set` +
      (passed.length
        ? ""
        : `; pass it in the Caller job: ${accepted[0]}: \${{ secrets.${secret} }}`),
  };
}

function checkCredential({ jobs, values, github, repo, ownerType }) {
  const ID = "stage-credential";
  let listed;
  try {
    listed = listNames(github, repo, "secret", ownerType);
  } catch (err) {
    return result(ID, TITLES[ID], "skip", `Could not list repository secrets: ${err.message}`);
  }
  const isSet = (name) => listed.names.has(name.toUpperCase());
  const failed = [];
  const unchecked = [];
  const fix = [];
  const notes = [];
  for (const item of jobs) {
    const judged = judgeCredential(item, { values, isSet, orgNote: listed.orgNote });
    if (judged.state === "ok") continue;
    if (judged.state === "unchecked") {
      unchecked.push(judged.text);
      continue;
    }
    failed.push(judged.text);
    if (judged.secret === undefined) continue;
    notes.push(...judged.notes);
    // No --body: gh prompts for the value, so it never lands in shell history.
    const wanted = setCommand("secret", judged.secret, repo);
    if (wanted.cmd) fix.push(wanted.cmd);
    else notes.push(wanted.note);
  }
  if ((failed.length || unchecked.length) && listed.orgNote) notes.push(listed.orgNote);
  return verdict(
    ID,
    { failed, unchecked, notes: [...new Set(notes)], fix },
    {
      pass: "Each Stage job passes a secret its harness accepts, and it is set.",
      fail: (n) => `${n} Stage job(s) fail on their model credential.`,
      skip: (n) => `${n} Stage job(s) were not checked.`,
    },
  );
}

/** The Stage's name as the Factory and its setup call it (the implement reusable is the build Stage). */
const FACTORY_STAGE = { implement: "build", "security-audit": "security" };

/**
 * What each Factory Stage (a Caller job with `factory: true`, or `factory-resolve`) still needs, for the "still to set"
 * list of `factory setup` and the live-run wizard. It is `stage-credential`'s own judgement
 * (the same Caller parsing, the same `evaluate` chain, the same harness facts), asked of the Factory
 * jobs only. A model key is never read: only the names of the secrets the login can list.
 * @returns {{ listed: false, reason: string } |
 *   { listed: true, orgNote: string | null, stages: { stage: string, label: string, harness: string | null,
 *     source: string, status: "ok" | "missing" | "unchecked", secret?: string, accepted?: string[], text?: string }[] }}
 */
export function factoryStageNeeds({ github, repo, ownerType, callers, facts }) {
  let values;
  try {
    values = listValues(github, repo, ownerType).values;
  } catch (err) {
    return { listed: false, reason: `repository variables could not be read: ${err.message}` };
  }
  let listed;
  try {
    listed = listNames(github, repo, "secret", ownerType);
  } catch (err) {
    return { listed: false, reason: `repository secrets could not be listed: ${err.message}` };
  }
  const isSet = (name) => listed.names.has(name.toUpperCase());
  const stages = stageJobs(callers, values, facts)
    .filter((item) => item.factory)
    .map((item) => {
      const judged = judgeCredential(item, { values, isSet, orgNote: listed.orgNote });
      const base = {
        stage: FACTORY_STAGE[item.stage] ?? item.stage,
        label: item.label,
        harness: item.name,
        source: "unreadable" in item.harness ? "unknown" : from(item.harness),
      };
      if (judged.state === "ok") return { ...base, status: "ok" };
      if (judged.state === "unchecked") return { ...base, status: "unchecked", text: judged.text };
      return {
        ...base,
        status: "missing",
        secret: judged.secret,
        accepted: judged.secrets,
        text: judged.text,
      };
    });
  return { listed: true, orgNote: listed.orgNote, stages };
}

function checkEffort(jobs, values) {
  const failed = [];
  const warned = [];
  const unchecked = [];
  const global = values.get("AGENT_KIT_EFFORT")?.value ?? "";
  for (const item of jobs) {
    const { stage, label, effort, entry } = item;
    if (!entry) {
      unchecked.push(noFacts(item));
      continue;
    }
    if ("unreadable" in effort) {
      unchecked.push(`${label}: ${unreadableNote(effort, "effort")}`);
      continue;
    }
    // As the reusable workflows tell it: the Stage has no effort variable of
    // its own, and what it got is AGENT_KIT_EFFORT (`==` ignores case).
    const inherited =
      !values.get(stageVariable(stage, "EFFORT"))?.value &&
      effort.value.toLowerCase() === global.toLowerCase();
    const found = effortFor(entry, { effort: effort.value, inherited });
    if ("refused" in found) failed.push(`${label}: ${found.refused}`);
    else if (found.log) warned.push(`${label}: ${found.log}`);
  }
  return verdict(
    "stage-effort",
    { failed, warned, unchecked },
    {
      pass: "Every Stage's effort is accepted.",
      fail: (n) => `${n} Stage job(s) set an effort their harness does not accept.`,
      warn: (n) => `${n} Stage job(s) drop the inherited AGENT_KIT_EFFORT.`,
      skip: (n) => `${n} Stage job(s) were not checked.`,
    },
  );
}

function checkModel(jobs, values, repo) {
  const warned = [];
  const unchecked = [];
  const fix = [];
  const global = values.get("AGENT_KIT_HARNESS")?.value || DEFAULT_HARNESS;
  for (const { stage, label, model, name, valid } of jobs) {
    if (!valid || "unreadable" in model) {
      unchecked.push(`${label}: not checked, as its harness or model could not be resolved`);
      continue;
    }
    const own = stageVariable(stage, "MODEL");
    if (model.variable !== "AGENT_KIT_MODEL" || values.get(own)?.value || name === global) continue;
    warned.push(
      `${label}: AGENT_KIT_MODEL reaches this Stage on ${name}, while the global harness is ` +
        `${global}: set ${own} to a ${name} model`,
    );
    if (NAME_PATTERN.test(own)) fix.push(command("gh", "variable", "set", own, "--repo", repo));
  }
  return verdict(
    "stage-model",
    { warned, unchecked, fix },
    {
      pass: "AGENT_KIT_MODEL reaches no Stage on another harness.",
      warn: (n) => `AGENT_KIT_MODEL reaches ${n} Stage job(s) on another harness.`,
      skip: (n) => `${n} Stage job(s) were not checked.`,
    },
  );
}

function checkSupport(jobs, snapshot) {
  const { tag } = snapshot;
  const failed = [];
  const unchecked = [];
  const notes = [];
  for (const item of jobs) {
    const { stage, label, name, valid, entry } = item;
    if (!valid) {
      unchecked.push(noFacts(item));
      continue;
    }
    if (name === "cursor" && !CURSOR_STAGES.includes(stage)) {
      failed.push(`${label}: Cursor CLI runs only plan, implement and review`);
      continue;
    }
    if (!entry && name.startsWith("custom:")) {
      failed.push(
        `${label}: ${tag} runs no ${name} harness: its reusable workflows run no Custom harness, so the run is refused: ` +
          "run it with agent-kit stage or agent-kit deep-scan, in your own step or by hand",
      );
      continue;
    }
    if (!entry) {
      failed.push(`${label}: ${tag} runs no ${name} harness, so the run is refused`);
      continue;
    }
    const wired = wiredHarness(snapshot, item.job.uses.file);
    // A pair with no level keeps its own reason, below.
    if (wired !== null && wired !== name && entry.supportLevels[stage]?.level) {
      failed.push(`${label}: ${tag}'s ${stage} Stage runs only ${wired}, so the run is refused`);
      continue;
    }
    // A tag whose workflow names no one harness says per pair which it runs.
    if (
      wired === null &&
      entry.supportLevels[stage]?.level &&
      entry.supportLevels[stage].wired === false
    ) {
      failed.push(`${label}: ${tag}'s ${stage} Stage does not run ${name}, so the run is refused`);
      continue;
    }
    if (
      stage === "security-audit" &&
      name === DEFAULT_HARNESS &&
      entry.supportLevels[stage]?.level === "documented" &&
      auditOnAction(snapshot)
    ) {
      notes.push(
        `${label}: ${entry.displayName} on the ${stage} Stage is at Support Level documented, ` +
          `below tried: the run is refused once the audit moves to the Launcher, and ${tag}'s has not`,
      );
      continue;
    }
    const found = supportFor(entry, { stage });
    if (found.refused !== undefined) failed.push(`${label}: ${found.refused}`);
    else if (found.warning !== undefined) notes.push(`${label}: ${found.warning}`);
  }
  return verdict(
    "stage-support",
    { failed, unchecked, notes },
    {
      pass: "Every Stage may run on its harness.",
      fail: (n) => `${n} Stage job(s) are refused on their harness.`,
      skip: (n) => `${n} Stage job(s) were not checked.`,
    },
  );
}

/**
 * Whether the workflow's claude-code-action step takes the Claude GitHub App's
 * token: it does unless the step is given a `github_token` of its own (the job
 * token), without which the action exchanges OIDC for the App's. Text that
 * cannot be read is assumed to.
 * @param {string | null} text
 */
export function actionUsesClaudeApp(text) {
  if (text === null) return true;
  const start = text.search(/^[ \t]*(?:-[ \t]+)?uses:[ \t]*anthropics\/claude-code-action@/m);
  if (start === -1) return true;
  const lines = text.slice(start).split("\n");
  const indentOf = (line) => /^(\s*)/.exec(line)[1].length;
  // The step's own lines: up to the next line at or left of its list dash.
  const first = lines[0];
  const dash = first.trimStart().startsWith("- ") ? indentOf(first) : indentOf(first) - 2;
  const own = [first];
  for (const line of lines.slice(1)) {
    if (line.trim() !== "" && indentOf(line) <= dash) break;
    own.push(line);
  }
  return !/^\s+github_token:/m.test(own.join("\n"));
}

/**
 * Whether a tag's implement reusable workflow runs on claude-code-action with
 * the Claude GitHub App's token, as tags before v1.0.0-beta.20 do. A workflow
 * that cannot be read is assumed to, the safe side for an old tag.
 * @param {string | null | undefined} text the tag's agent-implement-reusable.yml
 */
export function implementNeedsClaudeApp(text) {
  if (text === null || text === undefined) return true;
  return ACTION_STEP.test(text) && actionUsesClaudeApp(text);
}

/**
 * Which Stage jobs run on claude-code-action, by `<path>:<job>`: those on
 * claude-code, or on a harness doctor cannot resolve, whose workflow at the
 * pinned tag has an action step. What cannot be read is assumed to. A
 * Factory's build (an implement job with `factory: true`) never does: it runs
 * on the Launcher whatever its harness. With `app`, only those whose action
 * step takes the Claude GitHub App's token.
 * @returns {Map<string, boolean | "unknown">} "unknown" (truthy) where the harness
 *   could not be read
 */
export function actionJobs({ github, repo, ownerType, callers, snapshot, app = false }) {
  let values = null;
  try {
    values = listValues(github, repo, ownerType).values;
  } catch {
    // Every harness stays unresolved.
  }
  const found = new Map();
  for (const caller of callers) {
    const written = parseYamlSubset(caller.text).jobs;
    for (const job of caller.jobs) {
      const stage = STAGE_OF[job.uses.file];
      if (!stage) continue;
      const where = `${caller.path}:${job.name}`;
      if (stage === "implement" && isFactoryJob(job)) {
        found.set(where, false);
        continue;
      }
      const harness =
        values === null || hiddenInputs(written?.[job.name])
          ? { unreadable: "harness" }
          : evaluate(job.with.harness, values);
      const claude = "unreadable" in harness || [DEFAULT_HARNESS, ""].includes(harness.value);
      const text = snapshot?.readFile(`.github/workflows/${job.uses.file}`) ?? null;
      const action =
        claude && (text === null || ACTION_STEP.test(text)) && (!app || actionUsesClaudeApp(text));
      // "unknown": the harness could not be read, so the job may be on either path.
      const unread = "unreadable" in harness;
      found.set(where, action && unread ? "unknown" : action);
    }
  }
  return found;
}

/**
 * The five harness checks against the pinned tag's facts, and the Custom
 * harness check where the repository names or holds one.
 * @param {{ github: object, repo: string, ownerType: string, callers: object[], facts: object,
 *   snapshot: { tag: string, readFile: (path: string) => string | null },
 *   root: string, defaultBranch: string }} opts
 * @returns {object[]}
 */
export function checkStages({
  github,
  repo,
  ownerType,
  callers,
  facts,
  snapshot,
  root,
  defaultBranch,
}) {
  const skipEach = (reason, details = []) =>
    STAGE_CHECKS.map(([id, title]) => result(id, title, "skip", reason, { details }));
  let listed;
  try {
    listed = listValues(github, repo, ownerType);
  } catch (err) {
    return skipEach(`Could not list repository variables: ${err.message}`);
  }
  const { values, orgNote } = listed;
  const jobs = stageJobs(callers, values, facts);
  const unread = callers
    .filter((c) => c.parseIncomplete)
    .map((c) => `${c.path}: ${c.parseIncomplete}`);
  const custom = checkCustomHarness({
    github,
    repo,
    root,
    defaultBranch,
    named: [...jobs.map((j) => j.name ?? ""), ...harnessVariableValues(values)],
    snapshot,
  });
  if (jobs.length === 0) return [...skipEach("No Caller job runs a Stage.", unread), ...custom];
  const results = [
    checkHarness(jobs),
    checkCredential({ jobs, values, github, repo, ownerType }),
    checkEffort(jobs, values),
    checkModel(jobs, values, repo),
    checkSupport(jobs, snapshot),
    ...custom,
  ];
  // A pass is never reported for what doctor could not read: part of a Caller,
  // or organization variables that may change what a Stage resolves to.
  const extra = [...unread, ...(orgNote ? [orgNote] : [])];
  if (!extra.length) return results;
  return results.map((r) => ({
    ...r,
    ...(r.status === "pass"
      ? { status: "skip", summary: "Some Callers or variables could not be read." }
      : {}),
    details: [...r.details, ...extra],
  }));
}

/**
 * For a tag from before harness choice: warn about every harness variable that
 * is set, since nothing at the tag reads it.
 * @returns {object[]} none when no harness variable is set
 */
export function checkHarnessVariables({ github, repo, ownerType, tag }) {
  const ID = "harness-variables";
  const TITLE = "Harness variables are read by the pinned tag";
  let listed;
  try {
    listed = listNames(github, repo, "variable", ownerType);
  } catch (err) {
    return [result(ID, TITLE, "skip", `Could not list repository variables: ${err.message}`)];
  }
  const set = [...listed.names].filter((n) => /^AGENT_KIT_(?:[A-Z_]+_)?HARNESS$/.test(n)).sort();
  if (set.length === 0) {
    return listed.orgNote ? [result(ID, TITLE, "skip", listed.orgNote)] : [];
  }
  return [
    result(ID, TITLE, "warn", `${set.length} harness variable(s) set, which ${tag} ignores.`, {
      details: set.map(
        (name) => `${name} is ignored by ${tag}, which runs every Stage on claude-code`,
      ),
    }),
  ];
}
