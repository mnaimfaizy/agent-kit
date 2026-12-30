// `runInSandbox` with a function for its facts, over both drivers: which facts
// come and when, that the run goes on only once each is stored, that the names
// of deep-scan/sandbox-left.mjs are all that a driver creates, and that the
// answer about the teardown reaches the function alone. Integration: it
// writes temporary folders and listens on this machine; every CLI is a fake.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, it } from "node:test";

import { dockerDriver, LABEL } from "../cli/src/deep-scan/docker-driver.mjs";
import { dockerParts, sandboxName, sbxTemplate } from "../cli/src/deep-scan/sandbox-left.mjs";
import { cutNetwork, runInSandbox } from "../cli/src/deep-scan/sandbox-run.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import { adapterFor } from "../cli/src/harness/adapters.mjs";
import {
  docker,
  fakeTimers,
  makeHost,
  sbxAnswers,
  shimCalls,
  spawnAsyncFor,
  spawnFor,
  TEMPLATE_ID,
  tmp,
} from "./cli-deep-scan-fixtures.mjs";

const DOCKER = "made-up-docker-id";
const IDENTITY = { "info --format {{.ID}}": { status: 0, stdout: `${DOCKER}\n` } };
const mounts = (...names) => ({
  "container inspect --format {{json .Mounts}}": {
    status: 0,
    stdout: JSON.stringify(names.map((Name) => ({ Type: "volume", Name }))),
  },
});
const plan = adapterFor("claude-code")({ credentialKind: "api-key" });
const GVISOR = { id: "gvisor", name: "gVisor", dockerRuntime: "runsc" };
const SBX = { id: "sbx", name: "Docker Sandboxes (sbx)" };
const listing = async (bind) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, bind, resolve));
  const close = () => new Promise((resolve) => server.close(resolve));
  return { port: server.address().port, close, server };
};
const REGISTRIES = ["registry.example:443"];
const steps = (over = {}) => ({ registries: [], ...over });
const about = { out: () => {}, archive: () => Buffer.from("x"), branch: "HEAD", short: "abc" };

/** Everything a driver can do, from the image to the model route. */
const everything =
  (given, startProxy = listing) =>
  async ({ driver }) => {
    await driver.prepare(given, about);
    await driver.start(given);
    await driver.openSetupEgress(given.registries);
    await cutNetwork(driver, () => {});
    await driver.openModelRoute(startProxy);
    await driver.egressLeft();
    return 0;
  };

