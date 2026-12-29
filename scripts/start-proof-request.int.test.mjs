// The Start proof's way through the confidential audit workflow, with its own
// scripts: the request with its audience, the lock, the unlock and the check.
// curl and the CLI's fetch are stand-ins; openssl, jq and the check are real.
// Every key and token is made for the run, and no failing test shows one.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { main } from "../cli/src/cli.mjs";
import { startAudience, startSubjectFits } from "../cli/src/security/start-proof.mjs";
import {
  holdsAny,
  kept,
  parseWorkflow,
  runStep,
  runner,
  standIn,
  stepNamed,
} from "./security-confidential-fixtures.mjs";
import {
  JOB,
  SUBJECT,
  fieldsAt,
  makeKey,
  serving,
  showsToken,
  tokenOf,
  trapRealFetch,
} from "./start-proof-fixtures.mjs";

trapRealFetch();

const WF = parseWorkflow();
const INPUTS = stepNamed(WF, "start", "Check the inputs");
const LOCK = stepNamed(WF, "start", "Ask for the identity token and lock it");
const UNLOCK = stepNamed(WF, "audit", "Unlock the identity token");
const CHECK = stepNamed(WF, "audit", "Check the Start proof");
const REMOVE = stepNamed(WF, "audit", "Remove the identity token");
const BIN = fileURLToPath(new URL("../cli/bin/agent-kit.mjs", import.meta.url));

const KEY = makeKey();
const TOKEN = tokenOf(KEY, fieldsAt(Date.now()));
const START_KEY = randomBytes(32).toString("hex");
const BEARER = randomBytes(24).toString("base64url");
const URL_BASE = "https://token.example.invalid/request?api-version=2.0";
const SUBJECT_ENV = {
  ISSUE: SUBJECT.issue,
  CLAIM: SUBJECT.claim,
  HEAD_SHA: SUBJECT.head,
  BASE_SHA: SUBJECT.base,
};
const secrets = [TOKEN, START_KEY, BEARER];

/** A runner whose curl keeps its arguments and its input, and answers with `answer`. */
function asking({ answer = JSON.stringify({ count: 1, value: TOKEN }), exit = 0 } = {}) {
  const at = runner();
  const file = (name) => join(at.root, name);
  writeFileSync(file("answer"), answer);
  standIn(
    at,
    "curl",
    `printf '%s\\n' "$@" > "${file("args")}"; cat > "${file("stdin")}"\n` +
      `echo "curl says $(cat "${file("answer")}")" >&2; cat "${file("answer")}"; exit ${exit}`,
  );
  return { at, args: () => kept(file("args")), stdin: () => kept(file("stdin")) };
}

const lock = (at, env = {}) =>
  runStep(at, LOCK, {
    ...SUBJECT_ENV,
    AGENT_KIT_START_KEY: START_KEY,
    GITHUB_REPOSITORY_ID: JOB.repositoryId,
    ACTIONS_ID_TOKEN_REQUEST_URL: URL_BASE,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: BEARER,
    ...env,
  });
const unlock = (at, locked, key = START_KEY) =>
  runStep(at, UNLOCK, { AGENT_KIT_START_KEY: key, LOCKED_TOKEN: locked });
const tokenFile = (at) => join(at.temp, "start-token");

function assertQuiet(run, line) {
  assert.equal(run.code, 1);
  assert.ok(run.written === "", "it hands nothing on");
  assert.ok(run.log === `${line}\n`, "it prints its one fixed line");
}
const NO_TOKEN = "::error title=No identity token::GitHub gave this job no identity token.";
const NO_KEY =
  "::error title=No start key::The AGENT_KIT_START_KEY secret must be exactly 64 characters, 0-9 and a-f.";

