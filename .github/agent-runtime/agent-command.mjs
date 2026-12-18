#!/usr/bin/env node
// Trusted handling of `/agent approve|reject|stop` issue comments, and the grant check of the
// implement run. Everything from the first line of the carried module to its last is
// cli/src/plan/approval.mjs, which scripts/approval.static.test.mjs holds equal.

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { planRuntime } from "./plan-evaluate.mjs";

// Human decisions on one plan revision: `/agent approve <n>`, `/agent reject <n> <reason>`
// and `/agent stop`. Pure and import-free: a Consumer's runtime folder holds no CLI module, so
// .github/agent-runtime/agent-command.mjs carries this file whole.

export const DEFAULT_LIFETIME_DAYS = 7;
export const MAX_LIFETIME_DAYS = 90;
export const REASON_CAP = 1000;

/** The collaborator permissions that count as write access or more. */
export const WRITE_PERMISSIONS = Object.freeze(["admin", "maintain", "write"]);

/** The permissions that approve sensitive scope without being named in the configuration. */
export const MAINTAINER_PERMISSIONS = Object.freeze(["admin", "maintain"]);

const AGENT_COMMAND_LINE = /^[ \t]*\/agent[ \t]+(\S+)[ \t]*(.*)$/;
const REVISION_NUMBER = /^[1-9][0-9]{0,5}$/;
const APPROVAL_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,58})(?:\[bot\])?$/;
const SCOPE_DIGEST = /^[0-9a-f]{16}$/;

/** Agent or person text as one safe line: no control characters, mention, tag or marker. */
const approvalText = (text, cap) => {
  const line = String(text ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/@(?=[A-Za-z0-9])/g, "@​")
    .replace(/<!--/g, "&lt;!--")
    .replace(/<(?=[A-Za-z/!?])/g, "<​");
  return line.length > cap ? `${line.slice(0, cap - 1).trimEnd()}…` : line;
};

/**
 * The one command a comment holds, or null when it holds none. A command is a line that starts
 * with `/agent`, outside a code fence and a quote. Two commands, an unknown verb or a bad
 * argument is `{ kind: "invalid", error }`, so nothing is guessed from a malformed comment.
 * @param {unknown} body
 * @returns {{ kind: "approve", version: number } | { kind: "reject", version: number, reason: string } | { kind: "stop" } | { kind: "invalid", error: string } | null}
 */
