// The tool's sources, read as files: what they import, which processes they
// start, that one constant names the place and nothing else can, the copied
// helpers, and the two schemas.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CREDENTIAL_VARS } from "../cli/src/deep-scan/credential.mjs";
import {
  RECORDS_TOKEN_VAR,
  S3_KEY_ID_VAR,
  S3_SECRET_VAR,
  TOKEN_VAR,
} from "../cli/src/factory/run/secrets.mjs";
import { problems } from "../cli/src/harness/custom/schema.mjs";
import { resultLine } from "./host-package.mjs";
import { SECRET_NAMES } from "./host-start.mjs";

const read = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const code = (source) => source.replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
const TOOL = code(read("./host-package.mjs"));
const APPROVAL = code(read("./host-approval.mjs"));
const VERIFIER = read("./verify-cli-package.mjs");
const START = code(read("./host-start.mjs"));
const STARTER = read("../cli/src/host-starter.mjs");

const imports = (source) =>
  Object.fromEntries(
    [...source.matchAll(/^import\s+\{([^}]*)\}\s+from\s+"([^"]+)";/gms)].map((m) => [
      m[2],
      m[1]
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean)
        .sort(),
    ]),
  );
const local = (source) =>
  Object.fromEntries(Object.entries(imports(source)).filter(([from]) => !from.startsWith("node:")));

