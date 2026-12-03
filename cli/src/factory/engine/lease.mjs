// The Engine lease (spec #500, ADR 0039): one engine sweeps a repository. It is a
// comment on the Factory control issue,
//
//   <!-- factory:engine v=1 id=<uuid> host=<name> expires=<ISO> [released=1] -->
//
// written when `factory run` starts, read back like a Claim (the oldest live lease
// wins), renewed every sweep and let go at teardown. A lease that is not renewed
// expires after LEASE_MISSED_SWEEPS sweeps, so a crashed engine does not hold the
// repository for ever. Labels have no compare-and-swap; this stands in for the
// Workflow engine's concurrency group. A pure reader plus three operations over a
// tracker (`readControl`, `postComment`, `editComment`).
//
// A lease counts only when its comment's author is the engine's own identity (the login
// the engine posts as), as a Claim does and as the gate's trip marker does: anyone who can
// comment on the control issue could otherwise plant a live lease and make every engine
// refuse. The operations take that `identity`.

import { VERSION_PATTERN, VERSION_TOKEN } from "../sweep/marker-version.mjs";

/** A lease expires after this many sweeps without a renewal. */
export const LEASE_MISSED_SWEEPS = 5;

const VALUE = "[A-Za-z0-9._:+-]+";
const LEASE = new RegExp(
  `<!-- factory:engine${VERSION_PATTERN} id=(${VALUE}) host=(${VALUE}) expires=(${VALUE})( released=1)? -->`,
);

/** The host name as it can sit in the marker: anything else becomes `-`. */
export const plainHost = (host) =>
  String(host ?? "").replace(/[^A-Za-z0-9._:+-]/g, "-") || "unknown";

/** The lease comment for an engine. */
export function renderLease({ id, host, expires, released = false }) {
  const marker = `<!-- factory:engine${VERSION_TOKEN} id=${id} host=${plainHost(host)} expires=${expires}${released ? " released=1" : ""} -->`;
  return `${marker}\nFactory engine lease: ${plainHost(host)}${released ? " let go." : `, until ${expires}.`}`;
}

/** The lease in a comment body, or null. */
export function parseLease(body) {
  const match = LEASE.exec(String(body ?? ""));
  if (!match || Number.isNaN(Date.parse(match[3]))) return null;
  return { id: match[1], host: match[2], expires: match[3], released: match[4] !== undefined };
}

const bare = (login) =>
  String(login ?? "")
    .toLowerCase()
    .replace(/\[bot\]$/, "");

/** Whether `login` is the engine's own identity (case and a `[bot]` suffix aside). */
export const isLeaseAuthor = (login, identity) =>
  identity !== undefined && identity !== "" && bare(login) === bare(identity);

/**
 * The leases on the control issue's comments, oldest first, with their comment ids. With an
 * `identity`, only the comments that identity wrote; without one, every author's (a reader
 * that cannot know the engine, such as `doctor`, which then shows who wrote it).
 */
export function leasesOf(comments, identity) {
  return (
    (comments ?? [])
      // The engine's own comment, and not one that someone else has edited since (as a Claim).
      .filter(
        (c) =>
          identity === undefined ||
          (isLeaseAuthor(c.author, identity) && (!c.editor || isLeaseAuthor(c.editor, identity))),
      )
      .map((c) => ({ ...parseLease(c.body), commentId: c.id, author: c.author }))
      .filter((l) => l.id !== undefined)
      .sort((a, b) => Number(a.commentId) - Number(b.commentId))
  );
}

const live = (lease, nowMs) => !lease.released && Date.parse(lease.expires) > nowMs;

/** The lease that stands: the oldest one that is not let go and has not expired. */
export const standingLease = (comments, nowMs, identity) =>
  leasesOf(comments, identity).find((l) => live(l, nowMs)) ?? null;

const needIdentity = (identity) => {
  if (typeof identity !== "string" || identity === "")
    throw new Error("an Engine lease needs the engine's identity");
};

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** How long a lease lasts from a renewal: five sweeps. */
export const leaseMs = (pollMs) => LEASE_MISSED_SWEEPS * pollMs;

/**
 * Takes the lease. `{ held, commentId }` when this engine stands, else
 * `{ refused: <lease> }` naming the host that holds it.
 * @param {{ tracker: { readControl: Function, postComment: Function, editComment: Function }, identity: string, id: string, host: string, now: () => number, pollMs: number }} deps
 */
export function acquireLease({ tracker, identity, id, host, now, pollMs }) {
  needIdentity(identity);
  const control = tracker.readControl();
  if (!control) {
    return { missing: true };
  }
  const standing = standingLease(control.comments, now(), identity);
  if (standing && standing.id !== id) return { refused: standing };
  const expires = iso(now() + leaseMs(pollMs));
  const body = renderLease({ id, host, expires });
  // Its own comment from this run, else one left by a run that has ended (let go or
  // expired): reused, so the control issue does not collect a lease comment per start.
  const own =
    leasesOf(control.comments, identity).find((l) => l.id === id) ??
    leasesOf(control.comments, identity).find((l) => !live(l, now()));
  let commentId;
  if (own) {
    tracker.editComment(own.commentId, body);
    commentId = own.commentId;
  } else {
    commentId = tracker.postComment(control.number, body).id;
  }
  // Read it back, fresh: the lease stands only if ours is the oldest live one.
  const again = tracker.readControl();
  const winner = standingLease(again?.comments ?? [], now(), identity);
  if (!winner || winner.id !== id) {
    tracker.editComment(commentId, renderLease({ id, host, expires, released: true }));
    return { refused: winner ?? standing ?? { id: "?", host: "another engine", expires } };
  }
  return { held: true, commentId, control: control.number };
}

/**
 * Renews the lease: false when it is no longer ours (another engine stands, or it
 * was let go), in which case the engine must stop.
 */
export function renewLease({ tracker, identity, id, host, commentId, now, pollMs }) {
  needIdentity(identity);
  const control = tracker.readControl();
  const standing = standingLease(control?.comments ?? [], now(), identity);
  if (standing && standing.id !== id) return { lost: standing };
  tracker.editComment(commentId, renderLease({ id, host, expires: iso(now() + leaseMs(pollMs)) }));
  return { renewed: true };
}

/** Lets the lease go, so the next engine starts at once. */
export function releaseLease({ tracker, id, host, commentId, now, pollMs }) {
  tracker.editComment(
    commentId,
    renderLease({ id, host, expires: iso(now() + leaseMs(pollMs)), released: true }),
  );
}
