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
import { FACTORY_STAGES } from "../stages.mjs";

export const RELEASE_VERSION = 1;

export const RELEASE_STAGES = FACTORY_STAGES;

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
  `^<!-- factory:release v=(\\d+) claim=(${RELEASE_NONCE.source.slice(1, -1)}) stage=([a-z]+(?:-[a-z]+)*) attempt=([1-9][0-9]*) outcome=([a-z:]+) tokens=([0-9]+|unknown) -->`,
);

// The usage line is a second marker line so the release marker stays exactly as older
// readers match it: a new field in it would make them charge the run its full cap.
export const USAGE_VERSION = 1;

/** The credential kinds a usage line names (the kind, never the credential). */
export const USAGE_CREDENTIALS = Object.freeze(["api-key", "subscription"]);

const USAGE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,127}$/;
const USAGE_MARKER = new RegExp(
  `^<!-- factory:usage v=(\\d+) input=([0-9]+)(?: cache_write=([0-9]+) cache_read=([0-9]+))? output=([0-9]+) model=(\\S+) credential=(api-key|subscription) -->$`,
);

const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

/**
 * Whether `split` is a Token split a usage file or a line can carry: input and output,
 * and either both cache kinds or neither, each a whole number.
 */
function validSplit(split) {
  if (split === null || typeof split !== "object" || Array.isArray(split)) return false;
  const keys = Object.keys(split).sort().join(",");
  if (keys !== "input,output" && keys !== "cache_read,cache_write,input,output") return false;
  return Object.values(split).every(isCount);
}

/** The kinds of a split, added up. */
export const splitTotal = (split) => Object.values(split).reduce((sum, n) => sum + n, 0);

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
  usage,
}) {
  if (usage != null) {
    if (!validSplit(usage.split)) throw new Error("release usage split is not a Token split");
    if (!USAGE_MODEL.test(String(usage.model ?? "")))
      throw new Error("release usage model is not a plain model id");
    if (!USAGE_CREDENTIALS.includes(usage.credential))
      throw new Error("release usage credential is not a kind");
    if (tokens === "unknown" || refused != null)
      throw new Error("a release with no total or a refusal has no usage line");
  }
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
 * refusal and `reason` is not printed. `usage` is `{ split, model, credential }`, the
 * Launcher's usage file read by `parseUsage`: it adds the `factory:usage` line.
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
  usage,
}) {
  checkRelease({
    claim,
    stage,
    attempt,
    outcome,
    tokens,
    reason,
    runUrl,
    engineRun,
    refused,
    usage,
  });
  const ended = refused ? "refused before it started" : `outcome ${outcome}`;
  const why = refused ? "refused" : reason;
  return [
    `<!-- factory:release v=${RELEASE_VERSION} claim=${claim} stage=${stage} attempt=${attempt} outcome=${outcome} tokens=${tokens} -->`,
    ...(usage ? [usageLine(usage)] : []),
    `Factory release: ${stage} stage, attempt ${attempt}, ${ended}, ${tokens === "unknown" ? "tokens unknown" : `${tokens} tokens`}.`,
    ...(why ? [`Reason: ${REASONS[why]}`] : []),
    ...(runUrl ? [`Run: ${runUrl}`] : engineRun ? [`Run: ${engineRun}`] : []),
    ...(refused ? [`Refused: ${refused}`] : []),
  ].join("\n");
}

// An OpenAI run has no cache kinds (its cached and reasoning tokens are parts of input
// and output), so its line names input and output alone.
function usageLine({ split, model, credential }) {
  const kinds =
    split.cache_write === undefined
      ? `input=${split.input}`
      : `input=${split.input} cache_write=${split.cache_write} cache_read=${split.cache_read}`;
  return `<!-- factory:usage v=${USAGE_VERSION} ${kinds} output=${split.output} model=${model} credential=${credential} -->`;
}

/**
 * The usage line of a release comment (line 2 only), or null when there is none, it is
 * not plain, or its version is unknown. `tokens` is the release marker's total:
 * `reliable` is false unless the four kinds add up to it exactly (the total is
 * never corrected by a split). The kinds a line leaves out (an OpenAI run's cache
 * kinds) read as 0. The caller decides whether the comment is the engine's and unedited.
 * @returns {{ split: { input: number, cacheWrite: number, cacheRead: number, output: number }, model: string, credential: string, reliable: boolean } | null}
 */
export function parseReleaseUsage(body, tokens) {
  const line = String(body ?? "").split("\n", 3)[1];
  const match = line === undefined ? null : USAGE_MARKER.exec(line);
  if (!match || match[1] !== String(USAGE_VERSION)) return null;
  const [, , input, cacheWrite, cacheRead, output, model, credential] = match;
  if (!USAGE_MODEL.test(model)) return null;
  const split = {
    input: Number(input),
    cacheWrite: Number(cacheWrite ?? 0),
    cacheRead: Number(cacheRead ?? 0),
    output: Number(output),
  };
  if (!Object.values(split).every(isCount)) return null;
  return {
    split,
    model,
    credential,
    reliable: tokens !== "unknown" && splitTotal(split) === tokens,
  };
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
 * The Launcher's usage file, read as data: `{ tokens, stopped }`, with a whole `tokens`
 * and `stopped` one of turns, tokens, minutes or null. A run with a Token split adds
 * `split` (input and output, and both cache kinds for a provider that bills them),
 * `model` (a plain id) and `credential` (`api-key` or `subscription`) together, and
 * the kinds must add up to `tokens`. Any other key, or a split that does not add up, is
 * no usage.
 * @returns {{ tokens: number, stopped: string | null, split?: Record<string, number>, model?: string, credential?: string } | null}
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
  const withSplit = keys === "credential,model,split,stopped,tokens";
  if (keys !== "stopped,tokens" && !withSplit) return null;
  if (!Number.isSafeInteger(data.tokens) || data.tokens < 0) return null;
  if (data.stopped !== null && !RELEASE_STOPPED_VALUES.includes(data.stopped)) return null;
  if (!withSplit) return { tokens: data.tokens, stopped: data.stopped };
  if (!validSplit(data.split) || splitTotal(data.split) !== data.tokens) return null;
  if (!USAGE_MODEL.test(String(data.model ?? ""))) return null;
  if (!USAGE_CREDENTIALS.includes(data.credential)) return null;
  return {
    tokens: data.tokens,
    stopped: data.stopped,
    split: data.split,
    model: data.model,
    credential: data.credential,
  };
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
