// What the engine hands to the publisher's account: the host's settings, each
// wrong alone; the request in the spool, with its files, modes and dates; and
// the policy beside it. Integration: one real child leaves the files, and each
// test works on a copy of that host.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { before, beforeEach, describe, it } from "node:test";

import {
  HOST_SETTING,
  leftLine,
  readHostSettings,
  settingsLine,
  waitsLine,
} from "../cli/src/factory/run/confidential-handover.mjs";
import { MAX_JSON } from "../cli/src/factory/run/confidential-record.mjs";
import { problems } from "../cli/src/harness/custom/schema.mjs";
import { deliveryIdentity, executionFactsFault } from "../cli/src/security/audit-delivery.mjs";
import { POLICY_PATH } from "../cli/src/security/audit-gate.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import {
  accountsOf,
  audit,
  BASE,
  confidentialOf,
  copyOf,
  makeWorld,
  requestOf,
  withHost,
} from "./confidential-audit-fixtures.mjs";
import {
  DESTINATION,
  policyText,
  PRIVATE_TEXT,
  PUBLISHER,
  SOURCE,
} from "./reporting-eligibility-fixtures.mjs";

const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const uid = process.getuid();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const modeOf = (path) => (statSync(path).mode & 0o7777).toString(8);
const signal = new AbortController().signal;
const REQUEST_SCHEMA = json(
  new URL("../cli/local-publication-request.schema.json", import.meta.url),
);

/** One host whose audit has ended, with nothing handed over yet. */
let ended;
before(async () => {
  ended = withHost(makeWorld({ report: fixture("pr-clean") }));
  const { answer } = await audit(ended);
  assert.equal(answer.admitted, true);
});

let world;
let lines;
const at = (...names) => join(world.root, ...names);
const request = (...names) => at("spool", requestOf(world.claim), ...names);
const recordPath = () => at("state", "confidential", world.claim, "record.json");
const leftPath = (name) => at("state", "confidential", world.claim, name);
const rewrite = (path, change) => writeFileSync(path, JSON.stringify(change(json(path))));
const settings = (over) => rewrite(at("host.json"), (old) => ({ ...old, ...over }));
const confidential = (over = {}) =>
  confidentialOf(world, { log: (line) => lines.push(line), now: () => NOW, ...over });
beforeEach(() => {
  assert.deepEqual(readdirSync(ended.at("spool")), [], "each test works on its own copy");
  world = copyOf(ended);
  lines = [];
});

/** An `accounts` that shows one path in another way. */
function showing(path, change) {
  const { look, qualify } = accountsOf(world.root);
  return {
    ...accountsOf(world.root),
    qualify,
    look: (seen, info) => ({ ...look(seen, info), ...(seen === path ? change : {}) }),
  };
}

