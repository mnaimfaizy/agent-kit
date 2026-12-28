// The steps of the confidential audit's `audit` job from the head's checkout
// on, run as written: real git and jq, and stand-ins for curl and the CLI. The
// Launcher's stand-in ends in each way the Launcher can, and no log, condition
// or failing test may show what the hand-over holds.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { usageForm } from "../cli/src/security/sealed-run.mjs";
import {
  holdsAny,
  kept,
  parseWorkflow,
  runStep,
  runner,
  standIn,
  stepNamed,
} from "./security-confidential-fixtures.mjs";

const WF = parseWorkflow();
const step = (name) => stepNamed(WF, "audit", name);
const LAUNCH = step("Run the sealed security audit (agent-kit stage audit)");
const BIN = fileURLToPath(new URL("../cli/bin/agent-kit.mjs", import.meta.url));
const hex = (bytes) => randomBytes(bytes).toString("hex");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const PACK = {
  THREAT_MODEL_PATH: "security/threat-model.md",
  FINDINGS_LEDGER_PATH: "security/findings-ledger.md",
  AUDIT_PROMPT_PATH: ".github/security-audit/prompt.md",
  SKILL_DIR: ".agents/skills/security-audit",
};

/** A repository in the runner's checkout, with `commit(files)` that gives each commit's id. */
function repository(at) {
  const git = (...args) =>
    execFileSync(
      "git",
      ["-C", at.work, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
      {
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: at.home, GIT_CONFIG_NOSYSTEM: "1" },
      },
    ).trim();
  git("init", "-q", "-b", "trunk");
  const commit = (files) => {
    for (const [path, text] of Object.entries(files)) {
      const file = join(at.work, path);
      if (text === null) rmSync(file, { recursive: true });
      else {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
      }
    }
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "x");
    return git("rev-parse", "HEAD");
  };
  return { git, commit };
}

const TRUSTED_FILES = {
  "CLAUDE.md": "trusted instructions\n",
  "src/app.js": "const a = 1;\n",
  [PACK.THREAT_MODEL_PATH]: "trusted threat model\n",
  [PACK.FINDINGS_LEDGER_PATH]: "trusted ledger\n",
  [PACK.AUDIT_PROMPT_PATH]: "trusted prompt\n",
  [`${PACK.SKILL_DIR}/SKILL.md`]: "trusted skill\n",
  [`${PACK.SKILL_DIR}/report-format.md`]: "trusted format\n",
};

describe("the head and the base", () => {
  const STEP = step("Check the head and the base are there");
  const check = (at, HEAD_SHA, BASE_SHA) => runStep(at, STEP, { HEAD_SHA, BASE_SHA });

  it("pass when the checkout has both and a commit they share", () => {
    const at = runner();
    const { commit } = repository(at);
    const base = commit({ a: "1" });
    const head = commit({ a: "2" });
    for (const [h, b] of [
      [head, base],
      [base, head],
      [head, head],
    ]) {
      const run = check(at, h, b);
      assert.equal(run.code, 0);
      assert.ok(run.log.trim() === "");
    }
  });

  it("stop the job when one is missing, is no commit, or they share nothing", () => {
    const at = runner();
    const { git, commit } = repository(at);
    const base = commit({ a: "1" });
    git("checkout", "-q", "--orphan", "other");
    const apart = commit({ b: "1" });
    const tree = git("rev-parse", "HEAD^{tree}");
    const missing =
      "::error title=Commit missing::The checkout does not have the head and the base.\n";
    for (const [h, b] of [
      [hex(20), base],
      [apart, hex(20)],
      [tree, base],
      [apart, tree],
    ]) {
      const run = check(at, h, b);
      assert.ok(run.code === 1 && run.log === missing);
    }
    const run = check(at, apart, base);
    assert.equal(run.code, 1);
    assert.equal(
      run.log,
      "::error title=No common commit::The head and the base have no common commit.\n",
    );
  });
});

