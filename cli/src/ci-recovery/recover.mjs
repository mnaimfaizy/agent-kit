// Every effect is an injected step, so a caller that wires none of them can only refuse.

import { parseOwner } from "./contracts.mjs";
import { authorise } from "./policy.mjs";
import { blockedBy, targetKeys, WATCH_LIMITS } from "./route.mjs";

export const RECOVER_VERSION = 1;

const COMMIT_SHA = /^[0-9a-f]{40}$/;
const isRecordObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const wholeCount = (v) => Number.isSafeInteger(v) && v >= 0;

// Only these owners may be repaired here: a Factory task is the Dispatcher's and a Delegation is
// its builder's, and the other owners have their own routes.
const OWNED_ELSEWHERE = new Map([
  ["factory-task", "owned-by-dispatcher"],
  ["orchestrate-delegation", "owned-by-builder"],
  ["corrective-pull-request", "owned-by-corrective-route"],
  ["long-lived-branch", "owned-by-branch-monitor"],
]);
const REPAIRABLE = new Set([
  "format",
  "lint",
  "type",
  "build",
  "test",
  "contract",
  "documentation",
]);
// A failure that an unknown value could hide must count as ours, never as someone else's.
const NOT_OURS = new Set(["inherited", "external"]);

export const emptyRecovery = () => ({
  version: RECOVER_VERSION,
  rounds: { total: 0, watch: 0, byHead: {} },
  ownHeads: [],
  awaiting: null,
  retries: {},
  stop: null,
});

function parseRecovery(state) {
  const ok =
    isRecordObject(state) &&
    state.version === RECOVER_VERSION &&
    isRecordObject(state.rounds) &&
    wholeCount(state.rounds.total) &&
    wholeCount(state.rounds.watch) &&
    isRecordObject(state.rounds.byHead) &&
    Object.values(state.rounds.byHead).every(wholeCount) &&
    isRecordObject(state.retries) &&
    Object.values(state.retries).every(wholeCount) &&
    Array.isArray(state.ownHeads) &&
    state.ownHeads.every((h) => COMMIT_SHA.test(h)) &&
    (state.awaiting === null ||
      (isRecordObject(state.awaiting) &&
        COMMIT_SHA.test(state.awaiting.head ?? "") &&
        Array.isArray(state.awaiting.fixed) &&
        Array.isArray(state.awaiting.before))) &&
    (state.stop === null || (isRecordObject(state.stop) && typeof state.stop.reason === "string"));
  if (!ok) throw new Error("the recovery state is not a version 1 record");
  return state;
}

const headRounds = (state, head) =>
  Object.hasOwn(state.rounds.byHead, head) ? state.rounds.byHead[head] : 0;

/** The round counters left for a head, each by name: the strictest is the one that decides. */
export function limitsLeft(state, { head, watch = false, extra = {} }) {
  const left = {
    "per-push": WATCH_LIMITS.repairsPerPush - headRounds(state, head),
    "per-pull-request": WATCH_LIMITS.repairsPerPullRequest - state.rounds.total,
  };
  if (watch) left["per-watch"] = WATCH_LIMITS.repairsPerWatch - state.rounds.watch;
  for (const [name, value] of Object.entries(isRecordObject(extra) ? extra : {})) {
    // A limit the caller could not read is the empty one, never a missing one.
    // An extra limit only tightens: a built-in name keeps the smaller count.
    const given = Number.isSafeInteger(value) ? value : 0;
    left[name] = Object.hasOwn(left, name) ? Math.min(left[name], given) : given;
  }
  return left;
}

function strictest(left) {
  let name = null;
  for (const [key, value] of Object.entries(left)) {
    if (name === null || value < left[name]) name = key;
  }
  return { name, remaining: left[name] };
}

/** Spend one round on `head`. Abandoned and failed rounds are spent too. */
export function startRound(state, { head, watch = false }) {
  return {
    ...state,
    rounds: {
      total: state.rounds.total + 1,
      watch: state.rounds.watch + (watch ? 1 : 0),
      byHead: { ...state.rounds.byHead, [head]: headRounds(state, head) + 1 },
    },
  };
}

// A repair push gets the count of the head it repaired, so publishing never renews a budget.
function carryRound(state, { from, to }) {
  return {
    ...state,
    ownHeads: [...state.ownHeads, to],
    rounds: { ...state.rounds, byHead: { ...state.rounds.byHead, [to]: headRounds(state, from) } },
  };
}

const stopped = (state, reason) => ({ ...state, stop: { reason } });

/** A person's resume lifts a stop of this module's own; the round counters stay as they were. */
export function clearStop(state) {
  return { ...parseRecovery(state), stop: null };
}

