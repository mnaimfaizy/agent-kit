// Contract for `agent-kit doctor` (cli/): the pre-manifest refusal, the
// Kit-owned tree comparison, pin agreement, secret and variable derivation,
// and the fail / warn / skip exit codes. git runs for real against local
// fixture repositories (no network); gh is always a fake, so no test reaches
// GitHub.

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  findKitPins,
  parseCaller,
  parseKitUses,
  readWorkflows,
  variableRefs,
} from "../cli/src/callers.mjs";
import { checkLabels, triggerLabels } from "../cli/src/checks/labels.mjs";
import { modeSource } from "../cli/src/checks/review-response.mjs";
import { command, sanitizeLine, shellQuote } from "../cli/src/checks/result.mjs";
import { checkPins } from "../cli/src/checks/pins.mjs";
import { callsDocker } from "../cli/src/checks/setup-commands.mjs";
import {
  checkCreationRule,
  checkTagRuleset,
  checkUpdateRule,
  coversRef,
  fnmatchToRegExp,
  riskyBypassActors,
  workflowsPushingTagsWithToken,
} from "../cli/src/checks/rulesets.mjs";
import {
  checkSecrets,
  checkVariables,
  deriveRequirements,
  RENAMED_VARIABLES,
} from "../cli/src/checks/secrets-and-variables.mjs";
import { main } from "../cli/src/cli.mjs";
import { formatReport, guarded, LOCAL_ONLY_CHECKS, runDoctor } from "../cli/src/doctor.mjs";
import {
  allowedCommands,
  firstLine,
  RUNTIME_CLIS,
  runnerFor,
  systemRunner,
} from "../cli/src/exec.mjs";
import { parseKitOwnedPaths } from "../cli/src/kit-owned-paths.mjs";
import { openKitRepo, openKitTag, PreManifestTagError } from "../cli/src/kit-tag.mjs";
import { filterDrivers, localTreeHashes } from "../cli/src/local-tree.mjs";
import { upgradeCommand } from "../cli/src/tags.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readRepo = (...p) => readFileSync(join(root, ...p), "utf8");
const KIT = "mnaimfaizy/agent-kit";
const TAG = "v1.0.0-alpha.12";
const OLD_TAG = "v1.0.0-alpha.10";
// A tag from before harness choice: it has no cli/harnesses.json.
const PRE_HARNESS_TAG = "v1.0.0-alpha.13";
// This CLI's own version: doctor names it when the pinned tag is older.
const CLI_VERSION = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "cli", "package.json"), "utf8"),
).version;
const GIT_ID = [
  "-c",
  "user.name=t",
  "-c",
  "user.email=t@example.com",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "tag.gpgsign=false",
  // No background maintenance from the fixture's own commits: a detached
  // `git maintenance run --auto` can add or remove objects/maintenance.lock
  // while a test compares the object store before and after doctor runs.
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
];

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

const KIT_OWNED = "# test manifest\n.claude/skills/code-review/\n.github/agent-runtime/\n";
const KIT_FILES = {
  ".claude/skills/code-review/SKILL.md": "# code review\n",
  ".claude/skills/code-review/notes/a.md": "nested\n",
  ".github/agent-runtime/hook.mjs": "export const x = 1;\n",
  ".github/workflows/agent-implement-reusable.yml": readRepo(
    ".github/workflows/agent-implement-reusable.yml",
  ),
  ".github/workflows/agent-plan-reusable.yml": readRepo(
    ".github/workflows/agent-plan-reusable.yml",
  ),
  ".github/workflows/security-audit-reusable.yml": readRepo(
    ".github/workflows/security-audit-reusable.yml",
  ),
  ".github/workflows/agent-review-reusable.yml": readRepo(
    ".github/workflows/agent-review-reusable.yml",
  ),
  ".github/workflows/agent-review-response-reusable.yml": readRepo(
    ".github/workflows/agent-review-response-reusable.yml",
  ),
  ".github/workflows/deep-scan-reusable.yml": readRepo(".github/workflows/deep-scan-reusable.yml"),
};

function callerFor(tag) {
  return `name: caller
on:
  issues:
    types: [labeled]
permissions:
  contents: read
jobs:
  plan:
    uses: ${KIT}/.github/workflows/agent-implement-reusable.yml@${tag} # pinned
    with:
      kill_switch: \${{ vars.AGENT_KIT_AGENT_FLOW_ENABLED != 'true' || vars.AGENT_KIT_PLAN_ENABLED == 'false' }}
      model: \${{ vars.AGENT_KIT_PLAN_MODEL || vars.AGENT_KIT_MODEL || 'claude-opus-5-5' }}
      trigger_label: "agent:plan"
      ci_workflow: .github/workflows/ci.yml
    secrets:
      claude_code_oauth_token: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`;
}

let tmp;
let kitUrl;
const openTag = (opts) => openKitTag({ ...opts, remoteUrl: kitUrl });

function makeConsumer(name, { tag = TAG, files = {} } = {}) {
  const dir = join(tmp, name);
  mkdirSync(dir);
  git(dir, "init", "-q");
  const copied = Object.fromEntries(
    Object.entries(KIT_FILES).filter(([p]) => !p.startsWith(".github/workflows/")),
  );
  writeTree(dir, {
    ...copied,
    ".github/workflows/caller.yml": callerFor(tag),
    ".github/workflows/ci.yml": "on:\n  pull_request:\njobs: {}\n",
    ...files,
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "adopt");
  return dir;
}

/** A fake gh: answers read-only API calls from `routes`, records every call. */
function fakeGh(routes = {}) {
  const calls = [];
  const runner = (cmd, args, opts) => {
    if (cmd === "git") return systemRunner(cmd, args, opts);
    assert.equal(cmd, "gh");
    assert.ok(Array.isArray(args) && args.every((a) => typeof a === "string"));
    calls.push(args);
    if (args[0] === "repo" && args[1] === "view") {
      return ok(
        JSON.stringify(
          routes.repo ?? {
            nameWithOwner: "acme/app",
            isInOrganization: true,
            viewerPermission: "ADMIN",
            defaultBranchRef: { name: "main" },
          },
        ),
      );
    }
    assert.equal(args[0], "api");
    if (args[1] === "--hostname") args = [args[0], ...args.slice(3)];
    assert.deepEqual(args.slice(1, 3), ["--method", "GET"], "gh api calls must be GETs");
    const endpoint = args[3] === "--paginate" ? args[4] : args[3];
    const route = Object.keys(routes).find((k) => endpoint === k);
    if (!route) return { status: 1, stdout: "", stderr: `gh: Not Found (HTTP 404) ${endpoint}` };
    const value = routes[route];
    if (value instanceof Error) return { status: 1, stdout: "", stderr: `gh: ${value.message}` };
    if (typeof value === "string") return ok(value);
    // The harness checks ask for the variables' values: every one `true`.
    if (args.at(-1).includes("@json")) {
      return ok(value.map((name) => JSON.stringify([name, "true"])).join("\n"));
    }
    return ok(value.join("\n"));
  };
  return { runner, calls };
}
const ok = (stdout) => ({ status: 0, stdout, stderr: "" });

const RULESETS = {
  "repos/acme/app/rulesets?includes_parents=true": ["1", "2", "3"],
  "repos/acme/app/rulesets/1": JSON.stringify({
    enforcement: "active",
    target: "branch",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    rules: [{ type: "update" }, { type: "pull_request" }],
    bypass_actors: [],
  }),
  "repos/acme/app/rulesets/2": JSON.stringify({
    enforcement: "active",
    target: "branch",
    conditions: { ref_name: { include: ["refs/heads/release/**/*"], exclude: [] } },
    rules: [{ type: "creation" }],
    bypass_actors: [],
  }),
  "repos/acme/app/rulesets/3": JSON.stringify({
    enforcement: "active",
    target: "tag",
    conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
    rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }],
    bypass_actors: [],
  }),
};
const ALL_GOOD = {
  "repos/acme/app/actions/secrets": ["CLAUDE_CODE_OAUTH_TOKEN"],
  "repos/acme/app/actions/organization-secrets": [],
  "repos/acme/app/actions/variables": ["AGENT_KIT_AGENT_FLOW_ENABLED"],
  "repos/acme/app/actions/organization-variables": [],
  "repos/acme/app/labels": ["agent:plan", "bug"],
  "orgs/acme/installations": ["other-app all"],
  ...RULESETS,
};

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-doctor-test-"));
  const kit = join(tmp, "kit");
  mkdirSync(kit);
  git(kit, "init", "-q");
  writeTree(kit, KIT_FILES);
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "pre-manifest");
  git(kit, "tag", "-a", OLD_TAG, "-m", OLD_TAG);
  writeTree(kit, { "kit-owned-paths.txt": KIT_OWNED });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "manifest");
  git(kit, "tag", "-a", PRE_HARNESS_TAG, "-m", PRE_HARNESS_TAG);
  writeTree(kit, { "cli/harnesses.json": readRepo("cli/harnesses.json") });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "harness facts");
  git(kit, "tag", "-a", TAG, "-m", TAG);
  kitUrl = pathToFileURL(kit).href;
});
after(() => rmSync(tmp, { recursive: true, force: true }));

describe("pre-manifest refusal", () => {
  it("openKitTag refuses a tag with no kit-owned-paths.txt and points at that tag's adopt.md", () => {
    assert.throws(
      () => openTag({ runner: systemRunner, repo: KIT, tag: OLD_TAG }),
      (err) =>
        err instanceof PreManifestTagError &&
        err.message.includes(`https://github.com/${KIT}/blob/${OLD_TAG}/docs/adopt.md`),
    );
  });

  it("doctor refuses with exit 1 and runs nothing against the old tag", async () => {
    const dir = makeConsumer("old-pins", { tag: OLD_TAG });
    const out = [];
    const code = await main(["doctor", "--ci"], {
      cwd: dir,
      stdout: (s) => out.push(s),
      stderr: (s) => out.push(s),
      runner: systemRunner,
      openTag,
    });
    assert.equal(code, 1);
    assert.match(out.join("\n"), /REFUSED .*has no kit-owned-paths\.txt.*docs\/adopt\.md/);
    assert.doesNotMatch(out.join("\n"), /PASS {2}Kit-owned paths/);
  });

  it("openKitTag rejects anything that is not a Release-line tag before running git", () => {
    const calls = [];
    const runner = (...a) => (calls.push(a), ok(""));
    for (const tag of ["main", "--upload-pack=evil", "v1.0", "v1.0.0;rm -rf /"]) {
      assert.throws(() => openKitTag({ runner, repo: KIT, tag }));
    }
    assert.throws(() => openKitTag({ runner, repo: "a/b c", tag: TAG }));
    assert.equal(calls.length, 0);
  });

  it("parseKitOwnedPaths refuses any path upgrade could not safely delete", () => {
    assert.deepEqual(parseKitOwnedPaths(KIT_OWNED), [
      ".claude/skills/code-review/",
      ".github/agent-runtime/",
    ]);
    for (const bad of [
      ".claude/skills/\n",
      ".github/workflows/\n",
      "docs/\n",
      ".claude/skills/../x/\n",
      "a b/\n",
      "\n",
    ]) {
      assert.throws(() => parseKitOwnedPaths(bad), bad);
    }
  });
});

describe("Kit-owned tree comparison", () => {
  it("matches an unmodified copy, without writing to the Consumer's .git", () => {
    const dir = makeConsumer("clean");
    const objects = join(dir, ".git", "objects");
    const before = readdirSync(objects).sort();
    const indexBefore = statSync(join(dir, ".git", "index")).mtimeMs;
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    const trees = report.results.find((r) => r.id === "kit-owned-trees");
    assert.equal(trees.status, "pass", JSON.stringify(trees));
    assert.equal(report.exitCode, 0);
    assert.deepEqual(
      readdirSync(objects).sort(),
      before,
      "doctor wrote objects into the Consumer repository",
    );
    assert.equal(
      statSync(join(dir, ".git", "index")).mtimeMs,
      indexBefore,
      "doctor touched the Consumer index",
    );
  });

  it("hashes match git's own tree hashes for the committed paths", () => {
    const dir = makeConsumer("hash");
    const { hashes } = localTreeHashes({
      runner: systemRunner,
      cwd: dir,
      paths: [".github/agent-runtime/"],
    });
    assert.equal(
      hashes.get(".github/agent-runtime/"),
      git(dir, "rev-parse", "HEAD:.github/agent-runtime"),
    );
  });

  for (const [name, change] of [
    [
      "an edited file",
      (d) => writeFileSync(join(d, ".github/agent-runtime/hook.mjs"), "export const x = 2;\n"),
    ],
    [
      "an extra untracked file",
      (d) => writeFileSync(join(d, ".claude/skills/code-review/stale.md"), "old\n"),
    ],
    ["a missing path", (d) => rmSync(join(d, ".github/agent-runtime"), { recursive: true })],
  ]) {
    it(`fails on ${name} and names the upgrade command for the pinned tag`, () => {
      const dir = makeConsumer(`changed-${name.replace(/\W+/g, "-")}`);
      change(dir);
      const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
      const trees = report.results.find((r) => r.id === "kit-owned-trees");
      assert.equal(trees.status, "fail");
      assert.deepEqual(trees.fix, [upgradeCommand(TAG)]);
      assert.equal(trees.fix[0], `npx @mnaimfaizy/agent-kit@${CLI_VERSION} upgrade --tag ${TAG}`);
      assert.equal(report.exitCode, 1);
    });
  }

  it("ignores gitignored files inside a Kit-owned path", () => {
    const dir = makeConsumer("ignored", { files: { ".gitignore": "*.log\n" } });
    writeFileSync(join(dir, ".github/agent-runtime/debug.log"), "noise\n");
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    assert.equal(report.results.find((r) => r.id === "kit-owned-trees").status, "pass");
  });

  it("upgradeCommand pins the tag's npm version, or this CLI's when the tag is older", () => {
    assert.equal(
      upgradeCommand("v1.0.0-beta.1", "1.0.0-alpha.13"),
      "npx @mnaimfaizy/agent-kit@1.0.0-beta.1 upgrade --tag v1.0.0-beta.1",
    );
    // Older packages have no upgrade (and alpha.11 has no package at all).
    for (const old of ["v1.0.0-alpha.11", "v1.0.0-alpha.12"]) {
      assert.equal(
        upgradeCommand(old, "1.0.0-alpha.13"),
        `npx @mnaimfaizy/agent-kit@1.0.0-alpha.13 upgrade --tag ${old}`,
      );
    }
  });
});