describe("the host's settings", () => {
  const FILE = HOST_SETTING;
  const link = (name) => {
    renameSync(at(name), at(`real-${name}`));
    symlinkSync(at(`real-${name}`), at(name));
  };
  const here = (name) => relative(process.cwd(), at(name));
  /** Each breaks one thing, and may give the accounts or the environment to see it with. */
  const WRONG = {
    "no variable": [FILE, () => ({ env: {} })],
    "a path that is not absolute": [FILE, () => ({ env: { [FILE]: here("host.json") } })],
    "a file that is not there": [FILE, () => rmSync(at("host.json"))],
    "a file that is a link": [FILE, () => link("host.json")],
    "a folder in its place": [
      FILE,
      () => {
        rmSync(at("host.json"));
        mkdirSync(at("host.json"));
      },
    ],
    "a file that is too large": [
      FILE,
      () =>
        writeFileSync(at("host.json"), readFileSync(at("host.json"), "utf8").padEnd(MAX_JSON + 1)),
    ],
    "a file that its group can write": [FILE, () => chmodSync(at("host.json"), 0o620)],
    "a file that everyone can write": [FILE, () => chmodSync(at("host.json"), 0o602)],
    "a file of another account": [
      FILE,
      () => ({ accounts: showing(at("host.json"), { uid: uid + 1 }) }),
    ],
    "a file of the publisher": [
      FILE,
      () => ({ accounts: showing(at("host.json"), { uid: PUBLISHER }) }),
    ],
    "text that is not JSON": [FILE, () => writeFileSync(at("host.json"), "{")],
    "a list": [FILE, () => writeFileSync(at("host.json"), "[]")],
    "a name that is not known": [FILE, () => settings({ repository: "x" })],
    "a system other than Linux": [
      FILE,
      () => ({ accounts: { ...accountsOf(world.root), platform: "darwin" } }),
    ],
    "another version": ["version", () => settings({ version: 2 })],
    "a version as text": ["version", () => settings({ version: "1" })],
    "no version": ["version", () => settings({ version: undefined })],
    "no publisher": ["publisher", () => settings({ publisher: undefined })],
    "a publisher as text": ["publisher", () => settings({ publisher: String(PUBLISHER) })],
    "root as the publisher": ["publisher", () => settings({ publisher: 0 })],
    "the engine's account as the publisher": ["publisher", () => settings({ publisher: uid })],
    "no spool": ["spool", () => settings({ spool: undefined })],
    "a spool that is not absolute": ["spool", () => settings({ spool: here("spool") })],
    "a spool that is not there": ["spool", () => rmSync(at("spool"), { recursive: true })],
    "a spool that is a link": ["spool", () => link("spool")],
    "a spool that is a file": [
      "spool",
      () => {
        chmodSync(at("brief.md"), 0o2750);
        settings({ spool: at("brief.md") });
      },
    ],
    "a spool without its group bit": ["spool", () => chmodSync(at("spool"), 0o750)],
    "a spool that everyone can read": ["spool", () => chmodSync(at("spool"), 0o2755)],
    "a spool that its group can write": ["spool", () => chmodSync(at("spool"), 0o2770)],
    "a spool of another account": [
      "spool",
      () => ({ accounts: showing(at("spool"), { uid: uid + 1 }) }),
    ],
    "no receipts": ["receipts", () => settings({ receipts: undefined })],
    "receipts that are not absolute": ["receipts", () => settings({ receipts: here("receipts") })],
    "receipts that are not there": ["receipts", () => rmSync(at("receipts"), { recursive: true })],
    "receipts that are a link": ["receipts", () => link("receipts")],
    "receipts that everyone can read": ["receipts", () => chmodSync(at("receipts"), 0o2755)],
    "receipts of the engine's account": [
      "receipts",
      () => ({ accounts: showing(at("receipts"), { uid }) }),
    ],
    "receipts of another group": [
      "receipts",
      () => ({ accounts: showing(at("receipts"), { gid: process.getgid() + 1 }) }),
    ],
    "receipts inside the spool": [
      "receipts",
      () => {
        mkdirSync(at("spool", "in"));
        chmodSync(at("spool", "in"), 0o2750);
        settings({ receipts: at("spool", "in") });
        return { accounts: showing(at("spool", "in"), { uid: PUBLISHER }) };
      },
    ],
    "a spool inside the receipts": [
      "receipts",
      () => {
        mkdirSync(at("receipts", "in"));
        chmodSync(at("receipts", "in"), 0o2750);
        settings({ spool: at("receipts", "in") });
        return { accounts: showing(at("receipts", "in"), { uid }) };
      },
    ],
    "one folder for both": [
      "receipts",
      () => {
        settings({ receipts: at("spool") });
        const { look, qualify } = accountsOf(world.root);
        let looks = 0;
        const owner = () => (looks++ === 0 ? uid : PUBLISHER);
        return {
          accounts: {
            ...accountsOf(world.root),
            qualify,
            look: (path, info) =>
              path === at("spool") ? { ...look(path, info), uid: owner() } : look(path, info),
          },
        };
      },
    ],
    "no age": ["age", () => settings({ age: undefined })],
    "an age that is not the pinned one": [
      "age",
      () => ({ accounts: { ...accountsOf(world.root), qualify: () => ({ ok: false }) } }),
    ],
  };
  for (const [what, [name, breaks]] of Object.entries(WRONG)) {
    it(`${what}: one line with the name ${name}, and nothing is handed over`, async () => {
      const { env = { [HOST_SETTING]: at("host.json") }, accounts = accountsOf(world.root) } =
        breaks() ?? {};
      assert.deepEqual(readHostSettings(env, accounts), { wrong: name });

      const { look, qualify, platform } = accounts;
      const steady = (path, info) =>
        what === "one folder for both" ? { ...look(path, info), uid } : look(path, info);
      const engine = confidential({
        env,
        accounts: { ...accountsOf(world.root), look: steady, qualify, platform },
      });
      const printed = [];
      assert.equal(await engine.prepare((line) => printed.push(line), world.run.head), null);
      assert.deepEqual(printed, [settingsLine(name)]);
      assert.match(engine.finish(world.claim), /"tokens"/, "the usage does not need the host");
      await engine.atSweep(signal);
      await engine.atSweep(signal);
      assert.deepEqual(lines, [settingsLine(name)], "once for each start of the engine");
      assert.equal(json(recordPath()).handed_over, undefined);
      for (const folder of ["spool", "real-spool"]) {
        if (!existsSync(at(folder))) continue;
        assert.deepEqual(
          readdirSync(at(folder)).filter((entry) => entry !== "in"),
          [],
        );
      }
    });
  }

  it("the first wrong one is named, in the order of the page", () => {
    const wrong = { version: 2, publisher: 0, spool: "x", receipts: "x", age: 1 };
    const right = json(at("host.json"));
    for (const name of ["version", "publisher", "spool", "receipts", "age"]) {
      settings(wrong);
      assert.deepEqual(
        readHostSettings({ [HOST_SETTING]: at("host.json") }, accountsOf(world.root)),
        { wrong: name },
      );
      wrong[name] = right[name];
    }
  });

  it("are good as page and issue ask for them, also when root owns the file", async () => {
    const env = { [HOST_SETTING]: at("host.json") };
    const good = {
      settings: {
        spool: at("spool"),
        receipts: at("receipts"),
        publisher: PUBLISHER,
        age: at("age"),
        group: statSync(at("spool")).gid,
      },
    };
    assert.deepEqual(readHostSettings(env, accountsOf(world.root)), good);
    assert.deepEqual(readHostSettings(env, showing(at("host.json"), { uid: 0 })), good);
    const engine = confidential();
    const { options } = await engine.prepare(assert.fail, world.run.head);
    assert.deepEqual(options, { agePath: at("age") });
  });

  it("asks the real check of the age binary when no test stands in for it", () => {
    const { look } = accountsOf(world.root);
    assert.deepEqual(readHostSettings({ [HOST_SETTING]: at("host.json") }, { look }), {
      wrong: "age",
    });
  });
});

