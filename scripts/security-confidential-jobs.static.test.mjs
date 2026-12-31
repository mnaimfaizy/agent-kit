// The confidential audit workflow as text: what each job may do and hold, the
// order of the steps of `audit`, which step sees which secret or token, and
// that its copied steps and pins are the ones it copies. Each rule is also run
// over copies of the workflow with one thing broken. It reads tracked files
// only, so it shows nothing about how GitHub runs them.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isDeepStrictEqual } from "node:util";

import { isMapping } from "../cli/src/yaml-subset.mjs";
import {
  AUDIT_WORKFLOW,
  WORKFLOW,
  checkRun,
  parseWorkflow,
  readFile,
  stepNamed,
} from "./security-confidential-fixtures.mjs";
import { publisherJobProblems } from "./publisher-job.mjs";
import { expressionsIn, readingProblems } from "./workflow-credentials.mjs";

const FIRST_ATTEMPT = "${{ github.run_attempt == '1' }}";
const START = "needs.start.outputs.";

// Each job whole but for its steps, so that a job gains no `env`, `container`,
// `services`, `defaults`, `secrets` or right without a change here.
const JOBS = {
  start: {
    if: FIRST_ATTEMPT,
    "runs-on": "ubuntu-latest",
    "timeout-minutes": "5",
    permissions: { "id-token": "write" },
  },
  audit: {
    needs: "start",
    if: FIRST_ATTEMPT,
    "runs-on": "ubuntu-latest",
    "timeout-minutes": "70",
    permissions: { contents: "read" },
  },
  publish: {
    needs: "[start, audit]",
    if: `\${{ always() && ${[
      "github.run_attempt == '1'",
      "needs.start.result == 'success'",
      "needs.audit.result != 'skipped'",
      "needs.audit.outputs.refused == ''",
      "needs.audit.outputs.phase != 'preparing'",
    ].join(" && ")} }}`,
    "runs-on": "ubuntu-latest",
    environment: "agent-kit-reporting",
    "timeout-minutes": "20",
    permissions: { contents: "read" },
  },
  receipt: {
    needs: "publish",
    name: `factory-receipt ${["delivery", "destination", "confirmed"]
      .map((v) => `\${{ needs.publish.outputs.receipt_${v} }}`)
      .join(" ")}`,
    if: "${{ always() && needs.publish.outputs.delivered == 'true' }}",
    "runs-on": "ubuntu-latest",
    "timeout-minutes": "5",
    permissions: "{}",
  },
  result: {
    needs: "[start, audit, publish]",
    if: "${{ always() }}",
    "runs-on": "ubuntu-latest",
    "timeout-minutes": "5",
    permissions: "{}",
  },
};

// The steps of each job in their order: the name, and what only that step does.
const STEPS = {
  start: [
    ["Check the inputs", { run: "refuse issue\n" }],
    ["Ask for the identity token and lock it", { run: "openssl enc -aes-256-cbc" }],
  ],
  audit: [
    ["Mark the audit as preparing", { run: "# Again, because either setting can change" }],
    ["Check out the trusted commit", { uses: "actions/checkout", ref: "${{ github.sha }}" }],
    ["Set up Node", { uses: "actions/setup-node" }],
    ["Install the agent-kit CLI (pinned)", { run: "npm pack --ignore-scripts " }],
    ["Unlock the identity token", { run: "openssl enc -d -aes-256-cbc" }],
    ["Check the Start proof", { run: '"$AGENT_KIT" security start-check ' }],
    ["Check out the head", { uses: "actions/checkout", ref: `\${{ ${START}head }}` }],
    ["Check the head and the base are there", { run: "git merge-base " }],
    ["Restore trusted audit runtime from the trusted commit", { run: "restore_from_base " }],
    ["Validate caller-owned paths exist", { run: 'test -f "$THREAT_MODEL_PATH"' }],
    ["Build audit brief", { run: "<untrusted_pr_diff>" }],
    ["Install gVisor (pinned, checksum-verified)", { run: "GVISOR_SHA512=" }],
    ["Install age (pinned, checksum-verified)", { run: "AGE_ARCHIVE_SHA256=" }],
    ["Check the CLI before the audit", { whole: checkRun("security-confidential-audit-before") }],
    ["Mark the audit as launching", { whole: 'echo "phase=launching" >> "$GITHUB_OUTPUT"' }],
    ["Run the sealed security audit (agent-kit stage audit)", { run: '"$AGENT_KIT" stage audit ' }],
    ["Remove the identity token", { run: 'rm -f -- "$RUNNER_TEMP/start-token"' }],
    ["Upload the ciphertext", { uses: "actions/upload-artifact" }],
    ["Check the CLI after the audit", { whole: checkRun("security-confidential-audit-after") }],
  ],
  publish: [
    [
      "Check out the default branch",
      { uses: "actions/checkout", ref: "${{ github.event.repository.default_branch }}" },
    ],
    ["Set up Node", { uses: "actions/setup-node" }],
    ["Install the CLI (pinned)", { run: "npm pack --ignore-scripts " }],
    ["Install age (pinned, checksum-verified)", { run: "AGE_ARCHIVE_SHA256=" }],
    ["Write the Execution facts", { run: "git show " }],
    ["Upload the Execution facts", { uses: "actions/upload-artifact" }],
    ["Download the ciphertext", { uses: "actions/download-artifact" }],
    [
      "Check the CLI before the delivery",
      { whole: checkRun("security-confidential-publish-before") },
    ],
    ["Mint the reporting token", { uses: "actions/create-github-app-token" }],
    ["Deliver the report", { run: '"$AGENT_KIT" security publish ' }],
    [
      "Check the CLI after the delivery",
      { whole: checkRun("security-confidential-publish-after") },
    ],
  ],
  // Its one step has no name and does nothing.
  receipt: [[undefined, { whole: "true" }]],
  result: [
    ["Judge the delivery", { run: "result=undelivered" }],
    ["Read the word of a delivered audit", { run: 'if [ "$WORD" = held ]; then' }],
  ],
};

