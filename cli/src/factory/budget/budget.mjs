// The Daily cap's arithmetic (#516, ADR 0042): pure functions, no IO, no clock.
// The sweep core (sweep/sweep-core.mjs) calls them; docs/factory/budget.md says
// the rules in prose. Tokens only, never money.
//
//   effective cap  = AGENT_KIT_FACTORY_DAILY_TOKENS (owner-only variable), else
//                    budget.daily_tokens of the factory config, else no cap
//   spent today    = tokens in the engine's release comments posted since 00:00
//                    UTC; a total that is missing, unknown or edited counts at
//                    the Stage's full cap, and so does a Claim written today that
//                    left no release comment
//   reserved       = the full cap of every Stage still running, once per Stage; QA counts 0,
//                    and so does a Stage the engine does not run
//   a Stage starts only if spent + reserved + its own cap <= the cap
//
// A value that cannot be read never loosens the cap: an invalid override, an
// invalid `budget` or `limits` value and an unreadable spend all stop new Claims.

import { mergedLimits, TASK_SIZES } from "../limits/limits.mjs";
import { parseReleaseComment, parseReleaseUsage } from "../claims/release.mjs";

/** The two thresholds that post a notice on the Factory control issue, in percent. */
export const BUDGET_THRESHOLDS = Object.freeze([80, 100]);

/** The names a notice gives for where the effective cap came from. */
export const BUDGET_SOURCE_CONFIG = "budget.daily_tokens";
export const BUDGET_SOURCE_OVERRIDE = "AGENT_KIT_FACTORY_DAILY_TOKENS";

const BUDGET_DAY_MS = 86_400_000;
const BUDGET_WHOLE = /^[1-9][0-9]{0,14}$/;
const BUDGET_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

const budgetIsObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Midnight UTC that starts the day `ms` falls in. */
export const budgetDayStart = (ms) => Math.floor(ms / BUDGET_DAY_MS) * BUDGET_DAY_MS;

/** `YYYY-MM-DD`, the UTC day `ms` falls in. */
export const budgetDayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * `budget` and `limits` of the factory config's text, for the cap. `text` is
 * null when the file is absent (no cap) and anything else that is not a string
 * when the read failed (a `problem`, which stops new Claims).
 * @returns {{ value: { daily_tokens?: number, notify: string[], limits?: object }, problem?: string }}
 */
export function budgetFromConfig(text) {
  const none = { value: { notify: [] } };
  if (text === null || text === undefined) return none;
  const stop = (problem) => ({ value: { notify: [], problem }, problem });
  if (typeof text !== "string") return stop("the factory config could not be read");
  // A file that is not a JSON object names no cap, and no Stage runs on it either:
  // `stage-limits` refuses it (docs/factory/limits.md). Only a read that failed, and a
  // `budget` or `limits` value that is wrong, stop new Claims.
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return none;
  }
  if (!budgetIsObject(data)) return none;
  const value = { notify: [] };
  if ("limits" in data) {
    if (!budgetIsObject(data.limits)) return stop("limits is not an object");
    value.limits = data.limits;
  }
  if (!("budget" in data)) return { value };
  const budget = data.budget;
  if (!budgetIsObject(budget)) return stop("budget is not an object");
  if ("daily_tokens" in budget) {
    const n = budget.daily_tokens;
    if (!Number.isSafeInteger(n) || n < 1) {
      return stop("budget.daily_tokens must be a whole number of 1 or more");
    }
    value.daily_tokens = n;
  }
  if ("notify" in budget) {
    const list = budget.notify;
    const logins = Array.isArray(list) ? list.map((l) => String(l).replace(/^@/, "")) : [];
    if (!Array.isArray(list) || !logins.every((l) => BUDGET_LOGIN.test(l))) {
      return stop("budget.notify must be a list of GitHub logins");
    }
    value.notify = [...new Set(logins)];
  }
  return { value };
}

/**
 * The effective Daily cap and where it came from. The override (the repository
 * variable, set only by an owner or admin) wins over the config; an override
 * that is not a whole number stops new Claims rather than fall back.
 * @param {{ budget?: { daily_tokens?: number, notify?: string[], problem?: string }, override?: string }} input
 * @returns {{ cap: number, source: string, notify: string[] } | { none: true } | { error: string }}
 */
