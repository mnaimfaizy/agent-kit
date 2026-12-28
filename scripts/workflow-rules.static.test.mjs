// See ADR 0061
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { isMapping, parseYamlSubset } from "../cli/src/yaml-subset.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function workflowFiles() {
  const pick = (dir, keep) =>
    readdirSync(join(ROOT, dir))
      .filter(keep)
      .sort()
      .map((name) => `${dir}/${name}`);
  return [
    ...pick(".github/workflows", (n) => n.endsWith(".yml")),
    ...pick("examples", (n) => n.endsWith("-caller.yml")),
    ...pick("examples/factory", (n) => n.endsWith(".yml")),
  ];
}

/** The items of a flow sequence such as `[a, "b"]`, which the parser keeps as raw text. */
function flowItems(value) {
  if (Array.isArray(value)) return value.map(String);
  const text = String(value ?? "").trim();
  if (!text.startsWith("[") || !text.endsWith("]")) return text === "" ? [] : [text];
  return text
    .slice(1, -1)
    .split(",")
    .map((item) => item.trim().replace(/^(["'])(.*)\1$/, "$2"))
    .filter(Boolean);
}

function triggers(workflow) {
  const on = workflow.on;
  return isMapping(on) ? Object.keys(on) : flowItems(on);
}

function jobsOf(workflow) {
  return Object.entries(isMapping(workflow.jobs) ? workflow.jobs : {});
}

// A step is named by its `name:`, which is what an exception matches; an
// unnamed step is named by its job, place and what it runs.
function stepsOf(workflow) {
  return jobsOf(workflow).flatMap(([job, body]) =>
    (Array.isArray(body?.steps) ? body.steps : []).map((step, i) => ({
      job,
      step: isMapping(step) ? step : {},
      where: step?.name ?? `${job} step ${i + 1} (${step?.uses ?? "run"})`,
    })),
  );
}

// Each place a value sits: a step's or a job's `run:`, `if:` and `with:`.
function fields(workflow, keys) {
  const out = [];
  const add = (where, holder) => {
    for (const key of keys) {
      const value = holder?.[key];
      if (value == null) continue;
      const texts = isMapping(value) ? Object.values(value) : [value];
      for (const text of texts) out.push({ where, text: String(text ?? "") });
    }
  };
  for (const [job, body] of jobsOf(workflow)) add(`job ${job}`, body);
  for (const { step, where } of stepsOf(workflow)) add(where, step);
  return out;
}

// Each place an action or a workflow is called: `uses:` on a step or a job.
function usesOf(workflow) {
  return [
    ...jobsOf(workflow)
      .filter(([, body]) => body?.uses)
      .map(([job, body]) => ({ where: `job ${job}`, uses: body.uses, with: body.with })),
    ...stepsOf(workflow)
      .filter(({ step }) => step.uses)
      .map(({ step, where }) => ({ where, uses: step.uses, with: step.with })),
  ];
}

// GitHub's own list of event fields an outsider writes, as expression text.
const EVENT_TEXT =
  /\bgithub\.head_ref\b|\bgithub\.event\.[\w.*[\]'"-]*?\b(?:title|body|message|page_name|head\.ref|head\.label|head\.repo\.default_branch|author\.(?:email|name))\b/;
const CHECKOUT = /^actions\/checkout@/;
const SHA = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/;
const NOT_ALLOWED =
  /^actions\/(?:upload-artifact|upload-pages-artifact|cache|attest|attest-build-provenance|attest-sbom)(?:\/[\w-]+)?@/;

// A setup action caches through its own inputs. Two turn a cache on unless
// told not to: setup-node once package.json names a packageManager, and
// setup-uv on GitHub-hosted runners, where `enable-cache: auto` means on.
function cachesByInput(uses, w) {
  const cache = String(w?.cache ?? "").trim();
  if (cache !== "" && cache !== "false") return true;
  if (String(w?.["enable-cache"]) === "true") return true;
  if (String(uses).startsWith("astral-sh/setup-uv@")) {
    return String(w?.["enable-cache"]) !== "false";
  }
  return (
    String(uses).startsWith("actions/setup-node@") &&
    String(w?.["package-manager-cache"]) !== "false"
  );
}

/**
 * The rules. `check` returns where a workflow breaks the rule; a place is a
 * step's name, `job <id>` or a top-level key such as `permissions.issues`.
 * @type {{ id: number, rule: string, check: (workflow: object, file: string) => string[] }[]}
 */
const RULES = [
  {
    id: 1,
    rule: "every `uses:` is pinned to a full commit SHA, a local `./` path excepted",
    check: (wf) =>
      usesOf(wf)
        .filter(({ uses }) => !String(uses).startsWith("./") && !SHA.test(String(uses)))
        .map(({ where }) => where),
  },
  {
    id: 2,
    rule: "every `actions/checkout` sets `persist-credentials: false`",
    check: (wf) =>
      usesOf(wf)
        .filter(({ uses }) => CHECKOUT.test(String(uses)))
        .filter((u) => String(u.with?.["persist-credentials"]) !== "false")
        .map(({ where }) => where),
  },
  {
    id: 3,
    rule: "a top-level `permissions:` grants nothing but `read`",
    check: (wf) => {
      const block = wf.permissions;
      if (block === undefined || block === null) return ["permissions"];
      if (!isMapping(block))
        return String(block).trim() === "{}" || block === "read-all" ? [] : ["permissions"];
      return Object.entries(block)
        .filter(([, level]) => level !== "read" && level !== "none")
        .map(([scope]) => `permissions.${scope}`);
    },
  },
  {
    id: 4,
    rule: "only publish-cli.yml grants `id-token: write`, a listed job excepted",
    check: (wf, file) => {
      if (file === ".github/workflows/publish-cli.yml") return [];
      const blocks = [
        ["permissions", wf.permissions],
        ...jobsOf(wf).map(([job, b]) => [`job ${job}`, b?.permissions]),
      ];
      return blocks
        .filter(
          ([, block]) =>
            block === "write-all" || (isMapping(block) && block["id-token"] === "write"),
        )
        .map(([where]) => where);
    },
  },
  {
    id: 5,
    rule: "no `${{ }}` expression inside a `run:` script",
    check: (wf) =>
      fields(wf, ["run"])
        .filter(({ text }) => text.includes("${{"))
        .map(({ where }) => where),
  },
  {
    id: 6,
    rule: "no step uploads, caches or attests",
    check: (wf) =>
      usesOf(wf)
        .filter(({ uses, with: w }) => NOT_ALLOWED.test(String(uses)) || cachesByInput(uses, w))
        .map(({ where }) => where),
  },
  {
    id: 7,
    rule: "no event text (a title, a body, `head_ref`) in `run:`, `if:` or `with:`",
    check: (wf) =>
      fields(wf, ["run", "if", "with"])
        .filter(({ text }) => EVENT_TEXT.test(text))
        .map(({ where }) => where),
  },
  {
    id: 8,
    rule: "a workflow a pull request triggers has a `concurrency` group",
    check: (wf) =>
      triggers(wf).some((t) => t === "pull_request" || t === "pull_request_target") &&
      !wf.concurrency
        ? ["concurrency"]
        : [],
  },
];

const WF = ".github/workflows/";
const KIT_TAG =
  "A Consumer calls the kit's reusable workflows by release tag, which the caller contract requires.";
const TOP_WRITE =
  "Granted at the top level before this rule; moving it to the jobs that need it changes the Consumer's caller.";
const HAND_OFF =
  "The launcher hands its result to the publish job, which holds the write token; this is the job's one upload.";
const START_PROOF =
  "GitHub gives a job the identity token that is the Start proof only with this right; the job has no checkout, no install and no other right.";
const SEALED =
  "The ciphertext of a sealed audit crosses to the job that delivers it; only the transfer's key holder can open it.";
const FACTS =
  "A later delivery needs the same Execution facts; the file holds ids, counts and digests, and no finding, word or secret.";
const NO_GROUP = "Has no concurrency group yet; listed to be closed.";

/** @type {{ rule: number, file: string, step: string, why: string }[]} */
const EXCEPTIONS = [
  {
    rule: 5,
    file: `${WF}security-audit-reusable.yml`,
    step: "Optional consumer scanner command",
    why: "Running the Consumer's own scanner command is what the step is for.",
  },

  ...[
    ["examples/comment-audit-caller.yml", "job audit"],
    ["examples/deep-scan-caller.yml", "job deep-scan"],
    ["examples/plan-implement-review-caller.yml", "job plan"],
    ["examples/plan-implement-review-caller.yml", "job implement"],
    ["examples/plan-implement-review-caller.yml", "job review"],
    ["examples/resolve-conflicts-caller.yml", "job resolve"],
    ["examples/review-response-caller.yml", "job respond"],
    ["examples/security-audit-caller.yml", "job audit"],
    ["examples/factory/factory-build.yml", "job build"],
    ["examples/factory/factory-ci-repair.yml", "job repair"],
    ["examples/factory/factory-dispatcher.yml", "job dispatcher"],
    ["examples/factory/factory-plan.yml", "job plan"],
    ["examples/factory/factory-qa.yml", "job qa"],
    ["examples/factory/factory-resolve.yml", "job resolve"],
    ["examples/factory/factory-review-respond.yml", "job respond"],
    ["examples/factory/factory-review.yml", "job review"],
    ["examples/factory/factory-security.yml", "job security"],
  ].map(([file, step]) => ({ rule: 1, file, step, why: KIT_TAG })),

  ...[
    [`${WF}agent-implement-reusable.yml`, "Hand over the Factory's Allowed paths"],
    [`${WF}agent-implement-reusable.yml`, "Hand over the Stage result and the bundle"],
    [`${WF}agent-resolve-conflicts-reusable.yml`, "Hand over the Stage result and the bundle"],
    [`${WF}agent-review-response-reusable.yml`, "Hand over the Stage result and the bundle"],
    [`${WF}factory-ci-repair-reusable.yml`, "Hand over the Allowed paths"],
    [`${WF}factory-ci-repair-reusable.yml`, "Hand over the repair"],
    [`${WF}factory-resolve-reusable.yml`, "Hand over the Allowed paths"],
    [`${WF}factory-resolve-reusable.yml`, "Hand over the resolution"],
    [`${WF}security-audit-reusable.yml`, "Hand on the Fix pass patch"],
  ].map(([file, step]) => ({ rule: 6, file, step, why: HAND_OFF })),

  { rule: 4, file: `${WF}security-confidential-reusable.yml`, step: "job start", why: START_PROOF },
  {
    rule: 6,
    file: `${WF}security-confidential-reusable.yml`,
    step: "Upload the ciphertext",
    why: SEALED,
  },
  {
    rule: 6,
    file: `${WF}security-confidential-reusable.yml`,
    step: "Upload the Execution facts",
    why: FACTS,
  },

  ...["Set up uv (cached)", "Set up Node (npm cache)"].map((step) => ({
    rule: 6,
    file: `${WF}ci.yml`,
    step,
    why: "The Lint job runs no pull request code with a token and publishes nothing; its cache only speeds up the tools.",
  })),

  ...Object.entries({
    [`${WF}agent-plan-reusable.yml`]: "issues",
    [`${WF}agent-resolve-conflicts-reusable.yml`]: "pull-requests",
    [`${WF}agent-review-response-reusable.yml`]: "contents pull-requests actions",
    [`${WF}agent-review-reusable.yml`]: "pull-requests actions",
    [`${WF}comment-audit-reusable.yml`]: "issues",
    [`${WF}dogfood-agent-pipeline.yml`]: "contents issues pull-requests",
    [`${WF}dogfood-comment-audit.yml`]: "issues",
    [`${WF}dogfood-resolve-conflicts.yml`]: "pull-requests",
    [`${WF}dogfood-review-response.yml`]: "contents pull-requests actions",
    [`${WF}dogfood-security-audit.yml`]: "pull-requests security-events",
    [`${WF}factory-dispatcher-reusable.yml`]: "contents issues pull-requests actions statuses",
    [`${WF}factory-dispatcher.yml`]: "contents issues pull-requests actions statuses",
    [`${WF}factory-qa-reusable.yml`]: "pull-requests",
    [`${WF}links.yml`]: "issues",
    [`${WF}security-audit-reusable.yml`]: "pull-requests security-events",
    "examples/comment-audit-caller.yml": "issues",
    "examples/plan-implement-review-caller.yml": "contents issues pull-requests",
    "examples/resolve-conflicts-caller.yml": "pull-requests",
    "examples/review-response-caller.yml": "contents pull-requests actions",
    "examples/security-audit-caller.yml": "pull-requests security-events",
    "examples/factory/factory-dispatcher.yml": "contents issues pull-requests actions statuses",
  }).flatMap(([file, scopes]) =>
    scopes
      .split(" ")
      .map((scope) => ({ rule: 3, file, step: `permissions.${scope}`, why: TOP_WRITE })),
  ),

  ...[
    `${WF}dogfood-agent-pipeline.yml`,
    `${WF}dogfood-resolve-conflicts.yml`,
    `${WF}dogfood-review-response.yml`,
    `${WF}factory-dispatcher.yml`,
    "examples/plan-implement-review-caller.yml",
    "examples/resolve-conflicts-caller.yml",
    "examples/review-response-caller.yml",
    "examples/security-audit-caller.yml",
    "examples/factory/factory-dispatcher.yml",
  ].map((file) => ({ rule: 8, file, step: "concurrency", why: NO_GROUP })),
];

const PIN = "0123456789abcdef0123456789abcdef01234567";
const CLEAN = `
on: [pull_request, push]
permissions:
  contents: read
  issues: none
concurrency:
  group: x-\${{ github.ref }}
jobs:
  build:
    runs-on: ubuntu-latest
    if: github.event.pull_request.draft == false
    steps:
      - uses: actions/checkout@${PIN} # v7
        with:
          persist-credentials: false
      - uses: ./.github/actions/local
      - uses: actions/setup-node@${PIN} # v7
        with:
          package-manager-cache: false
      - name: Title
        env:
          TITLE: \${{ github.event.pull_request.title }}
        run: echo "$TITLE"
`;
const swap = (from, to) => {
  assert.ok(CLEAN.includes(from), from);
  return CLEAN.replace(from, to);
};
const BROKEN = {
  1: swap(`checkout@${PIN}`, "checkout@v7"),
  2: swap("persist-credentials: false", "fetch-depth: 0"),
  3: swap("contents: read", "contents: write"),
  4: swap("contents: read", "contents: read\n  id-token: write"),
  5: swap('echo "$TITLE"', 'echo "${{ inputs.x }}"'),
  6: [
    swap("./.github/actions/local", `actions/cache@${PIN}`),
    swap("package-manager-cache: false", "cache: npm"),
    swap("package-manager-cache: false", "node-version: 22"),
    swap(
      "./.github/actions/local",
      `astral-sh/setup-uv@${PIN}\n        with:\n          enable-cache: true`,
    ),
    swap("./.github/actions/local", `astral-sh/setup-uv@${PIN}`),
    swap(
      "./.github/actions/local",
      `astral-sh/setup-uv@${PIN}\n        with:\n          enable-cache: auto`,
    ),
  ],
  7: swap("draft == false", "title == 'x'"),
  8: swap("concurrency:\n  group: x-${{ github.ref }}\n", ""),
};

const EXCEPTED = (rule, file, where) =>
  EXCEPTIONS.some((e) => e.rule === rule && e.file === file && e.step === where);

const PARSED = workflowFiles().map((file) => ({
  file,
  workflow: parseYamlSubset(readFileSync(join(ROOT, file), "utf8")),
}));

describe("rules every workflow keeps", () => {
  it("reads every workflow and caller", () => {
    assert.ok(PARSED.length >= 30, `${PARSED.length} files`);
    for (const { file, workflow } of PARSED)
      assert.ok(jobsOf(workflow).length > 0, `${file}: no jobs read`);
  });

  for (const { id, rule, check } of RULES) {
    it(`rule ${id}: ${rule}`, () => {
      const broken = PARSED.flatMap(({ file, workflow }) =>
        check(workflow, file)
          .filter((where) => !EXCEPTED(id, file, where))
          .map((where) => `${file}: ${where}`),
      );
      assert.deepEqual(broken, []);
    });
  }

  it("each rule passes a clean workflow and catches the break written for it", () => {
    for (const { id, check } of RULES) {
      assert.deepEqual(
        check(parseYamlSubset(CLEAN), "x.yml"),
        [],
        `rule ${id} on the clean workflow`,
      );
      for (const [i, text] of [BROKEN[id]].flat().entries()) {
        const broken = parseYamlSubset(text);
        assert.ok(check(broken, "x.yml").length > 0, `rule ${id} misses break ${i + 1}`);
      }
    }
  });

  it("every exception still names a place that breaks its rule, and says why", () => {
    const files = new Set(PARSED.map(({ file }) => file));
    for (const e of EXCEPTIONS) {
      const label = `rule ${e.rule}, ${e.file}, ${e.step}`;
      assert.ok(e.why?.length > 20, `${label}: give the reason`);
      assert.ok(files.has(e.file), `${label}: no such workflow`);
      const rule = RULES.find((r) => r.id === e.rule);
      assert.ok(rule, `${label}: no such rule`);
      const { workflow } = PARSED.find(({ file }) => file === e.file);
      assert.ok(
        rule.check(workflow, e.file).includes(e.step),
        `${label}: nothing breaks the rule there; drop it`,
      );
    }
  });
});
