// Contract for `agent-kit init` (cli/): Kit-owned paths copied from the tag,
// a Caller per flow from the tag's examples/ with every placeholder filled
// in, the Threat pack skeleton, .github/dependabot.yml only when there is
// none, refusals before anything is written, and the GitHub-side steps
// printed as commands, for the harness `--harness` names and from the tag's
// cli/harnesses.json (ADR 0030). git runs for real against local fixture repositories
// (no network); no test reaches GitHub.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findKitPins, parseCaller } from "../cli/src/callers.mjs";
import { main } from "../cli/src/cli.mjs";
import { RUNTIME_CLIS, runnerFor, systemRunner } from "../cli/src/exec.mjs";
import { DEPENDABOT_BLOCK, manualSteps, parseAnswer } from "../cli/src/init.mjs";
import { openKitTag } from "../cli/src/kit-tag.mjs";
import { COMMENT_AUDIT_CONFIGS } from "../cli/src/templates.mjs";
import { CONFIG_FILES } from "../skills/comment-audit/config.mjs";
import { symlinkProblem } from "../cli/src/skill-links.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const readRepo = (p) => readFileSync(join(repoRoot, p), "utf8");
const KIT = "mnaimfaizy/agent-kit";
const PRE = "v1.0.0-alpha.10";
const NO_PACK = "v1.0.0-alpha.12";
const TAG = "v1.0.0-alpha.13";
const BROKEN = "v1.0.0-alpha.20";
const NO_RESPONSE = "v1.0.0-alpha.21";
const NO_RESOLVE = "v1.0.0-alpha.19";
// Its Callers read the variables by the names ADR 0022 replaced.
const OLD_NAMES = "v1.0.0-alpha.22";
// Ships cli/harnesses.json; the tags above predate harness choice.
const HARNESSES = "v1.0.0-alpha.23";
// Its cli/harnesses.json would put a second line into the printed steps.
const BAD_HARNESSES = "v1.0.0-alpha.24";
// Its cli/harnesses.json holds Claude Code at tried on the static security audit.
const TRIED_CLAUDE = "v1.0.0-alpha.25";
// This repository's own cli/harnesses.json, then one that runs Codex on plan alone.
const SHIPPED = "v1.0.0-alpha.26";
const CODEX_PLAN = "v1.0.0-alpha.27";
// The kit's own layout from ADR 0049: Portable skills in skills/, mapped by a format-2 manifest.
const MAPPED = "v1.0.0-alpha.28";
// Maps Portable skills into the canonical .agents/skills/ (format 3, ADR 0052).
const CANON = "v1.0.0-alpha.29";
// Off TAG: this repository's implement reusable, on the Launcher.
const ON_LAUNCHER = "v1.0.0-alpha.31";
const IMPLEMENT_REUSABLE = ".github/workflows/agent-implement-reusable.yml";
// Off TAG: ships the comment audit's starter config.
const STARTER = "v1.0.0-alpha.32";
const STARTER_PATH = "skills/comment-audit/starter.config.yml";
const GATE = join(repoRoot, "skills/comment-audit/gate.mjs");
const GIT_ID = [
  "-c",
  "user.name=t",
  "-c",
  "user.email=t@example.com",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "tag.gpgsign=false",
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
  "-c",
  "core.autocrlf=false",
];

