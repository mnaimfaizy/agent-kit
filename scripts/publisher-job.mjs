// The install rules for a publication job, the confidential publisher
// profile of the inventory suite (scripts/cli-install-sites.static.test.mjs).
// They read a workflow's text, with the words of rule 5 from
// workflow-credentials.mjs: they do not show that a platform keeps a job's
// steps apart, that the dedicated App minted its token, or that the installed
// package is the one qualified (docs/design/confidential-publisher.md). A form
// they cannot read is a problem, so a job passes only as written here.

import { CREDENTIAL_VARS } from "../cli/src/deep-scan/credential-names.mjs";
import { isMapping, parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import { Refusal, TEMPLATES, isCheckText, regionsOf, render } from "./cli-resolver.mjs";
import {
  UNREADABLE,
  actionOf,
  credentialsIn,
  dropsCredentials,
  expressionsIn,
  isWriteCapable,
  jobCredentials,
  readingProblems,
  stepCredentials,
} from "./workflow-credentials.mjs";

export const REPORTING_TOKEN = "AGENT_KIT_REPORTING_TOKEN";
export const TRANSFER_IDENTITIES = "AGENT_KIT_TRANSFER_IDENTITIES";
const PUBLISHER_NAMES = [REPORTING_TOKEN, TRANSFER_IDENTITIES];
export const DEFAULT_BRANCH = "${{ github.event.repository.default_branch }}";

// The publisher's step 2 (docs/design/confidential-publisher.md).
const FACTORY_NAMES = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "AGENT_KIT_APP_PRIVATE_KEY",
  ...CREDENTIAL_VARS,
]);
const KIT_TOKEN = /^AGENT_KIT_[A-Z0-9_]*_TOKEN$/;

/** A Factory credential name, in any case: the publisher refuses to start with one set. */
export function isFactoryCredentialName(name) {
  const upper = String(name).toUpperCase();
  return FACTORY_NAMES.has(upper) || (KIT_TOKEN.test(upper) && upper !== REPORTING_TOKEN);
}