const fail = (code, state, extra = {}) => ({
  action: "refuse",
  code,
  reasons: [code],
  state,
  ...extra,
});

function refuseDamaged(code) {
  return { action: "refuse", code, reasons: [code], state: null };
}

export function gateRetry(input, policy, target) {
  const reasons = [];
  if (policy.enablement?.recovery !== true) reasons.push("recovery-not-enabled");
  const jobs = Array.isArray(input.retry?.jobs) ? input.retry.jobs : [];
  if (jobs.length === 0) reasons.push("no-job-named");
  for (const job of jobs) {
    if (!isRecordObject(job) || typeof job.name !== "string") {
      reasons.push("no-job-named");
      continue;
    }
    const declared = policy.policy?.jobs?.find((j) => j.name === job.name);
    if (declared?.retry !== true) reasons.push("retry-not-permitted");
    // The policy's own gate: selected workflow, fork rule, excluded job and the mode floor.
    const verdict = authorise(policy, {
      action: "retry-job",
      workflow: input.workflow,
      job: job.name,
      target: { kind: "pull-request", fork: target?.fork === true },
    });
    if (!verdict.allowed)
      reasons.push(...verdict.reasons.filter((r) => !r.endsWith("has no retry permission")));
    // Dependants must be listed and each literally safe: an omission is never a yes.
    if (!Array.isArray(job.dependants)) reasons.push("dependants-unknown");
    else if (job.dependants.some((d) => d?.safe !== true)) reasons.push("dependants-unsafe");
  }
  return [...new Set(reasons)];
}

// Transient means the same commit may pass on its own; anything else a retry cannot change.
const TRANSIENT = new Set(["flaky", "infrastructure"]);

function planRetry(input, policy, state, failures, head) {
  const reasons = gateRetry(input, policy, input.target);
  const jobs = Array.isArray(input.retry?.jobs) ? input.retry.jobs.filter(isRecordObject) : [];
  const targets = [];
  for (const job of jobs) {
    const failed = failures.filter((f) => f.job === job.name);
    if (failed.length === 0) reasons.push("job-not-failed");
    else if (!failed.every((f) => TRANSIENT.has(f.category) && f.origin !== "inherited"))
      reasons.push("not-transient");
    targets.push(...failed);
  }
  const key = (f) => `${f.id}@${head}`;
  if (targets.some((f) => Object.hasOwn(state.retries, key(f)))) reasons.push("retry-spent");
  const unique = [...new Set(reasons)];
  if (unique.length) return fail(unique[0], state, { reasons: unique });
  const retries = { ...state.retries };
  for (const f of targets) retries[key(f)] = 1;
  return {
    action: "retry",
    jobs: [...new Set(jobs.map((j) => j.name))],
    reasons: [],
    state: { ...state, retries },
  };
}

function judge(awaiting, observed) {
  const after = new Map(observed.failures.map((f) => [f.id, f]));
  const known = new Set(awaiting.before);
  for (const f of after.values()) {
    if (!known.has(f.id) && !NOT_OURS.has(f.origin)) return "new-regression";
  }
  if (awaiting.fixed.length > 0 && awaiting.fixed.every((id) => after.has(id)))
    return "no-progress";
  return null;
}

/**
 * Decide what recovery does next. `observed` is the CI result for one head, read by the caller;
 * only a result for the live head counts, so a stale or older-commit result changes nothing.
 * Every result carries the next `state` for the caller to store conditionally.
 *
 * @param {{
 *   policy: ReturnType<import("./policy.mjs").resolveRecoveryPolicy>, workflow: string, owner: object,
 *   target: { pr: number | null, issue?: number | null, fork?: boolean, watch?: boolean },
 *   live: { head: string }, observed: { head: string, ci: string, failures: object[] },
 *   state?: object, inFlight?: { head: string, phase: string } | null, routeState?: object,
 *   retry?: { jobs: { name: string, dependants?: { name: string, safe: boolean }[] }[] },
 *   limits?: Record<string, number>,
 * }} input
 */