describe("pin agreement", () => {
  const file = (path, refs) => ({
    path,
    pins: refs.map((ref, i) => ({ repo: KIT, file: "agent-plan-reusable.yml", ref, line: i + 1 })),
  });

  it("passes when every pin names the same repository and tag", () => {
    const r = checkPins([file("a.yml", [TAG, TAG]), file("b.yml", [TAG])]);
    assert.equal(r.result.status, "pass");
    assert.equal(r.tag, TAG);
    assert.equal(r.repo, KIT);
  });

  it("fails when pins disagree, name a branch or SHA, or are absent", () => {
    for (const files of [
      [file("a.yml", [TAG]), file("b.yml", ["v1.0.0-alpha.11"])],
      [file("a.yml", ["main"])],
      [file("a.yml", ["0123456789abcdef0123456789abcdef01234567"])],
      [],
    ]) {
      const r = checkPins(files);
      assert.equal(r.result.status, "fail", JSON.stringify(files));
      assert.equal(r.tag, null);
    }
  });

  it("reads pins from the shipped Callers, ignoring comments", () => {
    for (const example of ["plan-implement-review-caller.yml", "security-audit-caller.yml"]) {
      const { pins } = parseCaller(readRepo("examples", example));
      assert.ok(pins.length > 0, example);
      assert.equal(new Set(pins.map((p) => p.ref)).size, 1, example);
    }
    assert.equal(
      parseCaller(`jobs:\n  a:\n    # uses: ${KIT}/.github/workflows/x.yml@main\n    runs-on: x\n`)
        .pins.length,
      0,
    );
  });

  it("a disagreement fails doctor and skips the tree check rather than passing it", () => {
    const dir = makeConsumer("disagree", {
      files: { ".github/workflows/other.yml": callerFor("v1.0.0-alpha.11") },
    });
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    assert.equal(report.results.find((r) => r.id === "pins").status, "fail");
    assert.equal(report.results.find((r) => r.id === "kit-owned-trees").status, "skip");
    assert.equal(report.exitCode, 1);
  });
});