export function effectiveCap({ budget, override } = {}) {
  const notify = budget?.notify ?? [];
  // A config that cannot be read stops new Claims even under an override: its limits are
  // what the reservation is made of.
  if (budget?.problem) return { error: budget.problem };
  if (override !== undefined && String(override).trim() !== "") {
    const raw = String(override).trim();
    if (!BUDGET_WHOLE.test(raw)) {
      return {
        error: `${BUDGET_SOURCE_OVERRIDE} is ${JSON.stringify(raw.slice(0, 40))}, not a whole number of tokens`,
      };
    }
    return { cap: Number(raw), source: BUDGET_SOURCE_OVERRIDE, notify };
  }
  if (budget?.daily_tokens !== undefined) {
    return { cap: budget.daily_tokens, source: BUDGET_SOURCE_CONFIG, notify };
  }
  return { none: true };
}

const wholeTokens = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);

/**
 * A Stage's per-run token cap (`limits.<stage>.tokens`, the starting values
 * where the config names none). For a build without a Task size, the largest
 * size's cap. Null when the value cannot be read as a whole number.
 */
export function budgetStageCap({ limits, stage, size }) {
  const merged = mergedLimits(budgetIsObject(limits) ? limits : {});
  const row = merged[stage];
  if (stage !== "build") return budgetIsObject(row) ? wholeTokens(row.tokens) : null;
  if (!budgetIsObject(row)) return null;
  if (TASK_SIZES.includes(size)) {
    return budgetIsObject(row[size]) ? wholeTokens(row[size].tokens) : null;
  }
  const all = TASK_SIZES.map((s) => (budgetIsObject(row[s]) ? wholeTokens(row[s].tokens) : null));
  return all.some((n) => n === null) ? null : Math.max(...all);
}

/**
 * The release comments posted today by the engine, one per Stage run (its
 * Claim nonce): `Map<"stage:claim", { stage, claim, issue, tokens, usage, endedAt, outcome }>`.
 * `usage` is the comment's Token split from `parseReleaseUsage` (the split, model, credential kind
 * and a `reliable` flag), null with no usage line or when edited; `endedAt` and `outcome` are the
 * comment's `createdAt` and the release's. `tokens` is a whole number, or `"unknown"` when the total is
 * missing, malformed or edited after it was written (an edit is anything that moved the comment's
 * `updatedAt` past its `createdAt`, or names an `editor`). A second comment for the same run keeps
 * the worse total (and its split, end time and outcome).
 * @param {{ comments: Array<{ issue?: number, author: string, body: string, createdAt: string, updatedAt?: string, editor?: string | null }>, isEngine: (login: string) => boolean, nowMs: number }} input
 */
export function todaysReleases({ comments, isEngine, nowMs }) {
  const start = budgetDayStart(nowMs);
  const out = new Map();
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const release = parseReleaseComment(comment.body);
    if (!release) continue;
    const at = Date.parse(comment.createdAt);
    if (!Number.isFinite(at) || at < start || at >= start + BUDGET_DAY_MS) continue;
    const edited =
      Boolean(comment.editor) ||
      (comment.updatedAt !== undefined && Date.parse(comment.updatedAt) !== at);
    const tokens = edited ? "unknown" : release.tokens;
    // The Token split is evidence only from the engine's own unedited comment.
    const usage = edited ? null : parseReleaseUsage(comment.body, release.tokens);
    const key = `${release.stage}:${release.claim}`;
    const before = out.get(key);
    const worse =
      before === undefined
        ? tokens
        : before.tokens === "unknown" || tokens === "unknown"
          ? "unknown"
          : Math.max(before.tokens, tokens);
    // The split goes with the comment whose total won: the later one only when it is the worse.
    const ours = before === undefined || (worse === tokens && worse !== before.tokens);
    out.set(key, {
      stage: release.stage,
      claim: release.claim,
      issue: comment.issue ?? before?.issue,
      tokens: worse,
      usage: worse === "unknown" ? null : ours ? usage : before.usage,
      endedAt: ours ? comment.createdAt : before.endedAt,
      outcome: ours ? release.outcome : before.outcome,
    });
  }
  return out;
}

/**
 * Tokens spent today: each release's total, or the Stage's full cap where the
 * total is unknown, plus the full cap of each Stage run that left no release.
 * `finished` is those same runs, one row each and in that order, with what each was charged
 * (`charged`): a release's entry from `todaysReleases()`, or for a run that left no release
 * `claim`, `endedAt` and `outcome` null and `tokens` "unknown". The Factory dashboard's run
 * ledger lists them, so the runs it shows and `spent` are one count: `spent` is the sum of
 * `charged`. A run's Token split, if its release carries one, is only ever evidence beside its
 * total, and never changes what the run is charged: a split that does not add up to the total is
 * marked unreliable by `parseReleaseUsage()`, and the total stands.
 * @param {{ releases: Map<string, { stage: string, issue?: number, tokens: number | "unknown" }>, missing: Array<{ stage: string, issue?: number }>, capFor: (stage: string, issue?: number) => number | null }} input
 * @returns {{ spent: number } | { error: string }}
 */