// The only steps with a condition.
const CONDITIONS = {
  "Remove the identity token": "${{ always() }}",
  "Upload the ciphertext": "${{ steps.launch.outputs.ciphertext_sha256 != '' }}",
  "Download the ciphertext": "${{ steps.facts.outputs.handover == 'transfer' }}",
  "Check the CLI after the audit": "${{ always() }}",
  "Check the CLI after the delivery": "${{ always() }}",
  "Judge the delivery": "${{ always() }}",
  "Read the word of a delivered audit":
    "${{ always() && needs.publish.outputs.delivered == 'true' }}",
};
// The only step that may fail and let its job go on.
const MAY_FAIL = "Download the ciphertext";

// What "Deliver the report" does after the publisher's call, line by line.
const AFTER_THE_CALL = [
  `if [ "$code" != 0 ]; then exit "$code"; fi`,
  "no_receipt() {",
  `echo "::error title=No receipt::The publisher left no receipt."`,
  "exit 1",
  "}",
  `[ -s "$receipt" ] || no_receipt`,
  `values="$(jq -ers '`,
  `def id: type == "number" and . > 0 and . == floor and . <= 9007199254740991;`,
  "select(length == 1) | .[0]",
  `| select(type == "object")`,
  String.raw`| select(.delivery | type == "string" and test("\\A[0-9a-f]{64}\\z"))`,
  "| select((.destination | id) and (.confirmed | id))",
  String.raw`| "\(.delivery) \(.destination) \(.confirmed)"`,
  `' "$receipt" 2>/dev/null)" || no_receipt`,
  String.raw`[[ "$values" =~ ^[0-9a-f]{64}\ [1-9][0-9]*\ [1-9][0-9]*$ ]] || no_receipt`,
  `read -r delivery destination confirmed <<< "$values"`,
  "{",
  `echo "receipt_delivery=$delivery"`,
  `echo "receipt_destination=$destination"`,
  `echo "receipt_confirmed=$confirmed"`,
  `echo "delivered=true"`,
  `} >> "$GITHUB_OUTPUT"`,
];
const scriptLines = (step) =>
  String(step?.run ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));

const LOCK = "start: Ask for the identity token and lock it";
const UNLOCK = "audit: Unlock the identity token";
const CHECK = "audit: Check the Start proof";
const LAUNCH = "audit: Run the sealed security audit (agent-kit stage audit)";
const REMOVE = "audit: Remove the identity token";
const FACTS = "publish: Write the Execution facts";
const MINT = "publish: Mint the reporting token";
const DELIVER = "publish: Deliver the report";
const READ = "result: Read the word of a delivered audit";

// Every place that may read each secret, token or word, and the one setting that
// two steps must read.
const HOLDERS = {
  "secrets.agent_kit_start_key": [
    `${LOCK}: env.AGENT_KIT_START_KEY`,
    `${UNLOCK}: env.AGENT_KIT_START_KEY`,
  ],
  "secrets.anthropic_api_key": [`${LAUNCH}: env.ANTHROPIC_API_KEY`],
  "secrets.claude_code_oauth_token": [`${LAUNCH}: env.CLAUDE_CODE_OAUTH_TOKEN`],
  "secrets.openai_api_key": [`${LAUNCH}: env.OPENAI_API_KEY`],
  "secrets.gemini_api_key": [`${LAUNCH}: env.GEMINI_API_KEY`],
  "steps.lock.outputs.locked_token": ["start: outputs.locked_token"],
  "needs.start.outputs.locked_token": [`${UNLOCK}: env.LOCKED_TOKEN`],
  "steps.launch.outputs.word": ["audit: outputs.word"],
  "needs.audit.outputs.word": [`${READ}: env.WORD`],
  // Whether the last check of each job passed, which only the word's step may
  // read: before the delivery it must change nothing that a log shows.
  "steps.after.outputs.checked": [
    "audit: outputs.package_checked",
    "publish: outputs.package_checked",
  ],
  "needs.audit.outputs.package_checked": [`${READ}: env.AUDIT_PACKAGE`],
  "needs.publish.outputs.package_checked": [`${READ}: env.PUBLISH_PACKAGE`],
  // It says what the word says.
  "steps.word.outputs.result": ["result: outputs.result"],
  // The receipt's three values: into the publisher's outputs, and from there into the job's name.
  ...Object.fromEntries(
    ["delivery", "destination", "confirmed"].flatMap((v) => [
      [`steps.publish.outputs.receipt_${v}`, [`publish: outputs.receipt_${v}`]],
      [`needs.publish.outputs.receipt_${v}`, ["receipt: name"]],
    ]),
  ),
  "secrets.agent_kit_reporting_app_private_key": [`${MINT}: with.private-key`],
  "secrets.agent_kit_transfer_identities": [`${DELIVER}: env.AGENT_KIT_TRANSFER_IDENTITIES`],
  "steps.app.outputs.token": [`${DELIVER}: env.AGENT_KIT_REPORTING_TOKEN`],
  "vars.actions_runner_debug": [
    "start: Check the inputs: env.RUNNER_DIAGNOSTICS",
    "audit: Mark the audit as preparing: env.RUNNER_DIAGNOSTICS",
  ],
};

