// Contract for `agent-kit doctor`'s harness checks (ADR 0030): each Stage's
// harness, model and effort as its Caller resolves them, the credential, the
// effort, the global model, and the Support Level, all from the pinned tag's
// cli/harnesses.json. git runs for real against a local fixture repository (no
// network); gh is always a fake, so no test reaches GitHub.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { formatReport, runDoctor } from "../cli/src/doctor.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { openKitTag } from "../cli/src/kit-tag.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readRepo = (...p) => readFileSync(join(root, ...p), "utf8");
const KIT = "mnaimfaizy/agent-kit";
/** A tag from before harness choice: it has no cli/harnesses.json. */
const PRE_TAG = "v1.0.0-beta.13";
/** A tag with the fixture facts. */
const TAG = "v1.0.0-beta.14";
const CHECKS = [
  "stage-harness",
  "stage-credential",
  "stage-effort",
  "stage-model",
  "stage-support",
];
const GIT_ID = [
  ["user.name", "t"],
  ["user.email", "t@example.com"],
  ["commit.gpgsign", "false"],
  ["tag.gpgsign", "false"],
  ["maintenance.auto", "false"],
  ["gc.auto", "0"],
].flatMap(([k, v]) => ["-c", `${k}=${v}`]);

function git(cwd, ...args) {
  const r = systemRunner("git", ["-C", cwd, ...GIT_ID, ...args]);
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function writeTree(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

const REUSABLES = [
  "agent-plan-reusable.yml",
  "agent-implement-reusable.yml",
  "agent-review-reusable.yml",
  "agent-review-response-reusable.yml",
  "security-audit-reusable.yml",
  "deep-scan-reusable.yml",
  "agent-resolve-conflicts-reusable.yml",
  "factory-resolve-reusable.yml",
];

let tmp;
let kitUrl;
let consumers = 0;
const openTag = (opts) => openKitTag({ ...opts, remoteUrl: kitUrl });

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-doctor-harness-"));
  const kit = join(tmp, "kit");
  mkdirSync(kit);
  git(kit, "init", "-q");
  writeTree(kit, {
    "kit-owned-paths.txt": ".github/agent-runtime/\n",
    ".github/agent-runtime/hook.mjs": "export const x = 1;\n",
    ...Object.fromEntries(
      REUSABLES.map((f) => [`.github/workflows/${f}`, readRepo(".github/workflows", f)]),
    ),
  });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "before harness choice");
  git(kit, "tag", "-a", PRE_TAG, "-m", PRE_TAG);
  writeTree(kit, { "cli/harnesses.json": readRepo("scripts/fixtures/doctor/harnesses.json") });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "harness facts");
  git(kit, "tag", "-a", TAG, "-m", TAG);
  kitUrl = pathToFileURL(kit).href;
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** An example Caller of this repository, pinned to `tag`. */
const example = (name, tag = TAG) =>
  readRepo("examples", name).replace(/(\.yml)@v[\w.-]+/g, `$1@${tag}`);

const PIPELINE = "plan-implement-review-caller.yml";

/** A Caller with one plan job, its `with:` and `secrets:` lines as given. */
const planCaller = ({
  with: inputs = [],
  secrets = ["claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}"],
} = {}) =>
  [
    "on:",
    "  issues:",
    "    types: [labeled]",
    "jobs:",
    "  plan:",
    `    uses: ${KIT}/.github/workflows/agent-plan-reusable.yml@${TAG}`,
    "    with:",
    '      trigger_label: "agent:plan"',
    ...inputs.map((line) => `      ${line}`),
    ...(typeof secrets === "string"
      ? [`    secrets: ${secrets}`]
      : ["    secrets:", ...secrets.map((line) => `      ${line}`)]),
    "",
  ].join("\n");

