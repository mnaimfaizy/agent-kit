// Evidence belongs to the head it was taken on. When the head moves (a push, a
// review fix) a record is outdated until it is taken again, and a tool that is
// missing is reported on the record, never swallowed. Pure: the new
// observation comes from the caller's `recapture`.
// Contract suite: scripts/evidence-render.static.test.mjs.

import { buildEvidenceRecord } from "./compare.mjs";
import { LOCAL_STORAGE } from "./record.mjs";

/** `current` when the record was taken on this head, else `outdated`. */
export const evidenceFreshness = (record, head) =>
  record.head.revision === head ? "current" : "outdated";

/**
 * Take every outdated record again on the new head.
 * `recapture(record)` answers `{ observation }`, `{ missingTool }` or `{ failed }`
 * (what `observeCli` answers), or throws.
 * A record that cannot be taken again keeps its old head, so it stays
 * outdated, and says why (`unavailable` for a missing tool, else `pending`).
 * A record that is taken again leaves its old storage: the new file has not
 * been uploaded.
 * @param {object} input
 * @param {object[]} input.records
 * @param {string} input.head
 * @param {(record: object) => object} input.recapture
 * @returns {{ records: object[], refreshed: string[], failed: {id: string, why: string}[] }}
 */
export function refreshEvidence({ records, head, recapture }) {
  const refreshed = [];
  const failed = [];
  const next = records.map((record) => {
    if (evidenceFreshness(record, head) === "current") return record;
    if (record.status === "inapplicable" && head !== record.base.revision)
      return { ...record, head: { revision: head } };
    let answer;
    try {
      answer = recapture(record);
    } catch {
      answer = { failed: "the capture stopped with an error" };
    }
    if (!answer || answer.observation === undefined) {
      const missing = typeof answer?.missingTool === "string" ? [answer.missingTool] : [];
      const why = missing.length
        ? `a tool is missing: ${missing[0]}`
        : (answer?.failed ?? "the capture gave no observation");
      failed.push({ id: record.id, why });
      return buildEvidenceRecord({
        id: record.id,
        kind: record.kind,
        base: { revision: record.base.revision },
        head: { revision: record.head.revision },
        missingTools: missing,
        reason: `could not be taken again on ${head.slice(0, 7)}: ${why}`,
        storage: record.storage,
      });
    }
    try {
      const taken = buildEvidenceRecord({
        id: record.id,
        kind: record.kind,
        base: record.base,
        head: { revision: head, observation: answer.observation },
        storage: LOCAL_STORAGE,
      });
      refreshed.push(record.id);
      return taken;
    } catch {
      failed.push({ id: record.id, why: "the capture is not an observation of this kind" });
      return record;
    }
  });
  return { records: next, refreshed, failed };
}