export function tokensSpent({ releases, missing, capFor }) {
  const unreleased = { claim: null, endedAt: null, outcome: null, tokens: "unknown", usage: null };
  const finished = [];
  for (const run of [...releases.values(), ...missing.map((m) => ({ ...unreleased, ...m }))]) {
    const charged = run.tokens === "unknown" ? capFor(run.stage, run.issue) : run.tokens;
    if (charged === null) return { error: `the ${run.stage} Stage's token cap is not readable` };
    finished.push({ ...run, charged });
  }
  return { spent: finished.reduce((sum, run) => sum + run.charged, 0), finished };
}

/** A Stage may start only if what is spent, what is reserved and its own cap fit the cap. */
export const budgetFits = ({ cap, spent, reserved, own }) => spent + reserved + own <= cap;

/** The whole percent of the cap that is spent (rounded down; the cap is never zero). */
export const budgetPercent = ({ cap, spent }) => Math.floor((spent * 100) / cap);

/** The notice marker, and its reader. One comment per threshold per UTC day. */
export const budgetNoticeMarker = ({ day, threshold }) =>
  `<!-- factory:budget-notice v=1 day=${day} threshold=${threshold} -->`;

const NOTICE_MARKER =
  /^<!-- factory:budget-notice v=1 day=(\d{4}-\d{2}-\d{2}) threshold=(80|100) -->/;

export function parseBudgetNotice(body) {
  const match = NOTICE_MARKER.exec(String(body ?? ""));
  return match ? { day: match[1], threshold: Number(match[2]) } : null;
}

/**
 * The threshold to post a notice for now, or null. The highest one crossed that
 * the control issue's engine comments do not already show for today; once the
 * 100% notice stands, the 80% one is never posted late. A notice someone else
 * edited does not count (it is evidence the engine did not write last).
 * @param {{ cap: number, spent: number, nowMs: number, comments: Array<{ author: string, body: string, editor?: string | null }>, isEngine: (login: string) => boolean }} input
 */
export function noticeDue({ cap, spent, nowMs, comments, isEngine }) {
  const day = budgetDayOf(nowMs);
  const percent = budgetPercent({ cap, spent });
  const posted = new Set(
    (comments ?? [])
      .filter((c) => isEngine(c.author) && (!c.editor || isEngine(c.editor)))
      .map((c) => parseBudgetNotice(c.body))
      .filter((n) => n?.day === day)
      .map((n) => n.threshold),
  );
  const crossed = BUDGET_THRESHOLDS.filter((t) => percent >= t);
  const top = crossed.at(-1);
  if (top === undefined) return null;
  return BUDGET_THRESHOLDS.some((t) => t >= top && posted.has(t)) ? null : top;
}

/** The comment for one threshold: names the cap and its source, mentions `budget.notify`. */
export function renderBudgetNotice({ nowMs, threshold, cap, spent, source, notify }) {
  const day = budgetDayOf(nowMs);
  const who = notify.length
    ? notify.map((l) => `@${l}`).join(" ")
    : "(nobody is listed in `budget.notify`)";
  const where =
    source === BUDGET_SOURCE_OVERRIDE
      ? "the repository variable `AGENT_KIT_FACTORY_DAILY_TOKENS`"
      : "`budget.daily_tokens` in the factory config";
  const what =
    threshold >= 100
      ? "The Daily cap is reached: the Factory takes no new Claims until 00:00 UTC. Running Stages finish and merges go on."
      : "The Factory takes no new Claim once the cap is reached, and starts again at 00:00 UTC.";
  return [
    budgetNoticeMarker({ day, threshold }),
    `Factory Daily cap: ${threshold}% reached on ${day} (UTC). ${spent} of ${cap} tokens are spent today. The cap is ${cap} tokens, set by ${where}.`,
    what,
    who,
  ].join("\n");
}

/**
 * One finished Stage run of the day as `tokensSpent()` counts it, for the Factory dashboard's run
 * ledger: a release's entry from `todaysReleases()`, or a run that left no release (`claim`,
 * `endedAt` and `outcome` null, `tokens` "unknown"). `charged` is what it adds to `spent`, so the
 * `charged` of every run adds up to it.
 * @typedef {object} FinishedRun
 * @property {number} issue
 * @property {string} stage
 * @property {string | null} claim
 * @property {string | null} endedAt
 * @property {string | null} outcome
 * @property {number | "unknown"} tokens the release's total
 * @property {number} charged
 * @property {{ split: { input: number, cacheWrite: number, cacheRead: number, output: number }, model: string, credential: string, reliable: boolean } | null} usage
 */