function makeConsumer(callers) {
  const dir = join(tmp, `consumer-${++consumers}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  writeTree(dir, {
    ".github/agent-runtime/hook.mjs": "export const x = 1;\n",
    ...Object.fromEntries(
      Object.entries(callers).map(([name, text]) => [`.github/workflows/${name}`, text]),
    ),
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "adopt");
  return dir;
}

const ok = (stdout) => ({ status: 0, stdout, stderr: "" });

/** A fake gh over a repository's and its organization's variables and secrets. */
function fakeGh({ variables = {}, orgVariables = {}, secrets = [], orgSecrets = [] } = {}) {
  return (cmd, args, opts) => {
    if (cmd === "git") return systemRunner(cmd, args, opts);
    assert.equal(cmd, "gh");
    if (args[0] === "repo") {
      return ok(
        JSON.stringify({
          nameWithOwner: "acme/app",
          isInOrganization: true,
          viewerPermission: "ADMIN",
          defaultBranchRef: { name: "main" },
        }),
      );
    }
    assert.deepEqual(args.slice(0, 3), ["api", "--method", "GET"], "gh api calls must be GETs");
    const endpoint = args.find((a) => a.startsWith("repos/") || a.startsWith("orgs/"));
    const jq = args[args.indexOf("--jq") + 1] ?? "";
    const names = {
      "repos/acme/app/actions/secrets": secrets,
      "repos/acme/app/actions/organization-secrets": orgSecrets,
    }[endpoint];
    if (names) return ok(names.join("\n"));
    const values = {
      "repos/acme/app/actions/variables": variables,
      "repos/acme/app/actions/organization-variables": orgVariables,
    }[endpoint];
    if (values) {
      const rows = Object.entries(values);
      return ok(
        rows
          .map(([name, value]) => (jq.includes("@json") ? JSON.stringify([name, value]) : name))
          .join("\n"),
      );
    }
    return { status: 1, stdout: "", stderr: `gh: Not Found (HTTP 404) ${endpoint}` };
  };
}

function doctor({
  callers = { "agent.yml": example(PIPELINE) },
  ci = false,
  openTag: open = openTag,
  ...github
} = {}) {
  const dir = makeConsumer(callers);
  const report = runDoctor({ cwd: dir, runner: fakeGh(github), ci, openTag: open });
  const check = (id) => {
    const found = report.results.find((r) => r.id === id);
    assert.ok(found, `no ${id} check in:\n${formatReport(report)}`);
    return found;
  };
  return { report, check, text: () => formatReport(report) };
}

const lines = (r) => r.details.join("\n");
/** The detail line about one Caller job. */
const about = (r, job) => r.details.find((d) => d.includes(`:${job})`)) ?? "";

describe("stage-harness", () => {
  it("lists each Stage's harness, model and effort, with the source of each", () => {
    const { check } = doctor({
      variables: { AGENT_KIT_PLAN_MODEL: "claude-plan", AGENT_KIT_MODEL: "claude-all" },
      orgVariables: { AGENT_KIT_REVIEW_HARNESS: "codex", AGENT_KIT_EFFORT: "high" },
    });
    const r = check("stage-harness");
    assert.equal(r.status, "pass", JSON.stringify(r));
    assert.equal(
      about(r, "plan"),
      "plan (.github/workflows/agent.yml:plan): " +
        "harness claude-code (the Caller's default); " +
        "model claude-plan (repository variable AGENT_KIT_PLAN_MODEL); " +
        "effort high (organization variable AGENT_KIT_EFFORT)",
    );
    assert.match(about(r, "implement"), /model claude-all \(repository variable AGENT_KIT_MODEL\)/);
    assert.match(
      about(r, "review"),
      /harness codex \(organization variable AGENT_KIT_REVIEW_HARNESS\)/,
    );
  });

  it("names the harness's default model, and says so when a Caller passes no harness", () => {
    const { check } = doctor({
      callers: { "agent.yml": planCaller() },
      variables: { AGENT_KIT_HARNESS: "codex" },
    });
    assert.equal(
      about(check("stage-harness"), "plan"),
      "plan (.github/workflows/agent.yml:plan): " +
        "harness claude-code (default: the Caller passes no harness input, " +
        "so no variable changes it); " +
        "model claude-default-model (claude-code's default model); " +
        "effort none (the model's own default)",
    );
  });

  it("a repository variable wins over an organization one", () => {
    const { check } = doctor({
      variables: { AGENT_KIT_HARNESS: "gemini" },
      orgVariables: { AGENT_KIT_HARNESS: "codex" },
    });
    assert.match(
      about(check("stage-harness"), "plan"),
      /harness gemini \(repository variable AGENT_KIT_HARNESS\); model gemini-default-model/,
    );
  });

  for (const bad of ["claude", "Codex", "custom:", "custom:../x", "custom:a b"]) {
    it(`fails on the harness ${JSON.stringify(bad)}`, () => {
      const { check, report } = doctor({ variables: { AGENT_KIT_PLAN_HARNESS: bad } });
      const r = check("stage-harness");
      assert.equal(r.status, "fail", JSON.stringify(r));
      assert.match(r.summary, /unknown harness/i);
      assert.match(
        lines(r),
        /claude-code, codex, gemini, antigravity, opencode, cursor or custom:<name>/,
      );
      assert.equal(report.exitCode, 1);
    });
  }

  it("accepts a well-formed custom: name", () => {
    const { check } = doctor({ variables: { AGENT_KIT_PLAN_HARNESS: "custom:my-agent_1.0" } });
    assert.equal(check("stage-harness").status, "pass");
  });

  it("reports a setting it cannot evaluate as skipped, never as passed", () => {
    const { check } = doctor({
      callers: { "agent.yml": planCaller({ with: ["harness: ${{ inputs.harness }}"] }) },
    });
    const r = check("stage-harness");
    assert.equal(r.status, "skip", JSON.stringify(r));
    assert.match(lines(r), /harness unknown: doctor cannot evaluate/);
    for (const id of ["stage-credential", "stage-support"]) {
      assert.equal(check(id).status, "skip", id);
    }
  });

  it("skips every harness check in --ci", () => {
    const { check } = doctor({ ci: true });
    for (const id of CHECKS) assert.equal(check(id).status, "skip", id);
  });
});

describe("stage-credential", () => {
  const credential = (options) => doctor(options).check("stage-credential");

  for (const name of ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"]) {
    it(`passes when ${name} is passed and set`, () => {
      const r = credential({ secrets: [name] });
      assert.equal(r.status, "pass", JSON.stringify(r));
    });
  }

  it("passes on an organization secret", () => {
    assert.equal(credential({ orgSecrets: ["ANTHROPIC_API_KEY"] }).status, "pass");
  });

  it("fails when no accepted secret is set, whatever the Kill switch", () => {
    for (const on of ["true", "false"]) {
      const r = credential({
        variables: { AGENT_KIT_AGENT_FLOW_ENABLED: on },
        secrets: ["OPENAI_API_KEY"],
      });
      assert.equal(r.status, "fail", JSON.stringify(r));
      assert.match(
        about(r, "plan"),
        /plan .*harness claude-code.*claude_code_oauth_token or anthropic_api_key/,
      );
      assert.deepEqual(r.fix, ["gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo acme/app"]);
    }
  });

  for (const [flow, file] of [
    ["the agent:resolve-conflicts flow", "resolve-conflicts-caller.yml"],
    ["the Factory's resolve Stage", "factory/factory-resolve.yml"],
  ]) {
    it(`checks the resolve Stage of ${flow} (#824)`, () => {
      const r = credential({
        callers: { "resolve.yml": example(file) },
        variables: { AGENT_KIT_RESOLVE_HARNESS: "codex" },
        secrets: ["ANTHROPIC_API_KEY"],
      });
      assert.equal(r.status, "fail", JSON.stringify(r));
      assert.match(about(r, "resolve"), /^resolve .*harness codex.*openai_api_key/);
    });
  }

  it("asks for the secret of the Stage's own harness", () => {
    const r = credential({
      variables: { AGENT_KIT_REVIEW_HARNESS: "codex" },
      secrets: ["ANTHROPIC_API_KEY"],
    });
    assert.equal(r.status, "fail");
    assert.match(about(r, "review"), /harness codex.*openai_api_key/);
    assert.equal(about(r, "plan"), "");
    assert.deepEqual(r.fix, ["gh secret set OPENAI_API_KEY --repo acme/app"]);
    assert.match(lines(r), /openai_api_key: Create an OpenAI API key\./);
  });

  it("fails when the secret is set but the Caller job does not pass it", () => {
    const r = credential({
      callers: {
        "agent.yml": planCaller({ secrets: ["openai_api_key: ${{ secrets.OPENAI_API_KEY }}"] }),
      },
      secrets: ["CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY"],
    });
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(
      lines(r),
      /pass it in the Caller job: claude_code_oauth_token: \$\{\{ secrets\.CLAUDE_CODE_OAUTH_TOKEN \}\}/,
    );
    assert.deepEqual(r.fix, ["gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo acme/app"]);
  });

  it("names the repository secret the Caller passes, not the input", () => {
    const r = credential({
      callers: {
        "agent.yml": planCaller({ secrets: ["anthropic_api_key: ${{ secrets.MY_KEY }}"] }),
      },
      secrets: ["ANTHROPIC_API_KEY"],
    });
    assert.equal(r.status, "fail");
    assert.deepEqual(r.fix, ["gh secret set MY_KEY --repo acme/app"]);
  });

  it("reads secrets: inherit as passing every secret under its own name", () => {
    const callers = { "agent.yml": planCaller({ secrets: "inherit" }) };
    assert.equal(credential({ callers, secrets: ["ANTHROPIC_API_KEY"] }).status, "pass");
    assert.equal(credential({ callers, secrets: ["MY_KEY"] }).status, "fail");
  });

  it("asks the Deep scan for the API key first", () => {
    const r = credential({
      callers: { "deep.yml": example("deep-scan-caller.yml") },
    });
    assert.deepEqual(r.fix, [
      "gh secret set AGENT_KIT_DEEP_SCAN_ANTHROPIC_API_KEY --repo acme/app",
    ]);
  });

  it("replaces the secrets check's own model credential warning", () => {
    const { check } = doctor();
    const r = check("secrets");
    assert.equal(r.status, "pass", JSON.stringify(r));
  });
});

