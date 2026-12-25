// Every path that starts a security audit or a Deep scan reaches one of two
// Launchers, `runStage` and `runDeepScan`, and the Reporting eligibility gate
// stands inside both, right after the trusted commit is resolved and before
// any sandbox, proxy or harness. Only the Orchestrate engine's `auditOn`
// passes a kind. Static: it reads the source as text, so it proves the sites
// it finds and the order of the calls it names, not that no other route exists.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), "utf8");

/** Every file under `dir` whose name ends with one of `ends`, as a repository path. */
function filesUnder(dir, ends) {
  const found = [];
  const walk = (at) => {
    for (const name of readdirSync(at)) {
      if (name === "node_modules") continue;
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (ends.some((end) => name.endsWith(end))) found.push(relative(ROOT, path));
    }
  };
  walk(join(ROOT, dir));
  return found.sort();
}

const SOURCE = [
  ...filesUnder("cli", [".mjs", ".js"]),
  ...filesUnder(".github", [".mjs", ".js"]),
  ...filesUnder("skills", [".mjs", ".js"]),
];

/** The text from `start` to the first line that is a lone `}` at column 0. */
function bodyOf(text, start) {
  const at = text.indexOf(start);
  assert.ok(at >= 0, `${start} is in the source`);
  const end = text.indexOf("\n}\n", at);
  return text.slice(at, end === -1 ? undefined : end);
}

/** The object literal of the first call `name({ ... })` in `text`, braces matched. */
function callArgument(text, name) {
  const at = text.indexOf(`${name}({`);
  assert.ok(at >= 0, `${name} is called`);
  let depth = 0;
  for (let i = at + name.length + 1; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    if (text[i] === "}") depth -= 1;
    if (depth === 0) return text.slice(at + name.length + 1, i + 1);
  }
  throw new Error(`${name}'s argument does not close`);
}

const LAUNCHERS = {
  runStage: "cli/src/stage.mjs",
  runDeepScan: "cli/src/deep-scan.mjs",
};

// Rule 1's in-process sites: the modules that name a Launcher, the defining one aside.
const IN_PROCESS = {
  "cli/src/cli.mjs": ["runDeepScan", "runStage"],
  "cli/src/factory/run/launch.mjs": ["runStage"],
};

// The by-hand sites that start the CLI's `main`: the bin, and the live harness suites.
const MAIN_CALLERS = [
  "cli/bin/agent-kit.mjs",
  "cli/src/harness-live/cursor-real.mjs",
  "cli/src/harness-live/cursor.mjs",
  "cli/src/harness-live/suite.mjs",
];

// The workflow sites: the one step of each reusable that runs a Launcher.
const WORKFLOW_SITES = [
  ".github/workflows/deep-scan-reusable.yml: deep-scan",
  ".github/workflows/security-audit-reusable.yml: stage audit",
];

