// The Claim release comment (#515): what a Stage's trusted step leaves on the
// task when its run ends, so the Daily cap (#516), Run Records (#517) and
// `factory report` (#518) read one record per Stage run. A pure function of
// four values, with fixtures (scripts/fixtures/factory/release/):
//
//   <!-- factory:release v=1 claim=<nonce> stage=<s> attempt=<n> outcome=<o> tokens=<n|unknown> -->
//   Factory release: build stage, attempt 2, outcome stopped:tokens, 2000000 tokens.
//
// Only the marker line and the `Refused:` line (below) are read back (anchored,
// strict). The sentence under the marker is for people, and a run that did not end
// `done` may add two more lines, both
// built here from trusted values and never from a run's own text (#682):
//
//   Reason: the agent's run failed.        one line from the closed REASONS list
//   Run: https://github.com/o/r/actions/runs/9/attempts/1     or   Run: orc-<claim>
//
// A Stage refused before its Launcher started, for a reason only a maintainer can
// fix, reads as a refusal (#731): the sentence says `refused before it started` and
// the reason is `refused`. Its marker keeps `outcome=failed`, so a reader older than
// #731 still reads the release; the line below, not the outcome, says it was refused.
// It adds one more line (#687, ADR 0038), a value of the closed list in
// checks/refusal.mjs. Plan and build have no Stage check, so this line is how the
// sweep learns of their refusal. Older readers read the marker line alone and ignore
// it; a newer reader of an older comment finds no such line:
//
//   Refused: credential:openai_api_key
//
// `tokens` is the model proxy's count, read from the Launcher's usage file
// (`agent-kit stage --usage`), never from the transcript (ADR 0036). A missing
// or malformed usage file is `unknown`, which a reader charges at the Stage's
// full cap (spec #500, story 78), so tampering can only cost budget.

import { parseRefusal } from "../checks/refusal.mjs";

export const RELEASE_VERSION = 1;

/** The Stages that write one. */
export const RELEASE_STAGES = Object.freeze([
  "plan",
  "build",
  "review",
  "qa",
  "security",
  // The Conflict resolution of a conflicted head (#832).
  "resolve",
]);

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

/**
 * Why a run did not end `done`: a closed list, one sentence each. The release code
 * picks a key from trusted values (`reasonOf`); no text from a run, a log, a pull
 * request or an agent is ever written.
 */
export const REASONS = Object.freeze({
  "no-code": "the Stage ended before the Launcher reported an exit code.",
  "agent-failed": "the agent's run failed.",
  "limit-turns": "a turns limit stopped the run.",
  "limit-minutes": "a minutes limit stopped the run.",
  "limit-tokens": "a tokens limit stopped the run.",
  "no-result": "the run finished without a result.",
  refused: "the Stage was refused before the Launcher started.",
});

/**
 * The reason key for a run that did not end `done`, or null when none can be told
 * honestly. `launcherCode` is the Launcher's real exit code, `null` when it never
 * gave one, `undefined` when the caller does not know. `usage` is `parseUsage`'s result.
 * `refused` is the run's refusal value, which says why on its own: the code and usage are not read.
 * A release that is `done` never has a reason; a Launcher code of 3 is a limit only
 * when the usage file names which one.
 */
export function reasonOf({ outcome, launcherCode, usage = null, refused }) {
  if (outcome === "done") return null;
  if (refused) return "refused";
  if (launcherCode === undefined) return null;
  if (launcherCode === null) {
    // A usage file means the agent ran, whatever the missing code says.
    return usage ? null : "no-code";
  }
  if (launcherCode === LAUNCHER_STOPPED_EXIT && usage?.stopped) {
    // The reason must agree with the marker's outcome: a Stage that kept its own verdict says nothing.
    return outcome === `stopped:${usage.stopped}` ? `limit-${usage.stopped}` : null;
  }
  return launcherCode === 0 ? "no-result" : "agent-failed";
}

const RUN_URL =
  /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._-]+)*\/actions\/runs\/[1-9][0-9]*\/attempts\/[1-9][0-9]*$/;
const ENGINE_RUN = /^orc-[A-Za-z0-9._:+-]+$/;
const REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * The Actions run's link, from the runner's own environment alone
 * (`GITHUB_SERVER_URL`, `GITHUB_REPOSITORY`, `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`),
 * or null when any of them is missing or not plain.
 */