// Every step whose script may hold each word: the request's key and address,
// the token's file, and the names the secrets have in a step's environment.
const WORDS = {
  ACTIONS_ID_TOKEN_REQUEST: [LOCK],
  "start-token": [UNLOCK, CHECK, LAUNCH, REMOVE],
  AGENT_KIT_START_KEY: [LOCK, UNLOCK],
  LOCKED_TOKEN: [LOCK, UNLOCK],
  ANTHROPIC_API_KEY: [LAUNCH],
  CLAUDE_CODE_OAUTH_TOKEN: [LAUNCH],
  OPENAI_API_KEY: [LAUNCH],
  GEMINI_API_KEY: [LAUNCH],
  AGENT_KIT_REPORTING: [],
  AGENT_KIT_TRANSFER_IDENTITIES: [],
  "admitted-policy": [FACTS],
  "delivery-receipt": [DELIVER],
  $WORD: [READ],
  // Each of these would hand a value on to every later step, or to a page.
  GITHUB_ENV: [],
  GITHUB_PATH: [],
  GITHUB_STEP_SUMMARY: [],
  GITHUB_STATE: [],
};

// A reference is one name after another down to one value. A whole context, an
// index or a `*` could hold a secret, so none has a form here.
const REFERENCE = {
  github: /^github\.(?:run_attempt|sha|repository|event\.repository\.default_branch)$/,
  runner: /^runner\.temp$/,
  inputs: /^inputs\.[a-z_]+$/,
  vars: /^vars\.(?:ACTIONS_RUNNER_DEBUG|AGENT_KIT_(?:SECURITY_AUDIT_)?(?:MODEL|EFFORT))$/,
  secrets: /^secrets\.[A-Za-z_]+$/,
  steps: /^steps\.[a-z]+\.outputs\.[a-z0-9_]+$/,
  needs: /^needs\.[a-z]+\.(?:result|outputs\.[a-z0-9_]+)$/,
  jobs: /^jobs\.result\.outputs\.[a-z_]+$/,
};
const FUNCTIONS = new Set(["always"]);

/** Each reference of an expression, in full, and `null` for what has no form above. */
function referencesOf(expression) {
  const bare = expression.replace(/'(?:[^']|'')*'/g, " '' ");
  const out = [];
  for (const [text, name, call] of bare.matchAll(/(?<![\w.-])([A-Za-z_][\w.*-]*)(\s*[([])?/g)) {
    if (call?.trim() === "(") {
      if (!FUNCTIONS.has(name)) out.push(null);
      continue;
    }
    const form = Object.hasOwn(REFERENCE, name.split(".")[0]) && REFERENCE[name.split(".")[0]];
    out.push(call === undefined && form && form.test(name) ? text.trim() : null);
  }
  return out;
}

/** Every text under `value` with its place, keys included. */
function textsOf(value, at) {
  if (Array.isArray(value)) return value.flatMap((v, i) => textsOf(v, `${at}[${i}]`));
  if (!isMapping(value)) return [[at, String(value ?? "")]];
  return Object.entries(value).flatMap(([key, v]) => {
    const place = at.endsWith(": ") ? `${at}${key}` : `${at}.${key}`;
    return [[place, key], ...textsOf(v, place)];
  });
}

const without = (value, ...names) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !names.includes(key)));
const same = isDeepStrictEqual;
const actionOf = (step) => String(step.uses ?? "").replace(/@[0-9a-f]{40}$/, "");
const sorted = (list) => [...list].sort();

function doesIt(step, { whole, run, uses, ref }) {
  if (whole !== undefined) return String(step.run).trim() === whole;
  if (run !== undefined) return step.uses === undefined && String(step.run).includes(run);
  return step.run === undefined && actionOf(step) === uses && (!ref || step.with?.ref === ref);
}

/** `f` over texts, each worked out once: most texts of a changed copy are the same. */
const once = (f) => {
  const known = new Map();
  return (text) => {
    if (!known.has(text)) known.set(text, f(text));
    return known.get(text);
  };
};
const upper = once((text) => text.toUpperCase());
const readExpressions = once((text) => {
  const { expressions, unreadable } = expressionsIn(text);
  return { references: expressions.flatMap(referencesOf), count: expressions.length, unreadable };
});

