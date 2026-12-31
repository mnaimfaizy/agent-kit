// The forbidden variables and the file of secrets: each form of line and of
// file that is taken, and each that is refused, which says nothing of what the
// file holds.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test as nodeTest } from "node:test";

import { SECRET_NAMES, forbiddenVariable, readSecrets, startProgram } from "./host-start.mjs";

const SKIP = process.platform !== "linux" && "the tool runs on Linux";
const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const folder = mkdtempSync(join(tmpdir(), "host-start-suite-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const CANARY = `canary-${randomBytes(12).toString("hex")}`;

class Refused extends Error {
  constructor(detail) {
    super(detail);
    this.detail = detail;
  }
}
const refuse = (detail) => {
  throw new Refused(detail);
};

let count = 0;
function file(content, mode = 0o600) {
  const path = join(folder, `file-${++count}`);
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}

function refused(path, detail) {
  assert.throws(
    () => readSecrets(path, refuse),
    (e) => {
      assert.ok(e instanceof Refused, e.stack);
      assert.equal(e.detail, detail);
      assert.ok(!e.stack.includes(CANARY));
      return true;
    },
  );
}

test("every listed name is read, with comments, empty lines and values as they stand", () => {
  const lines = SECRET_NAMES.map((name, i) => `${name}=${CANARY}-${i}`);
  const read = readSecrets(file(`# ${CANARY}\n\n${lines.join("\n")}\n`), refuse);
  assert.deepEqual(read, Object.fromEntries(SECRET_NAMES.map((n, i) => [n, `${CANARY}-${i}`])));
  // No newline at the end, and marks inside a value.
  const value = `a b=c#d'e"f \\ $X ü`;
  assert.deepEqual(readSecrets(file(`OPENAI_API_KEY=${value}`), refuse), {
    OPENAI_API_KEY: value,
  });
  assert.deepEqual(readSecrets(file(""), refuse), {});
  assert.deepEqual(readSecrets(file("", 0o400), refuse), {});
});

test("a line in any other form refuses with its number alone", () => {
  const faults = [
    `PATH=${CANARY}`,
    `NODE_OPTIONS=${CANARY}`,
    `openai_api_key=${CANARY}`,
    `OPENAI_API_KEY =${CANARY}`,
    ` OPENAI_API_KEY=${CANARY}`,
    `export OPENAI_API_KEY=${CANARY}`,
    ` # ${CANARY}`,
    CANARY,
    "OPENAI_API_KEY",
    "OPENAI_API_KEY=",
    `OPENAI_API_KEY= ${CANARY}`,
    `OPENAI_API_KEY=${CANARY} `,
    `OPENAI_API_KEY="${CANARY}"`,
    `OPENAI_API_KEY='${CANARY}'`,
    `OPENAI_API_KEY="${CANARY}`,
    `OPENAI_API_KEY=${CANARY}'`,
    `OPENAI_API_KEY=a\t${CANARY}`,
    `OPENAI_API_KEY=a\u0000${CANARY}`,
    `OPENAI_API_KEY=a\u007f${CANARY}`,
    `OPENAI_API_KEY=a\u0085${CANARY}`,
    `OPENAI_API_KEY=${CANARY}\r`,
    `# ${CANARY}\r`,
    "\r",
    `\ufeffOPENAI_API_KEY=${CANARY}`,
  ];
  for (const fault of faults) refused(file(`# first\n${fault}\n`), "line 2");
  refused(file(`\ufeff# a mark\nOPENAI_API_KEY=${CANARY}\n`), "line 1");
  refused(file(`OPENAI_API_KEY=a\n\nOPENAI_API_KEY=${CANARY}\n`), "line 3");
  const bytes = Buffer.concat([Buffer.from(`\n\n# ${CANARY} `), Buffer.from([0xc3, 0x28])]);
  refused(file(bytes), "line 3");
});

test("only a regular file of this account, without a link and for no one else, is read", () => {
  const good = file(`OPENAI_API_KEY=${CANARY}\n`);
  const link = join(folder, "link");
  symlinkSync(good, link);
  refused(link, link);
  const directory = join(folder, "directory");
  mkdirSync(directory, { mode: 0o700 });
  refused(directory, directory);
  const pipe = join(folder, "pipe");
  execFileSync("mkfifo", ["-m", "600", pipe]);
  // Nothing writes to it: an open that waited would never return.
  refused(pipe, pipe);
  refused(join(folder, "absent"), join(folder, "absent"));
  for (const mode of [0o640, 0o620, 0o610, 0o604, 0o602, 0o601]) {
    const path = file(`OPENAI_API_KEY=${CANARY}\n`, mode);
    refused(path, path);
  }
  const { getuid } = process;
  process.getuid = () => getuid() + 1;
  try {
    refused(good, good);
  } finally {
    process.getuid = getuid;
  }
});

test("the file holds 64 KiB at most", () => {
  const line = "#".repeat(64 * 1024);
  assert.deepEqual(readSecrets(file(line), refuse), {});
  const over = file(`${line}#`);
  refused(over, over);
});

test("a variable that loads code, or a secret in any letter case, is forbidden", () => {
  for (const name of ["NODE_OPTIONS", "NODE_PATH", "NODE_DEBUG", "LD_PRELOAD", "LD_"]) {
    assert.equal(forbiddenVariable({ PATH: "/bin", [name]: "" }, []), name);
  }
  for (const name of SECRET_NAMES) {
    const mixed = name[0] + name.slice(1).toLowerCase();
    for (const held of [name, name.toLowerCase(), mixed]) {
      assert.equal(forbiddenVariable({ [held]: "" }, SECRET_NAMES), held);
      assert.equal(forbiddenVariable({ [held]: "" }, []), null);
    }
  }
  const fine = { NODE_ENV: "x", XLD_A: "x", LDFLAGS: "x", AGENT_KIT_HOST_PACKAGE: "1" };
  assert.equal(forbiddenVariable({ ...fine, NODE_OPTIONS: undefined }, SECRET_NAMES), null);
});

test("after the program, or a start that failed, no stop is listened for", async () => {
  const counts = () => ["SIGTERM", "SIGINT", "SIGHUP"].map((n) => process.listenerCount(n));
  const before = counts();
  assert.equal(await startProgram(process.execPath, ["-e", "process.exit(3)"], {}), 3);
  assert.deepEqual(counts(), before);
  await assert.rejects(startProgram(join(folder, "no-node"), [], {}));
  assert.deepEqual(counts(), before);
});
