import { VERSION_PATTERN, VERSION_TOKEN } from "../sweep/marker-version.mjs";

/** The categories a repair agent may name, as the Launcher's result check lists them. */
export const REPAIR_CATEGORIES = Object.freeze([
  "test",
  "lint",
  "build",
  "types",
  "infrastructure",
  "other",
]);

const REPAIR_NOTE_NONCE = "[A-Za-z0-9._:+-]+";
const REPAIR_SHA = "[0-9a-f]{40}";
const REPAIR_PRIVATE_CHARS = /[\u0000-\u001f\u007f]/g;

const REPAIR_CLASSIFICATION = new RegExp(
  `^<!-- factory:ci-classification${VERSION_PATTERN} repair=(${REPAIR_NOTE_NONCE}) head=(${REPAIR_SHA}) category=([a-z]+) transient=(true|false) -->`,
);
const REPAIR_INTENT = new RegExp(
  `^<!-- factory:ci-repaired${VERSION_PATTERN} repair=(${REPAIR_NOTE_NONCE}) from=(${REPAIR_SHA}) head=(${REPAIR_SHA}) pull=([1-9][0-9]*) -->`,
);

const repairPlain = (key, value, pattern) => {
  if (!new RegExp(`^${pattern}$`).test(String(value))) throw new Error(`${key} is not plain`);
};

/**
 * How the repair Stage classified a failure, written before anything is pushed. Only these
 * fields leave the agent's result: its summary is never copied into a note.
 */
export function renderClassification({ repair, head, category, transient }) {
  repairPlain("repair", repair, REPAIR_NOTE_NONCE);
  repairPlain("head", head, REPAIR_SHA);
  if (!REPAIR_CATEGORIES.includes(category)) throw new Error("category is not one of the list");
  return [
    `<!-- factory:ci-classification${VERSION_TOKEN} repair=${repair} head=${head} category=${category} transient=${transient === true} -->`,
    `CI repair: the failure on \`${head.slice(0, 7)}\` is classified as ${category}${transient === true ? ", transient: no code change is made" : ""}.`,
  ].join("\n");
}

/** The classification a comment opens with, or null. */
export function parseClassification(body) {
  const match = REPAIR_CLASSIFICATION.exec(String(body ?? ""));
  return match
    ? { repair: match[1], head: match[2], category: match[3], transient: match[4] === "true" }
    : null;
}

/**
 * The intent note written before the repair's push: a rerun of the same Stage reads it and
 * never pushes again, as a crash between the push and the Claim's release leaves its result
 * unknown.
 */
export function renderRepairIntent({ repair, from, head, pull }) {
  repairPlain("repair", repair, REPAIR_NOTE_NONCE);
  repairPlain("from", from, REPAIR_SHA);
  repairPlain("head", head, REPAIR_SHA);
  repairPlain("pull", pull, "[1-9][0-9]*");
  return [
    `<!-- factory:ci-repaired${VERSION_TOKEN} repair=${repair} from=${from} head=${head} pull=${pull} -->`,
    `CI repair: pushing \`${head.slice(0, 7)}\` to pull request #${pull}, replacing \`${from.slice(0, 7)}\`. Checks run again on it.`,
  ].join("\n");
}

/** The intent a comment opens with, or null. */
export function parseRepairIntent(body) {
  const match = REPAIR_INTENT.exec(String(body ?? ""));
  return match
    ? { repair: match[1], from: match[2], head: match[3], pull: Number(match[4]) }
    : null;
}

const REPAIR_FAILED_MARKER = new RegExp(
  `^<!-- factory:ci-repair-failed${VERSION_PATTERN} claim=(${REPAIR_NOTE_NONCE}) -->`,
);

/** The note of a repair run that pushed nothing, in the kit's own words. */
export function renderRepairFailure({ claim, attempt, reasons }) {
  repairPlain("claim", claim, REPAIR_NOTE_NONCE);
  const lines = reasons.map(
    (r) => `- ${String(r).replace(REPAIR_PRIVATE_CHARS, " ").slice(0, 300)}`,
  );
  return [
    `<!-- factory:ci-repair-failed${VERSION_TOKEN} claim=${claim} -->`,
    `CI repair (Attempt ${attempt}) pushed nothing:`,
    ...lines,
  ].join("\n");
}

/** The repair Claim a failure note names, or null. */
export function parseRepairFailure(body) {
  return REPAIR_FAILED_MARKER.exec(String(body ?? ""))?.[1] ?? null;
}

/** What a person is told when the repair's push may or may not have landed. */
export function renderUnknownPush({ claim, pull, branch, from, head }) {
  repairPlain("claim", claim, REPAIR_NOTE_NONCE);
  return [
    `<!-- factory:ci-repair-failed${VERSION_TOKEN} claim=${claim} -->`,
    `CI repair could not tell whether its push reached pull request #${pull}. Check whether \`${branch}\` is at \`${head.slice(0, 7)}\` (the repair landed) or still at \`${from.slice(0, 7)}\` (it did not), and whether anyone pushed since. This run stops here and pushes nothing more.`,
  ].join("\n");
}