/** The pinned tag, with `files` read in place of its own. */
const tagWith = (files) => (opts) => {
  const snapshot = openTag(opts);
  return {
    ...snapshot,
    readFile: (path) => (path in files ? files[path] : snapshot.readFile(path)),
  };
};
/** The tag with the facts the kit ships, not the fixture's. */
const shippedFacts = tagWith({ "cli/harnesses.json": readRepo("cli/harnesses.json") });

describe("stage-credential with the shipped facts", () => {
  const deep = (secrets) =>
    doctor({
      callers: { "deep.yml": example("deep-scan-caller.yml") },
      variables: { AGENT_KIT_DEEP_SCAN_HARNESS: "codex" },
      secrets,
      openTag: shippedFacts,
    });

  it("accepts openai_api_key for a Stage on codex", () => {
    const r = deep(["AGENT_KIT_DEEP_SCAN_OPENAI_API_KEY"]).check("stage-credential");
    assert.equal(r.status, "pass", JSON.stringify(r));
  });

  it("asks a Stage on codex for it, whatever else is set", () => {
    const { check } = deep([
      "AGENT_KIT_DEEP_SCAN_ANTHROPIC_API_KEY",
      "AGENT_KIT_DEEP_SCAN_CLAUDE_CODE_OAUTH_TOKEN",
      "AGENT_KIT_ADVISORIES_TOKEN",
    ]);
    const r = check("stage-credential");
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(about(r, "deep-scan"), /harness codex needs openai_api_key/);
    assert.deepEqual(r.fix, ["gh secret set AGENT_KIT_DEEP_SCAN_OPENAI_API_KEY --repo acme/app"]);
    // Two Claude Code secrets fail only a Deep scan that runs claude-code.
    assert.notEqual(check("secrets").status, "fail", JSON.stringify(check("secrets")));
  });

  it("fails a claude-code Deep scan with both of its credentials set", () => {
    const { check } = doctor({
      callers: { "deep.yml": example("deep-scan-caller.yml") },
      secrets: [
        "AGENT_KIT_DEEP_SCAN_ANTHROPIC_API_KEY",
        "AGENT_KIT_DEEP_SCAN_CLAUDE_CODE_OAUTH_TOKEN",
        "AGENT_KIT_ADVISORIES_TOKEN",
      ],
      openTag: shippedFacts,
    });
    const r = check("stage-credential");
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(about(r, "deep-scan"), /two model credentials set/);
    assert.deepEqual(r.fix, []);
    assert.notEqual(check("secrets").status, "fail", JSON.stringify(check("secrets")));
  });
});

