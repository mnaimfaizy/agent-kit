// The Outbox entry checker (spec #500, ADR 0039, ADR 0026's trusted step made
// continuous): a pure function from the Chief of Staff's Outbox entries and what the
// engine knows to the entries it will act on and the ones it refuses, each with a
// reason. Nothing here reads a file, runs git or touches GitHub: the engine hands in
// the changed paths of each bundle it has already read as git objects.
//
// Eight kinds, and no other: delegate, message, cancel, push, pr, reply, ruling, result.
// There is no kind that writes a label, an issue comment, a status or a merge: those
// belong to the Dispatcher and the gate. A refusal comes back in the next Snapshot and
// is never an Attempt. Contract suite: scripts/factory-outbox-check.test.mjs over
// scripts/fixtures/factory/outbox/.

import { isAttemptBranch } from "../build/attempt-branch.mjs";
import { checkAllowedPaths } from "../checks/allowed-paths.mjs";
import { STAGE_SHA } from "../checks/stage-check.mjs";
import { rulingProblems } from "./rulings.mjs";

export const OUTBOX_KINDS = Object.freeze([
  "delegate",
  "message",
  "cancel",
  "push",
  "pr",
  "reply",
  "ruling",
  "result",
]);
export const RESULTS = Object.freeze(["done", "questions", "failed"]);
export const OUTBOX_CAPS = Object.freeze({
  brief: 40_000,
  text: 8_000,
  title: 200,
  body: 20_000,
  question: 500,
  summary: 2_000,
});
export const MAX_DELEGATIONS = 8;
export const MAX_QUESTIONS = 12;

const DELEGATION_ID = /^d[1-9][0-9]{0,2}$/;
const FULL_SHA = STAGE_SHA;
const THREAD_ID = /^[A-Za-z0-9_=-]{1,128}$/;
const KEYS = {
  delegate: ["kind", "id", "brief"],
  message: ["kind", "to", "text"],
  cancel: ["kind", "id"],
  push: ["kind", "bundle", "base", "head", "branch"],
  pr: ["kind", "title", "body", "number"],
  reply: ["kind", "thread", "text"],
  ruling: ["kind", "id", "question", "options", "choice", "reason", "evidence"],
  result: ["kind", "result", "summary", "questions", "head", "regate"],
};

const nonEmpty = (v, cap) => typeof v === "string" && v.trim() !== "" && v.length <= cap;
const safeRelative = (p) =>
  typeof p === "string" &&
  p !== "" &&
  p.length <= 300 &&
  !p.startsWith("/") &&
  !/[\\\u0000-\u001f\u007f]/.test(p) &&
  p.split("/").every((s) => s !== "" && s !== "." && s !== "..");

/**
 * @typedef {object} OutboxContext what the engine knows when it reads the Outbox
 * @property {number} issue the task's issue
 * @property {string} repo `owner/name`
 * @property {string} branch the Attempt's branch, `factory/<issue>/attempt-<n>`: the only one a push may reach
 * @property {string} baseSha the commit the branch starts from
 * @property {string[]} allowedPaths the plan's Allowed paths
 * @property {{ number: number, head: string, ci: string | null, closes: boolean } | null} pull the task's pull request, once open: its head, its checks' rollup, and whether its body closes the issue
 * @property {string | null} [pushedHead] the tip the last accepted push left on the branch
 * @property {Array<{ id: string, state: "running" | "done" | "failed" | "cancelled" }>} delegations
 * @property {string[]} threads ids of the pull request's review threads
 * @property {string[]} rulings ids of the Rulings already made
 * @property {Record<string, string[] | null>} bundlePaths bundle path -> the paths its commits change (null: unreadable)
 * @property {boolean} [resulted] a `result` entry was already accepted
 */

/**
 * @param {unknown[]} entries the Outbox entries, in order
 * @param {OutboxContext} ctx
 * @returns {{ accepted: Array<{ index: number, entry: object }>, refused: Array<{ index: number, kind: string, reason: string }> }}
 */
