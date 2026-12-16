// Contract for a Custom harness (ADRs 0027 and 0028): the data-only file's
// schema, its load from the trusted commit and never the checkout, the launch
// plan built from it, and its attested Support Levels. git runs for real
// against local fixture repositories.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { textFor } from "../cli/src/deep-scan/harness-text.mjs";
import { stageSupport } from "../cli/src/deep-scan/preflight.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { adapterFor } from "../cli/src/harness/adapters.mjs";
import { codex } from "../cli/src/harness/codex.mjs";
import fixtureHarness from "../cli/src/harness-live/fixture-harness.mjs";
import { parseCustomHarness } from "../cli/src/harness/custom.mjs";
import { harnessFacts } from "../cli/src/harness/facts.mjs";
import {
  layerDockerfile,
  layerNeedsNetwork,
  sandboxNpmInstall,
} from "../cli/src/harness/install-layer.mjs";
import { loadHarness, resolveHarness } from "../cli/src/harness/resolve.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = (name) => readFileSync(join(root, "scripts/fixtures/custom-harness", name), "utf8");
const VALID = fixture("valid.json");
const changed = (edit) => {
  const file = JSON.parse(VALID);
  edit(file);
  return JSON.stringify(file);
};

describe("the Custom harness file", () => {
  it("ships its schema beside harnesses.json, in the npm package", () => {
    const pkg = JSON.parse(readFileSync(join(root, "cli/package.json"), "utf8"));
    assert.ok(pkg.files.includes("custom-harness.schema.json"));
    assert.ok(pkg.files.includes("harnesses.json"));
  });

  it("accepts the example", () => {
    assert.equal(parseCustomHarness(VALID).problems, undefined);
  });

  for (const [name, cause] of [
    ["unknown-key.json", /^the file: unknown key "commands"$/],
    ["host-list.json", /^hosts: a Custom harness names no hosts/],
    ["version-range.json", /^version: must be an exact version/],
    ["unknown-slot.json", /^launch\.argv\[1\]: .*only slots are \{model\}/],
  ]) {
    it(`refuses ${name} with a named cause`, () => {
      const { problems } = parseCustomHarness(fixture(name));
      assert.equal(problems.length, 1, problems.join("\n"));
      assert.match(problems[0], cause);
    });
  }

  for (const [what, edit, cause] of [
    ["no profile", (f) => delete f.profile, /the profile key is missing/],
    ["a profile of its own", (f) => (f.profile = "mistral"), /^profile: must name a model proxy/],
    ["a version tag", (f) => (f.version = "latest"), /^version: /],
    ["a package URL", (f) => (f.package = "https://x.test/a.tgz"), /^package: /],
    ["an unknown launch slot", (f) => (f.launch.shell = "x"), /launch: unknown key "shell"/],
    ["a slot in a file", (f) => (f.launch.files[0].text = "{token}"), /^launch\.files\[0\]\.text/],
    ["a slot in a variable", (f) => (f.launch.env.X = "{workspace}"), /^launch\.env\.X: /],
    ["a GitHub variable", (f) => (f.launch.env.GH_TOKEN = "x"), /^launch\.env\.GH_TOKEN: /],
    ["the credential variable", (f) => (f.launch.env.OPENAI_API_KEY = "x"), /OPENAI_API_KEY/],
    ["a file outside its folder", (f) => (f.launch.files[0].path = "/etc/x"), /files\[0\]\.path/],
    ["a file climbing out", (f) => (f.launch.files[0].path = "/agent-kit/custom/../x"), /path/],
    ["a config path climbing out", (f) => f.checkout_config.push("../x"), /^checkout_config\[1\]/],
    ["the repository's .git", (f) => f.checkout_config.push(".git/config"), /^checkout_config/],
    ["a brief it never takes", (f) => (f.launch.stdin = null), /never takes the brief/],
    [
      "a level with no run",
      (f) => (f.support_levels["deep-scan"] = { level: "tried" }),
      /support_levels\.deep-scan: the run key is missing/,
    ],
    [
      "a level an attestation cannot give",
      (f) => (f.support_levels["deep-scan"].level = "documented"),
      /must be tried or verified/,
    ],
    ["a Stage the kit has none of", (f) => (f.support_levels.triage = {}), /unknown key "triage"/],
  ]) {
    it(`refuses ${what}`, () => {
      const { problems } = parseCustomHarness(changed(edit));
      assert.match((problems ?? []).join("\n"), cause);
    });
  }

  it("refuses text that is not JSON", () => {
    assert.match(parseCustomHarness("{").problems[0], /not JSON/);
  });

  it("refuses a schema keyword it cannot check", () => {
    assert.throws(() => parseCustomHarness(VALID, { schema: { format: "x" } }), /format/);
  });
});

