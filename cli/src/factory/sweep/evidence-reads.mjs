// The shell's side of the security evidence: it picks the tasks that the first
// run of the sweep named, reads for at most five of them, and hands the answers
// to the second run. It only reads.
// See ADR 0035

import { createHash } from "node:crypto";

import { applyVoid } from "../labels/voided.mjs";
import { createEvidenceReads } from "../security/evidence.mjs";
import { resolvedNotes } from "./resolve-notes.mjs";
import {
  carriedHead,
  carriedQuestion,
  carrySources,
  evidenceQuestion,
  withSecurityComments,
} from "./security-evidence.mjs";
import { claimsOf } from "./sweep-core.mjs";

/** The most tasks one sweep reads for: one judgement takes ten requests or more. */
const EVIDENCE_TASKS_MAX = 5;

const UNREACHED = Object.freeze({ state: "wait", running: false, reached: false, overdue: false });

/** One line each, so that none carries a value of an answer or an error. */
const READ_LINES = Object.freeze({
  comments: "not all comments of this issue could be read: no security Stage starts",
  writers:
    "who has write access could not be read, so a security Claim of the other engine cannot be judged: no security Stage starts",
  repository: "the repository could not be read: the security evidence waits",
  evidence: "the security evidence could not be judged: the task waits",
  gate: "the merge gate's comment could not be read: no security Stage starts",
  comparison: "the carried head could not be compared: the task waits",
  edited:
    "a comment of the engine's on the pull request, which may be the merge gate's, was edited by someone else: no security Stage starts. Delete that comment, or restart the task, to go on",
});

const evidenceName = (login) =>
  String(login ?? "")
    .replace(/\[bot\]$/, "")
    .toLowerCase();

/** One question for each task, out of the actions that asked. */
function tasksOf(asks) {
  const tasks = new Map();
  for (const ask of asks) {
    const known = tasks.get(ask.issue);
    if (!known) {
      tasks.set(ask.issue, { ...ask });
      continue;
    }
    known.claim ??= ask.claim;
    known.look ||= ask.look;
    known.older ||= ask.older;
    known.authors = [...new Set([...known.authors, ...ask.authors])];
  }
  return [...tasks.values()];
}

/**
 * `host` for one sweep, its settings read at the first call alone: reading them hashes a
 * program. A refusal is kept as well.
 */
function readingSettingsOnce(host) {
  let first;
  return {
    read: host.read,
    recorded: host.recorded,
    running: host.running,
    stateDir: host.stateDir,
    get settings() {
      if (!first) {
        try {
          first = { settings: host.settings };
        } catch (error) {
          first = { error };
        }
      }
      if (first.error) throw first.error;
      return first.settings;
    },
  };
}

/** The order of one sweep: it changes with the start time, so each task gets its turn. */
const turnOf = (now, issue) =>
  createHash("sha256")
    .update(`${new Date(now).toISOString()}#${issue}`)
    .digest("hex");

/**
 * The evidence reads of one sweep.
 * @param {{ policy: string, gh: Function, wait: (tried: number) => void, slug: string,
 *   tracker: object, engine: { name: string, identity: string },
 *   evidence: typeof import("../security/evidence.mjs").securityEvidence,
 *   host?: { read: Function, recorded: (claim: string) => boolean,
 *     running: (claim: string) => boolean, stateDir: string, settings: object },
 *   log: (line: string) => void }} deps
 *   `policy` is the reporting policy as the sweep read it, and `host` the Orchestrate engine's alone.
 */
