// Contract for a Custom harness through the CLI (ADRs 0027 and 0028):
// `stage audit` and `deep-scan` run on the file the trusted commit holds,
// install its npm package on the sandbox image, refuse a security Stage the
// file attests no level for, and mark the run summary "custom, attested". The
// runtimes are fake shims behind the CLI's real process allowlist.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  agentCall,
  dockerCalls,
  lifecycle,
  makeRepo,
  recipeRepo,
  run,
  sbxCalls,
  sbxHost,
  stdinOf,
  tmp,
  VALID,
} from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, OPENAI_KEY, runStage, workspaceOf } from "./cli-stage-fixtures.mjs";

const FILE = readFileSync(
  fileURLToPath(new URL("./fixtures/custom-harness/valid.json", import.meta.url)),
  "utf8",
);
const PATH = ".agent-kit/harnesses/mine.json";
const ENV = { PATH: "/usr/bin", OPENAI_API_KEY: OPENAI_KEY };
const HARNESS = ["--harness", "custom:mine"];
const attesting = (stage) =>
  JSON.stringify({
    ...JSON.parse(FILE),
    support_levels: { [stage]: { level: "tried", run: "https://github.com/o/r/actions/runs/2" } },
  });
const summaryFile = () => {
  const file = join(mkdtempSync(join(tmp, "summary-")), "summary.md");
  writeFileSync(file, "");
  return file;
};
/** The Dockerfile `docker build` was handed. */
const dockerfile = (res) =>
  stdinOf(res, (a) => a[0] === "build" && a.at(-1) === "-").toString("utf8");

describe("agent-kit stage audit on a Custom harness", () => {
  it("runs the file's launch, installed from npm at its exact version", async () => {
    const dir = auditRepo({ [PATH]: attesting("security-audit"), ".codex/config.toml": "x\n" });
    const summary = summaryFile();
    const res = await runStage(dir, HARNESS, {
      env: { ...ENV, GITHUB_STEP_SUMMARY: summary },
      provingRun: false,
    });
    assert.equal(res.code, 0, res.text);
    assert.match(
      res.out,
      /^Harness: custom:mine \(custom, attested\); Support Level: tried; Proving run: no$/m,
    );
    assert.match(readFileSync(summary, "utf8"), /`custom:mine` \(custom, attested\)/);
    assert.match(dockerfile(res), /npm install --global .* '@openai\/codex@0\.172\.0'/);
    assert.match(agentCall(lifecycle(res)).at(-1), /codex exec --skip-git-repo-check/);
    assert.ok(!Object.keys(workspaceOf(res)).some((p) => p.startsWith(".codex/")));
    assert.ok(!res.text.includes(OPENAI_KEY));
  });

  it("refuses it with no attestation, before anything runs", async () => {
    const summary = summaryFile();
    const res = await runStage(auditRepo({ [PATH]: attesting("deep-scan") }), HARNESS, {
      env: { ...ENV, GITHUB_STEP_SUMMARY: summary },
      provingRun: false,
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /below tried.*--proving-run.*support_levels/);
    assert.match(readFileSync(summary, "utf8"), /\(custom, no attestation\)/);
    assert.deepEqual(res.shims, []);
  });

  it("runs it unattested as a Proving run", async () => {
    const res = await runStage(auditRepo({ [PATH]: attesting("deep-scan") }), HARNESS, {
      env: ENV,
    });
    assert.equal(res.code, 0, res.text);
    assert.match(
      res.out,
      /\(custom, no attestation\); Support Level: documented; Proving run: yes/,
    );
  });

  it("reads the file from the trusted commit alone", async () => {
    const dir = makeRepo({
      committed: { "src/app.js": "x\n" },
      working: { [PATH]: attesting("security-audit") },
      adopted: false,
    });
    const res = await runStage(dir, HARNESS, { env: ENV });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /mine\.json is not in main/);
    assert.deepEqual(res.shims, []);
  });

  it("takes the file's effort values, and no other", async () => {
    const dir = auditRepo({ [PATH]: FILE });
    const refused = await runStage(dir, [...HARNESS, "--effort", "max"], { env: ENV });
    assert.equal(refused.code, 2, refused.text);
    assert.match(refused.err, /--effort must be one of low or high/);
  });
});

describe("agent-kit deep-scan on a Custom harness", () => {
  const repo = (file) => {
    return makeRepo({
      committed: { ".security/scan-recipe.yml": VALID, [PATH]: file },
    });
  };

  it("runs on the default branch's file and marks the run", async () => {
    const res = await run(repo(attesting("deep-scan")), HARNESS, { env: ENV, provingRun: false });
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /\(custom, attested\); Support Level: tried/);
    assert.match(res.out, /Agent step: My Codex 0\.172\.0 \(a Custom harness/);
    assert.ok(dockerCalls(res).some((a) => a[0] === "build"));
  });

  it("refuses it with no attestation", async () => {
    const res = await run(repo(attesting("security-audit")), HARNESS, {
      env: ENV,
      provingRun: false,
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /support_levels/);
  });

  it("refuses it on Docker Sandboxes, before anything is built there", async () => {
    const res = await run(repo(attesting("deep-scan")), HARNESS, { env: ENV, host: sbxHost() });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /REFUSED {2}A Custom harness .*outside the sandbox/);
    assert.deepEqual(dockerCalls(res), []);
    assert.ok(!sbxCalls(res).some((a) => a[0] === "create" || a[0] === "template"));
  });

  it("refuses an invalid file, naming why", async () => {
    const bad = JSON.stringify({ ...JSON.parse(FILE), version: "latest" });
    const res = await run(repo(bad), HARNESS, { env: ENV });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /version: must be an exact version/);
  });
});
