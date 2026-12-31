// What `security publish-local` refuses before it opens anything secret: its
// options and settings, and each reason of its order, wrong alone and beside a
// later one. Integration: it writes made-up computers to the temporary folder.

import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative } from "node:path";
import { describe, it } from "node:test";

import { main } from "../cli/src/cli.mjs";
import { identityOf } from "../cli/src/factory/run/confidential-record.mjs";
import {
  addRequest,
  call,
  ENGINE,
  json,
  makeHost,
  ME,
  nameOf,
  recorded,
  treeOf,
} from "./local-publisher-fixtures.mjs";
import { DORMANT, OTHER, policyText, PRIVATE_TEXT } from "./reporting-eligibility-fixtures.mjs";

const refused = (reason) => [`security publish-local: refused ${reason}`];
const linked = (host, name) => {
  renameSync(host.at(name), host.at(`real-${basename(name)}`));
  symlinkSync(host.at(`real-${basename(name)}`), host.at(name));
};
const shows = (host, name, change) => ({ look: { [host.at(name)]: change } });
const edit = (host, change) =>
  writeFileSync(host.at("settings.json"), JSON.stringify(change(json(host.at("settings.json")))));
const policy = (host, text) => writeFileSync(host.at("spool", "policy.json"), text);

/** Two options objects as one; both may change how paths look, or the accounts. */
const joined = (a = {}, b = {}) => ({
  ...a,
  ...b,
  env: { ...a.env, ...b.env },
  look: { ...a.look, ...b.look },
  accounts: { ...a.accounts, ...b.accounts },
});

/** One call that must end with `reason`, change nothing and leave both secrets closed. */
async function refuses(host, reason, over) {
  const before = treeOf(host);
  const { answer, calls } = await recorded(host.root, () => call(host, over));
  assert.deepEqual(answer.lines, refused(reason));
  assert.equal(answer.exit, 1);
  assert.deepEqual(answer.tried, []);
  assert.deepEqual(treeOf(host), before);
  const secrets = calls.filter((c) => /(?:app-key|identities)$/.test(c));
  assert.deepEqual(
    secrets.filter((c) => !c.startsWith("lstatSync ")),
    [],
  );
  return calls;
}

const settingsArgs = (host, ...rest) => [
  "publish-local",
  "--settings",
  host.at("settings.json"),
  ...rest,
];
const NAME = "a".repeat(64);

