// What the engine cleans up when it starts and when it stops (ADR 0039): the Launcher's
// sandboxes it left behind, and its own open Claims. Everything is recovered from the
// tracker and the container runtime alone.
//
//   - Sandboxes: every Docker resource the Launcher labels `agent-kit.deep-scan`
//     (containers, networks, volumes). One engine runs per repository and the Launcher
//     labels no sandbox by engine, so this is every Launcher sandbox on the machine:
//     do not run `deep-scan` beside the engine.
//   - Claims: a live Claim of this engine's name, written as its identity, is released
//     with a reason: `engine-restart` at start (read by the sweep as an `error`, one free
//     retry) and `stopped` at a drain (never an Attempt).

import { claimsOf } from "../sweep/sweep-core.mjs";

const LABEL = "agent-kit.deep-scan";

/**
 * Removes the labelled sandboxes; returns what it removed. Absent Docker is not a failure.
 * `keep` holds the ids of sandboxes to leave alone: a container removed here leaves its
 * volumes behind, and a confidential audit's record still needs it to find their names.
 */
export function removeSandboxes({ runner, log, keep = [] }) {
  const removed = [];
  // Each resource with its label's value, which is the sandbox's id.
  const withId = (list) => {
    const field = list[0] === "volume" ? "Name" : "ID";
    const args = list.map((arg) => (arg === "-aq" ? "-a" : arg)).filter((arg) => arg !== "-q");
    return [...args, "--format", `{{.${field}}} {{.Label "${LABEL}"}}`];
  };
  const others = (stdout) =>
    String(stdout)
      .split("\n")
      .map((line) => line.split(" "))
      .filter(([, id, ...rest]) => id && rest.length === 0 && !keep.includes(id))
      .map(([resource]) => resource)
      .join("\n");
  for (const [list, remove, what] of [
    [["ps", "-aq", "--filter", `label=${LABEL}`], ["rm", "-f"], "container"],
    [["network", "ls", "-q", "--filter", `label=${LABEL}`], ["network", "rm"], "network"],
    [["volume", "ls", "-q", "--filter", `label=${LABEL}`], ["volume", "rm", "-f"], "volume"],
  ]) {
    const listed = runner("docker", keep.length ? withId(list) : list);
    if (listed.status !== 0) {
      if (what === "container" && listed.status !== null) {
        log(`restart: no sandboxes read (docker ${list[0]} exited ${listed.status})`);
      }
      return removed;
    }
    const ids = (keep.length ? others(listed.stdout) : String(listed.stdout))
      .split(/\s+/)
      .filter((id) => /^[A-Za-z0-9_.-]+$/.test(id));
    if (!ids.length) continue;
    const result = runner("docker", [...remove, ...ids]);
    if (result.status === 0) removed.push(...ids.map((id) => `${what} ${id}`));
    else log(`restart: could not remove ${what}s: ${String(result.stderr).trim().slice(0, 160)}`);
  }
  if (removed.length) log(`restart: removed ${removed.length} labelled sandbox resources`);
  return removed;
}

/**
 * Releases this engine's live Claims. `only(claim)` narrows them (a drain spares the
 * Claims of runs that finished). Returns `[{ issue, claim, state }]` of those released.
 */
export function releaseOwnClaims({ tracker, engine, reason, only = () => true, log }) {
  const released = [];
  const read = tracker.readState();
  for (const issue of read.issues ?? []) {
    for (const claim of claimsOf(issue, engine)) {
      if (claim.released !== undefined || claim.voided || !only(claim)) continue;
      try {
        tracker.release(claim.commentId, reason);
        released.push({
          issue: issue.number,
          claim: claim.claim,
          stage: claim.stage,
          attempt: claim.attempt,
          labels: issue.labels ?? [],
        });
      } catch (error) {
        log(`#${issue.number} could not release Claim ${claim.claim}: ${error.message}`);
      }
    }
  }
  return released;
}

/** The drain's move back: `planning` to `queued` and `building` to `planned`. */
export function moveBack({ tracker, released, log }) {
  const back = { planning: "queued", building: "planned" };
  for (const { issue, labels } of released) {
    const from = Object.keys(back).find((s) => labels.includes(`factory:${s}`));
    if (!from) continue;
    try {
      tracker.setState(issue, from, back[from]);
    } catch (error) {
      log(`#${issue} could not move back to ${back[from]}: ${error.message}`);
    }
  }
}
