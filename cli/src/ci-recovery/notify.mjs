// Plans who hears about a CI incident, and delivers through a GitHub writer and a webhook transport the
// caller passes in. It holds no credential, no URL and no network call, so a test runs it over fakes.

import { createHash } from "node:crypto";

import { CATEGORIES } from "./contracts.mjs";
import { inert, sanitiseStepLog } from "./evidence.mjs";

export const NOTIFY_VERSION = 1;
export const KINDS = Object.freeze(["first", "reminder", "recovery"]);
export const CAUSES = Object.freeze(["code-correction", "retry", "environmental", "unknown"]);
export const BROAD_NAMES = Object.freeze(["here", "channel", "everyone", "all"]);

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
export const REMINDER_MS = Object.freeze({
  critical: 30 * MINUTE,
  high: 2 * HOUR,
  medium: 8 * HOUR,
  low: 24 * HOUR,
});
export const DEFAULT_MAX_REMINDERS = 3;
export const RETRY_MS = 5 * MINUTE;
export const MAX_ATTEMPTS = 5;

const USER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const TEAM = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9._-]{1,100}$/;
const HEX = /^[0-9a-f]{7,64}$/;
const ROUTE_FIELDS = ["branch", "workflow", "category"];

const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);

export const emptyHistory = () => ({ version: NOTIFY_VERSION, deliveries: {} });

export function parseHistory(input) {
  const raw = typeof input === "string" ? JSON.parse(input) : input;
  if (
    !raw ||
    raw.version !== NOTIFY_VERSION ||
    typeof raw.deliveries !== "object" ||
    raw.deliveries === null ||
    Array.isArray(raw.deliveries)
  )
    throw new Error("unsupported delivery history");
  return raw;
}

function names(list, what, broadAllowed) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new Error(`${what} must be a list`);
  return [
    ...new Set(
      list.map((name) => {
        if (typeof name !== "string") throw new Error(`${what} must hold names`);
        if (BROAD_NAMES.includes(name.toLowerCase()) && !broadAllowed)
          throw new Error(`${what} may not mention everyone without mentions.broad`);
        return name;
      }),
    ),
  ];
}

function recipients(entry, what, broadAllowed) {
  const users = names(entry.users, `${what}.users`, broadAllowed);
  const teams = names(entry.teams, `${what}.teams`, broadAllowed);
  for (const user of users)
    if (!USER.test(user) && !(broadAllowed && BROAD_NAMES.includes(user.toLowerCase())))
      throw new Error(`${what}.users holds an invalid login`);
  for (const team of teams)
    if (!TEAM.test(team)) throw new Error(`${what}.teams holds an invalid team`);
  return { users, teams };
}

/**
 * Validate a notification config. Every field is opt-in: an empty config notifies nobody.
 * @param {{ routes?: object[], fallback?: object, codeowners?: boolean, webhook?: boolean,
 *   mentions?: { authors?: boolean, broad?: boolean }, reminders?: { max?: number, intervalMs?: object } }} raw
 */
export function parseNotifyConfig(raw = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("config must be an object");
  const broad = raw.mentions?.broad === true;
  const routes = (raw.routes ?? []).map((route, index) => {
    const what = `routes[${index}]`;
    const match = {};
    for (const field of ROUTE_FIELDS) {
      if (route[field] === undefined) continue;
      if (typeof route[field] !== "string" || route[field] === "")
        throw new Error(`${what}.${field} must be a non-empty string`);
      match[field] = route[field];
    }
    if (match.category !== undefined && !CATEGORIES.includes(match.category))
      throw new Error(`${what}.category is not a failure category`);
    if (Object.keys(match).length === 0)
      throw new Error(`${what} names no branch, workflow or category`);
    const who = recipients(route, what, broad);
    if (who.users.length + who.teams.length === 0) throw new Error(`${what} names no recipient`);
    return { match, ...who, webhook: route.webhook !== false };
  });
  const intervalMs = { ...REMINDER_MS };
  for (const [level, ms] of Object.entries(raw.reminders?.intervalMs ?? {})) {
    if (!Object.hasOwn(REMINDER_MS, level)) throw new Error(`unknown severity ${inert(level)}`);
    if (!Number.isInteger(ms) || ms < MINUTE)
      throw new Error("a reminder interval is at least a minute");
    intervalMs[level] = ms;
  }
  const max = raw.reminders?.max ?? DEFAULT_MAX_REMINDERS;
  if (!Number.isInteger(max) || max < 0) throw new Error("reminders.max must be a count");
  return {
    routes,
    fallback: recipients(raw.fallback ?? {}, "fallback", broad),
    codeowners: raw.codeowners === true,
    webhook: raw.webhook === true,
    mentions: { authors: raw.mentions?.authors === true, broad },
    reminders: { max, intervalMs },
  };
}