/** Each is wrong in one point alone: it changes the host, and may give options for the call. */
const WRONG = {
  usage: {
    "no settings": () => ({ args: ["publish-local"] }),
    "settings given twice": (h) => ({ args: settingsArgs(h, "--settings", h.at("settings.json")) }),
    "empty settings": () => ({ args: ["publish-local", "--settings", ""] }),
    "a path that is not absolute": (h) => ({
      args: ["publish-local", "--settings", relative(process.cwd(), h.at("settings.json"))],
    }),
    "an option that is not known": (h) => ({ args: settingsArgs(h, "--stage", "preview") }),
    "one more word": (h) => ({ args: settingsArgs(h, "now") }),
    "an empty request": (h) => ({ args: settingsArgs(h, "--request", "") }),
    "a request given twice": (h) => ({
      args: settingsArgs(h, "--request", NAME, "--request", NAME),
    }),
    "a request in upper case": (h) => ({ args: settingsArgs(h, "--request", "A".repeat(64)) }),
    "a request that is too short": (h) => ({ args: settingsArgs(h, "--request", "a".repeat(63)) }),
    "a request that is a path": (h) => ({ args: settingsArgs(h, "--request", `../${NAME}`) }),
    "a system other than Linux": () => ({ accounts: { platform: "darwin" } }),
    "a file that is not there": (h) => rmSync(h.at("settings.json")),
    "a link to nothing": (h) => {
      linked(h, "settings.json");
      rmSync(h.at("real-settings.json"));
    },
    "a folder in its place": (h) => {
      rmSync(h.at("settings.json"));
      mkdirSync(h.at("settings.json"));
    },
    "a file that is too large": (h) =>
      writeFileSync(
        h.at("settings.json"),
        readFileSync(h.at("settings.json"), "utf8").padEnd(64 * 1024 + 1),
      ),
    "text that is not JSON": (h) => writeFileSync(h.at("settings.json"), "{"),
    "a list": (h) => writeFileSync(h.at("settings.json"), "[]"),
    "one key more": (h) => h.settings({ more: 1 }),
    "another version": (h) => h.settings({ version: 2 }),
    ...Object.fromEntries(
      [
        "version",
        "source",
        "destination",
        "owner",
        "publisher",
        "app",
        "installation",
        "engine_account",
        "key",
        "identities",
        "age",
        "spool",
        "receipts",
        "checkpoints",
        "working",
      ].map((name) => [`no ${name}`, (h) => h.settings({ [name]: undefined })]),
    ),
    ...Object.fromEntries(
      [
        "source",
        "destination",
        "owner",
        "publisher",
        "app",
        "installation",
        "engine_account",
      ].flatMap((name) =>
        [0, -1, 1.5, 2 ** 53, "7340001", null].map((value) => [
          `${name} as ${JSON.stringify(value)}`,
          (h) => h.settings({ [name]: value }),
        ]),
      ),
    ),
    ...Object.fromEntries(
      ["key", "identities", "age", "spool", "receipts", "checkpoints", "working"].flatMap((name) =>
        ["", name, 1].map((value) => [
          `${name} as ${JSON.stringify(value)}`,
          (h) => h.settings({ [name]: value }),
        ]),
      ),
    ),
  },
  "factory-credential": {
    "a GitHub token": () => ({ env: { GH_TOKEN: "" } }),
    "a model key": () => ({ env: { ANTHROPIC_API_KEY: "" } }),
    "another token of the Kit": () => ({ env: { AGENT_KIT_OTHER_TOKEN: "" } }),
  },
  dormant: {
    "the build's stage": () => ({ stage: DORMANT }),
    "a stage that is not known": () => ({ stage: { kind: "open" } }),
    "no stage": () => ({ stage: null }),
  },
  account: {
    root: () => ({ accounts: { uid: 0 } }),
    "the engine's account": () => ({ accounts: { uid: ENGINE } }),
    "Docker's default socket": (h) => writeFileSync(h.at("docker.sock"), ""),
    "a socket that cannot be asked": (h) => symlinkSync("docker.sock", h.at("docker.sock")),
    "the socket that DOCKER_HOST names": (h) => {
      writeFileSync(h.at("other.sock"), "");
      return { env: { DOCKER_HOST: `unix://${h.at("other.sock")}` } };
    },
    "a DOCKER_HOST that is no socket": () => ({ env: { DOCKER_HOST: "tcp://127.0.0.1:1" } }),
    "a DOCKER_HOST with a path that is not absolute": () => ({
      env: { DOCKER_HOST: "unix://docker.sock" },
    }),
    "an empty DOCKER_HOST": () => ({ env: { DOCKER_HOST: "" } }),
  },
  "settings-unsafe": {
    ...Object.fromEntries(
      ["settings.json", "app-key", "identities"].flatMap((name) => [
        [`${name} is a link`, (h) => linked(h, name)],
        [`${name} is another account's`, (h) => shows(h, name, { uid: ME + 2 })],
        [`${name} is the engine's`, (h) => shows(h, name, { uid: ENGINE })],
        ...[0o640, 0o620, 0o610, 0o604, 0o602, 0o601].map((mode) => [
          `${name} has mode ${mode.toString(8)}`,
          (h) => chmodSync(h.at(name), mode),
        ]),
      ]),
    ),
    "no key": (h) => rmSync(h.at("app-key")),
    "a folder as the identities": (h) => h.settings({ identities: h.at("checkpoints") }),
    ...Object.fromEntries(
      ["working", "checkpoints"].flatMap((name) => [
        [`${name} is a link`, (h) => linked(h, name)],
        [`${name} is not there`, (h) => rmSync(h.at(name), { recursive: true })],
        [`${name} is another account's`, (h) => shows(h, name, { uid: ME + 2 })],
        [`${name} is root's`, (h) => shows(h, name, { uid: 0 })],
        [`${name} is in a repository`, (h) => mkdirSync(h.at(name, ".git"))],
        ...[0o750, 0o720, 0o710, 0o704, 0o702, 0o701].map((mode) => [
          `${name} has mode ${mode.toString(8)}`,
          (h) => chmodSync(h.at(name), mode),
        ]),
      ]),
    ),
    ...Object.fromEntries(
      ["spool", "receipts"].flatMap((name) => [
        [`${name} is a link`, (h) => linked(h, name)],
        [`${name} is not there`, (h) => rmSync(h.at(name), { recursive: true })],
        [`${name} is a third account's`, (h) => shows(h, name, { uid: ME + 2 })],
        [`${name} has another group`, (h) => shows(h, name, { gid: process.getgid() + 1 })],
        ...[0o750, 0o2755, 0o2770, 0o2700].map((mode) => [
          `${name} has mode ${mode.toString(8)}`,
          (h) => chmodSync(h.at(name), mode),
        ]),
      ]),
    ),
    "the spool is a file": (h) => {
      rmSync(h.at("spool"), { recursive: true });
      writeFileSync(h.at("spool"), "");
      chmodSync(h.at("spool"), 0o2750);
    },
    "the spool is this account's": (h) => shows(h, "spool", { uid: ME }),
    "the receipts folder is the engine's": (h) => shows(h, "receipts", { uid: ENGINE }),
    ...Object.fromEntries(
      [
        ["working", "checkpoints"],
        ["checkpoints", "working"],
        ["working", "receipts"],
        ["checkpoints", "receipts"],
        ["receipts", "working"],
        ["receipts", "checkpoints"],
        ["working", "spool"],
        ["spool", "working"],
        ["receipts", "spool"],
        ["spool", "receipts"],
      ].map(([inner, outer]) => [
        `${inner} inside ${outer}`,
        (h) => {
          const path = h.at(outer, "in");
          mkdirSync(path);
          chmodSync(path, ["spool", "receipts"].includes(inner) ? 0o2750 : 0o700);
          h.settings({ [inner]: path });
          return { look: { [path]: { uid: inner === "spool" ? ENGINE : ME } } };
        },
      ]),
    ),
    "one folder for two": (h) => h.settings({ checkpoints: h.at("working") }),
  },
  busy: {
    "a lock of a process that runs": (h) =>
      writeFileSync(h.at("working", "lock"), JSON.stringify(identityOf(process.pid))),
  },
  "policy-mismatch": {
    "no policy": (h) => rmSync(h.at("spool", "policy.json")),
    "a policy that is a link": (h) => linked(h, join("spool", "policy.json")),
    "a policy of another account": (h) => shows(h, join("spool", "policy.json"), { uid: ME }),
    "a policy that is not valid": (h) => policy(h, "{}"),
    "a policy that is not text": (h) => policy(h, Buffer.from([0xff])),
    "a policy after a byte order mark": (h) => policy(h, `\uFEFF${policyText("orchestrate")}`),
    "a policy for private delivery": (h) => policy(h, PRIVATE_TEXT),
    ...Object.fromEntries(
      ["source", "destination", "owner", "publisher"].map((name) => [
        `another ${name}`,
        (h) =>
          policy(
            h,
            policyText("orchestrate", {
              [name]: name === "destination" ? { id: OTHER } : OTHER,
            }),
          ),
      ]),
    ),
  },
};
const ORDER = Object.keys(WRONG);

