// Contract for `agent-kit doctor`'s Custom harness check (ADRs 0027 and 0030):
// a file a Stage names is on the default branch, matches the pinned tag's
// schema, names a profile, has an exact version and well-formed attested
// levels; an unused file warns; npm is never asked. git runs for real against
// a local fixture repository; gh is always a fake, so no test reaches GitHub.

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
/** A tag with harness facts and no Custom harness schema. */
const NO_SCHEMA_TAG = "v1.0.0-beta.14";
const TAG = "v1.0.0-beta.15";
const VALID = readRepo("scripts/fixtures/custom-harness/valid.json");
const MINE = ".agent-kit/harnesses/mine.json";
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
}

function writeTree(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

let tmp;
let kitUrl;
let consumers = 0;
const openTag = (opts) => openKitTag({ ...opts, remoteUrl: kitUrl });

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-doctor-custom-"));
  const kit = join(tmp, "kit");
  mkdirSync(kit);
  git(kit, "init", "-q");
  writeTree(kit, {
    "kit-owned-paths.txt": ".github/agent-runtime/\n",
    ".github/agent-runtime/hook.mjs": "export const x = 1;\n",
    ".github/workflows/deep-scan-reusable.yml": readRepo(
      ".github/workflows/deep-scan-reusable.yml",
    ),
    "cli/harnesses.json": readRepo("scripts/fixtures/doctor/harnesses.json"),
  });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "harness facts");
  git(kit, "tag", "-a", NO_SCHEMA_TAG, "-m", NO_SCHEMA_TAG);
  writeTree(kit, {
    "cli/custom-harness.schema.json": readRepo("cli/custom-harness.schema.json"),
  });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "custom harness");
  git(kit, "tag", "-a", TAG, "-m", TAG);
  kitUrl = pathToFileURL(kit).href;
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const caller = (tag, harness) =>
  [
    "on: workflow_dispatch",
    "jobs:",
    "  deep:",
    `    uses: ${KIT}/.github/workflows/deep-scan-reusable.yml@${tag}`,
    "    with:",
    `      harness: ${harness}`,
    "",
  ].join("\n");

const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
const notFound = (what) => ({ status: 1, stdout: "", stderr: `gh: Not Found (HTTP 404) ${what}` });

/**
 * Run doctor on a Consumer whose Deep scan Caller names `harness`, with
 * `pushed` as the files its default branch holds on GitHub and `local` in its
 * checkout.
 */