export function planRecovery(input) {
  if (!isRecordObject(input) || !isRecordObject(input.policy)) return refuseDamaged("bad-input");
  let owner;
  try {
    owner = parseOwner(input.owner);
  } catch {
    return refuseDamaged("untrusted-owner");
  }
  let state;
  try {
    state = parseRecovery(input.state === undefined ? emptyRecovery() : input.state);
  } catch {
    return refuseDamaged("damaged-state");
  }
  const policy = input.policy;
  // Recovery is off until a person turns it on; off changes nothing.
  if (policy.enablement?.recovery !== true)
    return {
      action: "none",
      code: "recovery-not-enabled",
      reasons: ["recovery-not-enabled"],
      state,
    };
  const elsewhere = OWNED_ELSEWHERE.get(owner.kind);
  if (elsewhere) return fail(elsewhere, state);

  const { target = {}, live, observed } = input;
  if (
    !isRecordObject(live) ||
    !COMMIT_SHA.test(live.head ?? "") ||
    !isRecordObject(observed) ||
    !COMMIT_SHA.test(observed.head ?? "")
  )
    return fail("bad-input", state);
  const stopKeys = targetKeys(target);

  if (state.stop)
    return { action: "stop", code: state.stop.reason, reasons: [state.stop.reason], state };
  const route =
    (isRecordObject(input.routeState)
      ? stopKeys.map((key) => blockedBy(input.routeState, key)).find(Boolean)
      : null) ?? null;
  if (route)
    return {
      action: "stop",
      code: "stopped-by-maintainer",
      reasons: [`recovery is stopped (${route.scope})`],
      state,
    };

  // A person's push while a correction is unpublished ends that correction and keeps the push.
  const flight = input.inFlight;
  if (flight && flight.head !== live.head && !state.ownHeads.includes(live.head)) {
    return {
      action: "abandon",
      code: "author-push",
      reasons: ["author-push"],
      during: flight.phase,
      discard: "unpublished-correction",
      preserve: "author-commits",
      state,
    };
  }

  if (observed.head !== live.head)
    return { action: "wait", code: "stale-ci", reasons: ["stale-ci"], state };
  if (observed.ci === "pending")
    return { action: "wait", code: "ci-pending", reasons: ["ci-pending"], state };
  const failures = Array.isArray(observed.failures) ? observed.failures : [];
  if (!failures.every(isRecordObject)) return fail("bad-input", state);

  const own = state.ownHeads.includes(live.head);
  if (observed.ci === "passed") {
    if (failures.length > 0) return fail("bad-input", state);
    return {
      action: "done",
      recovered: own,
      reasons: [],
      state: { ...state, awaiting: null },
    };
  }
  if (observed.ci !== "failed" || failures.length === 0)
    return { action: "wait", code: "ci-unknown", reasons: ["ci-unknown"], state };

  if (input.retry) return planRetry(input, policy, state, failures, live.head);

  let next = state;
  if (state.awaiting && state.awaiting.head === live.head) {
    const verdict = judge(state.awaiting, { failures });
    if (verdict) {
      return {
        action: "stop",
        code: verdict,
        reasons: [verdict],
        state: { ...stopped(state, verdict), awaiting: null },
      };
    }
    next = { ...state, awaiting: null };
  } else if (state.awaiting) next = { ...state, awaiting: null };

  const excluded = new Set(
    (policy.policy?.jobs ?? []).filter((j) => !j.recover).map((j) => j.name),
  );
  const fixable = failures.filter(
    (f) =>
      !excluded.has(f.job) &&
      f.origin === "introduced" &&
      REPAIRABLE.has(f.category) &&
      Array.isArray(f.paths) &&
      f.paths.length > 0,
  );
  const fixableIds = new Set(fixable.map((f) => f.id));
  const waiting = failures.filter((f) => !fixableIds.has(f.id));
  const hasWatch = target.watch === true;
  const left = limitsLeft(next, { head: live.head, watch: hasWatch, extra: input.limits });
  const tight = strictest(left);
  const spent = Object.entries(left)
    .filter(([, n]) => n <= 0)
    .map(([name]) => name);

  const base = { state: next, waiting: waiting.map((f) => f.id), blocked: true, draft: "stays" };
  if (fixable.length === 0)
    return { action: "blocked", code: "no-separable-fix", reasons: ["no-separable-fix"], ...base };

  if (spent.length > 0)
    return {
      action: "stop",
      code: "round-limit",
      reasons: spent.map((n) => `${n}-limit`),
      limit: tight,
      ...base,
    };
  const allowedPaths = [...new Set(fixable.flatMap((f) => f.paths))];
  const request = {
    workflow: input.workflow,
    target: { kind: "pull-request", fork: target.fork === true },
  };
  const repair = authorise(policy, {
    ...request,
    action: "repair-code",
    change: { paths: allowedPaths, files: allowedPaths.length, lines: 0, created: 0, deleted: 0 },
  });
  if (repair.allowed)
    return {
      action: "repair",
      fixes: fixable.map((f) => f.id),
      allowedPaths,
      reasons: [],
      limit: tight,
      ...base,
    };
  const suggest = authorise(policy, { ...request, action: "suggest" });
  if (suggest.allowed)
    return {
      action: "suggest",
      fixes: fixable.map((f) => f.id),
      allowedPaths,
      reasons: repair.reasons,
      limit: tight,
      ...base,
    };
  return { action: "refuse", code: "not-authorised", reasons: repair.reasons, ...base };
}

