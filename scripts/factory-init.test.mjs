// Contract for `agent-kit init --factory` (ADR 0043, #519): the Factory
// blueprint as local files only, from a fixture tag with real git (no network,
// no GitHub). It checks the files written, the Phase 1 config, the risk rules,
// the CODEOWNERS lines, the ruleset's shape, the Orchestrate engine's smaller
// set, the refusals, and that the Kill switch is only ever printed.

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findKitPins } from "../cli/src/callers.mjs";
import { main } from "../cli/src/cli.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { GUARDED_PATHS } from "../cli/src/factory/gate/guarded.mjs";
import {
  BlueprintError,
  buildRuleset,
  GUARDED_PATTERNS,
  parseCiChecks,
  parseOwners,
  renderConfig,
} from "../cli/src/factory/init/blueprint.mjs";
import { patPermissionsSummary } from "../cli/src/factory/setup/command.mjs";
import { TRUSTED_READS } from "../cli/src/factory/run/pipelines.mjs";
import { parseKitOwnedPaths } from "../cli/src/kit-owned-paths.mjs";
import { openKitTag } from "../cli/src/kit-tag.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const readRepo = (p) => readFileSync(join(repoRoot, p), "utf8");
const TAG = "v1.0.0-beta.30";
// Tags of the same kit: one before it shipped `examples/threat-pack/`, one whose security Caller
// names other paths than the ones the Factory reads.
const NO_PACK_TAG = "v1.0.0-beta.29";
const DRIFT_TAG = "v1.0.0-beta.31";
const PACK = ["security/threat-model.md", "security/findings-ledger.md"];
const STARTERS = Object.fromEntries(
  ["threat-model", "findings-ledger"].map((f) => [
    `security/${f}.md`,
    readRepo(`examples/threat-pack/${f}.md`),
  ]),
);
const OLD_PIN = /@v1\.0\.0-beta\.14/;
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
];
const git = (cwd, ...args) => {
  const r = systemRunner("git", ["-C", cwd, ...GIT_ID, ...args]);
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const writeTree = (dir, files) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
};
const walk = (dir, sub = "") =>
  readdirSync(join(dir, sub), { withFileTypes: true }).flatMap((e) => {
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (rel === ".git") return [];
    return e.isDirectory() ? walk(dir, rel) : [rel];
  });

const factoryExamples = Object.fromEntries(
  readdirSync(join(repoRoot, "examples/factory")).map((f) => [
    `examples/factory/${f}`,
    readRepo(`examples/factory/${f}`),
  ]),
);
const CALLERS = Object.keys(factoryExamples)
  .filter((p) => p.endsWith(".yml"))
  .map((p) => p.replace("examples/factory/", ""));
const KIT_FILES = {
  "kit-owned-paths.txt":
    "# manifest\n.github/agent-runtime/\n.github/agent-pipeline/\n.github/agent-factory/\n.github/security-audit/\n.agents/skills/security-audit/\n.agents/skills/code-review/\n.agents/skills/resolve-merge-conflicts/\n",
  ".github/agent-runtime/hook.mjs": "export const x = 1;\n",
  ".github/agent-factory/sweep.mjs": "// the bundle\n",
  // The files the Orchestrate engine reads from the default branch's remote head.
  ...Object.fromEntries(TRUSTED_READS.map((path) => [path, readRepo(path)])),
};

let tmp;
let kitUrl;
const openTag = (opts) => openKitTag({ ...opts, remoteUrl: kitUrl });
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-factory-init-"));
  const kit = join(tmp, "kit");
  mkdirSync(kit);
  git(kit, "init", "-q");
  writeTree(kit, { "README.md": "kit\n", ...factoryExamples, ...KIT_FILES });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "factory");
  git(kit, "tag", "-a", NO_PACK_TAG, "-m", NO_PACK_TAG);
  writeTree(
    kit,
    Object.fromEntries(
      ["threat-model", "findings-ledger"].map((f) => [
        `examples/threat-pack/${f}.md`,
        readRepo(`examples/threat-pack/${f}.md`),
      ]),
    ),
  );
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "threat pack");
  git(kit, "tag", "-a", TAG, "-m", TAG);
  writeTree(kit, {
    "examples/factory/factory-security.yml": factoryExamples[
      "examples/factory/factory-security.yml"
    ].replaceAll("security/threat-model.md", ".security/threat-model.md"),
  });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "drift");
  git(kit, "tag", "-a", DRIFT_TAG, "-m", DRIFT_TAG);
  kitUrl = pathToFileURL(kit).href;
});
after(() => rmSync(tmp, { recursive: true, force: true }));