// opencode's secrets each name a provider, and a run reads only the one its
// model's provider names, so they are no alternatives of each other.
describe("stage-credential on opencode", () => {
  const SECRETS = {
    anthropic: "AGENT_KIT_DEEP_SCAN_ANTHROPIC_API_KEY",
    openai: "AGENT_KIT_DEEP_SCAN_OPENAI_API_KEY",
    google: "AGENT_KIT_DEEP_SCAN_GEMINI_API_KEY",
  };
  const deep = ({ secrets, ...variables }) =>
    doctor({
      callers: { "deep.yml": example("deep-scan-caller.yml") },
      variables: { AGENT_KIT_DEEP_SCAN_HARNESS: "opencode", ...variables },
      secrets,
      openTag: shippedFacts,
    }).check("stage-credential");
  /** Every provider's secret but `provider`'s. */
  const allBut = (provider) =>
    Object.entries(SECRETS)
      .filter(([name]) => name !== provider)
      .map(([, secret]) => secret);

  for (const [why, variables, provider, input] of [
    ["the default model, with none set", {}, "anthropic", "anthropic_api_key"],
    [
      "the Stage's own model",
      { AGENT_KIT_DEEP_SCAN_MODEL: "openai/gpt-x", AGENT_KIT_MODEL: "google/gemini-x" },
      "openai",
      "openai_api_key",
    ],
    ["AGENT_KIT_MODEL", { AGENT_KIT_MODEL: "google/gemini-x" }, "google", "gemini_api_key"],
    [
      "the default model, when the inherited one is not opencode's",
      { AGENT_KIT_MODEL: "claude-opus-5-5" },
      "anthropic",
      "anthropic_api_key",
    ],
  ]) {
    it(`accepts and names only the secret of ${why}`, () => {
      const passed = deep({ ...variables, secrets: [SECRETS[provider]] });
      assert.equal(passed.status, "pass", JSON.stringify(passed));
      const r = deep({ ...variables, secrets: allBut(provider) });
      assert.equal(r.status, "fail", JSON.stringify(r));
      const line = about(r, "deep-scan");
      assert.match(line, new RegExp(`harness opencode on a ${provider}/ model needs ${input},`));
      for (const other of ["anthropic_api_key", "openai_api_key", "gemini_api_key"]) {
        if (other !== input) assert.doesNotMatch(lines(r), new RegExp(other));
      }
      assert.deepEqual(r.fix, [`gh secret set ${SECRETS[provider]} --repo acme/app`]);
    });
  }

  it("fails a Stage's own model that names no provider it runs on, with every secret set", () => {
    const r = deep({
      AGENT_KIT_DEEP_SCAN_MODEL: "openrouter/some-model",
      secrets: Object.values(SECRETS),
    });
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(about(r, "deep-scan"), /model names no provider opencode runs on/);
    assert.deepEqual(r.fix, []);
  });
});

describe("stage-effort", () => {
  const effort = (variables) => doctor({ variables }).check("stage-effort");

  it("passes an accepted effort, and none at all", () => {
    assert.equal(effort({}).status, "pass");
    assert.equal(effort({ AGENT_KIT_EFFORT: "max" }).status, "pass");
  });

  it("fails the Stage's own value its harness does not accept", () => {
    const r = effort({ AGENT_KIT_PLAN_EFFORT: "minimal" });
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(about(r, "plan"), /Claude Code accepts low, medium, high, xhigh or max/);
    assert.equal(about(r, "review"), "");
  });

  it("goes by the pinned tag's effort values for the Stage's harness", () => {
    const own = { AGENT_KIT_REVIEW_HARNESS: "codex", AGENT_KIT_REVIEW_EFFORT: "minimal" };
    assert.equal(effort(own).status, "pass");
  });

  it("fails a Stage's own effort on a harness with no effort setting", () => {
    const r = effort({ AGENT_KIT_PLAN_HARNESS: "gemini", AGENT_KIT_PLAN_EFFORT: "high" });
    assert.equal(r.status, "fail");
    assert.match(about(r, "plan"), /Gemini CLI has no effort setting/);
  });

  it("warns on an inherited value the harness does not accept, as the run drops it", () => {
    for (const harness of ["claude-code", "gemini"]) {
      const r = effort({ AGENT_KIT_HARNESS: harness, AGENT_KIT_EFFORT: "minimal" });
      assert.equal(r.status, "warn", `${harness}: ${JSON.stringify(r)}`);
      assert.match(about(r, "plan"), /AGENT_KIT_EFFORT is dropped for this Stage/);
    }
  });

  it("fails a value written in the Caller, which is the Stage's own", () => {
    const { check } = doctor({
      callers: { "agent.yml": planCaller({ with: ["effort: turbo"] }) },
    });
    assert.equal(check("stage-effort").status, "fail");
  });
});