/** The start-check of the CLI over the runner's token file, with a stand-in for GitHub's keys. */
async function startCheck(at) {
  const event = join(at.root, "event.json");
  writeFileSync(event, JSON.stringify({ repository: { default_branch: JOB.defaultBranch } }));
  const lines = [];
  const { issue, claim, head, base } = SUBJECT;
  const args = ["--token-file", tokenFile(at), "--issue", issue, "--claim", claim];
  const code = await main(["security", "start-check", ...args, "--head", head, "--base", base], {
    cwd: at.work,
    env: {
      GITHUB_REPOSITORY_ID: JOB.repositoryId,
      GITHUB_RUN_ID: JOB.runId,
      GITHUB_RUN_ATTEMPT: JOB.runAttempt,
      GITHUB_EVENT_PATH: event,
    },
    stdout: (line) => lines.push(line),
    stderr: (line) => lines.push(line),
    fetch: serving([KEY.jwk]),
  });
  return { code, lines };
}

describe("the request", () => {
  it("asks once, with the audience the check expects, and its key in no argument", () => {
    const { at, args, stdin } = asking();
    const run = lock(at);
    assert.equal(run.code, 0);
    const given = args().split("\n").slice(0, -1);
    const audience = startAudience(JOB.repositoryId, SUBJECT);
    assert.ok(given.includes(`${URL_BASE}&audience=${audience}`), "the address and the audience");
    assert.equal(given.filter((a) => a.startsWith("https:")).length, 1);
    assert.ok(!holdsAny(args(), secrets), "no argument holds a key");
    assert.ok(stdin() === `header = "Authorization: bearer ${BEARER}"\n`, "its input holds it");
    for (const limit of ["--connect-timeout", "--max-time", "--retry-max-time"]) {
      assert.ok(Number(given[given.indexOf(limit) + 1]) > 0, limit);
    }
    assert.ok(!given.some((a) => /^(-L|--location|-v|--verbose|--trace.*)$/.test(a)));
  });

  it("changes its audience with each part of the subject", () => {
    const seen = new Set();
    const other = { ISSUE: "99", CLAIM: "x", HEAD_SHA: SUBJECT.base, BASE_SHA: SUBJECT.head };
    for (const [name, value] of [[], ...Object.entries(other), ["GITHUB_REPOSITORY_ID", "5"]]) {
      const { at, args } = asking();
      assert.equal(lock(at, name ? { [name]: value } : {}).code, 0);
      seen.add(/audience=(\S+)/.exec(args())[1]);
    }
    assert.equal(seen.size, 6);
  });

  it("masks the token before the lock, and shows it nowhere else", () => {
    const { at } = asking();
    const run = lock(at);
    assert.ok(run.masked.length === 1 && run.masked[0] === TOKEN, "one mask, of the token");
    assert.equal(run.log.trim().length, 0);
    assert.ok(!showsToken([run.log, run.written], TOKEN), "the token shows nowhere");
    assert.ok(!holdsAny(run.log + run.written, secrets), "nor does a key");
    // The mask stands before the first use of the value.
    const { run: script } = LOCK;
    const uses = [...script.matchAll(/"\$token"/g)].map((m) => m.index);
    const mask = script.indexOf('echo "::add-mask::$token"');
    assert.ok(mask > 0 && script.indexOf("openssl enc") > mask);
    assert.equal(uses.filter((i) => i < mask).length, 1, "only the check of its form is before it");
  });

  it("stops for a key without its form before it asks for a token", () => {
    const bad = {
      empty: "",
      short: START_KEY.slice(1),
      long: `${START_KEY}0`,
      "upper case": START_KEY.replace(/^../, "AB"),
      "another letter": START_KEY.replace(/^./, "g"),
      "a line feed": `${START_KEY}\n`,
      "two lines": `${START_KEY}\n${START_KEY}`,
    };
    for (const [label, key] of Object.entries(bad)) {
      const { at, args } = asking();
      const run = lock(at, { AGENT_KIT_START_KEY: key });
      assertQuiet(run, NO_KEY);
      assert.ok(args() === null, `${label}: curl was called`);
    }
    const { at, args } = asking();
    const run = lock(at, { AGENT_KIT_START_KEY: undefined });
    assert.ok(run.code !== 0 && run.written === "" && args() === null, "a missing key");
  });

  it("prints one fixed line for every answer that holds no token", () => {
    const value = (v) => JSON.stringify({ value: v });
    const answers = {
      "a refused request": { exit: 22 },
      "a request out of time": { exit: 28, answer: "" },
      "an empty answer": { answer: "" },
      "no JSON": { answer: `<html>${TOKEN}</html>` },
      "no value": { answer: JSON.stringify({ message: TOKEN }) },
      "a null value": { answer: value(null) },
      "a list": { answer: value([TOKEN]) },
      "a second line": { answer: value(`${TOKEN}\n::notice::x`) },
      "two parts": { answer: value(TOKEN.split(".").slice(0, 2).join(".")) },
      "two answers": { answer: value(TOKEN) + value(TOKEN) },
    };
    for (const [label, answer] of Object.entries(answers)) {
      const run = lock(asking(answer).at);
      assert.ok(run.log === `${NO_TOKEN}\n`, label);
      assertQuiet(run, NO_TOKEN);
      assert.equal(run.masked.length, 0, label);
    }
    for (const env of [
      { ACTIONS_ID_TOKEN_REQUEST_TOKEN: undefined },
      { ACTIONS_ID_TOKEN_REQUEST_URL: undefined },
      { ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'a"\nurl = "x' },
    ]) {
      const { at, args } = asking();
      assertQuiet(lock(at, env), NO_TOKEN);
      assert.ok(args() === null, "no request without its address and key");
    }
  });

  it("takes exactly the subjects the check takes", () => {
    const at = runner();
    const path = "docs/x.md";
    const rest = {
      HARNESS: "",
      MODEL: "",
      EFFORT: "",
      MODEL_INHERITED: "false",
      RUNNER_DIAGNOSTICS: "",
      EFFORT_INHERITED: "false",
      FACTORY_FLAGS: "--max-turns 1 --max-tokens 1 --scan-minutes 1",
      THREAT_MODEL_PATH: path,
      FINDINGS_LEDGER_PATH: path,
      AUDIT_PROMPT_PATH: path,
      SKILL_DIR: "s",
      REPORTING_APP_CLIENT_ID: "a",
      DESTINATION_OWNER: "a",
      DESTINATION_NAME: "a",
    };
    const names = { issue: "ISSUE", claim: "CLAIM", head: "HEAD_SHA", base: "BASE_SHA" };
    const { head } = SUBJECT;
    const values = [
      "",
      "0",
      "7",
      "07",
      "7\n",
      "-a",
      "a.b_c:d+e-f",
      "a b",
      "a/b",
      "é",
      head,
      `${head}0`,
      head.slice(1),
      head.toUpperCase(),
    ];
    for (const [part, name] of Object.entries(names)) {
      for (const [i, value] of values.entries()) {
        const fits = startSubjectFits({ ...SUBJECT, [part]: value });
        const run = runStep(at, INPUTS, { ...rest, ...SUBJECT_ENV, [name]: value });
        assert.equal(run.code === 0, fits, `${part}, value ${i + 1}`);
      }
    }
  });
});