function doctor({
  harness = "custom:mine",
  pushed = { [MINE]: VALID },
  local = pushed,
  variables = {},
  tag = TAG,
  callers = { "agent.yml": caller(tag, harness) },
} = {}) {
  const dir = join(tmp, `consumer-${++consumers}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  writeTree(dir, {
    ".github/agent-runtime/hook.mjs": "export const x = 1;\n",
    ...Object.fromEntries(
      Object.entries(callers).map(([name, text]) => [`.github/workflows/${name}`, text]),
    ),
    ...local,
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "adopt");
  const asked = [];
  const runner = (cmd, args, opts) => {
    if (cmd === "git") return systemRunner(cmd, args, opts);
    assert.equal(cmd, "gh", "doctor runs git and gh alone, so no npm lookup");
    if (args[0] === "repo") {
      return ok(
        JSON.stringify({
          nameWithOwner: "acme/app",
          isInOrganization: false,
          viewerPermission: "ADMIN",
          defaultBranchRef: { name: "trunk" },
        }),
      );
    }
    const endpoint = args.find((a) => a.startsWith("repos/"));
    asked.push(endpoint);
    if (endpoint === "repos/acme/app/actions/variables") {
      const jq = args[args.indexOf("--jq") + 1] ?? "";
      return ok(
        Object.entries(variables)
          .map(([name, value]) => (jq.includes("@json") ? JSON.stringify([name, value]) : name))
          .join("\n"),
      );
    }
    const contents = /^repos\/acme\/app\/contents\/(.+)\?ref=trunk$/.exec(endpoint)?.[1];
    if (contents === ".agent-kit/harnesses") {
      const names = Object.keys(pushed)
        .filter((p) => p.startsWith(".agent-kit/harnesses/"))
        .map((p) => p.slice(".agent-kit/harnesses/".length));
      return names.length ? ok(names.join("\n")) : notFound(endpoint);
    }
    if (contents !== undefined && Object.hasOwn(pushed, contents)) {
      const text = Buffer.from(pushed[contents]);
      return ok(
        JSON.stringify({
          type: "file",
          size: text.length,
          encoding: "base64",
          content: text.toString("base64"),
        }),
      );
    }
    return notFound(endpoint);
  };
  const report = runDoctor({ cwd: dir, runner, openTag });
  return {
    report,
    asked,
    check: report.results.find((r) => r.id === "custom-harness"),
    support: report.results.find((r) => r.id === "stage-support"),
    text: formatReport(report),
  };
}

const lines = (r) => r.details.join("\n");
const changed = (edit) => {
  const file = JSON.parse(VALID);
  edit(file);
  return JSON.stringify(file);
};

describe("doctor's Custom harness check", () => {
  it("passes a pushed, valid file, naming its profile, version and levels", () => {
    const { check, text } = doctor();
    assert.equal(check?.status, "pass", text);
    assert.match(lines(check), /custom:mine: profile openai, @openai\/codex@0\.172\.0/);
    assert.match(lines(check), /attested deep-scan tried/);
  });

  it("fails a file that is only in the checkout, saying to push it", () => {
    const { check } = doctor({ pushed: {}, local: { [MINE]: VALID } });
    assert.equal(check.status, "fail");
    assert.match(
      lines(check),
      /mine\.json is only in your checkout: commit it and push it to trunk/,
    );
  });

  it("fails a name with no file at all", () => {
    const { check } = doctor({ pushed: {} });
    assert.equal(check.status, "fail");
    assert.match(lines(check), /custom:mine: trunk has no \.agent-kit\/harnesses\/mine\.json/);
  });

  for (const [what, edit, cause] of [
    ["no profile", (f) => delete f.profile, /the profile key is missing/],
    ["a version range", (f) => (f.version = "~1.0"), /version: must be an exact version/],
    ["an unknown key", (f) => (f.hosts = []), /hosts: a Custom harness names no hosts/],
    [
      "a malformed level",
      (f) => (f.support_levels["deep-scan"] = { level: "yes", run: "later" }),
      /support_levels\.deep-scan\.level[\s\S]*support_levels\.deep-scan\.run/,
    ],
  ]) {
    it(`fails a file with ${what}`, () => {
      const { check } = doctor({ pushed: { [MINE]: changed(edit) } });
      assert.equal(check.status, "fail");
      assert.match(lines(check), cause);
    });
  }

  it("checks the default branch's copy, not the checkout's", () => {
    const { check } = doctor({ local: { [MINE]: "{" } });
    assert.equal(check.status, "pass", lines(check));
  });

  it("fails a tag with no Custom harness schema", () => {
    const { check } = doctor({ tag: NO_SCHEMA_TAG });
    assert.equal(check.status, "fail");
    assert.match(lines(check), /v1\.0\.0-beta\.14 .*no cli\/custom-harness\.schema\.json/);
  });

  it("warns on a file no Stage names", () => {
    const { check } = doctor({
      pushed: { [MINE]: VALID, ".agent-kit/harnesses/spare.json": VALID },
    });
    assert.equal(check.status, "warn");
    assert.match(lines(check), /spare\.json: no Stage or harness variable names custom:spare/);
  });

  it("counts a harness variable as naming its file", () => {
    const { check } = doctor({
      harness: "claude-code",
      variables: { AGENT_KIT_DEEP_SCAN_HARNESS: "custom:mine" },
    });
    assert.equal(check.status, "pass", lines(check));
  });

  it("adds no check where there is no Custom harness", () => {
    const { check, asked } = doctor({ harness: "claude-code", pushed: {} });
    assert.equal(check, undefined);
    assert.ok(asked.some((e) => e.includes("contents/.agent-kit/harnesses")));
  });

  it("says the tag's reusable workflow runs no Custom harness", () => {
    const { support } = doctor();
    assert.equal(support.status, "fail");
    assert.match(lines(support), /reusable workflows run no Custom harness.*agent-kit deep-scan/);
  });
});
