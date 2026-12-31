// What the suites of the engine's confidential audit share: a folder that holds
// a whole made-up host, whose `docker` and `runsc` are real processes that only
// answer from a file, and one run of the engine's side over a real child. The
// folder of the stand-ins is the whole PATH, with git beside them.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { runnerFor, startConfidentialChild } from "../cli/src/exec.mjs";
import { confidentialAudit } from "../cli/src/factory/run/confidential-audit.mjs";
import { createConfidential, HOST_SETTING } from "../cli/src/factory/run/confidential-handover.mjs";
import { runFolder } from "../cli/src/factory/run/confidential-record.mjs";
import { STARTER_VAR } from "../cli/src/host-starter.mjs";
import { deliveryIdentity } from "../cli/src/security/audit-delivery.mjs";
import { POLICY_PATH } from "../cli/src/security/audit-gate.mjs";
import { tmp } from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, stageHost } from "./cli-stage-fixtures.mjs";
import { follows, resultOf, standInTool } from "./host-check-fixtures.mjs";
import { NAME, policyText, PUBLISHER, SOURCE } from "./reporting-eligibility-fixtures.mjs";

export const CHILD = fileURLToPath(new URL("confidential-audit-child.mjs", import.meta.url));
export const DOCKER = "made-up-docker-id";
export const BASE = "b".repeat(40);

/** What the engine's audit asks of Docker beside the sandbox itself. */
export const STORES = {
  "info --format {{.ID}}": { status: 0, stdout: `${DOCKER}\n` },
  "container inspect --format {{json .Mounts}}": { status: 0, stdout: "[]\n" },
};

// An answer is found as `replyFor` finds it. `hang` runs until it is killed. A
// Docker that remembers answers first for what it was asked to make and remove:
// each thing is a file `<kind>~<name>`, and a run's container has a volume or two.
const STAND_IN = `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const { basename, join } = require("node:path");
const cmd = basename(process.argv[1]);
const args = process.argv.slice(2);
const joined = args.join(" ");
const at = (name) => join(__dirname, name);
appendFileSync(at("calls.jsonl"), JSON.stringify([cmd, ...args]) + "\\n");
function remembered() {
  const { readdirSync, rmSync } = require("node:fs");
  const things = at("things");
  if (cmd !== "docker" || !existsSync(things)) return null;
  const [verb, sub] = args;
  const add = (kind, name) => writeFileSync(join(things, kind + "~" + name), "");
  const drop = (kind, name) => rmSync(join(things, kind + "~" + name), { force: true });
  const all = (kind) =>
    readdirSync(things).filter((f) => f.startsWith(kind + "~")).map((f) => f.slice(kind.length + 1));
  // One with a name outlives its container, also with --volumes.
  const volumesOf = (name) => ["vol-" + name, ...(existsSync(at("named")) ? ["named-" + name] : [])];
  const after = (flag) => args[args.indexOf(flag) + 1];
  const names = (from) => args.slice(from).filter((a) => !a.startsWith("-"));
  const lines = (list) => ({ stdout: list.map((l) => l + "\\n").join("") });
  const list = (kind) => {
    const filter = after("--filter");
    const [by, value] = [filter.slice(0, filter.indexOf("=")), filter.slice(filter.indexOf("=") + 1)];
    const id = value.split("=")[1];
    const wanted = by === "label" ? (id ? "agent-kit-deep-" + id : "agent-kit-deep-") : value.replace("*:*", "");
    const found = all(kind).filter((name) => name.includes(wanted));
    if (joined.includes("{{.Label ")) return lines(found.map((n) => n + " " + n.split("-")[3]));
    return lines(found.map((name) => "0123456789ab " + name));
  };
  if (verb === "run" && args.includes("--name")) {
    const name = after("--name");
    add("container", name);
    if (args.includes("--init") && !name.includes("-relay")) volumesOf(name).forEach((v) => add("volume", v));
    return null;
  }
  if (verb === "rm") {
    for (const name of names(1)) {
      drop("container", name);
      if (args.includes("--volumes")) drop("volume", "vol-" + name);
    }
    return {};
  }
  if (verb === "build") add("image", after("--tag"));
  if (verb === "network" && sub === "create") add("network", args.at(-1));
  if (verb === "network" && sub === "rm") names(2).forEach((name) => drop("network", name));
  if (verb === "image" && sub === "rm") names(2).forEach((name) => drop("image", name));
  if (verb === "volume" && sub === "rm") names(2).forEach((name) => drop("volume", name));
  if (sub === "rm") return {};
  if (verb === "container" && sub === "inspect" && joined.includes(".Mounts")) {
    if (!all("container").includes(args.at(-1))) return { status: 1 };
    const mounts = volumesOf(args.at(-1)).map((Name) => ({ Type: "volume", Name }));
    return { stdout: JSON.stringify(mounts) + "\\n" };
  }
  if (verb === "ps") return list("container");
  if (verb === "network" && sub === "ls") return list("network");
  if (verb === "image" && sub === "ls") return list("image");
  if (verb === "volume" && sub === "ls") return args.includes("--filter") ? {} : lines(all("volume"));
  return null;
}
const answers = JSON.parse(readFileSync(at(cmd + ".json"), "utf8"));
const keys = Object.keys(answers);
const sub = keys.find((k) => k.startsWith("~") && joined.includes(k.slice(1)));
const prefix = keys
  .filter((k) => !k.startsWith("~") && k !== "*" && joined.startsWith(k))
  .sort((a, b) => b.length - a.length)[0];
// A stand-in can be broken after the audit, for a question or a removal.
const broken = existsSync(at("broken.json")) ? JSON.parse(readFileSync(at("broken.json"), "utf8")) : {};
const fault = Object.keys(broken).find((k) => joined.includes(k));
const reply = broken[fault] ?? remembered() ?? answers[joined] ?? answers[sub] ?? answers[prefix] ?? answers["*"] ?? {};
// What \`wait\` names is held until \`go\` is there, and then goes on as if nothing had been.
if (existsSync(at("wait")) && joined.includes(readFileSync(at("wait"), "utf8"))) {
  writeFileSync(at("hanging"), String(process.pid));
  const cell = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; i < 3000 && !existsSync(at("go")); i += 1) Atomics.wait(cell, 0, 0, 10);
}
if (reply.hang) {
  writeFileSync(at("hanging"), String(process.pid));
  setInterval(() => {}, 1000);
} else {
  process.stdin.resume();
  process.stdout.write(Buffer.from(reply.base64 ?? reply.stdout ?? "", reply.base64 ? "base64" : "utf8"));
  process.stderr.write(reply.stderr ?? "");
  process.stdin.on("end", () => process.exit(reply.status ?? 0));
}
`;

