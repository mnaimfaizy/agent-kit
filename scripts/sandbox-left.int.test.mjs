// The questions of deep-scan/sandbox-left.mjs: only a full set of answers in
// their form, none of which shows a part, is `confirmed`. Each question alone
// fails, finds something, is damaged or never answers. Then the removal of what
// a killed run left, and the limit of one command, over a real process.
// Integration: it writes temporary folders, listens on a port and starts scripts.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { LABEL } from "../cli/src/deep-scan/docker-driver.mjs";
import {
  askTeardown,
  COMMAND_LIMIT_MS,
  dockerId,
  isClosed,
  limitedCommands,
  readVolumes,
  removeLeft,
  volumeNames,
} from "../cli/src/deep-scan/sandbox-left.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import { fakeTimers, SBX_DENY_ALL } from "./cli-deep-scan-fixtures.mjs";

const root = mkdtempSync(join(tmpdir(), "agent-kit-sandbox-left-"));
after(() => rmSync(root, { recursive: true, force: true }));

const ID = "0a1b2c3d4e5f";
const NAME = `agent-kit-deep-${ID}`;
const DOCKER = "made-up-docker-id";
const TEMPLATE = "5a".repeat(32);
const OTHER_IMAGE = "e1".repeat(32);
const VOLUME = "vol-of-the-run";
const folder = join(root, "sbx");
const ON_DOCKER = { runtime: "gvisor", id: ID, docker: DOCKER, volumes: [VOLUME] };
const ON_SBX = { runtime: "sbx", id: ID, docker: DOCKER, template: TEMPLATE, folder };

const RUNNING = new AbortController().signal;

const text = (stdout, status = 0) => ({ status, stdout: Buffer.from(stdout) });
const json = (value) => text(JSON.stringify(value));
const template = (over = {}) => ({
  id: `sha256:${OTHER_IMAGE}`,
  repository: "docker.io/library/node",
  tag: "22",
  ...over,
});
const rules = JSON.parse(SBX_DENY_ALL).rules;
const rule = (over = {}) => ({ ...rules.at(-1), id: "a-rule", ...over });

const INFO = "docker info --format {{.ID}}";
const PS = "docker ps --all --no-trunc --filter";
const NETWORKS = "docker network ls --no-trunc --filter";
const IMAGES = "docker image ls --all --no-trunc --filter";
const label = `label=${LABEL}=${ID}`;
const CONTAINER_LINE = `${"c".repeat(12)} ${NAME}\n`;