/** What `workflow` breaks of the rules above, each as one fixed line that names a place. */
function problemsOf(workflow) {
  const out = [];
  const add = (line) => out.push(line);
  if (!same(Object.keys(workflow), ["name", "on", "permissions", "jobs"])) add("top-level keys");
  if (!same(Object.keys(workflow.on ?? {}), ["workflow_call"])) add("triggers");
  if (String(workflow.permissions).trim() !== "{}") add("top-level permissions");
  if (!same(Object.keys(workflow.jobs), Object.keys(JOBS))) add("jobs");

  const deliver = workflow.jobs.publish?.steps?.find((s) => s.name === "Deliver the report");
  const tail = scriptLines(deliver);
  if (!same(tail.slice(tail.indexOf(AFTER_THE_CALL[0])), AFTER_THE_CALL))
    add("publish: what follows the publisher's call");

  const places = [];
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (!same(without(job, "steps", "outputs"), JOBS[id])) add(`${id}: its own keys`);
    const steps = job.steps ?? [];
    const order = STEPS[id] ?? [];
    if (
      !same(
        steps.map((s) => s.name),
        order.map(([name]) => name),
      )
    )
      add(`${id}: step order`);
    order.forEach(([name, does], i) => {
      if (!steps[i] || !doesIt(steps[i], does)) add(`${id}: step ${i + 1} is not ${name}`);
      if (steps.filter((s) => doesIt(s, does)).length > 1) add(`${id}: ${name} twice`);
    });
    for (const step of steps) {
      if (step.if !== CONDITIONS[step.name]) add(`${id}: condition of ${step.name}`);
      const keys = Object.keys(step).filter(
        (k) => !(k === "continue-on-error" && step.name === MAY_FAIL),
      );
      const known = step.uses
        ? ["name", "id", "if", "uses", "with"]
        : ["name", "id", "if", "env", "shell", "run"];
      if (keys.some((k) => !known.includes(k))) add(`${id}: keys of ${step.name}`);
      places.push(...textsOf(step, `${id}: ${step.name}: `));
    }
    places.push(...textsOf(without(job, "steps"), `${id}: `));
  }
  places.push(...textsOf(without(workflow, "jobs"), "workflow: "));

  const held = {};
  for (const [place, text] of places) {
    const { count, unreadable, ...read } = readExpressions(text);
    // GitHub reads an `if:` as an expression with or without its braces.
    const bare = /(?:^|[ .])if$/.test(place) && count === 0 && text !== "if";
    if (unreadable.length) add(`${place}: an expression that cannot be read`);
    for (const reference of bare ? referencesOf(text) : read.references) {
      if (reference === null) add(`${place}: a reference that is not one value`);
      else (held[reference.toLowerCase()] ??= new Set()).add(place);
    }
  }
  const watched = Object.keys(held).filter((r) => r.startsWith("secrets."));
  for (const reference of new Set([...watched, ...Object.keys(HOLDERS)])) {
    const now = sorted(held[reference] ?? []);
    if (!same(now, sorted(HOLDERS[reference] ?? []))) add(`holders of ${reference}`);
  }
  for (const [word, holders] of Object.entries(WORDS)) {
    const now = Object.entries(workflow.jobs).flatMap(([id, job]) =>
      (job.steps ?? [])
        .filter((s) => upper(`${s.run ?? ""}`).includes(word.toUpperCase()))
        .map((s) => `${id}: ${s.name}`),
    );
    if (!same(now, holders)) add(`scripts that name ${word}`);
  }
  return out;
}

const TEXT = readFile(WORKFLOW);
const WF = parseWorkflow();
/** A copy of the workflow, changed by `change`. */
const changed = (change) => {
  const copy = structuredClone(WF);
  change(copy, (job, name) => copy.jobs[job].steps.find((s) => s.name === name));
  return copy;
};
const UNCHANGED = problemsOf(WF).length;
const breaks = (label, change, expected) => {
  const problems = problemsOf(changed(change));
  assert.ok(problems.length > UNCHANGED, `${label}: no rule fails`);
  if (expected)
    assert.ok(
      problems.some((p) => p.includes(expected)),
      `${label}: ${problems}`,
    );
};