describe("the trusted files and the brief", () => {
  const RESTORE = step("Restore trusted audit runtime from the trusted commit");
  const VALIDATE = step("Validate caller-owned paths exist");
  const BRIEF = step("Build audit brief");

  it("come from the trusted commit, and the code from the head", () => {
    const at = runner();
    const { git, commit } = repository(at);
    const trusted = commit(TRUSTED_FILES);
    commit({
      ".gitattributes": "* text eol=crlf\n",
      "CLAUDE.md": "planted\n",
      "lib/AGENTS.md": "planted\n",
      "src/app.js": "const a = 2;\n",
      [PACK.THREAT_MODEL_PATH]: null,
      [PACK.AUDIT_PROMPT_PATH]: "planted\n",
      [`${PACK.SKILL_DIR}/SKILL.md`]: "planted\n",
    });
    const now = (path) => readFileSync(join(at.work, path), "utf8");
    // As a checkout writes the head's files, by its own attributes.
    git("rm", "-r", "-q", "--cached", ".");
    git("reset", "-q", "--hard");
    assert.equal(now("src/app.js"), "const a = 2;\r\n");
    const run = runStep(at, RESTORE, { ...PACK, TRUSTED_SHA: trusted });
    assert.equal(run.code, 0, run.log);
    for (const [path, text] of Object.entries(TRUSTED_FILES)) {
      assert.equal(now(path), path === "src/app.js" ? "const a = 2;\n" : text, path);
    }
    assert.ok(!existsSync(join(at.work, "lib/AGENTS.md")));
    assert.equal(runStep(at, VALIDATE, PACK).code, 0);

    const { env } = BRIEF;
    const given = { MODE: env.MODE, REPORT_PATH: env.REPORT_PATH, REPO: "o/r", BASE_SHA: trusted };
    const built = runStep(at, BRIEF, { ...PACK, ...given });
    assert.equal(built.code, 0, built.log);
    assert.equal(built.outputs.path, join(at.temp, "security-audit-brief.md"));
    const brief = readFileSync(built.outputs.path, "utf8");
    for (const text of [
      "Mode: pr\n",
      `PR diff base: ${trusted}\n`,
      "+const a = 2;",
      "trusted skill",
      "trusted prompt",
      "trusted threat model",
      "trusted ledger",
      "trusted format",
    ]) {
      assert.ok(brief.includes(text), text);
    }
  });

  it("stop the job without the trusted commit, or without a part of the pack", () => {
    const at = runner();
    const { commit } = repository(at);
    commit(TRUSTED_FILES);
    const run = runStep(at, RESTORE, { ...PACK, TRUSTED_SHA: hex(20) });
    assert.equal(run.code, 1);
    assert.equal(
      run.log,
      "::error title=Trusted commit missing::The checkout does not have the trusted commit.\n",
    );
    for (const path of Object.keys(TRUSTED_FILES).slice(2)) {
      const file = join(at.work, path);
      const text = readFileSync(file);
      rmSync(file);
      assert.notEqual(runStep(at, VALIDATE, PACK).code, 0, path);
      writeFileSync(file, text);
    }
    assert.equal(runStep(at, VALIDATE, PACK).code, 0);
  });
});

describe("the install of age", () => {
  const STEP = step("Install age (pinned, checksum-verified)");

  // The pins are the real release's, so an archive made here needs its own.
  function install({ archivePin = true, binaryPin = true } = {}) {
    const at = runner();
    const made = mkdtempSync(join(at.root, "release-"));
    mkdirSync(join(made, "age"));
    const binary = `#!/bin/sh\necho ${hex(8)}\n`;
    writeFileSync(join(made, "age/age"), binary);
    execFileSync("tar", ["-czf", join(made, "a.tgz"), "-C", made, "age/age"]);
    standIn(
      at,
      "curl",
      `while [ "$#" -gt 1 ]; do [ "$1" = --output ] && cp "${made}/a.tgz" "$2"; shift; done`,
    );
    const pin = (run, name, digest) =>
      run.replace(new RegExp(`(${name}=")[0-9a-f]{64}`), `$1${digest}`);
    let { run } = STEP;
    if (archivePin) run = pin(run, "AGE_ARCHIVE_SHA256", sha256(readFileSync(join(made, "a.tgz"))));
    if (binaryPin) run = pin(run, "AGE_BINARY_SHA256", sha256(binary));
    return { at, binary, run: runStep(at, { ...STEP, run }) };
  }

  it("leaves the checked binary in a folder that only this user can write to", () => {
    const { at, binary, run } = install();
    assert.equal(run.code, 0, run.log);
    const file = join(at.temp, "age/age");
    assert.deepEqual(run.outputs, { file });
    assert.equal(realpathSync(file), join(realpathSync(at.temp), "age/age"));
    assert.equal(readFileSync(file, "utf8"), binary);
    assert.equal(statSync(file).mode & 0o777, 0o755);
    assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
    assert.ok(!existsSync(join(at.temp, "age-download")));
  });

  it("stops for an archive or a binary with another digest", () => {
    for (const pins of [{ archivePin: false }, { binaryPin: false }]) {
      const { at, run } = install(pins);
      assert.notEqual(run.code, 0);
      assert.equal(run.written, "");
      assert.ok(!existsSync(join(at.temp, "age/age")), "nothing is installed");
    }
  });
});

