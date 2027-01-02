// What the engine cleans up when it starts and stops, from the tracker and the
// container runtime alone: the Launcher's sandboxes it left (every resource labelled
// `agent-kit.deep-scan`, so run no `deep-scan` beside the engine), and its own open Claims,
// released `engine-restart` at start (one free retry) and `stopped` at a drain (no Attempt).
// A security Claim under confidential delivery is left to the sweep, which releases it by the
// evidence of its run; a note keeps why the run ended.

import { applyVoid } from "../labels/voided.mjs";
import { renderEndingNote, securityEndingNote } from "../sweep/security-evidence.mjs";
import { parseClaimBase } from "../sweep/security-hold.mjs";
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

/** Whether a Claim's audit is delivered confidentially, as its comment or a run record says. */
const inForce = (issue, claim, hasRecord) =>
  claim.stage === "security" &&
  (parseClaimBase((issue.comments ?? []).find((c) => c.id === claim.commentId)?.body) !==
    undefined ||
    hasRecord(claim.claim));

/** Writes why a run ended, once for its Claim. */
function noteEnding({ tracker, engine, issue, claim, why }) {
  const isEngine = (login) => String(login).toLowerCase() === engine.identity.toLowerCase();
  // A note that someone else edited counts for nothing, so it is written again.
  if (securityEndingNote(applyVoid(issue, isEngine).comments, isEngine, claim.claim) !== null) {
    return;
  }
  tracker.postComment(issue.number, renderEndingNote(why, claim.claim));
}

/**
 * What the drain does right before it cancels a run. The engine holds no Claim without the
 * lease, so it writes nothing without it. It never throws: the run is cancelled either way.
 */
export function noteStoppedRun({ tracker, engine, run, stillHeld, hasRecord, log }) {
  try {
    // Without confidential delivery the drain makes no request it did not make before: a
    // confidential audit is started on a base, and a run record is read from this computer.
    if (run.stage !== "security" || (run.base === undefined && !hasRecord(run.claim))) return;
    if (!stillHeld()) return;
    const issue = (tracker.readState().issues ?? []).find((i) => i.number === run.issue);
    const claim = claimsOf(issue ?? { comments: [] }, engine).find(
      (c) => c.claim === run.claim && c.released === undefined && !c.voided,
    );
    if (!claim || !inForce(issue, claim, hasRecord)) return;
    noteEnding({ tracker, engine, issue, claim, why: "stopped" });
  } catch (error) {
    log(`drain: #${run.issue} could not note why Claim ${run.claim} ended: ${error.message}`);
  }
}

/**
 * Releases this engine's live Claims. `only(claim)` narrows them (a drain spares the
 * Claims of runs that finished). A security Claim in force is left, `left: true` in what is
 * returned, and with `noteRestart` the restart is noted for it. Returns `[{ issue, claim,
 * stage, attempt, labels, left? }]`.
 */
export function releaseOwnClaims({
  tracker,
  engine,
  reason,
  only = () => true,
  hasRecord = () => false,
  noteRestart = false,
  log,
}) {
  const released = [];
  const read = tracker.readState();
  for (const issue of read.issues ?? []) {
    for (const claim of claimsOf(issue, engine)) {
      if (claim.released !== undefined || claim.voided || !only(claim)) continue;
      const entry = {
        issue: issue.number,
        claim: claim.claim,
        stage: claim.stage,
        attempt: claim.attempt,
        labels: issue.labels ?? [],
      };
      if (inForce(issue, claim, hasRecord)) {
        released.push({ ...entry, left: true });
        try {
          if (noteRestart) {
            noteEnding({ tracker, engine, issue, claim, why: "engine-restart" });
          }
        } catch (error) {
          log(
            `#${issue.number} could not note the restart for Claim ${claim.claim}: ${error.message}`,
          );
        }
        continue;
      }
      try {
        tracker.release(claim.commentId, reason);
        released.push(entry);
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
