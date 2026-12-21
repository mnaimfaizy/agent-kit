// Routes one pull request event to a CI recovery decision. Reads go through the injected `gh`; every
// write comes back as a plan, so this module holds no write credential and no live automation.

import { parseOwner } from "./contracts.mjs";
import { authorise } from "./policy.mjs";

export const ROUTE_VERSION = 1;
export const WATCH_MODES = ["diagnose", "suggest", "auto"];

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
export const WATCH_LIMITS = Object.freeze({
  defaultMs: 2 * HOUR,
  maxMs: 8 * HOUR,
  idleMs: 60 * MINUTE,
  repairsPerWatch: 2,
  repairsPerPullRequest: 3,
  repairsPerPush: 1,
});

export const LABELS = Object.freeze({
  "agent:diagnose-ci": "diagnose",
  "agent:fix-ci": "fix",
  "agent:watch-ci": "watch",
});
// Inherited names such as `constructor` must never resolve to a command.
const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);
const WATCH_LABEL = "agent:watch-ci";
export const COMMENT_COMMANDS = Object.freeze({
  "diagnose-ci": "diagnose",
  "fix-ci": "fix",
  "watch-ci": "watch",
  "stop-ci": "stop",
  "resume-ci": "resume",
  "status-ci": "status",
  "approve-ci": "approve",
  "reject-ci": "reject",
});
const POLICY_ACTION = {
  diagnose: "investigate",
  suggest: "suggest",
  auto: "repair-code",
  fix: "repair-code",
};
const NO_CHANGE = { paths: [], files: 0, lines: 0, created: 0, deleted: 0 };
const PERMISSIONS = ["none", "read", "triage", "write", "maintain", "admin"];
const SEEN_LIMIT = 200;

const BEGIN = "<!-- ci-recovery:begin -->";
const END = "<!-- ci-recovery:end -->";
export const summaryMarker = (pr) => `<!-- ci-recovery:summary pr=${pr} -->`;

const level = (permission) => Math.max(0, PERMISSIONS.indexOf(permission));
const atLeast = (permission, needed) => level(permission) >= level(needed);

/**
 * What an event asks for. Comment text is read for the command line alone; nothing else in it is
 * kept, so a request carries no free text onward.
 * @param {{ type: string, action?: string, label?: string, body?: string }} event
 */
export function parseRequest(event) {
  if (event.type === "label") {
    if (event.action === "unlabeled") {
      return event.label === WATCH_LABEL
        ? { command: "end-watch", reason: "label-removed" }
        : { command: "ignore" };
    }
    const command = own(LABELS, event.label);
    if (!command) return { command: "ignore" };
    return command === "watch"
      ? { command, mode: "suggest", durationMs: WATCH_LIMITS.defaultMs }
      : { command };
  }
  if (event.type !== "comment") return { command: "ignore" };
  const line = /^\/agent[ \t]+(\S+)([^\n]*)$/m.exec(String(event.body ?? ""));
  if (!line) return { command: "ignore" };
  const command = own(COMMENT_COMMANDS, line[1]);
  if (!command) return { command: "ignore" };
  const args = line[2].trim().split(/\s+/).filter(Boolean);
  const invalid = (reason) => ({ command: "invalid", reason });

  if (command === "watch") {
    const request = { command, mode: "suggest", durationMs: WATCH_LIMITS.defaultMs };
    for (const arg of args) {
      const duration = /^([1-9][0-9]*)([mh])$/.exec(arg);
      if (duration) {
        const ms = Number(duration[1]) * (duration[2] === "h" ? HOUR : MINUTE);
        if (ms > WATCH_LIMITS.maxMs) return invalid("a watch lasts at most 8 hours");
        request.durationMs = ms;
      } else if (WATCH_MODES.includes(arg)) request.mode = arg;
      else return invalid("a watch takes a duration such as 2h and a mode");
    }
    return request;
  }
  if (command === "stop" || command === "resume") {
    if (args.length > 1 || (args[0] && args[0] !== "repository"))
      return invalid(`${line[1]} takes no argument, or "repository"`);
    return { command, scope: args[0] === "repository" ? "repository" : "pull-request" };
  }
  if (command === "approve" || command === "reject") {
    if (args.length !== 1 || !/^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$/.test(args[0]))
      return invalid(`${line[1]} takes one proposal id`);
    return { command, proposalId: args[0] };
  }
  return args.length ? invalid(`${line[1]} takes no argument`) : { command };
}

