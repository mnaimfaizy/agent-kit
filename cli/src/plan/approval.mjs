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