describe("the confidential audit workflow", () => {
  it("is read whole, and keeps every rule", () => {
    assert.deepEqual(readingProblems(TEXT, WF), []);
    assert.deepEqual(problemsOf(WF), []);
  });

  it("checks out twice, each at its own commit, and keeps no credential", () => {
    const [trusted, head] = WF.jobs.audit.steps.filter((s) => actionOf(s) === "actions/checkout");
    assert.deepEqual(trusted.with, { ref: "${{ github.sha }}", "persist-credentials": "false" });
    assert.deepEqual(head.with, {
      ref: "${{ needs.start.outputs.head }}",
      "fetch-depth": "0",
      "persist-credentials": "false",
    });
  });

  it("delivers from the default branch, with its history and no credential", () => {
    assert.deepEqual(stepNamed(WF, "publish", "Check out the default branch").with, {
      ref: "${{ github.event.repository.default_branch }}",
      "fetch-depth": "0",
      "persist-credentials": "false",
    });
    const checks = ["before", "after"].map((end) => `security-confidential-publish-${end}`);
    assert.deepEqual(publisherJobProblems(TEXT, "publish", checks), []);
    // The checker of that job reads the CLI's name as a use of it.
    const { steps } = WF.jobs.publish;
    for (const { name, id, with: given } of steps) {
      assert.doesNotMatch(`${name} ${id} ${given?.name}`, /agent-kit/);
    }
  });

  it("uploads the facts alone, for four days, and fetches the ciphertext by its name", () => {
    assert.deepEqual(stepNamed(WF, "publish", "Upload the Execution facts").with, {
      name: "execution-facts",
      path: "${{ runner.temp }}/execution-facts.json",
      "if-no-files-found": "error",
      "retention-days": "4",
    });
    const download = stepNamed(WF, "publish", "Download the ciphertext");
    assert.equal(download["continue-on-error"], "true");
    assert.deepEqual(download.with, {
      name: stepNamed(WF, "audit", "Upload the ciphertext").with.name,
      path: "${{ runner.temp }}/sealed-transfer",
    });
  });

  it("mints a token for the one repository, with four rights", () => {
    assert.deepEqual(stepNamed(WF, "publish", "Mint the reporting token").with, {
      "client-id": "${{ needs.start.outputs.reporting_app_client_id }}",
      "private-key": "${{ secrets.AGENT_KIT_REPORTING_APP_PRIVATE_KEY }}",
      owner: "${{ needs.start.outputs.destination_owner }}",
      repositories: "${{ needs.start.outputs.destination_name }}",
      "permission-contents": "write",
      "permission-issues": "write",
      "permission-administration": "read",
      "permission-repository-hooks": "read",
    });
  });

  it("gives four outputs, each the one of `result`", () => {
    const { outputs } = WF.on.workflow_call;
    assert.deepEqual(Object.keys(outputs), ["result", "refused", "stage_code", "stage_usage"]);
    for (const [name, { value, description }] of Object.entries(outputs)) {
      assert.equal(value, `\${{ jobs.result.outputs.${name} }}`);
      assert.doesNotMatch(description, /policy/i);
    }
    assert.deepEqual(WF.jobs.result.outputs, {
      result: "${{ steps.word.outputs.result || steps.judge.outputs.result }}",
      refused: "${{ steps.judge.outputs.refused }}",
      stage_code: "${{ needs.audit.outputs.stage_code }}",
      stage_usage: "${{ needs.audit.outputs.stage_usage }}",
    });
    assert.deepEqual(WF.jobs.publish.outputs, {
      delivered: "${{ steps.publish.outputs.delivered }}",
      receipt_delivery: "${{ steps.publish.outputs.receipt_delivery }}",
      receipt_destination: "${{ steps.publish.outputs.receipt_destination }}",
      receipt_confirmed: "${{ steps.publish.outputs.receipt_confirmed }}",
      no_execution: "${{ steps.facts.outputs.no_execution }}",
      package_checked: "${{ steps.after.outputs.checked }}",
    });
  });

  it("uploads the ciphertext alone, for four days", () => {
    assert.deepEqual(stepNamed(WF, "audit", "Upload the ciphertext").with, {
      name: "sealed-transfer",
      path: "${{ runner.temp }}/sealed-audit/transfer.age",
      "if-no-files-found": "error",
      "retention-days": "4",
    });
  });

  it("takes the phase last set, and either refusal", () => {
    const { phase, refused } = WF.jobs.audit.outputs;
    const last = ["launch", "launching", "preparing"].map((id) => `steps.${id}.outputs.phase`);
    assert.equal(phase, `\${{ ${last.join(" || ")} }}`);
    assert.equal(refused, "${{ steps.check.outputs.refused || steps.launch.outputs.refused }}");
  });

  it("hands every checked input on, and gives no later job an input itself", () => {
    const checked = Object.keys(WF.jobs.start.outputs).filter((n) => n !== "locked_token");
    for (const name of checked) {
      assert.equal(WF.jobs.start.outputs[name], `\${{ steps.inputs.outputs.${name} }}`);
    }
    const given = Object.keys(WF.on.workflow_call.inputs);
    assert.deepEqual(
      sorted(checked),
      sorted(given)
        .map((n) => n.replace(/^factory_flags$/, "limit_flags"))
        .sort(),
    );
    for (const id of ["audit", "publish", "result"]) {
      assert.ok(!JSON.stringify(WF.jobs[id]).includes("inputs."), `${id} reads start's outputs`);
    }
  });

  it("declares the inputs and secrets of its contract, with today's defaults", () => {
    const { inputs, secrets } = WF.on.workflow_call;
    const today = parseWorkflow(AUDIT_WORKFLOW).on.workflow_call;
    const required = Object.keys(inputs).filter(
      (n) => inputs[n].required === "true" || inputs[n].required === true,
    );
    assert.deepEqual(Object.keys(inputs), [
      "issue",
      "claim",
      "head",
      "base",
      "harness",
      "model",
      "effort",
      "factory_flags",
      "threat_model_path",
      "findings_ledger_path",
      "audit_prompt_path",
      "skill_dir",
      "reporting_app_client_id",
      "destination_owner",
      "destination_name",
    ]);
    assert.deepEqual(required, [
      "issue",
      "claim",
      "head",
      "base",
      "factory_flags",
      "threat_model_path",
      "findings_ledger_path",
      "reporting_app_client_id",
      "destination_owner",
      "destination_name",
    ]);
    for (const name of ["harness", "model", "effort", "audit_prompt_path", "skill_dir"]) {
      assert.deepEqual(
        without(inputs[name], "description"),
        without(today.inputs[name], "description"),
        name,
      );
    }
    const models = Object.keys(today.secrets).filter((n) => /oauth_token|api_key/.test(n));
    assert.deepEqual(Object.keys(secrets), [
      "AGENT_KIT_START_KEY",
      ...models,
      "AGENT_KIT_REPORTING_APP_PRIVATE_KEY",
      "AGENT_KIT_TRANSFER_IDENTITIES",
    ]);
    for (const secret of Object.values(secrets)) assert.equal(String(secret.required), "false");
    for (const { description } of [...Object.values(inputs), ...Object.values(secrets)]) {
      assert.doesNotMatch(description, /policy/i);
    }
    assert.doesNotMatch(TEXT, /AGENT_KIT_APP_PRIVATE_KEY/);
  });
});