/** A host with a request that could be tried, so that only the change stops the call. */
function hostWith(t) {
  const host = makeHost(t);
  addRequest(host, "claim-1");
  return host;
}

describe("a computer where nothing is wrong", () => {
  it("lets the request through, and opens each secret once", async (t) => {
    const host = hostWith(t);
    const { answer, calls } = await recorded(host.root, () => call(host));
    assert.equal(answer.tried.length, 1);
    assert.deepEqual(answer.lines, [`security publish: pending ${nameOf("claim-1").slice(0, 8)}`]);
    assert.equal(answer.exit, 3);
    assert.deepEqual(
      calls.filter((c) => /(?:app-key|identities)$/.test(c) && !c.startsWith("lstatSync ")),
      ["openSync identities", "openSync app-key"],
    );
  });

  it("takes files of root, and a Docker socket that it cannot write", async (t) => {
    const host = hostWith(t);
    writeFileSync(host.at("docker.sock"), "", { mode: 0o400 });
    const asRoot = Object.fromEntries(
      ["settings.json", "app-key", "identities"].map((name) => [host.at(name), { uid: 0 }]),
    );
    const env = { DOCKER_HOST: `unix://${host.at("settings.json", "docker.sock")}` };
    const { tried } = await call(host, { look: asRoot, env });
    assert.equal(tried.length, 1);
  });

  it("asks for this publisher's own token by name only", async (t) => {
    const env = { AGENT_KIT_REPORTING_TOKEN: "" };
    assert.equal((await call(hostWith(t), { env })).tried.length, 1);
  });
});