describe("stage-model", () => {
  const model = (variables) => doctor({ variables }).check("stage-model");

  it("warns when AGENT_KIT_MODEL reaches a Stage on another harness", () => {
    const r = model({ AGENT_KIT_MODEL: "claude-all", AGENT_KIT_REVIEW_HARNESS: "codex" });
    assert.equal(r.status, "warn", JSON.stringify(r));
    assert.match(about(r, "review"), /AGENT_KIT_MODEL.*codex.*claude-code/);
    assert.equal(about(r, "plan"), "");
    assert.deepEqual(r.fix, ["gh variable set AGENT_KIT_REVIEW_MODEL --repo acme/app"]);
  });

  it("compares with AGENT_KIT_HARNESS when it is set", () => {
    const all = { AGENT_KIT_MODEL: "m", AGENT_KIT_HARNESS: "codex" };
    assert.equal(model(all).status, "pass");
    const r = model({ ...all, AGENT_KIT_PLAN_HARNESS: "claude-code" });
    assert.equal(r.status, "warn");
    assert.match(about(r, "plan"), /claude-code.*codex/);
  });

  it("passes when the Stage has a model of its own", () => {
    const r = model({
      AGENT_KIT_MODEL: "claude-all",
      AGENT_KIT_REVIEW_HARNESS: "codex",
      AGENT_KIT_REVIEW_MODEL: "codex-model",
    });
    assert.equal(r.status, "pass", JSON.stringify(r));
  });
});

describe("stage-support", () => {
  const support = (options) => doctor(options).check("stage-support");

  it("notes documented in a detail line, and does not warn, so --strict stays usable", () => {
    const r = support({});
    assert.equal(r.status, "pass", JSON.stringify(r));
    assert.match(about(r, "plan"), /Support Level documented/);
  });

  it("fails a security Stage below tried", () => {
    const r = support({ callers: { "deep.yml": example("deep-scan-caller.yml") } });
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(about(r, "deep-scan"), /below tried/);
  });

  // At an older tag the static audit still runs claude-code on
  // claude-code-action, where its run is not refused below tried.
  const facts = JSON.parse(readRepo("scripts/fixtures/doctor/harnesses.json"));
  facts.harnesses["claude-code"].supportLevels["security-audit"].level = "documented";
  const belowTried = { "cli/harnesses.json": JSON.stringify(facts) };
  const audit = { callers: { "audit.yml": example("security-audit-caller.yml") } };

  it("notes a security audit below tried while the tag's workflow still runs it", () => {
    const path = ".github/workflows/security-audit-reusable.yml";
    const older = `${readRepo(path)}\n      - uses: anthropics/claude-code-action@v1\n`;
    const r = support({ ...audit, openTag: tagWith({ ...belowTried, [path]: older }) });
    assert.equal(r.status, "pass", JSON.stringify(r));
    assert.match(about(r, "audit"), /documented.*refused once the audit moves to the Launcher/);
  });

  // Codex runs the audit on the Launcher, and its audit cell is at tried (its
  // recorded run), so the tag's kit runs it without a refusal.
  it("passes a Codex security audit at tried on this tag's workflow", () => {
    const r = support({
      ...audit,
      variables: { AGENT_KIT_SECURITY_AUDIT_HARNESS: "codex" },
      openTag: shippedFacts,
    });
    assert.equal(r.status, "pass", JSON.stringify(r));
    assert.equal(about(r, "audit").includes("below tried"), false);
  });

  it("fails a security audit below tried once the tag's workflow has moved", () => {
    const r = support({ ...audit, openTag: tagWith(belowTried) });
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(about(r, "audit"), /below tried/);
  });

  it("fails a Stage on a harness its workflow does not run yet, whatever the facts say", () => {
    const r = support({
      variables: { AGENT_KIT_REVIEW_RESPONSE_HARNESS: "opencode" },
      callers: {
        "agent.yml": example("plan-implement-review-caller.yml"),
        "response.yml": example("review-response-caller.yml"),
      },
      openTag: shippedFacts,
    });
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(
      about(r, "respond"),
      /review-response Stage does not run opencode, so the run is refused/,
    );
    assert.equal(about(r, "plan").includes("refused"), false);
  });

  // The plan's workflow names no one harness either.
  for (const harness of ["codex", "gemini", "antigravity"]) {
    it(`passes a plan on ${harness}, which the tag's kit runs`, () => {
      const r = support({
        variables: { AGENT_KIT_PLAN_HARNESS: harness },
        openTag: shippedFacts,
      });
      assert.equal(r.status, "pass", JSON.stringify(r));
      // Each of these is at tried for the plan, so doctor says nothing of it.
      assert.equal(about(r, "plan"), "");
    });
  }

  // The review's workflow names no one harness, so the tag's cells decide.
  for (const harness of ["codex", "gemini", "antigravity"]) {
    it(`passes a review on ${harness}, which the tag's kit runs`, () => {
      const r = support({
        variables: { AGENT_KIT_REVIEW_HARNESS: harness },
        openTag: shippedFacts,
      });
      assert.equal(r.status, "pass", JSON.stringify(r));
      // Each of these is at tried for the review, so doctor says nothing of it.
      assert.equal(about(r, "review"), "");
    });
  }

  // Antigravity CLI runs implement and the Review response too, at tried.
  it("passes implement and a Review response on antigravity, at tried", () => {
    const r = support({
      variables: {
        AGENT_KIT_IMPLEMENT_HARNESS: "antigravity",
        AGENT_KIT_REVIEW_RESPONSE_HARNESS: "antigravity",
      },
      callers: {
        "agent.yml": example("plan-implement-review-caller.yml"),
        "response.yml": example("review-response-caller.yml"),
      },
      openTag: shippedFacts,
    });
    assert.equal(r.status, "pass", JSON.stringify(r));
    assert.equal(about(r, "implement"), "");
    assert.equal(about(r, "respond"), "");
  });

  it("fails a review on a harness whose cell says the tag's kit does not run it", () => {
    const facts = JSON.parse(readRepo("cli/harnesses.json"));
    facts.harnesses.codex.supportLevels.review.wired = false;
    const r = support({
      variables: { AGENT_KIT_REVIEW_HARNESS: "codex" },
      openTag: tagWith({ "cli/harnesses.json": JSON.stringify(facts) }),
    });
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(about(r, "review"), /review Stage does not run codex, so the run is refused/);
  });

  it("passes a security Stage at tried, on a harness its workflow runs", () => {
    const r = support({
      callers: { "deep.yml": example("deep-scan-caller.yml") },
      variables: { AGENT_KIT_HARNESS: "codex" },
    });
    assert.equal(r.status, "pass", JSON.stringify(r));
  });

  for (const [why, variables, job, message] of [
    [
      "the tag has no adapter for",
      { AGENT_KIT_PLAN_HARNESS: "opencode" },
      "plan",
      /v1\.0\.0-beta\.14 runs no opencode/,
    ],
    [
      "that is a custom: harness the tag does not run",
      { AGENT_KIT_PLAN_HARNESS: "custom:mine" },
      "plan",
      /runs no custom:mine/,
    ],
    [
      "whose pair has no Support Level",
      { AGENT_KIT_IMPLEMENT_HARNESS: "codex" },
      "implement",
      /has no Support Level/,
    ],
    [
      "that Cursor CLI is never offered",
      { AGENT_KIT_REVIEW_RESPONSE_HARNESS: "cursor" },
      "respond",
      /Cursor CLI runs only plan, implement and review/,
    ],
  ]) {
    it(`fails a Stage on a harness ${why}`, () => {
      const r = support({
        callers: {
          "agent.yml": example(PIPELINE),
          "respond.yml": example("review-response-caller.yml"),
        },
        variables,
      });
      assert.equal(r.status, "fail", JSON.stringify(r));
      assert.match(about(r, job), message);
    });
  }
});