describe("secret and variable derivation", () => {
  const reusable = (file) => readRepo(".github/workflows", file);

  it("takes required versus optional from the reusable workflow's secrets block", () => {
    const caller = {
      path: "audit.yml",
      ...parseCaller(readRepo("examples/security-audit-caller.yml")),
    };
    const { secrets, variables, problems } = deriveRequirements([caller], reusable);
    assert.deepEqual(problems, []);
    const required = secrets
      .filter((s) => s.required)
      .flatMap((s) => s.names)
      .sort();
    const optional = secrets
      .filter((s) => !s.required)
      .flatMap((s) => s.names)
      .sort();
    // Every model credential is optional: only the chosen harness needs one.
    assert.deepEqual(required, ["AGENT_KIT_ADVISORIES_TOKEN"]);
    assert.ok(optional.includes("AGENT_KIT_NOTIFY_SMTP_PASSWORD"));
    assert.ok(optional.includes("CLAUDE_CODE_OAUTH_TOKEN"));
    assert.ok(optional.includes("OPENAI_API_KEY"));
    const byName = Object.fromEntries(variables.map((v) => [v.name, v.optional]));
    assert.equal(
      byName.AGENT_KIT_SECURITY_AUDIT_ENABLED,
      false,
      "the Kill switch variable is required",
    );
    assert.equal(byName.AGENT_KIT_SECURITY_AUDIT_MODEL, true);
    assert.equal(byName.AGENT_KIT_MODEL, true);
    assert.equal(byName.AGENT_KIT_SECURITY_AUDIT_EFFORT, true);
    assert.equal(byName.AGENT_KIT_EFFORT, true);
  });

  it("the Agent flow's master switch is required; its Stage switches are optional", () => {
    const caller = {
      path: "pipeline.yml",
      ...parseCaller(readRepo("examples/plan-implement-review-caller.yml")),
    };
    const byName = Object.fromEntries(caller.variables.map((v) => [v.name, v.optional]));
    assert.equal(byName.AGENT_KIT_AGENT_FLOW_ENABLED, false);
    for (const stage of ["PLAN", "IMPLEMENT", "REVIEW"]) {
      assert.equal(byName[`AGENT_KIT_${stage}_ENABLED`], true, stage);
      assert.equal(byName[`AGENT_KIT_${stage}_MODEL`], true, stage);
      assert.equal(byName[`AGENT_KIT_${stage}_EFFORT`], true, stage);
    }
    const required = deriveRequirements([caller], reusable).variables.filter((v) => !v.optional);
    assert.deepEqual(
      required.map((v) => v.name),
      ["AGENT_KIT_AGENT_FLOW_ENABLED"],
    );
  });

  it("parser: only a == 'false' test makes a read optional", () => {
    const refs = variableRefs(
      "a: ${{ vars.A == 'false' }}\nb: ${{ vars.B == 'falsey' }}\nc: ${{ vars.C != 'false' }}\n",
    );
    const byName = Object.fromEntries(refs.map((v) => [v.name, v.optional]));
    assert.deepEqual(byName, { A: true, B: false, C: false });
  });

  it("handles secrets: inherit, undeclared secrets and a required secret the Caller drops", () => {
    const inherit = parseCaller(
      `jobs:\n  plan:\n    uses: ${KIT}/.github/workflows/agent-plan-reusable.yml@${TAG}\n    secrets: inherit\n`,
    );
    const a = deriveRequirements([{ path: "i.yml", ...inherit }], reusable);
    assert.deepEqual(
      a.secrets.map((s) => [s.names[0], s.required]),
      [
        "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "CURSOR_API_KEY",
      ].map((name) => [name, false]),
    );

    const wrong = parseCaller(
      `jobs:\n  plan:\n    uses: ${KIT}/.github/workflows/agent-plan-reusable.yml@${TAG}\n    secrets:\n      not_declared: \${{ secrets.X }}\n`,
    );
    const required =
      "on:\n  workflow_call:\n    secrets:\n      needed:\n        required: true\njobs: {}\n";
    const b = deriveRequirements([{ path: "w.yml", ...wrong }], () => required);
    assert.equal(b.problems.length, 2, b.problems.join("\n"));
  });

  it("ignores commented-out variables and treats a read without || as required", () => {
    const refs = variableRefs(
      "# x: ${{ vars.COMMENTED }}\na: ${{ vars.A || 'x' }}\nb: ${{ vars.A }} ${{ vars.B || vars.C }}\n",
    );
    const byName = Object.fromEntries(refs.map((v) => [v.name, v.optional]));
    assert.deepEqual(byName, { A: false, B: true, C: false });
  });

  it("variables: the Run Record sink and the daily token cap are optional with no ||, a Kill switch is not", () => {
    const refs = variableRefs(
      [
        "env:\n  AGENT_KIT_RECORDS_SINK: ${{ vars.AGENT_KIT_RECORDS_SINK }}",
        "with:\n  daily_tokens: ${{ vars.AGENT_KIT_FACTORY_DAILY_TOKENS }}",
        "if: ${{ vars.AGENT_KIT_FACTORY_ENABLED == 'true' }}",
        "if: ${{ vars.AGENT_KIT_FACTORY_ENABLED }}",
      ].join("\n") + "\n",
    );
    const byName = Object.fromEntries(refs.map((v) => [v.name, v.optional]));
    assert.deepEqual(byName, {
      AGENT_KIT_RECORDS_SINK: true,
      AGENT_KIT_FACTORY_DAILY_TOKENS: true,
      AGENT_KIT_FACTORY_ENABLED: false,
    });
    // Every current example Caller, so no Stage Caller's `record` job is missed.
    const dir = join(root, "examples/factory");
    const reads = readdirSync(dir)
      .filter((f) => /^factory-.*\.yml$/.test(f))
      .flatMap((f) => variableRefs(readFileSync(join(dir, f), "utf8")))
      .filter((v) => ["AGENT_KIT_RECORDS_SINK", "AGENT_KIT_FACTORY_DAILY_TOKENS"].includes(v.name));
    assert.ok(reads.some((v) => v.name === "AGENT_KIT_RECORDS_SINK"));
    assert.ok(reads.some((v) => v.name === "AGENT_KIT_FACTORY_DAILY_TOKENS"));
    assert.ok(
      reads.every((v) => v.optional),
      JSON.stringify(reads),
    );
  });

  it("secrets: a model credential is asked for only for claude-code, and either one will do", () => {
    // One job passing every provider secret, as the example Callers do.
    const every = [
      "claude_code_oauth_token",
      "anthropic_api_key",
      "openai_api_key",
      "gemini_api_key",
      "cursor_api_key",
    ].map((name) => `      ${name}: \${{ secrets.${name.toUpperCase()} }}\n`);
    const dir = makeConsumer("model-credential", {
      tag: PRE_HARNESS_TAG,
      files: {
        ".github/workflows/caller.yml": callerFor(PRE_HARNESS_TAG).replace(
          /^ {6}claude_code_oauth_token: .*\n/m,
          every.join(""),
        ),
      },
    });
    const secretsWith = (listed) => {
      const { runner } = fakeGh({ ...ALL_GOOD, "repos/acme/app/actions/secrets": listed });
      const report = runDoctor({ cwd: dir, runner, openTag });
      return report.results.find((r) => r.id === "secrets");
    };
    for (const credential of ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"]) {
      const set = secretsWith([credential]);
      assert.equal(set.status, "pass", JSON.stringify(set));
    }
    const none = secretsWith([]);
    assert.equal(none.status, "warn", JSON.stringify(none));
    assert.match(
      none.details.join("\n"),
      /no model credential set: CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY \(/,
    );
    assert.doesNotMatch(none.details.join("\n"), /OPENAI|GEMINI|CURSOR/);
    assert.deepEqual(none.fix, ["gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo acme/app"]);
  });

  it("secrets: a job that passes no claude-code credential at all is warned about", () => {
    const dir = makeConsumer("no-credential-passed", {
      tag: PRE_HARNESS_TAG,
      files: {
        ".github/workflows/caller.yml": callerFor(PRE_HARNESS_TAG).replace(
          /^ {6}claude_code_oauth_token: .*\n/m,
          "      openai_api_key: ${{ secrets.OPENAI_API_KEY }}\n",
        ),
      },
    });
    const { runner } = fakeGh(ALL_GOOD);
    const secrets = runDoctor({ cwd: dir, runner, openTag }).results.find(
      (r) => r.id === "secrets",
    );
    assert.equal(secrets.status, "warn", JSON.stringify(secrets));
    assert.match(
      secrets.details.join("\n"),
      /caller\.yml:plan passes neither claude_code_oauth_token nor anthropic_api_key/,
    );
  });

  // At a tag from before harness choice, this check asks for the claude-code
  // credential; from a tag with harnesses.json, stage-credential does.
  // The Deep scan takes exactly one of its two Claude Code secrets, and the API
  // key is the supported one.
  const deepScanSecrets = (name, listed) => {
    const dir = makeConsumer(name, {
      tag: PRE_HARNESS_TAG,
      files: {
        ".github/workflows/deep-scan.yml": readRepo("examples/deep-scan-caller.yml").replace(
          /@v[\w.-]+/,
          `@${PRE_HARNESS_TAG}`,
        ),
      },
    });
    const { runner } = fakeGh({
      ...ALL_GOOD,
      "repos/acme/app/actions/secrets": [
        "CLAUDE_CODE_OAUTH_TOKEN",
        "AGENT_KIT_ADVISORIES_TOKEN",
        ...listed,
      ],
    });
    return runDoctor({ cwd: dir, runner, openTag }).results.find((r) => r.id === "secrets");
  };
  const DEEP_KEY = "AGENT_KIT_DEEP_SCAN_ANTHROPIC_API_KEY";
  const DEEP_TOKEN = "AGENT_KIT_DEEP_SCAN_CLAUDE_CODE_OAUTH_TOKEN";

  it("secrets: with no Deep scan credential, doctor suggests the API key, not the subscription token", () => {
    const secrets = deepScanSecrets("deep-scan-none", []);
    assert.equal(secrets.status, "warn", JSON.stringify(secrets));
    assert.match(
      secrets.details.join("\n"),
      new RegExp(`no model credential set: ${DEEP_KEY} or ${DEEP_TOKEN} \\(`),
    );
    assert.ok(
      secrets.fix.includes(`gh secret set ${DEEP_KEY} --repo acme/app`),
      secrets.fix.join("\n"),
    );
    assert.ok(!secrets.fix.some((f) => f.includes(DEEP_TOKEN)), secrets.fix.join("\n"));
  });

  it("secrets: both Deep scan credentials set fails, since every Deep scan would", () => {
    for (const one of [DEEP_KEY, DEEP_TOKEN]) {
      const single = deepScanSecrets(`deep-scan-${one.toLowerCase()}`, [one]);
      assert.doesNotMatch(single.details?.join("\n") ?? "", /model credential/, one);
      assert.notEqual(single.status, "fail", JSON.stringify(single));
    }
    const both = deepScanSecrets("deep-scan-both", [DEEP_KEY, DEEP_TOKEN]);
    assert.equal(both.status, "fail", JSON.stringify(both));
    assert.match(both.summary, /two model credentials/i);
    assert.match(
      both.details.join("\n"),
      new RegExp(
        `two model credentials set: ${DEEP_KEY} and ${DEEP_TOKEN} \\(.*deep-scan\\.yml:deep-scan\\)`,
      ),
    );
    // Doctor prints no command that deletes a secret: its value cannot be read back.
    assert.ok(!both.fix.some((f) => f.includes("delete")), both.fix.join("\n"));
  });

  it("doctor fails on a missing required secret and warns on a missing optional one", () => {
    const dir = makeConsumer("secrets", {
      files: {
        ".github/workflows/audit.yml": readRepo("examples/security-audit-caller.yml").replace(
          /@v[\w.-]+/,
          `@${TAG}`,
        ),
      },
    });
    const { runner } = fakeGh({ ...ALL_GOOD, "repos/acme/app/variables": [] });
    const report = runDoctor({ cwd: dir, runner, openTag });
    const secrets = report.results.find((r) => r.id === "secrets");
    assert.equal(secrets.status, "fail");
    assert.ok(
      secrets.details.some((d) => /^required, not set: AGENT_KIT_ADVISORIES_TOKEN/.test(d)),
    );
    assert.ok(secrets.details.some((d) => /^optional, not set: AGENT_KIT_NOTIFY_EMAIL_TO/.test(d)));
    assert.ok(secrets.fix.includes("gh secret set AGENT_KIT_ADVISORIES_TOKEN --repo acme/app"));
    const variables = report.results.find((r) => r.id === "variables");
    assert.equal(variables.status, "fail");
    assert.ok(
      variables.fix.includes(
        "gh variable set AGENT_KIT_SECURITY_AUDIT_ENABLED --repo acme/app --body true",
      ),
    );
  });
});

describe("setup-docker: setup_commands that call docker", () => {
  const withSetup = (name, script) =>
    makeConsumer(name, {
      files: {
        ".github/workflows/caller.yml": callerFor(TAG).replace(
          "    secrets:",
          `      setup_commands: |\n${script
            .split("\n")
            .map((l) => `        ${l}`)
            .join("\n")}\n    secrets:`,
        ),
      },
    });
  const check = (dir, ci = false) =>
    runDoctor({ cwd: dir, runner: fakeGh(ALL_GOOD).runner, openTag, ci }).results.find(
      (r) => r.id === "setup-docker",
    );

  it("tells a docker command from a word, a path and a comment", () => {
    for (const script of [
      "docker compose up -d",
      "set -e; docker run x",
      "sudo docker ps",
      "(docker-compose up)",
      "npm ci && docker build .",
      "x=$(docker ps -q)",
      "  sudo -E docker ps",
    ]) {
      assert.equal(callsDocker(script), true, script);
    }
    for (const script of [
      "npm ci",
      "# docker run x",
      "cat dockerfile",
      "./scripts/docker.sh",
      "dockerd-free",
      "echo skipping docker here",
      "apt-get install -y docker-compose",
      "pip install docker",
    ]) {
      assert.equal(callsDocker(script), false, script);
    }
  });

  it("warns on a Caller whose setup_commands call docker, in CI mode too", () => {
    const dir = withSetup("setup-docker", "set -euo pipefail\ndocker compose up -d db");
    for (const ci of [false, true]) {
      const r = check(dir, ci);
      assert.equal(r?.status, "warn", JSON.stringify(r));
      assert.match(r.details.join("\n"), /caller\.yml:plan: setup_commands call docker/);
      assert.match(r.details.join("\n"), /sandbox has no Docker.*sandbox_image/);
    }
  });

  it("passes setup_commands with no docker, and adds no row for a Caller without them", () => {
    assert.equal(check(withSetup("setup-npm", "npm ci")).status, "pass");
    assert.equal(check(makeConsumer("setup-none")), undefined);
  });
});

describe("fail / warn / skip exit codes", () => {
  let dir;
  before(() => {
    dir = makeConsumer("exit-codes");
  });
  const run = async (routes, args = ["doctor"]) => {
    const gh = fakeGh(routes);
    const out = [];
    const code = await main(args, {
      cwd: dir,
      stdout: (s) => out.push(s),
      stderr: (s) => out.push(s),
      runner: gh.runner,
      openTag,
    });
    return { code, text: out.join("\n"), calls: gh.calls };
  };

  it("exits 0 when every check passes", async () => {
    const { code, text } = await run(ALL_GOOD);
    assert.equal(code, 0, text);
    assert.match(text, /0 failed, 0 warning\(s\), 1 skipped/);
    assert.match(
      text,
      /SKIP {2}gVisor \(runsc\) meets the deep-scan minimum: not checked by this command/,
    );
  });

  it("exits 0 on warnings, and 1 on the same warnings with --strict", async () => {
    const routes = { ...ALL_GOOD, "repos/acme/app/rulesets?includes_parents=true": ["1"] };
    const loose = await run(routes);
    assert.equal(loose.code, 0, loose.text);
    assert.match(loose.text, /WARN {2}Release branches have a creation rule/);
    assert.match(loose.text, /WARN {2}Release tags have a v\* tag ruleset/);
    const strict = await run(routes, ["doctor", "--strict"]);
    assert.equal(strict.code, 1, strict.text);
    assert.match(strict.text, /FAIL {2}Release tags have a v\* tag ruleset: .*failed by --strict/);
  });

  it("exits 1 on a missing Trigger label", async () => {
    assert.equal((await run({ ...ALL_GOOD, "repos/acme/app/labels": ["bug"] })).code, 1);
  });

  it("notes a Claude GitHub App still installed, and exits 0 for it", async () => {
    const { code, text } = await run({ ...ALL_GOOD, "orgs/acme/installations": ["claude all"] });
    assert.equal(code, 0, text);
    assert.match(text, /0 failed, 0 warning\(s\), 1 skipped/);
    assert.match(text, /PASS {2}Claude GitHub App no longer needed: .*you can remove it/);
  });

  it("reports a check it lacked permission for as skipped, never passed", async () => {
    const routes = { ...ALL_GOOD };
    delete routes["repos/acme/app/actions/secrets"];
    routes["orgs/acme/installations"] = new Error("Resource not accessible (HTTP 403)");
    const { code, text } = await run(routes);
    assert.equal(code, 0, text);
    assert.match(
      text,
      /SKIP {2}Secrets the Callers pass are set: Could not list repository secrets/,
    );
    assert.doesNotMatch(text, /Claude GitHub App/);
    assert.match(
      text,
      /Skipped checks did not run and are not passes: gvisor-version, secrets, github-app, stage-credential\./,
    );
  });

  it("--ci runs only the tree and pin checks, calls no gh, and lists every skipped check", async () => {
    const { code, text, calls } = await run(ALL_GOOD, ["doctor", "--ci"]);
    assert.equal(code, 0, text);
    assert.deepEqual(calls, []);
    assert.match(text, /PASS {2}uses: pins agree/);
    assert.match(text, /PASS {2}Kit-owned paths match/);
    for (const [id, title] of LOCAL_ONLY_CHECKS) {
      assert.match(text, new RegExp(`SKIP {2}${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), id);
    }
    assert.doesNotMatch(
      text
        .split("\n")
        .filter((l) => l.startsWith("PASS"))
        .join("\n"),
      /Secrets|Trigger|ruleset/i,
    );
  });

  it("falls back to CI mode when the gh login is not an admin", async () => {
    const repo = {
      nameWithOwner: "acme/app",
      isInOrganization: true,
      viewerPermission: "WRITE",
      defaultBranchRef: { name: "main" },
    };
    const { code, text, calls } = await run({ ...ALL_GOOD, repo });
    assert.equal(code, 0, text);
    assert.match(text, /mode: {7}ci \(your gh login is not an admin on acme\/app\)/);
    assert.equal(calls.length, 1, "only `gh repo view` runs");
  });

  it("exits 2 on usage errors and for commands that are not built yet", async () => {
    for (const args of [
      [],
      ["nope"],
      ["doctor", "--bogus"],
      ["doctor", "--repo", "x"],
      ["upgrade", "--tag", TAG],
      ["init", "--tag", TAG],
      ["doctor", "--tag", TAG],
    ]) {
      assert.equal((await run(ALL_GOOD, args)).code, 2, args.join(" "));
    }
  });
});

describe("ruleset and tag-push helpers", () => {
  it("matches ~DEFAULT_BRANCH, ~ALL, globs and excludes", () => {
    const rs = (include, exclude = []) => ({ conditions: { ref_name: { include, exclude } } });
    assert.ok(coversRef(rs(["~DEFAULT_BRANCH"]), "refs/heads/main", { defaultBranch: "main" }));
    assert.ok(coversRef(rs(["~ALL"]), "refs/tags/v1.0.0"));
    assert.ok(coversRef(rs(["refs/tags/v*"]), "refs/tags/v1.0.0"));
    assert.ok(!coversRef(rs(["refs/tags/v*"], ["refs/tags/v1*"]), "refs/tags/v1.0.0"));
    assert.ok(!coversRef(rs(["refs/heads/release/*"]), "refs/heads/main"));
  });

  it("flags tag pushes with the job token but not deploy-key pushes", () => {
    const files = [
      {
        path: "token.yml",
        text: "steps:\n  - run: |\n      git tag v1\n      git push origin v1\n",
      },
      { path: "tags.yml", text: "steps:\n  - run: git push --tags\n" },
      {
        path: "ssh.yml",
        text: 'steps:\n  - run: |\n      git tag "$TAG"\n      GIT_SSH_COMMAND=\'ssh -i k\' git push git@github.com:o/r.git "refs/tags/$TAG"\n',
      },
      { path: "branch.yml", text: "steps:\n  - run: git push origin HEAD:main\n" },
    ];
    const checkoutWith = (sshLine) =>
      "steps:\n" +
      "  - uses: actions/checkout@v4\n" +
      "    with:\n" +
      "      fetch-depth: 0\n" +
      `${sshLine}\n` +
      "  - run: |\n" +
      '      git tag -a "$V" -m "$V"\n' +
      '      git push origin "refs/tags/$V"\n';
    files.push(
      {
        path: "checkout-ssh.yml",
        text: checkoutWith("      ssh-key: ${{ secrets.RELEASE_TAG_DEPLOY_KEY }}"),
      },
      {
        path: "checkout-ssh-commented.yml",
        text: checkoutWith("      # ssh-key: ${{ secrets.RELEASE_TAG_DEPLOY_KEY }}"),
      },
      {
        path: "checkout-ssh-trailing.yml",
        text: checkoutWith("      persist-credentials: true # ssh-key: ${{ secrets.X }}"),
      },
      { path: "checkout-ssh-empty.yml", text: checkoutWith("      ssh-key:") },
      { path: "checkout-ssh-empty-comment.yml", text: checkoutWith("      ssh-key: # later") },
      { path: "checkout-ssh-empty-quoted.yml", text: checkoutWith("      ssh-key: ''") },
      { path: "checkout-ssh-tilde.yml", text: checkoutWith("      ssh-key: ~") },
      { path: "checkout-ssh-null.yml", text: checkoutWith("      ssh-key: null") },
      {
        path: "checkout-ssh-substring.yml",
        text: checkoutWith("      my-ssh-key: ${{ secrets.X }}\n      ssh-key-path: k"),
      },
    );
    assert.deepEqual(workflowsPushingTagsWithToken(files), [
      "token.yml",
      "tags.yml",
      "checkout-ssh-commented.yml",
      "checkout-ssh-trailing.yml",
      "checkout-ssh-empty.yml",
      "checkout-ssh-empty-comment.yml",
      "checkout-ssh-empty-quoted.yml",
      "checkout-ssh-tilde.yml",
      "checkout-ssh-null.yml",
      "checkout-ssh-substring.yml",
    ]);
  });
});

describe("the CLI stays dependency-free and shell-free", () => {
  const srcFiles = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? srcFiles(join(dir, e.name))
        : e.name.endsWith(".mjs")
          ? [join(dir, e.name)]
          : [],
    );
  const files = [...srcFiles(join(root, "cli", "src")), ...srcFiles(join(root, "cli", "bin"))];

  it("imports only node: built-ins and its own files", () => {
    for (const f of files) {
      for (const [, spec] of readFileSync(f, "utf8").matchAll(/\bfrom\s+"([^"]+)"/g)) {
        assert.ok(
          spec.startsWith("node:") || spec.startsWith("./") || spec.startsWith("../"),
          `${f}: imports ${spec}`,
        );
      }
    }
  });

  it("never spawns through a shell and never runs gh to change settings", () => {
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      const childProcess = [
        ...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"node:child_process"/g),
      ];
      if (f.endsWith(join("src", "exec.mjs"))) {
        // spawnSync for the blocking runners, spawn for their `start`; the
        // allowlisted runner and the transfer runner each pass `shell: false` on both,
        // and `startConfidentialChild`, `startLocalPublisher` and `startHostCheck` on their
        // one spawn each, the fifth, the sixth and the seventh call.
        assert.deepEqual(
          childProcess.map((m) => m[1].trim()),
          ["spawn as spawnChild, spawnSync"],
        );
        assert.equal(text.match(/shell:\s*false/g)?.length, 7, `${f}: shell: false on every call`);
      } else if (f.endsWith(join("factory", "sweep", "actions-main.mjs"))) {
        // The Workflow engine's bundle entry runs gh with no injected runner:
        // spawnSync alone, an argument array, no shell.
        assert.deepEqual(
          childProcess.map((m) => m[1].trim()),
          ["spawnSync"],
        );
        assert.match(
          text,
          /spawnSync\("gh", args,/,
          `${f}: spawnSync runs gh with an argument array`,
        );
      } else {
        assert.equal(childProcess.length, 0, `${f}: run commands through the injected runner`);
      }
      assert.doesNotMatch(text, /shell:\s*true/, f);
      // The factory sweep's tracker adapter and Workflow engine write issues,
      // labels, comments and a dispatch with gh api, and `factory setup`'s one
      // writes file (writes.mjs) makes its repository-settings writes, the
      // pull request runner updates a pull request, CI recovery's opt-in
      // recurrence issue write (recurrence.mjs, kept out of the bundled
      // github.mjs so the shipped sweep stays unchanged) and the recovery
      // report's one issue comment (recovery/command.mjs); nothing else may.
      const writesIssues = [
        join("factory", "tracker", "github.mjs"),
        join("factory", "tracker", "recurrence.mjs"),
        join("factory", "engine", "workflow-engine.mjs"),
        join("factory", "setup", "writes.mjs"),
        join("factory", "security", "publish.mjs"),
        join("pull-request", "runner.mjs"),
        join("recovery", "command.mjs"),
        join("ci-recovery", "artifact-patch-store.mjs"),
      ].some((suffix) => f.endsWith(suffix));
      if (!writesIssues) {
        assert.doesNotMatch(text, /"--method",\s*"(?:POST|PUT|PATCH|DELETE)"|"-X"/, f);
      }
    }
  });

  it("reads the shipped Callers' jobs and trigger labels", () => {
    const pir = parseCaller(readRepo("examples/plan-implement-review-caller.yml"));
    assert.deepEqual(
      pir.jobs.map((j) => j.with.trigger_label),
      ["agent:plan", "agent:implement", "agent:review"],
    );
  });
});

describe("review fixes (PR #78)", () => {
  const reusable = (file) => readRepo(".github/workflows", file);
  const failingGithub = {
    getLines: () => {
      throw new Error("gh api: Resource not accessible (HTTP 403)");
    },
  };

  it("secrets: Caller problems still fail when the secrets listing is refused", () => {
    const r = checkSecrets({
      github: failingGithub,
      repo: "acme/app",
      ownerType: "User",
      requirements: {
        secrets: [],
        variables: [],
        problems: ["a.yml:plan: does not pass x"],
        unsupported: [],
      },
    });
    assert.equal(r.status, "fail");
    assert.ok(r.details.includes("a.yml:plan: does not pass x"));
    const clean = checkSecrets({
      github: failingGithub,
      repo: "acme/app",
      ownerType: "User",
      requirements: { secrets: [], variables: [], problems: [], unsupported: [] },
    });
    assert.equal(clean.status, "skip");
  });

  describe("rulesets: bypass actors", () => {
    const branch = (bypass, rules = ["update", "creation"]) => ({
      name: "default branch",
      enforcement: "active",
      target: "branch",
      conditions: {
        ref_name: { include: ["~DEFAULT_BRANCH", "refs/heads/release/**/*"], exclude: [] },
      },
      rules: rules.map((type) => ({ type })),
      bypass_actors: bypass,
    });
    const tag = (bypass) => ({
      name: "release tags",
      enforcement: "active",
      target: "tag",
      conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
      rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }],
      bypass_actors: bypass,
    });
    const admin = { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" };
    const maintain = { actor_id: 2, actor_type: "RepositoryRole", bypass_mode: "always" };
    const write = { actor_id: 4, actor_type: "RepositoryRole", bypass_mode: "always" };
    const app = { actor_id: 1236702, actor_type: "Integration", bypass_mode: "always" };
    const deployKey = { actor_id: null, actor_type: "DeployKey", bypass_mode: "always" };
    const opts = { defaultBranch: "main" };

    it("passes with only Admin and Maintain on the bypass list", () => {
      assert.equal(checkUpdateRule([branch([admin, maintain])], opts).status, "pass");
      assert.equal(checkCreationRule([branch([admin, maintain])]).status, "pass");
      assert.equal(checkTagRuleset([tag([admin, maintain])]).status, "pass");
    });

    it("warns when a GitHub App, the Write role or a custom role can bypass", () => {
      for (const actor of [app, write, { actor_id: 77, actor_type: "RepositoryRole" }]) {
        const update = checkUpdateRule([branch([admin, actor])], opts);
        assert.equal(update.status, "warn", JSON.stringify(actor));
        assert.match(update.summary, /can be bypassed/);
        assert.equal(checkCreationRule([branch([actor])]).status, "warn");
        const t = checkTagRuleset([tag([actor])]);
        assert.equal(t.status, "warn");
        assert.match(t.summary, /can be bypassed: creation, update, deletion/);
      }
      assert.deepEqual(riskyBypassActors(branch([app, write])), [
        "a GitHub App (Integration 1236702)",
        "the Write role",
      ]);
    });

    it("a deploy-key bypass is the documented tag pattern, but not on a branch", () => {
      assert.equal(checkTagRuleset([tag([admin, deployKey])]).status, "pass");
      assert.equal(checkUpdateRule([branch([deployKey])], opts).status, "warn");
    });

    it("another ruleset without the bypass still holds the rule", () => {
      const strict = { ...branch([admin]), name: "strict" };
      assert.equal(checkUpdateRule([branch([app]), strict], opts).status, "pass");
    });
  });

  it("trees: a merge conflict in an unrelated file does not break the comparison", () => {
    const dir = makeConsumer("conflict", { files: { "notes.txt": "base\n" } });
    git(dir, "checkout", "-q", "-b", "other");
    writeFileSync(join(dir, "notes.txt"), "other\n");
    git(dir, "commit", "-qam", "other");
    git(dir, "checkout", "-q", "-");
    writeFileSync(join(dir, "notes.txt"), "main\n");
    git(dir, "commit", "-qam", "main");
    const merge = systemRunner("git", ["-C", dir, ...GIT_ID, "merge", "-q", "other"]);
    assert.notEqual(merge.status, 0, "the fixture merge should conflict");
    assert.match(systemRunner("git", ["-C", dir, "ls-files", "-u"]).stdout, /notes\.txt/);
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    const trees = report.results.find((r) => r.id === "kit-owned-trees");
    assert.equal(trees.status, "pass", JSON.stringify(trees));
  });

  it("trees: skip-worktree paths are compared against HEAD, not reported missing", () => {
    const dir = makeConsumer("sparse");
    git(dir, "sparse-checkout", "set", "--cone", ".github/workflows");
    assert.equal(existsSync(join(dir, ".github/agent-runtime")), false, "fixture should be sparse");
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    const trees = report.results.find((r) => r.id === "kit-owned-trees");
    assert.equal(trees.status, "pass", JSON.stringify(trees));
    assert.ok(trees.details.some((d) => /agent-runtime\/: .*copy committed at HEAD/.test(d)));
    assert.doesNotMatch(trees.details.join("\n"), /missing/);
  });

  it("trees: a skip-worktree path HEAD does not have is skipped, never passed", () => {
    const dir = makeConsumer("skip-worktree");
    // A new Kit-owned path, staged but not committed, then marked skip-worktree.
    mkdirSync(join(dir, ".github/agent-runtime/new"), { recursive: true });
    writeFileSync(join(dir, ".github/agent-runtime/new/x.md"), "x\n");
    rmSync(join(dir, ".github/agent-runtime"), { recursive: true });
    git(dir, "rm", "-rq", "--cached", ".github/agent-runtime");
    git(dir, "commit", "-qm", "drop runtime");
    mkdirSync(join(dir, ".github/agent-runtime"), { recursive: true });
    writeFileSync(join(dir, ".github/agent-runtime/hook.mjs"), "export const x = 1;\n");
    git(dir, "add", ".github/agent-runtime/hook.mjs");
    git(dir, "update-index", "--skip-worktree", ".github/agent-runtime/hook.mjs");
    rmSync(join(dir, ".github/agent-runtime"), { recursive: true });
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    const trees = report.results.find((r) => r.id === "kit-owned-trees");
    assert.equal(trees.status, "skip", JSON.stringify(trees));
    assert.ok(trees.details.some((d) => /agent-runtime\/: not checked, .*skip-worktree/.test(d)));
  });

  /**
   * What `npx skills add … --skill code-review` does in a project install: the
   * folder moves to .agents/skills/code-review/ and the Kit-owned path becomes
   * a link to it (a relative symlink, or a junction on Windows).
   */
  function linkKitOwnedSkill(dir, type) {
    mkdirSync(join(dir, ".agents/skills"), { recursive: true });
    renameSync(join(dir, ".claude/skills/code-review"), join(dir, ".agents/skills/code-review"));
    const target =
      type === "junction"
        ? join(dir, ".agents/skills/code-review")
        : join("..", "..", ".agents", "skills", "code-review");
    symlinkSync(target, join(dir, ".claude/skills/code-review"), type);
  }

  function assertLinkReported(dir) {
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    const trees = report.results.find((r) => r.id === "kit-owned-trees");
    assert.equal(trees.status, "fail", JSON.stringify(trees));
    // Its own words, never git's raw "beyond a symbolic link".
    assert.doesNotMatch(JSON.stringify(trees), /beyond a symbolic link|git add/);
    assert.equal(trees.summary, `1 of 2 Kit-owned paths do not match ${TAG}.`);
    const line = trees.details.find((d) => d.startsWith(".claude/skills/code-review/: "));
    assert.match(line, /is a symbolic link or junction/);
    assert.match(line, /npx skills/);
    assert.ok(
      trees.details.some((d) =>
        /remove the link.*\.agents\/skills\/code-review\/.*the command below/.test(d),
      ),
      JSON.stringify(trees.details),
    );
    // The other Kit-owned path is still compared: it matches, so it is not listed.
    assert.ok(
      !trees.details.some((d) => d.startsWith(".github/agent-runtime/")),
      JSON.stringify(trees.details),
    );
    // Removing the link leaves the skill's committed files deleted, which upgrade
    // only replaces with --force (it discards changes in Kit-owned paths only).
    assert.deepEqual(trees.fix, [`${upgradeCommand(TAG)} --force`]);
    return trees;
  }

  /** Do what the hint says, then run the fix command, and doctor passes again. */
  async function followTheHint(dir, trees) {
    rmSync(join(dir, ".claude/skills/code-review"), { recursive: true, force: true });
    rmSync(join(dir, ".agents"), { recursive: true, force: true });
    const args = trees.fix[0].split(" ").slice(2); // drop `npx <package>@<version>`
    const out = [];
    const code = await main([...args, "--yes"], {
      cwd: dir,
      stdout: (s) => out.push(s),
      stderr: (s) => out.push(s),
      runner: systemRunner,
      openRepo: (opts) => openKitRepo({ ...opts, remoteUrl: kitUrl }),
    });
    assert.equal(code, 0, out.join("\n"));
    const after = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    const fixed = after.results.find((r) => r.id === "kit-owned-trees");
    assert.equal(fixed.status, "pass", JSON.stringify(fixed));
  }

  it("trees: a Kit-owned skill replaced by a symlink (npx skills) fails with the hint", async () => {
    const dir = makeConsumer("skill-symlink");
    linkKitOwnedSkill(dir, "dir");
    await followTheHint(dir, assertLinkReported(dir));
  });

  it("trees: a link inside a Kit-owned folder fails too, not only one at its root", () => {
    const dir = makeConsumer("inner-link");
    const notes = join(dir, ".claude/skills/code-review/notes");
    renameSync(notes, join(dir, "notes-elsewhere"));
    const type = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(
      type === "junction"
        ? join(dir, "notes-elsewhere")
        : join("..", "..", "..", "notes-elsewhere"),
      notes,
      type,
    );
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    const trees = report.results.find((r) => r.id === "kit-owned-trees");
    assert.equal(trees.status, "fail", JSON.stringify(trees));
    const line = trees.details.find((d) => d.startsWith(".claude/skills/code-review/: "));
    assert.match(line, /\.claude\/skills\/code-review\/notes is a symbolic link or junction/);
    // npx skills links the skill folder itself, never something inside it.
    assert.doesNotMatch(JSON.stringify(trees), /npx skills|\.agents\/skills/);
  });

  it("trees: a link above the skill folders is reported, without advice to remove it as npx skills' doing", () => {
    // .claude/skills linked to a shared folder of the Consumer's own skills.
    const dir = makeConsumer("skills-dir-link");
    renameSync(join(dir, ".claude/skills"), join(dir, "shared-skills"));
    const type = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(
      type === "junction" ? join(dir, "shared-skills") : join("..", "shared-skills"),
      join(dir, ".claude/skills"),
      type,
    );
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    const trees = report.results.find((r) => r.id === "kit-owned-trees");
    assert.equal(trees.status, "fail", JSON.stringify(trees));
    const line = trees.details.find((d) => d.startsWith(".claude/skills/code-review/: "));
    assert.match(
      line,
      /^\.claude\/skills\/code-review\/: \.claude\/skills is a symbolic link or junction/,
    );
    assert.doesNotMatch(
      JSON.stringify(trees),
      /npx skills|\.agents\/skills|remove the link|once the link is gone/,
    );
    // Removing a link the Consumer made is their call, so no --force is suggested.
    assert.deepEqual(trees.fix, [upgradeCommand(TAG)]);
    assert.ok(
      trees.details.some((d) =>
        /^\.claude\/skills is a link: Kit-owned paths must be real folders in the repository/.test(
          d,
        ),
      ),
      JSON.stringify(trees.details),
    );
  });

  it(
    "trees: a Kit-owned skill replaced by a junction (npx skills on Windows) fails with the hint",
    { skip: process.platform !== "win32" && "junctions exist only on Windows" },
    async () => {
      const dir = makeConsumer("skill-junction");
      linkKitOwnedSkill(dir, "junction");
      await followTheHint(dir, assertLinkReported(dir));
    },
  );

  it("trees: a link at a runtime path fails without the npx skills hint", () => {
    const dir = makeConsumer("runtime-symlink");
    renameSync(join(dir, ".github/agent-runtime"), join(dir, "runtime-elsewhere"));
    symlinkSync(join("..", "runtime-elsewhere"), join(dir, ".github/agent-runtime"), "dir");
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    const trees = report.results.find((r) => r.id === "kit-owned-trees");
    assert.equal(trees.status, "fail", JSON.stringify(trees));
    const line = trees.details.find((d) => d.startsWith(".github/agent-runtime/: "));
    assert.match(line, /is a symbolic link or junction/);
    assert.doesNotMatch(JSON.stringify(trees), /npx skills/);
    // upgrade replaces the path whole, link included: --force, naming the link it covers.
    assert.deepEqual(trees.fix, [`${upgradeCommand(TAG)} --force`]);
    assert.ok(
      trees.details.some((d) => d.startsWith("--force: once .github/agent-runtime is gone")),
      JSON.stringify(trees.details),
    );
  });

  it("parser: a || fallback on the next line keeps the variable optional", () => {
    const refs = variableRefs("model: ${{ vars.AGENT_KIT_PLAN_MODEL\n  || 'claude-opus-5-5' }}\n");
    assert.deepEqual(refs, [{ name: "AGENT_KIT_PLAN_MODEL", optional: true }]);
  });

  it("parser: flow-mapping, anchor and alias secrets are reported as unreadable, not failed", () => {
    const uses = `${KIT}/.github/workflows/agent-plan-reusable.yml@${TAG}`;
    for (const secrets of [
      "{ claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }} }",
      "*shared",
      "&shared\n      claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}",
    ]) {
      const caller = parseCaller(`jobs:\n  plan:\n    uses: ${uses}\n    secrets: ${secrets}\n`);
      assert.ok(caller.jobs[0].secretsUnsupported, secrets);
      const req = deriveRequirements([{ path: "c.yml", ...caller }], reusable);
      assert.deepEqual(req.problems, [], secrets);
      assert.equal(req.unsupported.length, 1);
      const r = checkSecrets({
        github: { getLines: () => ["CLAUDE_CODE_OAUTH_TOKEN"] },
        repo: "acme/app",
        ownerType: "User",
        requirements: req,
      });
      assert.equal(r.status, "skip", secrets);
    }
  });

  it("pins: owner names compare case-insensitively", () => {
    const pin = (repo) => ({ repo, file: "agent-plan-reusable.yml", ref: TAG, line: 1 });
    const r = checkPins([
      { path: "a.yml", pins: [pin("MnaimFaizy/agent-kit"), pin("mnaimfaizy/agent-kit")] },
    ]);
    assert.equal(r.result.status, "pass");
  });

  it("pins: a uses: line inside a run: block is not a pin", () => {
    const text = [
      "jobs:",
      "  plan:",
      `    uses: ${KIT}/.github/workflows/agent-plan-reusable.yml@${TAG}`,
      "  other:",
      "    steps:",
      "      - run: |",
      `          uses: ${KIT}/.github/workflows/agent-plan-reusable.yml@main`,
      "      - name: after",
      "        run: >-",
      `          uses: ${KIT}/.github/workflows/x.yml@main`,
      `      - uses: ${KIT}/.github/workflows/agent-plan-reusable.yml@${TAG}`,
    ].join("\n");
    assert.deepEqual(
      findKitPins(text).map((p) => [p.line, p.ref]),
      [
        [3, TAG],
        [11, TAG],
      ],
    );
  });

  it("messages: the tree failure points to adopt.md's manual copy until upgrade ships", () => {
    const dir = makeConsumer("message");
    writeFileSync(join(dir, ".github/agent-runtime/hook.mjs"), "edited\n");
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    const trees = report.results.find((r) => r.id === "kit-owned-trees");
    const url = `https://github.com/${KIT}/blob/${TAG}/docs/adopt.md#copy-kit-owned-paths-from-the-same-tag`;
    assert.ok(
      trees.details.some((d) => d.includes(url)),
      trees.details.join("\n"),
    );
  });

  it("variables: an old name still set while the Caller reads its replacement warns, naming it", () => {
    const listedAs = (names) => ({ getLines: () => names });
    const reads = (names) => ({
      variables: names.map((name) => ({
        name,
        optional: name !== "AGENT_KIT_AGENT_FLOW_ENABLED",
        where: ["c.yml"],
      })),
    });
    const check = (listed, read) =>
      checkVariables({
        github: listedAs(listed),
        repo: "acme/app",
        ownerType: "User",
        requirements: reads(read),
      });
    const oldNames = Object.keys(RENAMED_VARIABLES);
    // The names the Callers read today: every replacement that was not renamed again.
    const current = [...new Set(Object.values(RENAMED_VARIABLES))].filter(
      (name) => !(name in RENAMED_VARIABLES),
    );
    // Which names are renamed is the Deprecation register's: see its own suite below.

    // Every old name set, the new master switch set too: one warning per old
    // name, naming what the Callers read now, through any second rename.
    const r = check([...oldNames, "AGENT_KIT_AGENT_FLOW_ENABLED"], current);
    assert.equal(r.status, "warn", JSON.stringify(r));
    const latest = (name) => (name in RENAMED_VARIABLES ? latest(RENAMED_VARIABLES[name]) : name);
    for (const oldName of oldNames) {
      assert.ok(
        r.details.some(
          (d) => d.startsWith(`renamed: ${oldName} is still set`) && d.includes(latest(oldName)),
        ),
        `${oldName} -> ${latest(oldName)}: ${r.details.join("\n")}`,
      );
    }
    // A renamed switch's value is the Consumer's to copy (a Stage switch may be
    // false), so gh asks for it.
    for (const name of ["AGENT_KIT_PLAN_MODEL", "AGENT_KIT_PLAN_ENABLED"]) {
      assert.ok(r.fix.includes(`gh variable set ${name} --repo acme/app`), r.fix.join("\n"));
    }
    assert.ok(!r.fix.some((f) => f.includes("set AGENT_KIT_AGENT_FLOW_ENABLED")), "already set");
    // Each replacement is set once, and every old name gets a delete command,
    // after every set command.
    assert.equal(new Set(r.fix).size, r.fix.length, r.fix.join("\n"));
    const deletes = oldNames.map((name) => `gh variable delete ${name} --repo acme/app`);
    for (const d of deletes) assert.ok(r.fix.includes(d), `${d}: ${r.fix.join("\n")}`);
    const lastSet = Math.max(...r.fix.map((f, i) => (f.includes(" set ") ? i : -1)));
    const firstDelete = r.fix.findIndex((f) => f.includes(" delete "));
    assert.ok(lastSet < firstDelete, r.fix.join("\n"));

    // The new name already set: the warning still prints the delete command.
    const both = check(["CLAUDE_PLAN_MODEL", "AGENT_KIT_PLAN_MODEL"], ["AGENT_KIT_PLAN_MODEL"]);
    assert.equal(both.status, "warn");
    assert.deepEqual(both.fix, ["gh variable delete CLAUDE_PLAN_MODEL --repo acme/app"]);

    // The old master switch alone: the new one is missing, so the check fails and says why.
    const f = check(["CLAUDE_AGENT_FLOW_ENABLED"], ["AGENT_KIT_AGENT_FLOW_ENABLED"]);
    assert.equal(f.status, "fail");
    assert.match(
      f.details.join("\n"),
      /renamed: CLAUDE_AGENT_FLOW_ENABLED .*AGENT_KIT_AGENT_FLOW_ENABLED/,
    );
    assert.deepEqual(f.fix, [
      "gh variable set AGENT_KIT_AGENT_FLOW_ENABLED --repo acme/app --body true",
      "gh variable delete CLAUDE_AGENT_FLOW_ENABLED --repo acme/app",
    ]);

    // A name renamed twice, against an older Caller that reads the middle name.
    const older = check(
      ["CLAUDE_MODEL_PLAN", "CLAUDE_AGENT_FLOW_ENABLED"],
      ["CLAUDE_PLAN_MODEL", "CLAUDE_AGENT_FLOW_ENABLED"],
    );
    assert.equal(older.status, "warn", JSON.stringify(older));
    assert.match(older.details.join("\n"), /CLAUDE_MODEL_PLAN .*CLAUDE_PLAN_MODEL/);
    assert.doesNotMatch(older.details.join("\n"), /AGENT_KIT_/);

    // An older Caller reads the old name: nothing to say.
    const quiet = check(
      ["CLAUDE_AGENT_FLOW_ENABLED", "CLAUDE_MODEL"],
      ["CLAUDE_AGENT_FLOW_ENABLED", "CLAUDE_MODEL"],
    );
    assert.equal(quiet.status, "pass", JSON.stringify(quiet));

    // Callers part-way through the upgrade: the old name is still read, so
    // doctor never says to delete it.
    const mixed = check(
      ["CLAUDE_MODEL", "AGENT_KIT_AGENT_FLOW_ENABLED"],
      ["CLAUDE_MODEL", "AGENT_KIT_MODEL", "AGENT_KIT_AGENT_FLOW_ENABLED"],
    );
    assert.equal(mixed.status, "warn", JSON.stringify(mixed));
    assert.match(mixed.details.join("\n"), /still read/);
    assert.deepEqual(mixed.fix, ["gh variable set AGENT_KIT_MODEL --repo acme/app"]);
  });

  it("messages: printed gh variable commands paste cleanly", () => {
    const r = checkVariables({
      github: { getLines: () => [] },
      repo: "acme/app",
      ownerType: "User",
      requirements: {
        variables: [
          { name: "AGENT_KIT_AGENT_FLOW_ENABLED", optional: false, where: ["c.yml"] },
          { name: "OTHER", optional: false, where: ["c.yml"] },
        ],
      },
    });
    assert.deepEqual(r.fix, [
      "gh variable set AGENT_KIT_AGENT_FLOW_ENABLED --repo acme/app --body true",
      "gh variable set OTHER --repo acme/app",
    ]);
    for (const f of r.fix) assert.doesNotMatch(f, /[<>]/);
  });

  it("labels: a Caller that leaves trigger_label out uses the reusable's default", () => {
    const uses = (file) => `${KIT}/.github/workflows/${file}@${TAG}`;
    const caller = parseCaller(
      [
        "jobs:",
        "  plan:",
        `    uses: ${uses("agent-plan-reusable.yml")}`,
        "  audit:",
        `    uses: ${uses("security-audit-reusable.yml")}`,
        "  review:",
        `    uses: ${uses("agent-review-reusable.yml")}`,
        "    with:",
        '      trigger_label: "custom:review"',
        "",
      ].join("\n"),
    );
    const { labels, unknown } = triggerLabels([{ path: "c.yml", ...caller }], reusable);
    assert.deepEqual(unknown, []);
    assert.deepEqual(
      labels.map((l) => [l.name, l.where]),
      [
        ["agent:plan", ["c.yml:plan (default)"]],
        ["custom:review", ["c.yml:review"]],
      ],
    );
  });

  it("labels: doctor fails when a default Trigger label is missing", () => {
    const caller = callerFor(TAG).replace('      trigger_label: "agent:plan"\n', "");
    const dir = makeConsumer("default-label", {
      files: { ".github/workflows/caller.yml": caller },
    });
    const { runner } = fakeGh({ ...ALL_GOOD, "repos/acme/app/labels": ["bug"] });
    const report = runDoctor({ cwd: dir, runner, openTag });
    const labels = report.results.find((r) => r.id === "trigger-labels");
    assert.equal(labels.status, "fail", JSON.stringify(labels));
    assert.match(labels.details.join("\n"), /"agent:implement" \(.*\(default\)\)/);
  });
});

describe("hardening (PR #78, second review)", () => {
  const reusable = (file) => readRepo(".github/workflows", file);
  const uses = (file, owner = KIT) => `${owner}/.github/workflows/${file}@${TAG}`;
  // Values a hostile tag or Caller could carry, aimed at bash and at PowerShell.
  const HOSTILE = [
    "X$(touch pwned)",
    "X`touch pwned`",
    "X'; touch pwned; '",
    "X' ; Remove-Item -Recurse . ; '",
    "X''; calc; ''",
    "X; touch pwned",
    "X | touch pwned",
    "X\\' $(id)",
    "-X",
  ];
  const assertSafeCommands = (fix) => {
    for (const f of fix) {
      // Every argument is either a plain word or single-quoted without a quote inside.
      assert.match(
        f,
        /^(?:[A-Za-z0-9_.:/@=+-]+|'[^']*')(?: (?:[A-Za-z0-9_.:/@=+-]+|'[^']*'))*$/,
        f,
      );
      assert.doesNotMatch(f, /[$`;|&<>()\\]/, f);
    }
  };

  describe("printed fix commands", () => {
    it("secret names from a tag's workflow_call block are validated before printing", () => {
      const keys = HOSTILE.map(
        (h, i) => `      "${h.replace(/"/g, "")}${i}":\n        required: true`,
      );
      const text = `on:\n  workflow_call:\n    secrets:\n${keys.join("\n")}\n      good_one:\n        required: true\njobs: {}\n`;
      const caller = parseCaller(
        `jobs:\n  plan:\n    uses: ${uses("agent-plan-reusable.yml")}\n    secrets: inherit\n`,
      );
      const req = deriveRequirements([{ path: "c.yml", ...caller }], () => text);
      assert.ok(req.secrets.length > HOSTILE.length - 1);
      const r = checkSecrets({
        github: { getLines: () => [] },
        repo: "acme/app",
        ownerType: "User",
        requirements: req,
      });
      assert.equal(r.status, "fail");
      assertSafeCommands(r.fix);
      assert.deepEqual(r.fix, ["gh secret set GOOD_ONE --repo acme/app"]);
      assert.ok(r.details.some((d) => d.startsWith("fix by hand: secret named ")));
    });

    it("label names are allowlisted; anything else becomes a by-hand note", () => {
      const callers = HOSTILE.map((h, i) => ({
        path: `c${i}.yml`,
        jobs: [
          {
            name: "plan",
            uses: parseKitUses(uses("agent-plan-reusable.yml")),
            with: { trigger_label: h },
          },
        ],
      }));
      callers.push({
        path: "ok.yml",
        jobs: [
          {
            name: "plan",
            uses: parseKitUses(uses("agent-plan-reusable.yml")),
            with: { trigger_label: "agent: plan/v1.0_x-y" },
          },
        ],
      });
      const r = checkLabels({ github: { getLines: () => [] }, repo: "acme/app", callers });
      assert.equal(r.status, "fail");
      assertSafeCommands(r.fix);
      assert.deepEqual(r.fix, ["gh label create 'agent: plan/v1.0_x-y' --repo acme/app"]);
      assert.equal(
        r.details.filter((d) => d.startsWith("fix by hand: create the label ")).length,
        HOSTILE.length,
      );
    });

    it("command() refuses a value with a quote, and quoting never needs escapes", () => {
      assert.throws(() => command("gh", "label", "create", "a'b"));
      assert.equal(command("gh", "label", "create", "a b"), "gh label create 'a b'");
      assert.equal(shellQuote("agent:plan"), "agent:plan");
    });

    it("the report says once that printed commands are POSIX shell", () => {
      const report = {
        mode: "local",
        modeReason: null,
        repo: "acme/app",
        tag: TAG,
        refusal: null,
        exitCode: 1,
        results: [
          {
            id: "a",
            title: "A",
            status: "fail",
            summary: "s",
            details: [],
            fix: ["gh label create x"],
          },
          {
            id: "b",
            title: "B",
            status: "fail",
            summary: "s",
            details: [],
            fix: ["gh label create y"],
          },
        ],
      };
      const text = formatReport(report);
      assert.equal(text.match(/POSIX shell/g).length, 1);
    });
  });

  describe("output sanitizing", () => {
    it("escapes control characters and blocks CI log commands in every printed line", () => {
      const evil = "a\u001b[31mred\u0007\rb\nc::set-env name=X::y\u0085d\u2028e";
      const report = {
        mode: "local",
        modeReason: `reason ${evil}`,
        repo: "acme/app",
        tag: TAG,
        refusal: null,
        exitCode: 1,
        results: [
          {
            id: "x",
            title: `T ${evil}`,
            status: "fail",
            summary: evil,
            details: [evil, "::error::boom", "  ##[warning]w"],
            fix: [],
          },
        ],
      };
      const text = formatReport(report);
      // eslint-disable-next-line no-control-regex
      assert.doesNotMatch(text.replace(/\n/g, ""), /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
      for (const line of text.split("\n")) {
        assert.doesNotMatch(line.trimStart(), /^(?:::|##\[)/, line);
      }
      assert.match(text, /\\u001b\[31mred/);
      assert.equal(sanitizeLine("::error::x"), "\\::error::x");
    });

    it("main() sanitizes usage errors that echo an argument", async () => {
      const out = [];
      await main(["doctor", "--repo", "a/b\u001b]0;x\u0007"], {
        cwd: ".",
        stdout: (s) => out.push(s),
        stderr: (s) => out.push(s),
        runner: () => ({ status: 1, stdout: "", stderr: "" }),
      });
      // eslint-disable-next-line no-control-regex
      assert.doesNotMatch(out.join(""), /[\u0000-\u0009\u000b-\u001f]/);
    });
  });

  describe("git runs nothing the checkout configures", () => {
    it("a configured clean filter is not run while hashing", () => {
      const dir = makeConsumer("filter");
      writeFileSync(join(dir, ".gitattributes"), "*.mjs filter=probe\n");
      git(dir, "add", ".gitattributes");
      git(dir, "commit", "-qm", "attributes");
      git(dir, "config", "filter.probe.clean", "echo ran > probe-ran.txt; cat");
      git(dir, "config", "filter.probe.required", "true");
      // A fresh write, so git has to read the file again.
      writeFileSync(join(dir, ".github/agent-runtime/hook.mjs"), "export const x = 1;\n");
      const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
      assert.equal(existsSync(join(dir, "probe-ran.txt")), false, "the filter ran");
      assert.equal(report.results.find((r) => r.id === "kit-owned-trees").status, "pass");
    });

    it("filterDrivers reads driver names from git config keys", () => {
      assert.deepEqual(
        filterDrivers(["filter.lfs.clean", "filter.lfs.smudge", "filter.a.b.process", "core.x"]),
        ["lfs", "a.b"],
      );
    });
  });

  describe("edge cases", () => {
    it("1: a UTF-8 BOM does not hide a Caller's jobs", () => {
      const text = `\ufeff${callerFor(TAG)}`;
      const c = parseCaller(text);
      assert.equal(c.jobs.length, 1);
      assert.equal(c.parseIncomplete, null);
      const dir = makeConsumer("bom", { files: { ".github/workflows/caller.yml": text } });
      const files = readWorkflows(dir);
      assert.equal(files.callers[0].jobs.length, 1);
    });

    it("1: pins the parser cannot match to jobs make secrets and labels skip, not pass", () => {
      const text = `jobs:
  plan: &shared
    uses: ${uses("agent-plan-reusable.yml")}
`;
      const c = parseCaller(text);
      assert.ok(c.parseIncomplete, JSON.stringify(c));
      const callers = [{ path: "c.yml", ...c }];
      const req = deriveRequirements(callers, reusable);
      const s = checkSecrets({
        github: { getLines: () => ["CLAUDE_CODE_OAUTH_TOKEN"] },
        repo: "acme/app",
        ownerType: "User",
        requirements: req,
      });
      assert.notEqual(s.status, "pass");
      const l = checkLabels({
        github: { getLines: () => ["agent:plan"] },
        repo: "acme/app",
        callers,
        readReusable: reusable,
      });
      assert.notEqual(l.status, "pass");
    });

    it("2: Kit-owned files force-added under an ignored folder still compare", () => {
      const dir = makeConsumer("ignored-dir");
      writeFileSync(join(dir, ".gitignore"), ".github/agent-runtime/\n");
      git(dir, "add", ".gitignore");
      git(dir, "commit", "-qm", "ignore");
      let report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
      assert.equal(report.results.find((r) => r.id === "kit-owned-trees").status, "pass");
      writeFileSync(join(dir, ".github/agent-runtime/hook.mjs"), "edited\n");
      report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
      const trees = report.results.find((r) => r.id === "kit-owned-trees");
      assert.equal(trees.status, "fail");
      assert.match(trees.details[0], /agent-runtime\/: differs/);
    });

    it("3: firstLine prefers the real error over warning and hint lines", () => {
      const stderr =
        "warning: in the working copy of 'a', LF will be replaced by CRLF\r\nhint: x\r\nfatal: the real problem\r\n";
      assert.equal(firstLine(stderr), "fatal: the real problem");
      assert.equal(firstLine("warning: w\r\nsomething else\n"), "something else");
      assert.equal(firstLine("warning: only\n"), "warning: only");
    });

    it("4: owner and repository names match case-insensitively", () => {
      const pin = parseKitUses(
        "MnaimFaizy/Agent-Kit/.github/workflows/agent-plan-reusable.yml@v1.0.0",
      );
      assert.equal(pin.repo, "MnaimFaizy/Agent-Kit");
      const r = checkPins([
        {
          path: "a.yml",
          pins: [
            { ...pin, line: 1 },
            { ...parseKitUses(uses("agent-plan-reusable.yml").replace(TAG, "v1.0.0")), line: 2 },
          ],
        },
      ]);
      assert.equal(r.result.status, "pass");
    });

    it("5: a default Trigger label that cannot be read is skipped, not passed", () => {
      const caller = parseCaller(`jobs:\n  plan:\n    uses: ${uses("agent-plan-reusable.yml")}\n`);
      const r = checkLabels({
        github: { getLines: () => [] },
        repo: "acme/app",
        callers: [{ path: "c.yml", ...caller }],
        readReusable: null,
      });
      assert.equal(r.status, "skip");
      const r2 = checkLabels({
        github: { getLines: () => [] },
        repo: "acme/app",
        callers: [{ path: "c.yml", ...caller }],
        readReusable: () => null,
      });
      assert.equal(r2.status, "skip");
    });

    it("6: GITHUB_* secrets are always set", () => {
      const caller = parseCaller(
        `jobs:\n  plan:\n    uses: ${uses("security-audit-reusable.yml")}\n    secrets:\n      advisories_token: \${{ secrets.GITHUB_TOKEN }}\n      claude_code_oauth_token: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}\n      dependabot_alerts_token: \${{ secrets.X || secrets.github_token }}\n`,
      );
      const req = deriveRequirements([{ path: "c.yml", ...caller }], reusable);
      assert.deepEqual(
        req.secrets.map((s) => s.names),
        [["CLAUDE_CODE_OAUTH_TOKEN"]],
      );
    });

    it("7: ruleset patterns use fnmatch with FNM_PATHNAME", () => {
      const cases = [
        ["refs/tags/**/*", "refs/tags/v1.0.0", true],
        ["refs/heads/**/*", "refs/heads/main", true],
        ["refs/heads/release/**/*", "refs/heads/release/1.0", true],
        ["refs/heads/release/**/*", "refs/heads/release/a/b", true],
        ["refs/tags/v[0-9]*", "refs/tags/v1.0.0", true],
        ["refs/tags/v[0-9]*", "refs/tags/vx", false],
        ["refs/tags/v[!0-9]*", "refs/tags/vx", true],
        ["refs/heads/release/*", "refs/heads/release/a/b", false],
        ["refs/heads/a.b", "refs/heads/axb", false],
        ["refs/heads/?ain", "refs/heads/main", true],
      ];
      for (const [pattern, ref, expected] of cases) {
        assert.equal(fnmatchToRegExp(pattern).test(ref), expected, `${pattern} vs ${ref}`);
      }
    });

    it("8: doctor reads a manifest with a path shape the CLI does not know; deletion code does not", () => {
      const text = "docs/extra/\n.github/agent-runtime/\n";
      assert.deepEqual(parseKitOwnedPaths(text, { forDeletion: false }), [
        "docs/extra/",
        ".github/agent-runtime/",
      ]);
      assert.throws(() => parseKitOwnedPaths(text));
      for (const bad of ["../x/\n", "./x/\n", "a/../b/\n", "/abs/\n", "a b/\n"]) {
        assert.throws(() => parseKitOwnedPaths(bad, { forDeletion: false }), bad);
      }
    });

    it("9: quoted and spaced uses keys are pins", () => {
      const text = [
        "jobs:",
        "  a:",
        `    "uses": ${uses("agent-plan-reusable.yml")}`,
        "  b:",
        `    uses : ${uses("agent-plan-reusable.yml")}`,
      ].join("\n");
      assert.equal(findKitPins(text).length, 2);
      assert.equal(parseCaller(text).jobs.length, 2);
    });

    it("11: a parenthesised read before || is optional", () => {
      const refs = variableRefs(
        "a: ${{ (vars.X) || 'x' }}\nb: ${{ ( vars.Y ) || 'y' }}\nc: ${{ (vars.Z) }}\n",
      );
      assert.deepEqual(Object.fromEntries(refs.map((v) => [v.name, v.optional])), {
        X: true,
        Y: true,
        Z: false,
      });
    });
  });

  describe("plausible cases degrade honestly", () => {
    it("a ruleset whose bypass list is not visible is not treated as clean", () => {
      const rs = {
        name: "org rule",
        enforcement: "active",
        target: "branch",
        conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
        rules: [{ type: "update" }],
      };
      const r = checkUpdateRule([rs], { defaultBranch: "main" });
      assert.equal(r.status, "warn");
      assert.match(r.details.join("\n"), /bypass list not visible to this login/);
    });

    it("GitHub Enterprise Server: gh api targets the repository's host", () => {
      const dir = makeConsumer("ghe");
      const seen = [];
      const runner = (cmd, args, opts) => {
        if (cmd === "git") return systemRunner(cmd, args, opts);
        seen.push(args);
        if (args[0] === "repo") {
          return ok(
            JSON.stringify({
              nameWithOwner: "acme/app",
              isInOrganization: true,
              viewerPermission: "ADMIN",
              defaultBranchRef: { name: "main" },
              url: "https://ghe.example.com/acme/app",
            }),
          );
        }
        return { status: 1, stdout: "", stderr: "HTTP 404" };
      };
      let server = null;
      const tagOpener = (o) => {
        server = o.serverUrl;
        return openTag(o);
      };
      runDoctor({ cwd: dir, runner, openTag: tagOpener });
      assert.equal(server, "https://ghe.example.com");
      const api = seen.filter((a) => a[0] === "api");
      assert.ok(api.length > 0);
      for (const a of api) assert.deepEqual(a.slice(1, 3), ["--hostname", "ghe.example.com"]);
    });

    it("CI mode on GitHub Enterprise Server fetches from GITHUB_SERVER_URL", () => {
      const dir = makeConsumer("ghe-ci");
      let server = null;
      runDoctor({
        cwd: dir,
        runner: systemRunner,
        ci: true,
        env: { GITHUB_SERVER_URL: "https://ghe.example.com" },
        openTag: (o) => ((server = o.serverUrl), openTag(o)),
      });
      assert.equal(server, "https://ghe.example.com");
      runDoctor({
        cwd: dir,
        runner: systemRunner,
        ci: true,
        env: { GITHUB_SERVER_URL: "https://evil.example.com/../x" },
        openTag: (o) => ((server = o.serverUrl), openTag(o)),
      });
      assert.equal(server, "https://github.com");
    });

    it("the creation rule must cover a release branch, and the tag ruleset a pre-release tag", () => {
      const branchOnly = {
        name: "main only",
        enforcement: "active",
        target: "branch",
        conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
        rules: [{ type: "creation" }],
        bypass_actors: [],
      };
      const c = checkCreationRule([branchOnly]);
      assert.equal(c.status, "warn");
      assert.match(c.summary, /none covers a release/);
      const stableOnly = {
        name: "stable tags",
        enforcement: "active",
        target: "tag",
        conditions: { ref_name: { include: ["refs/tags/v*"], exclude: ["refs/tags/v*-*"] } },
        rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }],
        bypass_actors: [],
      };
      const t = checkTagRuleset([stableOnly]);
      assert.equal(t.status, "warn");
      assert.match(t.summary, /v1\.0\.0-alpha\.1/);
    });

    it("the variables check runs without the tag", () => {
      const dir = makeConsumer("vars-no-tag", {
        files: { ".github/workflows/other.yml": callerFor("v1.0.0-alpha.11") },
      });
      const { runner } = fakeGh({ ...ALL_GOOD, "repos/acme/app/actions/variables": [] });
      const report = runDoctor({ cwd: dir, runner, openTag });
      assert.equal(report.results.find((r) => r.id === "pins").status, "fail");
      const vars = report.results.find((r) => r.id === "variables");
      assert.equal(vars.status, "fail", JSON.stringify(vars));
      assert.equal(report.results.find((r) => r.id === "secrets").status, "skip");
    });

    it("the local tree hash works from a linked worktree (objects in the common dir)", () => {
      const dir = makeConsumer("worktree-main");
      const wt = join(tmp, "worktree-linked");
      git(dir, "worktree", "add", "-q", wt);
      const report = runDoctor({ cwd: wt, runner: systemRunner, ci: true, openTag });
      assert.equal(report.results.find((r) => r.id === "kit-owned-trees").status, "pass");
    });
  });
});

describe("re-audit fixes (PR #78)", () => {
  const branchRuleset = (include, extra = {}) => ({
    name: "rs",
    enforcement: "active",
    target: "branch",
    conditions: { ref_name: { include, exclude: [] } },
    rules: [{ type: "update" }],
    bypass_actors: [],
    ...extra,
  });

  it("A: a ruleset pattern that cannot be interpreted is noted, not a crash", () => {
    const bad = branchRuleset(["refs/heads/[z-a]"], { name: "broken" });
    assert.doesNotThrow(() => coversRef(bad, "refs/heads/main"));
    assert.equal(coversRef(bad, "refs/heads/main"), false);
    const alone = checkUpdateRule([bad], { defaultBranch: "main" });
    assert.equal(alone.status, "warn");
    assert.match(
      alone.details.join("\n"),
      /"broken": pattern "refs\/heads\/\[z-a\]" could not be interpreted/,
    );
    // Rulesets only add restrictions: another one that holds the rule still passes.
    const held = checkUpdateRule([bad, branchRuleset(["~DEFAULT_BRANCH"])], {
      defaultBranch: "main",
    });
    assert.equal(held.status, "pass");
    assert.match(held.details.join("\n"), /could not be interpreted/);
  });

  it("A: a check that throws becomes a FAIL and the other checks still report", () => {
    assert.equal(
      guarded("x", () => {
        throw new Error("boom\nmore");
      }).summary,
      "Check crashed: boom",
    );
    const dir = makeConsumer("crash");
    const { runner } = fakeGh({
      ...ALL_GOOD,
      "repos/acme/app/rulesets?includes_parents=true": ["1"],
      "repos/acme/app/rulesets/1": JSON.stringify(
        branchRuleset(["~DEFAULT_BRANCH"], { rules: "bogus" }),
      ),
    });
    const report = runDoctor({ cwd: dir, runner, openTag });
    const update = report.results.find((r) => r.id === "ruleset-update");
    assert.equal(update.status, "fail");
    assert.match(update.summary, /^Check crashed: /);
    assert.ok(
      report.results.find((r) => r.id === "release-tag-push"),
      "later checks still ran",
    );
    assert.equal(report.exitCode, 1);
  });

  describe("B: one skip-worktree file does not hide the rest of the path", () => {
    const prepare = (name) => {
      const dir = makeConsumer(name);
      git(dir, "update-index", "--skip-worktree", ".claude/skills/code-review/SKILL.md");
      rmSync(join(dir, ".claude/skills/code-review/SKILL.md"));
      return dir;
    };
    const trees = (dir) =>
      runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag }).results.find(
        (r) => r.id === "kit-owned-trees",
      );

    it("passes when the other files match, saying how it compared", () => {
      const t = trees(prepare("mixed-clean"));
      assert.equal(t.status, "pass", JSON.stringify(t));
      assert.match(
        t.details.join("\n"),
        /code-review\/: 1 of its 2 files are marked skip-worktree/,
      );
    });

    it("fails on a local edit elsewhere in the path", () => {
      const dir = prepare("mixed-edit");
      writeFileSync(join(dir, ".claude/skills/code-review/notes/a.md"), "edited\n");
      assert.equal(trees(dir).status, "fail");
    });

    it("fails on a new untracked file elsewhere in the path", () => {
      const dir = prepare("mixed-new");
      writeFileSync(join(dir, ".claude/skills/code-review/stale.md"), "old\n");
      assert.equal(trees(dir).status, "fail");
    });
  });

  it("C: fork pins pass with a detail line, so --strict can pass", () => {
    const pin = (repo) => ({ repo, file: "agent-plan-reusable.yml", ref: TAG, line: 1 });
    const r = checkPins([{ path: "a.yml", pins: [pin("acme/agent-kit")] }]);
    assert.equal(r.result.status, "pass");
    assert.equal(
      r.result.details[0],
      "The pins name acme/agent-kit, not mnaimfaizy/agent-kit; the Kit-owned path checks compare against that repository.",
    );
    assert.equal(r.repo, "acme/agent-kit");
  });

  it("read-only manifest parsing refuses a .git segment", () => {
    for (const bad of [".git/\n", ".git/hooks/\n", "a/.GIT/b/\n", "x/.Git/\n"]) {
      assert.throws(() => parseKitOwnedPaths(bad, { forDeletion: false }), bad);
    }
    assert.deepEqual(parseKitOwnedPaths(".gitx/\n", { forDeletion: false }), [".gitx/"]);
  });
});

