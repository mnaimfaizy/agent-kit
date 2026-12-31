// What the engine removes of a run that the publisher is done with: the request
// and its own sealed file, and only when each condition holds. Integration: one
// real child leaves the files, and each test works on a copy of that host.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { before, beforeEach, describe, it } from "node:test";

import { HOST_SETTING, waitsLine } from "../cli/src/factory/run/confidential-handover.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import {
  accountsOf,
  audit,
  confidentialOf,
  copyOf,
  makeWorld,
  putDelivered,
  putReceived,
  receiptOf,
  requestOf,
  treeOf,
  withHost,
} from "./confidential-audit-fixtures.mjs";
import { OTHER } from "./reporting-eligibility-fixtures.mjs";

const signal = new AbortController().signal;
const uid = process.getuid();

/** One host whose run is handed over, and not delivered yet. */
let open;
before(async () => {
  open = withHost(makeWorld({ report: fixture("pr-clean") }));
  await audit(open);
  confidentialOf(open).finish(open.claim);
});

let world;
let lines;
let commands;
const at = (...names) => join(world.root, ...names);
const name = () => requestOf(world.claim);
const run = (file) => at("state", "confidential", world.claim, file);
const record = () => JSON.parse(readFileSync(run("record.json"), "utf8"));
const confidential = (over = {}) =>
  confidentialOf(world, {
    log: (line) => lines.push(line),
    onCommand: (command) => commands.push(command.join(" ")),
    ...over,
  });
const use = (from) => {
  world = copyOf(from);
  lines = [];
  commands = [];
};
beforeEach(() => use(open));

const REMOVED = [
  "state/confidential",
  "state/confidential/CLAIM",
  "state/confidential/CLAIM/handover.json",
  "state/confidential/CLAIM/record.json",
  "spool/policy.json",
];
const showing = (path, change) => {
  const { look, qualify } = accountsOf(world.root);
  return {
    ...accountsOf(world.root),
    qualify,
    look: (seen, info) => ({ ...look(seen, info), ...(seen === path ? change : {}) }),
  };
};

describe("a delivered request", () => {
  for (const when of ["atStart", "atSweep"]) {
    it(`goes with the sealed file ${when === "atStart" ? "at a start" : "at a sweep"}, and the record and the hand-over file stay`, async () => {
      putDelivered(world);
      const kept = ["record.json", "handover.json"].map((file) => readFileSync(run(file), "utf8"));
      const received = readdirSync(at("receipts"));
      const fetchCommit = () => assert.fail("a policy for no request");
      await confidential({ fetchCommit })[when](signal);
      assert.deepEqual(treeOf(world), REMOVED);
      assert.deepEqual([lines, commands], [[], []]);
      assert.deepEqual(
        ["record.json", "handover.json"].map((file) => readFileSync(run(file), "utf8")),
        kept,
      );
      assert.deepEqual(readdirSync(at("receipts")), received);
    });
  }

  it("costs no command, no write and no line at any later sweep", async () => {
    putDelivered(world);
    const engine = confidential({ fetchCommit: () => assert.fail("a fetch") });
    await engine.atSweep(signal);
    // Nothing can be written, renamed or removed in these folders.
    const folders = [at("spool"), at("state", "confidential", world.claim)];
    const modes = [0o2750, 0o700];
    folders.forEach((folder) => chmodSync(folder, 0o500));
    let looks = 0;
    const { look, qualify } = accountsOf(world.root);
    const accounts = {
      ...accountsOf(world.root),
      qualify,
      look: (path, info) => {
        looks += path.startsWith(`${at("receipts")}/`) ? 1 : 0;
        const seen = look(path, info);
        return path === at("spool") ? { ...seen, mode: 0o42750 } : seen;
      },
    };
    try {
      const later = confidential({ accounts, fetchCommit: () => assert.fail("a fetch") });
      await later.atStart(signal);
      await later.atSweep(signal);
    } finally {
      folders.forEach((folder, i) => chmodSync(folder, modes[i]));
    }
    assert.equal(looks, 0, "nor does it look at the receipt again");
    assert.deepEqual([lines, commands, treeOf(world)], [[], [], REMOVED]);
  });

  it("checks the host's settings no more often for many old records than for one", async () => {
    putDelivered(world);
    await confidential().atSweep(signal);
    const checks = async () => {
      let count = 0;
      const { look } = accountsOf(world.root);
      const qualify = () => ({ ok: (count += 1) > 0 });
      await confidential({ accounts: { ...accountsOf(world.root), look, qualify } }).atSweep(
        signal,
      );
      return count;
    };
    const one = await checks();
    for (const more of ["-y", "-z"]) {
      const claim = `${world.claim}${more}`;
      const key = `orchestrate:${record().source}:${claim}`;
      const folder = at("state", "confidential", claim);
      mkdirSync(folder, { mode: 0o700 });
      writeFileSync(join(folder, "record.json"), JSON.stringify({ ...record(), key }));
    }
    assert.equal(await checks(), one);
  });

  it("is finished when only its dot folder or only the sealed file is left", async () => {
    const request = () => at("spool", name());
    const LEFT = {
      "the dot folder": () => {
        renameSync(request(), at("spool", `.${name()}`));
        rmSync(run("transfer.age"));
      },
      "a dot folder with one file": () => {
        rmSync(request(), { recursive: true });
        mkdirSync(at("spool", `.${name()}`));
        writeFileSync(at("spool", `.${name()}`, "facts.json"), "{}");
      },
      "the request of a run without a sealed file": () => rmSync(run("transfer.age")),
      "the sealed file": () => rmSync(request(), { recursive: true }),
      "the request beside a dot folder": () => {
        mkdirSync(at("spool", `.${name()}`));
        writeFileSync(at("spool", `.${name()}`, "facts.json"), "{}");
      },
    };
    for (const [what, leave] of Object.entries(LEFT)) {
      use(open);
      putDelivered(world);
      leave();
      await confidential().atSweep(signal);
      assert.deepEqual([what, treeOf(world), lines], [what, REMOVED, []]);
    }
  });
});