// A refusal after the push began says nothing of what landed; every other code was decided before.
const UNKNOWN_EFFECT = new Set(["push-unconfirmed", "publish-failed"]);
const MAYBE_PUSHED = (result) =>
  !(
    result?.status === "refused" &&
    typeof result.code === "string" &&
    !UNKNOWN_EFFECT.has(result.code)
  );

/**
 * One recovery round with injected steps: `saveState` (a conditional write of the recovery state,
 * true only when it won), `repair` (the agent under the isolation module's own
 * budget reservation, a Stub in tests), `verify`, `liveHead` and `publish`. The round is spent
 * once the agent has run, whatever follows, and a verified correction is published only if the
 * head has not moved since the agent started and again after verification.
 */
export async function runRecovery(input, steps) {
  const plan = planRecovery(input);
  if (plan.action !== "repair") return plan;
  const head = input.live.head;

  // The round is written before the agent starts, so a run killed while it works has still
  // spent it, and of two runs that read the same state only one gets to start an agent.
  const before = plan.state;
  const spentState = startRound(before, { head, watch: input.target?.watch === true });
  const write = async (expected, next) => {
    try {
      return (await steps.saveState({ expected, next })) === true;
    } catch {
      return false;
    }
  };
  if (!(await write(input.state === undefined ? emptyRecovery() : input.state, spentState)))
    return {
      ...plan,
      action: "refuse",
      code: "round-not-recorded",
      reasons: ["round-not-recorded"],
      monitoring: "continues",
    };

  let ran;
  try {
    ran = await steps.repair({ fixes: plan.fixes, allowedPaths: plan.allowedPaths, head });
  } catch {
    ran = { status: "error", ran: true };
  }
  // A refusal before the agent started (a budget, a plan) gives the round back if it still can.
  if (ran?.status === "refused" || ran?.ran === false) {
    await write(spentState, before);
    return {
      ...plan,
      action: "refuse",
      code: ran?.reason ?? "repair-not-started",
      reasons: ran?.reasons ?? [ran?.reason ?? "repair-not-started"],
      monitoring: "continues",
    };
  }

  let state = spentState;
  const done = (result) => ({ ...plan, roundState: spentState, state, ...result });
  const abandon = (during) =>
    done({
      action: "abandon",
      code: "author-push",
      reasons: ["author-push"],
      during,
      discard: "unpublished-correction",
      preserve: "author-commits",
    });
  // A head that cannot be read cannot be shown unchanged, so nothing is published on it.
  const moved = async () => {
    try {
      return (await steps.liveHead()) !== head;
    } catch {
      return true;
    }
  };
  const failed = () => {
    state = stopped(state, "failed-correction");
    return done({ action: "stop", code: "failed-correction", reasons: ["failed-correction"] });
  };

  if (ran?.status !== "done") return failed();
  if (await moved()) return abandon("repair");

  let verification;
  try {
    verification = await steps.verify(ran);
  } catch {
    verification = { status: "inconclusive" };
  }
  if (await moved()) return abandon("verification");
  if (verification?.status === "needs-approval")
    return done({ action: "suggest", code: "needs-approval", reasons: ["needs-approval"] });
  if (verification?.status !== "verified") return failed();

  let published;
  try {
    published = await steps.publish(ran);
  } catch {
    published = { status: "refused", code: "publish-failed" };
  }
  const status = published?.status;
  // A pushed commit is known even when the publication is not complete: it is this module's own.
  const own = COMMIT_SHA.test(published?.commit ?? "") ? published.commit : null;
  const carried = () => {
    state = carryRound(state, { from: head, to: own });
    state = {
      ...state,
      awaiting: { head: own, fixed: plan.fixes, before: [...plan.fixes, ...plan.waiting] },
    };
  };
  if (status === "in-progress") {
    if (own) carried();
    return done({
      action: "wait",
      code: "publication-in-progress",
      reasons: ["publication-in-progress"],
    });
  }
  if (status === "published" || status === "already-published") {
    if (!COMMIT_SHA.test(published.commit ?? "")) return needsPerson("unreadable-commit");
    carried();
    return done({
      action: "published",
      commit: published.commit,
      requiresFreshCi: true,
      reasons: [],
    });
  }
  if (MAYBE_PUSHED(published)) {
    // A commit is carried when known; otherwise whether the push landed is unknown, so stop.
    if (own) carried();
    return needsPerson(typeof published?.code === "string" ? published.code : "push-unconfirmed");
  }
  state = stopped(state, published.code);
  return done({ action: "stop", code: published.code, reasons: [published.code] });

  function needsPerson(code) {
    state = stopped(state, code);
    return done({ action: "needs-person", code, reasons: [code] });
  }
}