const GIT_ID = [
  ["user.name", "t"],
  ["user.email", "t@example.com"],
  ["commit.gpgsign", "false"],
  ["core.autocrlf", "false"],
].flatMap(([k, v]) => ["-c", `${k}=${v}`]);

/** A fixture repository on `main`, with `files` committed. */
function repository(files) {
  const dir = mkdtempSync(join(tmpdir(), "agent-kit-custom-"));
  const git = (...args) => {
    const r = systemRunner("git", ["-C", dir, ...GIT_ID, ...args]);
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  };
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  git("init", "-q", "--initial-branch=main");
  for (const [path, text] of Object.entries(files)) write(path, text);
  git("add", "-A");
  git("commit", "-qm", "trusted");
  return { dir, git, write, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("custom:<name> loaded from the trusted commit", () => {
  let repo;
  before(() => {
    repo = repository({
      ".agent-kit/harnesses/mine.json": VALID,
      ".agent-kit/harnesses/bad.json": fixture("version-range.json"),
    });
    repo.git("checkout", "-qb", "change");
    // The checkout under review rewrites the file, and adds files of its own.
    const evil = changed((f) => (f.package = "evil"));
    repo.write(".agent-kit/harnesses/mine.json", evil);
    repo.write(".agent-kit/harnesses/theirs.json", VALID);
    repo.git("add", "-A");
    repo.git("commit", "-qm", "change");
    repo.write(".agent-kit/harnesses/untracked.json", VALID);
  });
  after(() => repo.remove());

  const load = (harness, extra = {}) =>
    loadHarness({ harness, runner: systemRunner, cwd: repo.dir, ...extra });

  it("resolves a custom name on a Stage the Launcher runs", () => {
    for (const stage of ["deep-scan", "security-audit"]) {
      assert.deepEqual(resolveHarness({ stage, flag: "custom:mine" }), {
        harness: "custom:mine",
        from: "--harness",
      });
    }
  });

  it("builds the launch plan from the default branch's file, not the checkout's", () => {
    assert.equal(load("custom:mine").text, VALID);
    const plan = adapterFor("custom:mine")({
      proxyUrl: "http://proxy:1",
      briefPath: "/agent-kit/in/brief.md",
      callerKey: "key-1",
    });
    assert.deepEqual(plan.identity, {
      name: "custom:mine",
      displayName: "My Codex",
      version: "0.172.0",
      major: 0,
    });
    assert.deepEqual(plan.installLayer, { npm: "@openai/codex@0.172.0", env: [], run: [] });
    assert.deepEqual(plan.modelRoute, { profile: "openai" });
    assert.deepEqual(plan.credentials.accepted["api-key"], {
      secret: "openai_api_key",
      env: "OPENAI_API_KEY",
      placeholder: "key-1",
    });
    // No effort: its group is left out whole.
    assert.deepEqual(plan.launch.argv, [
      "codex",
      "exec",
      "--skip-git-repo-check",
      "--dangerously-bypass-approvals-and-sandbox",
      "--model",
      "gpt-6.2-sol",
      "-",
    ]);
    assert.deepEqual(plan.launch.stdin, { file: "/agent-kit/in/brief.md" });
    assert.match(plan.launch.files[0].text, /base_url = "http:\/\/proxy:1\/v1"/);
    assert.deepEqual(plan.launch.env, [
      "OPENAI_API_KEY=key-1",
      "CODEX_HOME=/agent-kit/custom",
      "AGENT_KIT_MODEL_PROXY_URL=http://proxy:1",
    ]);
    assert.equal(plan.launch.removeCheckoutConfig, true);
    assert.deepEqual(plan.checkoutConfig, [".codex"]);
    assert.deepEqual(plan.instructionFiles, ["AGENTS.md"]);
    assert.deepEqual(plan.stops, { turnCap: null });
  });

  it("passes the model and effort through verbatim", () => {
    load("custom:mine");
    const { launch } = adapterFor("custom:mine")({ model: "m-1", effort: "high" });
    assert.ok(launch.argv.includes("m-1"));
    assert.ok(launch.argv.includes('model_reasoning_effort="high"'));
  });

  it("gives it facts and text as a built-in harness has", () => {
    load("custom:mine");
    const facts = harnessFacts("custom:mine");
    assert.equal(facts.displayName, "My Codex");
    assert.deepEqual(facts.effortValues, ["low", "high"]);
    assert.equal(facts.noEffort, false);
    assert.equal(facts.secrets[0].name, "openai_api_key");
    assert.match(textFor("custom:mine").needsKey, /OpenAI API key/);
  });

  it("reads the file at the trusted ref when one is named", () => {
    assert.equal(load("custom:theirs", { trustedRef: "change" }).text, VALID);
  });

  for (const name of ["theirs", "untracked", "absent"]) {
    it(`refuses custom:${name}, which the trusted commit lacks`, () => {
      const { refused } = load(`custom:${name}`);
      assert.match(
        refused.join("\n"),
        new RegExp(`\\.agent-kit/harnesses/${name}\\.json is not in main`),
      );
    });
  }

  it("refuses a file that does not match the schema, naming why", () => {
    const { refused } = load("custom:bad");
    assert.match(refused.join("\n"), /version: must be an exact version/);
  });

  it("advises only the flags the caller takes for a missing default branch", () => {
    const said = (flags) =>
      load("custom:mine", { defaultBranch: "trunk", flags }).refused[0].split(": ").at(-1);
    assert.equal(said([]), "create or fetch it.");
    assert.equal(said(["--trusted-ref"]), "create or fetch it, or pass --trusted-ref.");
    assert.equal(
      said(["--default-branch", "--trusted-ref"]),
      "create or fetch it, or pass --default-branch or --trusted-ref.",
    );
  });

  it("refuses a default branch or trusted ref this checkout does not have", () => {
    assert.match(load("custom:mine", { defaultBranch: "trunk" }).refused[0], /trunk/);
    assert.match(load("custom:mine", { trustedRef: "nope" }).refused[0], /nope/);
  });

  it("leaves a built-in harness alone", () => {
    assert.deepEqual(load("codex"), {});
  });
});

describe("a Custom harness's attested Support Levels", () => {
  let repo;
  before(() => {
    repo = repository({ ".agent-kit/harnesses/attested.json": VALID });
    loadHarness({ harness: "custom:attested", runner: systemRunner, cwd: repo.dir });
  });
  after(() => repo.remove());

  it("runs a security Stage attested tried, and says custom, attested", () => {
    const found = stageSupport({ harness: "custom:attested", stage: "deep-scan" });
    assert.equal(found.refused, undefined);
    assert.equal(found.warning, undefined);
    assert.equal(
      found.line,
      "Harness: custom:attested (custom, attested); Support Level: tried; Proving run: no",
    );
    assert.equal(
      found.summary,
      "Harness: `custom:attested` (custom, attested) · Support Level: `tried` · Proving run: no",
    );
  });

  it("refuses a security Stage with no attestation, saying how to get one", () => {
    const found = stageSupport({ harness: "custom:attested", stage: "security-audit" });
    assert.match(found.refused, /documented, below tried/);
    assert.match(found.refused, /--proving-run.*support_levels/);
    assert.match(found.line, /\(custom, no attestation\); Support Level: documented/);
  });

  it("runs it as a Proving run", () => {
    const found = stageSupport({
      harness: "custom:attested",
      stage: "security-audit",
      provingRun: true,
    });
    assert.equal(found.refused, undefined);
    assert.match(found.warning, /documented/);
  });
});

describe("the live suite's fixture Custom harness", () => {
  it("takes the Codex adapter's pin and config, and passes the file's checks", () => {
    const plan = codex({ proxyUrl: "{proxy_url}" });
    assert.equal(fixtureHarness.version, plan.identity.version);
    assert.equal(fixtureHarness.launch.files[0].text, plan.launch.files[0].text);
    assert.deepEqual(parseCustomHarness(JSON.stringify(fixtureHarness)).problems ?? [], []);
  });
});

describe("a Custom harness's install layer", () => {
  const npm = { npm: "@openai/codex@0.172.0", env: [], run: [] };

  it("prepares the kit's base, pinned by digest, and installs nothing from npm in the build", () => {
    const text = layerDockerfile(undefined, npm);
    assert.match(text, /^FROM node:24-trixie-slim@sha256:[0-9a-f]{64}\n/);
    assert.match(text, /apt-get install .*git/);
    assert.doesNotMatch(text, /npm install/);
    assert.match(text, /ENV PATH="\/opt\/agent-kit\/custom\/bin:\$\{PATH\}"/);
    assert.equal(layerNeedsNetwork(undefined, npm), true);
  });

  it("installs the exact version inside the sandbox, from the npm registry alone", () => {
    assert.match(
      sandboxNpmInstall(npm),
      /npm install --global --prefix \/opt\/agent-kit\/custom --no-audit --no-fund --registry=https:\/\/registry\.npmjs\.org\/ '@openai\/codex@0\.172\.0'/,
    );
  });

  it("installs it on a recipe's image, which must have npm", () => {
    const text = layerDockerfile("python:3", npm);
    assert.match(text, /^FROM python:3\n/);
    assert.match(text, /command -v npm/);
    assert.doesNotMatch(text, /apt-get/);
    assert.doesNotMatch(text, /npm install/);
    assert.equal(layerNeedsNetwork("python:3", npm), false);
  });
});
