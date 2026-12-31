// What keeps the engine's confidential audit apart: who may start its child and
// with what, that the CLI cannot reach the child's module, and that the lists
// written out in it are those of the modules they speak of. Static: it reads the
// source as text and starts nothing.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CHILD_LINES, REFUSAL_REASONS } from "../cli/src/factory/run/confidential-audit.mjs";
import { SEALED_LINES } from "../cli/src/security/sealed-run.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const SHIPPED = ["cli", "skills", ".github", "examples"].flatMap((dir) =>
  readdirSync(join(ROOT, dir), { recursive: true })
    .filter((name) => /\.(?:m?js|ya?ml|sh)$/.test(name) && !name.includes("node_modules"))
    .map((name) => join(dir, name)),
);
const naming = (form) => SHIPPED.filter((path) => form.test(read(path)));
const code = (path) => read(path).replace(/^\s*(?:\/\/|\*|\/\*\*).*$/gm, "");

const EXEC = "cli/src/exec.mjs";
const AUDIT = "cli/src/factory/run/confidential-audit.mjs";
const CHILD = "cli/src/factory/run/confidential-child.mjs";
const COMMAND = "cli/src/factory/run/command.mjs";
const HANDOVER = "cli/src/factory/run/confidential-handover.mjs";
const PUBLISHER = "cli/src/security/local-publisher.mjs";
const CHECK = "cli/src/host-check.mjs";

test("only exec.mjs names the child's module, and nothing imports it", () => {
  const named = naming(/confidential-child/).filter((path) => code(path).includes("-child.mjs"));
  assert.deepEqual(named, [EXEC]);
  assert.doesNotMatch(read(EXEC), /import[^;]*confidential-child/);
});

test("the CLI's own modules never lead to the child's", () => {
  const found = new Set();
  const follow = (path) => {
    if (found.has(path)) return;
    found.add(path);
    for (const [, spec] of read(path).matchAll(/(?:\bfrom|\bimport\(?)\s*"(\.[^"]+\.mjs)"/g)) {
      follow(join(dirname(path), spec));
    }
  };
  follow("cli/src/cli.mjs");
  assert.ok(found.has(EXEC) && found.has("cli/src/factory/run/command.mjs"));
  assert.ok(!found.has(CHILD));
});

test("no shipped module names the suites' own child, or the parameters that take one", () => {
  assert.deepEqual(naming(/confidential-audit-child/), []);
  assert.deepEqual(naming(/\bchildModule\b/), [EXEC]);
  assert.deepEqual(naming(/\bstartChild\b/), [AUDIT]);
  assert.deepEqual(naming(/\bstartConfidentialChild\b/), [EXEC, AUDIT]);
});

test("no shipped module shows the engine another host than the real one", () => {
  const passing = (form) => naming(form).filter((path) => form.test(code(path)));
  assert.deepEqual(passing(/\bcreateConfidential\b/), [COMMAND, HANDOVER]);
  // Elsewhere the word means other accounts.
  const inEngine = (path) => /^cli\/src\/(?:cli\.mjs|factory\/)/.test(path);
  assert.deepEqual(passing(/\baccounts\b/).filter(inEngine), [COMMAND, HANDOVER]);
  assert.deepEqual(passing(/\bengineHost\b/), ["cli/src/cli.mjs"]);
  const text = code(COMMAND);
  const at = text.indexOf("createConfidential({");
  const given = text.slice(at, text.indexOf("\n  });\n", at));
  assert.match(given, /\.\.\.\(accounts \? \{ accounts \} : \{\}\)/);
  assert.doesNotMatch(given, /timers|qualify|look/);
});

test("no shipped module can show the engine another package tool than the host's", () => {
  // `accounts` carries it, which the test above guards.
  assert.deepEqual(naming(/\bhostTool\b/).sort(), [EXEC, HANDOVER, CHECK, PUBLISHER].sort());
  assert.deepEqual(naming(/\bstartHostCheck\b/), [EXEC, CHECK]);
  assert.deepEqual(
    naming(/\bcheck(?:Before|After)Use\b/).sort(),
    [HANDOVER, CHECK, PUBLISHER].sort(),
  );
  assert.equal(code(HANDOVER).match(/\bhostTool\b/g).length, 3);
  assert.match(code(HANDOVER), /const \{ look = \(_, info\) => info, hostTool \} = accounts;/);
  // The publisher's side takes it from `accounts` too, which only its test factory is given.
  assert.equal(code(PUBLISHER).match(/\bhostTool\b/g).length, 5);
  assert.match(code(PUBLISHER), /socket = DOCKER_SOCKET,\s+hostTool,\s+\} = accounts;/);
});

test("the child is one module of the package, with no text, no shell and no other argument", () => {
  const text = code(EXEC);
  const at = text.indexOf("export function startConfidentialChild(");
  const body = text.slice(at, text.indexOf("\n}\n", at));
  assert.match(text, /new URL\("\.\/factory\/run\/confidential-child\.mjs", import\.meta\.url\)/);
  assert.match(body, /\(env, childModule = CONFIDENTIAL_CHILD\) \{/);
  assert.match(body, /spawnChild\(process\.execPath, \[childModule\], \{\s*env,/);
  assert.match(body, /shell: false,\s*detached: true,/);
  assert.match(body, /stdio: \["ignore", "ignore", "ignore", "ipc"\]/);
  assert.doesNotMatch(body, /process\.env|\.\.\./);
});

test("the shipped child passes no seam, and writes nothing but its messages", () => {
  const text = code(CHILD);
  assert.deepEqual(
    [...text.matchAll(/^.*\bconfidentialChild\(.*$/gm)].map(([line]) => line),
    [
      "export function confidentialChild(host, seams = {}) {",
      "if (process.argv[1] === fileURLToPath(import.meta.url)) confidentialChild(process);",
    ],
  );
  assert.doesNotMatch(text, /\b(?:gate|sealSeams|modelApi|provingRun)\b/);
  assert.doesNotMatch(text, /\bconsole\b|\bstdout\b|\bstderr\b|\bwriteFile/);
  assert.match(text, /runner: runnerFor\("deep-scan"\),/);
  assert.equal(text.match(/\.send\(/g).length, 1);
});

test("the refusals are those of the eligibility check and of the Launcher", () => {
  const reasons = new Set(["admitted", "not-in-force"]);
  for (const path of ["eligibility", "reporting-policy"]) {
    const text = code(`cli/src/security/${path}.mjs`);
    for (const [, id] of text.matchAll(
      /(?:\brefuse\(|\bresult\("refused", |\breason: )"([a-z-]+)"/g,
    )) {
      reasons.add(id);
    }
  }
  const page = read("docs/design/reporting-eligibility.md");
  const rows = [...page.matchAll(/^\| \d+ +\| `([a-z-]+)`/gm)].map(([, id]) => id);
  assert.equal(rows.length, 20);
  assert.deepEqual([...REFUSAL_REASONS].sort(), [...rows, "admitted", "not-in-force"].sort());
  assert.deepEqual([...reasons].sort(), [...REFUSAL_REASONS].sort());
  assert.equal(
    Object.keys(CHILD_LINES).length,
    REFUSAL_REASONS.length + Object.keys(SEALED_LINES).length,
    "no line's name is a reason's",
  );
});
