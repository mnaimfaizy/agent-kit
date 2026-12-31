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
const TOKEN = "cli/src/security/app-token.mjs";
const EXEC = "cli/src/exec.mjs";
const SHARED = "cli/src/security/local-request.mjs";
const HANDOVER = "cli/src/factory/run/confidential-handover.mjs";
const EVIDENCE = "cli/src/factory/security/host-run.mjs";
const PROOF = "cli/src/factory/security/host-package-proof.mjs";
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
  for (const path of [HANDOVER, SHARED, EXEC, "cli/src/security/sealed-run.mjs"]) {
    assert.ok(ENGINE.includes(path), `${path} is found`);
  }
  for (const path of [COMMAND, TOKEN, "cli/src/security/publisher.mjs", "cli/src/cli.mjs"]) {
    assert.ok(!ENGINE.includes(path), path);
  }
});

// `AGENT_KIT_APP_PRIVATE_KEY` is the Factory's other App, which the engine rightly names.
const ONLY_THE_PUBLISHERS = [
  /publish-local/,
  /local-publisher/,
  /\/app-token\.mjs/,
  /access_tokens/,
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

// The transfer's own `identities` option and the word "installation" in a comment are rightful.
const SETTINGS_READ = [
  /\bsettings\??\.(?:key|identities|installation|checkpoints)\b/,
  /\{[^{}]*\b(?:key|identities|installation|checkpoints)\b[^{}]*\}\s*=\s*[\w.]*settings\b/i,
  /\bsettings\??(?:\.)?\[/,
  /\.(?:identities|installation|checkpoints)\b/,
  /["'](?:identities|installation|checkpoints)["']/,
  /\bcheckpoints\b/,
];
test("no module of theirs reads the settings' key, identities, installation or Checkpoint folder", () => {
  for (const form of SETTINGS_READ) {
    assert.deepEqual(
      ENGINE.filter((path) => form.test(code(path))),
      [],
      String(form),
    );
  }
  for (const text of [
    "read(settings.key)",
    "host.settings?.identities",
    "const { spool, key } = settings;",
    "const { installation: id } = host.settings;",
    'settings["key"]',
    "given.checkpoints",
    'value["installation"]',
  ]) {
    assert.ok(
      SETTINGS_READ.some((form) => form.test(text)),
      text,
    );
  }
});

test("only the CLI's dispatch imports the command, and only the two accounts' modules what they share", () => {
  assert.deepEqual(naming(/from "[^"]*\/local-publisher\.mjs"/), ["cli/src/cli.mjs"]);
  assert.deepEqual(naming(/from "[^"]*\/app-token\.mjs"/), [COMMAND]);
  const sharing = [HANDOVER, PROOF, EVIDENCE, COMMAND];
  assert.deepEqual(naming(/from "[^"]*\/local-request\.mjs"/), sharing);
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
      "export async function runPublishLocal(options, { env, stdout, signal }) {",
      "  const run = bind({",
      "    stage: BUILD_STAGE,",
      "    env,",
      "    now: Date.now,",
      "    fetch: globalThis.fetch,",
      "    start: startLocalPublisher,",
      "    limit: PUBLISHER_LIMIT_MS,",
      "  });",
      "  return run(options, { stdout, signal });",
      "}",
    ].join("\n"),
  );
  assert.equal(text.match(/\bBUILD_STAGE\b/g).length, 2, "imported, and used here");
  assert.doesNotMatch(text, /process\.env\b/);
  assert.match(
    read("cli/src/cli.mjs"),
    /return await runPublishLocal\(options, \{ env: io\.env \?\? process\.env, stdout, signal \}\);/,
  );
});

test("the publisher is this package's own command, with no shell and the environment it is given", () => {
  assert.deepEqual(naming(/\bpublisherModule\b/), [EXEC]);
  assert.deepEqual(naming(/\bstartLocalPublisher\b/), [EXEC, COMMAND]);
  const text = code(EXEC);
  assert.match(
    text,
    /const PACKAGE_BIN = fileURLToPath\(new URL\("\.\.\/bin\/agent-kit\.mjs", import\.meta\.url\)\);/,
  );
  assert.equal(text.match(/\bPACKAGE_BIN\b/g).length, 2);
  const at = text.indexOf("export function startLocalPublisher(");
  const body = text.slice(at, text.indexOf("\n}\n", at));
  assert.match(body, /\(\{ args, env, cwd \}, publisherModule = PACKAGE_BIN\) \{/);
  assert.match(
    body,
    /spawnChild\(process\.execPath, \[publisherModule, "security", "publish", \.\.\.args\], \{\s*cwd,\s*env,\s*shell: false,\s*detached: true,/,
  );
  assert.match(body, /stdio: \["ignore", "pipe", "ignore"\]/);
  assert.doesNotMatch(body, /process\.env/);
});

test("the publisher gets two variables, and only this command ends its group", () => {
  const text = code(COMMAND);
  assert.match(text, /env: \{ \[TOKEN_VAR\]: token, \[IDENTITIES_VAR\]: secrets\.identities \},/);
  assert.deepEqual(text.match(/process\.kill\(.*/g), ['process.kill(-child.pid, "SIGKILL");']);
  assert.match(text, /const PUBLISHER_LIMIT_MS = 30 \* 60 \* 1000;/);
});

test("the token's module writes, prints and starts nothing", () => {
  const imports = [...read(TOKEN).matchAll(/^import .* from "([^"]+)";$/gm)].map(
    ([, from]) => from,
  );
  assert.deepEqual(imports, ["node:crypto", "./publisher.mjs"]);
  assert.doesNotMatch(code(TOKEN), /\bprocess\b|\bconsole\b|\bimport\(|\bcause\b/);
});

test("the shared modes and checks are written once", () => {
  assert.deepEqual(naming(/0o2750/), [SHARED]);
  assert.deepEqual(naming(/\b0o640\b/), [SHARED]);
  assert.doesNotMatch(read(HANDOVER), /delivery-receipt/);
});