/** Each question by its whole command: the answer that shows nothing, and those that show a part. */
const IMAGE_QUESTIONS = {
  [`${IMAGES} ${label} --format {{.ID}} {{.Repository}}:{{.Tag}}`]: {
    gone: text(""),
    left: { "an untagged image": text(`sha256:${OTHER_IMAGE} <none>:<none>\n`) },
  },
  [`${IMAGES} reference=${NAME}*:* --format {{.ID}} {{.Repository}}:{{.Tag}}`]: {
    gone: text(""),
    left: { "an image": text(`sha256:${OTHER_IMAGE} ${NAME}-relay:latest\n`) },
  },
};
const DOCKER_QUESTIONS = {
  [INFO]: {
    gone: text(`${DOCKER}\n`),
    left: {
      "another Docker": text("another-docker-id\n"),
      "an empty id": text("\n"),
      "two ids": text(`${DOCKER}\n${DOCKER}\n`),
    },
  },
  [`${PS} ${label} --format {{.ID}} {{.Names}}`]: {
    gone: text(""),
    left: { "a container": text(CONTAINER_LINE) },
  },
  [`${PS} name=${NAME} --format {{.ID}} {{.Names}}`]: {
    gone: text(""),
    left: { "a container": text(CONTAINER_LINE) },
  },
  [`${NETWORKS} ${label} --format {{.ID}} {{.Name}}`]: {
    gone: text(""),
    left: { "a network": text(`${"d".repeat(12)} ${NAME}\n`) },
  },
  [`${NETWORKS} name=${NAME} --format {{.ID}} {{.Name}}`]: {
    gone: text(""),
    left: { "the host network": text(`${"d".repeat(12)} ${NAME}-host\n`) },
  },
  ...IMAGE_QUESTIONS,
  "docker volume ls --format {{.Name}}": {
    gone: text("another\n"),
    left: { "the volume": text(`another\n${VOLUME}\n`) },
    damaged: { "a line cut short": text("another\nvo"), "an empty line": text("another\n\n") },
  },
};
const SBX_QUESTIONS = {
  [INFO]: DOCKER_QUESTIONS[INFO],
  "sbx --no-input ls --quiet": {
    gone: text("another-sandbox\n"),
    left: { "the sandbox": text(`another-sandbox\n${NAME}\n`) },
    damaged: { "a sentence": text("No sandboxes found.\n") },
  },
  "sbx --no-input template ls --all --json": {
    gone: json([template(), template({ repository: "", tag: "" })]),
    left: {
      "the template by its name": json([template({ repository: `docker.io/library/${NAME}` })]),
      "the template by its id": json([template({ id: `sha256:${TEMPLATE}` })]),
      "the id without a prefix": json([template({ id: TEMPLATE })]),
    },
    damaged: {
      "no list": json({ templates: [] }),
      "an entry with no id": json([template({ id: undefined })]),
      "an entry with a short id": json([template({ id: "5a5a" })]),
      "an entry with no name": json([template({ repository: undefined })]),
      "an entry with no tag": json([template({ tag: null })]),
    },
  },
  "sbx --no-input policy ls --json --include-inactive": {
    gone: json({ rules }),
    left: {
      "a rule that applies to it": json({ rules: [...rules, rule({ applies_to: NAME })] }),
      "an inactive rule": json({ rules: [rule({ scope: `sandbox:${NAME}`, status: "inactive" })] }),
      "a rule with it deep inside": json({
        rules: [rule({ provenance: { by: [{ [NAME]: 1 }] } })],
      }),
      "its name beside the rules": json({ rules, sandboxes: [NAME] }),
    },
    damaged: {
      "no rules": json({}),
      "a rule that is none": json({ rules: [...rules, null] }),
      "a rule with no id": json({ rules: [rule({ id: undefined })] }),
      "a rule with no type": json({ rules: [rule({ resource_type: undefined })] }),
    },
  },
  ...IMAGE_QUESTIONS,
};

/** Answers each command from `questions`; `change` replaces one answer. An unknown command fails. */
function asking(questions, change = {}) {
  const asked = [];
  const ask = async (cmd, args) => {
    const command = [cmd, ...args].join(" ");
    asked.push(command);
    if (Object.hasOwn(change, command)) return change[command];
    return questions[command]?.gone ?? assert.fail(`not a question: ${command}`);
  };
  return { ask, asked };
}

for (const [runtime, sandbox, questions] of [
  ["Docker", ON_DOCKER, DOCKER_QUESTIONS],
  ["sbx", ON_SBX, SBX_QUESTIONS],
]) {
  describe(`what is left on ${runtime}`, () => {
    it("is nothing when each question was asked and answered so", async () => {
      const { ask, asked } = asking(questions);
      assert.equal(await askTeardown(ask, sandbox), "confirmed");
      assert.deepEqual(asked.toSorted(), Object.keys(questions).toSorted());
      assert.equal(asked[0], INFO, "whose Docker it is comes first");
    });

    for (const [command, { gone, left, damaged = {} }] of Object.entries(questions)) {
      const wrong = {
        ...left,
        ...damaged,
        "a command that failed": { ...gone, status: 1 },
        "a command that never answered": { status: null, stdout: gone.stdout },
        "text of another form": text("Error: something else\n"),
        "a listing cut short": text(`${gone.stdout}`.slice(0, -1) || "c"),
      };
      for (const [what, answer] of Object.entries(wrong)) {
        it(`${command}: ${what} gives unconfirmed`, async () => {
          const { ask } = asking(questions, { [command]: answer });
          assert.equal(await askTeardown(ask, sandbox), "unconfirmed");
        });
      }
    }

    it("is unconfirmed when the record does not say enough, or the asking throws", async () => {
      for (const change of [
        { docker: undefined },
        ...(runtime === "sbx" ? [{ folder: undefined }] : [{ volumes: undefined }]),
      ]) {
        const { ask } = asking(questions);
        assert.equal(await askTeardown(ask, { ...sandbox, ...change }), "unconfirmed");
      }
      // A runtime that lists nothing for a filter that names no run.
      const empty = async (cmd, args) => {
        if (args[0] === "info") return text(`${DOCKER}\n`);
        return questions[[cmd, ...args].join(" ")]?.gone ?? text("");
      };
      assert.equal(await askTeardown(empty, sandbox), "confirmed");
      for (const id of ["", "0a1b", `${ID} `, "*", undefined]) {
        assert.equal(await askTeardown(empty, { ...sandbox, id }), "unconfirmed");
      }
      const throws = async () => {
        throw new Error("x");
      };
      assert.equal(await askTeardown(throws, sandbox), "unconfirmed");
    });
  });
}