for (const [reason, cases] of Object.entries(WRONG)) {
  describe(`refused ${reason}`, () => {
    for (const [what, change] of Object.entries(cases)) {
      it(what, async (t) => {
        const host = hostWith(t);
        await refuses(host, reason, change(host));
      });
    }
  });
}

describe("the order", () => {
  /** One fixture for each reason that any other can stand beside. */
  const ONE = {
    usage: () => ({ accounts: { platform: "darwin" } }),
    "factory-credential": WRONG["factory-credential"]["a GitHub token"],
    dormant: WRONG.dormant["the build's stage"],
    account: WRONG.account["Docker's default socket"],
    "settings-unsafe": (h) => linked(h, "settings.json"),
    busy: WRONG.busy["a lock of a process that runs"],
    "policy-mismatch": WRONG["policy-mismatch"]["no policy"],
  };
  for (const [i, first] of ORDER.entries()) {
    for (const second of ORDER.slice(i + 1)) {
      it(`${first} comes before ${second}`, async (t) => {
        const host = hostWith(t);
        const later = ONE[second](host);
        await refuses(host, first, joined(later, ONE[first](host)));
      });
    }
  }

  it("a request that is not valid comes after the policy", async (t) => {
    const host = makeHost(t);
    writeFileSync(host.at("spool", addRequest(host, "claim-1"), "more"), "");
    rmSync(host.at("spool", "policy.json"));
    await refuses(host, "policy-mismatch");
  });
});

describe("the shipped command", () => {
  /** The command line as it ships. */
  async function shipped(host, args, env = {}) {
    const lines = [];
    const io = { cwd: host.root, stdout: (l) => lines.push(l), stderr: (l) => lines.push(l), env };
    const { answer, calls } = await recorded(host.root, () => main(["security", ...args], io));
    return { exit: answer, lines, calls };
  }

  it("is dormant: it opens its settings alone and writes nothing", async (t) => {
    const host = hostWith(t);
    const before = treeOf(host);
    for (const more of [[], ["--request", nameOf("claim-1")]]) {
      const { exit, lines, calls } = await shipped(host, settingsArgs(host, ...more));
      assert.equal(exit, 1);
      assert.deepEqual(lines, refused("dormant"));
      assert.deepEqual(calls, ["lstatSync settings.json", "openSync settings.json"]);
    }
    assert.deepEqual(treeOf(host), before);
  });

  it("refuses as `usage` with 1, and a credential of the Factory before the stage", async (t) => {
    const host = hostWith(t);
    const bad = await shipped(host, ["publish-local", "--policy-file", "/x"]);
    assert.deepEqual([bad.exit, bad.lines], [1, refused("usage")]);
    const held = await shipped(host, settingsArgs(host), { GH_TOKEN: "x" });
    assert.deepEqual([held.exit, held.lines], [1, refused("factory-credential")]);
  });

  it("takes no stage from the environment or the settings", async (t) => {
    const host = hostWith(t);
    const env = { AGENT_KIT_STAGE: "preview", BUILD_STAGE: "preview" };
    assert.deepEqual((await shipped(host, settingsArgs(host), env)).lines, refused("dormant"));
    edit(host, (old) => ({ ...old, stage: "preview" }));
    assert.deepEqual((await shipped(host, settingsArgs(host))).lines, refused("usage"));
  });
});
