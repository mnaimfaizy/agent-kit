// Every path that starts a security audit or a Deep scan reaches one of two
// Launchers, `runStage` and `runDeepScan`, and the Reporting eligibility gate
// stands inside both, right after the trusted commit is resolved and before
// any sandbox, proxy or harness. Only the Orchestrate engine's `auditOn`
// passes a kind, and only a checked Start proof gives `runStage` another. Static:
// it reads the source and the YAML as text, so it proves the sites it finds and
// the order of the calls it names, not that no other route exists.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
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
  // The process of the engine's confidential audit, which no module imports.
  "cli/src/factory/run/confidential-child.mjs": ["runStage"],
  "cli/src/factory/run/launch.mjs": ["runStage"],
};

// The by-hand sites that start the CLI's `main`: the bin, and the live harness suites.
const MAIN_CALLERS = [
  "cli/bin/agent-kit.mjs",
  // It starts the publisher, never a Launcher.
  "cli/src/exec.mjs",
  "cli/src/harness-live/cursor-real.mjs",
  "cli/src/harness-live/cursor.mjs",
  "cli/src/harness-live/suite.mjs",
];

// The workflow sites: the one step of each reusable that runs a Launcher.
const WORKFLOW_SITES = [
  ".github/workflows/deep-scan-reusable.yml: deep-scan",
  ".github/workflows/security-audit-reusable.yml: stage audit",
  ".github/workflows/security-confidential-reusable.yml: stage audit",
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

// A named, namespace or dynamic import of `cli.mjs`, or a string that names the bin or
// `cli/src/cli.mjs` for a child process to start.
const STARTS_MAIN = [
  /import\s*\{[^}]*\bmain\b[^}]*\}\s*from\s*["'][^"']*\bcli\.mjs["']/,
  /import\s*\*\s*as\s+[\w$]+\s+from\s*["'][^"']*\bcli\.mjs["']/,
  /import\(\s*["'`][^"'`]*\bcli\.mjs["'`]/,
  /^(?!\s*import\b)(?!\s*\}\s*from\b)(?!\s*(?:\/\/|\*|\/\*)).*["'`][^"'`\n]*(?:bin\/agent-kit\.mjs|src\/cli\.mjs)["'`]/m,
];

test("every module that starts the CLI's main is a by-hand site, and no other is", () => {
  const callers = SOURCE.filter((path) => {
    const text = read(path);
    return STARTS_MAIN.some((form) => form.test(text));
  });
  assert.deepEqual(callers, MAIN_CALLERS);
});

test("each form of starting main is found, and a comment naming the CLI is not", () => {
  for (const text of [
    'import { main } from "../cli.mjs";',
    'import { main as launcher } from "../src/cli.mjs";',
    'import * as cli from "../cli.mjs";',
    'const { main } = await import("../cli.mjs");',
    'spawnSync(process.execPath, ["cli/bin/agent-kit.mjs", "stage", "audit"]);',
    "execFile(node, [`${root}/cli/src/cli.mjs`, 'deep-scan']);",
  ]) {
    assert.ok(
      STARTS_MAIN.some((form) => form.test(text)),
      text,
    );
  }
  for (const text of [
    "/** what `cli/src/cli.mjs` parses with. */",
    "// starts bin/agent-kit.mjs",
    'import { VERSION } from "../cli.mjs";',
    'import {\n  VERSION,\n  OTHER,\n} from "../cli/src/cli.mjs";',
    'import { main } from "./main.mjs";',
  ]) {
    assert.ok(!STARTS_MAIN.some((form) => form.test(text)), text);
  }
});

/** The shell of every `run:` value in a YAML text, one string per value, block scalars included. */
function runScripts(text) {
  const lines = text.split("\n");
  const scripts = [];
  for (let i = 0; i < lines.length; i += 1) {
    const key = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(lines[i]);
    if (!key) continue;
    const value = key[2].replace(/\s+#.*$/, "");
    if (!/^[|>][-+0-9]*$/.test(value)) {
      // A value in YAML quotes: they are not the shell's.
      const quoted = /^(["'])(.*)\1$/.exec(value);
      if (value !== "") scripts.push(quoted ? quoted[2] : value);
      continue;
    }
    const block = [];
    const indent = lines[i].length - lines[i].trimStart().length;
    for (i += 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() !== "" && line.length - line.trimStart().length <= indent) break;
      block.push(line);
    }
    i -= 1;
    scripts.push(block.join("\n"));
  }
  return scripts;
}

// The CLI as a command word, anywhere in a shell line: `$AGENT_KIT`, `agent-kit`
// (through npx, a scope or a version) or `agent-kit.mjs`, then the Launcher's command.
const LAUNCHER_COMMAND =
  /(?:^|[\s;&|(!`])(?:"?\$\{?AGENT_KIT\}?"?|(?:\S*\/)?agent-kit(?:@\S+)?|(?:\S*\/)?agent-kit\.mjs)\s+(stage\s+audit|deep-scan)\b/;

/** `line` with each quoted text that expands nothing emptied, quotes read left to right. */
function withoutProse(line) {
  let shell = "";
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c !== "'" && c !== '"') {
      shell += c;
      continue;
    }
    let end = i + 1;
    while (end < line.length && line[end] !== c) end += c === '"' && line[end] === "\\" ? 2 : 1;
    const inside = line.slice(i + 1, end);
    shell += c === '"' && inside.includes("$") ? `"${inside}"` : `${c}${c}`;
    i = end;
  }
  return shell;
}

/** The Launcher commands a YAML text runs: comments and quoted prose in its scripts aside. */
function launcherCommands(text) {
  const found = [];
  for (const script of runScripts(text)) {
    const joined = script.replace(/\\\n/g, " ");
    for (const line of joined.split("\n")) {
      if (/^\s*#/.test(line)) continue;
      // Quoted text with no expansion is prose: an echo cannot start the CLI.
      const shell = withoutProse(line);
      const match = LAUNCHER_COMMAND.exec(shell);
      if (match) found.push(match[1].replace(/\s+/, " "));
    }
  }
  return found;
}

test("each reusable runs one Launcher step, and no other workflow, action or Caller runs one", () => {
  const files = [
    ...filesUnder(".github", [".yml", ".yaml"]),
    ...filesUnder("examples", [".yml", ".yaml"]),
  ];
  const found = [];
  for (const path of files) {
    for (const command of launcherCommands(read(path))) found.push(`${path}: ${command}`);
  }
  assert.deepEqual(found.sort(), WORKFLOW_SITES);
});

test("a Launcher command is found in each shell form, and prose naming it is not", () => {
  const run = (script) => `jobs:\n  a:\n    steps:\n      - name: x\n        run: ${script}\n`;
  const block = (...lines) =>
    `runs:\n  steps:\n    - shell: bash\n      run: |\n${lines.map((l) => `        ${l}`).join("\n")}\n`;
  for (const [text, command] of [
    [run('"$AGENT_KIT" stage audit --mode pr'), "stage audit"],
    [run("timeout 6h npx @mnaimfaizy/agent-kit@1.0.0 stage audit"), "stage audit"],
    [run("npx agent-kit deep-scan"), "deep-scan"],
    [run("'npx agent-kit stage audit'"), "stage audit"],
    [run('"agent-kit deep-scan"'), "deep-scan"],
    [
      block("set -e", "if ! node cli/bin/agent-kit.mjs deep-scan; then", "  exit 1", "fi"),
      "deep-scan",
    ],
    [block('"$AGENT_KIT" \\', '  stage audit "${args[@]}"'), "stage audit"],
    [block("timeout 6h ${AGENT_KIT} deep-scan --report r.md"), "deep-scan"],
    [block('out=$("$AGENT_KIT" stage audit)'), "stage audit"],
  ]) {
    assert.deepEqual(launcherCommands(text), [command], text);
  }
  for (const text of [
    "      - name: Run security audit (agent-kit stage audit)\n        run: echo done\n",
    '    description: "Each runs through `agent-kit stage audit` (the Launcher)."\n',
    "# Every harness runs on the Launcher (`agent-kit stage audit`).\n",
    block("# agent-kit deep-scan runs here", 'echo "agent-kit stage audit exited 20."'),
    block("echo 'run agent-kit deep-scan by hand'"),
    block('"$AGENT_KIT" stage resolve "${args[@]}"', '"$AGENT_KIT" stage auditor'),
  ]) {
    assert.deepEqual(launcherCommands(text), [], text);
  }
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

/**
 * The text before each `{` still open at `at` in `body`, one per brace, as its line reads up
 * to the brace. Strings, template literals and comments are skipped.
 */
function openBraces(body, at) {
  const open = [];
  for (let i = 0; i < at; i += 1) {
    const c = body[i];
    if (c === "/" && body[i + 1] === "/") i = body.indexOf("\n", i);
    else if (c === "/" && body[i + 1] === "*") i = body.indexOf("*/", i) + 1;
    else if (c === '"' || c === "'" || c === "`") {
      for (i += 1; i < at && body[i] !== c; i += 1) if (body[i] === "\\") i += 1;
    } else if (c === "{") open.push(body.slice(body.lastIndexOf("\n", i) + 1, i + 1).trim());
    else if (c === "}") open.pop();
  }
  return open;
}

/** Each line of the gate call's argument, which must name each key once and spread nothing. */
function gateArgument(body, label, call = "checkAuditPath") {
  const argument = callArgument(body, call);
  assert.doesNotMatch(argument, /\.\.\./, `${label}: the gate's argument spreads nothing`);
  return argument
    .slice(1, -1)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

/** Where the gate stands in `body`, after `resolved` and before every start it holds. */
function assertGateOrder(body, resolved, label, call = "checkAuditPath", held = "gate") {
  const calls = [...body.matchAll(/\b(?:checkAuditPath|createAuditGate|gate)\s*(?:\(|\?\.\()/g)];
  assert.deepEqual(
    calls.map(([text]) => text),
    [`${call}(`],
    `${label} calls ${call} once, and no other gate`,
  );
  const gate = calls[0].index;
  const after = body.indexOf(resolved);
  assert.ok(after >= 0 && after < gate, `${label} resolves the trusted commit first`);
  const starts = STARTS.map((s) => [s, body.indexOf(s)]).filter(([, at]) => at >= 0);
  assert.ok(starts.length >= 2, `${label} starts something the test names`);
  for (const [name, at] of starts) assert.ok(gate < at, `${label}: the gate is before ${name}`);
  // The refusal returns before anything else runs: the call's result is read at once.
  assert.match(
    body.slice(gate),
    new RegExp(
      `^${call}\\(\\{[^}]*\\}\\);\\s*if \\(${held}\\.refused !== null\\) \\{\\s*err\\(refusalLine\\(${held}\\.refused\\)\\);\\s*return REFUSED_EXIT;`,
    ),
    `${label} returns the refusal at once`,
  );
  return body.slice(gate, body.indexOf("});", gate));
}

test("runStage calls the gate for the audit, after the trusted commit and before any start", () => {
  const body = bodyOf(read("cli/src/stage.mjs"), "export async function runStage(");
  const call = assertGateOrder(body, "commitOf(trustedRef)", "runStage", "gate", "checked");
  assert.match(call, /kind: reportingKind,/);
  assert.deepEqual(gateArgument(body, "runStage", "gate"), [
    "runner,",
    "root,",
    "commit: trusted,",
    "kind: reportingKind,",
    "repositoryId,",
    "deepScan: false,",
    "fixPass: bundlePath !== undefined,",
    "proof,",
    'handover: seals && reportingKind === "orchestrate",',
  ]);
  // Only the audit's own condition stands round the call.
  const gate = body.indexOf("const checked = gate({");
  assert.ok(gate >= 0, "runStage: the call is its own statement");
  assert.deepEqual(openBraces(body, gate).slice(1), ['if (stage === "audit") {']);
  // The one start before it: a sandbox for `--verify-commands`, which the audit never takes.
  const before = body.slice(0, gate);
  assert.deepEqual(
    [...before.matchAll(/\b(runVerify|buildSandbox|selectRuntime)\(/g)].map((m) => m[1]),
    ["runVerify"],
  );
  assert.match(before, /if \(verifyPath !== undefined\) \{[\s\S]*?return runVerify\(/);
});

test("runStage's gate is checkAuditPath unless its caller passes one, and no shipped caller does", () => {
  const stage = read("cli/src/stage.mjs");
  // The import, the default and the type: nothing else names the check or the parameter.
  const uses = (name) =>
    stage
      .split("\n")
      .filter((l) => !/^\s*(?:\/\/|\/\*)/.test(l) && new RegExp(`\\b${name}\\b`).test(l))
      .map((l) => l.trim());
  assert.deepEqual(uses("checkAuditPath"), [
    'import { checkAuditPath, REFUSED_EXIT, refusalLine } from "./security/audit-gate.mjs";',
    "*   gate?: typeof checkAuditPath,",
    "gate = checkAuditPath,",
  ]);
  assert.deepEqual(
    uses("gate").filter((l) => !/^(?:\*|import )/.test(l)),
    ["gate = checkAuditPath,", "const checked = gate({"],
  );
  const naming = SOURCE.filter((p) => /\bcreateAuditGate\b/.test(read(p)));
  assert.deepEqual(naming, ["cli/src/security/audit-gate.mjs"], "only suites call the factory");
  const seams = SOURCE.filter((p) => /\bsealSeams\b/.test(read(p)));
  assert.deepEqual(seams, ["cli/src/stage.mjs"], "only suites pass the seams");
  for (const [path, call] of [
    ["cli/src/cli.mjs", "return runStage"],
    ["cli/src/factory/run/launch.mjs", "runStage"],
  ]) {
    assert.doesNotMatch(callArgument(read(path), call), /\b(?:gate|sealSeams|fetch|now)\b/, path);
  }
  // The engine's Launcher passes its options on, so no call of it may name one either. The
  // options of a sealed audit go in one group, which `auditOn` alone may give.
  const launches = SOURCE.filter((p) => /\blaunch\(\{/.test(read(p)));
  assert.ok(launches.includes("cli/src/factory/run/pipelines.mjs"));
  const sealing = [];
  for (const path of launches) {
    for (const [at] of read(path).matchAll(/\blaunch\(\{[\s\S]*?\n\s*\}\);/g)) {
      if (path === "cli/src/stage.mjs") continue;
      assert.doesNotMatch(
        at,
        /\b(?:gate|proof|startTokenPath|sealedPath|handover|handoverPath|onFact|agePath)\b/,
        path,
      );
      if (/\bconfidential\b/.test(at)) sealing.push(at);
    }
  }
  const auditOn = bodyOf(read("cli/src/factory/run/pipelines.mjs"), "async function auditOn(");
  assert.equal(sealing.length, 1, "one launch may be sealed");
  assert.ok(auditOn.includes(sealing[0]));
  assert.deepEqual(
    [...sealing[0].matchAll(/^.*\bconfidential\b.*$/gim)].map(([line]) => line.trim()),
    ["confidential: {"],
  );
  assert.match(
    sealing[0],
    /\.\.\.\(isConfidential\s*\? \{\s*confidential: \{\s*head: sha,\s*options: \{\s*issue: String\(ctx\.issue\),\s*claim: ctx\.claim,\s*base,\s*repository: ctx\.repo,\s*\.\.\.host\.options,\s*\},\s*check: host\.check,\s*\},\s*\}\s*: \{ resultPath, transcriptPath: sessionPath, errorLogPath: logPath, usagePath \}\),/,
    "a sealed audit gets no path of the run's folder but its brief's",
  );
});

test("the shipped gate judges by the production eligibility, with no fact", () => {
  const gate = read("cli/src/security/audit-gate.mjs");
  const lines = gate.split("\n").filter((l) => /\bcheck\(/.test(l));
  assert.deepEqual(lines, [
    "function check(",
    "  return check(opts, reportingEligibility, []);",
    "  return (opts) => check(opts, eligibility, facts);",
  ]);
  assert.match(bodyOf(gate, "export function checkAuditPath("), /reportingEligibility, \[\]\);$/);
});

test("only a Start proof that passed reaches the gate, and a run with one never goes on as another", () => {
  const body = bodyOf(read("cli/src/stage.mjs"), "export async function runStage(");
  const gate = body.indexOf("const checked = gate({");
  assert.deepEqual(
    [...body.matchAll(/\bproof\b[^\n]*/g)].map(([l]) => l),
    ["proof;", "proof = checked.proof;", "proof,", "proof, repositoryId, sourceName, claim),"],
  );
  const proving = body.slice(body.indexOf("let proof;"), gate);
  assert.match(
    proving,
    /^let proof;\s*if \(seals && !engine\) \{\s*const checked = await checkStartToken\(\{[^}]*\{[^}]*\}[^}]*\}\);\s*if \(!checked\.ok\) \{\s*err\(refusalLine\("start-unproven"\)\);\s*return REFUSED_EXIT;\s*\}\s*proof = checked\.proof;\s*\}\s*$/,
  );
  // An engine's run has no proof, and one that comes with a token stops before any command.
  assert.match(
    body,
    /\n {2}if \(engine \? startTokenPath !== undefined : sourceName !== undefined \|\| onFact !== undefined\) \{\s*throw new TypeError\(/,
  );
  // The token's file goes first, before any command or check.
  assert.match(
    body.slice(body.indexOf("\n}) {\n")),
    /^\n\}\) \{\n {2}const startToken = startTokenPath === undefined \? null : takeStartToken\(cwd, startTokenPath\);\n/,
  );
  // A run with a token whose answer admits nothing stops right after the gate.
  assert.match(
    body.slice(gate),
    /return REFUSED_EXIT;\s*\}\s*if \(seals\) \{\s*if \(checked\.admitted === undefined\) \{\s*err\(refusalLine\("not-in-force"\)\);\s*return REFUSED_EXIT;\s*\}\s*sealing = \{[^}]*\};\s*\}\s*\}/,
  );
  assert.doesNotMatch(read("cli/src/deep-scan.mjs"), /\bproof\b|start-proof|startToken/);
});

test("an admitted run goes on inside sealedRun alone, which decides what it prints", () => {
  const stage = read("cli/src/stage.mjs");
  const body = bodyOf(stage, "export async function runStage(");
  assert.deepEqual(
    [...body.matchAll(/^.*\bsealing\b.*$/gm)].map(([l]) => l.trim()),
    [
      "let sealing = null;",
      "sealing = {",
      "return sealing === null ? runAudit() : sealedRun(sealing, runAudit);",
    ],
  );
  // Everything after the gate is in the one function `sealedRun` gets, and its first
  // statement puts the sealed run's lines and signals in place of the caller's.
  const rest = body.slice(body.indexOf("return REFUSED_EXIT;\n      }\n      sealing = {"));
  const [between, inside] = rest.split("const runAudit = async (sealed = null) => {");
  assert.doesNotMatch(between, /\b(?:out|err|writeRunSummary|refuse)\(|\bawait\b/);
  assert.match(
    inside,
    /^\s*let seen = null;\s*let inSandbox = \(body\) => body;\s*if \(sealed !== null\) \{\s*(?:\/\/[^\n]*\s*)?\(\{ out, err, signals, seen, sandboxed: inSandbox \} = sealed\);/,
  );
  assert.doesNotMatch(inside, /\bwriteRunSummary\(|\bprocess\.|\bconsole\./);
  assert.doesNotMatch(bodyOf(stage, "async function launch("), /\bprocess\.|\bconsole\./);
  // No harness that holds its key in the sandbox may audit, so no run reaches this.
  assert.match(
    bodyOf(stage, "async function launch("),
    /if \(hosts !== null && seen\.report\.data\?\.length\) \{\s*const result = seen\.report\.data;\s*try \{\s*await refuseHeldKey\(\{[^}]*\}\);\s*\} catch \{\s*seen\.held = true;\s*\}/,
  );
  const callers = SOURCE.filter((p) => /\bsealedRun\b/.test(read(p)));
  assert.deepEqual(callers, ["cli/src/security/sealed-run.mjs", "cli/src/stage.mjs"]);
  // The sealed run prints its own fixed lines, each through one function.
  const run = read("cli/src/security/sealed-run.mjs").replace(/^\s*(?:\/\/|\*|\/\*\*).*$/gm, "");
  assert.deepEqual(
    [...run.matchAll(/\bsay\(([^)]*)\)/g)].map(([, args]) => args),
    [
      "run.out, SEALED_LINES.started",
      "run.err, SEALED_LINES.interrupted",
      "run.out, SEALED_LINES.ended",
    ],
  );
  assert.match(
    run,
    /await work\(\{ folder, out: nowhere, err: nowhere, signals, seen, sandboxed \}\)/,
  );
  assert.equal(run.match(/\brun\.(?:out|err)\b/g).length, 3);
  assert.doesNotMatch(run, /\bprocess\.|\bconsole\./);
});

test("no module an admitted audit runs in writes past `out` and `err`", () => {
  const found = new Set();
  const follow = (path) => {
    if (found.has(path)) return;
    found.add(path);
    for (const [, spec] of read(path).matchAll(/(?:\bfrom|\bimport\(?)\s*"(\.[^"]+)"/g)) {
      follow(join(dirname(path), spec));
    }
  };
  for (const path of [
    "deep-scan/sandbox-run.mjs",
    "security/sealed-run.mjs",
    "stage/audit.mjs",
    "stage/egress-route.mjs",
    "stage/workspace.mjs",
  ]) {
    follow(join("cli/src", path));
  }
  for (const path of [
    "cli/src/deep-scan/docker-driver.mjs",
    "cli/src/deep-scan/model-proxy.mjs",
    "cli/src/deep-scan/sbx-driver.mjs",
    "cli/src/model-proxy/core.mjs",
  ]) {
    assert.ok(found.has(path), `${path} is one of them`);
  }
  // What each may read of the process; a Harness adapter names a web address.
  const reads = /\bprocess\.(?:arch|env|execPath|getuid|platform)\b|\/\/console\.anthropic\.com\b/g;
  const writes =
    /\b(?:process|console)\s*(?:\?\.|\.|\[)|=\s*(?:process|console)\b|["'](?:node:)?(?:process|console)["']|\bglobalThis\b|\bwrite(?:File)?Sync\(\s*[12]\b/;
  // The Launcher itself is held whole, without what it imports for other Stages
  // alone. These defaults of `runStage` are all it may take from the process.
  const launcher = "cli/src/stage.mjs";
  assert.ok(!found.has(launcher));
  let own = read(launcher);
  for (const line of [
    "  fetch = globalThis.fetch,\n",
    "  signals = process,\n",
    "  timers = globalThis,\n",
  ]) {
    assert.equal(own.split(line).length, 2, `one ${line.trim()}`);
    own = own.replace(line, "");
  }
  for (const [path, text] of [[launcher, own], ...[...found].map((path) => [path, read(path)])]) {
    const code = text.replace(/^\s*(?:\/\/|\*|\/\*\*).*$/gm, "").replace(reads, "");
    assert.doesNotMatch(code, writes, path);
  }
});

test("the audit takes no --verify-commands, so no audit route reaches the sandbox before the gate", async () => {
  const audit = await import("../cli/src/stage/audit.mjs");
  assert.ok(!audit.TAKES_SANDBOX);
});

test("runDeepScan calls the gate after the default branch's commit and before any start", () => {
  const body = bodyOf(read("cli/src/deep-scan.mjs"), "export async function runDeepScan(");
  const call = assertGateOrder(body, "^{commit}", "runDeepScan");
  assert.match(call, /kind: reportingKind,/);
  assert.deepEqual(gateArgument(body, "runDeepScan"), [
    "runner,",
    "root,",
    "commit,",
    "kind: reportingKind,",
    "repositoryId,",
    "deepScan: true,",
    "fixPass: false,",
  ]);
  // No condition stands round the call: only the function's own body is open.
  const gate = body.indexOf("const gate = checkAuditPath({");
  assert.ok(gate >= 0, "runDeepScan: the call is its own statement");
  assert.deepEqual(openBraces(body, gate).slice(1), []);
  assert.ok(
    body.indexOf("checkAuditPath(") < body.indexOf("readRecipeAtRef("),
    "before the recipe",
  );
});

// Where `runStage` tells the engine's sealed audit from a workflow's, line by line.
const ENGINE_LINES = [
  '  const engine = reportingKind === "orchestrate";',
  '      handover: seals && reportingKind === "orchestrate",',
];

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
    const own = name === "runStage" ? ENGINE_LINES : [];
    assert.deepEqual(
      uses.filter((line) => own.includes(line)),
      own,
      `${name}: each line for the engine's sealed audit, once`,
    );
    for (const line of uses) {
      assert.ok(
        /^\s*\*/.test(line) ||
          /^ {2}reportingKind = "cli",$/.test(line) ||
          /^\s+kind: reportingKind,$/.test(line) ||
          own.includes(line),
        `${name}: ${line.trim()}`,
      );
    }
    assert.equal(uses.filter((line) => /kind: reportingKind,/.test(line)).length, 1, name);
  }
  // checkAuditPath is named only by the two Launchers.
  const callers = SOURCE.filter((p) => /\bcheckAuditPath\b/.test(read(p)));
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
