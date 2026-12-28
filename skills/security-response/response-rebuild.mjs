// Rebuilding the board from a Reporting destination alone: table B for each
// finding, table C for each record and table D for a close. The skill runs it
// only through response-source.mjs, and it has met only a fake API. The rules
// are in docs/design/response-records.md.

import {
  KEBAB,
  RULE_VERSION,
  canonical,
  checkThroughC4,
  isObject,
  readSettings,
  sha256,
} from "./response-records.mjs";

export const key = (o) => `${o.delivery}:${o.finding}`;

/** The occurrence keys a board holds, or a TypeError that names no value. */
export function boardKeys(board) {
  if (board === null) return new Set();
  if (!isObject(board) || board.version !== 1 || !Array.isArray(board.rows)) {
    throw new TypeError("the board is not one the rebuild gave");
  }
  const keys = new Set();
  for (const row of board.rows) {
    if (!isObject(row) || !Array.isArray(row.occurrences)) {
      throw new TypeError("the board is not one the rebuild gave");
    }
    for (const o of row.occurrences) keys.add(key(o));
  }
  return keys;
}

/**
 * Table B for each finding of each report, reports in time order. `closedAt`
 * answers whether an applied close of a concept is at or before a time, so
 * rows B5 and B6 can be told apart; rows B1 to B4 do not depend on it.
 * @param {object[]} reports the reports table A gave
 * @param {Set<string>} onBoard the occurrence keys the board holds
 * @param {(concept: string, time: number) => boolean} [closedAt]
 * @returns {{ findings: object[], occurrences: object[] }}
 */
export function tableB(reports, onBoard, closedAt = () => false) {
  const findings = [];
  const occurrences = [];
  const rows = new Set();
  const taken = new Set();
  for (const report of reports) {
    const counts = new Map();
    for (const f of report.findings) counts.set(f.concept, (counts.get(f.concept) ?? 0) + 1);
    for (const f of report.findings) {
      const at = { issue: report.number, finding: f.finding };
      const occurrence = { delivery: report.delivery, finding: f.finding };
      const k = key(occurrence);
      if (!KEBAB.test(f.concept) || f.concept.length > 200) {
        findings.push({ ...at, result: "unmatched", rule: "B1", raised: true });
        continue;
      }
      if (counts.get(f.concept) > 1) {
        findings.push({ ...at, result: "ambiguous", rule: "B2", raised: true });
        continue;
      }
      if (taken.has(k)) {
        findings.push({ ...at, result: "replay", rule: "B3", raised: false });
        continue;
      }
      taken.add(k);
      let rule;
      if (!rows.has(f.concept)) rule = "B4";
      else rule = closedAt(f.concept, report.created) ? "B6" : "B5";
      rows.add(f.concept);
      const result = { B4: "untriaged", B5: "recurrence", B6: "recurrence-after-close" }[rule];
      // One the board holds is B3 here, but `read` keeps what this read gives,
      // so "Waiting on you" is the same with the board or without it.
      findings.push(
        onBoard.has(k)
          ? { ...at, result: "replay", rule: "B3", read: result, raised: rule === "B6" }
          : { ...at, result, rule, raised: rule === "B6" },
      );
      occurrences.push({
        concept: f.concept,
        ...occurrence,
        issue: report.number,
        time: report.created,
        rule,
      });
    }
  }
  return { findings, occurrences };
}

const RULES = {
  malformed: "C1",
  "not-approved-account": "C2",
  "not-yet-approved": "C3",
  edited: "C4",
  "out-of-scope": "C5",
  "missing-predecessor": "C6",
  stale: "C7",
  conflict: "C8",
  unverifiable: "C9",
  incomplete: "C10",
  applied: "C11",
};
const ANSWERS = ["yes", "no", "unavailable"];
const SOURCE_KEYS = ["onDefaultBranch", "tagContains", "descends", "pullRequest"];
const slot = (concept, kind) => `${concept}\u0000${kind}`;

function readSources(sources) {
  const bad = () => {
    throw new TypeError("the sources are not ones the rebuild takes");
  };
  if (!isObject(sources) || Object.keys(sources).length !== SOURCE_KEYS.length) bad();
  if (!SOURCE_KEYS.every((k) => Object.hasOwn(sources, k) && typeof sources[k] === "function")) {
    bad();
  }
  const asked = new Map();
  // Each question is asked once per rebuild, so a source that answers
  // differently on a second call cannot make two rows disagree.
  return (name, ...args) => {
    const k = JSON.stringify([name, ...args]);
    if (!asked.has(k)) {
      asked.set(
        k,
        (async () => {
          try {
            const answer = await sources[name](...args);
            return ANSWERS.includes(answer) ? answer : "unavailable";
          } catch {
            return "unavailable";
          }
        })(),
      );
    }
    return asked.get(k);
  };
}

