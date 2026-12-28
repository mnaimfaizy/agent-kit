// `agent-kit security start-check` as a caller sees it: its options, the
// token's file, the job's own values, its one line and its exit code, and that
// `security publish` is still parsed as its own. Integration: it writes tokens
// made for the run into a temporary folder and starts the bin twice.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { main } from "../cli/src/cli.mjs";
import { readStartToken, startJob } from "../cli/src/security/start-proof.mjs";
import {
  JOB,
  REASONS,
  SUBJECT,
  fieldsAt,
  makeKey,
  serving,
  showsToken,
  tokenOf,
  trapRealFetch,
} from "./start-proof-fixtures.mjs";

trapRealFetch();

const BIN = fileURLToPath(new URL("../cli/bin/agent-kit.mjs", import.meta.url));
const KEY = makeKey();
const DIR = mkdtempSync(join(tmpdir(), "start-proof-"));
after(() => rmSync(DIR, { recursive: true, force: true }));

let files = 0;
function write(content, mode = 0o600) {
  files += 1;
  const path = join(DIR, `file-${files}`);
  writeFileSync(path, content, { mode });
  return path;
}
const eventOf = (defaultBranch) =>
  JSON.stringify({ inputs: {}, repository: { default_branch: defaultBranch } });
const ENV = Object.freeze({
  GITHUB_REPOSITORY_ID: JOB.repositoryId,
  GITHUB_RUN_ID: JOB.runId,
  GITHUB_RUN_ATTEMPT: JOB.runAttempt,
  GITHUB_EVENT_PATH: write(eventOf(JOB.defaultBranch)),
});
const goodToken = () => tokenOf(KEY, fieldsAt(Date.now()));
const argvOf = (path, change = {}) =>
  Object.entries({ "token-file": path, ...SUBJECT, ...change }).flatMap(([name, value]) =>
    value === undefined ? [] : [`--${name}`, value],
  );

const LINES = new Set(
  ["proven", "refused usage", ...REASONS.map((r) => `refused ${r}`)].map(
    (word) => `security start-check: ${word}`,
  ),
);

/** Runs the command and gives its exit and its line, or a fixed complaint in place of the line. */
async function run(args, { env = ENV, fetch = serving([KEY.jwk]), token } = {}) {
  const out = [];
  const err = [];
  const exit = await main(["security", "start-check", ...args], {
    cwd: DIR,
    env,
    fetch,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
  });
  if (token !== undefined) assert.ok(!showsToken([...out, ...err], token), "no token value shows");
  assert.equal(err.length, 0, "nothing on stderr");
  assert.equal(out.length, 1, "one line on stdout");
  return { exit, line: LINES.has(out[0]) ? out[0] : "a line outside the fixed list" };
}
const refused = (word, exit = 20) => ({ exit, line: `security start-check: refused ${word}` });

