// Runs a built sweep bundle many times in one process: the bundle's text as a
// function of the few globals it reaches, so a suite can compare two bundles
// over every sweep fixture without a process for each.

import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import * as path from "node:path";
import { parseArgs, types } from "node:util";

import { createStandIn, stateOfFixture } from "./factory-github-stand-in.mjs";

const MODULES = {
  "node:crypto": { createHash },
  "node:fs": { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync },
  "node:path": path,
  "node:util": { parseArgs, types },
};

const IMPORT = /^import \{ ([^}]+) \} from "([^"]+)";\n/gm;

/** The bundle as `(globals) => void`; it refuses a `node:` import it has no stand-in or module for. */
export function loadBundle(text) {
  const names = [...text.matchAll(IMPORT)].flatMap(([, list, module]) =>
    list.split(", ").map((name) => ({ name, module })),
  );
  const outside = names.filter(
    ({ name, module }) => module !== "node:child_process" && !(name in (MODULES[module] ?? {})),
  );
  if (outside.length) throw new Error(`the driver has no ${outside.map((n) => n.name).join(", ")}`);
  const globals = ["process", "Date", "globalThis"];
  const body = new Function(
    ...globals,
    ...names.map((n) => n.name),
    `"use strict";\n${text.replace(IMPORT, "")}`,
  );
  return (given) =>
    body(
      ...globals.map((g) => given[g]),
      ...names.map(({ name, module }) =>
        module === "node:child_process" ? given[name] : MODULES[module][name],
      ),
    );
}

/**
 * One sweep of `bundle` over a core fixture: every `gh` call with its input, what it printed, its
 * exit code, the issues it left, and the calls the stand-in did not know.
 */
export function sweepFixture(bundle, fixture, { env = {}, git, onCall, log }) {
  const standIn = createStandIn({ ...stateOfFixture(fixture), onCall });
  const now = Date.parse(fixture.now);
  let nonces = 0;
  const out = [];
  const process = {
    argv: ["node", "sweep.mjs"],
    env: {
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "1001",
      AGENT_KIT_FACTORY_ENABLED: fixture.killSwitch ?? "",
      AGENT_KIT_FACTORY_DAILY_TOKENS: fixture.config?.daily_override ?? "",
      ...env,
    },
    cwd: () => "/checkout",
    execPath: "/node",
    stdout: { write: (text) => (log?.(["line", text]), out.push(text)) },
    stderr: { write: (text) => (log?.(["error", text]), out.push(`stderr: ${text}`)) },
    exitCode: undefined,
  };
  bundle({
    process,
    Date: class extends Date {
      constructor(...args) {
        super(...(args.length ? args : [now]));
      }
      static now = () => now;
    },
    globalThis: {
      crypto: { randomUUID: () => `${String(++nonces).padStart(8, "0")}-0000` },
    },
    spawnSync: (command, args, options = {}) =>
      command === "gh"
        ? (log?.(["request", args, options.input ?? null]), standIn.gh(args, options.input))
        : git(command, args, options),
  });
  return {
    calls: standIn.calls,
    out: out.join(""),
    exit: process.exitCode,
    issues: standIn.issues,
    unknown: standIn.unknown,
  };
}

const OID = "0b1ec7".padEnd(40, "0");

/** Git as `sweepFixture` needs it, for a checkout whose commit holds `policy`, the reporting policy's text, or none. */
export function gitHolding(policy) {
  const done = (stdout) => ({ status: 0, stdout, stderr: "" });
  return (command, [, , sub, ...rest]) => {
    const path = rest.at(-1);
    if (command === "git" && sub === "rev-parse") return done(`${"c0ffee".padEnd(40, "1")}\n`);
    if (command === "git" && sub === "ls-tree") {
      if (policy === undefined) return done("");
      const kind = path.endsWith(".json") ? "100644 blob" : "040000 tree";
      return done(`${kind} ${OID}\t${path}\0`);
    }
    if (command === "git" && sub === "cat-file" && path === OID) return done(Buffer.from(policy));
    throw new Error(`the stand-in for Git does not know ${sub} ${path}`);
  };
}