const MARKER = /^\s*# generated:cli-resolver:[a-z]+(?:-[a-z]+)*\s*$/;
const MARKER_LIKE = /generated\s*:\s*cli[-_ ]?resolver/i;
const GIT_ARCHIVE = /\bgit\b[^\n]*\barchive\b/;
const STATUS_FUNCTION = /\b(always|failure|cancelled)\s*\(/gi;
const MENTIONS_CLI = /agent-kit|node_modules\/@mnaimfaizy/i;
// The verifier's `check` of the installed folder, which the design page's
// caller runs before the secrets are reachable and after use: it reads the
// folder and runs nothing of the CLI. The options are the ones the verifier's
// `check` requires, each once, in any order.
const VERIFIER_CHECK =
  /^node "(\$RUNNER_TEMP\/(?:[\w-]+\/)*scripts\/verify-cli-package\.mjs)" check((?: --[a-z0-9-]+ "[^"\s]*")+)$/;
const UNDER_TEMP = /^\$RUNNER_TEMP(?:\/(?!\.{1,2}(?:\/|$))[\w.-]+)+$/;
const VERIFIER_OPTIONS = {
  expected: UNDER_TEMP,
  "expected-sha256": /^(?:[0-9a-f]{64}|\$[A-Za-z_]\w*|\$\{[A-Za-z_]\w*\})$/,
  prefix: UNDER_TEMP,
};

/** Whether `line` is the verifier's `check` and nothing else. */
function isVerifierCheck(line) {
  const m = VERIFIER_CHECK.exec(line);
  // A verifier inside the installed folder would be the CLI's own code.
  if (!m || MENTIONS_CLI.test(m[1])) return false;
  const seen = new Set();
  for (const [, name, value] of m[2].matchAll(/ --([a-z0-9-]+) "([^"]*)"/g)) {
    if (!Object.hasOwn(VERIFIER_OPTIONS, name) || seen.has(name)) return false;
    if (!VERIFIER_OPTIONS[name].test(value)) return false;
    seen.add(name);
  }
  return seen.size === Object.keys(VERIFIER_OPTIONS).length;
}

/** `text` with each line that ends in `\` joined to the next. */
function joinContinued(text) {
  return String(text).replace(/[ \t]*\\\n[ \t]*/g, " ");
}

// The lines of the execution template around its region, which name the CLI
// without running it but for `--version`.
const INSTALL_LINES = [
  /^prefix="\$RUNNER_TEMP\/[\w-]+"$/,
  /^echo "bin=\$prefix\/bin\/agent-kit" >> "\$GITHUB_OUTPUT"$/,
  /^"\$prefix\/bin\/agent-kit" --version$/,
  /^"\$prefix\/bin\/agent-kit" --version > "\$RUNNER_TEMP\/kit-version"$/,
];

// The lines of a step that holds a check region, around that region. Without
// the first, a failed command in the region would not end the step.
const CHECK_OPENS = "set -euo pipefail";
const CHECK_PASSED = 'echo "checked=true" >> "$GITHUB_OUTPUT"';

/**
 * What is wrong with a step whose `run` holds a check region, or null. The
 * region holds exactly a text of the resolver, which this file has no copy of.
 */
function checkRegionProblem(run, checks) {
  const found = regionsIn(run);
  if (found.length !== 1) return "holds markers that are not those of one region";
  const [region] = found;
  if (!checks.has(region.name)) {
    return `has a region, ${region.name}, that the inventory does not list as a check`;
  }
  if (!isCheckText(region.name, region.body)) {
    return `has a region, ${region.name}, that holds no check text of the resolver`;
  }
  const lines = run.split("\n").map((l) => l.trim());
  const around = (part) => part.filter((l) => l !== "");
  const opens = around(lines.slice(0, region.open));
  const closes = around(lines.slice(region.close + 1));
  if (opens.length !== 1 || opens[0] !== CHECK_OPENS) {
    return `does not start with \`${CHECK_OPENS}\` alone before its check region`;
  }
  if (closes.length > 1 || (closes.length === 1 && closes[0] !== CHECK_PASSED)) {
    return "holds another line after its check region than the one of its output";
  }
  return null;
}

// The reporting policy's path holds the CLI's name. Two places may name it,
// each only as written here: the option of the publisher's own command, and
// one line of the step with the id `facts`, which reads the policy the run was
// admitted under from Git.
const POLICY_OPTION =
  ' security publish --policy-file "$GITHUB_WORKSPACE/.github/agent-kit/reporting-policy.json"';
const FACTS_STEP = "facts";
const FACTS_LINE =
  'git show "$TRUSTED_SHA:.github/agent-kit/reporting-policy.json" > "$RUNNER_TEMP/admitted-policy.json"';

/** The regions of a step's `run`, or none where the resolver refuses its markers. */
function regionsIn(run) {
  try {
    return regionsOf("the step", String(run));
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    return [];
  }
}

/**
 * Whether the step checks an installed package, which no install step does. A
 * held install and a held check differ in their region's name alone.
 */
const isCheck = (step, checks) =>
  regionsIn(step.run).some(
    ({ name, body }) =>
      checks.has(name) ||
      (isCheckText(name, body) && body !== render(TEMPLATES.held, { mode: "held", region: name })),
  );

/** The step with its region's lines left out. */
function withoutRegion(step) {
  const lines = String(step.run).split("\n");
  const [region] = regionsIn(step.run);
  return { ...step, run: lines.filter((_, i) => i < region.open || i > region.close).join("\n") };
}

/** The step's `run` without the path of the policy the publisher's command is given. */
function withoutPolicyOption(run) {
  const [before, after, ...more] = run.split(POLICY_OPTION);
  if (after === undefined || more.length || !/^(?:\s|$)/.test(after)) return run;
  // The option belongs to a command that is a variable alone on its line, and
  // no argument of the line before it.
  if (!/(?:^|\n)[ \t]*"\$\w+"$/.test(joinContinued(before))) return run;
  return `${before} security publish${after}`;
}

/** Whether all that names the CLI in `step` is the one line of the facts step. */
function isFactsRead(step) {
  if (step.id !== FACTS_STEP) return false;
  const named = (lines) => lines.map((l) => l.trim()).filter((l) => MENTIONS_CLI.test(l));
  // Joined too, so that it is no argument of the line before it.
  return [String(step.run).split("\n"), joinContinued(step.run).split("\n")].every(
    (lines) => named(lines).length === 1 && named(lines)[0] === FACTS_LINE,
  );
}

/** The names of a step's own output references in `text`: `steps.<id>` with any key. */
function stepRefs(text, id) {
  const out = [];
  for (const e of expressionsIn(text).expressions) {
    const re = /\bsteps\s*(?:\.\s*([\w-]+)|\[\s*'([^']*)'\s*\]|\[)/gi;
    for (const m of e.matchAll(re)) {
      const name = m[1] ?? m[2];
      // A key that is no literal could name the install step.
      if (name === undefined || name.toLowerCase() === String(id).toLowerCase()) out.push(e);
    }
  }
  return out;
}

/**
 * Whether `text` declares the secret `name` once, as a block that says
 * `required: false`. Read from the text, since a reader keeps the last of two
 * equal keys and drops a value's quotes.
 */
function declaresOptional(text, name) {
  const lines = String(text).split("\n");
  const indent = (l) => l.length - l.trimStart().length;
  const heads = lines.flatMap((l, i) => (l.trim() === `${name}:` ? [i] : []));
  if (heads.length !== 1) return false;
  const [head] = heads;
  const body = lines.slice(head + 1);
  const end = body.findIndex((l) => l.trim() !== "" && indent(l) <= indent(lines[head]));
  const required = (end < 0 ? body : body.slice(0, end)).filter((l) => /^\s*required\b/.test(l));
  return required.length === 1 && required[0].trim() === "required: false";
}

/** Every string under `value`, with its path. */
function strings(value, at, out = []) {
  if (typeof value === "string") out.push([at, value]);
  else if (Array.isArray(value)) value.forEach((x, i) => strings(x, `${at}[${i}]`, out));
  else if (isMapping(value)) {
    for (const [k, x] of Object.entries(value)) {
      out.push([`${at}.${k}`, k]);
      strings(x, `${at}.${k}`, out);
    }
  }
  return out;
}

const BIN = (id) =>
  new RegExp(
    String.raw`^\s*\$\{\{\s*steps\.${id.replace(/[-]/g, "\\-")}\.outputs\.bin\s*\}\}\s*$`,
    "i",
  );

/**
 * How a step other than the install step uses the installed CLI: `null` when
 * it names neither the install step nor the CLI, `"publish"` when its `env`
 * holds the CLI's path under one name, read nowhere else in the step, and its
 * `run` runs that path once, as `security publish`, else a reason. A step
 * whose only lines that name the CLI are the verifier's `check`, or the facts
 * step's one line, uses none.
 */
function useOf(step, installId) {
  const all = strings(step, "step");
  const refs = installId === null ? [] : all.flatMap(([, s]) => stepRefs(s, installId));
  // Only a step that holds the CLI's path can be the publish step.
  const read = ([at, s]) => (at === "step.run" && refs.length ? withoutPolicyOption(s) : s);
  // A step's `name` and `id` run nothing.
  const names = all.filter(
    ([at, s]) =>
      !at.startsWith("step.uses") &&
      at !== "step.name" &&
      at !== "step.id" &&
      MENTIONS_CLI.test(read([at, s])),
  );
  if (refs.length === 0 && names.length === 0) return null;
  if (refs.length === 0 && names.every(([at]) => at === "step.run")) {
    if (isFactsRead(step)) return null;
    const cli = joinContinued(step.run)
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => !l.startsWith("#") && MENTIONS_CLI.test(l));
    if (cli.every(isVerifierCheck)) return null;
  }
  if (names.length) return `names the CLI at ${names[0][0]}`;
  const env = isMapping(step.env) ? step.env : {};
  const keys = Object.keys(env).filter(
    (k) => installId !== null && BIN(installId).test(String(env[k])),
  );
  if (keys.length !== 1 || refs.length !== 1) {
    return "reads the install step's outputs other than as one `env` value of its path";
  }
  const key = keys[0];
  const run = typeof step.run === "string" ? step.run : "";
  const word = new RegExp(String.raw`(?<![\w])${key}(?![\w])`);
  // Every whole-word use counts, as `printenv KEY` or `${!n}` with `n=KEY` read the path too.
  const uses = [...run.matchAll(new RegExp(word.source, "g"))];
  const elsewhere = all.filter(
    ([at, s]) => at !== "step.run" && at !== `step.env.${key}` && word.test(s),
  );
  if (uses.length === 0 || elsewhere.length) return `reads ${key} other than in its run`;
  const lines = run.split("\n").filter((l) => word.test(l));
  const command = new RegExp(
    String.raw`^\s*"?\$(?:\{${key}\}|${key})"?\s+security\s+publish(?:\s|$)`,
  );
  const runs = lines.filter((l) => command.test(l));
  if (runs.length > 1 || (runs.length === 1 && uses.length > runs.length)) {
    return runs.length > 1 ? "twice" : `reads ${key} other than as the command`;
  }
  if (runs.length === 0) return `runs ${key} other than as \`security publish\``;
  return "publish";
}