/**
 * Owner, fork and draft state of a pull request, from the live pull request and trusted records
 * only: a branch name or a description never names an owner.
 * @param {{ number: number, draft: boolean, head: { repo: string | null }, base: { repo: string } }} pr
 * @param {{ factory?: Record<string, string>, orchestrate?: Record<string, string>, implementation?: Record<string, { id: string, issue?: number }>, corrective?: Record<string, string> }} [records]
 */
export function resolveProvenance(pr, records = {}) {
  const key = String(pr.number);
  let kind = "pull-request";
  let id = `pull-request-${pr.number}`;
  let issue = null;
  if (records.factory?.[key]) [kind, id] = ["factory-task", records.factory[key]];
  else if (records.orchestrate?.[key])
    [kind, id] = ["orchestrate-delegation", records.orchestrate[key]];
  else if (records.corrective?.[key])
    [kind, id] = ["corrective-pull-request", records.corrective[key]];
  else if (records.implementation?.[key]) {
    kind = "implementation";
    id = records.implementation[key].id;
    issue = records.implementation[key].issue ?? null;
  }
  const owner = parseOwner({ kind, id, source: "trusted-record" });
  const fork = pr.head.repo === null || pr.head.repo !== pr.base.repo;
  return { owner, fork, draft: Boolean(pr.draft), issue };
}

export const emptyState = () => ({ version: ROUTE_VERSION, repositoryStop: null, prs: {} });

const blankPr = () => ({
  watch: null,
  stop: null,
  spent: { repairs: 0, tokens: 0, rounds: {} },
  seen: [],
  completed: [],
});
/**
 * The key a target's stop state and spend are kept under: the pull request number, or
 * `issue-<n>` for an implementation branch with no pull request. A target with neither has none.
 * @param {{ pr?: number | null, issue?: number | null } | null | undefined} target
 * @returns {number | string | null}
 */
export function targetKey(target) {
  if (Number.isSafeInteger(target?.pr) && target.pr > 0) return target.pr;
  if (Number.isSafeInteger(target?.issue) && target.issue > 0) return `issue-${target.issue}`;
  return null;
}

/**
 * Every key a target's stop state may be kept under. An implementation branch that has since got
 * a pull request has both, so a stop made against the issue still holds after the pull request
 * opens.
 * @returns {(number | string)[]}
 */
export function targetKeys(target) {
  const keys = [];
  if (Number.isSafeInteger(target?.pr) && target.pr > 0) keys.push(target.pr);
  if (Number.isSafeInteger(target?.issue) && target.issue > 0) keys.push(`issue-${target.issue}`);
  return keys;
}

const prOf = (state, pr) => state.prs[pr] ?? blankPr();
const withPr = (state, pr, next) => ({ ...state, prs: { ...state.prs, [pr]: next } });

/** The stop in force on a pull request, the broader one first, or null. */
export function blockedBy(state, pr) {
  return state.repositoryStop ?? prOf(state, pr).stop;
}

/** `none`, `active`, `paused`, `idle`, `expired` or `ended`; pausing never stops the clock. */
export function watchStatus(state, pr, now) {
  const { watch } = prOf(state, pr);
  if (!watch) return "none";
  if (watch.ended) return "ended";
  if (now >= watch.expiresMs) return "expired";
  if (now - watch.lastActivityMs >= WATCH_LIMITS.idleMs) return "idle";
  return blockedBy(state, pr) ? "paused" : "active";
}

// An expired or idle watch is closed when next seen, so a later push cannot revive it.
function settle(state, pr, now) {
  const status = watchStatus(state, pr, now);
  if (status !== "expired" && status !== "idle") return state;
  const current = prOf(state, pr);
  return withPr(state, pr, {
    ...current,
    watch: { ...current.watch, ended: { reason: status, atMs: now } },
  });
}

function endWatch(state, pr, reason, now) {
  const current = prOf(state, pr);
  if (!current.watch || current.watch.ended) return state;
  return withPr(state, pr, {
    ...current,
    watch: { ...current.watch, ended: { reason, atMs: now } },
  });
}

