// What a start and a sweep do with the records of confidential audits: they
// remove what a dead run left, ask what is still there, and hand over only
// what was answered. Integration: real children are killed over a stand-in
// Docker that remembers what it holds, and each test works on a copy.

import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { before, beforeEach, describe, it } from "node:test";

import { COMMAND_LIMIT_MS } from "../cli/src/deep-scan/sandbox-left.mjs";
import {
  HOST_SETTING,
  leftLine,
  unreadableLine,
} from "../cli/src/factory/run/confidential-handover.mjs";
import { removeSandboxes } from "../cli/src/factory/run/restart.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import {
  confidentialOf,
  copyOf,
  DOCKER,
  makeWorld,
  requestOf,
  runnerOf,
  treeOf,
  withHost,
} from "./confidential-audit-fixtures.mjs";
import { engineRun } from "./confidential-kill-fixtures.mjs";

const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const none = new AbortController().signal;

/** A host whose child died right before it told its volumes, and one before its agent was done. */
let unnamed;
let named;
before(async () => {
  const killed = async (child) => {
    const world = withHost(makeWorld({ report: fixture("pr-clean"), remembers: "named" }));
    await engineRun(world, "audit", { child });
    return world;
  };
  [unnamed, named] = await Promise.all([killed(5), killed(6)]);
  assert.equal(unnamed.record().sandbox.volumes, undefined);
  assert.equal(named.record().sandbox.volumes.length, 2);
});

let world;
let lines;
let commands;
const at = (...names) => join(world.root, ...names);
const folder = () => at("state", "confidential", world.claim);
const record = () => json(join(folder(), "record.json"));
const change = (over) =>
  writeFileSync(join(folder(), "record.json"), JSON.stringify({ ...record(), ...over }));
const breaks = (faults) => writeFileSync(at("bin", "broken.json"), JSON.stringify(faults));
const things = () => readdirSync(at("bin", "things"));
const spool = () => readdirSync(at("spool"));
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
beforeEach(() => use(unnamed));

/** Nothing was handed over, and the record says that something may be left. */
function assertHeldBack() {
  assert.deepEqual(spool(), []);
  assert.equal(record().teardown, "unconfirmed");
  assert.equal(record().handed_over, undefined);
  assert.deepEqual(lines, [leftLine(world.claim)]);
}