describe("security start-check", () => {
  it("exits 0 for a token that holds, and leaves its file as it was", async () => {
    const token = goodToken();
    const path = write(token);
    const seen = [];
    const got = await run(argvOf(path), { token, fetch: serving([KEY.jwk], seen) });
    assert.deepEqual(got, { exit: 0, line: "security start-check: proven" });
    assert.equal(seen.length, 1);
    assert.ok(readFileSync(path, "utf8") === token, "the file is unchanged");
  });

  it("exits 20 with one fixed word for a token of another run, head or key", async () => {
    const token = goodToken();
    const path = write(token);
    const other = { ...ENV, GITHUB_RUN_ID: "8800900101" };
    assert.deepEqual(await run(argvOf(path), { token, env: other }), refused("run"));
    const head = argvOf(path, { head: "ab".repeat(20) });
    assert.deepEqual(await run(head, { token }), refused("audience"));
    const fetch = serving([makeKey().jwk]);
    assert.deepEqual(await run(argvOf(path), { token, fetch }), refused("key-missing"));
    assert.ok(readFileSync(path, "utf8") === token, "the file is unchanged");
  });

  it("refuses an expired token, however new it is", async () => {
    const now = Math.floor(Date.now() / 1000);
    const fields = { ...fieldsAt(Date.now()), iat: now - 5, exp: now - 1 };
    const token = tokenOf(KEY, fields);
    assert.deepEqual(await run(argvOf(write(token)), { token }), refused("time"));
  });

  it("refuses a second attempt that the job also names", async () => {
    const token = tokenOf(KEY, { ...fieldsAt(Date.now()), run_attempt: "2" });
    const env = { ...ENV, GITHUB_RUN_ATTEMPT: "2" };
    assert.deepEqual(await run(argvOf(write(token)), { token, env }), refused("attempt"));
  });

  it("does not print an exception that holds the token", async () => {
    const token = goodToken();
    const fetch = async () => {
      throw new Error(token);
    };
    const got = await run(argvOf(write(token)), { token, fetch });
    assert.deepEqual(got, refused("keys-unreadable"));
  });

  it("exits 2 when an option is missing, given twice or malformed, and asks for no key", async () => {
    const path = write(goodToken());
    const whole = argvOf(path);
    const cases = [
      ["publish", ...whole],
      ["start-check", ...whole],
      [...whole, "--kind", "workflow"],
    ];
    for (const name of ["token-file", ...Object.keys(SUBJECT)]) {
      cases.push(argvOf(path, { [name]: undefined }));
      cases.push(argvOf(path, { [name]: "" }));
      const at = whole.indexOf(`--${name}`);
      cases.push([...whole, ...whole.slice(at, at + 2)]);
      cases.push([...argvOf(path, { [name]: undefined }), `--${name}`]);
    }
    for (const change of [
      { "token-file": "relative-token" },
      { issue: "#1" },
      { issue: "01" },
      { claim: "a\nb" },
      { head: "main" },
      { base: "AB".repeat(20) },
    ]) {
      cases.push(argvOf(path, change));
    }
    const seen = [];
    for (const [i, args] of cases.entries()) {
      const got = await run(args, { fetch: serving([KEY.jwk], seen) });
      assert.deepEqual(got, refused("usage", 2), `case ${i}`);
    }
    assert.equal(seen.length, 0);
  });

  it("keeps its exit code when stdout fails", async () => {
    const stdout = () => {
      throw new Error("closed");
    };
    const io = { cwd: DIR, env: ENV, fetch: serving([KEY.jwk]), stdout, stderr: () => {} };
    const args = argvOf(write(goodToken()));
    assert.equal(await main(["security", "start-check", ...args], io), 0);
    const env = { ...ENV, GITHUB_RUN_ID: "8800900101" };
    assert.equal(await main(["security", "start-check", ...args], { ...io, env }), 20);
  });
});

describe("the token's file", () => {
  it("is refused when it is missing, a link, a folder, a FIFO or too large", async (t) => {
    const target = write(goodToken());
    const link = join(DIR, "link");
    symlinkSync(target, link);
    const folder = join(DIR, "folder");
    mkdirSync(folder);
    const cases = [join(DIR, "missing"), link, folder, write("A".repeat(16_385))];
    const fifo = join(DIR, "fifo");
    if (spawnSync("mkfifo", [fifo]).status === 0) cases.push(fifo);
    else t.diagnostic("no mkfifo here: the FIFO case did not run");
    if (process.getuid?.() !== 0) {
      const closed = write(goodToken());
      chmodSync(closed, 0o000);
      cases.push(closed);
    }
    for (const [i, path] of cases.entries()) {
      assert.deepEqual(await run(argvOf(path)), refused("token-unreadable"), `case ${i}`);
    }
  });

  it("holds the token and nothing else, not even a line feed", async () => {
    const token = goodToken();
    for (const text of [`${token}\n`, "", `\ufeff${token}`]) {
      const got = await run(argvOf(write(text)), { token });
      assert.deepEqual(got, refused("token-malformed"));
    }
    assert.ok(readStartToken(write(token)) === token, "it is read as it is");
  });
});