describe("debug and diagnostic logging", () => {
  // The runner's own lines before the check, then the check, as whole lines.
  const CHECK = [
    'if [ "${RUNNER_DEBUG:-}" = 1 ]; then',
    /^echo "::error title=Debug logging is on::[^"$`]*"$/,
    "exit 1",
    "fi",
    'case "${RUNNER_DIAGNOSTICS,,}" in',
    '"" | false) ;;',
    "*)",
    /^echo "::error title=Diagnostic logging is on::[^"$`]*"$/,
    "exit 1",
    ";;",
    "esac",
  ];
  const BEFORE = {
    start: ["set -euo pipefail"],
    audit: ["set -euo pipefail", 'echo "phase=preparing" >> "$GITHUB_OUTPUT"'],
  };
  const isFirst = (run, before) => {
    const lines = run
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "" && !l.startsWith("#"));
    return [...before, ...CHECK].every((want, i) =>
      typeof want === "string" ? lines[i] === want : want.test(lines[i]),
    );
  };

  it("stops `start` and `audit` before anything else that their first step does", () => {
    for (const [id, before] of Object.entries(BEFORE)) {
      const [first] = WF.jobs[id].steps;
      assert.equal(first.if, undefined);
      assert.ok(isFirst(first.run, before), id);
      // One line more before it, or the check later, is seen.
      const [strict, ...rest] = first.run.split("\n").filter((l) => l.trim() !== "");
      assert.ok(!isFirst([strict, "x=1", ...rest].join("\n"), before), id);
      assert.ok(!isFirst(first.run.replace("= 1 ]", "= 2 ]"), before), id);
      assert.ok(!isFirst(first.run.replace("| false)", "| true)"), before), id);
    }
  });
});

