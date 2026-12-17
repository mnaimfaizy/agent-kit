// Pure: callers hand the rules text, the changed paths and the findings in, so
// the same inputs always give the same answer. Contract suite:
// scripts/plan-risk-assessment.static.test.mjs.

import { guardedTouched } from "../factory/gate/guarded.mjs";
import {
  firedRules,
  parseRiskRules,
  RULES_MISSING,
  RULES_UNREADABLE,
} from "../factory/plan/risk.mjs";

export const TIERS = Object.freeze(["low", "medium", "high"]);

/** What a reviewer reassesses on a diff. */
export const FAILURE_KINDS = Object.freeze([
  "behaviour",
  "compatibility",
  "security",
  "data",
  "operations",
  "reach",
  "recovery",
  "test-gap",
]);

const rank = (tier) => TIERS.indexOf(tier);
const higher = (a, b) => (rank(b) > rank(a) ? b : a);
const oneLine = (text) => String(text).replace(/\s+/g, " ").trim();
const isText = (v) => typeof v === "string" && v.trim() !== "";
const login = (v) =>
  String(v ?? "")
    .trim()
    .toLowerCase();

/** The floor: the highest tier the repository's own rules give the real paths. */
function floorOf({ rulesText, paths, size, labels }) {
  const sources = [];
  const parsed = parseRiskRules(rulesText);
  if (parsed.status !== "ok") {
    const id = parsed.status === "missing" ? RULES_MISSING : RULES_UNREADABLE;
    sources.push({ by: id, tier: "high", reason: `the risk rules file is ${parsed.status}` });
  } else if (Array.isArray(paths)) {
    for (const rule of firedRules(parsed.rules, { allowedPaths: paths, size, labels })) {
      sources.push({
        by: rule.id,
        tier: rule.tier,
        reason: `rule ${rule.id} matches the changed paths`,
      });
    }
  }
  if (!Array.isArray(paths)) {
    sources.push({
      by: "diff-unreadable",
      tier: "high",
      reason: "the changed paths could not be read",
    });
  } else if (guardedTouched(paths).length) {
    sources.push({ by: "guarded-path", tier: "high", reason: "the diff touches a Guarded path" });
  }
  const tier = sources.reduce((top, s) => higher(top, s.tier), "low");
  return { tier, sources };
}

/** The failure modes, checked for shape: a malformed one is a `high` finding, never ignored. */
function modesOf(failureModes) {
  const modes = [];
  const problems = [];
  for (const mode of failureModes ?? []) {
    const ok =
      mode !== null &&
      typeof mode === "object" &&
      FAILURE_KINDS.includes(mode.kind) &&
      TIERS.includes(mode.tier) &&
      isText(mode.reason) &&
      (mode.mitigation === undefined || isText(mode.mitigation));
    if (!ok) {
      problems.push("a failure mode is malformed: it needs a known kind, a tier and a reason");
      continue;
    }
    modes.push({
      kind: mode.kind,
      tier: mode.tier,
      reason: oneLine(mode.reason),
      ...(mode.mitigation ? { mitigation: oneLine(mode.mitigation) } : {}),
    });
  }
  return { modes, problems };
}

/**
 * @typedef {{ kind: string, tier: string, reason: string, mitigation?: string }} FailureMode
 * @param {{
 *   proposed: string,
 *   rulesText: string | null | undefined,
 *   paths: string[] | null,
 *   size?: string,
 *   labels?: string[],
 *   failureModes?: FailureMode[],
 *   persistence?: { persistent: boolean, what?: string },
 *   recovery?: { reversible: "yes" | "no" | "unknown", reason?: string, steps?: string },
 *   irreversibleHits?: string[],
 *   correction?: { by: string, reason?: string, tier?: string, recovery?: { reversible: "yes" | "no", reason?: string } },
 *   maintainers?: string[],
 * }} input paths: the files the diff really changes, or null when unreadable; maintainers: logins a trusted step found authorised
 */
