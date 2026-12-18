// What the factory-mode Chief of Staff is as a Stage (ADR 0039): the build Stage's
// Launcher side. One Chief of Staff runs `/orchestrate --factory` in the sandbox. It reads a
// Snapshot the engine rewrites every pump, and writes an Outbox the engine reads live. It
// holds no GitHub credential and its sandbox mounts no host path (the drivers are
// mountless): the Snapshot is copied in read-only and re-copied as the engine rewrites it,
// and the Outbox is copied out to the engine's folder while the run is going
// (stage/factory-live.mjs). There is no Stage result file: the Outbox's `result` entry is
// the result, and the engine checks it.

import { routeSentence } from "./egress-route.mjs";
import { IDENTITY } from "./implement.mjs";

/**
 * The harness settings and the Support Level are the implement Stage's: the Chief of Staff
 * is the same kind of agent (it reads, plans work and starts Delegations that implement).
 */
export const STAGE = "implement";

/** This Stage takes `snapshotDir` and `outboxDir` and has no result file. */
export const FACTORY = true;

/** Where the sandbox holds the checkout. */
export const WORKSPACE = "/workspace";

export const IN_DIR = "/agent-kit/in";
export const BRIEF_PATH = `${IN_DIR}/brief.md`;
export const PROMPT_PATH = `${IN_DIR}/prompt.md`;
/** The newest Snapshot generation, a link the Launcher swaps; read-only to the agent. */
export const SNAPSHOT_PATH = "/agent-kit/snapshot";
/** Where the Snapshot generations are copied in (each read-only). */
export const SNAPSHOTS_DIR = "/agent-kit/snapshots";
/** The folder the agent writes its Outbox entries in. */
export const OUTBOX_PATH = "/agent-kit/outbox";
/** Only the folder of it is made; no file is read from it. */
export const RESULT_PATH = "/agent-kit/out/none";

export const MAX_RESULT_BYTES = 0;
export const RESULT_NAME = "result";
/** The most one Outbox file (a push's bundle) holds, and all of them together. */
export const MAX_OUTBOX_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_OUTBOX_BYTES = 256 * 1024 * 1024;
/** The most a Snapshot holds. */
export const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
/** A Delegation's bundle (`delegations/<id>.bundle`) is counted apart, so a few of them never starve the Snapshot's facts. */
export const MAX_SNAPSHOT_BUNDLES_BYTES = 256 * 1024 * 1024;
/** How often the Snapshot is re-copied in and the Outbox copied out while the agent runs. */
export const PUMP_MS = 2_000;

export const LIMITS = Object.freeze({
  setupMinutes: 20,
  scanMinutes: 240,
  turns: 400,
  tokens: 80_000_000,
});

export const DOCS_PAGE = "factory/engine.md";

/** A stopped run's Outbox is read as far as it got; the engine checks it. */
export const markStopped = (data) => data;
export const stoppedNote = () => "the engine reads the Outbox as it stands";

/**
 * The brief with the engine's host folders replaced by the sandbox's own paths: the sandbox
 * mounts no host path, so a host path in the brief names nothing the agent can reach.
 */
export function sandboxBrief(brief, { snapshotDir, outboxDir }) {
  const named = (dir) => [...new Set([dir, dir.replaceAll("\\", "/")])];
  let text = brief;
  // Longest first, so one folder inside the other is not half replaced.
  const pairs = [
    ...named(snapshotDir).map((d) => [d, SNAPSHOT_PATH]),
    ...named(outboxDir).map((d) => [d, OUTBOX_PATH]),
  ].sort((a, b) => b[0].length - a[0].length);
  for (const [host, inside] of pairs) text = text.split(host).join(inside);
  return text;
}

export const PROMPT = `Read the brief at ${BRIEF_PATH} and follow it exactly. Your Snapshot is ${SNAPSHOT_PATH} (read-only); write your Outbox entries to ${OUTBOX_PATH}.\n`;

/** What `prepareScript` could not do. */
export const PREPARE_FAILED = "FAILED  the sandbox's git identity could not be set.";

/**
 * Sets the identity the Chief of Staff's commits carry, the implement Stage's, which the
 * engine's bundle check requires of every commit (checks/bundle-paths.mjs). The sandbox holds
 * no repository, so it is the agent user's own git config.
 */
export function prepareScript() {
  return [
    "set -e",
    `git config --global user.name '${IDENTITY.name}'`,
    `git config --global user.email '${IDENTITY.email}'`,
  ].join("\n");
}

/** The Launcher's own opening of the brief, before the engine's. */
export function briefPreamble(shape) {
  const { checkoutConfig, instructionFiles } = shape;
  const listed = (paths) => paths.map((p) => `\`${p}\``).join(", ");
  return [
    "# Stage brief, from the agent-kit Launcher",
    "",
    "You are the Chief of Staff in factory mode, inside a closed, disposable sandbox. " +
      routeSentence(shape) +
      ", and the harness's own web and server-side tools are off. You hold no GitHub credential: the engine reads your Outbox and acts for you. Nothing you change outside the Outbox is kept.",
    "",
    `- The repository: \`${WORKSPACE}\`, a copy of the checked-out commit, with no \`.git\` folder.`,
    `- Your Snapshot: \`${SNAPSHOT_PATH}\`, read-only. The engine replaces it every few seconds: read it again before you decide.`,
    `- Your Outbox: \`${OUTBOX_PATH}\`, writable. The engine reads each file as soon as it is whole, so write a bundle before the entry that names it.`,
    `- The harness's own config is not in the copy (${listed(checkoutConfig)}), so none of it could configure you.`,
    `- The files the harness loads by itself (${listed(instructionFiles)}) are the trusted commit's.`,
    "",
    "-----",
    "",
    "",
  ].join("\n");
}