export function parseAgentCommand(body) {
  const lines = String(body ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  let fenced = false;
  const found = [];
  lines.forEach((line, i) => {
    if (/^[ \t]*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return;
    }
    if (fenced || /^[ \t]*>/.test(line)) return;
    const m = AGENT_COMMAND_LINE.exec(line);
    if (m) found.push({ i, verb: m[1], rest: m[2].trim() });
  });
  if (found.length === 0) return null;
  if (found.length > 1) return { kind: "invalid", error: "a comment holds one command" };
  const { i, verb, rest } = found[0];
  if (verb === "stop") {
    return rest === ""
      ? { kind: "stop" }
      : { kind: "invalid", error: "`/agent stop` takes no argument" };
  }
  if (verb !== "approve" && verb !== "reject") {
    return { kind: "invalid", error: `\`/agent ${approvalText(verb, 40)}\` is not a command` };
  }
  const [version, ...more] = rest.split(/[ \t]+/);
  if (!REVISION_NUMBER.test(version ?? "")) {
    return {
      kind: "invalid",
      error: `\`/agent ${verb}\` takes the plan revision, as \`/agent ${verb} 2\``,
    };
  }
  if (verb === "approve") {
    return more.length === 0
      ? { kind: "approve", version: Number(version) }
      : { kind: "invalid", error: "`/agent approve` takes the revision alone" };
  }
  const tail = lines.slice(i + 1).filter((l) => !AGENT_COMMAND_LINE.test(l));
  const reason = approvalText([more.join(" "), ...tail].join("\n"), REASON_CAP);
  return { kind: "reject", version: Number(version), reason };
}

/** A short, stable id for text, 16 hex digits. It binds a grant to a scope; it is no secret. */
export function approvalDigest(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

const uniqueSorted = (list) => [...new Set((list ?? []).map(String))].sort();

/**
 * What an approval is bound to: every path the plan may change, each split entry's title, paths
 * and blockers, and the risk it was approved at. A change to any of them is a different scope.
 * `identity` is the policy it was approved under (cli/src/plan/scope-mode.mjs): a grant made in
 * one mode or scope is no grant in another. Left out, the digest is the one older grants hold.
 * @param {{ allowed_paths?: string[], risk?: string, split?: Array<{ title: string, allowed_paths?: string[], blocked_by?: string[] }> }} header
 * @param {string} [identity]
 */
export function scopeDigest(header, identity) {
  const split = (header?.split ?? [])
    .map((s) => [String(s.title), uniqueSorted(s.allowed_paths), uniqueSorted(s.blocked_by)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const parts = [uniqueSorted(header?.allowed_paths), split, String(header?.risk ?? "")];
  if (typeof identity === "string" && identity !== "") parts.push(identity);
  return approvalDigest(JSON.stringify(parts));
}

const isoSecond = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const clockMilliseconds = (value) => {
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : NaN;
  if (!Number.isFinite(ms)) throw new Error("now must be a Date or a number of milliseconds");
  return ms;
};

/** The lifetime in days: the configured whole number from 1 to 90, else seven. */
export function lifetimeDays(value) {
  const n = typeof value === "string" && /^[0-9]+$/.test(value.trim()) ? Number(value) : value;
  return Number.isInteger(n) && n >= 1 && n <= MAX_LIFETIME_DAYS ? n : DEFAULT_LIFETIME_DAYS;
}

const APPROVAL_RECORD =
  /^<!-- agent-kit-approval v=1 kind=(grant|reject|stop) plan=([1-9][0-9]*) scope=([0-9a-f]{16}|-) approver=(\S+) comment=([1-9][0-9]*) at=(\S+?)(?: expires=(\S+?))? -->/;

/** The record the engine writes for a decision, as its first line. */
export function renderRecord({ kind, plan, scope, approver, comment, at, expires }) {
  if (!["grant", "reject", "stop"].includes(kind)) throw new Error(`not a record kind: ${kind}`);
  if (!Number.isInteger(plan) || plan < 1) throw new Error("a record names a plan revision");
  if (kind !== "stop" && !SCOPE_DIGEST.test(scope ?? ""))
    throw new Error("a record names a scope digest");
  if (!APPROVAL_LOGIN.test(approver ?? "")) throw new Error("a record names a login");
  if (!Number.isInteger(comment) || comment < 1) throw new Error("a record names a comment");
  const atMs = clockMilliseconds(at);
  const expiry = kind === "grant" ? ` expires=${isoSecond(clockMilliseconds(expires))}` : "";
  return `<!-- agent-kit-approval v=1 kind=${kind} plan=${plan} scope=${kind === "stop" ? "-" : scope} approver=${approver} comment=${comment} at=${isoSecond(atMs)}${expiry} -->`;
}

/**
 * The record a body starts with, or null. Only a version this reader knows counts, and a field
 * outside its shape voids the record, so a typed-in lookalike grants nothing.
 */
export function parseRecord(body) {
  const m = APPROVAL_RECORD.exec(String(body ?? ""));
  if (!m) return null;
  const [, kind, plan, scope, approver, comment, at, expires] = m;
  if (!APPROVAL_LOGIN.test(approver)) return null;
  const atMs = Date.parse(at);
  const expiresMs = expires === undefined ? null : Date.parse(expires);
  if (!Number.isFinite(atMs) || (kind === "grant" && !Number.isFinite(expiresMs))) return null;
  if (kind !== "grant" && expires !== undefined) return null;
  return {
    kind,
    plan: Number(plan),
    scope: scope === "-" ? null : scope,
    approver,
    comment: Number(comment),
    at: atMs,
    expires: expiresMs,
  };
}

const lowered = (s) => String(s ?? "").toLowerCase();

/**
 * Whether `login` may approve now. Write access or more is always needed. Sensitive scope also
 * needs a maintainer or administrator, or a login the configuration names: a role alone is not
 * enough, and a stakeholder's answer grants nothing. Automation never approves.
 * @param {{ login: string, permission?: string | null, automation?: boolean, named?: boolean }} actor
 * @param {{ sensitive: boolean }} scope
 */
export function mayApprove(actor, { sensitive }) {
  if (actor.automation || /\[bot\]$/i.test(String(actor.login)))
    return { ok: false, code: "automation" };
  if (!WRITE_PERMISSIONS.includes(lowered(actor.permission)))
    return { ok: false, code: "unauthorised" };
  if (
    sensitive &&
    !MAINTAINER_PERMISSIONS.includes(lowered(actor.permission)) &&
    actor.named !== true
  ) {
    return { ok: false, code: "sensitive-unauthorised" };
  }
  return { ok: true };
}

/**
 * The grant that stands for `plan`, or why none does. Records are read in order and only those
 * the engine wrote. A stop ends every grant before it, a rejection ends its revision's, and a
 * grant counts only for the revision and scope it names and until it expires. `authority`, when
 * given, re-checks the approver at the time of use: a change in authority prevents reuse.
 * @param {ReturnType<typeof parseRecord>[]} records
 * @param {{ revision: number, scope: string }} plan
 * @param {{ now: Date | number, authority?: (login: string) => boolean }} use
 * @returns {{ ok: true, grant: object } | { ok: false, code: "none" | "stale" | "scope-changed" | "expired" | "revoked" | "stopped" | "rejected" | "authority-changed" }}
 */
export function standingGrant(records, plan, { now, authority }) {
  const at = clockMilliseconds(now);
  let state = { ok: false, code: "none" };
  let sawOlder = false;
  for (const r of records) {
    if (!r) continue;
    if (r.kind === "stop") {
      state = { ok: false, code: "stopped" };
      sawOlder = false;
    } else if (r.plan !== plan.revision) {
      if (r.kind === "grant" && r.plan < plan.revision) sawOlder = true;
    } else if (r.kind === "reject") {
      state = { ok: false, code: "rejected" };
    } else if (r.scope !== plan.scope) {
      state = { ok: false, code: "scope-changed" };
    } else {
      state = { ok: true, grant: r };
    }
  }
  if (!state.ok && state.code === "none" && sawOlder) return { ok: false, code: "stale" };
  if (!state.ok) return state;
  if (at >= state.grant.expires) return { ok: false, code: "expired" };
  if (authority && !authority(state.grant.approver))
    return { ok: false, code: "authority-changed" };
  return state;
}

/** What each refusal says to the person, in the kit's words. */
export const REFUSALS = Object.freeze({
  invalid: (detail) => `That command was not read: ${detail}.`,
  automation: () => "Automation cannot approve, reject or stop a plan.",
  unauthorised: () => "Only a person with write access to this repository can decide on a plan.",
  "sensitive-unauthorised": () =>
    "This plan changes sensitive paths. A maintainer, an administrator, or an approver named in the settings must approve it.",
  "no-plan": () => "There is no current plan on this issue to decide on.",
  stale: ({ version, revision }) =>
    `Plan ${version} is not the current plan: this issue is at plan ${revision}. Review it and reply \`/agent approve ${revision}\`.`,
  "not-approvable": ({ outcome, reason }) =>
    `Plan ${outcome === "eligible" ? "needs no approval" : "cannot be approved as it is"}: its state is ${outcome}${reason ? `, because ${approvalText(reason, 400)}` : ""}.`,
  rejected: ({ revision }) =>
    `Plan ${revision} was rejected, and a rejected revision is never approved. Apply \`agent:plan\` to plan again.`,
  repeated: ({ revision, expires }) =>
    `Plan ${revision} is already approved until ${isoSecond(expires)}. Nothing more starts.`,
});

/**
 * What one command comment does. Pure: the caller reads the plan, the records and the
 * approver's permission from trusted sources and writes what this returns.
 * @param {{
 *   command: NonNullable<ReturnType<typeof parseAgentCommand>>,
 *   plan: { revision: number, scope: string, outcome: string, sensitive: boolean, reasons?: string[] } | null,
 *   actor: { login: string, permission?: string | null, automation?: boolean, named?: boolean },
 *   records: ReturnType<typeof parseRecord>[],
 *   comment: number,
 *   now: Date | number,
 *   lifetimeDays?: unknown,
 * }} input
 * @returns {{ decision: "grant" | "reject" | "stop" | "refuse" | "ignore", code?: string, message?: string, record?: object, split?: boolean }}
 */
export function decideCommand({ command, plan, actor, records, comment, now, lifetimeDays: days }) {
  const at = clockMilliseconds(now);
  const refuse = (code, detail = {}) => ({
    decision: "refuse",
    code,
    message: REFUSALS[code](detail),
  });
  if (records.some((r) => r && r.comment === comment))
    return { decision: "ignore", code: "replay" };
  if (command.kind === "invalid") return refuse("invalid", command.error.replace(/\.$/, ""));
  const person = mayApprove(actor, { sensitive: false });
  if (!person.ok) return refuse(person.code);
  if (command.kind === "stop") {
    return {
      decision: "stop",
      record: {
        kind: "stop",
        plan: plan?.revision ?? 1,
        scope: null,
        approver: actor.login,
        comment,
        at,
      },
    };
  }
  if (!plan) return refuse("no-plan");
  if (command.version !== plan.revision) {
    return refuse("stale", { version: command.version, revision: plan.revision });
  }
  const base = { plan: plan.revision, scope: plan.scope, approver: actor.login, comment, at };
  if (command.kind === "reject") {
    return { decision: "reject", record: { kind: "reject", ...base }, reason: command.reason };
  }
  const splits = plan.outcome === "split_required";
  if (!splits && plan.outcome !== "approval_required") {
    return refuse("not-approvable", { outcome: plan.outcome, reason: plan.reasons?.[0] });
  }
  const may = mayApprove(actor, { sensitive: !splits && plan.sensitive });
  if (!may.ok) return refuse(may.code);
  if (records.some((r) => r && r.kind === "reject" && r.plan === plan.revision)) {
    return refuse("rejected", { revision: plan.revision });
  }
  const standing = standingGrant(records, plan, { now: at });
  if (standing.ok) {
    return refuse("repeated", { revision: plan.revision, expires: standing.grant.expires });
  }
  const expires = at + lifetimeDays(days) * 86_400_000;
  return { decision: "grant", split: splits, record: { kind: "grant", ...base, expires } };
}

/**
 * Why a plan must not go on whatever its grants say: its revision was rejected, or someone
 * stopped the issue after the plan was written (`since`, in milliseconds). A newer plan or a later grant lifts a stop.
 * @returns {"rejected" | "stopped" | null}
 */
export function haltedBy(records, { revision, since }) {
  const list = records.filter(Boolean);
  if (list.some((r) => r.kind === "reject" && r.plan === revision)) return "rejected";
  const stop = list.findLast((r) => r.kind === "stop" && r.at >= since);
  const lifted = stop && list.some((r) => r.kind === "grant" && r.comment > stop.comment);
  return stop && !lifted ? "stopped" : null;
}

const ENGINE_LOGIN = "github-actions[bot]";
const PLAN_MARKER = "<!-- agent-kit-plan -->";
const QUESTIONS_MARKER = "<!-- agent-kit-plan-questions -->";
const NOTE_MARKER = (comment) => `<!-- agent-kit-approval-note comment=${comment} -->`;
const SPLIT_CHILD =
  /<!-- agent-kit-split-child parent=([1-9][0-9]*) plan=([1-9][0-9]*) index=([0-9]+) -->/;
const SPLIT_LIST = /^<!-- agent-kit-split plan=([1-9][0-9]*) children=([0-9]+(?:,[0-9]+)*) -->/;

const defaultGh = (args, input) =>
  execFileSync("gh", args, {
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });

export function makeApi(gh) {
  return (path, method = "GET", body) => {
    const args = ["api", "-X", method, path];
    if (body !== undefined) args.push("--input", "-");
    const out = gh(args, body === undefined ? undefined : JSON.stringify(body));
    return out && out.trim() ? JSON.parse(out) : null;
  };
}

const listAll = (api, path, limit = Infinity) => {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = api(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`) ?? [];
    all.push(...batch);
    if (batch.length < 100 || all.length >= limit) return all.slice(0, limit);
  }
};

const same = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
const readList = (text) => {
  try {
    const list = JSON.parse(text || "[]");
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
};

/** What the plan comment held before the publisher made it safe to show. */
const unneutralised = (body) =>
  String(body)
    .replace(/@​/g, "@")
    .replace(/&lt;!--/g, "<!--");

/**
 * The current plan on the issue, or null: the newest plan or questions comment of the trusted
 * author. A questions result is newer than any plan before it and leaves none standing.
 */
export function currentPlan(comments, { author, marker, policyText }) {
  const own = comments.filter(
    (c) =>
      same(c.user?.login, author) &&
      (String(c.body).startsWith(`${QUESTIONS_MARKER}\n`) ||
        String(c.body).startsWith(`${marker}\n`)),
  );
  const latest = own.at(-1);
  if (!latest || String(latest.body).startsWith(`${QUESTIONS_MARKER}\n`)) return null;
  // The policy is the trusted base's, never the branch's: a plan cannot widen its own scope.
  const evaluation = planRuntime.evaluatePlanResult(Buffer.from(unneutralised(latest.body)), {
    policyText,
  });
  const header = evaluation.header ?? null;
  return {
    comment: latest,
    revision: planRuntime.revisionOf(latest.body),
    scope: scopeDigest(header ?? {}, evaluation.identity),
    outcome: evaluation.outcome,
    reasons: evaluation.reasons ?? [],
    sensitive: (evaluation.sensitivePaths ?? []).length > 0,
    header,
  };
}

/**
 * The trusted base's implementation policy as text, from the file the workflow wrote out of the
 * base commit. `null` is no policy, which is restricted mode: a workflow that names no file
 * gets the safe default, never a wider one.
 */
export function readPolicyText(env) {
  const file = env.IMPLEMENTATION_POLICY_FILE;
  if (!file) return null;
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw new Error("the implementation policy file could not be read");
  }
}

const BUILT_IN_ROLES = ["admin", "maintain", "write", "triage", "read"];

function authorityOf(api, repo, login, { approvers, teams }) {
  let permission = null;
  try {
    const read = api(`repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`);
    const named = String(read?.role_name ?? "").toLowerCase();
    // A custom role's name says nothing about its level; `permission` maps it to its base.
    permission =
      (BUILT_IN_ROLES.includes(named) ? named : String(read?.permission ?? "").toLowerCase()) ||
      null;
  } catch {
    permission = null;
  }
  let named = approvers.some((a) => same(a, login));
  for (const team of teams) {
    if (named) break;
    const [org, slug] = team.split("/");
    if (!org || !slug) continue;
    try {
      const member = api(`orgs/${org}/teams/${slug}/memberships/${encodeURIComponent(login)}`);
      named = member?.state === "active";
    } catch {
      named = false;
    }
  }
  return { permission, named };
}

function sub(api, repo, parent) {
  return listAll(api, `repos/${repo}/issues/${parent}/sub_issues`);
}

/**
 * Creates the children a split plan displays, once: a child already under the parent for this
 * revision is kept, a blocker already set is not set again, and the parent's list is posted once.
 * Children get no label and no approval, so each needs its own plan.
 */
export function createChildren({ api, repo, parent, revision, split, comments, engine }) {
  const existing = new Map();
  const recent = (() => {
    try {
      return listAll(
        api,
        `repos/${repo}/issues?state=all&creator=${encodeURIComponent(engine)}&sort=created&direction=desc`,
        300,
      ).slice(0, 300);
    } catch {
      return [];
    }
  })();
  for (const item of [...sub(api, repo, parent), ...recent]) {
    const m = SPLIT_CHILD.exec(String(item.body ?? ""));
    if (
      m &&
      Number(m[1]) === parent &&
      Number(m[2]) === revision &&
      same(item.user?.login, engine)
    ) {
      existing.set(Number(m[3]), { number: item.number, id: item.id });
    }
  }
  const attach = (child) => {
    try {
      api(`repos/${repo}/issues/${parent}/sub_issues`, "POST", { sub_issue_id: child.id });
    } catch (error) {
      if (!/already|duplicate|one parent/i.test(String(error.stderr ?? error.message))) throw error;
    }
  };
  const made = [];
  split.forEach((entry, index) => {
    if (existing.has(index)) {
      attach(existing.get(index));
      made.push(existing.get(index));
      return;
    }
    const hint = (entry.allowed_paths ?? []).length
      ? `\n\nHint from the plan of #${parent} (not a limit: this issue is planned on its own): ${entry.allowed_paths.map((p) => `\`${approvalText(p, 200).replaceAll("`", "'")}\``).join(", ")}`
      : "";
    const body = `${approvalText(entry.summary, 1000)}${hint}\n\nSplit from #${parent}, plan ${revision}.\n<!-- agent-kit-split-child parent=${parent} plan=${revision} index=${index} -->`;
    const created = api(`repos/${repo}/issues`, "POST", {
      title: approvalText(entry.title, 200),
      body,
    });
    attach(created);
    made.push({ number: created.number, id: created.id });
    existing.set(index, made.at(-1));
  });
  const byTitle = new Map(split.map((entry, index) => [entry.title, index]));
  split.forEach((entry, index) => {
    const child = made[index];
    const blocking = listAll(api, `repos/${repo}/issues/${child.number}/dependencies/blocked_by`);
    for (const title of entry.blocked_by ?? []) {
      const blocker = made[byTitle.get(title)];
      if (!blocker || blocking.some((b) => b.number === blocker.number)) continue;
      api(`repos/${repo}/issues/${child.number}/dependencies/blocked_by`, "POST", {
        issue_id: blocker.id,
      });
    }
  });
  const listed = comments.some(
    (c) => same(c.user?.login, engine) && SPLIT_LIST.exec(String(c.body))?.[1] === String(revision),
  );
  if (!listed) {
    const lines = [
      `<!-- agent-kit-split plan=${revision} children=${made.map((c) => c.number).join(",")} -->`,
      `Plan ${revision} is approved as a split into ${made.length} sub-issues:`,
      "",
      ...made.map((c, i) => `- #${c.number} ${approvalText(split[i].title, 200)}`),
      "",
      "Each sub-issue needs its own plan, approval and pull request. The split grants none of them.",
    ];
    api(`repos/${repo}/issues/${parent}/comments`, "POST", { body: lines.join("\n") });
  }
  return made.map((c) => c.number);
}

const when = (ms) => isoSecond(ms).replace("T", " ").replace("Z", " UTC");

function recordBody(record, text) {
  return `${renderRecord(record)}\n${text}`;
}

/**
 * One `issue_comment` event: reads the command, checks the author's current authority, and writes
 * what changed. It resumes nothing itself: `resume` tells the caller whether the normal implement
 * workflow starts. It never throws for a comment that is no command or not allowed.
 * @param {{ env: Record<string, string | undefined>, event: any, gh?: Function, now?: number }} io
 * @returns {{ resume: boolean, issue: number | null, decision: string, code?: string }}
 */
export function run({ env, event, gh = defaultGh, now = Date.now() }) {
  const none = { resume: false, issue: null, decision: "ignore" };
  const issue = event?.issue?.number;
  const comment = event?.comment;
  if (
    event?.action !== "created" ||
    !Number.isInteger(issue) ||
    !comment ||
    event.issue.pull_request
  ) {
    return none;
  }
  const command = parseAgentCommand(comment.body);
  if (!command) return none;
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("GITHUB_REPOSITORY is not set");
  const api = makeApi(gh);
  const engine = env.ENGINE_LOGIN || ENGINE_LOGIN;
  const author = env.TRUSTED_PLAN_AUTHOR || engine;
  const marker = env.PLANNER_MARKER || PLAN_MARKER;
  const path = `repos/${repo}/issues/${issue}`;
  const comments = listAll(api, `${path}/comments`);
  const records = comments
    .filter((c) => same(c.user?.login, engine))
    .map((c) => parseRecord(c.body))
    .filter(Boolean);
  const plan = currentPlan(comments, { author, marker, policyText: readPolicyText(env) });
  const login = String(comment.user?.login ?? "");
  const settings = {
    approvers: readList(env.APPROVERS),
    teams: readList(env.APPROVER_TEAMS),
  };
  const actor = {
    login,
    automation: comment.user?.type === "Bot",
    ...authorityOf(api, repo, login, settings),
  };
  const result = decideCommand({
    command,
    plan: plan && {
      revision: plan.revision,
      scope: plan.scope,
      outcome: plan.outcome,
      sensitive: plan.sensitive,
      reasons: plan.reasons,
    },
    actor,
    records,
    comment: comment.id,
    now,
    lifetimeDays: env.APPROVAL_LIFETIME_DAYS,
  });
  const post = (text) => api(`${path}/comments`, "POST", { body: text });
  const done = (extra = {}) => ({ resume: false, issue, decision: result.decision, ...extra });

  if (result.decision === "ignore") return done();
  if (result.decision === "refuse") {
    const seen = comments.some(
      (c) => same(c.user?.login, engine) && String(c.body).startsWith(NOTE_MARKER(comment.id)),
    );
    if (!seen) post(`${NOTE_MARKER(comment.id)}\n${result.message}`);
    return done({ code: result.code });
  }
  if (result.decision === "stop") {
    post(
      recordBody(
        result.record,
        "Automated progression on this issue is stopped. Work already done is kept for a person. Apply `agent:plan` again to plan afresh. A plan that needs approval resumes once it is approved.",
      ),
    );
    return done();
  }
  if (result.decision === "reject") {
    post(
      recordBody(
        result.record,
        `Plan ${plan.revision} is rejected by @​${login}, and no earlier approval carries over. Feedback for the next plan:\n\n> ${result.reason || "No reason given."}\n\nApply \`agent:plan\` again to plan with this feedback.`,
      ),
    );
    return done();
  }
  const factory = (event.issue.labels ?? []).some((l) =>
    String(l.name ?? l).startsWith("factory:"),
  );
  const split = result.split ? (plan.header?.split ?? []) : [];
  if (result.split && split.length === 0) {
    post(`${NOTE_MARKER(comment.id)}\nPlan ${plan.revision} lists no sub-issues to create.`);
    return done({ code: "no-split" });
  }
  // The children come first: a run that stops half way leaves no grant, so the same event or a
  // new approval finishes the split, and children already made are kept.
  if (result.split) {
    createChildren({ api, repo, parent: issue, revision: plan.revision, split, comments, engine });
  }
  post(
    recordBody(
      result.record,
      result.split
        ? `Plan ${plan.revision} is approved as a split by @\u200b${login}, until ${when(result.record.expires)}. It authorises the displayed sub-issues and nothing else.`
        : `Plan ${plan.revision} is approved by @\u200b${login} until ${when(result.record.expires)}, for the scope it shows and no other.${factory ? " It is a Factory task: the Dispatcher resumes it on its next sweep, under its pauses, budget and slots." : " Implementation starts from this approval."}`,
    ),
  );
  if (result.split) return done();
  return { resume: !factory, issue, decision: "grant" };
}

/**
 * The gate of the implement run: a plan that needs approval must hold a grant that is current
 * for its revision and scope, not expired, and whose approver still holds the authority.
 * @returns {{ ok: boolean, text: string }}
 */
export function checkGrant({ env, issue, gh = defaultGh, now = Date.now() }) {
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("GITHUB_REPOSITORY is not set");
  const api = makeApi(gh);
  const engine = env.ENGINE_LOGIN || ENGINE_LOGIN;
  const comments = listAll(api, `repos/${repo}/issues/${issue}/comments`);
  const plan = currentPlan(comments, {
    author: env.TRUSTED_PLAN_AUTHOR || engine,
    marker: env.PLANNER_MARKER || PLAN_MARKER,
    policyText: readPolicyText(env),
  });
  if (!plan) return { ok: true, text: "no current plan to check; the freshness check decides" };
  const records = comments
    .filter((c) => same(c.user?.login, engine))
    .map((c) => parseRecord(c.body))
    .filter(Boolean);
  const halted = haltedBy(records, {
    revision: plan.revision,
    since: Date.parse(plan.comment.updated_at ?? plan.comment.created_at ?? "") || 0,
  });
  if (halted) {
    return {
      ok: false,
      text: `Plan ${plan.revision} is ${halted}. Apply \`agent:plan\` to plan again${halted === "stopped" && ["approval_required", "split_required"].includes(plan.outcome) ? " or approve the current plan" : ""}.`,
    };
  }
  // Said here, before the agent starts: no grant makes an ineligible plan publishable.
  if (plan.outcome === "ineligible") {
    return {
      ok: false,
      text: `Plan ${plan.revision} cannot be implemented: ${plan.reasons.slice(0, 3).join("; ") || "it is not eligible"}.`,
    };
  }
  if (plan.outcome !== "approval_required") return { ok: true, text: "no approval needed" };
  const settings = { approvers: readList(env.APPROVERS), teams: readList(env.APPROVER_TEAMS) };
  const standing = standingGrant(records, plan, {
    now,
    authority: (login) =>
      mayApprove(
        { login, ...authorityOf(api, repo, login, settings) },
        { sensitive: plan.sensitive },
      ).ok,
  });
  return standing.ok
    ? {
        ok: true,
        granted: plan.sensitive,
        text: `approved by ${standing.grant.approver} until ${when(standing.grant.expires)}`,
      }
    : {
        ok: false,
        text: `Plan ${plan.revision} needs approval (${standing.code}). A maintainer replies \`/agent approve ${plan.revision}\` on the issue.`,
      };
}

function writeOutputs(lines) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}

function main([command, ...args]) {
  const flat = (text) => String(text).replace(/\s+/g, " ");
  if (command === "handle") {
    try {
      const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
      const out = run({ env: process.env, event });
      writeOutputs([
        `resume=${out.resume}`,
        `issue=${out.issue ?? ""}`,
        `decision=${out.decision}`,
      ]);
      console.log(
        `Decision: ${out.decision}${out.code ? ` (${out.code})` : ""}; resume: ${out.resume}.`,
      );
    } catch (error) {
      console.log(`::error title=Command not handled::${flat(error.message)}`);
      process.exitCode = 1;
    }
    return;
  }
  if (command === "check-grant") {
    const at = args.indexOf("--issue");
    const issue = Number(at === -1 ? NaN : args[at + 1]);
    if (!Number.isInteger(issue) || issue < 1) {
      console.log("::error title=Approval not checked::--issue must be a number");
      process.exitCode = 2;
      return;
    }
    try {
      const out = checkGrant({ env: process.env, issue });
      writeOutputs([`granted=${out.ok && out.granted === true}`]);
      console.log(
        out.ok ? `Approval: ${out.text}.` : `::error title=Approval needed::${flat(out.text)}`,
      );
      process.exitCode = out.ok ? 0 : 1;
    } catch (error) {
      console.log(`::error title=Approval not checked::${flat(error.message)}`);
      process.exitCode = 2;
    }
    return;
  }
  console.log(`::error title=Unknown command::${flat(command ?? "(none)")}`);
  process.exitCode = 2;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (invokedDirectly()) main(process.argv.slice(2));