export function assessRisk(input) {
  const problems = [];
  const proposedOk = TIERS.includes(input.proposed);
  if (!proposedOk) problems.push("the proposed risk is not low, medium or high");
  // An unreadable proposal is compared as `low`, so the raise to `high` is a named increase.
  const proposed = proposedOk ? input.proposed : "low";

  const floor = floorOf({
    rulesText: input.rulesText,
    paths: input.paths,
    size: input.size,
    labels: input.labels ?? [],
  });
  const { modes, problems: modeProblems } = modesOf(input.failureModes);
  problems.push(...modeProblems);

  const raises = [
    ...(proposedOk ? [] : [{ by: "proposal", tier: "high", reason: problems[0] }]),
    ...floor.sources.filter((s) => rank(s.tier) > rank(proposed)),
    ...modes
      .filter((m) => rank(m.tier) > rank(proposed))
      .map((m) => ({ by: `failure-mode:${m.kind}`, tier: m.tier, reason: m.reason })),
    ...(modeProblems.length
      ? [{ by: "failure-mode:malformed", tier: "high", reason: modeProblems[0] }]
      : []),
  ];
  let tier = raises.reduce((top, r) => higher(top, r.tier), proposed);
  const automated = tier;

  const corrections = [];
  const c = input.correction;
  const authorised =
    c &&
    login(c.by) !== "" &&
    Array.isArray(input.maintainers) &&
    input.maintainers.map(login).includes(login(c.by));
  if (c && c.tier !== undefined) {
    if (!TIERS.includes(c.tier)) {
      corrections.push({
        what: "tier",
        applied: false,
        refused: "the corrected tier is not low, medium or high",
      });
    } else if (!isText(c.reason)) {
      corrections.push({
        what: "tier",
        applied: false,
        refused: "a correction needs a recorded reason",
      });
    } else if (rank(c.tier) >= rank(tier)) {
      tier = c.tier;
      corrections.push({
        what: "tier",
        applied: true,
        by: c.by,
        to: c.tier,
        reason: oneLine(c.reason),
      });
      if (rank(c.tier) > rank(automated)) {
        raises.push({
          by: `correction:${login(c.by)}`,
          tier: c.tier,
          reason: isText(c.reason) ? oneLine(c.reason) : "a person raised it",
        });
      }
    } else if (!authorised) {
      corrections.push({
        what: "tier",
        applied: false,
        refused: "only an authorised maintainer may lower the risk",
      });
    } else if (!isText(c.reason)) {
      corrections.push({
        what: "tier",
        applied: false,
        refused: "lowering the risk needs a recorded reason",
      });
    } else {
      const to = higher(c.tier, floor.tier);
      corrections.push({
        what: "tier",
        applied: true,
        by: c.by,
        to,
        reason: oneLine(c.reason),
        ...(to !== c.tier ? { clampedTo: to, floorBy: floor.sources.map((s) => s.by) } : {}),
      });
      tier = to;
    }
  }

  // Recovery, judged apart from the tier.
  const personReasons = [];
  const claimed = input.recovery;
  // Anything but an explicit `false` counts as persistent: an unreadable answer fails closed.
  const what = oneLine(String(input.persistence?.what ?? "")) || "a persistent effect";
  const persistent = input.persistence != null && input.persistence.persistent !== false;
  const hits = (input.irreversibleHits ?? []).map(oneLine).filter(Boolean);
  let reversible =
    claimed && ["yes", "no"].includes(claimed.reversible) && isText(claimed.reason)
      ? claimed.reversible
      : "unknown";
  let why = reversible === "unknown" ? "" : oneLine(claimed.reason);
  const steps = isText(claimed?.steps) ? oneLine(claimed.steps) : "";
  if (persistent || hits.length) {
    // What a revert leaves behind is not undone by it, whatever the claim says.
    reversible = "no";
    why = [
      persistent ? `${what} stays after a revert` : null,
      ...hits.map((h) => `it does an irreversible change: ${h}`),
    ]
      .filter(Boolean)
      .join("; ");
    if (!steps) personReasons.push("a persistent effect has no stated repair");
  }
  if (reversible === "unknown") {
    personReasons.push("recovery is unknown");
    why = "agent-kit could not tell whether a revert undoes this merge";
  }
  const r = c?.recovery;
  if (r && reversible !== "unknown") {
    corrections.push({
      what: "recovery",
      applied: false,
      refused: "recovery is already assessed; a revert's effect is not a maintainer's to change",
    });
  } else if (r) {
    if (!authorised) {
      corrections.push({
        what: "recovery",
        applied: false,
        refused: "only an authorised maintainer may assess recovery",
      });
    } else if (!["yes", "no"].includes(r.reversible) || !isText(r.reason)) {
      corrections.push({
        what: "recovery",
        applied: false,
        refused: "a recovery assessment needs yes or no and a recorded reason",
      });
    } else {
      reversible = r.reversible;
      why = oneLine(r.reason);
      personReasons.length = 0;
      corrections.push({
        what: "recovery",
        applied: true,
        by: c.by,
        to: r.reversible,
        reason: why,
      });
    }
  }
  if (problems.length) personReasons.push(...problems);

  // The automated raises, whatever a person later did to the tier, so a header that says "raised" always has its reasons.
  const increase = raises.filter(
    (x) => rank(x.tier) > rank(proposed) && !x.by.startsWith("correction:"),
  );
  return {
    tier,
    proposed,
    proposalReadable: proposedOk,
    automated,
    floor: floor.tier,
    floorSources: floor.sources.map(({ by, tier: t }) => ({ by, tier: t })),
    raises,
    increase,
    failureModes: modes,
    persistence: { persistent, what: persistent ? what : "" },
    recovery: { reversible, reason: why, steps },
    corrections,
    mandatoryReview: floor.sources.length > 0,
    needsPerson: personReasons.length > 0,
    personReasons,
    humanMergeApproval: tier === "high" || personReasons.length > 0,
    problems,
  };
}