describe("the lock", () => {
  it("hands over one line that opens to the token, which the check proves", async () => {
    const { at } = asking();
    const { locked_token: locked } = lock(at).outputs;
    assert.ok(/^[A-Za-z0-9+/]+={0,2}$/.test(locked), "one line of base64");
    const again = lock(at).outputs.locked_token;
    assert.ok(locked !== again, "a salt of its own each time");

    const to = runner();
    const run = unlock(to, locked);
    assert.equal(run.code, 0);
    assert.ok(run.written === "" && run.log.trim() === "", "it says nothing");
    assert.ok(readFileSync(tokenFile(to), "latin1") === TOKEN, "the token, with no line feed");
    assert.equal(statSync(tokenFile(to)).mode & 0o777, 0o600);
    assert.deepEqual(await startCheck(to), { code: 0, lines: ["security start-check: proven"] });
  });

  it("stops `audit` for a changed or cut ciphertext and for another key", async () => {
    const { locked_token: locked } = lock(asking().at).outputs;
    const bytes = Buffer.from(locked, "base64");
    const flipped = (i) => {
      const copy = Buffer.from(bytes);
      copy[i] ^= 1;
      return [copy.toString("base64")];
    };
    const cut = (n) => [bytes.subarray(0, n).toString("base64")];
    const otherKeys = Array.from({ length: 6 }, () => [locked, randomBytes(32).toString("hex")]);
    const cases = [
      flipped(0),
      flipped(9),
      flipped(17),
      flipped(40),
      flipped(bytes.length - 17),
      flipped(bytes.length - 1),
      cut(0),
      cut(8),
      cut(16),
      cut(32),
      cut(bytes.length - 16),
      cut(bytes.length - 1),
      [""],
      ["not base64 !"],
      [locked.slice(0, -5)],
      [locked, ""],
      ...otherKeys,
    ];
    for (const [i, [value, key]] of cases.entries()) {
      const at = runner();
      const run = unlock(at, value, key);
      if (run.code === 0) {
        // The lock has no checksum: a wrong text can open. The check stops it.
        const { code, lines } = await startCheck(at);
        assert.equal(code, 20, `case ${i}`);
        assert.ok(!showsToken(lines, TOKEN));
      } else {
        assertQuiet(run, "::error title=Not unlocked::The identity token could not be unlocked.");
        assert.ok(!existsSync(tokenFile(at)), `case ${i}: no part of it stays`);
      }
      assert.ok(!showsToken([run.log], TOKEN) && !holdsAny(run.log, secrets));
    }
  });
});