/** One run on `runtime`, with what it said, asked and told. `store` answers each fact. */
async function ran({
  runtime = GVISOR,
  dockerExtra = {},
  sbxExtra = {},
  body = everything(steps()),
  store = async () => true,
  facts = true,
  hostFolder = join(mkdtempSync(join(tmp, "run-")), "sbx"),
  signals = new EventEmitter(),
  onSpawn,
  given = plan,
} = {}) {
  const host = makeHost("linux", {
    docker: docker({
      extra: {
        "~-probe-model --label": {
          status: 0,
          stdout: '{"self":["192.0.2.250"],"results":["connected","unreachable","unreachable"]}\n',
        },
        "~-probe-setup --label": {
          status: 0,
          stdout: '{"self":["192.0.2.250"],"results":["unreachable"]}\n',
        },
        "~-probe-cut --label": {
          status: 0,
          stdout: '{"self":["192.0.2.250"],"results":["unreachable"]}\n',
        },
        ...IDENTITY,
        ...mounts("vol-a", "vol-b"),
        ...dockerExtra,
      },
    }),
    sbx: sbxAnswers({
      // After the teardown nothing lists the run's template.
      "--no-input template ls --all --json": { status: 0, stdout: "[]" },
      ...sbxExtra,
    }),
  });
  const calls = [];
  const lines = [];
  const told = [];
  /** Gives Docker other answers from here on. */
  const answers = (next) => {
    const file = join(host.dir, "docker.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...next }));
  };
  const code = await runInSandbox(
    {
      runner: runnerFor("deep-scan", {
        spawn: spawnFor(host, calls),
        spawnAsync: spawnAsyncFor(host, calls, onSpawn),
      }),
      runtime,
      plan: given,
      signals,
      timers: fakeTimers(),
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
      ...(facts
        ? {
            hostFolder,
            onFact: async (fact) => {
              told.push({ ...fact, after: shimCalls(host).length });
              return store(fact);
            },
          }
        : {}),
    },
    (given_) => body({ ...given_, answers }),
  );
  const shims = shimCalls(host).map((c) => c.filter((a) => typeof a === "string"));
  return { code, lines, told, shims, hostFolder, types: told.map((f) => f.type) };
}
const answerOf = (res) => res.told.find((f) => f.type === "teardown")?.answer;
const flag = (args, name) => args[args.indexOf(name) + 1];

describe("the names of a sandbox's parts", () => {
  /** What the commands created, by kind, and the id of the run. */
  function created(res) {
    const made = { containers: [], networks: [], images: [], templates: [], sandboxes: [] };
    for (const [cli, ...all] of res.shims) {
      const args = all[0] === "--no-input" ? all.slice(1) : all;
      const { id } = res.told[0];
      if (cli === "docker" && args[0] === "run") made.containers.push(flag(args, "--name"));
      else if (cli === "docker" && args[0] === "build") made.images.push(flag(args, "--tag"));
      else if (cli === "docker" && args[0] === "network" && args[1] === "create")
        made.networks.push(args.at(-1));
      else if (cli === "sbx" && args[0] === "create") {
        made.sandboxes.push(flag(args, "--name"));
        made.templates.push(flag(args, "-t"));
        continue;
      } else {
        assert.ok(
          !args.includes("create") && !(cli === "docker" && args[0] === "tag"),
          `an unknown way to create something: ${cli} ${args.join(" ")}`,
        );
        continue;
      }
      assert.ok(args.includes(`${LABEL}=${id}`), "each Docker part has the run's label");
    }
    return Object.fromEntries(Object.entries(made).map(([k, v]) => [k, [...new Set(v)].sort()]));
  }

  it("are all that the Docker driver creates, and each of them", async () => {
    const given = steps({ dockerfile: "Dockerfile", registries: REGISTRIES });
    const connected = (n) => ({
      status: 0,
      stdout: JSON.stringify({ self: ["192.0.2.250"], results: n }),
    });
    const res = await ran({
      body: everything(given),
      dockerExtra: {
        "~-probe-setup --label": connected(["connected", "unreachable", "unreachable"]),
        "~-probe-cut --label": connected(["unreachable", "unreachable", "unreachable"]),
        "~-probe-model --label": connected([
          "connected",
          "unreachable",
          "unreachable",
          "unreachable",
        ]),
      },
    });
    assert.equal(res.code, 0, res.lines.join("\n"));
    const parts = dockerParts(res.told[0].id);
    assert.deepEqual(created(res), {
      containers: [
        parts.sandbox,
        ...Object.values(parts.relays),
        ...Object.values(parts.probes),
      ].sort(),
      networks: [parts.network, parts.hostNetwork].sort(),
      images: [parts.image, parts.baseImage, parts.relayImage].sort(),
      templates: [],
      sandboxes: [],
    });
  });

  it("are all that the sbx driver creates, and its folder is the one it was given", async () => {
    const folders = [];
    let given;
    const res = await ran({
      runtime: SBX,
      body: everything(steps({ image: "node:22@sha256:" + "a".repeat(64) })),
      hostFolder: (given = join(mkdtempSync(join(tmp, "run-")), "sbx")),
      onSpawn: (cmd, args) => {
        if (args[0] === "save") folders.push(statSync(given).mode & 0o777);
      },
    });
    assert.equal(res.code, 0, res.lines.join("\n"));
    const { id } = res.told[0];
    assert.deepEqual(created(res), {
      containers: [],
      networks: [],
      images: [sbxTemplate(id)],
      templates: [sbxTemplate(id)],
      sandboxes: [sandboxName(id)],
    });
    assert.deepEqual(folders, [0o700]);
    assert.ok(!existsSync(given));
  });
});

describe("the facts of a sandbox", () => {
  it("on Docker come in order, each before what follows it", async () => {
    const res = await ran();
    assert.equal(res.code, 0, res.lines.join("\n"));
    const [sandbox, volumes, teardown] = res.told;
    const { id } = sandbox;
    assert.match(id, /^[0-9a-f]{12}$/);
    assert.deepEqual(sandbox, { ...sandbox, type: "sandbox", runtime: "gvisor", docker: DOCKER });
    assert.deepEqual([volumes.type, volumes.names], ["volumes", ["vol-a", "vol-b"]]);
    assert.deepEqual([teardown.type, teardown.answer], ["teardown", "confirmed"]);
    assert.equal(res.told.length, 3);
    const before = res.shims.slice(0, sandbox.after).map((c) => c.slice(0, 3).join(" "));
    const making = /^docker (?:pull|build|run|network create)/;
    assert.ok(before.length > 0 && before.every((c) => !making.test(c)));
    const run = res.shims.findIndex((c) => c[1] === "run" && c.includes("--init"));
    // The container's own inspection, and nothing else, stands between it and the fact.
    assert.equal(volumes.after, run + 2);
    assert.deepEqual(res.shims[run + 1].slice(1, 3), ["container", "inspect"]);
    const removals = res.shims.map((c, i) => (c.includes("rm") ? i : -1));
    assert.ok(Math.max(...removals) < teardown.after, "the question comes after the teardown");
  });

  it("on sbx the template's id comes before the sandbox is created", async () => {
    const res = await ran({ runtime: SBX });
    assert.equal(res.code, 0, res.lines.join("\n"));
    assert.deepEqual(res.types, ["sandbox", "template", "teardown"]);
    assert.equal(res.told[0].docker, DOCKER);
    assert.equal(`sha256:${res.told[1].image}`, TEMPLATE_ID);
    const create = res.shims.findIndex((c) => c[0] === "sbx" && c[2] === "create");
    assert.ok(create >= res.told[1].after);
    assert.equal(answerOf(res), "confirmed");
  });

  it("without the function nothing is asked or changed", async () => {
    for (const runtime of [GVISOR, SBX]) {
      const res = await ran({ runtime, facts: false });
      assert.equal(res.code, 0);
      const asked = res.shims.map((c) => c.join(" "));
      assert.ok(
        !asked.some((c) =>
          /info --format \{\{\.ID\}\}|\.Mounts|--all\b|ls --quiet|volume ls/.test(c),
        ),
      );
    }
  });

  for (const [type, runtime] of [
    ["sandbox", GVISOR],
    ["volumes", GVISOR],
    ["sandbox", SBX],
    ["template", SBX],
  ]) {
    it(`on ${runtime.id} a ${type} fact that is not stored stops the run there`, async () => {
      for (const refuse of [async () => false, async () => undefined, () => Promise.reject(1)]) {
        const res = await ran({
          runtime,
          store: (fact) => (fact.type === type ? refuse() : Promise.resolve(true)),
        });
        assert.equal(res.code, 143);
        const at = res.told.find((f) => f.type === type);
        const later = res.shims.slice(at.after);
        assert.ok(
          !later.some((c) => /^(?:pull|build|run|exec|create|save)$/.test(c[1 + (c[0] === "sbx")])),
          "nothing is made after it",
        );
        assert.equal(answerOf(res), "confirmed", "and what was made is still removed");
      }
    });
  }

  it("an interrupt during a wait keeps its own signal", async () => {
    const signals = new EventEmitter();
    const store = async (fact) => {
      if (fact.type !== "volumes") return true;
      signals.emit("SIGINT");
      return false;
    };
    const res = await ran({ signals, store });
    assert.equal(res.code, 130);
    assert.equal(answerOf(res), "confirmed");
  });
});

it("a second container of a run adds its volumes to the first one's", async () => {
  const told = [];
  const volumes = ["vol-a", "vol-b"];
  const answer = (value) => ({ status: 0, stdout: Buffer.from(JSON.stringify(value)), stderr: "" });
  const call = async (cmd, args) =>
    args.includes("{{json .Mounts}}")
      ? answer([{ Type: "volume", Name: volumes.shift() }])
      : answer({});
  const onFact = async (fact) => told.push(fact.names);
  const driver = dockerDriver({ runtime: GVISOR, id: "0a1b2c3d4e5f", call, plan, onFact });
  await driver.renew();
  await driver.renew();
  assert.deepEqual(told, [["vol-a"], ["vol-a", "vol-b"]]);
});

describe("a second container of a run", () => {
  const RUN = "run --detach --init";
  const MOUNTS = "container inspect --format {{json .Mounts}}";
  const refused = { status: 1, stderr: "no" };
  /** A run with a second container: Docker answers `second` while it starts, `last` after that. */
  const renewed = ({ second = {}, last = {}, ...over }) =>
    ran({
      dockerExtra: mounts("vol-a"),
      body: async ({ driver, answers }) => {
        await driver.prepare(steps(), about);
        await driver.start(steps());
        answers(second);
        try {
          await driver.renew();
        } finally {
          answers(last);
        }
        return 0;
      },
      ...over,
    });
  const volumesOf = (res) => res.told.filter((f) => f.type === "volumes").map((f) => f.names);

  it("is read at the end when its start failed, and joins the first one's names", async () => {
    for (const second of [{ [RUN]: refused }, { [MOUNTS]: refused }]) {
      const last = mounts("vol-b");
      const res = await renewed({ second, last });
      assert.equal(res.code, 1);
      assert.deepEqual(volumesOf(res), [["vol-a"], ["vol-a", "vol-b"]]);
      assert.equal(answerOf(res), "confirmed");
      for (const stdout of ["vol-a\n", "vol-b\n"]) {
        const left = await renewed({
          second,
          last: { ...last, "volume ls": { status: 0, stdout } },
        });
        assert.equal(answerOf(left), "unconfirmed", stdout);
      }
    }
  });

  it("is never confirmed when its volumes cannot be read, though the first one's are known", async () => {
    for (const second of [{ [RUN]: refused }, { [MOUNTS]: refused }]) {
      const res = await renewed({ second, last: { [MOUNTS]: refused } });
      assert.deepEqual([res.code, volumesOf(res)], [1, [["vol-a"]]]);
      assert.equal(answerOf(res), "unconfirmed");
    }
  });

  it("is never confirmed when its volumes were not stored and can no longer be read", async () => {
    let stored = 0;
    const store = async (fact) => fact.type !== "volumes" || ++stored === 1;
    const res = await renewed({
      second: mounts("vol-b"),
      last: { [MOUNTS]: refused },
      store,
    });
    assert.deepEqual([res.code, answerOf(res)], [143, "unconfirmed"]);
  });

  it("whose volumes are stored stays confirmed, there or not, and is told once", async () => {
    for (const last of [{}, { [MOUNTS]: refused }]) {
      const res = await renewed({ second: mounts("vol-b"), last });
      assert.deepEqual(volumesOf(res), [["vol-a"], ["vol-a", "vol-b"]]);
      assert.deepEqual([res.code, answerOf(res)], [0, "confirmed"]);
    }
  });
});

describe("a run that did not get as far", () => {
  it("without Docker's id nothing is made, and nothing can be left", async () => {
    for (const reply of [
      { status: 1, stderr: "no daemon" },
      { status: 0, stdout: "" },
      { status: 0, stdout: "\n" },
    ]) {
      for (const runtime of [GVISOR, SBX]) {
        const res = await ran({
          runtime,
          dockerExtra: { "info --format {{.ID}}": reply },
          body: async () => assert.fail("the body ran"),
        });
        assert.deepEqual([res.code, res.types, answerOf(res)], [1, ["teardown"], "confirmed"]);
      }
    }
  });

  it("an interrupt ends the question for Docker's id", async () => {
    const signals = new EventEmitter();
    const res = await ran({
      signals,
      dockerExtra: { "info --format {{.ID}}": { hang: true } },
      onSpawn: (cmd, args, child) => {
        if (args[0] === "info") child.stdout.once("data", () => signals.emit("SIGTERM"));
      },
      body: async () => assert.fail("the body ran"),
    });
    assert.deepEqual([res.code, res.types], [143, ["teardown"]]);
  });

  it("an image that cannot be had leaves an empty list of volumes, and a confirmed answer", async () => {
    const res = await ran({ dockerExtra: { pull: { status: 1, stderr: "gone" } } });
    assert.equal(res.code, 1);
    assert.deepEqual(res.types, ["sandbox", "volumes", "teardown"]);
    assert.deepEqual(res.told[1].names, []);
    assert.equal(answerOf(res), "confirmed");
  });

  it("a container that was asked for and cannot be read is never confirmed", async () => {
    const failing = { "run --detach --init": { status: 125, stderr: "no" } };
    const gone = {
      "container inspect --format {{json .Mounts}}": { status: 1, stderr: "No such container" },
    };
    const res = await ran({ dockerExtra: { ...failing, ...gone } });
    assert.deepEqual([res.code, res.types], [1, ["sandbox", "teardown"]]);
    assert.equal(answerOf(res), "unconfirmed");
    // One that is there after all is read before it is removed.
    const there = await ran({ dockerExtra: failing });
    assert.deepEqual(there.told[1].names, ["vol-a", "vol-b"]);
    assert.equal(answerOf(there), "confirmed");
  });

  it("on sbx a template whose id cannot be read stops the run before the sandbox", async () => {
    const res = await ran({
      runtime: SBX,
      sbxExtra: { "--no-input template ls --json": { status: 0, stdout: "[]" } },
    });
    assert.deepEqual([res.code, res.types], [1, ["sandbox", "teardown"]]);
    assert.ok(!res.shims.some((c) => c[0] === "sbx" && c[2] === "create"));
  });

  it("on sbx a host folder that is there already is not taken, and stays", async () => {
    const hostFolder = join(mkdtempSync(join(tmp, "run-")), "sbx");
    mkdirSync(hostFolder);
    const run = ran({ runtime: SBX, hostFolder });
    await assert.rejects(run, { code: "EEXIST" });
    assert.ok(existsSync(hostFolder));
  });
});

describe("the answer about the teardown", () => {
  const cases = [
    [GVISOR, { dockerExtra: { "ps --all": { status: 0, stdout: "x y\n" } } }],
    [GVISOR, { dockerExtra: { "network ls": { status: 1 } } }],
    [GVISOR, { dockerExtra: { "volume ls": { status: 0, stdout: "vol-b\n" } } }],
    [SBX, { sbxExtra: { "--no-input ls --quiet": { status: 0, stdout: "No sandboxes.\n" } } }],
    [SBX, { sbxExtra: { "--no-input template ls --all --json": { status: 0, templates: true } } }],
    [SBX, { dockerExtra: { "image ls": { status: 0, stdout: "x y\n" } } }],
  ];
  for (const [i, [runtime, extra]] of cases.entries()) {
    it(`goes to the function alone, on ${runtime.id} (${i})`, async () => {
      const well = await ran({ runtime });
      const res = await ran({ runtime, ...extra });
      assert.equal(answerOf(well), "confirmed");
      assert.equal(answerOf(res), "unconfirmed");
      // Each run has an id and a port of its own.
      const said = ({ code, lines, told }) => [
        code,
        lines.map((l) => l.replaceAll(told[0].id, "ID").replace(/:\d+/g, ":PORT")),
      ];
      assert.deepEqual(said(res), said(well), "no line and no exit code tells it");
    });
  }

  it("is unconfirmed while the model proxy still listens", async () => {
    for (const runtime of [GVISOR, SBX]) {
      let open;
      const stays = async (bind) => {
        open = await listing(bind);
        return { port: open.port, close: async () => {} };
      };
      try {
        const res = await ran({ runtime, body: everything(steps(), stays) });
        assert.deepEqual([res.code, answerOf(res)], [0, "unconfirmed"]);
      } finally {
        await open?.close();
      }
    }
  });
});
