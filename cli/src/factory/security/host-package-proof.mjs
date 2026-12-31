// Whether the package check of one confidential audit on the Orchestrate engine
// proves which archive ran: from the Host run record, and for a delivered run
// from the note that the publisher's account wrote beside its receipt. It reads
// that note alone, writes nothing, and answers every doubt with null.
// See ADR 0075

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { problems } from "../../harness/custom/schema.mjs";
import { resultFits } from "../../host-check.mjs";
import { FILE_MODE, permissions, requestName } from "../../security/local-request.mjs";
import { MAX_JSON, parsed, readPlainFile } from "../run/confidential-record.mjs";

const NOTE_SCHEMA = JSON.parse(
  readFileSync(new URL("../../../local-publication-package.schema.json", import.meta.url), "utf8"),
);

/** The publisher's note on the request, when it says that the same archive passed. */
function isNoteOf(name, archive, { receipts, publisher }, look) {
  const at = join(receipts, `${name}.package`);
  const bytes = readPlainFile(at, MAX_JSON, (info) => {
    const seen = look(at, info);
    return seen.uid === publisher && permissions(seen) === FILE_MODE;
  });
  const note = bytes === null ? undefined : parsed(bytes);
  return (
    problems(NOTE_SCHEMA, note).length === 0 &&
    note.after === "passed" &&
    resultFits(note.result) &&
    note.result.archive.sha256 === archive
  );
}

/**
 * The archive that the package check proves for a run. It never throws.
 * @param {object} record  the Host run record, as its own reader gave it
 * @param {object | null} receipt  as the caller has read it, so that the note is read after it
 * @param {{ receipts: string, publisher: number }} host  the engine's checked settings
 * @param {(path: string, info: import("node:fs").Stats) => { uid: number, mode: number }} look
 * @returns {{ archive: { sha256: string } } | null}
 */
export function packageProof(record, receipt, host, look) {
  try {
    if (record.package?.after !== "passed") return null;
    const { sha256 } = record.package.result.archive;
    const isProven = receipt === null || isNoteOf(requestName(record.key), sha256, host, look);
    return isProven ? { archive: { sha256 } } : null;
  } catch {
    return null;
  }
}