describe("the request in the spool", () => {
  const execution = () => ({
    version: 1,
    source: SOURCE,
    mode: "pr",
    head: world.run.head,
    base: BASE,
    execution: `orchestrate:${SOURCE}:${world.claim}`,
  });

  it("holds the facts and the sealed report, whatever the umask", () => {
    const sealed = readFileSync(leftPath("transfer.age"));
    const handover = json(leftPath("handover.json"));
    const old = process.umask(0o077);
    try {
      confidential().finish(world.claim);
    } finally {
      process.umask(old);
    }
    assert.deepEqual(lines, []);
    assert.deepEqual(
      readdirSync(at("spool")).sort(),
      [requestOf(world.claim), "policy.json"].sort(),
    );
    assert.deepEqual(readdirSync(request()).sort(), ["facts.json", "request.json", "transfer.age"]);
    assert.equal(modeOf(request()), "2750");
    for (const name of readdirSync(request())) assert.equal(modeOf(request(name)), "640", name);
    assert.equal(modeOf(at("spool", "policy.json")), "640");
    assert.ok(sealed.equals(readFileSync(request("transfer.age"))), "the same bytes");

    const facts = json(request("facts.json"));
    assert.equal(executionFactsFault(facts), null);
    const record = json(recordPath());
    assert.deepEqual(facts, {
      version: 1,
      execution: execution(),
      destination: DESTINATION,
      key: record.transfer_key,
      run: { id: facts.run.id, attempt: 1 },
      harness: "claude-code",
      kit: record.kit,
      usage: { state: "known", tokens: handover.usage.tokens },
      handover: { state: "transfer", size: sealed.length, sha256: sha256(sealed) },
    });
    const asked = json(request("request.json"));
    assert.deepEqual(problems(REQUEST_SCHEMA, asked), []);
    assert.deepEqual(asked, {
      version: 1,
      not_after: handover.expires_at,
      files: {
        "facts.json": sha256(readFileSync(request("facts.json"))),
        "transfer.age": sha256(sealed),
      },
    });
    assert.equal(record.handed_over, true);
  });

  const tokensUnknown = () =>
    rewrite(leftPath("handover.json"), (old) => ({
      ...old,
      usage: { ...old.usage, tokens: null },
    }));
  /** What the child left, and what the request then says beside its execution. */
  const WITHOUT_REPORT = {
    "a run that says it sealed nothing": {
      change() {
        rmSync(leftPath("transfer.age"));
        rewrite(leftPath("handover.json"), (old) => ({
          ...old,
          word: "incomplete",
          ciphertext: "none",
        }));
      },
      known: true,
    },
    "a report whose bytes changed": {
      change: () => writeFileSync(leftPath("transfer.age"), "x".repeat(300)),
      known: true,
    },
    "a report that is gone": { change: () => rmSync(leftPath("transfer.age")), known: true },
    "no file that says what was left": { change: () => rmSync(leftPath("handover.json")) },
    "a file with another form": {
      change: () => rewrite(leftPath("handover.json"), (old) => ({ ...old, more: 1 })),
    },
    "a cancelled run, whatever it left": {
      change: () =>
        rewrite(recordPath(), ({ word: _, ...old }) => ({
          ...old,
          cancelled: true,
          state: "cancelled",
        })),
      cancelled: true,
    },
  };
  for (const [what, { change, known = false, cancelled = false }] of Object.entries(
    WITHOUT_REPORT,
  )) {
    it(`says that there is none after ${what}`, () => {
      const { expires_at, usage } = json(leftPath("handover.json"));
      change();
      const given = confidential().finish(world.claim);
      assert.equal(given === null, !known || cancelled);
      const facts = json(request("facts.json"));
      assert.equal(executionFactsFault(facts), null);
      assert.deepEqual(facts.handover, { state: "none" });
      assert.deepEqual(
        facts.usage,
        known ? { state: "known", tokens: usage.tokens } : { state: "unknown" },
      );
      const asked = json(request("request.json"));
      assert.deepEqual(Object.keys(asked.files), ["facts.json"]);
      assert.equal(asked.not_after, known ? expires_at : NOW + 72 * HOUR);
      assert.deepEqual(readdirSync(request()).sort(), ["facts.json", "request.json"]);
    });
  }

  it("gives the Stage the usage in a form that its release can read", () => {
    const named = { ...json(leftPath("handover.json")).usage, model: "a-model" };
    const usages = [
      [named, named],
      [
        { ...named, model: null },
        { stopped: null, tokens: named.tokens },
      ],
      [{ ...named, tokens: null }, null],
    ];
    for (const [usage, given] of usages) {
      rewrite(leftPath("handover.json"), (old) => ({ ...old, usage }));
      assert.deepEqual(JSON.parse(confidential().finish(world.claim)), given);
    }
  });

  it("says that the usage is not known when the child did not", () => {
    tokensUnknown();
    confidential().finish(world.claim);
    assert.deepEqual(json(request("facts.json")).usage, { state: "unknown" });
  });

  it("is never written twice, and one that is there is not touched", () => {
    confidential().finish(world.claim);
    writeFileSync(request("facts.json"), "the publisher is at it");
    rewrite(recordPath(), ({ handed_over: _, ...old }) => old);
    const { mtimeMs } = statSync(request());
    confidential().finish(world.claim);
    assert.equal(readFileSync(request("facts.json"), "utf8"), "the publisher is at it");
    assert.equal(statSync(request()).mtimeMs, mtimeMs);
    assert.equal(json(recordPath()).handed_over, true);
    assert.deepEqual(readdirSync(at("spool")).length, 2);
  });

  it("starts again over a half made one", () => {
    const half = at("spool", `.${requestOf(world.claim)}`);
    mkdirSync(half);
    writeFileSync(join(half, "facts.json"), "half");
    confidential().finish(world.claim);
    assert.equal(existsSync(half), false);
    assert.equal(executionFactsFault(json(request("facts.json"))), null);
  });

  describe("after a receipt", () => {
    const receipt = () => ({
      version: 1,
      delivery: deliveryIdentity(execution(), DESTINATION),
      execution: execution(),
      destination: DESTINATION,
      confirmed: NOW,
    });
    const path = () => at("receipts", requestOf(world.claim));

    it("is not written again", () => {
      writeFileSync(path(), JSON.stringify(receipt()));
      confidential().finish(world.claim);
      assert.deepEqual(readdirSync(at("spool")), []);
      assert.equal(json(recordPath()).handed_over, true);
    });

    const NONE = {
      "of another run": () => ({
        ...receipt(),
        execution: { ...execution(), execution: `orchestrate:${SOURCE}:claim-00000000` },
      }),
      "with another delivery": () => ({ ...receipt(), delivery: "0".repeat(64) }),
      "for another destination": () => ({
        ...receipt(),
        destination: DESTINATION + 1,
        delivery: deliveryIdentity(execution(), DESTINATION),
      }),
      "with a time that is none": () => ({ ...receipt(), confirmed: 1.5 }),
      "with one field more": () => ({ ...receipt(), more: 1 }),
      "that is no JSON": () => "{",
    };
    for (const [what, text] of Object.entries(NONE)) {
      it(`${what}, it is written`, () => {
        const value = text();
        writeFileSync(path(), typeof value === "string" ? value : JSON.stringify(value));
        confidential().finish(world.claim);
        assert.ok(existsSync(request("request.json")));
      });
    }

    it("of another account, it is written", () => {
      writeFileSync(path(), JSON.stringify(receipt()));
      confidential({ accounts: showing(path(), { uid }) }).finish(world.claim);
      assert.ok(existsSync(request("request.json")));
    });
  });

  it("is removed, and waits, when its folder or a file did not get its group or mode", async () => {
    const making = at("spool", `.${requestOf(world.claim)}`);
    for (const path of [making, join(making, "facts.json"), join(making, "request.json")]) {
      for (const change of [{ gid: process.getgid() + 1 }, { mode: 0o100600 }]) {
        lines = [];
        const engine = confidential({ accounts: showing(path, change) });
        engine.finish(world.claim);
        await engine.atSweep(signal);
        assert.deepEqual(lines, [waitsLine(world.claim)]);
        assert.deepEqual(readdirSync(at("spool")), ["policy.json"]);
        assert.equal(json(recordPath()).handed_over, undefined);
      }
    }
    lines = [];
    await confidential({ accounts: showing(making, { gid: -1 }) }).atSweep(signal);
    assert.deepEqual(lines, [waitsLine(world.claim)], "a sweep alone says it too");
    await confidential().atSweep(signal);
    assert.ok(existsSync(request("request.json")), "the next sweep writes it");
  });

  it("is not written while a process of the child still runs, or before the run has an end", () => {
    const old = json(recordPath());
    const [, tail] = readFileSync("/proc/self/stat", "utf8").split(/\) (?=\S+ \d+ )/);
    const child = { ...old.child, pid: process.pid, start: tail.split(" ")[19] };
    const { state: _, word: __, ended_at: ___, plaintext_gone: ____, ...open } = old;
    for (const record of [{ ...old, child }, open]) {
      writeFileSync(recordPath(), JSON.stringify(record));
      confidential().finish(world.claim);
      assert.deepEqual(readdirSync(at("spool")), []);
      assert.deepEqual(json(recordPath()), record);
    }
    assert.deepEqual(lines, []);
  });

  it("is not written while something may be left", () => {
    for (const change of [{ teardown: "unconfirmed" }, { teardown: undefined }]) {
      rewrite(recordPath(), (old) => ({ ...old, ...change }));
      lines = [];
      confidential().finish(world.claim);
      assert.deepEqual(lines, [leftLine(world.claim)]);
      assert.deepEqual(readdirSync(at("spool")), []);
    }
    rewrite(recordPath(), (old) => ({ ...old, teardown: "confirmed" }));
    mkdirSync(leftPath("plain"));
    lines = [];
    confidential().finish(world.claim);
    assert.deepEqual(lines, [leftLine(world.claim)]);
    assert.deepEqual(readdirSync(at("spool")), []);
  });
});