// Table A results whose report the publisher wrote but which give no
// occurrence; each holds open the rows its concepts name.
const HOLDING = ["ambiguous-delivery", "unconfirmed"];

function readDestinationResult(destination) {
  const fitsResult =
    isObject(destination) &&
    destination.version === 1 &&
    Array.isArray(destination.issues) &&
    Array.isArray(destination.comments) &&
    destination.issues.every(isObject) &&
    destination.issues.every(
      (i) =>
        !HOLDING.includes(i.result) ||
        (Array.isArray(i.concepts) && i.concepts.every((c) => typeof c === "string")),
    ) &&
    destination.comments.every(isObject);
  if (!fitsResult) throw new TypeError("the destination is not one readDestination gave");
  return destination;
}

const byTimeThen = (key) => (a, b) =>
  a.created - b.created || (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);

/**
 * Table D for a `close` at its turn: `null` when its proof is complete, or
 * `unverifiable` or `incomplete`.
 */
async function tableD(close, ctx) {
  const { concept } = close.marker.scope;
  const named = new Set(close.marker.scope.occurrences.map(key));
  const earlier = ctx.occurrencesOf(concept).filter((o) => o.time < close.created);
  let incomplete = !earlier.every((o) => named.has(key(o)));
  const current = (kind) => ctx.current(concept, kind);
  const evidence = current("evidence");
  const outcome = evidence?.values.outcome;
  const realFinding = ["confirmed", "below-floor"].includes(outcome);
  const disposition = close.values.disposition;
  let unavailable = false;
  if (disposition === "rejected" || disposition === "duplicate") {
    if (outcome !== disposition) incomplete = true;
  } else if (disposition === "accepted-risk" || disposition === "fixed") {
    if (!current(disposition) || !realFinding) incomplete = true;
  } else {
    const fix = current("fix-commit")?.values.commit;
    const tag = current("release")?.values.tag;
    if (fix === undefined || tag === undefined) {
      incomplete = true;
    } else {
      const answers = [
        await ctx.ask("onDefaultBranch", fix),
        await ctx.ask("tagContains", tag, fix),
      ];
      const fresh = [];
      for (const report of ctx.freshCandidates(concept, close.created)) {
        fresh.push(await ctx.ask("descends", report.head, fix));
      }
      const freshAnswer = fresh.includes("yes")
        ? "yes"
        : fresh.includes("unavailable")
          ? "unavailable"
          : "no";
      answers.push(freshAnswer);
      if (answers.includes("unavailable")) unavailable = true;
      if (answers.includes("no")) incomplete = true;
    }
  }
  if (unavailable) return "unverifiable";
  return incomplete ? "incomplete" : null;
}

const ROW_KINDS = ["evidence", "severity", "accepted-risk", "fixed", "close"];

/**
 * The findings rows, each row's occurrences, records and results, and the
 * items for "Waiting on you", from the destination and the sources alone; with
 * `board` given, also every difference from it. Rows never depend on `board`.
 * @param {{ settings: object, destination: object, sources: object, board: object | null }} options
 */