export function runUrlOf(env) {
  const server = String(env?.GITHUB_SERVER_URL ?? "").replace(/\/+$/, "");
  const repo = String(env?.GITHUB_REPOSITORY ?? "");
  const id = String(env?.GITHUB_RUN_ID ?? "");
  const attempt = String(env?.GITHUB_RUN_ATTEMPT ?? "");
  if (!REPO_SLUG.test(repo)) return null;
  const url = `${server}/${repo}/actions/runs/${id}/attempts/${attempt}`;
  return RUN_URL.test(url) ? url : null;
}

/** Whether `id` is an Orchestrate run id (`orc-<nonce>`). */
export const isEngineRunId = (id) => ENGINE_RUN.test(String(id ?? ""));

const RELEASE_NONCE = /^[A-Za-z0-9._:+-]+$/;
const RELEASE_MARKER = new RegExp(
  `^<!-- factory:release v=(\\d+) claim=(${RELEASE_NONCE.source.slice(1, -1)}) stage=([a-z]+) attempt=([1-9][0-9]*) outcome=([a-z:]+) tokens=([0-9]+|unknown) -->`,
);

function checkRelease({
  claim,
  stage,
  attempt,
  outcome,
  tokens,
  reason,
  runUrl,
  engineRun,
  refused,
}) {
  if (!RELEASE_NONCE.test(String(claim ?? "")))
    throw new Error("release claim is not a plain nonce");
  if (!RELEASE_STAGES.includes(stage)) throw new Error(`release stage is not a Stage: ${stage}`);
  if (!Number.isInteger(attempt) || attempt < 1)
    throw new Error("release attempt must be 1 or more");
  if (!OUTCOMES.includes(outcome)) throw new Error(`release outcome is not known: ${outcome}`);
  if (tokens !== "unknown" && !(Number.isSafeInteger(tokens) && tokens >= 0)) {
    throw new Error("release tokens must be a whole number or unknown");
  }
  if (reason != null && !Object.hasOwn(REASONS, reason))
    throw new Error(`release reason is not on the list: ${reason}`);
  if (runUrl != null && !RUN_URL.test(runUrl)) throw new Error("release run link is not plain");
  if (engineRun != null && !ENGINE_RUN.test(engineRun))
    throw new Error("release run id is not a plain run id");
  if (refused != null && !parseRefusal(refused))
    throw new Error("release refusal is not on the list");
  if (refused != null && outcome !== "failed")
    throw new Error("a refused release has the outcome failed");
  if (refused == null && reason === "refused")
    throw new Error("release reason refused needs the refusal");
}

/**
 * The release comment for one Stage run. Throws on a value it cannot write plainly.
 * `reason` is a key of REASONS, `runUrl` an Actions run link, `engineRun` an Orchestrate run id,
 * `refused` a value of the refusal list (checks/refusal.mjs). With it, the comment reads as a
 * refusal and `reason` is not printed.
 */
export function renderReleaseComment({
  claim,
  stage,
  attempt,
  outcome,
  tokens,
  reason,
  runUrl,
  engineRun,
  refused,
}) {
  checkRelease({ claim, stage, attempt, outcome, tokens, reason, runUrl, engineRun, refused });
  const ended = refused ? "refused before it started" : `outcome ${outcome}`;
  const why = refused ? "refused" : reason;
  return [
    `<!-- factory:release v=${RELEASE_VERSION} claim=${claim} stage=${stage} attempt=${attempt} outcome=${outcome} tokens=${tokens} -->`,
    `Factory release: ${stage} stage, attempt ${attempt}, ${ended}, ${tokens === "unknown" ? "tokens unknown" : `${tokens} tokens`}.`,
    ...(why ? [`Reason: ${REASONS[why]}`] : []),
    ...(runUrl ? [`Run: ${runUrl}`] : engineRun ? [`Run: ${engineRun}`] : []),
    ...(refused ? [`Refused: ${refused}`] : []),
  ].join("\n");
}

/** The release in a comment body, or null (an unknown version is none). */
export function parseReleaseComment(body) {
  const match = RELEASE_MARKER.exec(String(body ?? ""));
  if (!match || match[1] !== String(RELEASE_VERSION)) return null;
  const [, , claim, stage, attempt, outcome, tokens] = match;
  if (!RELEASE_STAGES.includes(stage) || !OUTCOMES.includes(outcome)) return null;
  const refused = /^Refused: (\S+)$/m.exec(String(body))?.[1];
  return {
    claim,
    stage,
    attempt: Number(attempt),
    outcome,
    tokens: tokens === "unknown" ? "unknown" : Number(tokens),
    ...(refused && parseRefusal(refused) ? { refused } : {}),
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