describe("the note on the package", () => {
  it("is not judged, so a damaged one holds no request for ever", async () => {
    use(open);
    putDelivered(world);
    putReceived(world, `${name()}.package`, "{");
    await confidential().atSweep(signal);
    assert.deepEqual(treeOf(world), REMOVED);
  });
});

describe("nothing is removed", () => {
  const change = (over) =>
    writeFileSync(run("record.json"), JSON.stringify({ ...record(), ...over }));
  const done = () => at("receipts", `${name()}.done`);
  const note = () => at("receipts", `${name()}.package`);
  const receipt = () => at("receipts", name());
  const withReceipt = (over) => () => void putReceived(world, name(), receiptOf(world, over));
  const elsewhere = (path) => {
    renameSync(path, at("elsewhere"));
    symlinkSync(at("elsewhere"), path);
  };
  /** Each breaks one condition alone, and may change how the engine is asked. */
  const KEPT = {
    "while its Stage runs": () => ({ isRunning: (claim) => claim === world.claim }),
    "while `handed_over` is not stored, since a process of its child still runs": () => {
      const [, tail] = readFileSync("/proc/self/stat", "utf8").split(/\) (?=\S+ \d+ )/);
      const child = { ...record().child, pid: process.pid, start: tail.split(" ")[19] };
      change({ handed_over: undefined, child });
    },
    "without a receipt": () => rmSync(receipt()),
    "with a receipt of another run": () => {
      const { execution } = receiptOf(world);
      const other = { ...execution, execution: `${execution.execution}0` };
      withReceipt({ execution: other })();
    },
    "with a receipt of another commit": () => {
      const { execution } = receiptOf(world);
      withReceipt({ execution: { ...execution, head: "c".repeat(40) } })();
    },
    "with a receipt for another destination": withReceipt({ destination: OTHER }),
    "with another delivery": withReceipt({ delivery: "0".repeat(64) }),
    "with a receipt that breaks its form": withReceipt({ confirmed: 1.5 }),
    "with a receipt that is no JSON": () => void putReceived(world, name(), "{"),
    "with a receipt that is a link": () => elsewhere(receipt()),
    "with a receipt of another mode": () => chmodSync(receipt(), 0o600),
    "with a receipt of the engine's account": () => ({ accounts: showing(receipt(), { uid }) }),
    "without the note on the package": () => rmSync(note()),
    "with a note of the engine's account": () => ({ accounts: showing(note(), { uid }) }),
    "with a note of another mode": () => chmodSync(note(), 0o600),
    "with a note that is a link": () => elsewhere(note()),
    "without `done`": () => rmSync(done()),
    "with a `done` of the engine's account": () => ({ accounts: showing(done(), { uid }) }),
    "with a `done` of another mode": () => chmodSync(done(), 0o600),
    "with a `done` that is a link": () => elsewhere(done()),
    "with a `done` that is a folder": () => {
      rmSync(done());
      mkdirSync(done(), { mode: 0o640 });
    },
    "without host settings": () => ({ env: {} }),
    "with host settings that are not valid": () => ({
      env: { [HOST_SETTING]: at("host.json") },
      accounts: showing(at("receipts"), { uid }),
    }),
    "with a record that cannot be read": () => change({ version: 2 }),
  };
  for (const [what, breaks] of Object.entries(KEPT)) {
    it(what, async () => {
      putDelivered(world);
      const over = breaks() ?? {};
      const before_ = treeOf(world);
      await confidential(over).atSweep(signal);
      assert.deepEqual(treeOf(world), before_);
      assert.deepEqual([lines, commands.filter((c) => !c.startsWith("git "))], [[], []]);
    });
  }

  it("before `handed_over` is stored: that sweep stores it first, and never makes the request again", async () => {
    putDelivered(world);
    const { handed_over: _, ...before_ } = record();
    writeFileSync(run("record.json"), JSON.stringify(before_));
    // As when the Stage ends: its own part of the engine removes nothing.
    confidential().finish(world.claim);
    assert.equal(record().handed_over, true);
    assert.ok(existsSync(at("spool", name(), "request.json")));

    writeFileSync(run("record.json"), JSON.stringify(before_));
    chmodSync(run(""), 0o500);
    try {
      await confidential().atSweep(signal);
      assert.ok(existsSync(at("spool", name(), "request.json")), "the record could not be stored");
      assert.deepEqual(lines, [waitsLine(world.claim)]);
    } finally {
      chmodSync(run(""), 0o700);
    }
    await confidential().atSweep(signal);
    assert.equal(record().handed_over, true);
    assert.deepEqual(treeOf(world), REMOVED);
    confidential().finish(world.claim);
    assert.deepEqual(treeOf(world), REMOVED);
  });
});

