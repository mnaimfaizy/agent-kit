// What keeps `security publish-local` apart: what it takes from the engine's
// modules, that shipped code never calls its test factory, and that nothing the
// engine or the Launcher loads leads to it or names what only the publisher's
// account may know. Static: it reads the source as text and starts nothing. A
// search of text does not prove that no route exists.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const code = (path) => read(path).replace(/^\s*(?:\/\/|\*|\/\*\*).*$/gm, "");
const COMMAND = "cli/src/security/local-publisher.mjs";
const SHARED = "cli/src/security/local-request.mjs";
const HANDOVER = "cli/src/factory/run/confidential-handover.mjs";
const SHIPPED = ["cli", "skills", ".github", "examples"].flatMap((dir) =>
  readdirSync(join(ROOT, dir), { recursive: true })
    .filter((name) => /\.(?:m?js|ya?ml|sh|json)$/.test(name) && !name.includes("node_modules"))
    .map((name) => join(dir, name)),
);
const naming = (form) => SHIPPED.filter((path) => form.test(read(path))).sort();

/** Every module that one of `starts` loads, the starts among them. */
function reached(starts) {
  const found = new Set();
  const follow = (path) => {
    if (found.has(path)) return;
    found.add(path);
    for (const [, spec] of read(path).matchAll(/(?:\bfrom|\bimport\(?)\s*"(\.[^"]+\.mjs)"/g)) {
      follow(join(dirname(path), spec));
    }
  };
  for (const start of starts) follow(start);
  return [...found].sort();
}
const ENGINE = reached([
  "cli/src/factory/run/command.mjs",
  "cli/src/stage.mjs",
  "cli/src/factory/run/confidential-child.mjs",
]);

test("nothing the engine or the Launcher loads leads to the publisher's side", () => {
  for (const path of [HANDOVER, SHARED, "cli/src/exec.mjs", "cli/src/security/sealed-run.mjs"]) {
    assert.ok(ENGINE.includes(path), `${path} is found`);
  }
  for (const path of [COMMAND, "cli/src/security/publisher.mjs", "cli/src/cli.mjs"]) {
    assert.ok(!ENGINE.includes(path), path);
  }
});

// `AGENT_KIT_APP_PRIVATE_KEY` is the Factory's other App, which the engine rightly names.
const ONLY_THE_PUBLISHERS = [
  /publish-local/,
  /local-publisher/,
  /\bengine_account\b/,
  /AGENT_KIT_TRANSFER_IDENTITIES/,
  /AGENT_KIT_REPORTING_TOKEN/,
  /\bPUBLISH_LOCAL_OPTIONS\b/,
];
test("no module of theirs names the publisher's settings, its secrets or its command", () => {
  for (const form of ONLY_THE_PUBLISHERS) {
    assert.deepEqual(
      ENGINE.filter((path) => form.test(read(path))),
      [],
      String(form),
    );
  }
  const text = read(COMMAND);
  assert.match(text, /publish-local/);
  assert.match(text, /"engine_account"/);
});

test("only the CLI's dispatch imports the command, and only the two accounts' modules what they share", () => {
  assert.deepEqual(naming(/from "[^"]*\/local-publisher\.mjs"/), ["cli/src/cli.mjs"]);
  assert.deepEqual(naming(/from "[^"]*\/local-request\.mjs"/), [HANDOVER, COMMAND]);
});

test("the command takes five functions from the engine's modules, and nothing else below factory/", () => {
  const imports = [...read(COMMAND).matchAll(/^import ([\s\S]*?) from "([^"]+)";$/gm)];
  const below = imports.filter(([, , path]) => path.includes("factory/"));
  assert.deepEqual(
    below.map(([, names, path]) => [path, names.match(/\w+/g).sort()]),
    [
      [
        "../factory/run/confidential-record.mjs",
        ["childGone", "flushFolder", "identityOf", "parsed", "readPlainFile"],
      ],
    ],
  );
  assert.doesNotMatch(code(COMMAND), /\bimport\(/);
});

test("the shipped command takes the build's stage and no seam from its caller", () => {
  assert.deepEqual(naming(/\bcreateLocalPublisher\b/), [COMMAND]);
  const text = code(COMMAND);
  const at = text.indexOf("export async function runPublishLocal(");
  assert.ok(at > 0);
  assert.equal(
    text.slice(at).trim(),
    [
      "export async function runPublishLocal(options, { env, stdout }) {",
      "  return bind({ stage: BUILD_STAGE, env, now: Date.now })(options, { stdout });",
      "}",
    ].join("\n"),
  );
  assert.equal(text.match(/\bBUILD_STAGE\b/g).length, 2, "imported, and used here");
  assert.doesNotMatch(text, /process\.env\b/);
  assert.match(
    read("cli/src/cli.mjs"),
    /if \(isLocal\) return runPublishLocal\(options, \{ env: io\.env \?\? process\.env, stdout \}\);/,
  );
});

test("the shared modes and checks are written once", () => {
  assert.deepEqual(naming(/0o2750/), [SHARED]);
  assert.deepEqual(naming(/\b0o640\b/), [SHARED]);
  assert.doesNotMatch(read(HANDOVER), /delivery-receipt/);
});
