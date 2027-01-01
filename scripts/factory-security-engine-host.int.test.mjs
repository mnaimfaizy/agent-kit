// What the local engine's sweep reads of its own computer before it asks for
// the security evidence: a Claim's Host run record, and the host's settings
// only when the reader is called. `agent-kit factory run --once` over a fake
// runner that plays GitHub; only the record's folder is real.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { main } from "../cli/src/cli.mjs";
import { createLocalEngine } from "../cli/src/factory/engine/local-engine.mjs";
import { stateDirOf } from "../cli/src/factory/engine/lockfile.mjs";
import { securityEvidence } from "../cli/src/factory/security/evidence.mjs";
import { evidenceHostOf } from "../cli/src/factory/run/command.mjs";
import { HOST_SETTING } from "../cli/src/factory/run/confidential-handover.mjs";
import { runFolder } from "../cli/src/factory/run/confidential-record.mjs";
import {
  renderSecurityClaimComment,
  withClaimBase,
} from "../cli/src/factory/sweep/security-hold.mjs";
import {
  BASE as HOST_BASE,
  DESTINATION,
  HEAD as HOST_HEAD,
  ISSUE,
  lookOf,
  makeHost,
  NONCE,
  PUBLISHER,
  SOURCE,
} from "./host-run-fixtures.mjs";
import { AT, CREATED, EXPIRES } from "./execution-authority-fixtures.mjs";
import { githubWith } from "./factory-security-engine-host-fixtures.mjs";
import { ENGINE_ENV } from "./factory-run-record-fixtures.mjs";

const NOW = Date.parse("2026-12-03T10:00:00Z");
const HEAD = "a1".repeat(20);
const BASE = "b2".repeat(20);

const claimBody = ({ claim = "s1", third = false } = {}) => {
  const body = renderSecurityClaimComment(
    {
      engine: "orchestrate",
      claim,
      stage: "security",
      attempt: 1,
      run: "900",
      expires: "2026-12-03T09:00:00Z",
    },
    HEAD,
  );
  return third ? withClaimBase(body, BASE) : body;
};