describe("re-check follow-ups (PR #78)", () => {
  const trees = (dir) =>
    runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag }).results.find(
      (r) => r.id === "kit-owned-trees",
    );

  it("a cone-mode sparse checkout compares excluded paths at HEAD", () => {
    const dir = makeConsumer("cone-clean");
    git(dir, "sparse-checkout", "set", "--cone", ".github");
    assert.equal(
      existsSync(join(dir, ".claude/skills/code-review")),
      false,
      "fixture should be sparse",
    );
    const t = trees(dir);
    assert.equal(t.status, "pass", JSON.stringify(t));
    assert.match(t.details.join("\n"), /code-review\/: .*copy committed at HEAD was compared/);
  });

  it("a stray file under an excluded path is compared, not a git add failure", () => {
    const dir = makeConsumer("cone-stray");
    git(dir, "sparse-checkout", "set", "--cone", ".github");
    mkdirSync(join(dir, ".claude/skills/code-review"), { recursive: true });
    writeFileSync(join(dir, ".claude/skills/code-review/stray.md"), "stray\n");
    const t = trees(dir);
    assert.equal(t.status, "fail", JSON.stringify(t));
    assert.match(t.details.join("\n"), /code-review\/: differs/);
    assert.doesNotMatch(t.summary + t.details.join("\n"), /git add/);
    // Something came from the working copy, so not the HEAD-only wording.
    assert.match(t.details.join("\n"), /code-review\/: 2 of its 3 files are marked skip-worktree/);
    assert.doesNotMatch(
      t.details.join("\n"),
      /code-review\/: .*copy committed at HEAD was compared/,
    );
  });

  it(".github/workflows as a file is a pins FAIL, not a crash", () => {
    const dir = makeConsumer("workflows-file");
    rmSync(join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(join(dir, ".github/workflows"), "not a folder\n");
    const report = runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag });
    const pins = report.results.find((r) => r.id === "pins");
    assert.equal(pins.status, "fail");
    assert.match(pins.summary, /\.github\/workflows is not a folder/);
    assert.equal(report.exitCode, 1);
  });

  it("no cli/ source file contains a raw control byte (other than tab, LF, CR)", () => {
    const walk = (d) =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".mjs") ? [join(d, e.name)] : [],
      );
    const allowed = new Set([9, 10, 13]);
    for (const f of walk(join(root, "cli"))) {
      const bytes = readFileSync(f);
      const at = bytes.findIndex((b) => b < 32 && !allowed.has(b));
      assert.equal(at, -1, `${f}: raw control byte ${bytes[at]} at offset ${at}; use an escape`);
    }
  });
});

