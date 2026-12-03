// The Claim release comment (#515): what a Stage's trusted step leaves on the
// task when its run ends, so the Daily cap (#516), Run Records (#517) and
// `factory report` (#518) read one record per Stage run. A pure function of
// four values, with fixtures (scripts/fixtures/factory/release/):
//
//   <!-- factory:release v=1 claim=<nonce> stage=<s> attempt=<n> outcome=<o> tokens=<n|unknown> -->
//   Factory release: build stage, attempt 2, outcome stopped:tokens, 2000000 tokens.
//
// `tokens` is the model proxy's count, read from the Launcher's usage file
// (`agent-kit stage --usage`), never from the transcript (ADR 0036). A missing
// or malformed usage file is `unknown`, which a reader charges at the Stage's
// full cap (spec #500, story 78), so tampering can only cost budget.

export const RELEASE_VERSION = 1;

/** The Stages that write one. */
export const RELEASE_STAGES = Object.freeze(["plan", "build", "review", "qa", "security"]);

/** What a run ended as: a result (`done`), a failure, or a fired limit. */
export const OUTCOMES = Object.freeze([
  "done",
  "failed",
  "error",
  "stopped:turns",
  "stopped:minutes",
  "stopped:tokens",
]);

/** The Launcher's exit code for a run a limit stopped. */
export const LAUNCHER_STOPPED_EXIT = 3;

const RELEASE_NONCE = /^[A-Za-z0-9._:+-]+$/;
const RELEASE_MARKER = new RegExp(
  `^<!-- factory:release v=(\\d+) claim=(${RELEASE_NONCE.source.slice(1, -1)}) stage=([a-z]+) attempt=([1-9][0-9]*) outcome=([a-z:]+) tokens=([0-9]+|unknown) -->`,
);

function checkRelease({ claim, stage, attempt, outcome, tokens }) {
  if (!RELEASE_NONCE.test(String(claim ?? "")))
    throw new Error("release claim is not a plain nonce");
  if (!RELEASE_STAGES.includes(stage)) throw new Error(`release stage is not a Stage: ${stage}`);
  if (!Number.isInteger(attempt) || attempt < 1)
    throw new Error("release attempt must be 1 or more");
  if (!OUTCOMES.includes(outcome)) throw new Error(`release outcome is not known: ${outcome}`);
  if (tokens !== "unknown" && !(Number.isSafeInteger(tokens) && tokens >= 0)) {
    throw new Error("release tokens must be a whole number or unknown");
  }
}

/** The release comment for one Stage run. Throws on a value it cannot write plainly. */
export function renderReleaseComment({ claim, stage, attempt, outcome, tokens }) {
  checkRelease({ claim, stage, attempt, outcome, tokens });
  return [
    `<!-- factory:release v=${RELEASE_VERSION} claim=${claim} stage=${stage} attempt=${attempt} outcome=${outcome} tokens=${tokens} -->`,
    `Factory release: ${stage} stage, attempt ${attempt}, outcome ${outcome}, ${tokens === "unknown" ? "tokens unknown" : `${tokens} tokens`}.`,
  ].join("\n");
}

/** The release in a comment body, or null (an unknown version is none). */
export function parseReleaseComment(body) {
  const match = RELEASE_MARKER.exec(String(body ?? ""));
  if (!match || match[1] !== String(RELEASE_VERSION)) return null;
  const [, , claim, stage, attempt, outcome, tokens] = match;
  if (!RELEASE_STAGES.includes(stage) || !OUTCOMES.includes(outcome)) return null;
  return {
    claim,
    stage,
    attempt: Number(attempt),
    outcome,
    tokens: tokens === "unknown" ? "unknown" : Number(tokens),
  };
}

const RELEASE_STOPPED_VALUES = Object.freeze(["turns", "tokens", "minutes"]);

/**
 * The Launcher's usage file, read as data: exactly `{ tokens, stopped }`, with
 * a whole `tokens` and `stopped` one of turns, tokens, minutes or null. Anything
 * else is no usage.
 * @returns {{ tokens: number, stopped: string | null } | null}
 */
export function parseUsage(text) {
  let data;
  try {
    data = JSON.parse(String(text));
  } catch {
    return null;
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) return null;
  const keys = Object.keys(data).sort().join(",");
  if (keys !== "stopped,tokens") return null;
  if (!Number.isSafeInteger(data.tokens) || data.tokens < 0) return null;
  if (data.stopped !== null && !RELEASE_STOPPED_VALUES.includes(data.stopped)) return null;
  return { tokens: data.tokens, stopped: data.stopped };
}

/**
 * What a Stage run ended as, from the Launcher's exit code and usage file text
 * (null when there is none). A fired limit is `stopped:<limit>` and counts as
 * one Attempt; exit 0 is `done`; anything else is `failed`. A stopped exit whose
 * usage names no limit is `failed`: the limit is the Launcher's to name.
 * @returns {{ outcome: string, tokens: number | "unknown" }}
 */
export function outcomeOf({ exitCode, usageText }) {
  const usage = usageText === null || usageText === undefined ? null : parseUsage(usageText);
  const tokens = usage ? usage.tokens : "unknown";
  if (exitCode === 0) return { outcome: "done", tokens };
  if (exitCode === LAUNCHER_STOPPED_EXIT && usage?.stopped) {
    return { outcome: `stopped:${usage.stopped}`, tokens };
  }
  return { outcome: "failed", tokens };
}