test("every module that names a Launcher is a site of rule 1, and no other is", () => {
  const found = {};
  for (const path of SOURCE) {
    const text = read(path);
    for (const [name, home] of Object.entries(LAUNCHERS)) {
      if (path === home || !new RegExp(`\\b${name}\\b`).test(text)) continue;
      (found[path] ??= []).push(name);
    }
    // A dynamic import of either Launcher's module is a site too.
    if (/import\(\s*["'`][^"'`]*(?:\/stage|\/deep-scan)\.mjs["'`]\s*\)/.test(text)) {
      (found[path] ??= []).push("import()");
    }
  }
  for (const names of Object.values(found)) names.sort();
  assert.deepEqual(found, IN_PROCESS);
});

test("every module that starts the CLI's main is a by-hand site, and no other is", () => {
  const callers = SOURCE.filter((path) =>
    /import\s*\{[^}]*\bmain\b[^}]*\}\s*from\s*["'][^"']*\bcli\.mjs["']/.test(read(path)),
  );
  assert.deepEqual(callers, MAIN_CALLERS);
});

test("each reusable runs one Launcher step, and no other workflow or Caller runs one", () => {
  const files = [...filesUnder(".github/workflows", [".yml"]), ...filesUnder("examples", [".yml"])];
  const found = [];
  const launcher =
    /^\s*(?:"?\$\{?AGENT_KIT\}?"?|(?:npx\s+\S*)?agent-kit(?:@\S+)?)\s+(stage\s+audit|deep-scan)\b/;
  for (const path of files) {
    for (const line of read(path).split("\n")) {
      const match = launcher.exec(line);
      if (match) found.push(`${path}: ${match[1].replace(/\s+/, " ")}`);
    }
  }
  assert.deepEqual(found.sort(), WORKFLOW_SITES);
});

// The calls that start a sandbox, a runtime, the model proxy or the harness, or copy the
// workspace in: the gate stands before the first of them that the Launcher's body holds.
const STARTS = [
  "selectRuntime(",
  "runInSandbox(",
  "openModelRoute(",
  "cutNetwork(",
  "workspaceTar(",
  "seedPack(",
  "buildSandbox(",
  "runLifecycle(",
];

/** Where the gate stands in `body`, after `resolved` and before every start it holds. */
function assertGateOrder(body, resolved, label) {
  const gate = body.indexOf("checkAuditPath(");
  assert.ok(gate >= 0, `${label} calls checkAuditPath`);
  assert.equal(body.indexOf("checkAuditPath(", gate + 1), -1, `${label} calls it once`);
  const after = body.indexOf(resolved);
  assert.ok(after >= 0 && after < gate, `${label} resolves the trusted commit first`);
  const starts = STARTS.map((s) => [s, body.indexOf(s)]).filter(([, at]) => at >= 0);
  assert.ok(starts.length >= 2, `${label} starts something the test names`);
  for (const [name, at] of starts) assert.ok(gate < at, `${label}: the gate is before ${name}`);
  // The refusal returns before anything else runs: the call's result is read at once.
  assert.match(
    body.slice(gate),
    /^checkAuditPath\(\{[^}]*\}\);\s*if \(gate\.refused !== null\) \{\s*err\(refusalLine\(gate\.refused\)\);\s*return REFUSED_EXIT;/,
    `${label} returns the refusal at once`,
  );
  return body.slice(gate, body.indexOf("});", gate));
}

test("runStage calls the gate for the audit, after the trusted commit and before any start", () => {
  const body = bodyOf(read("cli/src/stage.mjs"), "export async function runStage(");
  const call = assertGateOrder(body, "commitOf(trustedRef)", "runStage");
  assert.match(body, /if \(stage === "audit"\) \{\s*const gate = checkAuditPath\(/);
  assert.match(call, /kind: reportingKind,/);
  assert.match(call, /commit: trusted,/);
  // The one start before it: a sandbox for `--verify-commands`, which the audit never takes.
  const before = body.slice(0, body.indexOf("checkAuditPath("));
  assert.deepEqual(
    [...before.matchAll(/\b(runVerify|buildSandbox|selectRuntime)\(/g)].map((m) => m[1]),
    ["runVerify"],
  );
  assert.match(before, /if \(verifyPath !== undefined\) \{[\s\S]*?return runVerify\(/);
});

test("the audit takes no --verify-commands, so no audit route reaches the sandbox before the gate", async () => {
  const audit = await import("../cli/src/stage/audit.mjs");
  assert.notEqual(audit.TAKES_SANDBOX, true);
});

test("runDeepScan calls the gate after the default branch's commit and before any start", () => {
  const body = bodyOf(read("cli/src/deep-scan.mjs"), "export async function runDeepScan(");
  const call = assertGateOrder(body, "^{commit}", "runDeepScan");
  assert.match(call, /kind: reportingKind,/);
  assert.ok(
    body.indexOf("checkAuditPath(") < body.indexOf("readRecipeAtRef("),
    "before the recipe",
  );
});

test("only auditOn passes a kind: cli.mjs, the engine's Launcher and every other module pass none", () => {
  const allowed = new Set([...Object.values(LAUNCHERS), "cli/src/factory/run/pipelines.mjs"]);
  const naming = SOURCE.filter((path) => /\breportingKind\b/.test(read(path)));
  assert.deepEqual(
    naming.filter((p) => !allowed.has(p)),
    [],
  );
  const pipelines = read("cli/src/factory/run/pipelines.mjs");
  assert.equal(pipelines.match(/\breportingKind\b/g).length, 1);
  const auditOn = bodyOf(pipelines, "async function auditOn(");
  assert.match(callArgument(auditOn, "ctx.launch"), /\n\s*reportingKind: "orchestrate",\n/);
  // Each Launcher defaults to `cli` and reads the kind from its own argument alone.
  for (const [name, path] of Object.entries(LAUNCHERS)) {
    const text = read(path);
    assert.match(text, /\n {2}reportingKind = "cli",\n {2}repositoryId,\n/, name);
    const uses = text.split("\n").filter((line) => /\breportingKind\b/.test(line));
    for (const line of uses) {
      assert.ok(
        /^\s*\*/.test(line) ||
          /^ {2}reportingKind = "cli",$/.test(line) ||
          /^\s+kind: reportingKind,$/.test(line),
        `${name}: ${line.trim()}`,
      );
    }
    assert.equal(uses.filter((line) => /kind: reportingKind,/.test(line)).length, 1, name);
  }
  // checkAuditPath is called only by the two Launchers.
  const callers = SOURCE.filter((p) => /\bcheckAuditPath\(/.test(read(p)));
  assert.deepEqual(callers, [
    "cli/src/deep-scan.mjs",
    "cli/src/security/audit-gate.mjs",
    "cli/src/stage.mjs",
  ]);
});

test("cli.mjs hands both Launchers named options and the host alone, never a kind or an id", () => {
  const cli = read("cli/src/cli.mjs");
  assert.doesNotMatch(cli, /\breportingKind\b|\brepositoryId\b|reporting-kind|repository-id/);
  for (const name of Object.keys(LAUNCHERS)) {
    const argument = callArgument(cli, `return ${name}`);
    const spreads = [...argument.matchAll(/\.\.\.([^,\n]+),/g)].map((m) => m[1].trim());
    for (const spread of spreads) {
      assert.ok(
        spread === "hostOf(io)" ||
          /^\(io\.(fetch|reportDir) !== undefined \? \{ (fetch|reportDir): io\.\2 \} : \{\}\)$/.test(
            spread,
          ),
        `${name}: ${spread}`,
      );
    }
  }
  const hostOf = cli.slice(
    cli.indexOf("const hostOf = (io) =>"),
    cli.indexOf(");\n", cli.indexOf("const hostOf")),
  );
  assert.match(hostOf, /\["platform", "env", "signals", "modelApi", "timers"\]/);
  assert.doesNotMatch(hostOf, /\.\.\.|kind|repository/i);
});

test("the engine's Launcher passes the engine's options through unchanged", () => {
  const launch = read("cli/src/factory/run/launch.mjs");
  const call = callArgument(launch, "runStage");
  assert.match(call, /^\{\s*\.\.\.opts,/);
  assert.doesNotMatch(call, /reportingKind|repositoryId|kind:/);
});