describe("the check step", () => {
  const env = (at, extra) => ({ ...SUBJECT_ENV, AGENT_KIT: join(at.bin, "kit"), ...extra });

  it("gives the CLI the subject, and stops with its exit code", () => {
    for (const [exit, outputs] of [
      [0, {}],
      [20, { refused: "reporting-eligibility" }],
      [2, {}],
      [1, {}],
      [127, {}],
    ]) {
      const at = runner();
      const args = join(at.root, "args");
      standIn(at, "kit", `printf '%s\\n' "$@" > "${args}"; exit ${exit}`);
      const run = runStep(at, CHECK, env(at));
      assert.equal(run.code, exit);
      assert.deepEqual(run.outputs, outputs);
      assert.deepEqual(kept(args).split("\n").slice(0, -1), [
        "security",
        "start-check",
        "--token-file",
        tokenFile(at),
        `--issue=${SUBJECT.issue}`,
        `--claim=${SUBJECT.claim}`,
        `--head=${SUBJECT.head}`,
        `--base=${SUBJECT.base}`,
      ]);
    }
  });

  it("the real CLI reads its options, also a Claim that starts with `-`", () => {
    const at = runner();
    standIn(at, "kit", `exec "${process.execPath}" "${BIN}" "$@"`);
    // Its form is checked before any key is fetched, so nothing reaches a network.
    writeFileSync(tokenFile(at), "x");
    const run = runStep(at, CHECK, env(at, { CLAIM: "-a--b" }));
    assert.equal(run.code, 20);
    assert.deepEqual(run.outputs, { refused: "reporting-eligibility" });
    assert.match(run.log, /^security start-check: refused (?:job-unknown|token-malformed)\n$/);
  });
});

describe("the last step", () => {
  it("removes the token's file, and is content without one", () => {
    const at = runner();
    writeFileSync(tokenFile(at), "x");
    assert.equal(runStep(at, REMOVE).code, 0);
    assert.ok(!existsSync(tokenFile(at)));
    assert.equal(runStep(at, REMOVE).code, 0);
    rmSync(at.temp, { recursive: true });
    assert.equal(runStep(at, REMOVE).code, 0);
  });
});