describe("the parts that no listing shows", () => {
  it("the sbx driver's private folder has to be gone", async () => {
    mkdirSync(folder);
    try {
      assert.equal(await askTeardown(asking(SBX_QUESTIONS).ask, ON_SBX), "unconfirmed");
    } finally {
      rmSync(folder, { recursive: true });
    }
    assert.equal(await askTeardown(asking(SBX_QUESTIONS).ask, ON_SBX), "confirmed");
  });

  it("a sandbox with no volume needs the listing all the same", async () => {
    const sandbox = { ...ON_DOCKER, volumes: [] };
    assert.equal(await askTeardown(asking(DOCKER_QUESTIONS).ask, sandbox), "confirmed");
    const failing = asking(DOCKER_QUESTIONS, {
      "docker volume ls --format {{.Name}}": text("", 1),
    });
    assert.equal(await askTeardown(failing.ask, sandbox), "unconfirmed");
  });

  it("the model proxy is closed only when the connection is refused", async () => {
    const server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const at = { host: "127.0.0.1", port: server.address().port };
    const timers = fakeTimers();
    assert.equal(await isClosed(at, timers), false);
    await new Promise((resolve) => server.close(resolve));
    assert.equal(await isClosed(at, timers), true);
    assert.deepEqual(timers.pending(), []);
    // An answer that does not come in time says nothing.
    const now = { setTimeout: (fn) => queueMicrotask(fn), clearTimeout: () => {} };
    assert.equal(await isClosed(at, now), false);
  });
});

describe("the volumes of a container", () => {
  const mount = (over) => ({ Type: "volume", Name: VOLUME, ...over });
  it("are the names of its volume mounts", () => {
    assert.deepEqual(volumeNames(json([])), []);
    const mixed = [
      mount(),
      { Type: "bind", Source: "/x" },
      { Type: "tmpfs" },
      mount({ Name: "b" }),
    ];
    assert.deepEqual(volumeNames(json(mixed)), [VOLUME, "b"]);
  });

  it("are not known when any part of the answer is not read", async () => {
    for (const answer of [
      text("", 1),
      text(""),
      text("[{"),
      json(null),
      json({}),
      json([mount(), mount({ Name: "" })]),
      json([mount({ Name: "--all" })]),
      json([mount({ Name: undefined })]),
      json([mount({ Type: "cluster" })]),
      json([null]),
    ]) {
      assert.equal(volumeNames(answer), null);
    }
    assert.equal(await readVolumes(async () => assert.fail("asked"), "not-an-id"), null);
  });
});