export async function rebuild(options) {
  const {
    settings: given,
    destination: read,
    sources: srcs,
    board,
  } = isObject(options) ? options : {};
  const settings = readSettings(given);
  const destination = readDestinationResult(read);
  const ask = readSources(srcs);
  const onBoard = boardKeys(board);
  const reports = destination.issues
    .filter((i) => i.result === "report")
    .sort(byTimeThen("number"));
  const first = tableB(reports, onBoard);
  const byKey = new Map(first.occurrences.map((o) => [key(o), o]));
  const occurrencesOf = (concept) => first.occurrences.filter((o) => o.concept === concept);
  const raisedFindings = new Set(
    first.findings.filter((f) => f.rule === "B1" || f.rule === "B2").map((f) => f.issue),
  );

  // Rows C1 to C4, then one count for each id, at its earliest comment that passes them.
  const checked = destination.comments.map((comment) => ({
    comment,
    ...checkThroughC4(comment, settings),
    repeat: false,
  }));
  const idOf = (entry) => entry.record?.marker.id ?? "";
  const records = checked.sort(
    (a, b) =>
      a.comment.created - b.comment.created ||
      (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0) ||
      a.comment.id - b.comment.id,
  );
  const counted = new Set();
  for (const entry of records) {
    const { result, record } = entry;
    if (result === null) {
      if (counted.has(record.marker.id)) entry.repeat = true;
      counted.add(record.marker.id);
    }
  }
  const live = records.filter((r) => r.result === null && !r.repeat);

  // Row C5 does not depend on order, so it is taken for every record first.
  for (const r of live) {
    const { scope } = r.record.marker;
    const covered = scope.occurrences.map((o) => byKey.get(key(o)));
    if (
      scope.source !== settings.source ||
      covered.some((o) => o === undefined || o.concept !== scope.concept)
    ) {
      r.result = "out-of-scope";
      continue;
    }
    const earliest = [...covered].sort((a, b) => a.time - b.time || a.issue - b.issue)[0];
    if (r.comment.issue !== earliest.issue) r.result = "out-of-scope";
  }
  const passedC5 = new Map(
    live.filter((r) => r.result === null).map((r) => [r.record.marker.id, r]),
  );
  const sameSlot = (a, b) =>
    a.record.marker.scope.concept === b.record.marker.scope.concept &&
    a.record.marker.kind === b.record.marker.kind;
  for (const r of live.filter((x) => x.result === null)) {
    const { replaces } = r.record.marker;
    if (replaces !== null && !(passedC5.has(replaces) && sameSlot(passedC5.get(replaces), r))) {
      r.result = "missing-predecessor";
    }
  }
  const siblings = new Map();
  for (const r of live.filter((x) => x.result === null)) {
    const k = `${slot(r.record.marker.scope.concept, r.record.marker.kind)}\u0000${r.record.marker.replaces}`;
    siblings.set(k, [...(siblings.get(k) ?? []), r]);
  }

  const current = new Map();
  const ctx = {
    ask,
    occurrencesOf,
    current: (concept, kind) => current.get(slot(concept, kind)) ?? null,
    freshCandidates: (concept, time) => {
      // A clean run older than the last report of the finding says nothing
      // about the code that report came from, so it must be strictly newer.
      const reported = occurrencesOf(concept)
        .filter((o) => o.time < time)
        .reduce((latest, o) => Math.max(latest, o.time), -Infinity);
      return reports.filter(
        (rep) =>
          rep.created > reported &&
          rep.created < time &&
          rep.completion === "completed" &&
          !raisedFindings.has(rep.number) &&
          !first.occurrences.some((o) => o.issue === rep.number && o.concept === concept),
      );
    },
  };
  // A close names the latest close that passed C1 to C8, applied or not, so a
  // failed close can be replaced without deleting it; only an applied close
  // becomes current.
  const latestClose = new Map();
  for (const r of live) {
    if (r.result !== null) continue;
    const { marker } = r.record;
    const s = slot(marker.scope.concept, marker.kind);
    const named =
      marker.kind === "close"
        ? (latestClose.get(marker.scope.concept) ?? null)
        : (current.get(s)?.id ?? null);
    if (marker.replaces !== named) {
      r.result = "stale";
      continue;
    }
    const group = siblings.get(`${s}\u0000${marker.replaces}`);
    if (group.length > 1) {
      for (const g of group) g.result = "conflict";
      continue;
    }
    if (marker.kind === "close") {
      latestClose.set(marker.scope.concept, marker.id);
      const failed = await tableD({ ...r.record, created: r.comment.created }, ctx);
      if (failed !== null) {
        r.result = failed;
        continue;
      }
    }
    r.result = "applied";
    current.set(s, { ...r.record, created: r.comment.created, id: marker.id });
  }

  const appliedCloses = live.filter(
    (r) => r.result === "applied" && r.record.marker.kind === "close",
  );
  const closedAt = (concept, time) =>
    appliedCloses.some(
      (r) => r.record.marker.scope.concept === concept && r.comment.created <= time,
    );
  const second = tableB(reports, onBoard, closedAt);
  const holding = destination.issues.filter((i) => HOLDING.includes(i.result));
  const heldBy = (concept) =>
    holding.filter((i) => i.concepts.includes(concept)).map((i) => i.number);
  const rows = await rowsOf(second.occurrences, records, current, ask, heldBy);

  const waiting = [];
  for (const issue of destination.issues) {
    if (!["ignored", "report"].includes(issue.result)) {
      waiting.push({ item: "issue", issue: issue.number, result: issue.result });
    }
  }
  for (const f of second.findings.filter((x) => x.raised)) {
    waiting.push({
      item: "finding",
      issue: f.issue,
      finding: f.finding,
      result: f.read ?? f.result,
    });
  }
  // A failed close that a later close names has been taken over, and only
  // the later one is raised if it fails too.
  const takenOver = new Set(
    live
      .filter(
        (r) =>
          r.record.marker.kind === "close" &&
          ["applied", "unverifiable", "incomplete"].includes(r.result),
      )
      .map((r) => r.record.marker.replaces),
  );
  const raisedRecord = (x) =>
    !x.repeat &&
    x.result !== "applied" &&
    !(["unverifiable", "incomplete"].includes(x.result) && takenOver.has(x.record.marker.id));
  for (const r of records.filter(raisedRecord)) {
    waiting.push({
      item: "record",
      comment: r.comment.id,
      issue: r.comment.issue,
      result: r.result,
    });
  }
  for (const row of rows) {
    for (const number of row.held) {
      const { result } = holding.find((i) => i.number === number);
      waiting.push({ item: "row", concept: row.concept, issue: number, result });
    }
    // The board wins for a fork PR number once the fork is gone, so a `no`
    // for it is kept and not raised.
    for (const fact of row.facts.filter((f) => f.source === "no" && f.kind !== "fork-pr")) {
      waiting.push({
        item: "fact",
        concept: row.concept,
        record: fact.record,
        result: "source-disagrees",
      });
    }
  }
  const differences = board === null ? null : compare(board, rows, records, byKey, waiting);
  return {
    version: 1,
    matching: RULE_VERSION,
    rows,
    issues: destination.issues.map((i) => ({ number: i.number, result: i.result })),
    findings: second.findings,
    waiting,
    differences,
  };
}

