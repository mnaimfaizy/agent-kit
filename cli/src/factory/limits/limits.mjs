// `limits.<stage>` (turns, minutes, tokens) of the factory config, as the flags
// the Launcher enforces from outside the sandbox (#515), and the Task size that
// picks the build's row. Pure: the config's text and the plan's header come in,
// flags or a named refusal go out. A config that is not readable refuses the
// run rather than loosen a limit (a typo can only cost a Stage, never spend).
//
// The Launcher's own flags do the enforcing (cli/src/deep-scan/limits.mjs): the
// turn count by the harness's turn limit, the minutes by the Launcher's wall
// clock, the tokens by the model proxy's cap. A fired limit exits 3 and the
// usage file says which; the run counts as one Attempt.

import { FACTORY_STAGES } from "../stages.mjs";

export const limitKeyOf = (stage) => stage.replaceAll("-", "_");
export const LIMIT_STAGES = Object.freeze(FACTORY_STAGES.map(limitKeyOf));
export const TASK_SIZES = Object.freeze(["s", "m", "l"]);

const limitsRow = (turns, minutes, tokens) => Object.freeze({ turns, minutes, tokens });

/** The starting limits, the same as `examples/factory/factory-config.json`. */
export const DEFAULT_STAGE_LIMITS = Object.freeze({
  plan: limitsRow(40, 30, 1_000_000),
  build: Object.freeze({
    s: limitsRow(80, 60, 2_000_000),
    m: limitsRow(120, 90, 4_000_000),
    l: limitsRow(160, 120, 8_000_000),
  }),
  review: limitsRow(40, 45, 1_000_000),
  // Its `minutes` outlast the Caller's longest run (its own jobs and the reusable's gate, launch and
  // publish, 120 minutes in all) with the Claim's grace on top, as a Claim that expires first is
  // cancelled and counted a failed Attempt. `turns` and `tokens` are the Launcher's caps for the
  // round (the Caller passes them); `tokens` is also the Daily cap's reservation, and `minutes` is
  // the Claim's expiry, not a Launcher wall clock.
  review_respond: limitsRow(80, 120, 2_000_000),
  qa: limitsRow(60, 45, 2_000_000),
  security: limitsRow(60, 45, 2_000_000),
  // The `s` build row, whatever the Task size: a resolution that needs more is not one.
  resolve: limitsRow(80, 60, 2_000_000),
  // `minutes` is the Claim's expiry, as for review_respond: the Caller's longest run (target 5,
  // repair 45, publish 10 and the release job 5) must fit in it with the grace, or a healthy
  // repair is cancelled and charged. The agent's own 20 minutes are the Stage's `scanMinutes`,
  // so a larger `minutes` cannot lengthen them. The example config has no row for it, and a
  // config without one takes this default.
  ci_repair: limitsRow(60, 60, 2_000_000),
});

/**
 * A config's `limits` laid over the defaults. With no `limits.resolve` of its own, the
 * resolve Stage runs under the config's `s` build row.
 */
export function mergedLimits(limits) {
  const given = limits !== null && typeof limits === "object" ? limits : {};
  const merged = { ...DEFAULT_STAGE_LIMITS, ...given };
  if (given.resolve === undefined && given.build?.s !== undefined) merged.resolve = given.build.s;
  return merged;
}

/**
 * Whether a Stage spends tokens, so whether the Daily cap reserves and counts a cap for it. QA
 * runs no agent on either engine (`factory-qa.yml`, `pipelines.mjs`) and releases `tokens=0`.
 * When the work that gives QA a Launcher run lands (a headless `qa-plan` or `manual-qa`, see
 * docs/factory/qa.md), make this return true for `qa` and the Daily cap reserves its cap again.
 */
export const stageSpendsTokens = (stage) => stage !== "qa";
export const TOKEN_STAGES = Object.freeze(FACTORY_STAGES.filter(stageSpendsTokens));