describe("Review response checks", () => {
  const RESPONSE = readRepo("examples/review-response-caller.yml").replace(
    /(agent-review-response-reusable\.yml)@\S+/,
    `$1@${TAG}`,
  );
  const reviewCaller = (lines) => `name: review
on:
  pull_request:
    types: [labeled]
jobs:
  review:
    permissions:
      contents: read
      issues: read
      pull-requests: write
      actions: write
    uses: ${KIT}/.github/workflows/agent-review-reusable.yml@${TAG}
    with:
      kill_switch: \${{ vars.AGENT_KIT_AGENT_FLOW_ENABLED != 'true' }}
      trigger_label: "agent:review"
${lines.map((l) => `      ${l}\n`).join("")}    secrets:
      claude_code_oauth_token: \${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
`;
  const MODE_LINE = "response_mode: ${{ vars.AGENT_KIT_REVIEW_RESPONSE_MODE || 'manual' }}";
  const WIRED = reviewCaller([
    MODE_LINE,
    "response_workflow: .github/workflows/agent-review-response.yml",
  ]);
  const ROUTES = {
    ...ALL_GOOD,
    "repos/acme/app/actions/variables": [
      "AGENT_KIT_AGENT_FLOW_ENABLED",
      "AGENT_KIT_REVIEW_RESPONSE_ENABLED",
    ],
    "repos/acme/app/labels": ["agent:plan", "agent:review", "agent:address-review"],
  };
  const MODE = "repos/acme/app/actions/variables/AGENT_KIT_REVIEW_RESPONSE_MODE";
  const modeIs = (value) => ({
    [MODE]: JSON.stringify({ name: "AGENT_KIT_REVIEW_RESPONSE_MODE", value }),
  });
  let made = 0;
  const doctor = (routes, files = {}, opts = {}) => {
    const dir = makeConsumer(`review-response-${++made}`, {
      files: {
        ".github/workflows/agent-review-response.yml": RESPONSE,
        ".github/workflows/review.yml": WIRED,
        ...files,
      },
    });
    const gh = fakeGh(routes);
    const report = runDoctor({ cwd: dir, runner: gh.runner, openTag, ...opts });
    const byId = (id) => report.results.find((r) => r.id === id);
    return { report, byId, calls: gh.calls };
  };

  it("is one of the local-only checks, skipped under --ci", () => {
    assert.ok(LOCAL_ONLY_CHECKS.some(([id]) => id === "review-response-mode"));
    const { byId } = doctor(ROUTES, {}, { ci: true });
    assert.equal(byId("review-response-mode").status, "skip");
  });

  it("labels: the Caller's agent:address-review Trigger label must exist", () => {
    const { byId } = doctor({ ...ROUTES, "repos/acme/app/labels": ["agent:plan", "agent:review"] });
    const labels = byId("trigger-labels");
    assert.equal(labels.status, "fail", JSON.stringify(labels));
    assert.match(
      labels.details.join("\n"),
      /"agent:address-review" \(\.github\/workflows\/agent-review-response\.yml:respond\)/,
    );
    assert.ok(
      labels.fix.includes("gh label create agent:address-review --repo acme/app"),
      labels.fix.join("\n"),
    );
  });

  it("variables: AGENT_KIT_REVIEW_RESPONSE_ENABLED is the required Kill switch; the mode is optional", () => {
    const { byId } = doctor({
      ...ROUTES,
      "repos/acme/app/actions/variables": ["AGENT_KIT_AGENT_FLOW_ENABLED"],
    });
    const variables = byId("variables");
    assert.equal(variables.status, "fail", JSON.stringify(variables));
    const details = variables.details.join("\n");
    assert.match(details, /not set: AGENT_KIT_REVIEW_RESPONSE_ENABLED .*the Kill switch/);
    assert.doesNotMatch(details, /AGENT_KIT_REVIEW_RESPONSE_MODE|AGENT_KIT_REVIEW_RESPONSE_MODEL/);
    assert.ok(
      variables.fix.includes(
        "gh variable set AGENT_KIT_REVIEW_RESPONSE_ENABLED --repo acme/app --body true",
      ),
      variables.fix.join("\n"),
    );
  });

  it("mode: unset or manual passes as manual, and doctor exits 0", () => {
    for (const routes of [ROUTES, { ...ROUTES, ...modeIs("manual") }]) {
      const { byId, report } = doctor(routes);
      const mode = byId("review-response-mode");
      assert.equal(mode.status, "pass", JSON.stringify(mode));
      assert.match(mode.summary, /^Manual: /);
      assert.equal(report.exitCode, 0, formatReport(report));
    }
  });

  it("mode: an organization variable counts when the repository sets none", () => {
    const { byId } = doctor({
      ...ROUTES,
      "repos/acme/app/actions/organization-variables": ["auto"],
    });
    assert.match(byId("review-response-mode").summary, /^Auto: /);
  });

  it("mode: a value that is not exactly auto warns, and fails with --strict", () => {
    const loose = doctor({ ...ROUTES, ...modeIs("Auto") });
    const mode = loose.byId("review-response-mode");
    assert.equal(mode.status, "warn", JSON.stringify(mode));
    assert.match(
      mode.summary,
      /"Auto", which is not exactly auto, so Review response stays manual/,
    );
    const strict = doctor({ ...ROUTES, ...modeIs("on") }, {}, { strict: true });
    assert.equal(strict.byId("review-response-mode").status, "fail");
  });

  it("mode: auto passes when the review Caller hands off to a dispatchable Review response Caller", () => {
    const { byId, report } = doctor({ ...ROUTES, ...modeIs("auto") });
    const mode = byId("review-response-mode");
    assert.equal(mode.status, "pass", JSON.stringify(mode));
    assert.match(mode.summary, /^Auto: /);
    assert.equal(report.exitCode, 0, formatReport(report));
  });

  for (const [what, files, pattern] of [
    [
      "the Review response Caller has no workflow_dispatch trigger",
      {
        ".github/workflows/agent-review-response.yml": RESPONSE.replace(
          /^ {2}workflow_dispatch:\n {4}inputs:\n {6}pr_number:\n.*\n.*\n/m,
          "",
        ),
      },
      /agent-review-response\.yml: has no workflow_dispatch trigger/,
    ],
    [
      "its workflow_dispatch takes no pr_number",
      {
        ".github/workflows/agent-review-response.yml": RESPONSE.replace(
          /^ {6}pr_number:$/m,
          "      number:",
        ),
      },
      /workflow_dispatch trigger has no pr_number input/,
    ],
    [
      "it does not pass response_mode",
      {
        ".github/workflows/agent-review-response.yml": RESPONSE.replace(
          /^ {6}response_mode: .*\n/m,
          "",
        ),
      },
      /agent-review-response\.yml:respond: does not pass response_mode .*refuses every dispatched round/,
    ],
    [
      "the review Caller does not pass response_mode",
      {
        ".github/workflows/review.yml": reviewCaller([
          "response_workflow: .github/workflows/agent-review-response.yml",
        ]),
      },
      /review\.yml:review: does not pass response_mode .*never hand off/,
    ],
    [
      "the review Caller does not pass response_workflow",
      { ".github/workflows/review.yml": reviewCaller([MODE_LINE]) },
      /review\.yml:review: does not pass response_workflow/,
    ],
    [
      "response_workflow names another file",
      {
        ".github/workflows/review.yml": reviewCaller([
          MODE_LINE,
          "response_workflow: .github/workflows/ci.yml",
        ]),
      },
      /response_workflow "\.github\/workflows\/ci\.yml" is not a Review response Caller here/,
    ],
    [
      "the review Caller passes response_mode: manual",
      {
        ".github/workflows/review.yml": reviewCaller([
          "response_mode: manual",
          "response_workflow: .github/workflows/agent-review-response.yml",
        ]),
      },
      /review\.yml:review: passes response_mode "manual", which neither reads vars\.AGENT_KIT_REVIEW_RESPONSE_MODE nor is auto/,
    ],
    [
      "the review Caller reads response_mode from another variable",
      {
        ".github/workflows/review.yml": reviewCaller([
          "response_mode: ${{ vars.SOMETHING_ELSE }}",
          "response_workflow: .github/workflows/agent-review-response.yml",
        ]),
      },
      /review\.yml:review: passes response_mode "\$\{\{ vars\.SOMETHING_ELSE \}\}", which neither reads/,
    ],
    [
      "no Caller runs reviews",
      { ".github/workflows/review.yml": "name: other\non: push\njobs: {}\n" },
      /No Caller uses agent-review-reusable\.yml/,
    ],
  ]) {
    it(`mode: auto fails when ${what}`, () => {
      const { byId } = doctor({ ...ROUTES, ...modeIs("auto") }, files);
      const mode = byId("review-response-mode");
      assert.equal(mode.status, "fail", JSON.stringify(mode));
      assert.match(mode.summary, /is auto, but 1 problem\(s\)/);
      assert.match(mode.details.join("\n"), pattern);
    });
  }

  it("mode: a Caller that hardcodes response_mode: auto is checked as auto with the variable unset", () => {
    const hard = (text) => text.replace(/^( {6}response_mode: ).*$/m, "$1auto");
    const both = doctor(ROUTES, {
      ".github/workflows/agent-review-response.yml": hard(RESPONSE),
      ".github/workflows/review.yml": hard(WIRED),
    });
    const pass = both.byId("review-response-mode");
    assert.equal(pass.status, "pass", JSON.stringify(pass));
    assert.match(pass.summary, /^Auto \(response_mode: auto in the Callers\)/);

    // Only the review Caller hardcodes it: the round's gate still reads the
    // unset variable, so every dispatched round would be refused.
    const one = doctor(ROUTES, { ".github/workflows/review.yml": hard(WIRED) });
    const fail = one.byId("review-response-mode");
    assert.equal(fail.status, "fail", JSON.stringify(fail));
    assert.match(fail.summary, /^A Caller passes response_mode: auto, but 1 problem\(s\)/);
    assert.match(
      fail.details.join("\n"),
      /agent-review-response\.yml:respond: reads response_mode from vars\.AGENT_KIT_REVIEW_RESPONSE_MODE, which is not auto, so its gate refuses every dispatched round/,
    );
  });

  it("modeSource tells the literal, the variable and anything else apart", () => {
    const job = (value) => ({ with: value === undefined ? {} : { response_mode: value } });
    assert.equal(modeSource(job("auto")), "auto");
    assert.equal(
      modeSource(job("${{ vars.AGENT_KIT_REVIEW_RESPONSE_MODE || 'manual' }}")),
      "variable",
    );
    assert.equal(modeSource(job("${{ vars.AGENT_KIT_REVIEW_RESPONSE_MODE }}")), "variable");
    assert.equal(modeSource(job("${{ vars.AGENT_KIT_REVIEW_RESPONSE_MODE_X }}")), "other");
    assert.equal(modeSource(job("manual")), "other");
    assert.equal(modeSource(job(undefined)), null);
  });

  it("mode: a Caller from an older tag is checked against the variable it reads", () => {
    const older = (text) =>
      text.replaceAll("vars.AGENT_KIT_REVIEW_RESPONSE_MODE", "vars.CLAUDE_REVIEW_RESPONSE_MODE");
    const OLD = "repos/acme/app/actions/variables/CLAUDE_REVIEW_RESPONSE_MODE";
    const { byId } = doctor(
      { ...ROUTES, [OLD]: JSON.stringify({ name: "x", value: "auto" }) },
      {
        ".github/workflows/agent-review-response.yml": older(RESPONSE),
        ".github/workflows/review.yml": older(WIRED),
      },
    );
    const mode = byId("review-response-mode");
    assert.equal(mode.status, "pass", JSON.stringify(mode));
    assert.match(mode.summary, /^Auto: /);

    // Only one Caller upgraded: each is judged by its own variable.
    const mixed = doctor(
      { ...ROUTES, [OLD]: JSON.stringify({ name: "x", value: "auto" }) },
      { ".github/workflows/review.yml": older(WIRED) },
    ).byId("review-response-mode");
    assert.equal(mixed.status, "fail", JSON.stringify(mixed));
    assert.match(
      mixed.details.join("\n"),
      /respond: reads response_mode from vars\.AGENT_KIT_REVIEW_RESPONSE_MODE, which is not auto/,
    );
  });

  it("mode: skipped, never passed, when the variable cannot be read", () => {
    const { byId } = doctor({
      ...ROUTES,
      [MODE]: new Error("Resource not accessible (HTTP 403)"),
    });
    assert.equal(byId("review-response-mode").status, "skip");
  });

  it("mode: with no Review response Caller, passes without reading the variable", () => {
    const dir = makeConsumer(`review-response-${++made}`);
    const gh = fakeGh({ ...ALL_GOOD, ...modeIs("auto") });
    const report = runDoctor({ cwd: dir, runner: gh.runner, openTag });
    const mode = report.results.find((r) => r.id === "review-response-mode");
    assert.equal(mode.status, "pass");
    assert.match(mode.summary, /No Caller uses the Review response flow/);
    assert.ok(
      !gh.calls.some((args) => args.some((a) => a.includes("AGENT_KIT_REVIEW_RESPONSE_MODE"))),
    );
  });

  it("parseCaller reads the workflow_dispatch inputs, or null with no such trigger", () => {
    assert.deepEqual(parseCaller(RESPONSE).dispatchInputs, ["pr_number"]);
    assert.deepEqual(
      parseCaller(readRepo("examples/plan-implement-review-caller.yml")).dispatchInputs,
      ["issue_number", "mode", "pr_number", "head_sha", "base_sha", "base_ref"],
    );
    assert.equal(parseCaller("on:\n  push:\njobs: {}\n").dispatchInputs, null);
    assert.deepEqual(parseCaller("on: [push, workflow_dispatch]\njobs: {}\n").dispatchInputs, []);
    assert.deepEqual(parseCaller("on: workflow_dispatch\njobs: {}\n").dispatchInputs, []);
    assert.deepEqual(parseCaller("on:\n  workflow_dispatch:\njobs: {}\n").dispatchInputs, []);
  });
});