const WILD = /[*?]/;
const piece = (seg) =>
  [...seg]
    .map((ch) =>
      ch === "*" ? "[^/]*" : ch === "?" ? "[^/]" : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&"),
    )
    .join("");

// Follows GitHub: a name with a slash is anchored to the root, a trailing wildcard stays in its directory,
// and only a literal name owns what is beneath it.
function globToRegExp(pattern) {
  const dirOnly = pattern.endsWith("/");
  const segs = pattern.replace(/^\//, "").replace(/\/$/, "").split("/");
  const anchored = pattern.startsWith("/") || segs.length > 1;
  const last = segs.length - 1;
  const body = segs
    .map((seg, i) => {
      if (seg === "**") return i === last ? ".*" : "(?:[^/]+/)*";
      return piece(seg) + (i === last ? "" : "/");
    })
    .join("");
  let tail = "(?:/.*)?";
  if (dirOnly) tail = "/.*";
  else if (segs[last] === "**" || WILD.test(segs[last])) tail = "";
  return new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}${tail}$`);
}

/** CODEOWNERS rules in file order; an owner that is not a login or an org team (an e-mail) is dropped. */
export function parseCodeowners(text) {
  const rules = [];
  for (const line of String(text).split("\n")) {
    const [pattern, ...rest] = line
      .replace(/\s#.*$/, "")
      .trim()
      .split(/\s+/);
    if (!pattern || pattern.startsWith("#")) continue;
    const owners = rest
      .filter((o) => o.startsWith("@"))
      .map((o) => o.slice(1))
      .filter((o) => USER.test(o) || TEAM.test(o));
    rules.push({ matches: globToRegExp(pattern), owners });
  }
  return rules;
}

/** Owners of every file, or none: a file with no rule means the files are not reliably owned. */
export function codeownersFor(rules, files) {
  if (!Array.isArray(files) || files.length === 0) return [];
  const found = new Set();
  for (const file of files) {
    const rule = rules.findLast((r) => r.matches.test(file));
    if (!rule || rule.owners.length === 0) return [];
    for (const owner of rule.owners) found.add(owner);
  }
  return [...found];
}

const split = (owners) => ({
  users: owners.filter((o) => !o.includes("/")),
  teams: owners.filter((o) => o.includes("/")),
});

export function resolveRecipients(incident, context, config, codeowners = []) {
  let best;
  for (const route of config.routes) {
    const fields = Object.entries(route.match);
    const hit = fields.every(([field, want]) =>
      field === "category" ? context.category === want : incident[field] === want,
    );
    if (hit && (!best || fields.length > Object.keys(best.match).length)) best = route;
  }
  if (best) return { users: best.users, teams: best.teams, source: "route", webhook: best.webhook };
  const owned = config.codeowners ? codeownersFor(codeowners, context.files) : [];
  if (owned.length > 0) return { ...split(owned), source: "codeowners", webhook: true };
  const { users, teams } = config.fallback;
  if (users.length + teams.length > 0) return { users, teams, source: "fallback", webhook: true };
  return { users: [], teams: [], source: "none", webhook: true };
}

export function supportedAuthor(firstSha, attribution, config) {
  if (!config.mentions.authors) return { reason: "authors-not-enabled" };
  if (!attribution) return { reason: "no-attribution" };
  const { login, sha, origin } = attribution;
  if (origin !== "introduced") return { reason: "not-introduced" };
  if (sha !== firstSha) return { reason: "not-first-failing-commit" };
  if (typeof login !== "string" || !USER.test(login) || /bot$/i.test(login))
    return { reason: "not-a-person" };
  return { login };
}

const NAME_WITHHELD = "[name withheld]";
// A name is untrusted text that agents read on the incident issue, so one that carries an instruction is dropped.
const clean = (value) => {
  const read = sanitiseStepLog(String(value ?? ""));
  return "excluded" in read || read.withheld.instruction > 0 ? NAME_WITHHELD : inert(value);
};

// The history and its logs name an incident by hash: its id is built from branch and check names.
export const incidentRef = (incident) =>
  createHash("sha256").update(incident.id).digest("hex").slice(0, 16);
export const noticeKey = (incident, cycle, kind, seq = 0) =>
  `${incidentRef(incident)}|c${cycle}|${kind}${seq ? `#${seq}` : ""}`;
const mention = (who) => [...who.users, ...who.teams].map((n) => `@${n}`);

const CHANNELS = ["github", "webhook"];
const entriesOf = (history, key) =>
  CHANNELS.map((channel) => own(history.deliveries, `${key}|${channel}`)).filter(Boolean);
const exhausted = (entry) => entry.status === "failed" && entry.attempts >= MAX_ATTEMPTS;

// A notice is issued once one channel sent it or every attempt on it ran out, so a dead transport
// cannot hold back the next reminder.
function issuedAt(history, key) {
  const entries = entriesOf(history, key);
  const sent = entries.filter((e) => e.status === "sent");
  if (sent.length > 0) return Math.min(...sent.map((e) => e.at));
  if (entries.length > 0 && entries.every(exhausted)) return Math.min(...entries.map((e) => e.at));
  return undefined;
}

// A reopen keeps the old failures, so a cycle starts after the count its predecessor's recovery recorded.
function cycleFailures(incident, history) {
  for (let cycle = (incident.reopened ?? 0) - 1; cycle >= 0; cycle--) {
    const done = entriesOf(history, noticeKey(incident, cycle, "recovery")).find(
      (e) => e.status === "sent" && Number.isInteger(e.failures),
    );
    if (done) return incident.failures.slice(done.failures);
  }
  return incident.failures;
}

const duration = (ms) => {
  const minutes = Math.max(0, Math.round(ms / MINUTE));
  return minutes >= 120 ? `${Math.round(minutes / 60)} hours` : `${minutes} minutes`;
};

function recoveryFacts(incident, failures, context) {
  const sha = incident.resolution?.sha;
  return {
    duration: duration(incident.resolvedAt - (failures[0]?.at ?? incident.openedAt)),
    sha: typeof sha === "string" && HEX.test(sha) ? sha : undefined,
    cause: CAUSES.includes(context.cause) ? context.cause : "unknown",
    commits: (Array.isArray(context.commits) ? context.commits : [])
      .map(String)
      .filter((c) => HEX.test(c))
      .slice(0, 5),
  };
}

function summaryOf(kind, incident, failures, facts) {
  const where = `${clean(incident.check)} (${clean(incident.workflow)}) on ${clean(incident.branch)}`;
  if (kind === "recovery")
    return `Recovered: ${where} after ${facts.duration}. Cause: ${facts.cause}.${
      facts.sha ? ` Verified by a pass on ${facts.sha}.` : ""
    }${facts.commits.length ? ` Commits: ${facts.commits.join(", ")}.` : ""}`;
  const label = kind === "first" ? "Failing" : "Still failing";
  return `${label}: ${where}, severity ${clean(incident.severity)}, ${failures.length} failing commit(s).`;
}

/**
 * Plan the notices that are due now. Nothing is sent here.
 * @param {{ ledger: object, history: object, config: object, now: number, codeowners?: object[],
 *   context?: Record<string, { category?: string, files?: string[], attribution?: object, cause?: string, commits?: string[] }> }} input
 */
export function planNotices({ ledger, history, config, now, codeowners = [], context = {} }) {
  const notices = [];
  const skipped = [];
  const incidents = Object.values(ledger.incidents).sort((a, b) => a.openedAt - b.openedAt);
  for (const incident of incidents) {
    const ctx = own(context, incident.id) ?? {};
    const cycle = incident.reopened ?? 0;
    const ref = incidentRef(incident);
    const keyOf = (kind, seq = 0) => noticeKey(incident, cycle, kind, seq);
    const max = config.reminders.max;
    const due = [];
    const mark = skipped.length;
    const wait = (reason) => skipped.push({ id: ref, reason });

    if (incident.status === "resolved") {
      if (issuedAt(history, keyOf("first")) === undefined) wait("never-notified");
      else due.push({ kind: "recovery", seq: 0 });
    } else if (now < incident.notifyAt) wait("grace");
    else {
      const retrying = [{ kind: "first", seq: 0 }];
      for (let n = 1; n <= max; n++) retrying.push({ kind: "reminder", seq: n });
      for (const item of retrying)
        if (entriesOf(history, keyOf(item.kind, item.seq)).some((e) => e.status === "failed"))
          due.push(item);
      const firstAt = issuedAt(history, keyOf("first"));
      let next;
      if (firstAt === undefined) next = { kind: "first", seq: 0 };
      else {
        let sent = 0;
        let last = firstAt;
        for (let n = 1; n <= max; n++) {
          const at = issuedAt(history, keyOf("reminder", n));
          if (at === undefined) break;
          sent = n;
          last = at;
        }
        const interval = own(config.reminders.intervalMs, incident.severity) ?? REMINDER_MS.medium;
        if (sent >= max) wait("reminders-capped");
        else if (now < last + interval) wait("not-due");
        else next = { kind: "reminder", seq: sent + 1 };
      }
      if (next && !due.some((d) => d.kind === next.kind && d.seq === next.seq)) due.push(next);
    }

    const failures = cycleFailures(incident, history);
    const who = resolveRecipients(incident, ctx, config, codeowners);
    for (const { kind, seq } of due) {
      const key = keyOf(kind, seq);
      const author =
        kind === "first" ? supportedAuthor(failures[0]?.sha, ctx.attribution, config) : {};
      const facts = kind === "recovery" ? recoveryFacts(incident, failures, ctx) : undefined;
      const summary = summaryOf(kind, incident, failures, facts);
      const todo = (channel) => {
        const prior = own(history.deliveries, `${key}|${channel}`);
        if (!prior) return true;
        if (prior.status === "sent") return false;
        if (exhausted(prior)) {
          skipped.push({ id: ref, reason: "delivery-exhausted", channel });
          return false;
        }
        return now >= prior.at + RETRY_MS;
      };
      const channels = [];
      if (incident.issue === undefined)
        skipped.push({ id: ref, reason: "no-issue", channel: "github" });
      else if (todo("github")) {
        const mentions = [...mention(who), ...(author.login ? [`@${author.login}`] : [])];
        channels.push({
          channel: "github",
          key: `${key}|github`,
          issue: incident.issue,
          body: [
            `<!-- ci-recovery:notice ${clean(key)} -->`,
            summary,
            mentions.length
              ? `Notifying: ${mentions.join(" ")}`
              : "No owner is configured for this incident.",
            "Closing the issue or acknowledging this notice does not resolve the incident: it ends when the check passes on the branch's current tip.",
          ].join("\n\n"),
        });
      }
      if (config.webhook && who.webhook && todo("webhook"))
        channels.push({
          channel: "webhook",
          key: `${key}|webhook`,
          payload: {
            version: NOTIFY_VERSION,
            kind,
            incident: {
              ref,
              branch: clean(incident.branch),
              workflow: clean(incident.workflow),
              check: clean(incident.check),
              severity: clean(incident.severity),
              status: incident.status,
            },
            recipients: { users: who.users, teams: who.teams },
            summary,
          },
        });
      if (channels.length === 0) continue;
      notices.push({
        key,
        kind,
        incident: ref,
        severity: incident.severity,
        source: who.source,
        failures: incident.failures.length,
        ...(author.reason ? { authorSkipped: author.reason } : {}),
        ...(who.source === "none" ? { problem: "no-owner" } : {}),
        channels,
      });
    }
    if (skipped.length === mark && !notices.some((n) => n.incident === ref))
      wait("delivered-or-waiting");
  }
  return { notices, skipped };
}

// A transport error can quote the URL it called, so a URL is dropped before the text is cleaned.
export const deliveryError = (error) =>
  inert(String(error?.message ?? error).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, "(url)"));

/**
 * Hand each planned channel to its transport and record the outcome. The history keeps a cleaned reason,
 * never the body, the payload or the transport's own text.
 * @param {{ github?: { comment: (issue: number, body: string) => Promise<unknown> },
 *   webhook?: { send: (payload: object) => Promise<unknown> } }} transports
 */
export async function deliverNotices(notices, transports, history, now) {
  const deliveries = { ...history.deliveries };
  const results = [];
  for (const notice of notices) {
    for (const item of notice.channels) {
      const send =
        item.channel === "github"
          ? transports.github && (() => transports.github.comment(item.issue, item.body))
          : transports.webhook && (() => transports.webhook.send(item.payload));
      if (!send) {
        results.push({
          key: item.key,
          channel: item.channel,
          status: "skipped",
          reason: "no-transport",
        });
        continue;
      }
      const attempts = (own(deliveries, item.key)?.attempts ?? 0) + 1;
      const record = { at: now, attempts, channel: item.channel, failures: notice.failures };
      try {
        await send();
        deliveries[item.key] = { ...record, status: "sent" };
        results.push({ key: item.key, channel: item.channel, status: "sent" });
      } catch (error) {
        const reason = deliveryError(error);
        deliveries[item.key] = { ...record, status: "failed", error: reason };
        results.push({ key: item.key, channel: item.channel, status: "failed", error: reason });
      }
    }
  }
  return { history: { ...history, deliveries }, results };
}
