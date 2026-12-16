// The risk rules (spec #500, Contracts): `{ id, tier, when: paths | size | label }`,
// read from the base branch alone. The Risk tier of a plan is the higher of the
// planner's proposal and what the rules give for its Allowed paths, size and the
// issue's labels, and the rules that raised it are named in `risk_raised_by`, so
// a planner cannot talk a risky change down. A missing or unreadable file makes
// every plan `high`. Pure: the trusted step reads the file and hands its text in.
// Contract suite: scripts/factory-risk-rules.static.test.mjs.

const TIER_ORDER = Object.freeze(["low", "medium", "high"]);
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const WHEN_KEYS = Object.freeze(["paths", "size", "label"]);
const SIZE_NAMES = Object.freeze(["s", "m", "l"]);

/** The ids the trusted step records when the file cannot give any rule. */
export const RULES_MISSING = "risk-rules-missing";
export const RULES_UNREADABLE = "risk-rules-unreadable";

const rankOf = (tier) => TIER_ORDER.indexOf(tier);
const isListOf = (v) =>
  Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string" && s.trim() !== "");

/**
 * The rules in a file's text.
 * @param {string | null | undefined} text null or undefined when the file is missing
 * @returns {{ status: "ok", rules: Array<{ id: string, tier: string, when: object }> } | { status: "missing" | "unreadable" }}
 */
export function parseRiskRules(text) {
  if (text === null || text === undefined) return { status: "missing" };
  let data;
  try {
    data = JSON.parse(String(text));
  } catch {
    return { status: "unreadable" };
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return { status: "unreadable" };
  }
  if (Object.keys(data).some((k) => k !== "rules") || !Array.isArray(data.rules)) {
    return { status: "unreadable" };
  }
  const ids = new Set();
  const rules = [];
  for (const rule of data.rules) {
    if (rule === null || typeof rule !== "object" || Array.isArray(rule)) {
      return { status: "unreadable" };
    }
    if (Object.keys(rule).some((k) => !["id", "tier", "when"].includes(k))) {
      return { status: "unreadable" };
    }
    const { id, tier, when } = rule;
    if (typeof id !== "string" || !ID.test(id) || ids.has(id) || rankOf(tier) === -1) {
      return { status: "unreadable" };
    }
    if (when === null || typeof when !== "object" || Array.isArray(when)) {
      return { status: "unreadable" };
    }
    const keys = Object.keys(when);
    if (keys.length !== 1 || !WHEN_KEYS.includes(keys[0]) || !isListOf(when[keys[0]])) {
      return { status: "unreadable" };
    }
    if (keys[0] === "size" && !when.size.every((s) => SIZE_NAMES.includes(s))) {
      return { status: "unreadable" };
    }
    ids.add(id);
    rules.push({ id, tier, when });
  }
  return { status: "ok", rules };
}

const hasWildcard = (segment) => /[*?]/.test(segment);

/** One path segment's glob (`*` and `?` never cross a `/`). */
function segmentPattern(segment) {
  const source = segment
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*+/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${source}$`);
}

/** Whether the glob segments `g` match the path segments `p`, `**` crossing folders. */
function matches(g, p) {
  if (g.length === 0) return p.length === 0;
  if (g[0] === "**") return matches(g.slice(1), p) || (p.length > 0 && matches(g, p.slice(1)));
  return p.length > 0 && segmentPattern(g[0]).test(p[0]) && matches(g.slice(1), p.slice(1));
}

/** Whether the glob matches the whole path: `*` and `?` stay in one segment, `**` crosses folders. */
export const pathMatchesGlob = (glob, path) => matches(segments(glob), segments(path));

const segments = (glob) =>
  String(glob)
    .replace(/^\.\//, "")
    .split("/")
    .filter((s) => s !== "");

/** The leading segments of a glob that hold no wildcard. */
function staticPrefix(segs) {
  const at = segs.findIndex(hasWildcard);
  return at === -1 ? segs : segs.slice(0, at);
}

/**
 * Whether an Allowed path and a rule's glob name the same files: the rule's
 * glob matches the Allowed path as written, or the Allowed path ends in `**`
 * and the rule's folder lies at or under it (`.github/**` covers
 * `.github/agent-factory/**`). An Allowed path with no trailing `**` may be a
 * folder, so it also counts as that folder's `**`. A rule reads the Allowed
 * path as written: a broad `src/**` does not fire a rule for `**` + `/auth/`
 * + `**`. The gate later measures the real diff.
 */
export function pathsOverlap(allowed, ruleGlob) {
  const a = segments(allowed);
  const g = segments(ruleGlob);
  const covers = (asked) => {
    if (asked.at(-1) !== "**") return false;
    const base = staticPrefix(asked);
    const rule = staticPrefix(g);
    return base.every((seg, i) => rule[i] === seg);
  };
  return matches(g, a) || covers(a) || (a.at(-1) !== "**" && covers([...a, "**"]));
}

/**
 * The rules that fire for a plan.
 * @returns {Array<{ id: string, tier: string }>}
 */
export function firedRules(rules, { allowedPaths = [], size, labels = [] }) {
  return rules.filter((rule) => {
    const { paths, size: sizes, label } = rule.when;
    if (paths) return allowedPaths.some((p) => paths.some((g) => pathsOverlap(p, g)));
    if (sizes) return sizes.includes(size);
    return labels.some((l) => label.includes(l));
  });
}

/**
 * The plan's Risk tier: the higher of the planner's and the rules'.
 * `raisedBy` names the rules whose tier is above the planner's, or, when the
 * file cannot give any rule, the one id that says so (and the tier is `high`).
 * @param {{ planner: string, parsed: ReturnType<typeof parseRiskRules>, allowedPaths: string[], size: string, labels?: string[] }} input
 * @returns {{ risk: string, raisedBy: string[] }}
 */
export function riskTier({ planner, parsed, allowedPaths, size, labels = [] }) {
  if (parsed.status !== "ok") {
    const id = parsed.status === "missing" ? RULES_MISSING : RULES_UNREADABLE;
    return planner === "high" ? { risk: "high", raisedBy: [] } : { risk: "high", raisedBy: [id] };
  }
  const fired = firedRules(parsed.rules, { allowedPaths, size, labels });
  const raising = fired.filter((r) => rankOf(r.tier) > rankOf(planner));
  const top = raising.reduce((best, r) => (rankOf(r.tier) > rankOf(best) ? r.tier : best), planner);
  return { risk: top, raisedBy: raising.map((r) => r.id) };
}