describe("the policy beside the requests", () => {
  const policy = () => at("spool", "policy.json");
  /** Commits another policy, or none, to the made-up default branch; gives the commit. */
  function commits(text) {
    const cwd = at("next");
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    execFileSync("/bin/cp", ["-a", world.run.options.cwd, cwd]);
    if (text === null) git("rm", "-q", POLICY_PATH);
    else writeFileSync(join(cwd, POLICY_PATH), text);
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", "next");
    const commit = git("rev-parse", "HEAD");
    return { cwd, fetchCommit: () => commit };
  }

  it("is the exact text of the default branch, and there before the request", () => {
    let seen;
    const { look, qualify } = accountsOf(world.root);
    const making = at("spool", `.${requestOf(world.claim)}`);
    confidential({
      accounts: {
        ...accountsOf(world.root),
        qualify,
        look(path, info) {
          if (path === making) seen = existsSync(policy());
          return look(path, info);
        },
      },
    }).finish(world.claim);
    assert.equal(seen, true);
    assert.equal(readFileSync(policy(), "utf8"), policyText("orchestrate"));
  });

  it("is renewed by each sweep while a request is there, and left alone without one", async () => {
    await confidential().atSweep(signal);
    const text = `${policyText("orchestrate")}\n`;
    await confidential(commits(text)).atSweep(signal);
    assert.equal(readFileSync(policy(), "utf8"), text);
    assert.equal(modeOf(policy()), "640");

    rmSync(request(), { recursive: true });
    await confidential({ fetchCommit: () => assert.fail("a fetch for nothing") }).atSweep(signal);
    assert.equal(readFileSync(policy(), "utf8"), text);
  });

  it("is fetched once in a sweep, however many requests there are", async () => {
    mkdirSync(at("spool", "a".repeat(64)));
    let fetched = 0;
    const fetchCommit = () => {
      fetched += 1;
      return world.run.head;
    };
    await confidential({ fetchCommit }).atSweep(signal);
    assert.equal(fetched, 1);
  });

  const failing = () => {
    throw new Error("no network");
  };
  const GONE = {
    "the fetch fails": () => ({ fetchCommit: failing }),
    "the commit is not there": () => ({ fetchCommit: () => "0".repeat(40) }),
    "the branch has no policy": () => commits(null),
    "the policy asks for private delivery": () => commits(PRIVATE_TEXT),
    "the policy is not valid": () => commits("{}"),
    "the policy cannot be read": () => commits("\u0000"),
  };
  for (const [what, change] of Object.entries(GONE)) {
    it(`is removed when ${what}, and the request is handed over`, async () => {
      writeFileSync(policy(), "the old keys");
      const engine = confidential(change());
      engine.finish(world.claim);
      assert.deepEqual(readdirSync(at("spool")), [requestOf(world.claim)]);
      assert.equal(json(recordPath()).handed_over, true);

      writeFileSync(policy(), "the old keys");
      await engine.atSweep(signal);
      assert.deepEqual(readdirSync(at("spool")), [requestOf(world.claim)]);
      assert.deepEqual(lines, []);
    });
  }

  it("a policy that cannot be removed holds the request back", () => {
    mkdirSync(policy());
    confidential({ fetchCommit: failing }).finish(world.claim);
    assert.deepEqual(readdirSync(at("spool")), ["policy.json"]);
    assert.deepEqual(lines, [waitsLine(world.claim)]);
  });

  it("decides whether the Stage is confidential", () => {
    assert.equal(confidential().isAsked(world.run.head), true);
    for (const [text, asked] of [
      [policyText("orchestrate"), true],
      [PRIVATE_TEXT, false],
      ["{}", false],
      [null, false],
    ]) {
      const { cwd, fetchCommit } = commits(text === policyText("orchestrate") ? `${text} ` : text);
      assert.equal(confidential({ cwd }).isAsked(fetchCommit()), asked);
      rmSync(cwd, { recursive: true });
    }
  });
});