describe("a pinned tag without harnesses.json", () => {
  const callers = { "agent.yml": example(PIPELINE, PRE_TAG) };

  it("skips the harness checks with a reason", () => {
    const { check, report } = doctor({ callers });
    for (const id of CHECKS) {
      assert.equal(check(id).status, "skip", id);
      assert.match(check(id).summary, /v1\.0\.0-beta\.13 predates harness choice/);
    }
    assert.equal(
      report.results.find((r) => r.id === "harness-variables"),
      undefined,
    );
  });

  it("warns on any AGENT_KIT_*_HARNESS variable set, which the tag ignores", () => {
    const { check } = doctor({
      callers,
      variables: { AGENT_KIT_HARNESS: "codex", AGENT_KIT_MODEL: "m" },
      orgVariables: { AGENT_KIT_DEEP_SCAN_HARNESS: "codex" },
    });
    const r = check("harness-variables");
    assert.equal(r.status, "warn", JSON.stringify(r));
    assert.match(lines(r), /AGENT_KIT_HARNESS is ignored/);
    assert.match(lines(r), /AGENT_KIT_DEEP_SCAN_HARNESS is ignored/);
    assert.doesNotMatch(lines(r), /AGENT_KIT_MODEL/);
  });

  it("keeps the secrets check's model credential warning", () => {
    const r = doctor({ callers }).check("secrets");
    assert.equal(r.status, "warn", JSON.stringify(r));
    assert.match(lines(r), /no model credential set/);
  });
});

describe("settings doctor cannot see", () => {
  const plain = planCaller();
  // Each hides the inputs the job passes from doctor's reader, so none of them
  // may be read as a job that passes none.
  for (const [what, text] of [
    [
      "a flow mapping",
      plain.replace(/ {4}with:\n.*\n/, "    with: { harness: codex, effort: turbo }\n"),
    ],
    ["an alias", plain.replace(/ {4}with:\n.*\n/, "    with: *stage-defaults\n")],
    ["an anchor", plain.replace("    with:\n", "    with: &stage-defaults\n")],
    ["a merge key", plain.replace("    with:\n", "    with:\n      <<: *stage-defaults\n")],
    ["a merge key on the job", plain.replace(/ {4}with:\n.*\n/, "    <<: *stage-job\n")],
    ["an aliased value", planCaller({ with: ["harness: *the-harness"] })],
  ]) {
    it(`skips the Stage checks on a with: block that uses ${what}`, () => {
      const { check, report } = doctor({
        callers: { "agent.yml": text },
        secrets: ["CLAUDE_CODE_OAUTH_TOKEN"],
      });
      for (const id of CHECKS) {
        const r = check(id);
        assert.equal(r.status, "skip", `${id}: ${JSON.stringify(r)}`);
      }
      assert.match(lines(check("stage-harness")), /harness unknown: .*(with:|\*the-harness)/);
      assert.equal(report.results.filter((r) => /^stage-/.test(r.id)).length, CHECKS.length);
    });
  }

  /** gh, refusing to list one of the organization's lists. */
  const without = (endpoint, github) => {
    const gh = fakeGh(github);
    return (cmd, args, opts) =>
      args.includes(`repos/acme/app/actions/${endpoint}`)
        ? { status: 1, stdout: "", stderr: "gh: Resource not accessible (HTTP 403)" }
        : gh(cmd, args, opts);
  };

  it("skips a credential it cannot see when organization secrets cannot be listed", () => {
    const dir = makeConsumer({ "agent.yml": example(PIPELINE) });
    const runner = without("organization-secrets", {});
    const report = runDoctor({ cwd: dir, runner, openTag });
    const r = report.results.find((x) => x.id === "stage-credential");
    assert.equal(r.status, "skip", JSON.stringify(r));
    assert.match(lines(r), /Organization secrets could not be read/);
    assert.deepEqual(r.fix, []);
  });

  it("still fails a job that passes no accepted secret, listed or not", () => {
    const dir = makeConsumer({
      "agent.yml": planCaller({ secrets: ["openai_api_key: ${{ secrets.OPENAI_API_KEY }}"] }),
    });
    const runner = without("organization-secrets", {});
    const report = runDoctor({ cwd: dir, runner, openTag });
    const r = report.results.find((x) => x.id === "stage-credential");
    assert.equal(r.status, "fail", JSON.stringify(r));
  });

  it("never passes a Stage check when organization variables cannot be read", () => {
    const dir = makeConsumer({ "agent.yml": example(PIPELINE) });
    const gh = fakeGh({ secrets: ["ANTHROPIC_API_KEY"] });
    const runner = (cmd, args, opts) =>
      args.includes("repos/acme/app/actions/organization-variables")
        ? { status: 1, stdout: "", stderr: "gh: Resource not accessible (HTTP 403)" }
        : gh(cmd, args, opts);
    const report = runDoctor({ cwd: dir, runner, openTag });
    for (const id of CHECKS) {
      const r = report.results.find((x) => x.id === id);
      assert.equal(r.status, "skip", `${id}: ${JSON.stringify(r)}`);
      assert.match(r.summary, /could not be read/);
      assert.match(lines(r), /Organization variables could not be read/);
    }
  });
});