describe("the job's own values", () => {
  it("come from the environment and the event's file", () => {
    const job = startJob(ENV);
    assert.deepEqual(Object.keys(job), Object.keys(JOB));
    for (const name of Object.keys(JOB)) assert.ok(job[name] === JOB[name], name);
    assert.ok(Object.isFrozen(startJob(ENV)));
  });

  it("fail the proof when one is missing or malformed", async () => {
    const token = goodToken();
    const path = write(token);
    const event = (text) => ({ GITHUB_EVENT_PATH: write(text) });
    const changes = [
      ...["", "0", "01", "x", "1\n", "9007199254740993", undefined].flatMap((value) => [
        { GITHUB_REPOSITORY_ID: value },
        { GITHUB_RUN_ID: value },
        { GITHUB_RUN_ATTEMPT: value },
      ]),
      { GITHUB_EVENT_PATH: undefined },
      { GITHUB_EVENT_PATH: "" },
      { GITHUB_EVENT_PATH: join(DIR, "no-event") },
      { GITHUB_EVENT_PATH: DIR },
      event(""),
      event("[]"),
      event("{}"),
      event(`{"repository":null}`),
      event(`{"repository":{}}`),
      event(eventOf("")),
      event(eventOf(7)),
      event(eventOf(["trunk"])),
      event(eventOf("a b")),
      event(eventOf("trunk\n")),
      event(`{"repository":{"default_branch":"other","default_branch":"trunk"}}`),
    ];
    for (const [i, change] of changes.entries()) {
      const got = await run(argvOf(path), { token, env: { ...ENV, ...change } });
      assert.deepEqual(got, refused("job-unknown"), `case ${i}`);
    }
  });

  it("decide which branch the token must name", async () => {
    const token = goodToken();
    const env = { ...ENV, GITHUB_EVENT_PATH: write(eventOf("other")) };
    assert.deepEqual(await run(argvOf(write(token)), { token, env }), refused("ref"));
  });
});

describe("security publish beside it", () => {
  it("is still parsed as its own command, with its own line and exit code", async () => {
    const path = write(goodToken());
    for (const args of [
      [],
      ["publish"],
      ["publish", "start-check"],
      ["publish", ...argvOf(path)],
      [...argvOf(path), "start-check"],
      ["start-checks"],
    ]) {
      const out = [];
      const err = [];
      const io = { cwd: DIR, env: ENV, stdout: (s) => out.push(s), stderr: (s) => err.push(s) };
      assert.equal(await main(["security", ...args], io), 2);
      assert.ok(out.join("|") === "security publish: refused usage", "the publisher's own line");
      assert.equal(err.length, 0);
    }
  });
});

describe("security publish with its own options", () => {
  it("reaches the build's stage, as before", async () => {
    const names = ["policy-file", "execution-file", "transfer", "tool", "checkpoints", "receipt"];
    const args = names.flatMap((name) => [`--${name}`, join(DIR, `no-${name}`)]);
    const out = [];
    const io = { cwd: DIR, env: ENV, stdout: (s) => out.push(s), stderr: (s) => out.push(s) };
    assert.equal(await main(["security", "publish", ...args, "--not-after", "1"], io), 1);
    assert.ok(out.join("|") === "security publish: refused dormant", "the publisher's own line");
  });
});

describe("the bin", () => {
  // A child has its own `fetch`, so only calls that end before the key list run here.
  const start = (args) =>
    spawnSync(process.execPath, [BIN, "security", "start-check", ...args], {
      cwd: DIR,
      env: { PATH: process.env.PATH, ...ENV },
      encoding: "utf8",
      timeout: 60_000,
    });

  it("exits 2 for a usage error and 20 for a token that is not there", () => {
    const usage = start([]);
    assert.equal(usage.status, 2);
    assert.ok(usage.stdout === "security start-check: refused usage\n", "its one line");
    assert.equal(usage.stderr.length, 0);
    const missing = start(argvOf(join(DIR, "missing")));
    assert.equal(missing.status, 20);
    assert.ok(
      missing.stdout === "security start-check: refused token-unreadable\n",
      "its one line",
    );
    assert.equal(missing.stderr.length, 0);
  });
});