// ADR 0010: doctor keeps its rename map as a constant (the CLI has no YAML
// parser), and that constant must equal the Deprecation register's variable
// entries. The register keeps one fixed shape, so a strict line reader is
// enough here; it throws on any line outside that shape rather than guess.
const REGISTER = "docs/deprecations.yml";

// A plain value, or `null` (an entry removed with no replacement). Quoted,
// flow and other null spellings (`~`, `Null`) are outside the shape.
const SCALAR = /^(?!(?:Null|NULL)$)[^\s[{'"~]\S*$/;
const scalar = (value) => (value === "null" ? null : value);

function registerEntries(text) {
  const entries = [];
  let entry = null;
  let list = null;
  text.split("\n").forEach((line, i) => {
    const where = `${REGISTER}:${i + 1}`;
    if (/^\s*(#.*)?$/.test(line)) return;
    let m;
    if ((m = line.match(/^- (\w+): (\S+)$/)) && SCALAR.test(m[2])) {
      entry = { [m[1]]: scalar(m[2]) };
      entries.push(entry);
      list = null;
    } else if (entry && (m = line.match(/^ {2}(\w+): (\S+)$/)) && SCALAR.test(m[2])) {
      entry[m[1]] = scalar(m[2]);
      list = null;
    } else if (entry && line === "  allowed_paths: []") {
      entry.allowed_paths = [];
      list = null;
    } else if (entry && line === "  allowed_paths:") {
      list = entry.allowed_paths = [];
    } else if (list && (m = line.match(/^ {4}- (\S+)$/)) && SCALAR.test(m[1])) {
      list.push(m[1]);
    } else {
      throw new Error(`${where}: not in the register's shape: ${JSON.stringify(line)}`);
    }
  });
  return entries;
}

// One message per rename that doctor's map and the register disagree on.
function renameMapDisagreements(map, registerText) {
  const register = Object.fromEntries(
    registerEntries(registerText)
      // A variable removed with no replacement is not a rename doctor can name.
      .filter((e) => e.kind === "variable" && e.replacement !== null)
      .map((e) => [e.old, e.replacement]),
  );
  const problems = [];
  for (const [oldName, newName] of Object.entries(register)) {
    if (!(oldName in map))
      problems.push(`${REGISTER} renames ${oldName}, but RENAMED_VARIABLES does not`);
    else if (map[oldName] !== newName)
      problems.push(
        `${oldName}: ${REGISTER} says ${newName}, RENAMED_VARIABLES says ${map[oldName]}`,
      );
  }
  for (const oldName of Object.keys(map)) {
    if (!(oldName in register))
      problems.push(`RENAMED_VARIABLES renames ${oldName}, but ${REGISTER} does not`);
  }
  return problems;
}

describe("doctor's rename map and the Deprecation register", () => {
  const entry = (kind, oldName, replacement) =>
    [
      `- kind: ${kind}`,
      `  old: ${oldName}`,
      `  replacement: ${replacement}`,
      `  release: 1.0.0-beta.8`,
      `  allowed_paths:`,
      `    - cli/src/checks/secrets-and-variables.mjs`,
      "",
    ].join("\n");

  it("RENAMED_VARIABLES equals the register's variable entries", () => {
    assert.deepEqual(renameMapDisagreements(RENAMED_VARIABLES, readRepo(REGISTER)), []);
  });

  it("reads the register's variable renames: six from #246, then ADR 0022's", () => {
    const entries = registerEntries(readRepo(REGISTER)).filter((e) => e.kind === "variable");
    const vars = entries.filter((e) => e.release === "1.0.0-beta.8");
    assert.equal(vars.length, 6);
    const kit = entries.filter((e) => e.release === "1.0.0-beta.14");
    assert.equal(kit.length, 22);
    for (const e of kit)
      assert.equal(e.replacement, e.old.replace(/^CLAUDE_/, "AGENT_KIT_"), e.old);
    assert.deepEqual(vars[0], {
      kind: "variable",
      old: "CLAUDE_PIPELINE_ENABLED",
      replacement: "CLAUDE_AGENT_FLOW_ENABLED",
      release: "1.0.0-beta.8",
      allowed_paths: [
        "cli/src/checks/secrets-and-variables.mjs",
        "scripts/cli-doctor-contract.int.test.mjs",
      ],
    });
  });

  it("a variable rename in the register but not in doctor's map is reported", () => {
    const text = readRepo(REGISTER) + entry("variable", "CLAUDE_OLD_THING", "CLAUDE_NEW_THING");
    assert.deepEqual(renameMapDisagreements(RENAMED_VARIABLES, text), [
      `${REGISTER} renames CLAUDE_OLD_THING, but RENAMED_VARIABLES does not`,
    ]);
  });

  it("a rename in doctor's map but not in the register is reported", () => {
    const map = { ...RENAMED_VARIABLES, CLAUDE_OLD_THING: "CLAUDE_NEW_THING" };
    assert.deepEqual(renameMapDisagreements(map, readRepo(REGISTER)), [
      `RENAMED_VARIABLES renames CLAUDE_OLD_THING, but ${REGISTER} does not`,
    ]);
  });

  it("a different replacement is reported, and entries of other kinds are not doctor's", () => {
    const map = { ...RENAMED_VARIABLES, CLAUDE_PIPELINE_ENABLED: "CLAUDE_WRONG" };
    const text = readRepo(REGISTER) + entry("label", "agent:old", "agent:new");
    assert.deepEqual(renameMapDisagreements(map, text), [
      `CLAUDE_PIPELINE_ENABLED: ${REGISTER} says CLAUDE_AGENT_FLOW_ENABLED, RENAMED_VARIABLES says CLAUDE_WRONG`,
    ]);
  });

  it("reads a removed entry (replacement: null) and an empty allowed_paths", () => {
    const text = [
      "- kind: variable",
      "  old: CLAUDE_GONE",
      "  replacement: null",
      "  release: 1.0.0-beta.8",
      "  allowed_paths: []",
      "",
    ].join("\n");
    assert.deepEqual(registerEntries(text), [
      {
        kind: "variable",
        old: "CLAUDE_GONE",
        replacement: null,
        release: "1.0.0-beta.8",
        allowed_paths: [],
      },
    ]);
  });

  it("a variable removed with no replacement is not one of doctor's renames", () => {
    const text = readRepo(REGISTER) + entry("variable", "CLAUDE_GONE", "null");
    assert.deepEqual(renameMapDisagreements(RENAMED_VARIABLES, text), []);
    const map = { ...RENAMED_VARIABLES, CLAUDE_GONE: "CLAUDE_NEW_THING" };
    assert.deepEqual(renameMapDisagreements(map, text), [
      `RENAMED_VARIABLES renames CLAUDE_GONE, but ${REGISTER} does not`,
    ]);
  });

  it("a register line outside its shape fails rather than being misread", () => {
    for (const line of [
      "  old: [A, B]",
      "  allowed_paths: [a.md]",
      "  replacement: ~",
      "  replacement: Null",
      '  replacement: "X"',
      "  replacement:",
    ]) {
      assert.throws(
        () => registerEntries(`- kind: variable\n${line}\n`),
        /docs\/deprecations\.yml:2: not in the register's shape/,
        line,
      );
    }
  });
});

describe("Scan recipe", () => {
  const RECIPE = `image: node:22
setup:
  - npm ci
registries:
  - registry.npmjs.org
entry_points:
  - command: node bin/cli.js
    note: The CLI.
fixtures: []
notes: Workflows stay static-only.
`;
  const recipeCheck = (report) => report.results.find((r) => r.id === "scan-recipe");

  it("reports no recipe at the default path as a pass that only a Deep scan needs one", () => {
    const report = runDoctor({
      cwd: makeConsumer("no-recipe"),
      runner: systemRunner,
      ci: true,
      openTag,
    });
    const check = recipeCheck(report);
    assert.equal(check.status, "pass", JSON.stringify(check));
    assert.match(check.summary, /No Scan recipe at \.security\/scan-recipe\.yml/);
    assert.match(check.summary, /only a Deep scan needs one/);
    assert.equal(report.exitCode, 0);
  });

  it("reports a valid recipe at the default path as present", () => {
    const dir = makeConsumer("recipe", { files: { ".security/scan-recipe.yml": RECIPE } });
    const check = recipeCheck(runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag }));
    assert.equal(check.status, "pass", JSON.stringify(check));
    assert.match(check.summary, /\.security\/scan-recipe\.yml is present and valid/);
  });

  it("warns about an invalid recipe, naming each problem, and fails it under --strict", async () => {
    const dir = makeConsumer("bad-recipe", {
      files: { ".security/scan-recipe.yml": `${RECIPE}max_turns: 900\n` },
    });
    const check = recipeCheck(runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag }));
    assert.equal(check.status, "warn", JSON.stringify(check));
    assert.match(check.details.join("\n"), /max_turns: the recipe holds no limits/);
    const out = [];
    const code = await main(["doctor", "--ci", "--strict"], {
      cwd: dir,
      stdout: (s) => out.push(s),
      stderr: (s) => out.push(s),
      runner: systemRunner,
      openTag,
    });
    assert.equal(code, 1);
    assert.match(out.join("\n"), /FAIL {2}Scan recipe/);
  });

  it("warns about a recipe path that is not a regular file", () => {
    const dir = makeConsumer("recipe-dir", { files: { ".security/scan-recipe.yml/x": "y\n" } });
    const check = recipeCheck(runDoctor({ cwd: dir, runner: systemRunner, ci: true, openTag }));
    assert.equal(check.status, "warn", JSON.stringify(check));
    assert.match(check.summary, /not a regular file/);
  });
});

describe("the process allowlist (ADR 0019)", () => {
  it("runs doctor through git and gh only, never a sandbox runtime CLI", async () => {
    const seen = [];
    const spawn = (cmd) => {
      seen.push(cmd);
      return { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: not a repository") };
    };
    const dir = mkdtempSync(join(tmpdir(), "agent-kit-allowlist-"));
    try {
      await main(["doctor"], { cwd: dir, stdout: () => {}, stderr: () => {}, spawn });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    assert.ok(seen.length > 0, "doctor ran a command through the spawn");
    assert.deepEqual(
      seen.filter((c) => c !== "git" && c !== "gh"),
      [],
    );
    const runner = runnerFor("doctor", { spawn });
    for (const cli of [...RUNTIME_CLIS, "op"]) {
      assert.throws(
        () => runner(cli, []),
        new RegExp(`refusing to run ${cli}: doctor may run only git and gh`),
      );
    }
  });
});

describe("the gVisor version check (#435)", () => {
  const runsc = (stdout, status = 0) => {
    const calls = [];
    const hostRunner = (cmd, args) => {
      calls.push([cmd, ...args]);
      return { status, stdout, stderr: "" };
    };
    return { hostRunner, calls };
  };
  const gvisorCheck = (report) => report.results.find((r) => r.id === "gvisor-version");
  const doctor = (name, host, extra = {}) =>
    runDoctor({
      cwd: makeConsumer(name),
      runner: systemRunner,
      ci: true,
      openTag,
      platform: "linux",
      ...host,
      ...extra,
    });

  it("passes a runsc at the minimum and names the release and the minimum", () => {
    const { hostRunner, calls } = runsc("runsc version release-20261102.0\nspec: 1.1.0\n");
    const check = gvisorCheck(doctor("gv-pass", { hostRunner }));
    assert.equal(check.status, "pass", JSON.stringify(check));
    assert.equal(check.summary, "runsc release-20261102.0 (minimum release-20261102)");
    assert.deepEqual(calls, [["runsc", "--version"]]);
  });

  it("passes a newer runsc", () => {
    const { hostRunner } = runsc("runsc version release-20270105.1\n");
    assert.equal(gvisorCheck(doctor("gv-newer", { hostRunner })).status, "pass");
  });

  it("warns about an old runsc, with the apt repository in the details, and exits 0", () => {
    const { hostRunner } = runsc("runsc version 0.0~20240729\n");
    const report = doctor("gv-old", { hostRunner });
    const check = gvisorCheck(report);
    assert.equal(check.status, "warn", JSON.stringify(check));
    assert.match(check.summary, /release-20240729 is older than release-20261102/);
    assert.match(check.details.join("\n"), /gvisor\.dev\/docs\/user_guide\/install/);
    assert.equal(report.exitCode, 0);
  });

  it("warns about a runsc whose version it cannot read", () => {
    const { hostRunner } = runsc("runsc version VERSION_MISSING\n");
    const check = gvisorCheck(doctor("gv-unreadable", { hostRunner }));
    assert.equal(check.status, "warn", JSON.stringify(check));
    assert.match(check.summary, /Could not read the gVisor version/);
  });

  it("fails an old runsc under --strict", async () => {
    const { hostRunner } = runsc("runsc version 0.0~20240729\n");
    const out = [];
    const code = await main(["doctor", "--ci", "--strict"], {
      cwd: makeConsumer("gv-strict"),
      stdout: (s) => out.push(s),
      stderr: (s) => out.push(s),
      runner: systemRunner,
      hostRunner,
      platform: "linux",
      openTag,
    });
    assert.equal(code, 1);
    assert.match(out.join("\n"), /FAIL {2}gVisor \(runsc\) meets the deep-scan minimum.*--strict/);
  });

  it("skips when runsc is not installed, fails to run, or the host is not Linux", () => {
    const missing = runsc("", null);
    assert.equal(
      gvisorCheck(doctor("gv-missing", { hostRunner: missing.hostRunner })).status,
      "skip",
    );
    const failing = runsc("", 1);
    assert.equal(
      gvisorCheck(doctor("gv-fails", { hostRunner: failing.hostRunner })).status,
      "skip",
    );
    const mac = runsc("runsc version 0.0~20240729\n");
    const check = gvisorCheck(
      doctor("gv-mac", { hostRunner: mac.hostRunner }, { platform: "darwin" }),
    );
    assert.equal(check.status, "skip");
    assert.match(check.summary, /Linux only/);
    assert.deepEqual(mac.calls, [], "no probe off Linux");
  });

  it("skips the check, saying so, when the caller gives no host runner", () => {
    const check = gvisorCheck(doctor("gv-none", {}));
    assert.equal(check.status, "skip", JSON.stringify(check));
    assert.equal(check.summary, "not checked by this command");
  });

  it("turns a crash into one failed check", () => {
    const hostRunner = () => {
      throw new Error("boom");
    };
    const check = gvisorCheck(doctor("gv-crash", { hostRunner }));
    assert.equal(check.status, "fail");
    assert.match(check.summary, /Check crashed: boom/);
  });

  it("escapes a control character in the host's output in the report", () => {
    const { hostRunner } = runsc("runsc version \u001b[31mevil\u0007\n");
    const report = doctor("gv-escape", { hostRunner });
    const text = formatReport(report);
    assert.doesNotMatch(text, /[\u001b\u0007]/);
    assert.match(text, /Could not read the gVisor version.*\\u001b/);
  });
});

describe("doctor's host runner (ADR 0019, amended #435)", () => {
  it("holds runsc alone, called only with --version", () => {
    assert.deepEqual([...allowedCommands("doctor-host")], ["runsc"]);
    const seen = [];
    const spawn = (cmd, args) => {
      seen.push([cmd, ...args]);
      return { status: 0, stdout: Buffer.from("x"), stderr: Buffer.from("") };
    };
    const runner = runnerFor("doctor-host", { spawn });
    runner("runsc", ["--version"]);
    assert.deepEqual(seen, [["runsc", "--version"]]);
    for (const args of [[], ["--version", "--debug"], ["do", "--version"], ["--help"]]) {
      assert.throws(() => runner("runsc", args), /doctor-host may run only runsc --version/);
    }
    for (const cli of ["git", "gh", "docker", "sbx", "kata-runtime", "op", "sh"]) {
      assert.throws(() => runner(cli, ["--version"]), /doctor-host may run only runsc/);
    }
    assert.equal(seen.length, 1);
  });

  it("is not on the runner that factory, pr and commit share with doctor", () => {
    assert.deepEqual([...allowedCommands("doctor")], ["git", "gh"]);
    const runner = runnerFor("doctor", { spawn: () => assert.fail("must not spawn") });
    assert.throws(() => runner("runsc", ["--version"]), /refusing to run runsc/);
  });

  it("is built by `doctor` through main, and a git repository is read through git alone", async () => {
    const seen = [];
    const spawn = (cmd, args) => {
      seen.push(cmd);
      if (cmd === "runsc") {
        return {
          status: 0,
          stdout: Buffer.from("runsc version 0.0~20240729\n"),
          stderr: Buffer.from(""),
        };
      }
      return systemRunner(cmd, args);
    };
    const out = [];
    const code = await main(["doctor", "--ci"], {
      cwd: makeConsumer("gv-main"),
      stdout: (s) => out.push(s),
      stderr: (s) => out.push(s),
      spawn,
      platform: "linux",
      openTag,
    });
    assert.equal(code, 0, out.join("\n"));
    assert.ok(seen.includes("runsc"), "doctor probed runsc through its host runner");
    assert.match(out.join("\n"), /WARN {2}gVisor \(runsc\) meets the deep-scan minimum/);
  });
});