export function evidenceReadsOf({ policy, gh, wait, slug, tracker, engine, evidence, host, log }) {
  const isEngine = (login) => evidenceName(login) === evidenceName(engine.identity);
  const recordedOf = (claims) =>
    host
      ? claims.filter((c) => c.stage === "security" && host.recorded(c.claim)).map((c) => c.claim)
      : [];

  return {
    /** What the first run is given: the policy and the Claims that have a Host run record. */
    capability: (read) => ({
      policy,
      records: (read.issues ?? []).flatMap((issue) => recordedOf(claimsOf(issue, engine))),
    }),

    /**
     * What the second run is given: the first run's capability with the answers,
     * by issue. A task that has none was not reached.
     */
    answered(capability, { asks, read, now }) {
      const records = new Set(capability.records);
      const reads = createEvidenceReads({ gh, wait }, slug);
      const commentsOf = new Map((read.issues ?? []).map((i) => [i.number, i.comments]));
      /** By login: whether it may write, or null when that could not be read. */
      const mayWrite = new Map();
      const writersAmong = (logins) => {
        const unasked = logins.filter((login) => !mayWrite.has(evidenceName(login)));
        // Each login by itself, so that one that fails spoils no other.
        for (const login of unasked) {
          const name = evidenceName(login);
          if (mayWrite.has(name)) continue;
          try {
            mayWrite.set(name, tracker.readWriters([login]).map(evidenceName).includes(name));
          } catch {
            // Kept as not read, so the same login is not asked about again.
            mayWrite.set(name, null);
          }
        }
        if (logins.some((login) => mayWrite.get(evidenceName(login)) === null)) {
          throw new Error("write access could not be read");
        }
        return logins.filter((login) => mayWrite.get(evidenceName(login)));
      };
      const once = host && readingSettingsOnce(host);
      let known;
      const repository = () => {
        if (known === undefined) {
          try {
            const found = tracker.repository();
            known = found.id && found.defaultBranch ? found : null;
          } catch {
            known = null;
          }
          if (known === null) log(`notice: ${READ_LINES.repository}`);
        }
        return known;
      };

      const judge = (issue, claim, carry = null) => {
        const found = repository();
        if (!found) return UNREACHED;
        try {
          return evidence(
            { gh, wait, reads, now, log, ...(once ? { host: once } : {}) },
            {
              repository: slug,
              source: found.id,
              branch: found.defaultBranch,
              issue,
              claim: claim.value,
              body: claim.body,
              head: claim.head,
              status: claim.status,
              policy: { state: policy },
              carry,
            },
          );
        } catch {
          log(`notice #${issue}: ${READ_LINES.evidence}`);
          return UNREACHED;
        }
      };

      /** Whether the function answers from what is at hand: the body, or a run that never was. */
      const needsNoRead = ({ claim, local, value }) =>
        local ||
        Boolean(
          host && value.engine === "orchestrate" && !host.recorded(claim) && !host.running(claim),
        );

      const voidedOf = (comments) => applyVoid({ comments }, isEngine).comments;
      /** The Claims the task's head could be carried from: none unless a start is looked at. */
      const sourcesOf = ({ issue, task, look }, raw = commentsOf.get(issue)) => {
        if (!look || task.state !== "checking" || task.policy !== "confidential") return [];
        const comments = voidedOf(raw ?? []);
        return carrySources({ task, comments, claims: claimsOf({ comments }, engine), isEngine });
      };

      /**
       * For a carried head the answer holds the Claim of the head it came from, judged with a
       * new reading of the gate's comment and the comparison.
       */
      const readCarried = (answer, { issue, task }, comments, sources) => {
        let from;
        try {
          const onPull = tracker.readIssueComments(task.pull, "pullRequest");
          from = carriedHead(onPull, isEngine, task.head);
        } catch (error) {
          log(`notice #${issue}: ${error?.edited ? READ_LINES.edited : READ_LINES.gate}`);
          answer.failed = true;
          return;
        }
        const source = sources.findLast((s) => s.on === from);
        if (!source) return;
        answer.carried = answer.claim = source.value.claim;
        let carry;
        try {
          const since = tracker.readCompare(from, task.head);
          const { files } = tracker.readPull(task.pull);
          carry = {
            to: task.head,
            recorded: from,
            carried: null,
            delivered: null,
            descends: since.aheadBy >= 1 && since.behindBy === 0,
            overlap: since.files.some((f) => files.includes(f)),
            resolved: resolvedNotes(comments, isEngine).some((r) => r.head === task.head),
          };
        } catch {
          log(`notice #${issue}: ${READ_LINES.comparison}`);
          answer.evidence = UNREACHED;
          return;
        }
        answer.evidence = judge(issue, carriedQuestion({ task, source, isEngine }), carry);
      };

      const answerFor = (ask) => {
        const { issue, task, claim, look, older, authors } = ask;
        const answer = { looked: look };
        let named = claim;
        let asked = authors;
        let comments = commentsOf.get(issue);
        if (older) {
          try {
            answer.comments = tracker.readIssueComments(issue);
          } catch {
            log(`notice #${issue}: ${READ_LINES.comments}`);
            return { ...answer, failed: true };
          }
          const raw = withSecurityComments(
            commentsOf.get(issue),
            answer.comments,
            isEngine,
          ).comments;
          const merged = voidedOf(raw);
          comments = raw;
          const claims = claimsOf({ comments: merged }, engine);
          for (const one of recordedOf(claims)) records.add(one);
          const again = evidenceQuestion({
            task: { ...task, records: [...records] },
            comments: merged,
            rawComments: raw,
            claims,
            isEngine,
          });
          named = again?.claim ?? named;
          asked = [...new Set([...asked, ...(again?.authors ?? [])])];
        }
        if (asked.length) {
          try {
            answer.writers = writersAmong(asked);
          } catch {
            log(`notice #${issue}: ${READ_LINES.writers}`);
            answer.writers = null;
          }
        }
        if (named) {
          answer.claim = named.claim;
          answer.evidence = judge(issue, named);
        }
        const sources = sourcesOf(ask, comments);
        if (sources.length) readCarried(answer, ask, voidedOf(comments), sources);
        return answer;
      };

      const answers = {};
      let used = 0;
      const tasks = tasksOf(asks).sort((a, b) =>
        turnOf(now, a.issue).localeCompare(turnOf(now, b.issue)),
      );
      for (const task of tasks) {
        const takesRead =
          task.older ||
          Boolean(task.claim && !needsNoRead(task.claim)) ||
          sourcesOf(task).length > 0;
        if (takesRead && used === EVIDENCE_TASKS_MAX) continue;
        if (takesRead) used += 1;
        answers[task.issue] = answerFor(task);
      }
      return { ...capability, records: [...records], answers };
    },
  };
}