/**
 * The rules of a confidential publisher job (the issue's rule 6, in
 * docs/design/cli-resolver.md) that the job `jobId` of the workflow `text`
 * breaks, each as `{ rule, message }`, with `rule` from 1 to 6, or
 * `unreadable` for a form the rules cannot read. `checkRegions` are the names
 * of the regions that the inventory lists as checks.
 */
export function publisherJobProblems(text, jobId, checkRegions) {
  const known = new Set(checkRegions);
  const out = [];
  const add = (rule, message) => out.push({ rule, message });
  let wf;
  try {
    wf = parseYamlSubset(text);
  } catch (e) {
    add("unreadable", `the workflow cannot be read: ${e.message}`);
    return out;
  }
  for (const p of readingProblems(text, wf)) {
    add("unreadable", `${p.line === null ? "the workflow" : `line ${p.line}`} holds ${p.why}`);
  }
  const job = wf?.jobs?.[jobId];
  if (!isMapping(job) || !Array.isArray(job.steps) || !job.steps.every(isMapping)) {
    add("unreadable", `job ${jobId} has no list of steps written as mappings`);
    return out;
  }
  const steps = job.steps;
  const named = (i) => steps[i].id ?? steps[i].name ?? `step ${i + 1}`;

  // Rule 3 finds the install step, which rules 1, 4, 5 and 6 read from.
  const regions = steps.map(
    (s) =>
      String(s.run ?? "")
        .split("\n")
        .filter((l) => MARKER_LIKE.test(l) && MARKER.test(l)).length,
  );
  const holding = regions.flatMap((n, i) => (n ? [i] : []));
  const odd = steps.flatMap((s, i) =>
    strings(s, "step").some(([at, v]) => MARKER_LIKE.test(v) && !(at === "step.run")) ? [i] : [],
  );
  let install = null;
  const checks = holding.slice(1);
  const wrong = checks.flatMap((i) => {
    const problem = checkRegionProblem(String(steps[i].run), known);
    return problem === null ? [] : [`the step \`${named(i)}\` ${problem}`];
  });
  if (holding.length === 0 || regions[holding[0]] !== 1 || odd.length || wrong.length) {
    add(
      3,
      `job ${jobId} has ${regions.reduce((a, b) => a + b, 0)} Resolver regions in ${holding.length} steps; the install step holds one of its own, and each step after it that holds one is a check${wrong.map((w) => `; ${w}`).join("")}`,
    );
  } else if (isCheck(steps[holding[0]], known)) {
    add(3, `the first region of job ${jobId} is a check, and no install comes before it`);
  } else {
    install = holding[0];
    const step = steps[install];
    if (GIT_ARCHIVE.test(joinContinued(step.run))) {
      add(3, `the install step \`${named(install)}\` holds a git-archive form`);
    }
    if (!isMapping(step.env) || !Object.hasOwn(step.env, "TRUSTED_SHA")) {
      add(3, `the install step \`${named(install)}\`'s \`env\` does not set TRUSTED_SHA`);
    }
  }

  // Rule 2.
  const first = steps[0];
  if (actionOf(first) !== "actions/checkout") {
    add(2, `the first step of job ${jobId} is not actions/checkout`);
  } else {
    const w = isMapping(first.with) ? first.with : {};
    if (String(w.ref ?? "").trim() !== DEFAULT_BRANCH || Object.hasOwn(w, "repository")) {
      add(
        2,
        `the checkout does not take the default branch alone (\`ref: ${DEFAULT_BRANCH}\`, no \`repository\`)`,
      );
    }
    if (!dropsCredentials(first)) add(2, "the checkout does not set `persist-credentials: false`");
  }

  // Rule 1. Without the install step, what runs the CLI cannot be told from
  // what installs it, so rules 1 and 5 wait for rule 3.
  const installId =
    install === null || steps[install].id === undefined ? null : String(steps[install].id);
  let publish = null;
  const runs = [];
  steps.forEach((s, i) => {
    if (install === null) return;
    if (i === install) {
      const lines = String(s.run ?? "").split("\n");
      const open = lines.findIndex((l) => MARKER.test(l));
      const close = lines.findIndex((l, j) => j > open && MARKER_LIKE.test(l));
      lines.forEach((l, j) => {
        if (j >= open && j <= close) return;
        const t = l.trim();
        if (t.startsWith("#") || !MENTIONS_CLI.test(t)) return;
        if (!INSTALL_LINES.some((re) => re.test(t)))
          runs.push([i, `the install step runs \`${t}\``]);
      });
      return;
    }
    // What the region holds is known; what else the step names is not.
    const use = useOf(checks.includes(i) ? withoutRegion(s) : s, installId);
    if (use === "publish") runs.push([i, "publish"]);
    else if (use === "twice") runs.push([i, "publish"], [i, "publish"]);
    else if (use !== null) runs.push([i, `the step \`${named(i)}\` ${use}`]);
  });
  const publishes = runs.filter(([, r]) => r === "publish");
  const others = runs.filter(([, r]) => r !== "publish");
  if (install !== null && runs.length === 0) add(1, `job ${jobId} does not run the installed CLI`);
  else if (publishes.length > 1)
    add(1, `job ${jobId} runs \`security publish\` ${publishes.length} times`);
  for (const [, r] of others)
    add(1, `${r}; the job runs the installed CLI once, as \`security publish\``);
  if (publishes.length === 1 && others.length === 0) publish = publishes[0][0];

  // Rule 4.
  if (isWriteCapable(wf, job)) {
    add(4, `the token of job ${jobId} is write-capable, and the checkout is given it`);
  }
  const before = install === null ? [] : steps.slice(0, install + 1);
  const given = [
    ...jobCredentials(wf, job),
    ...before.flatMap((s, i) =>
      stepCredentials(s).map((c) => ({ ...c, place: `step \`${named(i)}\` ${c.place}` })),
    ),
  ];
  for (const c of given) {
    if (c.credential === UNREADABLE) add(4, `${c.place} holds \`${c.text}\`, which cannot be read`);
    else if (c.secret !== undefined)
      add(4, `${c.place} is given ${c.credential}, up to and including the install`);
  }

  // Rule 5.
  if (publish !== null) {
    const env = isMapping(steps[publish].env) ? steps[publish].env : {};
    for (const n of PUBLISHER_NAMES) {
      if (!Object.hasOwn(env, n)) add(5, `the publish step's \`env\` does not hold ${n}`);
    }
    const prefix = `jobs.${jobId}.steps[${publish}].env`;
    // A called workflow must declare each secret it reads.
    const declared = `.on.workflow_call.secrets.${TRANSFER_IDENTITIES}`;
    const optional = declaresOptional(text, TRANSFER_IDENTITIES);
    const found = strings(wf, "").filter(
      ([at, s]) =>
        !(at === `.${prefix}` || at.startsWith(`.${prefix}.`)) &&
        !(optional && at === declared && s === TRANSFER_IDENTITIES) &&
        PUBLISHER_NAMES.some((n) => s.toUpperCase().includes(n)),
    );
    for (const [at] of found)
      add(5, `${at.slice(1)} names a publisher credential outside the publish step's \`env\``);
    // The two names hold credentials: each secret they read reaches no other place.
    const own = PUBLISHER_NAMES.map((n) => `.${prefix}.${n}`);
    const held = new Set(
      PUBLISHER_NAMES.flatMap((n) => credentialsIn(env[n], n))
        .filter((c) => typeof c.secret === "string")
        .map((c) => c.secret.toUpperCase()),
    );
    for (const c of credentialsIn(wf, "")) {
      if (own.includes(c.place) || typeof c.secret !== "string") continue;
      if (held.has(c.secret.toUpperCase())) {
        add(5, `${c.place.slice(1)} is given the secret ${c.secret}, which a publisher name reads`);
      }
    }
    const unnamed = [
      ...credentialsIn(wf.env, "workflow env"),
      ...credentialsIn(job, `job ${jobId}`),
    ].filter((c) => c.secret === null);
    for (const c of unnamed)
      add(5, `${c.place} refers to the secrets with no single name, so it holds the publisher's`);
    const reach = [
      ...Object.keys(isMapping(wf.env) ? wf.env : {}).map((k) => ["workflow env", k]),
      ...Object.keys(isMapping(job.env) ? job.env : {}).map((k) => ["job env", k]),
      ...Object.keys(isMapping(job.container?.env) ? job.container.env : {}).map((k) => [
        "job's container env",
        k,
      ]),
      ...Object.keys(env).map((k) => ["publish step env", k]),
    ];
    for (const [where, k] of reach) {
      if (isFactoryCredentialName(k))
        add(5, `the publish step is given the Factory credential name ${k}, through the ${where}`);
    }
    for (const c of jobCredentials(wf, job)) {
      if (c.token) add(5, `the publish step is given the job token, through the ${c.place}`);
    }
    for (const c of stepCredentials(steps[publish])) {
      if (c.token) add(5, `the publish step is given the job token, GITHUB_TOKEN, at ${c.place}`);
      else if (c.secret !== undefined && c.secret !== null && isFactoryCredentialName(c.secret)) {
        add(
          5,
          `the publish step is given the secret ${c.secret}, a Factory credential name, at ${c.place}`,
        );
      }
    }
  }

  // Rule 6.
  const sets = (o) => isMapping(o) && Object.hasOwn(o, "continue-on-error");
  if (sets(job)) add(6, `job ${jobId} sets continue-on-error`);
  if (install !== null && sets(steps[install])) add(6, "the install step sets continue-on-error");
  for (const i of install === null ? [] : checks) {
    if (sets(steps[i])) add(6, `the check step \`${named(i)}\` sets continue-on-error`);
  }
  if (publish !== null && sets(steps[publish])) add(6, "the publish step sets continue-on-error");
  steps.forEach((s, i) => {
    if (!stepCredentials(s).some((c) => c.secret !== undefined || c.credential === UNREADABLE))
      return;
    if (s.if === undefined) return;
    for (const m of String(s.if).matchAll(STATUS_FUNCTION)) {
      add(6, `the step \`${named(i)}\` is given a secret and runs under \`${m[1]}()\``);
    }
  });
  return out;
}
