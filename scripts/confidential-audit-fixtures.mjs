// What the suites of the engine's confidential audit share: a folder that holds
// a whole made-up host, whose `docker` and `runsc` are real processes that only
// answer from a file, and one run of the engine's side over a real child. The
// folder of the stand-ins is the whole PATH, with git beside them.

import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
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

import { startConfidentialChild } from "../cli/src/exec.mjs";
import { confidentialAudit } from "../cli/src/factory/run/confidential-audit.mjs";
import { runFolder } from "../cli/src/factory/run/confidential-record.mjs";
import { POLICY_PATH } from "../cli/src/security/audit-gate.mjs";
import { tmp } from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, stageHost } from "./cli-stage-fixtures.mjs";
import { NAME, policyText, SOURCE } from "./reporting-eligibility-fixtures.mjs";

export const CHILD = fileURLToPath(new URL("confidential-audit-child.mjs", import.meta.url));
export const DOCKER = "made-up-docker-id";
export const BASE = "b".repeat(40);

/** What the engine's audit asks of Docker beside the sandbox itself. */
export const STORES = {
  "info --format {{.ID}}": { status: 0, stdout: `${DOCKER}\n` },
  "container inspect --format {{json .Mounts}}": { status: 0, stdout: "[]\n" },
};

// An answer is found as `replyFor` finds it. `hang` runs until it is killed.
const STAND_IN = `#!${process.execPath}
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const { basename, join } = require("node:path");
const cmd = basename(process.argv[1]);
const args = process.argv.slice(2);
const joined = args.join(" ");
const at = (name) => join(__dirname, name);
appendFileSync(at("calls.jsonl"), JSON.stringify([cmd, ...args]) + "\\n");
const answers = JSON.parse(readFileSync(at(cmd + ".json"), "utf8"));
const keys = Object.keys(answers);
const sub = keys.find((k) => k.startsWith("~") && joined.includes(k.slice(1)));
const prefix = keys
  .filter((k) => !k.startsWith("~") && k !== "*" && joined.startsWith(k))
  .sort((a, b) => b.length - a.length)[0];
const reply = answers[joined] ?? answers[sub] ?? answers[prefix] ?? answers["*"] ?? {};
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
export function makeWorld({ report, extra = {}, scenario = {}, policy } = {}) {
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

/** Runs the engine's side in this process, over `module` as its child. */
export async function audit(world, { module = CHILD, signal, onChild = () => {}, ...over } = {}) {
  const lines = [];
  let child;
  try {
    const answer = await confidentialAudit({
      ...world.run,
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
const { run, module } = JSON.parse(process.argv[1]);
await confidentialAudit({
  ...run,
  signal: new AbortController().signal,
  log: () => {},
  startChild: (env) => startConfidentialChild(env, module),
});
`;

/** Runs the engine's side in a process of its own, which a test can kill. */
export function engineProcess(world, module = CHILD) {
  const given = JSON.stringify({ run: world.run, module });
  return spawn(process.execPath, ["--input-type=module", "--eval", ENGINE, given], {
    env: {},
    stdio: "ignore",
  });
}
