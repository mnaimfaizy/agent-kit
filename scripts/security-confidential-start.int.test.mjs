// The input check of the confidential audit's `start` job, run as written: what
// it hands on, what it refuses, and that no refusal repeats a value. The lists
// it holds are compared with the harness facts and the Factory's own limits.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";

import { DEFAULT_STAGE_LIMITS, limitFlags } from "../cli/src/factory/limits/limits.mjs";
import {
  holdsAny,
  parseWorkflow,
  readFile,
  runStep,
  runner,
  stepNamed,
} from "./security-confidential-fixtures.mjs";

const STEP = stepNamed(parseWorkflow(), "start", "Check the inputs");
const { harnesses: HARNESSES } = JSON.parse(readFile("cli/harnesses.json"));
const AT = runner();
const hex = (bytes) => randomBytes(bytes).toString("hex");
const flags = (minutes) => `--max-turns 60 --max-tokens 2000000 --scan-minutes ${minutes}`;

const GOOD = {
  ISSUE: "4321",
  CLAIM: `c.${hex(6)}_a:b+c-d`,
  HEAD_SHA: hex(20),
  BASE_SHA: hex(20),
  HARNESS: "claude-code",
  MODEL: "",
  EFFORT: "",
  EFFORT_INHERITED: "false",
  MODEL_INHERITED: "false",
  FACTORY_FLAGS: flags(45),
  THREAT_MODEL_PATH: "security/threat-model.md",
  FINDINGS_LEDGER_PATH: "./security/findings-ledger.md",
  AUDIT_PROMPT_PATH: ".github/security-audit/prompt.md",
  SKILL_DIR: ".agents/skills/security-audit",
  REPORTING_APP_CLIENT_ID: "Iv1.example",
  DESTINATION_OWNER: "example-owner",
  DESTINATION_NAME: "example.repo_1",
  RUNNER_DIAGNOSTICS: "",
};
const check = (env = {}) => runStep(AT, STEP, { ...GOOD, ...env });

function assertRefused(run, input, value) {
  assert.equal(run.code, 1);
  assert.ok(run.written === "", "it hands nothing on");
  const line = `::error title=Invalid input::The ${input} input does not have its form.\n`;
  assert.ok(run.log === line, "it prints its one fixed line");
  if (value.trim().length > 3) assert.ok(!holdsAny(run.log, [value.trim()]), "with no value");
}

describe("the inputs that have their form", () => {
  it("are handed on as they are", () => {
    const run = check();
    assert.equal(run.code, 0);
    assert.ok(run.log.trim() === "", "it says nothing");
    assert.deepEqual(run.outputs, {
      issue: GOOD.ISSUE,
      claim: GOOD.CLAIM,
      head: GOOD.HEAD_SHA,
      base: GOOD.BASE_SHA,
      harness: "claude-code",
      model: "",
      effort: "",
      limit_flags: GOOD.FACTORY_FLAGS,
      threat_model_path: GOOD.THREAT_MODEL_PATH,
      findings_ledger_path: GOOD.FINDINGS_LEDGER_PATH,
      audit_prompt_path: GOOD.AUDIT_PROMPT_PATH,
      skill_dir: GOOD.SKILL_DIR,
      reporting_app_client_id: GOOD.REPORTING_APP_CLIENT_ID,
      destination_owner: GOOD.DESTINATION_OWNER,
      destination_name: GOOD.DESTINATION_NAME,
    });
  });

  it("are not read under debug logging", () => {
    for (const env of [{}, { ISSUE: "no number" }]) {
      const run = check({ ...env, RUNNER_DEBUG: "1" });
      assert.ok(run.code === 1 && run.written === "", "it hands nothing on");
      assert.ok(/^::error title=Debug logging is on::[^\n]*\n$/.test(run.log), "its one line");
    }
    assert.equal(check({ RUNNER_DEBUG: "" }).code, 0);
  });

  it("are not read under the runner's diagnostic logging", () => {
    for (const RUNNER_DIAGNOSTICS of ["true", "True", "1", "no", " "]) {
      for (const env of [{}, { ISSUE: "no number" }]) {
        const run = check({ ...env, RUNNER_DIAGNOSTICS });
        assert.ok(run.code === 1 && run.written === "", "it hands nothing on");
        assert.match(run.log, /^::error title=Diagnostic logging is on::[^\n]*\n$/);
      }
    }
    for (const RUNNER_DIAGNOSTICS of ["", "false", "False", "FALSE"]) {
      assert.equal(check({ RUNNER_DIAGNOSTICS }).code, 0);
    }
  });

  it("an empty harness is claude-code", () => {
    assert.equal(check({ HARNESS: "" }).outputs.harness, "claude-code");
  });

  it("the Factory's default limits of the security Stage pass", () => {
    const given = limitFlags(DEFAULT_STAGE_LIMITS.security).join(" ");
    const run = check({ FACTORY_FLAGS: given });
    assert.equal(run.code, 0, "a longer default needs a longer time limit of the audit job");
    assert.equal(run.outputs.limit_flags, given);
  });
});