describe("a run whose child died with its sandbox", () => {
  it("is removed whole and then handed over", async () => {
    assert.ok(things().length > 0);
    assert.ok(existsSync(join(folder(), "plain")));
    await confidential().atStart(none);
    assert.deepEqual(things(), []);
    assert.deepEqual(spool().sort(), [requestOf(world.claim), "policy.json"].sort());
    const { state, teardown, plaintext_gone, handed_over, sandbox } = record();
    assert.deepEqual(
      { state, teardown, plaintext_gone, handed_over },
      { state: "cancelled", teardown: "confirmed", plaintext_gone: true, handed_over: true },
    );
    assert.equal(sandbox.volumes.length, 2);
    assert.deepEqual(lines, []);
  });

  it("has the names of its volumes stored before the first removal", async () => {
    let stored;
    const onCommand = (command) => {
      if (command.includes("rm")) stored ??= record().sandbox.volumes;
    };
    await confidential({ onCommand }).atStart(none);
    assert.equal(stored?.length, 2);
  });

  const FAULTS = {
    "the containers cannot be removed": { "rm --force --volumes": { status: 1 } },
    "the networks cannot be removed": { "network rm": { status: 1 } },
    "the images cannot be removed": { "image rm": { status: 1 } },
    "the volumes cannot be removed": { "volume rm": { status: 1 } },
    "the containers cannot be listed": { "ps --all": { status: 1 } },
    "the networks cannot be listed": { "network ls": { status: 1 } },
    "the images cannot be listed": { "image ls": { status: 1 } },
    "the volumes cannot be listed": { "volume ls": { status: 1 } },
    "a listing is damaged": { "volume ls": { stdout: "vol" } },
    "Docker says nothing": { info: { status: 1 } },
    "it is another Docker": { info: { stdout: "another-docker-id\n" } },
  };
  for (const [what, faults] of Object.entries(FAULTS)) {
    it(`stays when ${what}, and the next sweep finishes it`, async () => {
      breaks(faults);
      const engine = confidential();
      await engine.atStart(none);
      await engine.atSweep(none);
      assertHeldBack();
      assert.equal(existsSync(join(folder(), "plain")), false, "the plaintext goes in any case");
      if (faults.info) {
        assert.deepEqual(
          commands.filter((command) => command.includes(" rm ")),
          [],
          "nothing is removed on a Docker that is not the run's",
        );
        assert.equal(record().sandbox.volumes, undefined, "nor are names read there");
      }
      rmSync(at("bin", "broken.json"));
      await engine.atSweep(none);
      assert.deepEqual(things(), []);
      assert.ok(spool().includes(requestOf(world.claim)));
      assert.equal(record().handed_over, true);
    });
  }

  it("stays when a command never answers: each is ended after its minute", async () => {
    breaks({ "network rm": { hang: true } });
    const limits = [];
    const timers = {
      setTimeout(fn, ms) {
        limits.push(ms);
        // Only the command that hangs is still there after this.
        return setTimeout(fn, 1500);
      },
      clearTimeout,
    };
    await confidential({ timers }).atStart(none);
    assertHeldBack();
    assert.ok(commands.some((command) => command.startsWith("docker network rm ")));
    assert.ok(limits.length > 0 && limits.every((ms) => ms === COMMAND_LIMIT_MS));
    assert.ok(!commands.some((command) => command.includes("image rm")), "a stuck tool is left");
  });

  it("stays while its plaintext cannot be removed, and the next sweep after that hands it over", async () => {
    // Its files cannot be removed from a folder that nobody can write.
    const locked = join(folder(), "plain", "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, "report"), "");
    chmodSync(locked, 0o500);
    const engine = confidential();
    try {
      await engine.atStart(none);
      assert.equal(record().plaintext_gone, false);
      await engine.atSweep(none);
      const { teardown, plaintext_gone, handed_over } = record();
      assert.deepEqual([teardown, plaintext_gone, handed_over], ["confirmed", false, undefined]);
      assert.deepEqual([spool(), things()], [[], []]);
      assert.deepEqual(lines, [leftLine(world.claim)]);
    } finally {
      chmodSync(locked, 0o700);
    }
    await engine.atSweep(none);
    assert.equal(existsSync(join(folder(), "plain")), false);
    assert.deepEqual([record().plaintext_gone, record().handed_over], [true, true]);
    assert.ok(spool().includes(requestOf(world.claim)));
  });

  it("stays when its container is gone before its volumes were named", async () => {
    for (const name of things().filter((name) => name.startsWith("container~"))) {
      rmSync(at("bin", "things", name));
    }
    await confidential().atStart(none);
    assertHeldBack();
    assert.equal(record().sandbox.volumes, undefined);
    assert.ok(
      things().some((name) => name.startsWith("volume~")),
      "and one was really left",
    );
  });

  it("finds its volumes by their stored names when another engine took the container", async () => {
    use(named);
    for (const name of things().filter((name) => name.startsWith("container~"))) {
      rmSync(at("bin", "things", name));
    }
    await confidential().atStart(none);
    assert.deepEqual(things(), []);
    assert.equal(record().handed_over, true);
  });

  it("keeps the names it had beside those it reads", async () => {
    use(named);
    const { sandbox } = record();
    const older = "an-older-volume";
    change({ sandbox: { ...sandbox, volumes: [older, ...sandbox.volumes] } });
    writeFileSync(at("bin", "things", `volume~${older}`), "");
    await confidential().atStart(none);
    assert.deepEqual(things(), []);
    assert.equal(record().handed_over, true);
  });

  it("stops between two commands when the engine stops, and says nothing about it", async () => {
    // At a removal, and at a question after it.
    for (const at_ of ["rm", "--all"]) {
      const stopping = new AbortController();
      let after = 0;
      const onCommand = (command) => {
        if (stopping.signal.aborted) after += 1;
        if (command.includes(at_)) stopping.abort();
      };
      await confidential({ onCommand }).atStart(stopping.signal);
      assert.ok(stopping.signal.aborted);
      assert.equal(after, 0, "no command after it");
      assert.deepEqual(spool(), []);
      assert.deepEqual(lines, []);
      assert.equal(record().teardown, undefined);
    }
    await confidential().atStart(none);
    assert.equal(record().handed_over, true);
  });
});

describe("a run on Docker Sandboxes", () => {
  const ID = "0a1b2c3d4e5f";
  const NAME = `agent-kit-deep-${ID}`;
  const GONE = {
    "ls --quiet": { stdout: "" },
    "template ls": { stdout: "[]" },
    "policy ls": { stdout: JSON.stringify({ rules: [] }) },
  };
  const onSbx = (answers = {}) => {
    copyFileSync(at("bin", "docker"), at("bin", "sbx"));
    chmodSync(at("bin", "sbx"), 0o755);
    writeFileSync(at("bin", "sbx.json"), "{}");
    breaks({
      ...answers,
      ...Object.fromEntries(Object.entries(GONE).filter(([k]) => !(k in answers))),
    });
    change({
      sandbox: { runtime: "sbx", id: ID, docker: DOCKER, template: "5a".repeat(32) },
    });
    mkdirSync(join(folder(), "sbx"));
  };

  it("is removed by its name, and then handed over", async () => {
    onSbx();
    writeFileSync(join(folder(), "sbx", "left"), "");
    await confidential().atStart(none);
    assert.deepEqual(lines, []);
    assert.equal(record().handed_over, true);
    assert.equal(existsSync(join(folder(), "sbx")), false);
    const removals = commands.filter(
      (command) => command.startsWith("sbx") && /\brm\b/.test(command),
    );
    assert.ok(removals.some((command) => command.includes(NAME)));
  });

  it("keeps its private folder when the engine stops at any of its commands", async () => {
    for (const at_ of ["policy ls", "rm --force agent", "template ls", "docker image rm"]) {
      onSbx();
      const stopping = new AbortController();
      const onCommand = (command) => command.join(" ").includes(at_) && stopping.abort();
      await confidential({ onCommand }).atStart(stopping.signal);
      assert.ok(stopping.signal.aborted, at_);
      assert.ok(existsSync(join(folder(), "sbx")), at_);
      assert.equal(record().teardown, undefined);
      rmSync(join(folder(), "sbx"), { recursive: true });
    }
  });

  it("stays with its template, which is removed by its id", async () => {
    const id = "5a".repeat(32);
    const listed = JSON.stringify([
      { id: `sha256:${id}`, repository: "docker.io/library/node", tag: "22" },
    ]);
    onSbx({ "template ls": { stdout: listed } });
    await confidential().atStart(none);
    assertHeldBack();
    assert.ok(commands.some((command) => command.endsWith(`template rm --force ${id}`)));
  });

  const LEFT = {
    "the sandbox": { "ls --quiet": { stdout: `${NAME}\n` } },
    "an answer that is none": { "template ls": { stdout: "none" } },
    "a listing that fails": { "policy ls": { status: 1 } },
  };
  for (const [what, answers] of Object.entries(LEFT)) {
    it(`stays with ${what}`, async () => {
      onSbx(answers);
      await confidential().atStart(none);
      assertHeldBack();
    });
  }
});

describe("the other records", () => {
  /** This process stands for a child that still runs. */
  const running = () => {
    const [, tail] = readFileSync("/proc/self/stat", "utf8").split(/\) (?=\S+ \d+ )/);
    return { ...record().child, pid: process.pid, start: tail.split(" ")[19] };
  };

  it("one that was not admitted is removed, but not while its child's group still runs", async () => {
    const { destination: _, transfer_key: __, sandbox: ___, ...early } = record();
    writeFileSync(join(folder(), "record.json"), JSON.stringify({ ...early, child: running() }));
    const engine = confidential();
    const before_ = treeOf(world);
    await engine.atStart(none);
    await engine.atSweep(none);
    assert.deepEqual(treeOf(world), before_);
    change({ child: early.child });
    await engine.atSweep(none);
    assert.deepEqual(treeOf(world), ["state/confidential"]);
    assert.deepEqual(lines, []);
  });

  it("one whose child still runs is not touched, admitted or not", async () => {
    change({ child: running() });
    const before_ = treeOf(world);
    const engine = confidential();
    await engine.atStart(none);
    engine.finish(world.claim);
    assert.deepEqual(treeOf(world), before_);
    assert.deepEqual(commands, []);
  });

  it("one of an earlier boot has no child any more, whatever its process id now is", async () => {
    change({ child: { ...running(), boot: "00000000-0000-4000-8000-000000000000" } });
    await confidential().atStart(none);
    assert.equal(record().handed_over, true);
  });

  it("one whose Stage still runs in this engine is not touched", async () => {
    const before_ = treeOf(world);
    const asked = [];
    const isRunning = (claim) => asked.push(claim) > 0;
    await confidential({ isRunning }).atSweep(none);
    assert.deepEqual(asked, [world.claim]);
    assert.deepEqual(treeOf(world), before_);
    assert.deepEqual(commands, []);
  });

  it("one that cannot be read is named once at a start, and never touched", async () => {
    writeFileSync(join(folder(), "record.json"), "{");
    const before_ = treeOf(world);
    const engine = confidential();
    await engine.atStart(none);
    await engine.atSweep(none);
    assert.deepEqual(lines, [unreadableLine(world.claim)]);
    assert.deepEqual(treeOf(world), before_);
    assert.deepEqual(commands, []);
  });

  it("one that failed does not keep the next one waiting", async () => {
    const second = "claim-ffffffff";
    const other = at("state", "confidential", second);
    copyOf(world);
    mkdirSync(other, { mode: 0o700 });
    writeFileSync(join(other, "record.json"), "{", { mode: 0o600 });
    const third = `claim-00000000`;
    mkdirSync(at("state", "confidential", third), { mode: 0o700 });
    writeFileSync(at("state", "confidential", third, "record.json"), "{", { mode: 0o600 });
    await confidential().atStart(none);
    assert.deepEqual(lines, [unreadableLine(third), unreadableLine(second)]);
    assert.equal(record().handed_over, true);
  });

  it("a half made or half removed folder goes at a start, and only then", async () => {
    const half = at("state", "confidential", ".claim-00000000");
    const foreign = at("state", "confidential", ".no claim");
    mkdirSync(half);
    mkdirSync(foreign);
    const engine = confidential();
    await engine.atSweep(none);
    assert.ok(existsSync(half), "a sweep could meet a run that is just being made");
    await engine.atStart(none);
    assert.equal(existsSync(half), false);
    assert.ok(existsSync(foreign));
  });
});