describe("a harnesses.json doctor cannot read", () => {
  it("fails stage-harness and skips the rest", () => {
    const broken = (opts) => {
      const snapshot = openTag(opts);
      return {
        ...snapshot,
        readFile: (path) => (path === "cli/harnesses.json" ? "{" : snapshot.readFile(path)),
      };
    };
    const dir = makeConsumer({ "agent.yml": example(PIPELINE) });
    const report = runDoctor({ cwd: dir, runner: fakeGh(), openTag: broken });
    const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));
    assert.equal(byId["stage-harness"].status, "fail");
    assert.match(byId["stage-harness"].summary, /harnesses\.json/);
    assert.equal(byId["stage-credential"].status, "skip");
  });
});

/** The example Callers the Factory's Workflow engine runs the Stages from (#681). */
const FACTORY_CALLERS = ["plan", "build", "review", "security"];
const factoryCallers = () =>
  Object.fromEntries(
    FACTORY_CALLERS.map((name) => [`factory-${name}.yml`, example(`factory/factory-${name}.yml`)]),
  );

describe("stage-credential over the example Factory Callers", () => {
  const factory = (options) =>
    doctor({ callers: factoryCallers(), openTag: shippedFacts, ...options });
  /** The detail lines about a Caller file's jobs. */
  const aboutFile = (r, file) => r.details.filter((d) => d.includes(`/${file}:`));

  it("with only CLAUDE_CODE_OAUTH_TOKEN and no harness variable: every Stage is satisfied", () => {
    // Every example Caller defaults to claude-code, the security one included
    // (it reads AGENT_KIT_FACTORY_SECURITY_HARNESS alone).
    const r = factory({ secrets: ["CLAUDE_CODE_OAUTH_TOKEN"] }).check("stage-credential");
    assert.equal(r.status, "pass", JSON.stringify(r));
  });

  it("with AGENT_KIT_FACTORY_SECURITY_HARNESS=codex the security Stage needs openai_api_key", () => {
    const r = factory({
      secrets: ["CLAUDE_CODE_OAUTH_TOKEN"],
      variables: { AGENT_KIT_FACTORY_SECURITY_HARNESS: "codex" },
    }).check("stage-credential");
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.equal(aboutFile(r, "factory-security.yml").length, 1, lines(r));
    assert.match(
      aboutFile(r, "factory-security.yml")[0],
      /security-audit .*:security\): harness codex needs openai_api_key/,
    );
    assert.deepEqual(r.fix, ["gh secret set OPENAI_API_KEY --repo acme/app"]);
  });

  it("AGENT_KIT_REVIEW_HARNESS=codex reports the review Stage missing openai_api_key", () => {
    const r = factory({
      secrets: ["CLAUDE_CODE_OAUTH_TOKEN"],
      variables: {
        AGENT_KIT_REVIEW_HARNESS: "codex",
        AGENT_KIT_FACTORY_SECURITY_HARNESS: "claude-code",
      },
    }).check("stage-credential");
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.equal(r.details.filter((d) => /needs openai_api_key/.test(d)).length, 1, lines(r));
    assert.match(
      aboutFile(r, "factory-review.yml")[0],
      /review .*harness codex needs openai_api_key/,
    );
    assert.deepEqual(aboutFile(r, "factory-plan.yml"), []);
    assert.deepEqual(r.fix, ["gh secret set OPENAI_API_KEY --repo acme/app"]);
  });
});