let n = 0;
const makeConsumer = (files = {}) => {
  const dir = join(tmp, `consumer-${++n}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "trunk");
  writeTree(dir, { "README.md": "app\n", ...files });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "app");
  return dir;
};
const ASKED = [
  "--factory",
  "--tag",
  TAG,
  "--codeowners",
  "@alice,@acme/leads",
  "--ci-checks",
  "test,lint",
];
const ARGS = [...ASKED, "--yes"];
async function init(dir, args = ARGS, extra = {}) {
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

describe("init --factory on the Workflow engine", () => {
  let dir;
  let res;
  let existing;
  before(async () => {
    dir = makeConsumer();
    existing = walk(dir);
    res = await init(dir);
  });

  it("exits 0 and doctor's file and pin checks pass", () => {
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /PASS {2}uses: pins agree/);
    assert.match(res.text, /PASS {2}Kit-owned paths match the pinned tag/);
  });

  it("writes only local files: the blueprint, the config, the rules, the ruleset and the bundle", () => {
    const added = walk(dir).filter((f) => !existing.includes(f));
    assert.deepEqual(
      added.sort(),
      [
        ...CALLERS.map((c) => `.github/workflows/${c}`),
        ".github/CODEOWNERS",
        ".github/agent-factory/sweep.mjs",
        ...TRUSTED_READS,
        ".github/agent-runtime/hook.mjs",
        ".github/factory/config.json",
        ".github/factory/risk-rules.json",
        ".github/factory/ruleset.json",
        ...PACK,
      ].sort(),
    );
  });

  it("writes the starter Threat pack at the paths the security Caller names, byte for byte", () => {
    const caller = read(dir, ".github/workflows/factory-security.yml");
    for (const path of PACK) {
      assert.ok(caller.includes(`"${path}"`), `${path} is what the Caller names`);
      assert.equal(read(dir, path), STARTERS[path], path);
    }
  });

  it("says to fill in the threat model, and that it is a skeleton", () => {
    assert.match(
      res.text,
      /^Fill in security\/threat-model\.md before the first audit; it is a skeleton\.$/m,
    );
    assert.doesNotMatch(res.text, /Kept the existing Threat pack/);
  });

  it("pins every Caller to the tag", () => {
    for (const c of CALLERS) {
      const text = read(dir, `.github/workflows/${c}`);
      assert.doesNotMatch(text, OLD_PIN);
      // A Caller that calls no reusable has no pin; the QA Caller's call is pinned like the rest.
      assert.ok(
        findKitPins(text).every((p) => p.ref === TAG),
        c,
      );
    }
  });

  it("writes the config with Phase 1's values and no Kill switch", () => {
    const config = JSON.parse(read(dir, ".github/factory/config.json"));
    assert.equal(config.max_running, 3);
    assert.equal(config.max_attempts, 3);
    assert.equal(config.plan_approval, "low");
    assert.deepEqual(config.merge, { mode: "shadow", auto_tiers: ["low"], method: "squash" });
    assert.ok(config.budget.daily_tokens > 0);
    assert.deepEqual(config.budget.notify, ["@alice"]);
    assert.deepEqual(Object.keys(config.limits.build), ["s", "m", "l"]);
    // The QA path rule starts as "every path is an app path": a person reviews every task.
    assert.deepEqual(config.qa, { app_paths: ["**"] });
    assert.ok(!JSON.stringify(config).includes("FACTORY_ENABLED"));
  });

  it("copies the risk rules as the blueprint has them", () => {
    assert.equal(
      read(dir, ".github/factory/risk-rules.json"),
      readRepo("examples/factory/risk-rules.json"),
    );
  });

  it("adds a CODEOWNERS line for each Guarded path", () => {
    const lines = read(dir, ".github/CODEOWNERS").split("\n");
    // A folder glob is its folder in CODEOWNERS form; a file is itself, from the root.
    const patterns = GUARDED_PATHS.map((g) => `/${g.replace(/\*\*$/, "")}`);
    assert.deepEqual([...GUARDED_PATTERNS].sort(), [...patterns].sort());
    for (const p of patterns) assert.ok(lines.includes(`${p} @alice @acme/leads`), p);
  });

  it("writes a ruleset that requires PRs and CI, never a factory/* context, blocks force-push and deletion, and has no bypass", () => {
    const ruleset = JSON.parse(read(dir, ".github/factory/ruleset.json"));
    assert.deepEqual(ruleset.bypass_actors, []);
    assert.equal(ruleset.enforcement, "active");
    assert.deepEqual(ruleset.conditions.ref_name.include, ["~DEFAULT_BRANCH"]);
    const types = ruleset.rules.map((r) => r.type);
    for (const t of ["pull_request", "required_status_checks", "non_fast_forward", "deletion"]) {
      assert.ok(types.includes(t), t);
    }
    const contexts = ruleset.rules
      .find((r) => r.type === "required_status_checks")
      .parameters.required_status_checks.map((c) => c.context);
    assert.deepEqual(contexts, ["test", "lint"]);
    assert.ok(!JSON.stringify(ruleset).includes("factory/"));
  });

  it("prints the setup command, and the Kill switch only as the last printed step", () => {
    assert.match(res.text, /\$ npx @mnaimfaizy\/agent-kit factory setup --engine workflow/);
    const lines = res.text.trimEnd().split("\n");
    const at = lines.findIndex((l) => l.includes("gh variable set AGENT_KIT_FACTORY_ENABLED"));
    assert.ok(at > 0);
    assert.match(lines[at - 1], /^Last, only when you have reviewed/);
  });

  it("is refused on a second run, and --force replaces the files once", async () => {
    const again = await init(dir);
    assert.equal(again.code, 1, again.text);
    assert.match(again.text, /already exist/);
    const forced = await init(dir, [...ARGS, "--force"]);
    assert.equal(forced.code, 0, forced.text);
    const text = read(dir, ".github/CODEOWNERS");
    assert.equal((text.match(/^\/\.github\/factory\//gm) ?? []).length, 1);
  });
});

describe("init --factory and the review-respond Caller", () => {
  const PATH = ".github/workflows/factory-review-respond.yml";

  it("writes the factory-review-respond Caller, pinned to the tag", async () => {
    const dir = makeConsumer();
    const res = await init(dir);
    assert.equal(res.code, 0, res.text);
    const text = read(dir, PATH);
    assert.match(text, /^name: factory-review-respond$/m);
    assert.ok(findKitPins(text).length > 0 && findKitPins(text).every((p) => p.ref === TAG));
  });

  it("never overwrites a Caller the Consumer has: it refuses and leaves the file as it is", async () => {
    const mine = "name: factory-review-respond\n# mine\n";
    const dir = makeConsumer({ [PATH]: mine });
    const res = await init(dir);
    assert.notEqual(res.code, 0, res.text);
    assert.match(res.text, /factory-review-respond\.yml/);
    assert.equal(read(dir, PATH), mine);
  });
});

describe("init --factory and the Threat pack (#804)", () => {
  const mine = { "security/threat-model.md": "# mine\n", "security/findings-ledger.md": "# F-1\n" };

  it("keeps a Threat pack the Consumer has: the run still succeeds, and says so", async () => {
    const dir = makeConsumer(mine);
    const res = await init(dir);
    assert.equal(res.code, 0, res.text);
    for (const [path, text] of Object.entries(mine)) assert.equal(read(dir, path), text, path);
    assert.match(
      res.text,
      /Kept the existing Threat pack file\(s\), which are yours: security\/threat-model\.md, security\/findings-ledger\.md\./,
    );
    assert.doesNotMatch(res.text, /Fill in security/);
    assert.doesNotMatch(res.text, /path\(s\) init --factory would write already exist/);
  });

  it("keeps them even with --force, which replaces everything else", async () => {
    const dir = makeConsumer(mine);
    assert.equal((await init(dir)).code, 0);
    const forced = await init(dir, [...ARGS, "--force"]);
    assert.equal(forced.code, 0, forced.text);
    for (const [path, text] of Object.entries(mine)) assert.equal(read(dir, path), text, path);
    assert.doesNotMatch(forced.text, /overwriting[^\n]*\n(?:\s+[^\n]*\n)*\s+security\//);
  });

  it("writes the one that is missing and keeps the other", async () => {
    const dir = makeConsumer({ "security/findings-ledger.md": "# F-1\n" });
    const res = await init(dir);
    assert.equal(res.code, 0, res.text);
    assert.equal(read(dir, "security/findings-ledger.md"), "# F-1\n");
    assert.equal(read(dir, "security/threat-model.md"), STARTERS["security/threat-model.md"]);
    assert.match(res.text, /which are yours: security\/findings-ledger\.md\./);
    assert.match(res.text, /Fill in security\/threat-model\.md/);
  });

  it("refuses a folder where a Threat pack file belongs, and writes nothing", async () => {
    const dir = makeConsumer({ "security/threat-model.md/x": "" });
    const res = await init(dir);
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /security\/threat-model\.md exists and is not a file/);
    assert.deepEqual(walk(dir).sort(), ["README.md", "security/threat-model.md/x"]);
  });

  it("notes a tag with no examples/threat-pack/ and writes the rest, without refusing", async () => {
    const dir = makeConsumer();
    const res = await init(dir, [
      "--factory",
      ...ARGS.slice(1).map((a) => (a === TAG ? NO_PACK_TAG : a)),
    ]);
    assert.equal(res.code, 0, res.text);
    assert.match(
      res.text,
      new RegExp(`${NO_PACK_TAG} has no examples/threat-pack/, so no Threat pack was written`),
    );
    assert.ok(!walk(dir).some((f) => f.startsWith("security/")));
    assert.doesNotMatch(res.text, /Fill in security/);
  });

  it("refuses a tag whose security Caller names other paths than the Factory reads", async () => {
    const dir = makeConsumer();
    const res = await init(
      dir,
      ARGS.map((a) => (a === TAG ? DRIFT_TAG : a)),
    );
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /names \.security\/threat-model\.md and security\/findings-ledger\.md/);
    assert.deepEqual(walk(dir), ["README.md"]);
  });

  it("does not make security/ a Kit-owned path", () => {
    const owned = parseKitOwnedPaths(readRepo("kit-owned-paths.txt"));
    assert.ok(!owned.some((o) => PACK.some((p) => p.startsWith(o) || o.startsWith("security"))));
  });
});

describe("init --factory keeps what the Consumer has", () => {
  it("adds to an existing CODEOWNERS without changing a line, and not for a path already owned", async () => {
    const dir = makeConsumer({ ".github/CODEOWNERS": "* @bob\n/.github/factory/ @carol\n" });
    const res = await init(dir);
    assert.equal(res.code, 0, res.text);
    const text = read(dir, ".github/CODEOWNERS");
    assert.ok(text.startsWith("* @bob\n/.github/factory/ @carol\n"));
    assert.equal((text.match(/^\/\.github\/factory\//gm) ?? []).length, 1);
    assert.match(text, /^\/\.github\/workflows\/ @alice @acme\/leads$/m);
  });

  it("uses a root CODEOWNERS when that is where it is", async () => {
    const dir = makeConsumer({ CODEOWNERS: "* @bob\n" });
    const res = await init(dir);
    assert.equal(res.code, 0, res.text);
    assert.ok(!existsSync(join(dir, ".github/CODEOWNERS")));
    assert.match(read(dir, "CODEOWNERS"), /\/\.github\/agent-factory\/ @alice/);
  });
});

describe("init --factory on the Orchestrate engine", () => {
  it("writes no Callers, but every file the engine reads from the default branch's remote head", async () => {
    const dir = makeConsumer();
    const res = await init(dir, [...ARGS, "--engine", "orchestrate"]);
    assert.equal(res.code, 0, res.text);
    const files = walk(dir);
    assert.ok(!files.some((f) => f.startsWith(".github/workflows/")));
    // `run/pipelines.mjs` reads these through `readTrusted` (a `git show` at the default
    // branch's fetched head), which throws when one is missing: a freshly adopted Consumer could not plan.
    assert.ok(TRUSTED_READS.includes(".github/agent-factory/planner-header-prompt.md"));
    for (const path of TRUSTED_READS) assert.ok(files.includes(path), `${path} is written`);
    // ... and each is under a Kit-owned path of the real Kit, so the copy above is the Kit's own.
    const owned = parseKitOwnedPaths(readRepo("kit-owned-paths.txt"));
    for (const path of TRUSTED_READS)
      assert.ok(
        owned.some((o) => path.startsWith(o)),
        path,
      );
    for (const f of [
      ".github/factory/config.json",
      ".github/factory/ruleset.json",
      ".github/CODEOWNERS",
    ]) {
      assert.ok(files.includes(f), f);
    }
    assert.match(res.text, /factory setup --engine orchestrate/);
    // The Threat pack too: the engine refuses the security Stage without it (#804).
    for (const path of PACK) assert.equal(read(dir, path), STARTERS[path], path);
  });

  it("writes exactly the Workflow engine's files less the Callers", async () => {
    const wfDir = makeConsumer();
    const wf = await init(wfDir);
    assert.equal(wf.code, 0, wf.text);
    const orc = makeConsumer();
    const res = await init(orc, [...ARGS, "--engine", "orchestrate"]);
    assert.equal(res.code, 0, res.text);
    const written = (dir) => walk(dir).filter((f) => f !== "README.md");
    const shared = (dir) => written(dir).filter((f) => !f.startsWith(".github/workflows/"));
    // The shared blueprint: the config, the risk rules, the ruleset, CODEOWNERS and the Kit's
    // other owned paths. Nothing for the App, an environment or a Caller.
    assert.deepEqual(written(orc).sort(), shared(wfDir).sort());
    assert.deepEqual(
      written(orc)
        .filter((f) => f.startsWith(".github/factory/"))
        .sort(),
      [
        ".github/factory/config.json",
        ".github/factory/risk-rules.json",
        ".github/factory/ruleset.json",
      ],
    );
    assert.ok(!written(orc).some((f) => /app|environment/i.test(f)), written(orc).join(", "));
  });

  it("prints the PAT steps and the host recipe, and no App step", async () => {
    const res = await init(makeConsumer(), [...ARGS, "--engine", "orchestrate"]);
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /fine-grained PAT/);
    assert.ok(res.text.includes(patPermissionsSummary()), res.text);
    assert.match(res.text, /AGENT_KIT_GITHUB_TOKEN/);
    assert.match(res.text, /docs\/factory\/host\.md/);
    assert.doesNotMatch(res.text, /later ticket/);
    assert.doesNotMatch(res.text, /\bApp\b/);
    assert.match(res.text, /AGENT_KIT_FACTORY_ENABLED/);
  });

  it("leaves the Workflow engine's steps as they were: the App, no PAT", async () => {
    const res = await init(makeConsumer());
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /labels, the control issue, the App, the ruleset/);
    assert.doesNotMatch(res.text, /PAT|host\.md/);
  });
});

describe("init --factory --skills-for", () => {
  it("takes the pick the way plain init does, and prints it", async () => {
    const claude = { ".claude/settings.json": "{}\n" };
    const res = await init(makeConsumer(claude), [...ARGS, "--skills-for", "codex"]);
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /Portable skills for: codex \(--skills-for to change\)/);
    const dflt = await init(makeConsumer(claude));
    assert.match(dflt.text, /Portable skills for: claude-code \(--skills-for to change\)/);
  });
});

describe("init --factory refusals", () => {
  it("names every missing answer when there is no terminal", async () => {
    const dir = makeConsumer();
    const res = await init(dir, ["--factory", "--tag", TAG, "--yes"]);
    assert.equal(res.code, 2);
    assert.match(res.text, /--codeowners <@login,\.\.\.> and --ci-checks <name,\.\.\.>/);
    assert.deepEqual(walk(dir), ["README.md"]);
  });

  it("refuses a factory/* CI check, a bad owner, an unknown engine and flow flags", async () => {
    const dir = makeConsumer();
    for (const [extra, pattern] of [
      [["--ci-checks", "factory/review"], /never a factory\/\* context/],
      [["--codeowners", "alice"], /--codeowners takes @login/],
      [["--engine", "cloud"], /--engine takes workflow or orchestrate/],
      [["--flows", "pipeline"], /init --factory does not take --flows/],
      [["--skills-for", "nope"], /--skills-for takes .* got "nope"/],
    ]) {
      const res = await init(dir, [...ARGS, ...extra]);
      assert.equal(res.code, 2, res.text);
      assert.match(res.text, pattern);
    }
    assert.deepEqual(walk(dir), ["README.md"]);
  });

  it("refuses --engine without --factory", async () => {
    const dir = makeConsumer();
    const res = await init(dir, ["--engine", "workflow", "--tag", TAG, "--yes"]);
    assert.equal(res.code, 2);
    assert.match(res.text, /only go with init --factory/);
  });

  it("writes nothing when the Consumer does not confirm", async () => {
    const dir = makeConsumer();
    const res = await init(dir, ASKED, { prompt: async () => "n", confirm: async () => false });
    assert.equal(res.code, 1);
    assert.match(res.text, /Nothing was changed/);
    assert.deepEqual(walk(dir), ["README.md"]);
  });

  it("refuses a CODEOWNERS that is not a file", async () => {
    const dir = makeConsumer({ ".github/CODEOWNERS/x": "" });
    const res = await init(dir);
    assert.notEqual(res.code, 0);
    assert.deepEqual(walk(dir).sort(), [".github/CODEOWNERS/x", "README.md"]);
  });
});

describe("the blueprint helpers", () => {
  it("parses owners and CI checks", () => {
    assert.deepEqual(parseOwners("@a, @b/c").value, ["@a", "@b/c"]);
    assert.ok(parseOwners("a").error);
    assert.deepEqual(parseCiChecks("test, lint ,test").value, ["test", "lint"]);
    assert.ok(parseCiChecks("Factory/qa").error);
    assert.ok(parseCiChecks("a\u0007b").error);
  });
  it("refuses a ruleset with no CI check", () => {
    assert.throws(() => buildRuleset({ ciChecks: [] }));
  });
});

describe("the blueprint's QA path rule", () => {
  const example = readFileSync(join(repoRoot, "examples/factory/factory-config.json"), "utf8");

  it("is in the example config, and the rendered config keeps it", () => {
    assert.deepEqual(JSON.parse(example).qa, { app_paths: ["**"] });
    assert.deepEqual(JSON.parse(renderConfig(example, { notify: [] })).qa, { app_paths: ["**"] });
  });

  it("is refused when the example has none, so a Consumer never starts with every report held by accident", () => {
    const without = JSON.parse(example);
    delete without.qa;
    assert.throws(() => renderConfig(JSON.stringify(without), { notify: [] }), BlueprintError);
    without.qa = { app_paths: "src/**" };
    assert.throws(() => renderConfig(JSON.stringify(without), { notify: [] }), /qa\.app_paths/);
  });
});