const CREDENTIALS = {
  ANTHROPIC_API_KEY: hex(12),
  CLAUDE_CODE_OAUTH_TOKEN: hex(12),
  OPENAI_API_KEY: hex(12),
  GEMINI_API_KEY: hex(12),
};
const ENV = {
  ...CREDENTIALS,
  BRIEF: "/brief.md",
  AGE: "/age/age",
  TRUSTED_SHA: hex(20),
  HARNESS: "claude-code",
  MODEL: "",
  EFFORT: "",
  LIMIT_FLAGS: "--max-turns 60 --max-tokens 2000000 --scan-minutes 45",
  ISSUE: "4321",
  CLAIM: "-claim-1",
  BASE_SHA: hex(20),
};

const SPLIT = { input: 700, cache_write: 20, cache_read: 3, output: 5 };
const counted = (tokens, ...models) => ({
  tokens,
  models: models.map((model) => ({ model, split: SPLIT })),
});
const handover = (over = {}) => ({
  ciphertext: { size: 5120, sha256: hex(32) },
  expires_at: Date.now() + 259_200_000,
  usage: usageForm(counted(728, "claude-opus-5-5"), "api-key"),
  word: "clean",
  ...over,
});

/** Runs the Launcher's step over a stand-in that writes `text` as the hand-over and exits. */
function launch({ text, exit = 0, env = {} } = {}) {
  const at = runner();
  const file = (name) => join(at.root, name);
  if (text !== undefined) writeFileSync(file("text"), text);
  const kit = standIn(
    at,
    "kit",
    `printf '%s\\n' "$@" > "${file("args")}"; env > "${file("env")}"\n` +
      `while [ "$#" -gt 0 ]; do [ "$1" = --handover ] && out="$2"; shift; done\n` +
      `[ ! -e "${file("text")}" ] || cp "${file("text")}" "$out"\n` +
      `echo "Sealed audit: ended."; exit ${exit}`,
  );
  const run = runStep(at, LAUNCH, { ...ENV, AGENT_KIT: kit, ...env });
  return { at, run, args: () => kept(file("args")), env: () => kept(file("env")) };
}

