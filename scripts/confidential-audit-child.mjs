// The suites' own child for a confidential audit of the engine: the shipped one
// with a gate that admits, and a stand-in for age. The production build refuses
// every such run, so only a child like this shows what follows an admission. A
// static test keeps shipped code from naming it. `$HOME/scenario.json` says
// what goes wrong.

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runnerFor } from "../cli/src/exec.mjs";
import { confidentialChild } from "../cli/src/factory/run/confidential-child.mjs";
import { checkAuditPath, createAuditGate } from "../cli/src/security/audit-gate.mjs";
import { createReportingEligibility } from "../cli/src/security/eligibility.mjs";
import { fakeSpawn } from "./audit-transfer-fakes.mjs";
import { watchPoints } from "./confidential-kill-points.mjs";
import {
  admitting,
  COMMIT,
  fakeVerifier,
  INSPECTED,
  NOW,
  PREVIEW,
} from "./reporting-eligibility-fixtures.mjs";

const at = (name) => join(process.env.HOME, name);
const {
  crash = null,
  reason = null,
  canary = "",
  points = null,
} = JSON.parse(readFileSync(at("scenario.json"), "utf8"));
const throwSoon = () =>
  setImmediate(() => {
    throw new Error(canary);
  });

const { reportingEligibility } = createReportingEligibility({
  stage: PREVIEW,
  verifier: fakeVerifier(admitting("orchestrate")),
  now: () => NOW,
});
const admits = createAuditGate({
  eligibility: (input) => reportingEligibility({ ...input, kit: { commit: COMMIT } }),
  facts: INSPECTED.map((id) => ({ id, value: true })),
});
const seals = fakeSpawn((args, stdin) => {
  writeFileSync(at("sealed-input.json"), stdin);
  if (crash === "seal") throwSoon();
  return { stdout: randomBytes(4000) };
});

const runner = runnerFor("deep-scan");
let watched = runner;
if (points !== null) {
  const point = watchPoints(points);
  const send = process.send.bind(process);
  process.send = (message, ...rest) => {
    point(`send ${message.type}${message.type === "line" ? ` ${message.line}` : ""}`);
    return send(message, ...rest);
  };
  watched = (cmd, args, opts) => {
    if (args.slice(0, 2).includes("rm")) {
      point(`${cmd} ${args.slice(0, args.indexOf("rm") + 1).join(" ")}`);
    }
    return runner(cmd, args, opts);
  };
  watched.start = runner.start;
}

confidentialChild(process, {
  runner: watched,
  gate: (opts) => {
    if (crash === "gate") throw new Error(canary);
    if (reason === "production") return checkAuditPath(opts);
    return reason === null ? admits(opts) : { refused: reason };
  },
  provingRun: true,
  platform: "linux",
  modelApi: "http://127.0.0.1:9",
  sealSeams: { qualify: () => ({ ok: true }), spawnAsync: seals.spawnAsync },
});