let git;
/** A made-up host with a repository that asks for a confidential audit of the engine. */
export function makeWorld({ report, extra = {}, scenario = {}, policy, remembers = false } = {}) {
  const root = mkdtempSync(join(tmp, "world-"));
  const at = (...names) => join(root, ...names);
  for (const name of ["bin", "home", "state", "tmp"]) mkdirSync(at(name));
  const host = stageHost({ report, extra: { ...STORES, ...extra } });
  for (const cmd of ["docker", "runsc"]) {
    copyFileSync(join(host.dir, `${cmd}.json`), at("bin", `${cmd}.json`));
    writeFileSync(at("bin", cmd), STAND_IN, { mode: 0o755 });
  }
  git ??= execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  symlinkSync(git, at("bin", "git"));
  if (remembers) mkdirSync(at("bin", "things"));
  if (remembers === "named") writeFileSync(at("bin", "named"), "");
  writeFileSync(at("home", "scenario.json"), JSON.stringify(scenario));
  writeFileSync(at("brief.md"), "# The brief\n");
  writeFileSync(at("age"), "not age\n", { mode: 0o755 });
  const repo = auditRepo({ [POLICY_PATH]: policy ?? policyText("orchestrate") });
  const head = execFileSync(git, ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  const claim = `claim-${randomBytes(4).toString("hex")}`;
  return {
    at,
    claim,
    folder: runFolder(at("state"), claim),
    run: {
      options: {
        stage: "audit",
        cwd: repo,
        harness: "claude-code",
        briefPath: at("brief.md"),
        trustedRef: head,
        reportingKind: "orchestrate",
        repositoryId: SOURCE,
        repository: NAME,
        issue: "7",
        claim,
        base: BASE,
        agePath: at("age"),
        limitFlags: {},
      },
      head,
      stateDir: at("state"),
      stageEnv: {
        PATH: at("bin"),
        HOME: at("home"),
        ANTHROPIC_API_KEY: randomBytes(16).toString("hex"),
      },
      env: { TMPDIR: at("tmp") },
    },
    calls: () =>
      existsSync(at("bin", "calls.jsonl"))
        ? readFileSync(at("bin", "calls.jsonl"), "utf8")
            .trimEnd()
            .split("\n")
            .map((l) => JSON.parse(l))
        : [],
    /** The process id of the stand-in that hangs, once it does. */
    hanging: () => until(() => numberIn(at("bin", "hanging"))),
    record: () =>
      JSON.parse(readFileSync(join(runFolder(at("state"), claim), "record.json"), "utf8")),
    left: () => readdirSync(at("state"), { recursive: true }).sort(),
    /** What the Docker that remembers still holds, a base image aside. */
    things: () => readdirSync(at("bin", "things")).sort(),
  };
}

const numberIn = (path) => (existsSync(path) ? Number(readFileSync(path, "utf8")) : 0);

/** Waits until `test` gives something true, and gives it. */
export async function until(test) {
  for (let i = 0; i < 1500; i += 1) {
    const got = test();
    if (got) return got;
    await sleep(10);
  }
  throw new Error("it did not come in time");
}

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A check that passed before a run and passes again after it, for a run that no tool is asked for. */
export const passingCheck = () => {
  const result = resultOf();
  return { result, after: async () => ({ result }) };
};

/** Runs the engine's side in this process, over `module` as its child. */
export async function audit(world, { module = CHILD, signal, onChild = () => {}, ...over } = {}) {
  const lines = [];
  let child;
  try {
    const answer = await confidentialAudit({
      ...world.run,
      check: passingCheck(),
      signal: signal ?? new AbortController().signal,
      log: (line) => lines.push(line),
      startChild: (env) => {
        child = startConfidentialChild(env, module);
        onChild(child);
        return child;
      },
      ...over,
    });
    return { answer, lines, child };
  } finally {
    if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
}

const ENGINE = `
import { confidentialAudit } from ${JSON.stringify(new URL("../cli/src/factory/run/confidential-audit.mjs", import.meta.url).href)};
import { startConfidentialChild } from ${JSON.stringify(new URL("../cli/src/exec.mjs", import.meta.url).href)};
import { passingCheck } from ${JSON.stringify(import.meta.url)};
import { createLocalEngine } from ${JSON.stringify(new URL("../cli/src/factory/engine/local-engine.mjs", import.meta.url).href)};
import { writeFileSync } from "node:fs";
const { run, module, draining } = JSON.parse(process.argv[1]);
const engine = createLocalEngine({
  identity: "dev",
  context: () => ({}),
  pipelines: {
    security: ({ signal }) =>
      confidentialAudit({
        ...run,
        check: passingCheck(),
        env: { ...process.env, ...run.env },
        signal,
        log: () => {},
        startChild: (env) => startConfidentialChild(env, module),
      }),
  },
});
process.once("SIGINT", () => {
  writeFileSync(draining, "");
  engine.drain({ timeoutMs: 0, wait: () => new Promise(() => {}) });
});
engine.startStage({ issue: 7, stage: "security", attempt: 1, claim: run.options.claim });
await engine.idle();
`;

/**
 * Runs the engine's side in a process of its own, with a group of its own, which a test can
 * signal. A first SIGINT drains it as in `factory run`, once the file `draining` is there.
 */
export function engineProcess(world, { env = {} } = {}) {
  const given = JSON.stringify({ run: world.run, module: CHILD, draining: world.at("draining") });
  return spawn(process.execPath, ["--input-type=module", "--eval", ENGINE, given], {
    env,
    detached: true,
    stdio: "ignore",
  });
}

/**
 * Asserts that none of `canaries` is in a file of the engine's folders, in a command for a
 * runtime, or in `seen`: what the engine printed, sent and wrote elsewhere.
 */
export function assertHidden(world, canaries, seen) {
  const holds = (bytes, where) => {
    for (const text of canaries) assert.ok(!bytes.includes(text), `${where} holds a canary`);
  };
  holds(JSON.stringify(seen), "a line, a call, a comment or a record");
  holds(JSON.stringify(world.calls()), "a command");
  for (const folder of ["state", "spool", "receipts", "tmp", "runs"]) {
    if (!existsSync(world.at(folder))) continue;
    for (const entry of readdirSync(world.at(folder), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      holds(readFileSync(join(entry.parentPath, entry.name)), `${folder}: ${entry.name}`);
    }
  }
}

const isUnder = (path, folder) => path === folder || path.startsWith(`${folder}/`);

/**
 * Gives the world a host that could deliver: the spool, the receipts folder and
 * the settings file, each as rule and page ask for them.
 */
export function withHost(world, { settings = {} } = {}) {
  for (const name of ["spool", "receipts"]) {
    mkdirSync(world.at(name));
    chmodSync(world.at(name), 0o2750);
  }
  writeFileSync(
    world.at("host.json"),
    JSON.stringify({
      version: 1,
      spool: world.at("spool"),
      receipts: world.at("receipts"),
      publisher: PUBLISHER,
      age: world.at("age"),
      ...settings,
    }),
    { mode: 0o600 },
  );
  world.root = world.at();
  toolIn(world.root);
  return world;
}

const TOOL = "tool.mjs";

/** The host's package tool is made up: it passes every check unless a test gives it another plan. */
export function toolIn(root, plan = [follows()]) {
  return standInTool(root, plan, TOOL);
}

/** The publisher's account is made up: what is in the receipts folder is shown as its own. */
export const accountsOf = (root) => ({
  look: (path, info) => ({
    uid: isUnder(path, join(root, "receipts")) ? PUBLISHER : info.uid,
    gid: info.gid,
    mode: info.mode,
  }),
  qualify: () => ({ ok: true }),
  hostTool: join(root, TOOL),
});

/** A runner whose whole PATH is the world's stand-ins. */
export function runnerOf(root, { onCommand = () => {} } = {}) {
  const real = runnerFor("factory-run");
  const env = { PATH: join(root, "bin"), HOME: join(root, "home") };
  const own = (opts = {}) => ({ ...opts, env: { ...opts.env, ...env } });
  const runner = (cmd, args, opts) => {
    onCommand([cmd, ...args]);
    return real(cmd, args, own(opts));
  };
  runner.start = (cmd, args, opts) => {
    onCommand([cmd, ...args]);
    return real.start(cmd, args, own(opts));
  };
  return runner;
}

/** The engine's side beside the audit, over the world's stand-ins. */
export function confidentialOf(
  { root, run },
  { log = () => {}, onCommand = () => {}, onRemoval = () => {}, ...over } = {},
) {
  return createConfidential({
    runner: runnerOf(root, {
      onCommand(command) {
        onCommand(command);
        if (command.slice(1, 3).includes("rm")) {
          onRemoval(command.slice(1, command.indexOf("rm") + 1).join(" "));
        }
      },
    }),
    // What the tool sets for an engine that it starts.
    env: { [HOST_SETTING]: join(root, "host.json"), [STARTER_VAR]: String(process.ppid) },
    stateDir: run.stateDir,
    cwd: run.options.cwd,
    fetchCommit: () => run.head,
    isRunning: () => false,
    now: Date.now,
    log,
    accounts: accountsOf(root),
    ...over,
  });
}

/** The name of a Claim's request in the spool. */
export const requestOf = (claim) =>
  createHash("sha256").update(`orchestrate:${SOURCE}:${claim}`).digest("hex");

/** The receipt that the publisher's account writes for the world's run, `over` changing it. */
export function receiptOf({ root, claim }, over = {}) {
  const path = join(root, "state", "confidential", claim, "record.json");
  const { source, head, base, key, destination } = JSON.parse(readFileSync(path, "utf8"));
  const execution = { version: 1, source, mode: "pr", head, base, execution: key };
  return {
    version: 1,
    delivery: deliveryIdentity(execution, destination),
    execution,
    destination,
    confirmed: 1_800_000_000_000,
    ...over,
  };
}

/** Puts a file of the publisher's account into the receipts folder. */
export function putReceived({ root }, name, value) {
  const path = join(root, "receipts", name);
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  chmodSync(path, 0o640);
  return path;
}

/** The world's run is delivered: its receipt, the note on its package and then the note `done`. */
export function putDelivered(world, note = { made: "up" }) {
  putReceived(world, requestOf(world.claim), receiptOf(world));
  putReceived(world, `${requestOf(world.claim)}.package`, note);
  putReceived(world, `${requestOf(world.claim)}.done`, "");
}

/** The host as it is now, copied to a folder of its own with every mode kept. */
export function copyOf({ root, claim, run }) {
  const copy = join(mkdtempSync(join(tmp, "copy-")), "world");
  execFileSync("/bin/cp", ["-a", root, copy]);
  const own = (path) => path.replace(root, copy);
  // The settings name the spool and the receipts folder by their whole paths.
  const settings = join(copy, "host.json");
  writeFileSync(settings, readFileSync(settings, "utf8").replaceAll(`${root}/`, `${copy}/`));
  return {
    root: copy,
    claim,
    run: {
      ...run,
      stateDir: own(run.stateDir),
      stageEnv: { ...run.stageEnv, PATH: own(run.stageEnv.PATH), HOME: own(run.stageEnv.HOME) },
      env: { TMPDIR: own(run.env.TMPDIR) },
    },
  };
}

/** Every path below the state folder and the spool, with the run's own names replaced. */
export const treeOf = ({ root, claim }) =>
  ["state", "spool"].flatMap((folder) =>
    readdirSync(join(root, folder), { recursive: true })
      .map((path) =>
        join(folder, path).replace(requestOf(claim), "REQUEST").replace(claim, "CLAIM"),
      )
      .sort(),
  );