describe("the Launcher's call", () => {
  it("gives the seven options, the trusted commit, the brief and the limits, and no other", () => {
    const { at, run, args } = launch({ text: JSON.stringify(handover()) });
    assert.equal(run.code, 0);
    const out = join(at.temp, "sealed-audit");
    const whole = [
      "stage",
      "audit",
      "--harness",
      "claude-code",
      "--trusted-ref",
      ENV.TRUSTED_SHA,
      "--brief",
      ENV.BRIEF,
      "--start-token-file",
      join(at.temp, "start-token"),
      `--issue=${ENV.ISSUE}`,
      `--claim=${ENV.CLAIM}`,
      `--base=${ENV.BASE_SHA}`,
      "--age",
      ENV.AGE,
      "--sealed",
      join(out, "transfer.age"),
      "--handover",
      join(out, "handover.json"),
      "--max-turns",
      "60",
      "--max-tokens",
      "2000000",
      "--scan-minutes",
      "45",
    ];
    assert.ok(!holdsAny(args(), Object.values(CREDENTIALS)), "no argument holds a credential");
    assert.deepEqual(args().split("\n").slice(0, -1), whole);
    assert.equal(statSync(out).mode & 0o777, 0o700);
    const more = launch({ text: "", env: { MODEL: "m-1", EFFORT: "high" } });
    assert.deepEqual(more.args().split("\n").slice(-5, -1), ["--model", "m-1", "--effort", "high"]);
  });

  it("leaves set the credential that today's audit leaves set, and only that one", () => {
    const names = Object.keys(CREDENTIALS);
    const left = (HARNESS, over = {}) => {
      const { env } = launch({ env: { HARNESS, ...over } });
      return names.filter((n) => new RegExp(`^${n}=.`, "m").test(env()));
    };
    assert.deepEqual(left("claude-code"), ["CLAUDE_CODE_OAUTH_TOKEN"]);
    assert.deepEqual(left("claude-code", { CLAUDE_CODE_OAUTH_TOKEN: "" }), ["ANTHROPIC_API_KEY"]);
    assert.deepEqual(left("codex"), ["OPENAI_API_KEY"]);
    assert.deepEqual(left("gemini"), ["GEMINI_API_KEY"]);
    assert.deepEqual(left("antigravity"), ["GEMINI_API_KEY"]);
  });

  it("starts nothing without the three limits, and says that nothing ran", () => {
    for (const flags of [
      "",
      "--max-turns 1",
      `${ENV.LIMIT_FLAGS} --proving-run`,
      `${ENV.LIMIT_FLAGS}\n--untracked`,
    ]) {
      const { run, args } = launch({ env: { LIMIT_FLAGS: flags } });
      assert.equal(run.code, 1);
      assert.ok(args() === null, "the CLI was called");
      assert.deepEqual(run.outputs, { phase: "preparing" });
    }
  });

  it("the real CLI knows every option, and refuses before admission without a proof", () => {
    const at = runner();
    const { commit } = repository(at);
    const head = commit(TRUSTED_FILES);
    const brief = join(at.temp, "brief.md");
    writeFileSync(brief, "x\n");
    const kit = standIn(at, "kit", `exec "${process.execPath}" "${BIN}" "$@"`);
    const run = runStep(at, LAUNCH, {
      ...ENV,
      AGENT_KIT: kit,
      BRIEF: brief,
      TRUSTED_SHA: head,
      BASE_SHA: head,
      AGE: join(at.temp, "no-age"),
      ANTHROPIC_API_KEY: "",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
    });
    assert.ok([1, 2, 20].includes(run.code), `exit ${run.code}`);
    assert.equal(run.outputs.phase, "preparing");
    assert.doesNotMatch(run.log, /[Uu]nknown option|takes no|needs --/);
    assert.ok(!holdsAny(run.log, Object.values(CREDENTIALS)));
  });
});

describe("how the Launcher ended", () => {
  it("1, 2 and 20 were before any execution, and 20 is a refusal", () => {
    for (const [exit, outputs] of [
      [1, { phase: "preparing" }],
      [2, { phase: "preparing" }],
      [20, { phase: "preparing", refused: "reporting-eligibility" }],
    ]) {
      const { run } = launch({ exit });
      assert.equal(run.code, exit);
      assert.deepEqual(run.outputs, outputs);
    }
  });

  it("any other code leaves the phase at `launching`, and hands nothing on", () => {
    for (const exit of [3, 19, 21, 127, 130, 137, 143]) {
      // Also when a hand-over lies there: only a run that ended has one that counts.
      const { run } = launch({ exit, text: JSON.stringify(handover()) });
      assert.equal(run.code, exit);
      assert.ok(run.written === "", `exit ${exit}`);
    }
  });
});