test("the tool and the approval module import built-ins and these modules of the clone alone", () => {
  assert.deepEqual(local(TOOL), {
    "./candidate-manifest.mjs": ["serialise"],
    "./consumer-compatibility.mjs": ["canFetchLazily", "checkConsumer"],
    "./host-approval.mjs": ["readApproval"],
    "./host-start.mjs": ["SECRET_NAMES", "forbiddenVariable", "readSecrets", "startProgram"],
    "../cli/src/host-starter.mjs": ["STARTER_VAR"],
    "./verify-cli-package.mjs": ["Refusal", "checkRootOwned", "execute", "readOwnCommit"],
  });
  assert.deepEqual(local(APPROVAL), {
    "../cli/src/harness/custom/schema.mjs": ["problems"],
    "./candidate-manifest.mjs": ["serialise"],
    "./verify-cli-package.mjs": ["Refusal as VerifierRefusal", "readExpected"],
  });
  for (const source of [TOOL, APPROVAL]) {
    assert.equal(
      [...source.matchAll(/^\s*import\b/gm)].length,
      Object.keys(imports(source)).length,
    );
    assert.doesNotMatch(source, /\bimport\s*\(|\brequire\b|createRequire|\beval\b|new Function/);
    assert.doesNotMatch(source, /node:vm|node:worker_threads|node:cluster|node:os|node:module/);
    assert.doesNotMatch(source, /node:http|node:https|node:net|node:dns|\bfetch\(/);
  }
});

test("they write nothing but the tool's temporary folder", () => {
  const writes =
    /(?<![.\w])(writeFile\w*|appendFile\w*|rename\w*|unlink\w*|chmod\w*|chown\w*|copyFile\w*|cpSync|symlink\w*|truncate\w*)\(/;
  assert.doesNotMatch(TOOL, writes);
  assert.doesNotMatch(APPROVAL, writes);
  assert.deepEqual(
    [...TOOL.matchAll(/(?<![.\w])(mkdirSync|mkdtempSync|rmSync)\(([^,)]*)/g)].map((m) => m[2]),
    ["join(TEMP_ROOT", "home", "temp"],
  );
});

test("the tool starts git and release-approval.mjs, neither through a shell, with PATH and HOME", () => {
  assert.equal(
    [...TOOL.matchAll(/(?<![.\w])(spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\(/g)]
      .length,
    2,
  );
  assert.match(TOOL, /spawnSync\(\s*git,\s*\[/);
  assert.match(TOOL, /spawnSync\(node, \[script, "check", \.\.\.flags, folder\], \{/);
  assert.equal([...TOOL.matchAll(/env: childEnv\(home\)/g)].length, 2);
  assert.doesNotMatch(TOOL, /shell:/);
  assert.doesNotMatch(APPROVAL, /child_process|\bprocess\b/);
  const subcommands = [...TOOL.matchAll(/\btext\(\[\s*"([^"]+)"|\bgit\(\w+, \["([^"-][^"]*)"/g)];
  assert.deepEqual([...new Set(subcommands.map((m) => m[1] ?? m[2]))].sort(), [
    "cat-file",
    "for-each-ref",
    "rev-parse",
  ]);
  assert.match(TOOL, /const ancestry = \["merge-base", "--is-ancestor",/);
});

test("one constant names the place, and no argument, variable or file does", () => {
  assert.deepEqual(
    [...TOOL.matchAll(/"(\/(?:opt|etc|var|home|srv|usr)[^"]*)"/g)].map((m) => m[1]),
    ["/opt/agent-kit-confidential"],
  );
  assert.equal([...TOOL.matchAll(/\bPLACE\b/g)].length, 2);
  assert.match(TOOL, /place = PLACE,/);
  assert.match(TOOL, /await createHostPackage\(\)\(process\.argv\.slice\(2\)\);/);
  // PATH for the check, and the whole environment for the program it starts.
  assert.deepEqual(
    [...TOOL.matchAll(/process\.env\b(\.\w+)?/g)].map((m) => m[0]),
    ["process.env.PATH", "process.env"],
  );
  assert.match(TOOL, /env = process\.env,/);
  assert.doesNotMatch(START, /process\.env|\/opt/);
  assert.doesNotMatch(APPROVAL, /process\.env|\/opt/);
});

test("only test files and fixtures use the factory", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const users = ["", "../cli/src/", "../cli/bin/"].flatMap((folder) =>
    readdirSync(`${here}${folder}`, { recursive: true })
      .filter((name) => name.endsWith(".mjs"))
      .filter((name) =>
        readFileSync(`${here}${folder}${name}`, "utf8").includes("createHostPackage"),
      )
      .map((name) => `${folder}${name}`),
  );
  assert.deepEqual(users.sort(), [
    "host-package-child.mjs",
    "host-package-entry-hook.mjs",
    "host-package.mjs",
    "host-package.static.test.mjs",
  ]);
});

// The text of a top-level `const NAME = ...;` or `function NAME(...) {...}`.
function definition(source, name) {
  const constant = new RegExp(`^const ${name} = [\\s\\S]*?;$`, "m").exec(source);
  if (constant) return constant[0];
  const start = source.search(new RegExp(`^function ${name}\\(`, "m"));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
}

test("the helpers copied from the verifier and the approval tool are equal to their own", () => {
  const tool = read("./host-package.mjs");
  for (const name of ["TEMP_ROOT", "SEARCH", "SEARCH_PATH", "childEnv", "onPath"]) {
    assert.equal(definition(tool, name), definition(VERIFIER, name), name);
  }
  assert.equal(
    definition(read("./host-approval.mjs"), "LOGIN"),
    definition(read("./release-approval.mjs"), "LOGIN"),
  );
});

test("each object of both schemas requires all its keys and allows no other", () => {
  const walk = (schema, path) => {
    if (schema.type === "object") {
      assert.equal(schema.additionalProperties, false, path);
      assert.deepEqual(schema.required, Object.keys(schema.properties), path);
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) walk(sub, `${path}.${key}`);
  };
  for (const name of ["host-candidate-approval", "host-package-result"]) {
    walk(JSON.parse(read(`./${name}.schema.json`)), name);
  }
});

test("the result schema takes the tool's line and no other key", () => {
  const schema = JSON.parse(read("./host-package-result.schema.json"));
  const value = JSON.parse(
    resultLine({
      archiveSha256: "a".repeat(64),
      package: "candidate",
      product: { name: "n", version: "1.0.0" },
      expectedSha256: "b".repeat(64),
      approvalSha256: "c".repeat(64),
      verifierCommit: "d".repeat(40),
      consumerCommit: "e".repeat(40),
      packageRoot: "/x",
    }),
  );
  assert.deepEqual(problems(schema, value), []);
  assert.deepEqual(problems(schema, { ...value, consumer_commit: null }), []);
  for (const change of [{ extra: 1 }, { kind: "x" }, { consumer_commit: "x" }]) {
    assert.notDeepEqual(problems(schema, { ...value, ...change }), []);
  }
});

test("the shipped entry prints one line of the tool's own form for a refusal", () => {
  assert.match(TOOL, /super\(`host-package: refused \$\{reason\}: \$\{line\}`\);/);
  assert.match(TOOL, /new HostRefusal\("internal", "unexpected error"\)/);
});

test("the secrets' names are what the code knows and the manager's token", () => {
  assert.deepEqual(
    [...SECRET_NAMES].sort(),
    [
      TOKEN_VAR,
      ...CREDENTIAL_VARS,
      RECORDS_TOKEN_VAR,
      S3_KEY_ID_VAR,
      S3_SECRET_VAR,
      "OP_SERVICE_ACCOUNT_TOKEN",
    ].sort(),
  );
});

test("the start module takes built-ins alone and starts one program, without a shell", () => {
  assert.deepEqual(local(START), {});
  assert.doesNotMatch(START, /\bimport\s*\(|\brequire\b|createRequire|\beval\b|new Function/);
  assert.equal([...START.matchAll(/(?<![.\w])spawn\w*\(|(?<![.\w])(exec\w*|fork)\(/g)].length, 1);
  assert.match(
    START,
    /spawn\(node, args, \{ env, shell: false, stdio: "inherit", detached: true \}\);/,
  );
  assert.doesNotMatch(START, /console\.|process\.std(out|err)|writeFile|appendFile/);
});

test("the module that watches the starter names neither command, also not in a comment", () => {
  assert.doesNotMatch(STARTER, /factory\s*run|publish|engine/i);
  assert.doesNotMatch(STARTER, /^import\b/m);
});