const FACTS = {
  "fork-pr": (v) => ["pullRequest", v.ref],
  "fix-commit": (v) => ["onDefaultBranch", v.commit],
};

async function rowsOf(occurrences, records, current, ask, heldBy) {
  const concepts = [...new Set(occurrences.map((o) => o.concept))];
  const rows = [];
  for (const concept of concepts) {
    const own = occurrences.filter((o) => o.concept === concept);
    const mine = records.filter((r) => !r.repeat && r.record?.marker.scope.concept === concept);
    const cur = (kind) => current.get(slot(concept, kind)) ?? null;
    const facts = [];
    for (const r of mine.filter((x) => x.result === "applied")) {
      const { kind } = r.record.marker;
      // A replaced fact is history: only the current one is asked about, so
      // a corrected fix or a gone fork leaves nothing raised for good.
      const isCurrent = cur(kind)?.id === r.record.marker.id;
      let source = null;
      if (isCurrent && Object.hasOwn(FACTS, kind)) {
        source = await ask(...FACTS[kind](r.record.values));
      }
      if (isCurrent && kind === "release") {
        const fix = cur("fix-commit")?.values.commit;
        source =
          fix === undefined ? "unavailable" : await ask("tagContains", r.record.values.tag, fix);
      }
      if (["fork-pr", "fix-commit", "release", "cve-request"].includes(kind)) {
        facts.push({ kind, record: r.record.marker.id, values: r.record.values, source });
      }
    }
    const close = cur("close");
    const covered = (o) =>
      close !== null &&
      o.time < close.created &&
      close.marker.scope.occurrences.some((c) => key(c) === key(o));
    const decisions = Object.fromEntries(
      ROW_KINDS.map((kind) => [
        kind,
        cur(kind) && { record: cur(kind).id, values: cur(kind).values },
      ]),
    );
    const held = heldBy(concept);
    rows.push({
      concept,
      evidence: decisions.evidence?.values.outcome ?? "untriaged",
      decisions,
      facts,
      occurrences: own.map((o) => ({
        delivery: o.delivery,
        finding: o.finding,
        issue: o.issue,
        time: o.time,
        rule: o.rule,
        covered: covered(o),
      })),
      records: mine.map((r) => ({
        record: r.record.marker.id,
        kind: r.record.marker.kind,
        comment: r.comment.id,
        issue: r.comment.issue,
        time: r.comment.created,
        author: r.comment.author,
        result: r.result,
        rule: RULES[r.result],
      })),
      held,
      final: close !== null && own.every(covered) && held.length === 0,
    });
  }
  return rows;
}

const digest = (value) => sha256(canonical(value));

function compare(board, rows, records, byKey, waiting) {
  const differences = [];
  const now = new Map(rows.map((r) => [r.concept, r]));
  const shown = new Set(records.filter((r) => r.record).map((r) => r.record.marker.id));
  for (const before of board.rows) {
    const after = now.get(before.concept);
    if (after === undefined) {
      differences.push({ concept: before.concept, change: "missing" });
      waiting.push({ item: "row", concept: before.concept, result: "missing" });
    } else if (digest(before) !== digest(after)) {
      differences.push({ concept: before.concept, change: "changed" });
    }
    for (const o of before.occurrences) {
      if (!byKey.has(key(o)))
        waiting.push({ item: "occurrence", issue: o.issue, finding: o.finding, result: "missing" });
    }
    for (const r of Array.isArray(before.records) ? before.records : []) {
      if (!shown.has(r.record))
        waiting.push({ item: "record", comment: r.comment, issue: r.issue, result: "missing" });
    }
  }
  const known = new Set(board.rows.map((r) => r.concept));
  for (const row of rows)
    if (!known.has(row.concept)) differences.push({ concept: row.concept, change: "added" });
  return differences;
}