describe("removing what a killed run left", () => {
  const ranAfterInfo = (asked) => asked.filter((c) => c !== INFO);
  const all = (answers = {}) => {
    const asked = [];
    const ask = async (cmd, args) => {
      const command = [cmd, ...args].join(" ");
      asked.push(command);
      return answers[command] ?? (command === INFO ? text(`${DOCKER}\n`) : text(""));
    };
    return { ask, asked };
  };

  it("on Docker names every part, and the recorded volumes", async () => {
    const { ask, asked } = all();
    await removeLeft(ask, ON_DOCKER, RUNNING);
    const containers = [
      "",
      "-relay-setup",
      "-relay-model",
      "-probe-setup",
      "-probe-cut",
      "-probe-model",
    ];
    assert.deepEqual(ranAfterInfo(asked), [
      `docker rm --force --volumes ${containers.map((end) => `${NAME}${end}`).join(" ")}`,
      `docker network rm ${NAME} ${NAME}-host`,
      `docker image rm --force ${NAME}`,
      `docker image rm --force ${NAME}-base`,
      `docker image rm --force ${NAME}-relay`,
      `docker volume rm --force ${VOLUME}`,
    ]);
    const none = all();
    await removeLeft(none.ask, { ...ON_DOCKER, volumes: undefined }, RUNNING);
    assert.ok(!none.asked.some((c) => c.startsWith("docker volume")));
  });

  it("on sbx removes its rules, the sandbox, the template by id, the image and the folder", async () => {
    mkdirSync(folder);
    writeFileSync(join(folder, "template.tar"), "x");
    const { ask, asked } = all({
      "sbx --no-input policy ls --json --include-inactive": json({
        rules: [...rules, rule({ applies_to: NAME })],
      }),
      "sbx --no-input template ls --all --json": json([
        template(),
        template({ id: TEMPLATE, repository: `docker.io/library/${NAME}`, tag: "sbx" }),
        template({ id: TEMPLATE, repository: "docker.io/library/assembled" }),
      ]),
    });
    await removeLeft(ask, { ...ON_SBX, template: undefined }, RUNNING);
    assert.deepEqual(ranAfterInfo(asked), [
      "sbx --no-input policy ls --json --include-inactive",
      `sbx --no-input policy rm network --sandbox ${NAME} --id a-rule --force`,
      `sbx --no-input rm --force ${NAME}`,
      "sbx --no-input template ls --all --json",
      `sbx --no-input template rm --force ${TEMPLATE}`,
      `docker image rm --force ${NAME}:sbx`,
    ]);
    assert.ok(!existsSync(folder));
  });

  it("on sbx leaves the folder when it is stopped at its last command", async () => {
    mkdirSync(folder);
    const stopping = new AbortController();
    const { ask } = all();
    const last = async (cmd, args) => {
      if (cmd === "docker" && args[0] === "image") stopping.abort();
      return ask(cmd, args);
    };
    await removeLeft(last, ON_SBX, stopping.signal);
    assert.ok(stopping.signal.aborted && existsSync(folder));
    rmSync(folder, { recursive: true });
  });

  it("on sbx goes on past a list that cannot be read", async () => {
    for (const list of [json([template({ repository: undefined })]), text("", 1)]) {
      const { ask, asked } = all({ "sbx --no-input template ls --all --json": list });
      await removeLeft(ask, ON_SBX, RUNNING);
      assert.equal(asked.at(-1), `docker image rm --force ${NAME}:sbx`);
    }
  });

  it("removes nothing on another Docker, or for an id without its form", async () => {
    mkdirSync(folder);
    for (const sandbox of [ON_DOCKER, ON_SBX]) {
      for (const [change, answer] of [
        [{}, text("another-docker-id\n")],
        [{}, text("", 1)],
        [{ docker: undefined }, text("", 1)],
        [{ id: "" }, text(`${DOCKER}\n`)],
      ]) {
        const { ask, asked } = all({ [INFO]: answer });
        await removeLeft(ask, { ...sandbox, ...change }, RUNNING);
        assert.deepEqual(ranAfterInfo(asked), []);
      }
    }
    assert.ok(existsSync(folder));
    rmSync(folder, { recursive: true });
  });
});