const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The `## Merge risk` text for an assessment: the tier with every increase
 * explained, the failure modes with their mitigations, then, as its last line,
 * the `**Reversible:**` line the body check reads.
 * @param {ReturnType<typeof assessRisk>} a
 */
export function renderMergeRisk(a) {
  // A lowering still leads with the tier the rules gave, so the reader sees what was corrected.
  const lead = rank(a.tier) > rank(a.automated) ? a.tier : a.automated;
  const raisedFrom = a.proposalReadable
    ? `, raised from ${a.proposed}`
    : ", the proposed risk could not be read";
  const lines = [
    `${cap(lead)} risk${a.proposed === lead && a.proposalReadable ? "" : raisedFrom}.`,
  ];
  for (const x of a.increase) lines.push(`- Raised to ${x.tier} by ${x.by}: ${x.reason}`);
  for (const m of a.failureModes) {
    lines.push(
      `- ${cap(m.kind)} (${m.tier}): ${m.reason}${m.mitigation ? ` Mitigation: ${m.mitigation}` : ""}`,
    );
  }
  for (const c of a.corrections.filter((x) => x.applied && x.what === "tier")) {
    lines.push(
      `- Corrected to ${c.to} by ${c.by}: ${c.reason}${c.clampedTo ? ` (held at the floor, ${c.floorBy.join(", ")})` : ""}`,
    );
  }
  if (a.mandatoryReview) lines.push("- Review is mandatory: a repository floor applies.");
  if (a.humanMergeApproval) lines.push("- A person must approve the merge.");
  if (a.recovery.steps) lines.push(`- Recovery: ${a.recovery.steps}`);
  const unknown = a.recovery.reversible === "unknown";
  const verdict = unknown ? "no" : a.recovery.reversible;
  const reason = unknown
    ? `unknown: ${a.recovery.reason}, so a person must assess it before merging.`
    : a.recovery.reason;
  return `${lines.join("\n")}\n\n**Reversible:** ${verdict} — ${reason}`;
}