export function checkOutbox(entries, ctx) {
  const accepted = [];
  const refused = [];
  const delegations = new Map(ctx.delegations.map((d) => [d.id, d.state]));
  const rulings = [...ctx.rulings];
  let resulted = Boolean(ctx.resulted);
  let pushedHead = ctx.pushedHead ?? null;
  let live = [...delegations.values()].filter((s) => s === "running").length;

  entries.forEach((raw, index) => {
    const kind = typeof raw?.kind === "string" ? raw.kind : "";
    const refuse = (reason) => refused.push({ index, kind: kind || "unknown", reason });
    if (raw === null || typeof raw !== "object" || Array.isArray(raw))
      return refuse("an entry is an object");
    if (!OUTBOX_KINDS.includes(kind)) {
      return refuse(
        `kind ${JSON.stringify(kind.slice(0, 40))} is not one of ${OUTBOX_KINDS.join(", ")}`,
      );
    }
    const stray = Object.keys(raw).filter((k) => !KEYS[kind].includes(k));
    if (stray.length) return refuse(`${kind} has no key ${JSON.stringify(stray[0].slice(0, 40))}`);
    if (resulted) return refuse("an entry after the result: the Stage has ended");

    switch (kind) {
      case "delegate": {
        if (!DELEGATION_ID.test(raw.id ?? "")) return refuse("a delegation id is d<n>");
        if (delegations.has(raw.id)) return refuse(`${raw.id} already exists`);
        if (!nonEmpty(raw.brief, OUTBOX_CAPS.brief))
          return refuse("the brief is empty or too long");
        if (live >= MAX_DELEGATIONS)
          return refuse(`at most ${MAX_DELEGATIONS} delegations run at once`);
        delegations.set(raw.id, "running");
        live += 1;
        break;
      }
      case "message": {
        if (delegations.get(raw.to) !== "running")
          return refuse(
            `${JSON.stringify(String(raw.to).slice(0, 20))} is not a running delegation`,
          );
        if (!nonEmpty(raw.text, OUTBOX_CAPS.text))
          return refuse("the message is empty or too long");
        break;
      }
      case "cancel": {
        if (delegations.get(raw.id) !== "running")
          return refuse(
            `${JSON.stringify(String(raw.id).slice(0, 20))} is not a running delegation`,
          );
        delegations.set(raw.id, "cancelled");
        live -= 1;
        break;
      }
      case "push": {
        if (!safeRelative(raw.bundle))
          return refuse("the bundle is a relative path inside the outbox");
        if (!FULL_SHA.test(raw.base ?? "")) return refuse("base is a full commit sha");
        if (raw.base !== ctx.baseSha)
          return refuse("base is not the commit this Attempt starts from");
        // The branch is the engine's: an entry may name it, never another.
        if (raw.branch !== undefined && raw.branch !== ctx.branch) {
          return refuse(`a push reaches ${ctx.branch} only`);
        }
        const paths = ctx.bundlePaths?.[raw.bundle];
        if (!Array.isArray(paths)) return refuse("the bundle could not be read as git objects");
        if (paths.length === 0) return refuse("the bundle changes no file");
        const verdict = checkAllowedPaths({ allowedPaths: ctx.allowedPaths, changedPaths: paths });
        if (!verdict.ok) {
          const shown = verdict.outside.slice(0, 5).join(", ");
          return refuse(
            `the push changes ${verdict.outside.length} path(s) outside the plan's Allowed paths: ${shown}`,
          );
        }
        pushedHead = raw.head;
        break;
      }
      case "pr": {
        if (pushedHead === null) return refuse("a pull request follows a push");
        if (raw.number !== undefined && raw.number !== (ctx.pull?.number ?? null)) {
          return refuse("a pull request entry reaches this task's own pull request only");
        }
        if (!nonEmpty(raw.title, OUTBOX_CAPS.title))
          return refuse("the title is empty or too long");
        if (typeof raw.body !== "string" || raw.body.length > OUTBOX_CAPS.body)
          return refuse("the body is not text or is too long");
        break;
      }
      case "reply": {
        if (!THREAD_ID.test(raw.thread ?? "") || !ctx.threads.includes(raw.thread)) {
          return refuse("a reply goes to a review thread of this pull request");
        }
        if (!nonEmpty(raw.text, OUTBOX_CAPS.text)) return refuse("the reply is empty or too long");
        break;
      }
      case "ruling": {
        const problems = rulingProblems(raw, { repo: ctx.repo, earlier: rulings });
        if (problems.length) return refuse(problems[0]);
        rulings.push(raw.id);
        break;
      }
      case "result": {
        if (!RESULTS.includes(raw.result)) return refuse(`result is one of ${RESULTS.join(", ")}`);
        if (raw.summary !== undefined && !nonEmpty(raw.summary, OUTBOX_CAPS.summary))
          return refuse("the summary is empty or too long");
        if (raw.result === "questions") {
          const q = raw.questions;
          if (!Array.isArray(q) || q.length === 0 || q.length > MAX_QUESTIONS) {
            return refuse(`a questions result holds one to ${MAX_QUESTIONS} questions`);
          }
          for (const item of q) {
            const ok =
              item &&
              typeof item === "object" &&
              nonEmpty(item.question, OUTBOX_CAPS.question) &&
              Array.isArray(item.options) &&
              item.options.length >= 2 &&
              item.options.length <= 6 &&
              item.options.every((o) => nonEmpty(o, 200)) &&
              nonEmpty(item.recommendation, 300) &&
              typeof item.evidence === "string" &&
              item.evidence.length <= 1000;
            if (!ok)
              return refuse(
                "each question has the question, two to six options, a recommendation and its evidence",
              );
          }
        } else if (raw.questions !== undefined) {
          return refuse("only a questions result carries questions");
        }
        if (raw.result === "done") {
          // A build ends only on a verified head: pushed, a pull request that closes the
          // issue, green CI on that head, and the re-gate passed. The engine reads the
          // pull request itself; the Chief of Staff's word is only the re-gate and the head.
          if (!FULL_SHA.test(raw.head ?? "")) return refuse("done names the head it verified");
          if (raw.regate !== "passed") return refuse("done needs the re-gate passed on that head");
          if (pushedHead === null) return refuse("done follows a push");
          if (raw.head !== pushedHead)
            return refuse("done names a head that is not the one pushed");
          if (!ctx.pull) return refuse("done follows an open pull request");
          if (ctx.pull.head !== raw.head)
            return refuse("the pull request's head is not the head done names");
          if (!ctx.pull.closes) return refuse(`the pull request does not close #${ctx.issue}`);
          if (ctx.pull.ci !== "SUCCESS") {
            return refuse(
              `done needs green CI on the head, and it is ${ctx.pull.ci ?? "not reported yet"}`,
            );
          }
        } else if (raw.head !== undefined || raw.regate !== undefined) {
          return refuse("only a done result names a head and the re-gate");
        }
        resulted = true;
        break;
      }
    }
    accepted.push({ index, entry: raw });
  });
  return { accepted, refused };
}