describe("the hand-over", () => {
  const usages = {
    "one model": usageForm(counted(728, "claude-opus-5-5"), "subscription"),
    "two models": usageForm(counted(1456, "a", "b"), "api-key"),
    "no split": usageForm({ tokens: 9 }, "api-key"),
    "nothing counted": usageForm(null, "api-key"),
    "no proxy yet": usageForm(undefined, "api-key"),
    "a model with odd letters": usageForm(counted(728, 'm "x"\n=é'), "api-key"),
  };

  it("is handed on whole for each word and each form of the usage, and its values show nowhere", () => {
    const logs = new Set();
    for (const [label, usage] of Object.entries(usages)) {
      for (const [word, sealed] of [
        ["clean", true],
        ["held", true],
        ["incomplete", true],
        ["incomplete", false],
      ]) {
        const given = handover({ usage, word, ...(sealed ? {} : { ciphertext: "none" }) });
        const { run } = launch({ text: `${JSON.stringify(given)}\n` });
        assert.equal(run.code, 0, label);
        const want = {
          stage_code: "0",
          ciphertext_size: sealed ? String(given.ciphertext.size) : "",
          ciphertext_sha256: sealed ? given.ciphertext.sha256 : "",
          expires_at: String(given.expires_at),
          stage_usage: JSON.stringify(usage),
          word,
        };
        assert.deepEqual(Object.keys(run.outputs).sort(), Object.keys(want).sort());
        for (const [name, value] of Object.entries(want)) {
          const got = run.outputs[name];
          const equal = name === "stage_usage" ? same(JSON.parse(got), usage) : got === value;
          assert.ok(equal, `${label}: ${name}`);
        }
        logs.add(run.log);
      }
    }
    assert.equal(logs.size, 1, "every ending logs the same");
    assert.ok([...logs][0] === "Sealed audit: ended.\n", "the Launcher's own line alone");
  });

  const same = (a, b) => {
    try {
      assert.deepEqual(a, b);
      return true;
    } catch {
      return false;
    }
  };

  it("with one part broken gives none of it, and says so in one fixed line", () => {
    const good = handover();
    const usage = (over) => ({ ...good, usage: { ...good.usage, ...over } });
    const split = (over) => usage({ split: { ...good.usage.split, ...over } });
    const sealed = (over) => ({ ...good, ciphertext: { ...good.ciphertext, ...over } });
    const { word: _word, ...wordless } = good;
    const broken = [
      undefined,
      "",
      "null",
      "[]",
      "{",
      '"clean"',
      `${JSON.stringify(good)}${JSON.stringify(good)}`,
      wordless,
      { ...good, more: 1 },
      { ...good, word: "Clean" },
      { ...good, word: "clean\nword=held" },
      { ...good, word: null },
      { ...good, word: ["clean"] },
      { ...good, expires_at: 0 },
      { ...good, expires_at: -1 },
      { ...good, expires_at: 1.5 },
      { ...good, expires_at: `${good.expires_at}` },
      { ...good, ciphertext: null },
      { ...good, ciphertext: "None" },
      { ...good, ciphertext: "none" },
      { ...good, ciphertext: "none", word: "held" },
      sealed({ size: 0 }),
      sealed({ size: "5" }),
      sealed({ size: 1.5 }),
      sealed({ sha256: hex(31) }),
      sealed({ sha256: `${hex(32)}\n` }),
      sealed({ sha256: hex(32).replace(/^../, "AB") }),
      sealed({ more: 1 }),
      { ...good, usage: null },
      usage({ more: 1 }),
      usage({ stopped: "turns" }),
      usage({ credential: "other" }),
      usage({ tokens: "7" }),
      usage({ tokens: -1 }),
      usage({ model: 5 }),
      usage({ split: null }),
      split({ input: "7" }),
      split({ input: 0.5 }),
      split({ more: 1 }),
    ];
    for (const [i, value] of broken.entries()) {
      const text = value === undefined || typeof value === "string" ? value : JSON.stringify(value);
      const { run } = launch({ text });
      const label = `form ${i + 1}`;
      assert.equal(run.code, 1, label);
      // The run ended, so its code stands, and with no hand-over it still counts as an execution.
      assert.ok(run.written === "stage_code=0\n", label);
      assert.ok(
        run.log ===
          "Sealed audit: ended.\n::error title=No hand-over::The audit left no hand-over that can be read.\n",
        label,
      );
    }
  });

  it("is read from this run's own folder", () => {
    const at = runner();
    mkdirSync(join(at.temp, "sealed-audit"));
    writeFileSync(join(at.temp, "sealed-audit/handover.json"), JSON.stringify(handover()));
    symlinkSync("/nowhere", join(at.temp, "sealed-audit/transfer.age"));
    const run = runStep(at, LAUNCH, { ...ENV, AGENT_KIT: standIn(at, "kit", "exit 0") });
    assert.equal(run.code, 1);
    assert.ok(run.written === "stage_code=0\n", "an older hand-over is not read");
  });
});

describe("the phase", () => {
  it("is what the last of the three steps set", () => {
    for (const [name, phase] of [
      ["preparing", "preparing"],
      ["launching", "launching"],
    ]) {
      const run = runStep(runner(), step(`Mark the audit as ${name}`));
      assert.equal(run.code, 0);
      assert.deepEqual(run.outputs, { phase });
    }
  });

  it("is `preparing` when debug logging stops the job", () => {
    const at = runner();
    const run = runStep(at, step("Mark the audit as preparing"), { RUNNER_DEBUG: "1" });
    assert.equal(run.code, 1);
    assert.deepEqual(run.outputs, { phase: "preparing" });
    assert.match(run.log, /^::error title=Debug logging is on::[^\n]*\n$/);
    assert.equal(runStep(at, step("Mark the audit as preparing"), { RUNNER_DEBUG: "0" }).code, 0);
  });
});