const wholeNumber = (v) => Number.isSafeInteger(v) && v > 0;
export const LIMIT_MAX_MINUTES = Math.floor((2 ** 31 - 1) / 60_000);

function checkLimitsRow(value, where) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { error: `${where} is not an object of turns, minutes and tokens` };
  }
  const extra = Object.keys(value).filter((k) => !["turns", "minutes", "tokens"].includes(k));
  if (extra.length) return { error: `${where} has a key that is not a limit: ${extra[0]}` };
  for (const key of ["turns", "minutes", "tokens"]) {
    const v = value[key];
    if (!wholeNumber(v) || (key === "minutes" && v > LIMIT_MAX_MINUTES)) {
      return { error: `${where}.${key} must be a wholeNumber number of 1 or more` };
    }
  }
  return { limits: { turns: value.turns, minutes: value.minutes, tokens: value.tokens } };
}

/**
 * The limits of `stage` from the config's text (null: the file is absent, so the
 * defaults). `size` is the Task size and is needed for `build` alone.
 * @returns {{ limits: { turns: number, minutes: number, tokens: number } } | { error: string }}
 */
export function stageLimits({ configText, stage, size }) {
  if (!LIMIT_STAGES.includes(stage)) return { error: `${JSON.stringify(stage)} is not a Stage` };
  let configured;
  if (configText === null || configText === undefined) {
    configured = DEFAULT_STAGE_LIMITS;
  } else {
    let data;
    try {
      data = JSON.parse(String(configText));
    } catch {
      return { error: "the factory config is not JSON" };
    }
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
      return { error: "the factory config is not an object" };
    }
    const limits = data.limits;
    if (limits !== undefined && (limits === null || typeof limits !== "object")) {
      return { error: "limits is not an object" };
    }
    configured = mergedLimits(limits);
  }
  const value = configured[stage];
  if (stage !== "build") return checkLimitsRow(value, `limits.${stage}`);
  if (!TASK_SIZES.includes(size))
    return { error: `the Task size is ${JSON.stringify(size)}, not s, m or l` };
  if (value === null || typeof value !== "object")
    return { error: "limits.build is not an object" };
  return checkLimitsRow(value[size], `limits.build.${size}`);
}

/** The Launcher's flags for a limits row, as separate arguments. */
export function limitFlags({ turns, minutes, tokens }) {
  return [
    "--max-turns",
    String(turns),
    "--max-tokens",
    String(tokens),
    "--scan-minutes",
    String(minutes),
  ];
}

const SIZE_ANSWER = /^size\s*[:=]?\s*([sml])\s*\.?$/i;

/**
 * The Task size the build runs at: the size in the latest plan's header, raised
 * only by a person's answer. `answers` are the `A<n>:` answers of the latest
 * answered Decision Request that follows that plan (the caller reads them from
 * writers alone); one reading `size: m` or `size: l` raises the size when it is
 * larger. An answer is read as its `reading` (the option its number picked) when
 * it has one. A lower answer, an answer of anyone's other, and text in the plan or
 * the builder's own output never change it.
 * @param {{ header: { size?: string } | null,
 *   answers?: Array<{ n: number, answer: string, reading?: string }> }} input
 * @returns {{ size: string, raisedBy?: string } | { error: string }}
 */
export function taskSizeOf({ header, answers = [] }) {
  if (!header || !TASK_SIZES.includes(header.size)) {
    return { error: "the latest plan has no valid Task size" };
  }
  let size = header.size;
  let raisedBy;
  for (const { n, answer, reading } of answers) {
    const match = SIZE_ANSWER.exec(String(reading ?? answer ?? "").trim());
    if (!match) continue;
    const asked = match[1].toLowerCase();
    if (TASK_SIZES.indexOf(asked) > TASK_SIZES.indexOf(size)) {
      size = asked;
      raisedBy = `A${n}`;
    }
  }
  return raisedBy ? { size, raisedBy } : { size };
}