describe("the limit of one command", () => {
  /** Stand-ins whose folder is the whole PATH, so that a missing one fails. */
  function standIns(scripts) {
    const bin = mkdtempSync(join(root, "bin-"));
    for (const [name, body] of Object.entries(scripts)) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    const real = process.env.PATH;
    process.env.PATH = bin;
    return { bin, undo: () => (process.env.PATH = real) };
  }
  const runner = runnerFor("deep-scan");
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const until = async (test) => {
    for (let i = 0; i < 500 && !test(); i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.ok(test(), "it came in time");
  };

  it("reads an answer, and a missing tool or a failure is none", async () => {
    const { undo } = standIns({ docker: `echo ${DOCKER}` });
    try {
      const timers = fakeTimers();
      const ask = limitedCommands({ runner, timers });
      assert.equal(await dockerId(ask), DOCKER);
      assert.equal((await ask("sbx", ["ls"])).status, null);
      assert.deepEqual(
        timers.set.map((t) => [t.ms, t.cleared]),
        Array(2).fill([COMMAND_LIMIT_MS, true]),
      );
    } finally {
      undo();
    }
    assert.equal(COMMAND_LIMIT_MS, 60_000);
  });

  it("ends a command that ignores SIGTERM, and asks that tool nothing more", async () => {
    // The command leaves a process that holds its output open.
    const { bin, undo } = standIns({
      docker: `trap '' TERM\necho "$1" >> "$0.asked"\n/bin/sleep 60 &\necho $$ $! > "$0.pids"\nwait\nwait`,
      sbx: "echo here",
    });
    const pids = join(bin, "docker.pids");
    let left = null;
    try {
      const timers = fakeTimers();
      const ask = limitedCommands({ runner, timers });
      const answer = ask("docker", ["one"]);
      await until(() => existsSync(pids) && readFileSync(pids, "utf8").endsWith("\n"));
      const [own, child] = readFileSync(pids, "utf8").trim().split(" ").map(Number);
      left = child;
      timers.fire(COMMAND_LIMIT_MS);
      assert.equal((await answer).status, null);
      await until(() => !alive(own));
      assert.equal((await ask("docker", ["two"])).status, null);
      assert.equal(readFileSync(join(bin, "docker.asked"), "utf8"), "one\n");
      const other = await ask("sbx", ["ls"]);
      assert.deepEqual([other.status, other.stdout.toString()], [0, "here\n"]);
    } finally {
      undo();
      if (left !== null) process.kill(left, "SIGKILL");
    }
  });

  it("a killed command's answer does not wait for a process that holds its output", async () => {
    const { bin, undo } = standIns({ docker: `/bin/sleep 60 &\necho $! > "$0.pid"\nwait` });
    const pid = join(bin, "docker.pid");
    const stopping = new AbortController();
    let left = null;
    try {
      const running = runner.start("docker", [], {
        signal: stopping.signal,
        killSignal: "SIGKILL",
      });
      await until(() => existsSync(pid) && readFileSync(pid, "utf8").endsWith("\n"));
      left = Number(readFileSync(pid, "utf8"));
      stopping.abort();
      let answer = null;
      running.then((r) => (answer = r));
      await until(() => answer !== null);
      assert.deepEqual([answer.aborted, answer.signal], [true, "SIGKILL"]);
      assert.ok(alive(left), "the process it left still holds the output");
    } finally {
      undo();
      if (left !== null) process.kill(left, "SIGKILL");
    }
  });

  it("an abort ends the running command and starts none after it", async () => {
    const started = [];
    const seen = {
      start: (cmd, args, opts) => {
        started.push([cmd, opts.killSignal]);
        return new Promise((resolve) =>
          opts.signal.addEventListener("abort", () =>
            resolve({ status: 0, stdout: Buffer.from("x") }),
          ),
        );
      },
    };
    const stopping = new AbortController();
    const timers = fakeTimers();
    const ask = limitedCommands({ runner: seen, timers, signal: stopping.signal });
    const answer = ask("docker", ["one"]);
    stopping.abort();
    assert.equal((await answer).status, null);
    assert.equal((await ask("docker", ["two"])).status, null);
    assert.deepEqual(started, [["docker", "SIGKILL"]]);
    assert.deepEqual(timers.pending(), []);
  });

  it("an output past the cap counts as a failure", async () => {
    const { undo } = standIns({ docker: "exec /usr/bin/head -c 17000000 /dev/zero" });
    try {
      const { status } = await limitedCommands({ runner, timers: fakeTimers() })("docker", []);
      assert.equal(status, null);
    } finally {
      undo();
    }
  });
});