describe("an engine without confidential work", () => {
  it("runs no command, prints nothing and makes nothing", async () => {
    rmSync(at("state", "confidential"), { recursive: true });
    for (const over of [{}, { env: {} }]) {
      const engine = confidential({ ...over, fetchCommit: () => assert.fail("a fetch") });
      assert.equal(engine.hasWork(), false);
      await engine.atStart(none);
      await engine.atSweep(none);
      assert.deepEqual(engine.openSandboxes(), []);
    }
    assert.deepEqual([commands, lines, treeOf(world)], [[], [], []]);
  });

  it("has work while there is a record or a request", () => {
    assert.equal(confidential({ env: {} }).hasWork(), true);
    rmSync(at("state", "confidential"), { recursive: true });
    mkdirSync(at("spool", requestOf(world.claim)));
    assert.equal(confidential().hasWork(), true);
    assert.equal(confidential({ env: { [HOST_SETTING]: at("nothing") } }).hasWork(), false);
  });
});

describe("the engine's general clean-up", () => {
  const OPEN = "0a1b2c3d4e5f";
  const REST = "112233445566";
  const add = (id) => {
    for (const kind of ["container", "network"]) {
      writeFileSync(at("bin", "things", `${kind}~agent-kit-deep-${id}`), "");
    }
  };
  const clean = (keep) =>
    removeSandboxes({
      runner: runnerOf(world.root, { onCommand: (command) => commands.push(command.join(" ")) }),
      log: (line) => lines.push(line),
      ...(keep === undefined ? {} : { keep }),
    });

  it("leaves the sandbox of an open record alone, and takes the rest", () => {
    for (const name of things()) rmSync(at("bin", "things", name));
    add(OPEN);
    add(REST);
    clean([OPEN]);
    const left = things().filter((name) => name.includes(OPEN));
    assert.equal(left.length, 2);
    assert.ok(commands.some((command) => /\brm\b/.test(command) && command.includes(REST)));
    assert.ok(!commands.some((command) => /\brm\b/.test(command) && command.includes(OPEN)));
  });

  it("asks as it always did when there is none", () => {
    for (const name of things()) rmSync(at("bin", "things", name));
    clean([]);
    const withNone = commands;
    commands = [];
    clean();
    assert.deepEqual(withNone, commands);
    assert.ok(!commands.some((command) => command.includes("{{.Label")));
  });

  it("takes nothing from a line without its form", () => {
    const removed = removeSandboxes({
      runner: (_, args) => {
        const listed = args[0] === "ps" ? `aaa ${REST}\nbbb\nccc ${REST} more\nddd ${OPEN}\n` : "";
        return { status: 0, stdout: listed, stderr: "" };
      },
      log: () => {},
      keep: [OPEN],
    });
    assert.deepEqual(removed, ["container aaa"]);
  });

  it("is told every sandbox that is not handed over yet", () => {
    const { id } = record().sandbox;
    assert.deepEqual(confidential().openSandboxes(), [id]);
    change({
      ended_at: 1,
      state: "cancelled",
      teardown: "confirmed",
      plaintext_gone: true,
      handed_over: true,
    });
    assert.equal(confidential().hasWork(), true);
    assert.deepEqual(confidential().openSandboxes(), []);
  });
});