const ENDING_EVENTS = {
  approved: "approved",
  closed: "closed",
  merged: "merged",
  "sensitive-change": "sensitive-change",
  "label-removed": "label-removed",
};

/**
 * Take one event into the state. A repeated event id changes nothing; a push counts as activity;
 * approval, closure, merge, a sensitive change and label removal end the watch.
 */
export function recordEvent(state, { id, type, pr }, now) {
  const current = prOf(state, pr);
  if (id !== undefined && current.seen.includes(id)) return { state, duplicate: true };
  let next = withPr(state, pr, {
    ...current,
    seen: id === undefined ? current.seen : [...current.seen, id].slice(-SEEN_LIMIT),
  });
  next = settle(next, pr, now);
  const live = watchStatus(next, pr, now);
  if (type === "push" && (live === "active" || live === "paused")) {
    const after = prOf(next, pr);
    next = withPr(next, pr, { ...after, watch: { ...after.watch, lastActivityMs: now } });
  } else if (own(ENDING_EVENTS, type)) next = endWatch(next, pr, own(ENDING_EVENTS, type), now);
  return { state: next, duplicate: false };
}

/**
 * Start a watch. One already running is returned untouched, so a repeated request cannot extend
 * it; a new watch starts its own clock but inherits what the pull request has spent.
 */
export function openWatch(state, { pr, mode, durationMs, actor, now }) {
  const blocked = blockedBy(state, pr);
  if (blocked) return { state, opened: false, reasons: [`recovery is stopped (${blocked.scope})`] };
  const settled = settle(state, pr, now);
  if (watchStatus(settled, pr, now) === "active")
    return { state: settled, opened: false, reasons: ["a watch is already running"] };
  const current = prOf(settled, pr);
  const watch = {
    mode,
    actor,
    startedMs: now,
    expiresMs: now + Math.min(durationMs, WATCH_LIMITS.maxMs),
    lastActivityMs: now,
    repairs: 0,
    ended: null,
  };
  return { state: withPr(settled, pr, { ...current, watch }), opened: true, reasons: [] };
}

/** Pause recovery. Completed work stays; the watch clock keeps running. */
export function stop(state, { scope, pr, actor, now }) {
  const record = { scope, actor, atMs: now };
  if (scope === "repository")
    return state.repositoryStop ? state : { ...state, repositoryStop: record };
  const current = prOf(state, pr);
  return current.stop ? state : withPr(state, pr, { ...current, stop: record });
}

/** Lift a stop of the same or a lower scope; a broader stop stays and is reported. */
export function resume(state, { scope, pr }) {
  if (scope === "repository") return { state: { ...state, repositoryStop: null }, remaining: null };
  const current = prOf(state, pr);
  const next = withPr(state, pr, { ...current, stop: null });
  return { state: next, remaining: next.repositoryStop };
}

/** Reserve one automatic repair, within the per-push, per-watch and per-pull-request limits. */
export function reserveRepair(state, { pr, head, now }) {
  const settled = settle(state, pr, now);
  const current = prOf(settled, pr);
  const reasons = [];
  const blocked = blockedBy(settled, pr);
  if (blocked) reasons.push(`recovery is stopped (${blocked.scope})`);
  if (watchStatus(settled, pr, now) !== "active" && !blocked) reasons.push("no watch is running");
  if (current.watch && current.watch.repairs >= WATCH_LIMITS.repairsPerWatch)
    reasons.push("the watch has used its repairs");
  if (current.spent.repairs >= WATCH_LIMITS.repairsPerPullRequest)
    reasons.push("the pull request has used its repairs");
  if ((current.spent.rounds[head] ?? 0) >= WATCH_LIMITS.repairsPerPush)
    reasons.push("this push has had its round");
  if (reasons.length) return { state: settled, reserved: false, reasons };
  return {
    state: withPr(settled, pr, {
      ...current,
      watch: { ...current.watch, repairs: current.watch.repairs + 1 },
      spent: {
        ...current.spent,
        repairs: current.spent.repairs + 1,
        rounds: { ...current.spent.rounds, [head]: (current.spent.rounds[head] ?? 0) + 1 },
      },
    }),
    reserved: true,
    reasons,
  };
}