function git(cwd, ...args) {
  const r = systemRunner("git", ["-C", cwd, ...GIT_ID, ...args]);
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function writeTree(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

function snapshot(dir) {
  const out = {};
  const walk = (sub) => {
    for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${e.name}` : e.name;
      if (rel === ".git") continue;
      if (e.isDirectory()) walk(rel);
      else out[rel] = e.isFile() ? readFileSync(join(dir, rel)).toString("hex") : "(link)";
    }
  };
  walk("");
  return out;
}

const examples = Object.fromEntries(
  [
    "examples/plan-implement-review-caller.yml",
    "examples/security-audit-caller.yml",
    "examples/review-response-caller.yml",
    "examples/resolve-conflicts-caller.yml",
    ...readdirSync(join(repoRoot, "examples/setup-presets")).map(
      (f) => `examples/setup-presets/${f}`,
    ),
  ].map((p) => [p, readRepo(p)]),
);
/** An example Caller as a tag from before ADR 0022 shipped it. */
const older = (text) =>
  text.replaceAll("vars.AGENT_KIT_", "vars.CLAUDE_").replace(/^ +anthropic_api_key: .*\n/gm, "");
const threatPack = {
  "examples/threat-pack/threat-model.md": readRepo("examples/threat-pack/threat-model.md"),
  "examples/threat-pack/findings-ledger.md": readRepo("examples/threat-pack/findings-ledger.md"),
};
const KIT_FILES = {
  "kit-owned-paths.txt": "# manifest\n.claude/skills/code-review/\n.github/agent-runtime/\n",
  ".claude/skills/code-review/SKILL.md": "# code review\n",
  ".github/agent-runtime/hook.mjs": "export const x = 1;\n",
};

/** One harness's facts, with the Support Level of the Stages named in `levels`. */
const harness = (displayName, secrets, levels = {}) => ({
  displayName,
  secrets: secrets.map(([name, whereToGet]) => ({ name, whereToGet })),
  effortValues: [],
  noEffort: true,
  defaultModel: "a-model",
  supportLevels: Object.fromEntries(
    JSON.parse(readRepo("cli/harnesses.json")).stages.map((stage) => [
      stage,
      { level: stage in levels ? levels[stage] : "documented", run: null },
    ]),
  ),
});
// The kit's own file, plus harnesses it does not ship yet, one per rule.
const HARNESS_FACTS = (() => {
  const facts = JSON.parse(readRepo("cli/harnesses.json"));
  Object.assign(facts.harnesses, {
    codex: harness("Codex CLI", [["openai_api_key", "Create an OpenAI API key."]]),
    gemini: harness("Gemini CLI", [["gemini_api_key", "Create a Gemini API key."]], {
      "security-audit": "tried",
    }),
    cursor: harness("Cursor CLI", [["cursor_api_key", "Create a Cursor API key."]], {
      "security-audit": null,
      "review-response": null,
    }),
  });
  // A tag from before Claude Code's audit was tried: the TRIED_CLAUDE tag raises it.
  facts.harnesses["claude-code"].supportLevels["security-audit"].level = "documented";
  // opencode as a tag that runs it on init's Stages would list it, on an
  // OpenAI model: a secret per provider, of which a run reads one.
  facts.harnesses.opencode.supportLevels = harness("opencode", []).supportLevels;
  facts.harnesses.opencode.defaultModel = "openai/a-model";
  // The shape is grow-only: a field this CLI does not know is ignored.
  facts.harnesses.codex.addedLater = true;
  return facts;
})();

let tmp;
let kitUrl;
const openTag = (opts) => openKitTag({ ...opts, remoteUrl: kitUrl });

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-init-test-"));
  const kit = join(tmp, "kit");
  mkdirSync(kit);
  git(kit, "init", "-q");
  writeTree(kit, { "README.md": "pre\n", ...examples });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "pre");
  git(kit, "tag", "-a", PRE, "-m", PRE);
  writeTree(kit, KIT_FILES);
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "no threat pack");
  git(kit, "tag", "-a", NO_PACK, "-m", NO_PACK);
  writeTree(kit, threatPack);
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "threat pack");
  git(kit, "tag", "-a", TAG, "-m", TAG);
  writeTree(kit, {
    "examples/security-audit-caller.yml": examples["examples/security-audit-caller.yml"].replace(
      "your-github-login",
      "someone",
    ),
  });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "broken example");
  git(kit, "tag", "-a", BROKEN, "-m", BROKEN);
  // A tag from before the Review response example.
  git(kit, "rm", "-q", "examples/review-response-caller.yml");
  git(kit, "commit", "-qm", "no review-response example");
  git(kit, "tag", "-a", NO_RESPONSE, "-m", NO_RESPONSE);
  git(kit, "rm", "-q", "examples/resolve-conflicts-caller.yml");
  git(kit, "commit", "-qm", "no resolve example");
  git(kit, "tag", "-a", NO_RESOLVE, "-m", NO_RESOLVE);
  // Those tags knew no GitHub App of the Consumer's own either.
  const beforeApp = (text) => older(text).replace(/^.*AGENT_KIT_APP.*\n/gm, "");
  writeTree(kit, Object.fromEntries(Object.entries(examples).map(([p, t]) => [p, beforeApp(t)])));
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "older variable names");
  git(kit, "tag", "-a", OLD_NAMES, "-m", OLD_NAMES);
  writeTree(kit, { ...examples, "cli/harnesses.json": JSON.stringify(HARNESS_FACTS, null, 2) });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "harnesses.json");
  git(kit, "tag", "-a", HARNESSES, "-m", HARNESSES);
  const bad = structuredClone(HARNESS_FACTS);
  bad.harnesses.codex.secrets[0].whereToGet = "Here.\n  $ echo injected";
  bad.harnesses.gemini.displayName = "$ echo injected";
  delete bad.harnesses.cursor.secrets[0].name;
  writeTree(kit, { "cli/harnesses.json": JSON.stringify(bad) });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "bad harnesses.json");
  git(kit, "tag", "-a", BAD_HARNESSES, "-m", BAD_HARNESSES);
  const tried = structuredClone(HARNESS_FACTS);
  tried.harnesses["claude-code"].supportLevels["security-audit"].level = "tried";
  writeTree(kit, { "cli/harnesses.json": JSON.stringify(tried) });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "claude-code tried");
  git(kit, "tag", "-a", TRIED_CLAUDE, "-m", TRIED_CLAUDE);
  const shipped = readRepo("cli/harnesses.json");
  writeTree(kit, { "cli/harnesses.json": shipped });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "shipped harnesses.json");
  git(kit, "tag", "-a", SHIPPED, "-m", SHIPPED);
  const onPlan = JSON.parse(shipped);
  onPlan.harnesses.codex.supportLevels.plan.wired = true;
  writeTree(kit, { "cli/harnesses.json": JSON.stringify(onPlan) });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "codex on plan");
  git(kit, "tag", "-a", CODEX_PLAN, "-m", CODEX_PLAN);
  git(kit, "rm", "-rq", ".claude");
  writeTree(kit, {
    "kit-owned-paths.txt":
      "# manifest\nformat-2: update the CLI first\n" +
      "skills/code-review/ -> .claude/skills/code-review/\n.github/agent-runtime/\n",
    "skills/code-review/SKILL.md": "# code review from skills/\n",
  });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "skills/ layout");
  git(kit, "tag", "-a", MAPPED, "-m", MAPPED);
  writeTree(kit, {
    "kit-owned-paths.txt":
      "# manifest\nformat-3: update the CLI first\n" +
      "skills/code-review/ -> .agents/skills/code-review/\n.github/agent-runtime/\n",
  });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "canonical .agents/skills/");
  git(kit, "tag", "-a", CANON, "-m", CANON);
  git(kit, "checkout", "-q", "-b", "implement-reusable", TAG);
  writeTree(kit, { [IMPLEMENT_REUSABLE]: readRepo(IMPLEMENT_REUSABLE) });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "implement on the Launcher");
  git(kit, "tag", "-a", ON_LAUNCHER, "-m", ON_LAUNCHER);
  git(kit, "checkout", "-q", "-b", "comment-audit", TAG);
  writeTree(kit, { [STARTER_PATH]: readRepo(STARTER_PATH) });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "comment audit starter");
  git(kit, "tag", "-a", STARTER, "-m", STARTER);
  kitUrl = pathToFileURL(kit).href;
});
after(() => rmSync(tmp, { recursive: true, force: true }));

let n = 0;
function makeConsumer(files = {}) {
  const dir = join(tmp, `consumer-${++n}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "trunk");
  writeTree(dir, { "README.md": "app\n", ...files });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "app");
  return dir;
}

const FULL_VERIFY = "set -e\nnpm test";
const FULL = [
  "--tag",
  TAG,
  "--flows",
  "pipeline,audit",
  "--actors",
  "alice,bob",
  "--verify",
  FULL_VERIFY,
  "--preset",
  "node",
  "--yes",
];

async function init(dir, args = FULL, extra = {}) {
  const out = [];
  const code = await main(["init", ...args], {
    cwd: dir,
    stdout: (s) => out.push(s),
    stderr: (s) => out.push(s),
    runner: systemRunner,
    openTag,
    ...extra,
  });
  return { code, text: out.join("\n") };
}

const read = (dir, p) => readFileSync(join(dir, p), "utf8");
const CAN_LINK = symlinkProblem({ runner: systemRunner, root: process.cwd() }) === null;

describe("init: both flows from flags", () => {
  let dir;
  let res;
  before(async () => {
    dir = makeConsumer();
    res = await init(dir, [...FULL, "--default-branch", "trunk"]);
  });

  it("exits 0 and doctor's file and pin checks pass", () => {
    assert.equal(res.code, 0, res.text);
    assert.match(
      res.text,
      /PASS {2}uses: pins agree: 4 pins use mnaimfaizy\/agent-kit@v1\.0\.0-alpha\.13/,
    );
    assert.match(res.text, /PASS {2}Kit-owned paths match the pinned tag/);
  });

  it("copies the Kit-owned paths from the tag", () => {
    assert.equal(read(dir, ".claude/skills/code-review/SKILL.md"), "# code review\n");
    assert.equal(read(dir, ".github/agent-runtime/hook.mjs"), "export const x = 1;\n");
  });

  it("writes the pipeline Caller with every placeholder filled in", () => {
    const text = read(dir, ".github/workflows/agent-pipeline.yml");
    assert.match(text, /^name: agent-pipeline$/m);
    assert.doesNotMatch(text, /your-github-login|Provide Consumer verify|"main"/);
    // Three allowlists, plus the commented trusted_spec_authors and
    // response_allowlist_actors examples.
    assert.equal((text.match(/'\["alice","bob"\]'/g) ?? []).length, 5);
    assert.match(text, /# trusted_spec_authors: '\["alice","bob"\]'/);
    assert.match(text, /# response_allowlist_actors: '\["alice","bob"\]'/);
    assert.ok(findKitPins(text).every((p) => p.ref === TAG));
    assert.match(text, /default: "trunk"/);
    assert.match(text, /base_branch: "trunk"/);
    assert.match(text, /\n {8}set -e\n {8}set -e\n {8}npm test\n/);
    assert.match(text, /\n {6}setup_commands: \|\n {8}#!\/usr\/bin\/env bash\n/);
    assert.ok(text.includes(examples["examples/setup-presets/node.sh"].split("\n")[1]));
    assert.equal(parseCaller(text).jobs.length, 3);
  });

  it("writes the preset's sandbox_image and setup_registries beside its setup_commands", () => {
    const text = read(dir, ".github/workflows/agent-pipeline.yml");
    assert.match(
      text,
      /\n {6}sandbox_image: "node:22-bookworm"\n {6}setup_registries: \|\n {8}registry\.npmjs\.org\n {6}setup_commands: \|\n/,
    );
    // Each is an input of its own, not a line of the script.
    assert.doesNotMatch(text, /^ {8}# (sandbox_image|setup_registries):/m);
  });

  it("writes the audit Caller pointing at the Threat pack", () => {
    const text = read(dir, ".github/workflows/security-audit.yml");
    assert.match(text, /^name: security-audit$/m);
    assert.match(text, /allowlist_actors: '\["alice","bob"\]'/);
    assert.match(text, /threat_model_path: "\.security\/threat-model\.md"/);
    assert.ok(findKitPins(text).every((p) => p.ref === TAG));
  });

  it("writes the Threat pack skeleton and dependabot.yml", () => {
    assert.equal(
      read(dir, ".security/threat-model.md"),
      threatPack["examples/threat-pack/threat-model.md"],
    );
    assert.equal(
      read(dir, ".security/findings-ledger.md"),
      threatPack["examples/threat-pack/findings-ledger.md"],
    );
    assert.equal(read(dir, ".github/dependabot.yml"), DEPENDABOT_BLOCK);
  });

  it("prints the GitHub-side steps as commands, and runs none of them", () => {
    for (const line of [
      "$ gh secret set CLAUDE_CODE_OAUTH_TOKEN",
      "$ gh secret set AGENT_KIT_ADVISORIES_TOKEN",
      "$ gh secret set AGENT_KIT_SECURITY_FIX_TOKEN",
      "$ gh label create agent:plan --color 1D76DB --description 'Agent-kit: plan this issue'",
      "$ gh api 'repos/{owner}/{repo}/rulesets'",
      "$ gh variable set AGENT_KIT_AGENT_FLOW_ENABLED --body true",
      "$ gh variable set AGENT_KIT_SECURITY_AUDIT_ENABLED --body true",
    ]) {
      assert.ok(res.text.includes(line), line);
    }
    assert.match(res.text, /blob\/v1\.0\.0-alpha\.13\/docs\/repository-hardening\.md/);
  });

  it("offers the API key as the other claude-code credential", () => {
    assert.match(res.text, /or set ANTHROPIC_API_KEY instead/);
  });

  it("prints the variable names an older tag's Callers read", async () => {
    const args = FULL.map((a) => (a === TAG ? OLD_NAMES : a)).map((a) =>
      a === "pipeline,audit" ? "pipeline,audit,review-response" : a,
    );
    const out = await init(makeConsumer(), args);
    assert.equal(out.code, 0, out.text);
    for (const line of [
      "$ gh variable set CLAUDE_AGENT_FLOW_ENABLED --body true",
      "$ gh variable set CLAUDE_SECURITY_AUDIT_ENABLED --body true",
      "$ gh variable set CLAUDE_REVIEW_RESPONSE_ENABLED --body true",
      "$ gh variable set CLAUDE_REVIEW_RESPONSE_MODE --body auto",
    ]) {
      assert.ok(out.text.includes(line), `${line}\n${out.text}`);
    }
    assert.doesNotMatch(out.text, /variable set AGENT_KIT_|ANTHROPIC_API_KEY/);
  });

  it("commits nothing", () => {
    assert.equal(git(dir, "rev-list", "--count", "HEAD"), "1");
  });
});

describe("init: a tag that maps Portable skills from skills/ (format 2)", () => {
  let dir;
  let res;
  before(async () => {
    dir = makeConsumer();
    res = await init(dir, ["--tag", MAPPED, ...FULL.slice(2)]);
  });

  it("copies each skill from its source into .claude/skills/, and doctor agrees", () => {
    assert.equal(res.code, 0, res.text);
    assert.equal(read(dir, ".claude/skills/code-review/SKILL.md"), "# code review from skills/\n");
    assert.equal(existsSync(join(dir, "skills")), false);
    assert.match(res.text, /PASS {2}Kit-owned paths match the pinned tag/);
  });
});

describe(
  "init: canonical .agents/skills/ and the Claude Code links (format 3)",
  {
    skip: !CAN_LINK && "no symbolic links here",
  },
  () => {
    const entry = (dir, p) => {
      let st;
      try {
        st = lstatSync(join(dir, p));
      } catch {
        return null;
      }
      if (st.isSymbolicLink()) return readlinkSync(join(dir, p)).replace(/\\/g, "/");
      return st.isDirectory() ? "folder" : "file";
    };

    it("--skills-for codex copies each skill once into .agents/skills/ and writes nothing in .claude/", async () => {
      const dir = makeConsumer();
      const res = await init(dir, ["--tag", CANON, ...FULL.slice(2), "--skills-for", "codex"]);
      assert.equal(res.code, 0, res.text);
      assert.equal(
        read(dir, ".agents/skills/code-review/SKILL.md"),
        "# code review from skills/\n",
      );
      assert.equal(entry(dir, ".claude"), null);
      assert.match(res.text, /Portable skills for: codex/);
    });

    it("--skills-for claude-code also links .claude/skills/<name> into .agents/skills/, and doctor agrees", async () => {
      const dir = makeConsumer();
      const res = await init(dir, [
        "--tag",
        CANON,
        ...FULL.slice(2),
        "--skills-for",
        "claude-code",
      ]);
      assert.equal(res.code, 0, res.text);
      assert.equal(entry(dir, ".claude/skills/code-review"), "../../.agents/skills/code-review");
      assert.equal(entry(dir, ".agents/skills/code-review"), "folder");
      assert.match(res.text, /PASS {2}Kit-owned paths match the pinned tag.*1 skill link/);
      assert.match(res.text, /Wrote \d+ file\(s\) and 1 skill link\(s\)\./);
    });

    it("defaults to --harness plus the harnesses whose folder the repository has", async () => {
      const dir = makeConsumer({ ".claude/settings.json": "{}\n" });
      const res = await init(dir, ["--tag", CANON, ...FULL.slice(2)]);
      assert.equal(res.code, 0, res.text);
      assert.match(res.text, /Portable skills for: claude-code \(--skills-for to change\)/);
      assert.equal(entry(dir, ".claude/skills/code-review"), "../../.agents/skills/code-review");
      const bare = makeConsumer();
      const codex = await init(bare, ["--tag", CANON, ...FULL.slice(2), "--harness", "codex"]);
      assert.match(codex.text, /Portable skills for: codex \(/);
      assert.equal(entry(bare, ".claude"), null);
    });

    it("refuses a skill of the Consumer's own at a Kit-owned name in .agents/skills/, unless --force", async () => {
      const dir = makeConsumer({ ".agents/skills/code-review/SKILL.md": "# mine\n" });
      const res = await init(dir, ["--tag", CANON, ...FULL.slice(2), "--skills-for", "codex"]);
      assert.equal(res.code, 1, res.text);
      assert.match(res.text, /\.agents\/skills\/code-review\/ \(Kit-owned path\)/);
      assert.equal(read(dir, ".agents/skills/code-review/SKILL.md"), "# mine\n");
    });

    it("refuses to write the links when git keeps links as plain files, and changes nothing", async () => {
      const dir = makeConsumer();
      git(dir, "config", "core.symlinks", "false");
      const res = await init(dir, [
        "--tag",
        CANON,
        ...FULL.slice(2),
        "--skills-for",
        "claude-code",
      ]);
      assert.equal(res.code, 1, res.text);
      assert.match(res.text, /REFUSED {2}The skill links in \.claude\/skills\/ cannot be written/);
      assert.match(res.text, /Developer Mode/);
      assert.equal(entry(dir, ".agents"), null);
    });
  },
);

describe("init: choices", () => {
  it("fills placeholders from the original text: an actor called main stays main", async () => {
    const dir = makeConsumer();
    const res = await init(dir, [
      "--tag",
      TAG,
      "--flows",
      "pipeline",
      "--actors",
      "main",
      "--verify",
      "make test",
      "--default-branch",
      "develop",
      "--yes",
    ]);
    assert.equal(res.code, 0, res.text);
    const text = read(dir, ".github/workflows/agent-pipeline.yml");
    assert.equal((text.match(/'\["main"\]'/g) ?? []).length, 5);
    assert.match(text, /base_branch: "develop"/);
  });

  it("notes a bot login in the Allowlist", async () => {
    const res = await init(
      makeConsumer(),
      FULL.map((a) => (a === "alice,bob" ? "alice,renovate[bot]" : a)),
    );
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /Allowlist includes renovate\[bot\]/);
  });

  it("--threat-pack-dir moves the Threat pack and both audit Caller inputs", async () => {
    const dir = makeConsumer();
    const res = await init(dir, [
      "--tag",
      TAG,
      "--flows",
      "audit",
      "--actors",
      "alice",
      "--threat-pack-dir",
      "docs/security/",
      "--yes",
    ]);
    assert.equal(res.code, 0, res.text);
    const text = read(dir, ".github/workflows/security-audit.yml");
    assert.match(text, /threat_model_path: "docs\/security\/threat-model\.md"/);
    assert.match(text, /findings_ledger_path: "docs\/security\/findings-ledger\.md"/);
    assert.ok(existsSync(join(dir, "docs/security/findings-ledger.md")));
    assert.equal(existsSync(join(dir, ".security")), false);
    assert.equal(existsSync(join(dir, ".github/workflows/agent-pipeline.yml")), false);
    assert.doesNotMatch(res.text, /gh label create|AGENT_KIT_AGENT_FLOW_ENABLED/);
  });

  describe("dependency files the setup_commands do not install", () => {
    const LOCKS = {
      "package-lock.json": "{}\n",
      "requirements.txt": "\n",
      "frontend/package-lock.json": "{}\n",
      "backend/uv.lock": "\n",
      "backend/not-a-uv.lock": "\n",
    };
    const NAMED = /not installed by setup_commands[^\n]*\n((?: {2}\S[^\n]*\n)+)/;
    const named = (text) =>
      NAMED.exec(text)?.[1]
        .trimEnd()
        .split("\n")
        .map((line) => line.trim());
    const withPreset = (preset, flows = "pipeline") => [
      ...FULL.slice(0, FULL.indexOf("--preset") + 1),
      preset,
      "--flows",
      flows,
      "--yes",
    ];

    it("names each one, in any folder, that the preset skips", async () => {
      const node = await init(makeConsumer(LOCKS), withPreset("node"));
      assert.equal(node.code, 0, node.text);
      assert.deepEqual(named(node.text), [
        "backend/uv.lock",
        "frontend/package-lock.json",
        "requirements.txt",
      ]);
      assert.match(node.text, /setup_commands[^\n]*\.github\/workflows\/agent-pipeline\.yml/);
      const mixed = await init(makeConsumer(LOCKS), withPreset("mixed"));
      assert.deepEqual(named(mixed.text), ["backend/uv.lock", "frontend/package-lock.json"]);
    });

    it("names all of them with no preset", async () => {
      const res = await init(makeConsumer(LOCKS), withPreset("none", "review-response"));
      assert.equal(res.code, 0, res.text);
      assert.equal(named(res.text).length, 4);
      assert.match(res.text, /setup_commands[^\n]*\.github\/workflows\/agent-review-response\.yml/);
    });

    it("says nothing when the preset covers them, or no flow runs setup_commands", async () => {
      const covered = await init(makeConsumer({ "package-lock.json": "{}\n" }), withPreset("node"));
      assert.equal(covered.code, 0, covered.text);
      assert.equal(named(covered.text), undefined);
      const audit = await init(makeConsumer(LOCKS), withPreset("node", "audit"));
      assert.equal(audit.code, 0, audit.text);
      assert.equal(named(audit.text), undefined);
    });

    it("reads committed files only, and prints an odd path on one line", async () => {
      const dir = makeConsumer({ "caf\u00e9/uv.lock": "\n" });
      writeTree(dir, { "scratch/uv.lock": "\n" });
      const res = await init(dir, withPreset("node"));
      assert.deepEqual(named(res.text), ['"caf\\303\\251/uv.lock"']);
    });
  });

  it("--preset none leaves the commented setup_commands block", async () => {
    const dir = makeConsumer();
    const res = await init(dir, [
      "--tag",
      TAG,
      "--flows",
      "pipeline",
      "--actors",
      "alice",
      "--verify",
      "make test",
      "--preset",
      "none",
      "--yes",
    ]);
    assert.equal(res.code, 0, res.text);
    const text = read(dir, ".github/workflows/agent-pipeline.yml");
    assert.match(text, /# setup_commands: \|/);
    assert.match(text, /\n {8}make test\n/);
    assert.equal(existsSync(join(dir, ".security")), false);
  });

  it("leaves an existing dependabot.yml alone and prints the block to merge", async () => {
    for (const name of ["dependabot.yml", "dependabot.yaml"]) {
      const dir = makeConsumer({ [`.github/${name}`]: "version: 2\nupdates: []\n" });
      const res = await init(dir);
      assert.equal(res.code, 0, res.text);
      assert.equal(read(dir, `.github/${name}`), "version: 2\nupdates: []\n");
      assert.match(res.text, /already exists, so init left it alone/);
      assert.match(res.text, /package-ecosystem: github-actions/);
    }
  });

  it("notes a tag with no Threat pack skeleton and writes the rest", async () => {
    const dir = makeConsumer();
    const res = await init(dir, ["--tag", NO_PACK, ...FULL.slice(2)]);
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /has no examples\/threat-pack\//);
    assert.equal(existsSync(join(dir, ".security")), false);
    assert.ok(existsSync(join(dir, ".github/workflows/security-audit.yml")));
  });

  it("asks for what is missing on a terminal, then for confirmation", async () => {
    const dir = makeConsumer();
    const asked = [];
    const answers = [TAG, "pipeline", "carol", "", "npm test", "python", "", "y"];
    const prompt = async (q) => (asked.push(q), answers.shift());
    const res = await init(dir, [], { prompt });
    assert.equal(res.code, 0, res.text);
    assert.equal(asked.length, 8);
    // No origin/HEAD here: main, never the current branch (trunk).
    assert.match(asked[3], /Default branch \[main\]/);
    assert.match(asked[6], /Harness for every Stage \[claude-code\]/);
    assert.match(read(dir, ".github/workflows/agent-pipeline.yml"), /base_branch: "main"/);
    assert.match(
      read(dir, ".github/workflows/agent-pipeline.yml"),
      /sandbox_image: "python:3.12-bookworm"/,
    );
    // ADR 0047: the user site, where the preset installs, crosses to the agent.
    assert.match(
      read(dir, ".github/workflows/agent-pipeline.yml"),
      /\n {6}setup_paths: \|\n {8}\/root\/\.local\/lib\n {6}setup_commands: \|\n/,
    );
    // The preset's header line is taken out of the inlined script.
    assert.doesNotMatch(
      read(dir, ".github/workflows/agent-pipeline.yml"),
      /^ {8}# setup_paths: \/root/m,
    );
  });

  it("takes the default branch from origin's HEAD, and says which it used", async () => {
    const dir = makeConsumer();
    git(dir, "update-ref", "refs/remotes/origin/develop", "HEAD");
    git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
    const res = await init(dir);
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /Default branch in the Callers: develop/);
    assert.match(read(dir, ".github/workflows/agent-pipeline.yml"), /base_branch: "develop"/);
  });

  it("an empty answer to a required question stops with that question", async () => {
    const dir = makeConsumer();
    const before = snapshot(dir);
    const answers = [TAG, ""];
    const asked = [];
    const res = await init(dir, [], { prompt: async (q) => (asked.push(q), answers.shift()) });
    assert.equal(res.code, 2, res.text);
    assert.match(res.text, /Flows to set up .* is required \(--flows/);
    assert.doesNotMatch(res.text, /no terminal/);
    assert.equal(asked.length, 2);
    assert.deepEqual(snapshot(dir), before);
  });

  it("--force lists the uncommitted changes it discards in Kit-owned paths", async () => {
    const dir = makeConsumer({ ".github/agent-runtime/hook.mjs": "old\n" });
    writeFileSync(join(dir, ".github/agent-runtime/hook.mjs"), "local edit\n");
    const res = await init(dir, [...FULL, "--force"]);
    assert.equal(res.code, 0, res.text);
    assert.match(
      res.text,
      /--force: discarding uncommitted changes in 1 file[^\n]*\n {2}M \.github\/agent-runtime\/hook\.mjs/,
    );
  });

  it("a Threat pack folder may be a parent of a Kit-owned path", async () => {
    const dir = makeConsumer();
    const res = await init(dir, [...FULL, "--threat-pack-dir", ".github"]);
    assert.equal(res.code, 0, res.text);
    assert.ok(existsSync(join(dir, ".github/threat-model.md")));
  });

  it("a no at the confirmation writes nothing", async () => {
    const dir = makeConsumer();
    const before = snapshot(dir);
    const res = await init(
      dir,
      FULL.filter((a) => a !== "--yes"),
      { prompt: async () => "n" },
    );
    assert.equal(res.code, 1, res.text);
    assert.deepEqual(snapshot(dir), before);
  });
});

describe("init: refusals change nothing", () => {
  const refused = async (dir, args, pattern) => {
    const before = snapshot(dir);
    const res = await init(dir, args);
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /REFUSED/);
    assert.match(res.text, pattern);
    assert.deepEqual(snapshot(dir), before);
    return res;
  };

  for (const [what, files] of [
    ["a Caller", { ".github/workflows/agent-pipeline.yml": "name: mine\n" }],
    ["a Kit-owned path", { ".github/agent-runtime/hook.mjs": "old\n" }],
  ]) {
    it(`refuses to overwrite ${what} and points to upgrade; --force overwrites`, async () => {
      const dir = makeConsumer(files);
      const res = await refused(
        dir,
        FULL,
        /already exist.*upgrade --tag v1\.0\.0-alpha\.13.*--force/s,
      );
      // A Kit-owned path is named as its folder; the other paths as files.
      const shown = Object.keys(files)[0].replace(/^(\.github\/agent-runtime\/).*/, "$1");
      assert.ok(res.text.includes(`      ${shown} (`), shown);
      const forced = await init(dir, [...FULL, "--force"]);
      assert.equal(forced.code, 0, forced.text);
      assert.notEqual(read(dir, Object.keys(files)[0]), Object.values(files)[0]);
    });
  }

  it("never overwrites an existing Threat pack file, even with --force", async () => {
    const dir = makeConsumer({ ".security/findings-ledger.md": "| mine | open |\n" });
    for (const args of [FULL, [...FULL, "--force"]]) {
      const res = await init(dir, args);
      assert.equal(res.code, 0, res.text);
      assert.equal(read(dir, ".security/findings-ledger.md"), "| mine | open |\n");
      assert.match(res.text, /Kept the existing Threat pack file\(s\)[^\n]*findings-ledger\.md/);
      rmSync(join(dir, ".github"), { recursive: true, force: true });
      rmSync(join(dir, ".claude"), { recursive: true, force: true });
    }
  });

  it("--force lists uncommitted changes in a Caller it overwrites", async () => {
    const dir = makeConsumer({ ".github/workflows/agent-pipeline.yml": "name: mine\n" });
    writeFileSync(join(dir, ".github/workflows/agent-pipeline.yml"), "name: mine, edited\n");
    const res = await init(dir, [...FULL, "--force"]);
    assert.equal(res.code, 0, res.text);
    assert.match(
      res.text,
      /discarding uncommitted changes[^\n]*\n(?: {2}.*\n)* {2}M \.github\/workflows\/agent-pipeline\.yml/,
    );
  });

  it("adds a second flow later without --force: matching Kit-owned paths are left alone", async () => {
    const dir = makeConsumer();
    const first = await init(dir, [
      "--tag",
      TAG,
      "--flows",
      "pipeline",
      "--actors",
      "alice",
      "--verify",
      "make test",
      "--yes",
    ]);
    assert.equal(first.code, 0, first.text);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "pipeline");
    const pipeline = read(dir, ".github/workflows/agent-pipeline.yml");
    const second = await init(dir, [
      "--tag",
      TAG,
      "--flows",
      "audit",
      "--actors",
      "alice",
      "--yes",
    ]);
    assert.equal(second.code, 0, second.text);
    assert.match(second.text, /Left as they are \(they already match v1\.0\.0-alpha\.13\)/);
    assert.ok(existsSync(join(dir, ".github/workflows/security-audit.yml")));
    assert.equal(read(dir, ".github/workflows/agent-pipeline.yml"), pipeline);
    assert.match(second.text, /PASS {2}Kit-owned paths match the pinned tag/);
  });

  it("a Kit-owned path that differs from the tag still needs --force, and the refusal says how to add a flow", async () => {
    const dir = makeConsumer({ ".github/agent-runtime/hook.mjs": "old\n" });
    const res = await init(dir, FULL);
    assert.equal(res.code, 1, res.text);
    assert.match(
      res.text,
      /To add a flow to an existing adoption, run init with only the new flow/,
    );
  });

  it("refuses a tag without kit-owned-paths.txt", async () => {
    await refused(makeConsumer(), ["--tag", PRE, ...FULL.slice(2)], /has no kit-owned-paths\.txt/);
  });

  it("fails loudly when the tag's example does not have the expected placeholders", async () => {
    await refused(
      makeConsumer(),
      ["--tag", BROKEN, ...FULL.slice(2)],
      /security-audit-caller\.yml does not have the placeholders.*your-github-login: expected 1, found 0/,
    );
  });

  it("refuses an unknown preset and names the ones the tag has", async () => {
    const args = FULL.map((a) => (a === "node" ? "ruby" : a));
    await refused(makeConsumer(), args, /no setup preset "ruby"; it has: .*node.*python/);
  });

  it("refuses to write through a linked .github folder", async (t) => {
    const outside = join(tmp, `outside-${n}`);
    mkdirSync(outside);
    const dir = makeConsumer();
    try {
      symlinkSync(outside, join(dir, ".github"), "junction");
    } catch {
      return t.skip("no links");
    }
    await refused(dir, [...FULL, "--force"], /\.github is a symbolic link or junction/);
    assert.deepEqual(readdirSync(outside), []);
  });

  it("refuses a folder where a Caller or Threat pack file goes, even with --force", async () => {
    for (const path of [".github/workflows/agent-pipeline.yml", ".security/findings-ledger.md"]) {
      const dir = makeConsumer({ [`${path}/keep.txt`]: "mine\n" });
      await refused(dir, [...FULL, "--force"], /exists and is not a file/);
    }
  });

  it("refuses a Threat pack folder that would clash with a planned file, before writing", async () => {
    await refused(
      makeConsumer(),
      [...FULL, "--threat-pack-dir", ".github/dependabot.yml"],
      /\.github\/dependabot\.yml would be both a file and a folder/,
    );
  });

  it("compares the Threat pack folder with Kit-owned paths ignoring case", async () => {
    await refused(
      makeConsumer(),
      [...FULL, "--threat-pack-dir", ".GitHub/Agent-Runtime/sec"],
      /overlaps the Kit-owned path/,
    );
  });

  it("refuses a Threat pack folder inside a Kit-owned path", async () => {
    await refused(
      makeConsumer(),
      [...FULL, "--threat-pack-dir", ".github/agent-runtime/sec"],
      /overlaps the Kit-owned path/,
    );
  });
});

describe("init: the review-response flow", () => {
  const ARGS = [
    "--tag",
    TAG,
    "--flows",
    "review-response",
    "--actors",
    "alice",
    "--verify",
    "make test",
    "--preset",
    "node",
    "--yes",
  ];
  let dir;
  let res;
  before(async () => {
    dir = makeConsumer();
    res = await init(dir, ARGS);
  });

  it("writes the Review response Caller with every placeholder filled in", () => {
    assert.equal(res.code, 0, res.text);
    const text = read(dir, ".github/workflows/agent-review-response.yml");
    assert.match(text, /^name: agent-review-response$/m);
    assert.doesNotMatch(text, /your-github-login|Provide Consumer verify/);
    assert.match(text, /allowlist_actors: '\["alice"\]'/);
    assert.ok(findKitPins(text).every((p) => p.ref === TAG));
    assert.equal(findKitPins(text)[0].file, "agent-review-response-reusable.yml");
    assert.match(text, /\n {8}set -e\n {8}make test\n/);
    assert.match(text, /\n {6}setup_commands: \|\n {8}#!\/usr\/bin\/env bash\n/);
    assert.equal(parseCaller(text).jobs.length, 1);
  });

  it("writes the preset's sandbox_image and setup_registries beside its setup_commands", () => {
    const text = read(dir, ".github/workflows/agent-review-response.yml");
    assert.match(
      text,
      /\n {6}sandbox_image: "node:22-bookworm"\n {6}setup_registries: \|\n {8}registry\.npmjs\.org\n {6}setup_commands: \|\n/,
    );
    // Each is an input of its own, not a line of the script.
    assert.doesNotMatch(text, /^ {8}# (sandbox_image|setup_registries):/m);
  });

  it("writes no other flow's Caller and no Threat pack", () => {
    assert.ok(!existsSync(join(dir, ".github/workflows/agent-pipeline.yml")));
    assert.ok(!existsSync(join(dir, ".github/workflows/security-audit.yml")));
    assert.ok(!existsSync(join(dir, ".security")));
  });

  it("prints its label, Kill switch and auto-mode steps, and none of the other flows'", () => {
    for (const line of [
      "$ gh secret set CLAUDE_CODE_OAUTH_TOKEN",
      "$ gh label create agent:address-review --color FBCA04 --description 'Agent-kit: answer the review on this PR'",
      "$ gh variable set AGENT_KIT_REVIEW_RESPONSE_ENABLED --body true",
      "$ gh variable set AGENT_KIT_REVIEW_RESPONSE_MODE --body auto",
    ]) {
      assert.ok(res.text.includes(line), `${line}\n${res.text}`);
    }
    assert.match(res.text, /blob\/v1\.0\.0-alpha\.13\/docs\/review-response\.md#auto-mode/);
    assert.doesNotMatch(
      res.text,
      /agent:plan|AGENT_KIT_AGENT_FLOW_ENABLED|AGENT_KIT_(?:ADVISORIES|SECURITY_FIX)_TOKEN|apps\/claude/,
    );
  });

  it("asks for verify_commands and the preset, as for the pipeline", async () => {
    const asked = [];
    const out = await init(makeConsumer(), ["--tag", TAG, "--flows", "review-response"], {
      prompt: async (q) => {
        asked.push(q);
        return q.startsWith("Allowlist") ? "alice" : q.startsWith("verify") ? "make test" : "";
      },
      confirm: async () => false,
    });
    assert.equal(out.code, 1, out.text);
    assert.ok(
      asked.some((q) => q.startsWith("verify_commands")),
      asked.join("\n"),
    );
    assert.ok(
      asked.some((q) => q.startsWith("setup_commands preset")),
      asked.join("\n"),
    );
    assert.ok(!asked.some((q) => q.startsWith("Folder for the Threat pack")), asked.join("\n"));
  });

  it("with no terminal, names --verify among the missing flags", async () => {
    const out = await init(makeConsumer(), ["--flows", "review-response"]);
    assert.equal(out.code, 2, out.text);
    assert.match(
      out.text,
      /pass --tag <vX> and --actors <login,...> and --verify <commands> and --yes/,
    );
  });

  it("refuses a tag that has no Review response example, and writes nothing", async () => {
    const consumer = makeConsumer();
    const before = snapshot(consumer);
    const out = await init(consumer, ["--tag", NO_RESPONSE, ...ARGS.slice(2)]);
    assert.equal(out.code, 1, out.text);
    assert.match(
      out.text,
      /REFUSED.*v1\.0\.0-alpha\.21 has no examples\/review-response-caller\.yml/s,
    );
    assert.deepEqual(snapshot(consumer), before);
  });

  it("takes every flow at once, each label printed once", () => {
    assert.deepEqual(parseAnswer("flows", "review-response,audit pipeline").value, [
      "pipeline",
      "audit",
      "review-response",
    ]);
    assert.match(
      parseAnswer("flows", "respond").error,
      /pipeline, audit, review-response and\/or resolve/,
    );
    const lines = manualSteps({
      flows: ["pipeline", "review-response"],
      tag: TAG,
      kitRepo: KIT,
      serverUrl: "https://github.com",
    });
    for (const label of ["agent:review", "agent:address-review"]) {
      assert.equal(lines.filter((l) => l.includes(`label create ${label} `)).length, 1, label);
    }
  });
});

describe("init: the resolve flow", () => {
  const ARGS = [
    "--tag",
    TAG,
    "--flows",
    "resolve",
    "--actors",
    "alice",
    "--verify",
    "make test",
    "--preset",
    "node",
    "--yes",
  ];
  let dir;
  let res;
  before(async () => {
    dir = makeConsumer();
    res = await init(dir, ARGS);
  });

  it("writes the resolve Caller with every placeholder filled in", () => {
    assert.equal(res.code, 0, res.text);
    const text = read(dir, ".github/workflows/agent-resolve-conflicts.yml");
    assert.match(text, /^name: agent-resolve-conflicts$/m);
    assert.doesNotMatch(text, /your-github-login|Provide Consumer verify/);
    assert.match(text, /allowlist_actors: '\["alice"\]'/);
    assert.ok(findKitPins(text).every((p) => p.ref === TAG));
    assert.equal(findKitPins(text)[0].file, "agent-resolve-conflicts-reusable.yml");
    assert.match(text, /\n {8}# else here\.\n {8}make test\n {6}# setup_commands installs/);
    assert.match(text, /\n {6}setup_commands: \|\n {8}#!\/usr\/bin\/env bash\n/);
    assert.match(
      text,
      /\n {6}sandbox_image: "node:22-bookworm"\n {6}setup_registries: \|\n {8}registry\.npmjs\.org\n {6}setup_commands: \|\n/,
    );
    assert.equal(parseCaller(text).jobs.length, 1);
  });

  it("writes no other flow's Caller and no Threat pack", () => {
    assert.ok(!existsSync(join(dir, ".github/workflows/agent-pipeline.yml")));
    assert.ok(!existsSync(join(dir, ".github/workflows/agent-review-response.yml")));
    assert.ok(!existsSync(join(dir, ".security")));
  });

  it("prints its label, the GitHub App and the Kill switch, and none of the other flows'", () => {
    for (const line of [
      "$ gh secret set CLAUDE_CODE_OAUTH_TOKEN",
      "$ gh label create agent:resolve-conflicts --color D93F0B --description 'Agent-kit: resolve merge conflicts on this PR'",
      "$ gh variable set AGENT_KIT_APP_ID",
      "$ gh secret set AGENT_KIT_APP_PRIVATE_KEY",
      "$ gh variable set AGENT_KIT_RESOLVE_ENABLED --body true",
    ]) {
      assert.ok(res.text.includes(line), `${line}\n${res.text}`);
    }
    assert.match(res.text, /Required for the resolve flow, your own GitHub App/);
    assert.match(res.text, /blob\/v1\.0\.0-alpha\.13\/docs\/resolve-conflicts\.md/);
    assert.doesNotMatch(
      res.text,
      /agent:plan|agent:address-review|AGENT_KIT_AGENT_FLOW_ENABLED|AGENT_KIT_REVIEW_RESPONSE|Recommended, your own/,
    );
  });

  it("asks for verify_commands and the preset on a terminal", async () => {
    const asked = [];
    const out = await init(makeConsumer(), ["--tag", TAG, "--flows", "resolve"], {
      prompt: async (q) => {
        asked.push(q);
        return q.startsWith("Allowlist") ? "alice" : q.startsWith("verify") ? "make test" : "";
      },
      confirm: async () => false,
    });
    assert.equal(out.code, 1, out.text);
    assert.ok(
      asked.some((q) => q.startsWith("verify_commands")),
      asked.join("\n"),
    );
    assert.ok(
      asked.some((q) => q.startsWith("setup_commands preset")),
      asked.join("\n"),
    );
  });

  it("with --yes and no --verify, names --verify among the missing flags", async () => {
    const out = await init(makeConsumer(), ["--flows", "resolve", "--tag", TAG, "--actors", "a"]);
    assert.equal(out.code, 2, out.text);
    assert.match(out.text, /pass --verify <commands> and --yes/);
  });

  it("refuses a tag that has no resolve example, and writes nothing", async () => {
    const consumer = makeConsumer();
    const before = snapshot(consumer);
    const out = await init(consumer, ["--tag", NO_RESOLVE, ...ARGS.slice(2)]);
    assert.equal(out.code, 1, out.text);
    assert.match(
      out.text,
      /REFUSED.*v1\.0\.0-alpha\.19 has no examples\/resolve-conflicts-caller\.yml/s,
    );
    assert.deepEqual(snapshot(consumer), before);
  });

  it("takes resolve with the other flows, each label printed once", () => {
    assert.deepEqual(parseAnswer("flows", "resolve,audit pipeline").value, [
      "pipeline",
      "audit",
      "resolve",
    ]);
    assert.match(
      parseAnswer("flows", "merge").error,
      /pipeline, audit, review-response and\/or resolve/,
    );
    const lines = manualSteps({
      flows: ["pipeline", "review-response", "resolve"],
      tag: TAG,
      kitRepo: KIT,
      serverUrl: "https://github.com",
      callers:
        readRepo("examples/plan-implement-review-caller.yml") +
        readRepo("examples/resolve-conflicts-caller.yml"),
    });
    for (const label of ["agent:review", "agent:address-review", "agent:resolve-conflicts"]) {
      assert.equal(lines.filter((l) => l.includes(`label create ${label} `)).length, 1, label);
    }
    assert.equal(lines.filter((l) => /^\d+\. Required for the resolve flow/.test(l)).length, 1);
    assert.equal(lines.filter((l) => /^\d+\. Recommended, your own GitHub App/.test(l)).length, 0);
  });
});

describe("init: the resolve App step beside other flows", () => {
  const PIPELINE = readRepo("examples/plan-implement-review-caller.yml");
  const RESPONSE = readRepo("examples/review-response-caller.yml");
  const RESOLVE = readRepo("examples/resolve-conflicts-caller.yml");
  const appStep = (flows, callers) =>
    manualSteps({
      flows,
      tag: TAG,
      kitRepo: KIT,
      serverUrl: "https://github.com",
      callers,
    })
      .filter((l) => /^\d+\. Required for the resolve flow/.test(l))
      .join("\n");

  for (const [flows, callers, named] of [
    [["pipeline", "resolve"], PIPELINE + RESOLVE, "the pipeline Caller"],
    [["review-response", "resolve"], RESPONSE + RESOLVE, "the Review response Caller"],
    [
      ["pipeline", "review-response", "resolve"],
      PIPELINE + RESPONSE + RESOLVE,
      "the pipeline and Review response Callers",
    ],
  ]) {
    it(`with ${flows.join(" and ")} asks for Pull requests access and to uncomment in ${named}`, () => {
      const text = appStep(flows, callers);
      assert.match(text, /Contents and Pull requests: read and write/);
      assert.ok(
        text.includes(`uncomment app_id and app_private_key in ${named} (the resolve Caller`),
        text,
      );
    });
  }

  it("asks for Contents only, and no uncomment, with resolve alone or a tag whose Callers take no App", () => {
    for (const [flows, callers] of [
      [["resolve"], RESOLVE],
      [["pipeline", "resolve"], "on: issues"],
    ]) {
      const text = appStep(flows, callers);
      assert.match(text, /App with Contents: read and write/);
      assert.doesNotMatch(text, /Pull requests|uncomment app_id/);
    }
  });
});

describe("init: the pull request setup step", () => {
  const APP = /apps\/claude|Claude GitHub App/;
  const ALLOW = /\d\. Allow GitHub Actions to create and approve pull requests/;

  it("prints the pull request permission step, and no Claude GitHub App, whatever the tag", async () => {
    for (const args of [["--tag", ON_LAUNCHER, ...FULL.slice(2)], undefined]) {
      const res = await init(makeConsumer(), args);
      assert.equal(res.code, 0, res.text);
      assert.match(res.text, ALLOW);
      assert.match(res.text, /Settings → Actions → General → Workflow permissions/);
      assert.doesNotMatch(res.text, APP);
      // Text only: no command that could also change the default token permission.
      assert.doesNotMatch(res.text, /actions\/permissions\/workflow/);
    }
    const res = await init(makeConsumer(), ["--tag", ON_LAUNCHER, ...FULL.slice(2)]);
    assert.match(res.text, new RegExp(`blob/${ON_LAUNCHER}/docs/plan-implement-review\\.md`));
  });

  it("prints neither for the audit or Review response alone", () => {
    for (const flows of [["audit"], ["review-response"], ["audit", "review-response"]]) {
      const text = manualSteps({
        flows,
        tag: TAG,
        kitRepo: KIT,
        serverUrl: "https://github.com",
      }).join("\n");
      assert.doesNotMatch(text, APP, flows.join());
      assert.doesNotMatch(text, ALLOW, flows.join());
    }
  });
});

describe("init: the harness", () => {
  const ALL = [
    "--tag",
    HARNESSES,
    "--flows",
    "pipeline,audit,review-response",
    "--actors",
    "alice",
    "--verify",
    "make test",
    "--yes",
  ];
  const withHarness = (name, args = ALL) => init(makeConsumer(), [...args, "--harness", name]);
  /** The `$` commands printed that match `pattern`, without their prompt. */
  const matching = (text, pattern) =>
    text
      .split("\n")
      .filter((l) => l.startsWith("  $ "))
      .map((l) => l.slice(4))
      .filter((c) => pattern.test(c));
  const HARNESS_COMMANDS = /_HARNESS/;
  // The model secrets and the audit's: not the optional GitHub App's own step.
  const SECRETS = /^gh secret set(?! AGENT_KIT_APP_)/;
  const CLAUDE = HARNESS_FACTS.harnesses["claude-code"].secrets;
  const has = (text, part) => assert.ok(text.includes(part), `${part}\n${text}`);

  it("by default sets no harness variable and takes the Secrets step from harnesses.json", async () => {
    const res = await init(makeConsumer(), ALL);
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(matching(res.text, HARNESS_COMMANDS), []);
    assert.deepEqual(matching(res.text, SECRETS), [
      "gh secret set CLAUDE_CODE_OAUTH_TOKEN",
      "gh secret set AGENT_KIT_ADVISORIES_TOKEN",
      "gh secret set AGENT_KIT_SECURITY_FIX_TOKEN",
    ]);
    has(res.text, `CLAUDE_CODE_OAUTH_TOKEN: ${CLAUDE[0].whereToGet}`);
    has(res.text, `or set ANTHROPIC_API_KEY instead: ${CLAUDE[1].whereToGet}`);
  });

  it("covers the resolve Stage: another harness's variable and secrets are printed for it", async () => {
    const args = ALL.map((a) => (a === "pipeline,audit,review-response" ? "resolve" : a));
    const res = await withHarness("codex", args);
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(matching(res.text, HARNESS_COMMANDS), [
      "gh variable set AGENT_KIT_HARNESS --body codex",
    ]);
    assert.deepEqual(matching(res.text, SECRETS), ["gh secret set OPENAI_API_KEY"]);
  });

  it("prints AGENT_KIT_HARNESS for another harness, and writes none of it into the Callers", async () => {
    const dir = makeConsumer();
    const res = await init(dir, [...ALL, "--harness", "codex"]);
    assert.equal(res.code, 0, res.text);
    has(res.text, "$ gh variable set AGENT_KIT_HARNESS --body codex");
    const plain = makeConsumer();
    await init(plain, ALL);
    assert.deepEqual(snapshot(dir), snapshot(plain));
  });

  it("pins a security Stage below tried to claude-code with a reason, and adds its secret", async () => {
    const res = await withHarness("codex");
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(matching(res.text, HARNESS_COMMANDS), [
      "gh variable set AGENT_KIT_HARNESS --body codex",
      "gh variable set AGENT_KIT_SECURITY_AUDIT_HARNESS --body claude-code",
    ]);
    // The fixture holds Claude Code at documented there too, and the reason says so.
    assert.match(
      res.text,
      /^ {2}static security audit stays on Claude Code: Codex CLI is at Support Level documented[^\n]*tried[^\n]*Claude Code is documented on it too[^\n]*default harness\.\n {2}\$ gh variable set AGENT_KIT_SECURITY_AUDIT_HARNESS/m,
    );
    // The global reaches Stages init pins nothing for.
    assert.match(
      res.text,
      /AGENT_KIT_HARNESS applies to every Stage of every Caller, the Deep scan and flows you add later included/,
    );
    // Both harnesses a Stage resolves to, the chosen one first.
    assert.deepEqual(matching(res.text, SECRETS), [
      "gh secret set OPENAI_API_KEY",
      "gh secret set CLAUDE_CODE_OAUTH_TOKEN",
      "gh secret set AGENT_KIT_ADVISORIES_TOKEN",
      "gh secret set AGENT_KIT_SECURITY_FIX_TOKEN",
    ]);
    has(res.text, "OPENAI_API_KEY: Create an OpenAI API key.");
    has(res.text, `or set ANTHROPIC_API_KEY instead: ${CLAUDE[1].whereToGet}`);
  });

  it("takes the pin's reason from the tag's cells: a Claude Code at tried is not doubted", async () => {
    const args = ALL.map((a) => (a === HARNESSES ? TRIED_CLAUDE : a));
    const res = await withHarness("codex", args);
    assert.equal(res.code, 0, res.text);
    assert.match(
      res.text,
      /^ {2}static security audit stays on Claude Code: Codex CLI is at Support Level documented on it, and a security Stage needs tried\.\n {2}\$ gh variable set AGENT_KIT_SECURITY_AUDIT_HARNESS/m,
    );
  });

  it("pins no Stage the tag's kit runs on the harness, from the kit's own file", async () => {
    const args = ALL.map((a) => (a === HARNESSES ? SHIPPED : a));
    const res = await withHarness("codex", args);
    assert.equal(res.code, 0, res.text);
    // Codex CLI's static security audit is at tried at this tag, so it is not pinned.
    assert.deepEqual(matching(res.text, HARNESS_COMMANDS), [
      "gh variable set AGENT_KIT_HARNESS --body codex",
    ]);
    // The Review response runs on Codex through the Launcher at this tag.
    assert.doesNotMatch(res.text, /Review response stays on Claude Code/);
    // Every chosen Stage runs on Codex, so Claude Code's secret is not asked for.
    assert.deepEqual(matching(res.text, SECRETS), [
      "gh secret set OPENAI_API_KEY",
      "gh secret set AGENT_KIT_ADVISORIES_TOKEN",
      "gh secret set AGENT_KIT_SECURITY_FIX_TOKEN",
    ]);
  });

  it("runs the loop and the Review response on Antigravity CLI, from the kit's own file", async () => {
    const args = ALL.map((a) => (a === HARNESSES ? SHIPPED : a));
    const res = await withHarness("antigravity", args);
    assert.equal(res.code, 0, res.text);
    // Only the static security audit, below tried on it, stays on Claude Code.
    assert.deepEqual(matching(res.text, HARNESS_COMMANDS), [
      "gh variable set AGENT_KIT_HARNESS --body antigravity",
      "gh variable set AGENT_KIT_SECURITY_AUDIT_HARNESS --body claude-code",
    ]);
    assert.match(
      res.text,
      /static security audit stays on Claude Code: Antigravity CLI is at Support Level documented on it, and a security Stage needs tried/,
    );
    assert.doesNotMatch(res.text, /Review response stays on Claude Code/);
    assert.equal(matching(res.text, SECRETS)[0], "gh secret set GEMINI_API_KEY");
  });

  it("leaves a Stage the tag's kit runs on the harness, and asks for its secret", async () => {
    const args = ALL.map((a) => (a === HARNESSES ? CODEX_PLAN : a));
    const res = await withHarness("codex", args);
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(matching(res.text, /AGENT_KIT_PLAN_HARNESS/), []);
    assert.equal(matching(res.text, HARNESS_COMMANDS).length, 1);
    assert.deepEqual(matching(res.text, SECRETS).slice(0, 3), [
      "gh secret set OPENAI_API_KEY",
      "gh secret set AGENT_KIT_ADVISORIES_TOKEN",
      "gh secret set AGENT_KIT_SECURITY_FIX_TOKEN",
    ]);
  });

  it("pins every Stage with no Support Level", async () => {
    const res = await withHarness("cursor");
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(matching(res.text, HARNESS_COMMANDS), [
      "gh variable set AGENT_KIT_HARNESS --body cursor",
      "gh variable set AGENT_KIT_SECURITY_AUDIT_HARNESS --body claude-code",
      "gh variable set AGENT_KIT_REVIEW_RESPONSE_HARNESS --body claude-code",
    ]);
    assert.match(res.text, /Review response stays on Claude Code: Cursor CLI has no Support Level/);
    assert.deepEqual(matching(res.text, SECRETS).slice(0, 2), [
      "gh secret set CURSOR_API_KEY",
      "gh secret set CLAUDE_CODE_OAUTH_TOKEN",
    ]);
  });

  it("pins nothing when the harness runs every chosen Stage, and asks for its secret alone", async () => {
    const res = await withHarness("gemini");
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(matching(res.text, HARNESS_COMMANDS), [
      "gh variable set AGENT_KIT_HARNESS --body gemini",
    ]);
    assert.deepEqual(matching(res.text, SECRETS), [
      "gh secret set GEMINI_API_KEY",
      "gh secret set AGENT_KIT_ADVISORIES_TOKEN",
      "gh secret set AGENT_KIT_SECURITY_FIX_TOKEN",
    ]);
  });

  it("asks opencode for its default model's provider's secret alone, offering no other", async () => {
    const args = ALL.map((a) => (a === "pipeline,audit,review-response" ? "pipeline" : a));
    const res = await withHarness("opencode", args);
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(matching(res.text, SECRETS), ["gh secret set OPENAI_API_KEY"]);
    assert.doesNotMatch(res.text, /or set [A-Z_]+_API_KEY instead/);
    assert.doesNotMatch(res.text, /(ANTHROPIC|GEMINI)_API_KEY:/);
    has(
      res.text,
      "Its default model is openai/a-model. For another provider's model, set AGENT_KIT_MODEL to it, as provider/model, and set that provider's secret instead.",
    );
  });

  it("pins only the chosen flows' Stages, and asks for no secret of a harness no Stage runs on", async () => {
    const flows = (f) => ALL.map((a) => (a === "pipeline,audit,review-response" ? f : a));
    const pipeline = await withHarness("cursor", flows("pipeline"));
    assert.equal(pipeline.code, 0, pipeline.text);
    assert.deepEqual(matching(pipeline.text, /_HARNESS|^gh secret set(?! AGENT_KIT_APP_)/), [
      "gh variable set AGENT_KIT_HARNESS --body cursor",
      "gh secret set CURSOR_API_KEY",
    ]);
    const audit = await withHarness("codex", flows("audit"));
    assert.equal(audit.code, 0, audit.text);
    assert.deepEqual(matching(audit.text, SECRETS), [
      "gh secret set CLAUDE_CODE_OAUTH_TOKEN",
      "gh secret set AGENT_KIT_ADVISORIES_TOKEN",
      "gh secret set AGENT_KIT_SECURITY_FIX_TOKEN",
    ]);
  });

  it("asks for the harness on a terminal", async () => {
    const args = ALL.filter((a) => a !== "--yes");
    const res = await init(makeConsumer(), args, {
      prompt: async (q) => (q.startsWith("Harness") ? "codex" : q.startsWith("Go") ? "y" : ""),
    });
    assert.equal(res.code, 0, res.text);
    has(res.text, "$ gh variable set AGENT_KIT_HARNESS --body codex");
  });

  it("refuses custom:<name> with a pointer to the docs, and writes nothing", async () => {
    for (const name of ["custom:mine", "custom:"]) {
      const dir = makeConsumer();
      const before = snapshot(dir);
      const res = await init(dir, [...ALL, "--harness", name]);
      assert.equal(res.code, 2, res.text);
      // The ADR is the page that describes the file; this repository has it.
      const [, page] = /Custom harness[^\n]*\/blob\/v[^/\n]+\/(docs\/\S+\.md)/.exec(res.text);
      assert.match(page, /0027-/);
      assert.match(readRepo(page), /Custom harness/);
      assert.deepEqual(snapshot(dir), before);
    }
    assert.match(parseAnswer("harness", "Codex CLI").error, /--harness takes a harness name/);
  });

  it("refuses a harness the tag does not ship, naming the ones it has", async () => {
    for (const name of ["aider", "constructor"]) {
      const dir = makeConsumer();
      const before = snapshot(dir);
      const res = await withHarness(name);
      assert.equal(res.code, 1, res.text);
      has(
        res.text,
        `${HARNESSES} has no harness "${name}"; it has: claude-code, codex, gemini, antigravity, opencode, cursor.`,
      );
      assert.deepEqual(snapshot(dir), before);
    }
  });

  it("accepts only claude-code with a tag that has no harnesses.json", async () => {
    const old = ALL.map((a) => (a === HARNESSES ? TAG : a));
    const dir = makeConsumer();
    const before = snapshot(dir);
    const res = await init(dir, [...old, "--harness", "codex"]);
    assert.equal(res.code, 1, res.text);
    assert.match(
      res.text,
      /REFUSED.*v1\.0\.0-alpha\.13 has no cli\/harnesses\.json.*only claude-code.*v1\.0\.0-beta\.14/s,
    );
    assert.deepEqual(snapshot(dir), before);
    const claude = await init(dir, [...old, "--harness", "claude-code"]);
    assert.equal(claude.code, 0, claude.text);
    assert.deepEqual(matching(claude.text, HARNESS_COMMANDS), []);
  });

  it("refuses a harness whose entry it cannot read or print as it is", async () => {
    const args = ALL.map((a) => (a === HARNESSES ? BAD_HARNESSES : a));
    // A second line, a name that would start a command, and a missing name.
    for (const name of ["codex", "gemini", "cursor"]) {
      const dir = makeConsumer();
      const before = snapshot(dir);
      const res = await init(dir, [...args, "--harness", name]);
      assert.equal(res.code, 1, res.text);
      assert.match(res.text, /REFUSED.*cli\/harnesses\.json at v1\.0\.0-alpha\.24/s);
      assert.doesNotMatch(res.text, /\$ echo injected/);
      assert.deepEqual(snapshot(dir), before);
    }
    // An entry the run does not use does not stop it.
    const claude = await init(makeConsumer(), args);
    assert.equal(claude.code, 0, claude.text);
  });
});

describe("init: the comment audit's starter config", () => {
  const CONFIG = "comment-audit.config.yml";
  const FLAG = "--comment-audit-config";
  const QUESTION = /comment-audit\.config\.yml/;
  const at = (args, tag = STARTER) => args.map((a) => (a === TAG ? tag : a));
  /** Staged code with comments that every rule would flag. */
  const gateAfter = (dir) => {
    writeTree(dir, { "src/a.mjs": "x();\n// ---- previously #1 ----\n" });
    git(dir, "add", "-A");
    return spawnSync(process.execPath, [GATE, "--repo", dir, "--staged"], { encoding: "utf8" });
  };

  /** On a terminal, answering the config question with `yes` and the rest with y. */
  async function onTerminal(dir, yes, args = at(FULL).filter((a) => a !== "--yes")) {
    const asked = [];
    const prompt = async (q) => {
      asked.push(q);
      if (QUESTION.test(q)) return yes;
      return /Go ahead/.test(q) ? "y" : "";
    };
    const res = await init(dir, args, { prompt });
    return { ...res, asked: asked.filter((q) => QUESTION.test(q)) };
  }

  it("looks for a config under the names the skill reads", () => {
    assert.deepEqual(COMMENT_AUDIT_CONFIGS, CONFIG_FILES);
  });

  it("--yes alone writes none, and the gate then passes", async () => {
    const dir = makeConsumer();
    const res = await init(dir, at(FULL));
    assert.equal(res.code, 0, res.text);
    assert.equal(existsSync(join(dir, CONFIG)), false);
    const gate = gateAfter(dir);
    assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  });

  it("--comment-audit-config writes the tag's starter, and the gate still passes", async () => {
    const dir = makeConsumer();
    const res = await init(dir, [...at(FULL), FLAG]);
    assert.equal(res.code, 0, res.text);
    assert.equal(read(dir, CONFIG), readRepo(STARTER_PATH));
    const gate = gateAfter(dir);
    assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  });

  it("asks on a terminal, and writes it on a yes", async () => {
    const dir = makeConsumer();
    const res = await onTerminal(dir, "y");
    assert.equal(res.code, 0, res.text);
    assert.equal(res.asked.length, 1);
    assert.ok(existsSync(join(dir, CONFIG)));
  });

  it("writes none when the answer is not a yes", async () => {
    for (const answer of ["n", ""]) {
      const dir = makeConsumer();
      const res = await onTerminal(dir, answer);
      assert.equal(res.code, 0, res.text);
      assert.equal(res.asked.length, 1);
      assert.equal(existsSync(join(dir, CONFIG)), false);
    }
  });

  it("never overwrites a config, under any of its names, even with --force", async () => {
    for (const name of [CONFIG, "comment-audit.config.yaml", "comment-audit.config.json"]) {
      const dir = makeConsumer({ [name]: "mine\n" });
      const res = await init(dir, [...at(FULL), FLAG, "--force"]);
      assert.equal(res.code, 0, res.text);
      assert.equal(read(dir, name), "mine\n");
      assert.equal(existsSync(join(dir, CONFIG)), name === CONFIG);
      assert.match(res.text, new RegExp(`${name.replaceAll(".", "\\.")} already exists`));
    }
  });

  it("does not ask when there is a config already", async () => {
    const res = await onTerminal(makeConsumer({ [CONFIG]: "mine\n" }), "y");
    assert.equal(res.code, 0, res.text);
    assert.equal(res.asked.length, 0);
  });

  it("says so when the tag has no starter and the flag asks for one", async () => {
    const dir = makeConsumer();
    const res = await init(dir, [...FULL, FLAG]);
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /has no comment audit starter config/);
    assert.equal(existsSync(join(dir, CONFIG)), false);
  });

  it("does not go with --factory", async () => {
    const res = await init(makeConsumer(), ["--factory", "--tag", STARTER, "--yes", FLAG]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.text, /init --factory does not take --comment-audit-config/);
  });
});

describe("init: answers and flags", () => {
  it("with no terminal, names every missing flag and --yes, and writes nothing", async () => {
    const dir = makeConsumer();
    const before = snapshot(dir);
    const res = await init(dir, ["--flows", "pipeline"]);
    assert.equal(res.code, 2, res.text);
    assert.match(
      res.text,
      /pass --tag <vX> and --actors <login,...> and --verify <commands> and --yes/,
    );
    assert.deepEqual(snapshot(dir), before);
  });

  it("--yes on a terminal still asks nothing", async () => {
    const res = await init(makeConsumer(), ["--yes"], {
      prompt: async () => assert.fail("asked a question under --yes"),
    });
    assert.equal(res.code, 2, res.text);
    assert.match(res.text, /--yes asks nothing/);
  });

  it("rejects answers that would not be safe in a Caller", async () => {
    for (const [flag, value] of [
      ["--actors", 'alice","evil'],
      ["--actors", "-alice"],
      ["--flows", "pipeline,nope"],
      ["--default-branch", "../x"],
      ["--default-branch", "-x"],
      ["--verify", "npm test\u0007"],
      ["--preset", "../node"],
      ["--threat-pack-dir", "../out"],
      ["--threat-pack-dir", ".git/x"],
      ["--threat-pack-dir", ".github/workflows"],
      ["--threat-pack-dir", ".GitHub/Workflows/x"],
      ["--verify", "echo ${{ github.event.issue.title }}"],
      ["--tag", "main"],
    ]) {
      const args = [...FULL];
      const i = args.indexOf(flag);
      if (i >= 0) args[i + 1] = value;
      else args.push(flag, value);
      const res = await init(makeConsumer(), args);
      assert.equal(res.code, 2, `${flag} ${value}: ${res.text}`);
    }
  });

  it("parseAnswer accepts bot logins and multi-line verify text", () => {
    assert.deepEqual(parseAnswer("actors", "alice dependabot[bot]").value, [
      "alice",
      "dependabot[bot]",
    ]);
    // \n separates commands only in a prompted answer; a flag keeps it.
    assert.equal(parseAnswer("verify", "a\r\nb\\nc\n", { prompted: true }).value, "a\nb\nc");
    assert.equal(parseAnswer("verify", "printf 'a\\nb'").value, "printf 'a\\nb'");
    assert.equal(parseAnswer("preset", "none").value, null);
    assert.equal(parseAnswer("defaultBranch", "release/v1").value, "release/v1");
  });

  it("manualSteps quotes every argument it prints", () => {
    const lines = manualSteps({
      flows: ["pipeline"],
      tag: TAG,
      kitRepo: KIT,
      serverUrl: "https://github.com",
    });
    assert.ok(lines.some((l) => l.includes("--description 'Agent-kit: review this PR'")));
    assert.ok(!lines.some((l) => /AGENT_KIT_ADVISORIES_TOKEN|SECURITY_FIX|SECURITY_AUDIT/.test(l)));
  });

  it("offers your own GitHub App first, then ci_workflow, where a Caller offers them", () => {
    const steps = (flows, callers) =>
      manualSteps({
        flows,
        tag: TAG,
        kitRepo: KIT,
        serverUrl: "https://github.com",
        callers,
      }).join("\n");
    const offered = readRepo("examples/plan-implement-review-caller.yml");
    const text = steps(["pipeline"], offered);
    assert.match(
      text,
      /(\d+)\. Recommended, your own GitHub App[\s\S]*\n\d+\. Without your own GitHub App: uncomment ci_workflow/,
    );
    assert.match(text, /"Approve workflows to run"/);
    assert.match(text, /Contents and Pull requests: read and write/);
    assert.match(text, /uncomment app_id and app_private_key/);
    assert.match(text, /\$ gh variable set AGENT_KIT_APP_ID\n/);
    assert.match(text, /\$ gh secret set AGENT_KIT_APP_PRIVATE_KEY\n/);
    assert.match(text, /< path\/to\/your-app\.private-key\.pem/);
    assert.match(
      steps(["review-response"], readRepo("examples/review-response-caller.yml")),
      /Recommended, your own GitHub App[\s\S]*Without your own GitHub App: uncomment ci_workflow/,
    );
    // A tag whose Callers do not know it, and a flow that pushes nothing.
    assert.doesNotMatch(steps(["pipeline"], "on: issues"), /AGENT_KIT_APP|ci_workflow/);
    assert.doesNotMatch(steps(["audit"], offered), /AGENT_KIT_APP|ci_workflow/);
  });
});

describe("the process allowlist (ADR 0019)", () => {
  it("runs init through git and gh only, never a sandbox runtime CLI", async () => {
    const seen = [];
    const spawn = (cmd) => {
      seen.push(cmd);
      return { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: not a repository") };
    };
    const dir = mkdtempSync(join(tmpdir(), "agent-kit-allowlist-"));
    try {
      await main(["init", "--tag", "v1.0.0", "--flows", "audit", "--actors", "someone", "--yes"], {
        cwd: dir,
        stdout: () => {},
        stderr: () => {},
        spawn,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    assert.ok(seen.length > 0, "init ran a command through the spawn");
    assert.deepEqual(
      seen.filter((c) => c !== "git" && c !== "gh"),
      [],
    );
    const runner = runnerFor("init", { spawn });
    for (const cli of [...RUNTIME_CLIS, "op"]) {
      assert.throws(
        () => runner(cli, []),
        new RegExp(`refusing to run ${cli}: init may run only git and gh`),
      );
    }
  });
});