describe("what breaks a rule", () => {
  it("two steps of a job that change places", () => {
    for (const [id, { steps: all }] of Object.entries(WF.jobs)) {
      for (let i = 0; i < all.length; i += 1) {
        for (let j = i + 1; j < all.length; j += 1) {
          // Their names stay, so that the rule reads what a step does too.
          for (const names of [true, false]) {
            breaks(
              `${id}: ${i + 1} and ${j + 1}`,
              (wf) => {
                const { steps } = wf.jobs[id];
                [steps[i], steps[j]] = [steps[j], steps[i]];
                if (!names) [steps[i].name, steps[j].name] = [steps[j].name, steps[i].name];
              },
              `${id}: step`,
            );
          }
        }
      }
    }
  });

  it("a step taken away, given twice, or added", () => {
    for (const [id, job] of Object.entries(WF.jobs)) {
      job.steps.forEach((step, i) => {
        breaks(`${id} without ${step.name}`, (wf) => wf.jobs[id].steps.splice(i, 1), `${id}: step`);
        breaks(
          `${id} with ${step.name} twice`,
          (wf) => wf.jobs[id].steps.splice(i, 0, wf.jobs[id].steps[i]),
          `${id}: step`,
        );
      });
    }
    breaks(
      "a checkout in start",
      (wf) => wf.jobs.start.steps.unshift(wf.jobs.audit.steps[1]),
      "start: step",
    );
    breaks(
      "an install in start",
      (wf) => wf.jobs.start.steps.push(wf.jobs.audit.steps[3]),
      "start: step",
    );
  });

  it("a right, a runner, a limit or a condition of a job", () => {
    for (const id of Object.keys(JOBS)) {
      for (const change of [
        (job) => delete job.if,
        (job) => (job.if = "${{ github.run_attempt <= '2' }}"),
        (job) => (job.if = "${{ always() && github.run_attempt == '1' }}"),
        (job) => delete job.permissions,
        (job) => (job.permissions = "write-all"),
        (job) => (job.permissions = { contents: "write" }),
        (job) => (job.permissions = { ...JOBS[id].permissions, issues: "read" }),
        (job) => (job["runs-on"] = "self-hosted"),
        (job) => (job["timeout-minutes"] = "360"),
        (job) => (job["continue-on-error"] = "true"),
        (job) => (job.environment = "another"),
      ]) {
        breaks(`${id}: ${change}`, (wf) => change(wf.jobs[id]), `${id}: its own keys`);
      }
    }
    breaks(
      "id-token in audit",
      (wf) => (wf.jobs.audit.permissions["id-token"] = "write"),
      "audit: its own keys",
    );
    breaks(
      "publish on any attempt",
      ({ jobs: { publish } }) =>
        (publish.if = publish.if.replace("github.run_attempt == '1' && ", "")),
      "publish: its own keys",
    );
    breaks("audit without start", (wf) => delete wf.jobs.audit.needs, "audit: its own keys");
    breaks(
      "rights at the top",
      (wf) => (wf.permissions = { contents: "read" }),
      "top-level permissions",
    );
    breaks("another trigger", (wf) => (wf.on.workflow_dispatch = {}), "triggers");
  });

  it("a line after the publisher's call taken away, given twice or changed by one character", () => {
    const at = (wf) => wf.jobs.publish.steps.find((s) => s.name === "Deliver the report");
    const lines = String(at(WF).run).split("\n");
    const first = lines.findIndex((l) => l.trim() === AFTER_THE_CALL[0]);
    let tried = 0;
    lines.forEach((line, i) => {
      if (i < first || line.trim() === "" || line.trim().startsWith("#")) return;
      for (const near of [[], [line, line], [`${line.slice(0, -1)}~`]]) {
        const run = [...lines.slice(0, i), ...near, ...lines.slice(i + 1)].join("\n");
        breaks(
          `line ${i}`,
          (wf) => (at(wf).run = run),
          "publish: what follows the publisher's call",
        );
        tried += 1;
      }
    });
    assert.equal(tried, 3 * AFTER_THE_CALL.length);
    for (const [from, to] of [
      ["[1-9][0-9]*$", "[0-9]+$"],
      ["9007199254740991", "9007199254740992"],
      ["{64}", "{63,64}"],
      ["2>/dev/null)", ")"],
      ['echo "delivered=true"', 'echo "delivered=true"\n  echo "$values"'],
    ]) {
      const run = String(at(WF).run);
      assert.ok(run.includes(from), from);
      breaks(
        from,
        (wf) => (at(wf).run = run.replace(from, to)),
        "publish: what follows the publisher's call",
      );
    }
  });

  it("the receipt job one word off, or an output that names another value", () => {
    for (const [key, value] of Object.entries(WF.jobs.receipt)) {
      if (key === "steps") continue;
      breaks(`no ${key}`, (wf) => delete wf.jobs.receipt[key], "receipt: its own keys");
      breaks(
        `another ${key}`,
        (wf) => (wf.jobs.receipt[key] = `${value}x`),
        "receipt: its own keys",
      );
    }
    for (const [label, from, to] of [
      ["another word", "factory-receipt ", "factory-receipts "],
      ["two values changed over", "receipt_destination", "receipt_confirmed"],
    ]) {
      breaks(
        label,
        (wf) => (wf.jobs.receipt.name = wf.jobs.receipt.name.replace(from, to)),
        "receipt: its own keys",
      );
    }
    breaks("a second step", (wf) => wf.jobs.receipt.steps.push({ run: "true" }));
    breaks(
      "a step that does something",
      (wf) => (wf.jobs.receipt.steps[0].run = "true && true"),
      "receipt: step 1",
    );
  });

  it("a step with another condition, or that may fail", () => {
    for (const [id, { steps }] of Object.entries(WF.jobs)) {
      steps.forEach((step, i) => {
        breaks(
          `${step.name}: if`,
          (wf) => (wf.jobs[id].steps[i].if = "${{ steps.launch.outputs.word == 'held' }}"),
          `condition of ${step.name}`,
        );
        breaks(
          `${step.name}: may fail`,
          (wf) =>
            (wf.jobs[id].steps[i]["continue-on-error"] = "true") &&
            (wf.jobs[id].steps[i].name = `${step.name} `),
          `keys of ${step.name}`,
        );
      });
    }
    breaks(
      "the token stays after a failure",
      (wf, step) => delete step("audit", "Remove the identity token").if,
    );
    breaks(
      "no result after a cancel",
      (wf, step) => delete step("result", "Judge the delivery").if,
      "condition of Judge the delivery",
    );
    breaks(
      "no word after a cancel",
      (wf, step) => {
        const read = step("result", "Read the word of a delivered audit");
        read.if = read.if.replace("always() && ", "");
      },
      "condition of Read the word of a delivered audit",
    );
  });

  // Every form in which a workflow can pass a value, in each place that is not
  // one of the value's own.
  const VALUES = [
    ...Object.keys(HOLDERS).filter((r) => r.startsWith("secrets.")),
    "secrets.cursor_api_key",
    "secrets.AGENT_KIT_APP_PRIVATE_KEY",
    "secrets.ANOTHER",
    "secrets['AGENT_KIT_START_KEY']",
    "secrets.AGENT_KIT_START_KEY != ''",
    "secrets",
    "toJSON(secrets)",
    "secrets[inputs.issue]",
    "secrets.*",
    "needs.start.outputs.locked_token",
    "needs.start.outputs['locked_token']",
    "needs.start.outputs",
    "needs",
    "toJSON(needs)",
    "steps.lock.outputs.locked_token",
    "steps.launch.outputs.word",
    "steps.launch.outputs",
    "needs.audit.outputs.word",
    "needs.audit.outputs",
    "needs.audit",
    "steps.word.outputs.result",
    "steps.app.outputs.token",
    "jobs.audit.outputs.word",
    "toJSON(steps)",
    "github.token",
    "github['token']",
    "toJSON(github)",
    "job",
    "toJSON(env)",
  ];

  it("a secret, a token or the word planted in another place", () => {
    for (const value of VALUES) {
      for (const text of [`\${{ ${value} }}`, `x-\${{ format('{0}', ${value}) }}`]) {
        const plant = (label, change) => breaks(`${value} in ${label}`, change);
        plant("the workflow's env", (wf) => (wf.env = { PLANTED: text }));
        for (const [id, job] of Object.entries(WF.jobs)) {
          plant(`${id}'s env`, (wf) => (wf.jobs[id].env = { PLANTED: text }));
          plant(
            `${id}'s container`,
            (wf) => (wf.jobs[id].container = { image: "x", env: { P: text } }),
          );
          plant(`${id}'s services`, (wf) => (wf.jobs[id].services = { x: { credentials: text } }));
          plant(`${id}'s secrets`, (wf) => (wf.jobs[id].secrets = { planted: text }));
          plant(
            `${id}'s output`,
            (wf) => (wf.jobs[id].outputs = { ...job.outputs, planted: text }),
          );
          plant(`${id}'s name`, (wf) => (wf.jobs[id].name = text));
          job.steps.forEach((step, i) => {
            const at = `${id}, step ${i + 1}`;
            plant(
              `${at}: env`,
              (wf) => (wf.jobs[id].steps[i].env = { ...step.env, PLANTED: text }),
            );
            plant(
              `${at}: with`,
              (wf) => (wf.jobs[id].steps[i].with = { ...step.with, planted: text }),
            );
            plant(
              `${at}: run`,
              (wf) => (wf.jobs[id].steps[i].run = `${step.run ?? ""}\necho '${text}'`),
            );
            plant(`${at}: name`, (wf) => (wf.jobs[id].steps[i].name = text));
          });
        }
      }
    }
    breaks("inherited secrets", (wf) => (wf.jobs.audit.secrets = "inherit"));
  });

  it("a script that names the request's key, the token's file or a way to every later step", () => {
    for (const [word, holders] of Object.entries(WORDS)) {
      for (const [id, job] of Object.entries(WF.jobs)) {
        job.steps.forEach((step, i) => {
          if (step.run === undefined || holders.includes(`${id}: ${step.name}`)) return;
          breaks(
            `${word} in ${step.name}`,
            (wf) => (wf.jobs[id].steps[i].run += `\necho "$${word}"\n`),
            `scripts that name ${word}`,
          );
        });
      }
    }
  });
});