/** The resolve Stage's two kinds, with the keys of each, and the check's ending each needs. */
const RESOLVE_ENTRIES = {
  push: { keys: ["kind", "bundle", "base", "branch"], ending: "ok" },
  decision: { keys: ["kind"], ending: "question" },
};

/**
 * The resolve Stage's one Outbox entry: a `push` of the merge, or the `decision` of a resolver
 * that asks a person. `ending` is what resolve-check (build/resolve.mjs) made of the bundle and
 * the result, read as git objects: `ok` only for one merge commit of the base into the head,
 * inside the Allowed paths; `question` only for a result that is a Decision Request.
 * @param {unknown} entry
 * @param {{ issue: number, branch: string, head: string, ending?: string }} state the task, its
 *   pull request's branch and the head the Stage set out to resolve
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkResolveEntry(entry, { issue, branch, head, ending }) {
  const refuse = (reason) => ({ ok: false, reason });
  if (entry === null || typeof entry !== "object" || Array.isArray(entry))
    return refuse("an entry is an object");
  if (!Object.hasOwn(RESOLVE_ENTRIES, entry.kind))
    return refuse("a resolve entry is a push or decision");
  const shape = RESOLVE_ENTRIES[entry.kind];
  const stray = Object.keys(entry).find((k) => !shape.keys.includes(k));
  if (stray !== undefined)
    return refuse(`${entry.kind} has no key ${JSON.stringify(stray.slice(0, 40))}`);
  if (entry.kind === "push") {
    if (entry.branch !== branch || !isAttemptBranch(branch, issue))
      return refuse("a push reaches the task's attempt branch only");
    if (entry.base !== head) return refuse("base is not the head this Stage resolved");
    if (!safeRelative(entry.bundle))
      return refuse("the bundle is a relative path inside the outbox");
  }
  return ending === shape.ending ? { ok: true } : refuse("the resolution did not pass the checks");
}

/** The ci-repair Stage's three kinds, with the keys of each, and the check's ending each needs. */
const REPAIR_ENTRIES = {
  push: { keys: ["kind", "bundle", "base", "branch"], ending: "ok" },
  transient: { keys: ["kind"], ending: "transient" },
  giveup: { keys: ["kind"], ending: "failed" },
};

/**
 * The ci-repair Stage's one Outbox entry: a `push` of the commits, a `transient` classification
 * (nothing to push) or a `giveup` of an agent that cannot correct the failure. `ending` is what
 * ci-repair-check made of the bundle and the result, read as git objects.
 * @param {unknown} entry
 * @param {{ branch: string, head: string, ending?: string }} state the pull request's branch, the
 *   head the Stage set out to repair, and the check's ending
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkRepairEntry(entry, { branch, head, ending }) {
  const refuse = (reason) => ({ ok: false, reason });
  if (entry === null || typeof entry !== "object" || Array.isArray(entry))
    return refuse("an entry is an object");
  if (!Object.hasOwn(REPAIR_ENTRIES, entry.kind))
    return refuse("a repair entry is a push, a transient or a giveup");
  const shape = REPAIR_ENTRIES[entry.kind];
  const stray = Object.keys(entry).find((k) => !shape.keys.includes(k));
  if (stray !== undefined)
    return refuse(`${entry.kind} has no key ${JSON.stringify(stray.slice(0, 40))}`);
  if (entry.kind === "push") {
    if (entry.branch !== branch) return refuse("a push reaches the pull request's branch only");
    if (!FULL_SHA.test(head) || entry.base !== head)
      return refuse("base is not the head this Stage repaired");
    if (!safeRelative(entry.bundle))
      return refuse("the bundle is a relative path inside the outbox");
  }
  return ending === shape.ending ? { ok: true } : refuse("the repair did not pass the checks");
}