/** One `--once` sweep of the engine, and the lines it says about the evidence. */
async function evidenceLines(t, { body, record }) {
  const home = mkdtempSync(join(tmpdir(), "engine-host-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  if (record) {
    mkdirSync(runFolder(stateDirOf(home, "o/r"), record), { recursive: true, mode: 0o700 });
  }
  const runner = githubWith(body);
  runner.start = async () => ({ status: 0, aborted: false, stdout: Buffer.alloc(0), stderr: "" });
  const out = [];
  const files = new Map();
  await main(["factory", "run", "--once", "--repo", "o/r"], {
    cwd: process.cwd(),
    stdout: (line) => out.push(line),
    stderr: (line) => out.push(line),
    runner,
    env: {
      AGENT_KIT_GITHUB_TOKEN: `github_pat_${"a".repeat(30)}`,
      ANTHROPIC_API_KEY: "sk-ant-x",
    },
    clock: () => NOW,
    engineHost: {
      host: "alpha",
      home,
      pid: 4242,
      sleep: async () => {},
      uuid: () => "me",
      alive: () => true,
      platform: "linux",
      launch: async () => 1,
      fs: {
        mkdirSync() {},
        writeFileSync: (path, text) => files.set(path, text),
        readFileSync: (path) => files.get(path),
        rmSync: (path) => files.delete(path),
        existsSync: () => false,
        readdirSync: () => [],
        statSync: () => ({ mtimeMs: 0 }),
        chmodSync() {},
      },
    },
  });
  return out
    .join("\n")
    .split("\n")
    .filter((line) => /evidence/.test(line));
}

describe("the engine's sweep and its own computer", () => {
  it("asks about a Claim without the third line only with its Host run record", async (t) => {
    const body = claimBody();
    assert.deepEqual(await evidenceLines(t, { body }), []);
    assert.deepEqual(await evidenceLines(t, { body, record: "s1" }), [
      "security evidence: issue #7: claim-lines",
    ]);
  });

  it("reads no setting for a run that has no record", async (t) => {
    assert.deepEqual(await evidenceLines(t, { body: claimBody({ third: true }) }), [
      "security evidence: issue #7: record-missing",
    ]);
  });

  it("says one fixed line when the reader's settings are not valid", async (t) => {
    assert.deepEqual(await evidenceLines(t, { body: claimBody({ third: true }), record: "s1" }), [
      "notice #7: the security evidence could not be judged: the task waits",
    ]);
  });
});

describe("the host the engine hands to the sweep", () => {
  /** A computer with valid settings, the record and receipt of one run, and its engine. */
  function computer(t, pipeline = async () => ({})) {
    const made = makeHost(t);
    for (const name of ["spool"]) {
      mkdirSync(made.at(name));
      chmodSync(made.at(name), 0o2750);
    }
    writeFileSync(made.at("age"), "not age\n", { mode: 0o755 });
    const settings = { version: 1, spool: made.at("spool"), receipts: made.at("receipts") };
    writeFileSync(
      made.at("host.json"),
      JSON.stringify({ ...settings, publisher: PUBLISHER, age: made.at("age") }),
      { mode: 0o600 },
    );
    const engine = createLocalEngine({
      identity: "dev-user",
      pipelines: { security: pipeline },
      context: () => ({}),
    });
    const host = evidenceHostOf({
      engine,
      stateDir: made.at("state"),
      env: { [HOST_SETTING]: made.at("host.json") },
      accounts: { look: lookOf(made), qualify: () => ({ ok: true }) },
    });
    return { made, engine, host };
  }

  const judge = (host, claim) => {
    const lines = [];
    const answer = securityEvidence(
      {
        gh: () => assert.fail("GitHub is not asked"),
        wait: () => {},
        reads: {},
        now: AT + 60_000,
        log: (line) => lines.push(line),
        host,
      },
      {
        repository: "o/r",
        source: SOURCE,
        branch: "main",
        issue: ISSUE,
        claim: {
          engine: "orchestrate",
          claim,
          stage: "security",
          attempt: 1,
          run: `orc-${claim}`,
          createdAt: new Date(CREATED).toISOString(),
          expires: new Date(EXPIRES).toISOString(),
          commentId: 5,
        },
        body: withClaimBase(
          renderSecurityClaimComment(
            {
              engine: "orchestrate",
              claim,
              stage: "security",
              attempt: 1,
              run: `orc-${claim}`,
              expires: new Date(EXPIRES).toISOString(),
            },
            HOST_HEAD,
          ),
          HOST_BASE,
        ),
        head: HOST_HEAD,
        status: { targetUrl: `https://example.invalid/r#${claim}` },
        policy: { state: "confidential", destination: DESTINATION },
        carry: null,
      },
    );
    return { answer, lines };
  };

  it("reads a real record with valid settings, and gives the reader's reason", (t) => {
    const { host } = computer(t);
    const { answer } = judge(host, NONCE);
    assert.deepEqual(
      [answer.completed, answer.delivery, answer.executed, answer.reason],
      [true, "confirmed", true, "attribution-unshown"],
    );
  });

  it("knows a run that the engine still runs, without a record of it", async (t) => {
    let end;
    const { engine, host } = computer(t, () => new Promise((resolve) => (end = resolve)));
    const claim = "claim-still-running";
    assert.equal(judge(host, claim).answer.reason, "record-missing");
    engine.startStage({ issue: ISSUE, stage: "security", attempt: 1, claim });
    assert.equal(host.running(claim), true);
    assert.equal(judge(host, claim).answer.state, "wait");
    await new Promise((resolve) => setImmediate(resolve));
    end({});
    await engine.idle();
    assert.equal(host.running(claim), false);
  });
});