describe("the copied steps and the pins", () => {
  const today = parseWorkflow(AUDIT_WORKFLOW).jobs.security_audit;
  const theirs = (name) => today.steps.find((s) => s.name === name).run;
  const ours = (name) => stepNamed(WF, "audit", name).run;

  it("the brief, the gVisor and the threat pack steps are today's, byte for byte", () => {
    for (const name of [
      "Build audit brief",
      "Install gVisor (pinned, checksum-verified)",
      "Validate caller-owned paths exist",
    ]) {
      assert.ok(ours(name) === theirs(name), `${name} differs from the audit reusable's`);
    }
  });

  it("both jobs install age by the same script", () => {
    const name = "Install age (pinned, checksum-verified)";
    assert.ok(ours(name) === stepNamed(WF, "publish", name).run);
  });

  it("the restore step is today's from its comment on .gitattributes on", () => {
    const from = "# A pull request's .gitattributes decides how git writes files";
    const mine = ours("Restore trusted audit runtime from the trusted commit").split(from);
    const other = theirs("Restore trusted audit runtime from PR base").split(from);
    assert.deepEqual([mine.length, other.length], [2, 2]);
    assert.ok(mine[1] === other[1], "the restore differs from the audit reusable's");
    // The part of its own sets the commit from TRUSTED_SHA and fetches nothing.
    assert.match(
      mine[0],
      /^\s*set -euo pipefail\n\s*RUNTIME_SHA="\$TRUSTED_SHA"\n\s*if ! git cat-file -e "\$RUNTIME_SHA\^\{commit\}"/,
    );
    assert.doesNotMatch(mine[0], /fetch|GITHUB_OUTPUT/);
    const { env } = stepNamed(WF, "audit", "Restore trusted audit runtime from the trusted commit");
    assert.equal(env.TRUSTED_SHA, "${{ github.sha }}");
  });

  it("age is the release the test image installs and the Launcher accepts", () => {
    const run = ours("Install age (pinned, checksum-verified)");
    const value = (name) => new RegExp(`^ *${name}="([^"]+)"$`, "m").exec(run)?.[1];
    const image = readFile("docker/test.Dockerfile");
    const url = /https:\/\/github\.com\/FiloSottile\/age\/releases\/\S+/.exec(image)[0];
    const mine = /"(https:\/\/github\.com\/FiloSottile\/age\/\S+)"/.exec(run)[1];
    assert.equal(mine.replaceAll("${AGE_VERSION}", value("AGE_VERSION")), url);
    const digest = (file) => new RegExp(`echo "([0-9a-f]{64})  ${file}"`).exec(image)[1];
    assert.equal(value("AGE_ARCHIVE_SHA256"), digest("/tmp/age\\.tar\\.gz"));
    assert.equal(value("AGE_BINARY_SHA256"), digest("/tmp/age/age/age"));
    const pins = /"linux-x64": Object\.freeze\(\{\s*archive: "(\w+)",\s*binary: "(\w+)"/.exec(
      readFile("cli/src/security/audit-transfer.mjs"),
    );
    assert.deepEqual([value("AGE_ARCHIVE_SHA256"), value("AGE_BINARY_SHA256")], [pins[1], pins[2]]);
  });

  it("the models that are plainly another provider's are today's list", () => {
    const list = (run) => /^ *(codex:claude\*[\s\S]*?antigravity:auto)\)$/m.exec(run)[1];
    const mine = list(stepNamed(WF, "start", "Check the inputs").run);
    assert.ok(mine.split("|").length > 30);
    assert.ok(mine === list(theirs("Check the harness, model, effort and credential")));
  });

  it("an inherited model or effort is told by today's two expressions", () => {
    const { env } = stepNamed(WF, "start", "Check the inputs");
    const other = today.steps.find((s) => s.id === "settings").env;
    for (const name of ["MODEL_INHERITED", "EFFORT_INHERITED"])
      assert.equal(env[name], other[name]);
  });
});

describe("the reader of a reference", () => {
  it("has no form for a whole context, an index, a `*` or a function", () => {
    for (const text of [
      "secrets",
      "needs.start",
      "secrets.*",
      "needs.start.outputs[x]",
      "toJSON(env)",
      "matrix.a",
      "github.token",
    ]) {
      assert.ok(referencesOf(text).includes(null), text);
    }
    assert.deepEqual(referencesOf("steps.a.outputs.b != '' && always()"), ["steps.a.outputs.b"]);
  });
});