export function recordSpend(state, { pr, tokens }) {
  const current = prOf(state, pr);
  return withPr(state, pr, {
    ...current,
    spent: { ...current.spent, tokens: current.spent.tokens + tokens },
  });
}

export function recordCompleted(state, { pr, work }) {
  const current = prOf(state, pr);
  return withPr(state, pr, { ...current, completed: [...current.completed, work] });
}

/**
 * Whether an approved proposal may still publish. A refusal keeps completed work. `key` is one
 * stop key or several (`targetKeys`): a stop under any of them holds.
 * @param {{ proposalHead: string, currentHead: string, expiresMs: number, provenance: { fork: boolean }, approverPermission: string, now: number }} input
 */
export function checkPublication(state, key, input) {
  const reasons = [];
  const keys = [].concat(key);
  if (input.provenance.fork) reasons.push("a fork pull request is never published to");
  const blocked = keys.map((k) => blockedBy(state, k)).find(Boolean);
  if (blocked) reasons.push(`recovery is stopped (${blocked.scope})`);
  if (input.currentHead !== input.proposalHead) reasons.push("the head moved since the proposal");
  if (input.now >= input.expiresMs) reasons.push("the proposal expired");
  if (!atLeast(input.approverPermission, "write"))
    reasons.push("the approver no longer holds write permission");
  return { publish: reasons.length === 0, reasons, preserved: prOf(state, keys[0]).completed };
}

/** The summary comment body: fixed vocabulary and numbers only, never text from the request. */
export function renderRouteSummary({ pr, owner, outcome, reasons = [], watch }) {
  const lines = [
    summaryMarker(pr),
    "### CI recovery",
    "",
    `- Request: ${outcome}`,
    `- Owner: ${owner.kind}`,
  ];
  if (watch) {
    lines.push(`- Watch: ${watch.status}`);
    if (watch.expiresMs) lines.push(`- Watch ends: ${new Date(watch.expiresMs).toISOString()}`);
  }
  for (const reason of reasons) lines.push(`- Reason: ${reason}`);
  return lines.join("\n");
}

/** The issue summary with only our block replaced; every other section and human edit stays. */
export function mergeIssueSummary(body, block) {
  const wrapped = `${BEGIN}\n${block}\n${END}`;
  const from = body.indexOf(BEGIN);
  const to = body.indexOf(END);
  const once =
    from !== -1 && from === body.lastIndexOf(BEGIN) && to > from && to === body.lastIndexOf(END);
  if (once) return `${body.slice(0, from)}${wrapped}${body.slice(to + END.length)}`;
  return `${body.replace(/\s+$/, "")}\n\n${wrapped}\n`;
}

async function planSummaries({ pr, issue, body }, gh) {
  const writes = [];
  const existing = await gh.findComment(pr, summaryMarker(pr));
  writes.push(
    existing
      ? { kind: "pull-request-summary", action: "update", target: existing.id, body }
      : { kind: "pull-request-summary", action: "create", target: pr, body },
  );
  if (issue !== null) {
    const summary = await gh.findIssueSummary(issue);
    if (summary)
      writes.push({
        kind: "issue-summary",
        action: "update",
        target: summary.id,
        body: mergeIssueSummary(summary.body, body),
      });
  }
  return writes;
}

/** Carry out a plan in order, stopping at the first write that fails; `done` says what was made. */
export async function applyWrites(writes, gh) {
  const done = [];
  for (const write of writes) {
    try {
      if (write.action === "create") await gh.createComment(write.target, write.body);
      else await gh.updateComment(write.target, write.body);
    } catch (error) {
      return { done, failed: write, error: error.message };
    }
    done.push(write);
  }
  return { done, failed: null, error: null };
}

/**
 * Route one event. Returns the next state, the outcome with every reason, and the writes to make.
 * @param {{ event: object, state: object, policy: object, records?: object, now: number, options?: { includeDrafts?: boolean, workflow?: string } }} input
 * @param {{ getPullRequest: Function, permission: Function, findComment: Function, findIssueSummary: Function }} gh
 */
