// Judges category and origin separately for each failed check. A matching signature on the base is
// a lead; only the same check failing the same way at the current base tip proves inheritance.
import { CATEGORIES } from "./contracts.mjs";

const FAILING = new Set(["failure", "timed_out", "startup_failure"]);
const NAME_CATEGORIES = [
  [/format|prettier/i, "format"],
  [/lint|eslint|ruff/i, "lint"],
  [/type|tsc|mypy/i, "type"],
  [/build|compile/i, "build"],
  [/contract/i, "contract"],
  [/test/i, "test"],
  [/doc/i, "documentation"],
];
const EXTERNAL = new Set(["infrastructure", "permissions"]);

export function categorise(failure) {
  if (CATEGORIES.includes(failure.category) && failure.category !== "unknown")
    return failure.category;
  if (failure.conclusion === "timed_out" || failure.conclusion === "startup_failure")
    return "infrastructure";
  const hit = NAME_CATEGORIES.find(([pattern]) => pattern.test(failure.check));
  return hit ? hit[1] : "unknown";
}

const verdict = (origin, ...observations) => ({ origin, observations });

function originAgainstBase(failure, base) {
  if (!base || base.status !== "available") return verdict("unknown", obs("base-unavailable"));
  const mine = (base.results ?? []).filter((r) => r.check === failure.check);
  const atTip = mine.filter((r) => r.sha === base.tip);
  const sameSignature = (r) =>
    failure.signature !== undefined &&
    r.signature !== undefined &&
    r.signature === failure.signature;

  if (atTip.length === 0) {
    const lead = mine.some((r) => FAILING.has(r.conclusion) && sameSignature(r));
    return verdict(
      "unknown",
      obs("base-tip-unchecked", base.tip),
      ...(lead ? [obs("origin-suspected", "inherited")] : []),
    );
  }
  const failed = atTip.filter((r) => FAILING.has(r.conclusion));
  if (failed.length === 0) {
    if (atTip.every((r) => r.conclusion === "success"))
      return verdict("introduced", obs("base-passes", base.tip));
    return verdict(
      "unknown",
      obs(
        "base-inconclusive",
        atTip.map((r) => r.conclusion),
      ),
    );
  }
  if (failed.some(sameSignature)) return verdict("inherited", obs("base-confirmed", base.tip));
  if (failed.some((r) => r.signature === undefined) || failure.signature === undefined)
    return verdict("unknown", obs("origin-suspected", "inherited"), obs("name-match-only"));
  return verdict("introduced", obs("coincidental-name", base.tip));
}

const obs = (kind, value = true) => ({ kind, value });

function routeFor(finding, base) {
  const { origin, category } = finding;
  if (origin === "inherited")
    return { destination: "incident-tracking", spendsAttempt: false, base: base.tip };
  if (origin === "introduced") return { destination: "pull-request", spendsAttempt: true };
  if (origin === "external") return { destination: "monitor", spendsAttempt: false };
  return { destination: "undetermined", spendsAttempt: false, category };
}

/**
 * @param {{ failures: {id: string, check: string, signature?: string, category?: string, conclusion?: string}[],
 *   base?: { status: "available" | "unavailable", tip?: string,
 *   results?: {sha: string, check: string, conclusion: string, signature?: string}[] } }} input
 */
export function classify({ failures, base }) {
  const findings = [];
  const routes = [];
  for (const failure of failures) {
    const category = categorise(failure);
    const { origin, observations } = EXTERNAL.has(category)
      ? verdict("external", obs("category-external", category))
      : originAgainstBase(failure, base);
    const finding = { id: failure.id, check: failure.check, category, origin };
    if (failure.signature !== undefined) finding.signature = failure.signature;
    finding.observations = observations;
    findings.push(finding);
    routes.push({ finding: finding.id, ...routeFor(finding, base) });
  }
  return { findings, routes };
}