describe("an input without its form is refused, and its value is not repeated", () => {
  const commits = ["", "main", hex(19), `${hex(20)}0`, hex(20).toUpperCase().replace(/^./, "A")];
  const paths = [
    "",
    "/etc/passwd",
    "../up.md",
    "a/../b.md",
    "a..b",
    ".",
    "./",
    "./.",
    "a/./b",
    "a//b",
    "-n",
    "./-n",
    "with space.md",
    "a\nb",
    "a;b",
    "$(id)",
    "a/-b",
    "é.md",
  ];
  const names = ["", ".", "..", "a/b", "a b", "a\nb", "é"];
  const cases = {
    issue: ["ISSUE", ["", "0", "012", "-1", "1.5", "#12", "12a", "１２"]],
    claim: ["CLAIM", ["", "a b", "a/b", "a=b", "$(id)", "é"]],
    head: ["HEAD_SHA", commits],
    base: ["BASE_SHA", commits],
    harness: ["HARNESS", ["custom:mine", "custom:", "Codex", "codex ", "other", "*"]],
    model: ["MODEL", ["-model", "a b", "a;b", "a$b", "é", "--effort"]],
    effort: ["EFFORT", ["High", "high low", "--model", "x-high", "h1"]],
    factory_flags: [
      "FACTORY_FLAGS",
      [
        "",
        flags(46),
        flags(99),
        flags(100),
        flags("045"),
        flags("05"),
        flags(0),
        flags(""),
        flags(-5),
        `${flags(45)} `,
        ` ${flags(45)}`,
        `${flags(45)} --proving-run`,
        "--scan-minutes 45",
        "--max-tokens 1 --max-turns 1 --scan-minutes 45",
      ],
    ],
    threat_model_path: ["THREAT_MODEL_PATH", paths],
    findings_ledger_path: ["FINDINGS_LEDGER_PATH", paths],
    audit_prompt_path: ["AUDIT_PROMPT_PATH", paths],
    skill_dir: ["SKILL_DIR", paths],
    reporting_app_client_id: ["REPORTING_APP_CLIENT_ID", ["", "a b", "a\nb", "a/b", "é"]],
    destination_owner: ["DESTINATION_OWNER", names],
    destination_name: ["DESTINATION_NAME", names],
  };
  for (const [input, [name, values]] of Object.entries(cases)) {
    it(input, () => {
      // A second line would be an output of its own.
      for (const value of [...values, `${GOOD[name]}\n`, `${GOOD[name]}\nharness=codex`]) {
        assertRefused(check({ [name]: value }), input, value === `${GOOD[name]}\n` ? "" : value);
      }
    });
  }

  it("covers every input", () => {
    const { inputs } = parseWorkflow().on.workflow_call;
    assert.deepEqual(Object.keys(cases).sort(), Object.keys(inputs).sort());
  });
});

describe("the harness, its models and its efforts", () => {
  const ids = Object.keys(HARNESSES);

  it("takes each harness of cli/harnesses.json, and no other id its script names", () => {
    for (const id of ids) assert.equal(check({ HARNESS: id }).outputs.harness, id, id);
    const named = [...STEP.run.matchAll(/^ *([a-z -]+(?: \| [a-z-]+)*)\) efforts=/gm)];
    assert.deepEqual(named.flatMap(([, list]) => list.trim().split(" | ")).sort(), [...ids].sort());
  });

  it("keeps an inherited effort exactly where the harness has it", () => {
    const all = [
      ...new Set(Object.values(HARNESSES).flatMap((h) => h.effortValues)),
      "other",
      "Bad one",
    ];
    for (const id of ids) {
      for (const effort of all) {
        const run = check({ HARNESS: id, EFFORT: effort, EFFORT_INHERITED: "true" });
        const fits = HARNESSES[id].effortValues.includes(effort);
        assert.equal(run.code, 0);
        const label = `${id}, effort ${all.indexOf(effort) + 1}`;
        assert.ok(run.outputs.effort === (fits ? effort : ""), label);
        assert.equal(run.log.includes("::notice title=Effort dropped::"), !fits);
        if (!fits)
          assert.ok(!holdsAny(run.log, [`${id} `, "other", "Bad", "ultra"]), "a fixed notice");
      }
    }
  });

  it("leaves an effort of the Stage's own to the Launcher", () => {
    for (const id of ids) {
      const run = check({ HARNESS: id, EFFORT: "ultra" });
      assert.deepEqual([run.code, run.outputs.effort, run.log.trim()], [0, "ultra", ""], id);
    }
  });

  it("refuses another provider's model, drops an inherited one, and passes any other", () => {
    const list = /^ *(codex:claude\*[\s\S]*?antigravity:auto)\)$/m.exec(STEP.run)[1];
    const pairs = list.split("|").map((p) => p.replace(/[\s\\]/g, "").split(":"));
    assert.ok(pairs.length > 30);
    for (const [i, [id, pattern]] of pairs.entries()) {
      const label = `pair ${i + 1}`;
      const model = pattern.replace("[0-9]", "3").replace("*", "-x");
      const own = check({ HARNESS: id, MODEL: model });
      assert.ok(own.code === 1 && own.written === "", label);
      assert.ok(
        own.log.startsWith("::error title=Invalid model input::") && !holdsAny(own.log, [model]),
      );
      const inherited = check({ HARNESS: id, MODEL: model, MODEL_INHERITED: "true" });
      assert.ok(inherited.code === 0 && inherited.outputs.model === "", label);
      assert.ok(inherited.log.startsWith("::notice title=Model dropped::"));
      assert.ok(!holdsAny(inherited.log, [model]), "a fixed notice");
    }
    for (const id of ids) {
      const model = HARNESSES[id].defaultModel || "some-model";
      assert.equal(check({ HARNESS: id, MODEL: model }).outputs.model, model, id);
      assert.equal(check({ HARNESS: id, MODEL_INHERITED: "true" }).outputs.model, "", id);
    }
  });
});