export async function route({ event, state, policy, records, now, options = {} }, gh) {
  const request = parseRequest(event);
  const refuse = (reasons, extra = {}) => ({
    outcome: "refused",
    reasons,
    state,
    writes: [],
    needsMaintainer: false,
    ...extra,
  });
  if (request.command === "ignore") {
    if (event.type !== "push" && !own(ENDING_EVENTS, event.type))
      return { outcome: "ignored", reasons: [], state, writes: [] };
    const seen = recordEvent(state, { id: event.id, type: event.type, pr: event.pr }, now);
    return {
      outcome: seen.duplicate ? "duplicate" : "recorded",
      reasons: [],
      state: seen.state,
      writes: [],
    };
  }

  const pr = event.pr;
  const recorded = recordEvent(
    state,
    { id: event.id, type: request.command === "end-watch" ? "label-removed" : event.type, pr },
    now,
  );
  if (recorded.duplicate) return { outcome: "duplicate", reasons: [], state, writes: [] };
  state = recorded.state;
  if (request.command === "end-watch")
    return { outcome: "watch-ended", reasons: [], state, writes: [] };
  if (request.command === "invalid") return refuse([request.reason]);

  const actor = event.actor ?? {};
  if (actor.type === "Bot" || String(actor.login ?? "").endsWith("[bot]"))
    return refuse(["a bot cannot make a recovery request"]);

  const live = await gh.getPullRequest(pr);
  if (live.state !== "open") {
    return {
      ...refuse(["the pull request is not open"]),
      state: endWatch(state, pr, "closed", now),
    };
  }
  const provenance = resolveProvenance(live, records);
  const reasons = [];
  const permission = await gh.permission(actor.login);
  const needed = request.command === "status" ? "read" : "write";
  const repositoryScope = request.scope === "repository";
  if (!atLeast(permission, repositoryScope ? "maintain" : needed)) {
    return refuse([`${actor.login} lacks ${repositoryScope ? "maintain" : needed} permission`], {
      needsMaintainer: true,
    });
  }
  if (provenance.draft && options.includeDrafts === false) return refuse(["drafts are excluded"]);

  const workflow = options.workflow ?? policy.policy?.workflows?.[0] ?? "";
  const permitted = (mode) =>
    authorise(policy, {
      action: POLICY_ACTION[mode],
      workflow,
      target: { kind: "pull-request", fork: provenance.fork },
      ...(POLICY_ACTION[mode] === "repair-code" && { change: NO_CHANGE }),
    });

  let outcome = request.command;
  let watch = null;
  switch (request.command) {
    case "diagnose":
    case "fix": {
      const verdict = permitted(request.command === "fix" ? "fix" : "diagnose");
      reasons.push(...verdict.reasons);
      break;
    }
    case "watch": {
      if (provenance.owner.kind === "factory-task")
        reasons.push("the Dispatcher owns this pull request; no independent watch can take it");
      reasons.push(...permitted(request.mode).reasons);
      if (!reasons.length) {
        const opened = openWatch(state, {
          pr,
          mode: request.mode,
          durationMs: request.durationMs,
          actor: actor.login,
          now,
        });
        state = opened.state;
        reasons.push(...opened.reasons);
      }
      break;
    }
    case "stop":
      state = stop(state, { scope: request.scope, pr, actor: actor.login, now });
      break;
    case "resume": {
      const resumed = resume(state, { scope: request.scope, pr });
      state = resumed.state;
      if (resumed.remaining) reasons.push(`a ${resumed.remaining.scope} stop is still in force`);
      break;
    }
    case "approve":
    case "reject": {
      const blocked = blockedBy(state, pr);
      if (blocked) reasons.push(`recovery is stopped (${blocked.scope})`);
      if (provenance.fork) reasons.push("a fork pull request is never published to");
      break;
    }
    default:
      break;
  }
  const refused = reasons.length > 0 && request.command !== "resume";
  if (refused) outcome = "refused";
  const current = prOf(state, pr);
  if (current.watch) {
    watch = { status: watchStatus(state, pr, now), expiresMs: current.watch.expiresMs };
  }
  const body = renderRouteSummary({ pr, owner: provenance.owner, outcome, reasons, watch });
  const writes = await planSummaries({ pr, issue: provenance.issue, body }, gh);
  return {
    outcome,
    request,
    owner: provenance.owner,
    reasons,
    state,
    writes,
    needsMaintainer: false,
  };
}
