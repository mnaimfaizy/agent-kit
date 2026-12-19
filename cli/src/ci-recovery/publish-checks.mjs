import { refusedBundlePath } from "../factory/checks/bundle-paths.mjs";
import { pathMatchesGlob } from "../factory/plan/risk.mjs";
import { assessChange } from "../pull-request/refresh-assess.mjs";
import { usage } from "./budget.mjs";
import { MANDATORY_PROTECTED_PATHS, authorise } from "./policy.mjs";
import { parsePatch } from "./verify.mjs";

const REGULAR_MODES = new Set(["100644", "100755"]);
const TIERS = ["low", "medium", "high"];
const WHOLE = (v) => Number.isSafeInteger(v) && v >= 0;

// Header lines git writes for anything other than a plain edit of a regular file. A body line
// always starts with a space, a plus, a minus or a backslash, so these never match content.
const NOT_A_PLAIN_EDIT =
  /^(?:old mode |new mode |new file mode |deleted file mode |similarity index |dissimilarity index |rename |copy |GIT binary patch|Binary files )/;
const LINK_OR_SUBMODULE = /^index [0-9a-f]+\.\.[0-9a-f]+ (?:120000|160000)$/;

/**
 * Why a stored patch may not be applied, or the facts about it. The patch is data: this reads
 * its headers and never runs any of it.
 * @returns {{ code: string } | { facts: { paths: string[], files: { path: string, added: number, removed: number }[], lines: number } }}
 */
export function patchFacts(patch) {
  if (typeof patch !== "string" || patch === "") return { code: "empty-patch" };
  if (patch.includes("\0")) return { code: "unreviewable-patch" };
  let inHunk = false;
  let sections = 0;
  for (const raw of patch.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      sections += 1;
      continue;
    }
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (inHunk) continue;
    if (NOT_A_PLAIN_EDIT.test(line)) return { code: "not-a-plain-edit" };
    if (LINK_OR_SUBMODULE.test(line) || line.startsWith("Subproject commit "))
      return { code: "not-a-plain-edit" };
  }
  const parsed = parsePatch(patch);
  if (sections === 0 || parsed.length !== sections) return { code: "unreadable-patch" };
  const files = [];
  for (const file of parsed) {
    if (file.binary || file.status !== "modified") return { code: "not-a-plain-edit" };
    const path = file.newPath;
    if (!path || path !== file.oldPath) return { code: "not-a-plain-edit" };
    if (path.startsWith("/") || path.split("/").some((part) => part === ".." || part === "."))
      return { code: "unsafe-path" };
    if (refusedBundlePath(path) !== null) return { code: "unsafe-path" };
    files.push({ path, added: file.added.length, removed: file.removed.length });
  }
  const paths = [...new Set(files.map((f) => f.path))];
  if (paths.length !== files.length) return { code: "unreadable-patch" };
  return {
    facts: { paths, files, lines: files.reduce((n, f) => n + f.added + f.removed, 0) },
  };
}

/**
 * Whether the tree built from the patch changes exactly what the patch says: the same paths,
 * the same line counts, regular files whose mode did not move.
 * @param {{ entries: { path: string, status: string, oldMode: string, newMode: string, added: number, removed: number }[] }} built
 */
export function treeRefusal(built, facts) {
  const { entries } = built;
  if (entries.length !== facts.files.length) return "tree-differs";
  const byPath = new Map(entries.map((e) => [e.path, e]));
  if (byPath.size !== entries.length) return "tree-differs";
  for (const file of facts.files) {
    const e = byPath.get(file.path);
    if (!e || e.status !== "M") return "tree-differs";
    if (e.oldMode !== e.newMode || !REGULAR_MODES.has(e.newMode)) return "tree-differs";
    if (e.added !== file.added || e.removed !== file.removed) return "tree-differs";
  }
  return null;
}

/** Whether the policy in force allows this change as a repair of the pull request. */
export function policyVerdict(resolved, { workflow, fork, facts }) {
  return authorise(resolved, {
    action: "repair-code",
    workflow,
    target: { kind: "pull-request", fork: fork === true },
    change: {
      paths: facts.paths,
      files: facts.files.length,
      lines: facts.lines,
      created: 0,
      deleted: 0,
    },
  });
}

/**
 * The budget a repair was reserved from still stands: the reservation exists, did not end in a
 * failure, and the day's recovery cap is not spent past.
 * @param {{ read: Function } | undefined} store
 */
export async function budgetRefusal({ store, id, cap }) {
  if (!store || typeof store.read !== "function" || typeof id !== "string" || id === "")
    return "budget-unreadable";
  if (!WHOLE(cap) || cap < 1) return "budget-unreadable";
  let ledger;
  try {
    ({ ledger } = await store.read());
  } catch {
    return "budget-unreadable";
  }
  const held = Object.hasOwn(ledger?.reservations ?? {}, id) ? ledger.reservations[id] : null;
  if (!held || held.operation !== "repair") return "budget-missing";
  if (held.state === "settled" && held.outcome !== "done") return "budget-missing";
  const { spent, reserved } = usage(ledger, held.day);
  return spent + reserved > cap ? "budget-exhausted" : null;
}

/**
 * The corrected diff may not raise the Risk tier the pull request already carries: a person
 * reviewed the tier, and a correction that lands in a higher class goes back to a person.
 * An unreadable rules file or path list counts as the highest tier.
 */
export function riskRefusal({ tier, rulesText, paths, lines }) {
  if (!TIERS.includes(tier)) return "risk-unreadable";
  if (!Array.isArray(paths)) return "risk-unreadable";
  const assessed = assessChange({
    proposed: tier,
    rulesText: typeof rulesText === "string" ? rulesText : null,
    paths,
    lines: WHOLE(lines) ? lines : null,
    reversibleLine: null,
  });
  return TIERS.indexOf(assessed.tier) > TIERS.indexOf(tier) ? "risk-floor" : null;
}

/**
 * Every commit between the base and the tip is judged, a later revert or not, unless `people`
 * (shas the caller got from the host's own records) says a person made it. A commit's author,
 * committer and message are text its writer chose, so they prove nothing about who wrote it.
 * @param {{ sha: string, merge: boolean, paths: string[] }[]} commits
 * @param {{ allowedPaths: string[], protectedPaths?: string[], people?: Set<string> }} scope
 */
export function rangeRefusal(commits, { allowedPaths, protectedPaths = [], people = new Set() }) {
  const protectedGlobs = [...MANDATORY_PROTECTED_PATHS, ...protectedPaths];
  for (const commit of commits) {
    if (people.has(commit.sha)) continue;
    if (commit.merge) return "unattributed-merge-commit";
    for (const path of commit.paths) {
      if (refusedBundlePath(path) !== null) return "range-protected";
      if (protectedGlobs.some((g) => pathMatchesGlob(g, path))) return "range-protected";
      if (!allowedPaths.some((g) => pathMatchesGlob(g, path))) return "range-out-of-scope";
    }
  }
  return null;
}