describe("a removal that fails", () => {
  it("waits for the next sweep, and holds up no other record", async () => {
    putDelivered(world);
    // Another run of the same host, whose name comes later in the order.
    const other = { ...world, claim: `${world.claim}-z` };
    const folder = at("state", "confidential", other.claim);
    mkdirSync(folder, { mode: 0o700 });
    const { key: _, ...rest } = record();
    const key = `orchestrate:${rest.source}:${other.claim}`;
    writeFileSync(join(folder, "record.json"), JSON.stringify({ ...rest, key }), { mode: 0o600 });
    writeFileSync(join(folder, "transfer.age"), "sealed", { mode: 0o600 });
    putDelivered(other);

    const locked = at("spool", name(), "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, "file"), "");
    chmodSync(locked, 0o500);
    const engine = confidential();
    try {
      await engine.atSweep(signal);
      await engine.atSweep(signal);
      assert.deepEqual(lines, [waitsLine(world.claim)]);
      assert.ok(existsSync(run("transfer.age")), "the sealed file goes last");
      assert.ok(!existsSync(join(folder, "transfer.age")), "the other one is done");
    } finally {
      const now = existsSync(locked) ? locked : at("spool", `.${name()}`, "locked");
      chmodSync(now, 0o700);
    }
    await engine.atSweep(signal);
    assert.deepEqual(readdirSync(at("spool")), ["policy.json"]);
    assert.ok(!existsSync(run("transfer.age")));
  });
});
