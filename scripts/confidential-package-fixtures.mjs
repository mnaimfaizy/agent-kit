// What the suites of the package check around a confidential audit share: a
// made-up host with a made-up package tool, and one audit over it.

import {
  audit,
  confidentialOf,
  makeWorld,
  requestOf,
  toolIn,
  withHost,
} from "./confidential-audit-fixtures.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import { resultOf } from "./host-check-fixtures.mjs";
import { existsSync } from "node:fs";
import { readRecord } from "../cli/src/factory/run/confidential-record.mjs";

export const HANG = { "~set -eu": { hang: true } };
export const SECOND = "claim-second";
export const signal = () => new AbortController().signal;

/** A made-up host, the engine's side over it, and what that side did. */
export function hostWith({ plan, engine: over = {}, ...opts } = {}) {
  const world = withHost(makeWorld({ report: fixture("pr-clean"), ...opts }));
  const tool = toolIn(world.root, plan);
  const seen = { lines: [], failed: 0 };
  const engine = confidentialOf(world, {
    log: (line) => seen.lines.push(line),
    onFailedCheck: () => (seen.failed += 1),
    ...over,
  });
  const recordOf = (claim = world.claim) => readRecord(world.at("state"), claim);
  const inSpool = (claim = world.claim) => existsSync(world.at("spool", requestOf(claim)));
  return { world, tool, engine, seen, recordOf, inSpool };
}

/** The check before the audit, and then the audit; `over` as `audit` takes it. */
export async function audited({ world, engine, seen }, over = {}) {
  const host = await engine.prepare((line) => seen.lines.push(line), world.run.head);
  return { check: host.check, ...(await audit(world, { check: host.check, ...over })) };
}

/** Options of a second Claim of the same repository. */
export const second = (world) => ({ options: { ...world.run.options, claim: SECOND } });

export const beforeArgs = (world) => [
  "check",
  "--consumer",
  world.run.options.cwd,
  "--consumer-commit",
  world.run.head,
];
export const afterArgs = (world) => [...beforeArgs(world), "--after", resultOf().approval_sha256];
export const given = (world) => resultOf({ consumer_commit: world.run.head });