describe("the advisories token of a Factory security Caller", () => {
  const TOKEN = "AGENT_KIT_ADVISORIES_TOKEN";
  const AUDIT = ".github/workflows/security-audit-reusable.yml";
  /** The tag's audit reusable, with advisories_token declared as `required`. */
  const declaring = (required) => {
    const text = readRepo(AUDIT).replace(
      /(advisories_token:\n\s+description:[^\n]*\n\s+required: )true/,
      `$1${required}`,
    );
    assert.ok(text.includes(`required: ${required}`), "the fixture edit found the declaration");
    return tagWith({
      "cli/harnesses.json": readRepo("cli/harnesses.json"),
      [AUDIT]: text,
    });
  };
  const security = (callerName, { required = true, secrets = ["CLAUDE_CODE_OAUTH_TOKEN"] } = {}) =>
    doctor({
      callers: { [callerName.split("/").pop()]: example(callerName) },
      variables: { AGENT_KIT_FACTORY_SECURITY_HARNESS: "claude-code" },
      secrets,
      openTag: declaring(required),
    });
  const explained = (r) => r.details.find((d) => d.includes(TOKEN));

  for (const declared of [true, false]) {
    it(`is required for a factory: true Caller whatever the tag declares (${declared}), and says why`, () => {
      const r = security("factory/factory-security.yml", { required: declared }).check("secrets");
      assert.equal(r.status, "fail", JSON.stringify(r));
      assert.match(r.summary, /1 required secret\(s\) missing/);
      const line = explained(r);
      assert.match(line, /^required, not set: AGENT_KIT_ADVISORIES_TOKEN \(/);
      assert.match(line, /the Factory's security Stage holds every audit without it/);
      assert.match(line, /docs\/factory\/setup\.md/);
      assert.deepEqual(r.fix, [`gh secret set ${TOKEN} --repo acme/app`]);
    });
  }

  it("passes once it is set", () => {
    const { check } = security("factory/factory-security.yml", {
      secrets: ["CLAUDE_CODE_OAUTH_TOKEN", TOKEN],
    });
    assert.equal(check("secrets").status, "pass", JSON.stringify(check("secrets")));
  });

  it("stays optional for a plain security-audit Caller on a tag that declares it optional", () => {
    const r = security("security-audit-caller.yml", { required: false }).check("secrets");
    assert.equal(r.status, "warn", JSON.stringify(r));
    assert.match(explained(r), /^optional, not set: AGENT_KIT_ADVISORIES_TOKEN \(/);
    assert.ok(!/holds every audit/.test(lines(r)), lines(r));
  });

  it("is required for a plain security-audit Caller on a tag that declares it so, with no Factory reason", () => {
    const r = security("security-audit-caller.yml", { required: true }).check("secrets");
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(explained(r), /^required, not set: AGENT_KIT_ADVISORIES_TOKEN \(/);
    assert.ok(!/holds every audit/.test(lines(r)), lines(r));
  });

  it("is reported when a factory: true Caller passes no advisories_token at all", () => {
    const text = example("factory/factory-security.yml").replace(/^\s+advisories_token:.*\n/m, "");
    const r = doctor({
      callers: { "factory-security.yml": text },
      variables: { AGENT_KIT_FACTORY_SECURITY_HARNESS: "claude-code" },
      secrets: ["CLAUDE_CODE_OAUTH_TOKEN"],
      openTag: declaring(false),
    }).check("secrets");
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(
      lines(r),
      /does not pass required secret "advisories_token" to security-audit-reusable\.yml/,
    );
    assert.match(lines(r), /the Factory's security Stage holds every audit without it/);
  });
});

describe("the security fix token of a security-audit Caller", () => {
  const TOKEN = "AGENT_KIT_SECURITY_FIX_TOKEN";
  const audit = (secrets) =>
    doctor({
      callers: { "security-audit-caller.yml": example("security-audit-caller.yml") },
      secrets: ["CLAUDE_CODE_OAUTH_TOKEN", "AGENT_KIT_ADVISORIES_TOKEN", ...secrets],
      openTag: tagWith({
        "cli/harnesses.json": readRepo("cli/harnesses.json"),
        ".github/workflows/security-audit-reusable.yml": readRepo(
          ".github/workflows/security-audit-reusable.yml",
        ),
      }),
    }).check("secrets");
  const RULE = /require the check "audit \/ Security audit" in a branch protection rule/;

  it("is listed when it is not set, with what it is for", () => {
    const r = audit([]);
    assert.equal(r.status, "warn", JSON.stringify(r));
    const line = r.details.find((d) => d.startsWith(`optional, not set: ${TOKEN} (`));
    assert.match(line, /pushes a Fix pass patch with it/);
    assert.ok(r.fix.includes(`gh secret set ${TOKEN} --repo acme/app`), r.fix.join("\n"));
    assert.match(lines(r), RULE);
  });

  it("recommends the branch protection rule once it is set too", () => {
    assert.match(lines(audit([TOKEN])), RULE);
  });

  it("says with the rule that the check fails for a login outside allowlist_actors", () => {
    const line = audit([TOKEN]).details.find((d) => RULE.test(d));
    assert.match(line, /first list in allowlist_actors every login that .*pushes to/);
  });

  it("recommends no rule to a Factory Caller, whose merge gate holds the merge", () => {
    const r = doctor({
      callers: { "factory-security.yml": example("factory/factory-security.yml") },
      variables: { AGENT_KIT_FACTORY_SECURITY_HARNESS: "claude-code" },
      secrets: ["CLAUDE_CODE_OAUTH_TOKEN", "AGENT_KIT_ADVISORIES_TOKEN"],
    }).check("secrets");
    assert.doesNotMatch(lines(r), /branch protection rule/);
  });
});
