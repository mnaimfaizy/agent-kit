// The Factory's Threat pack (#804): the two files the security Stage reads from the default
// branch, `security/threat-model.md` and `security/findings-ledger.md`. Both engines refuse the
// Stage (`needs threat pack`, a pause) when either is not on the trusted branch.
//
// One place names them, so `init --factory` (which writes starters), `doctor` (which checks them)
// and `factory setup`'s still-to-set list (which lists them) cannot disagree. The paths are fixed
// by the Factory security Caller, not by `--threat-pack-dir`: plain `init` keeps its own pack in
// `.security/`, and existing audit-flow Consumers have that path pinned in their Callers.

import { isFactoryJob } from "../../checks/secrets-and-variables.mjs";
/** Where the Factory's security Caller and the Orchestrate engine read the pack (from the default branch). */
export const THREAT_MODEL = "security/threat-model.md";
export const FINDINGS_LEDGER = "security/findings-ledger.md";

/** The pack's files in the repository, and the starter each is copied from in the pinned tag. */
export const FACTORY_THREAT_PACK = Object.freeze([
  Object.freeze({ path: THREAT_MODEL, example: "examples/threat-pack/threat-model.md" }),
  Object.freeze({ path: FINDINGS_LEDGER, example: "examples/threat-pack/findings-ledger.md" }),
]);

/** The Workflow engine's security Caller as the tag ships it. */
export const SECURITY_CALLER_EXAMPLE = "examples/factory/factory-security.yml";

/** What to say to a Consumer who lacks the pack: the same words in doctor and still-to-set. */
export const threatPackFix = (branch) =>
  `agent-kit init --factory writes starters; commit them to ${branch} before the first task`;

const unquote = (v) => v.trim().replace(/^(["'])(.*)\1$/, "$2");

/**
 * The `threat_model_path` and `findings_ledger_path` a security Caller names, or null when it
 * names neither as a plain value.
 * @param {string} text
 * @returns {{ threatModel: string, findingsLedger: string } | null}
 */
export function threatPackPathsFromCaller(text) {
  const read = (key) => {
    const m = new RegExp(`^\\s*${key}:[ \\t]*([^\\n#]*?)[ \\t]*(?:#.*)?$`, "m").exec(text);
    return m ? unquote(m[1]) : "";
  };
  const threatModel = read("threat_model_path");
  const findingsLedger = read("findings_ledger_path");
  return threatModel && findingsLedger ? { threatModel, findingsLedger } : null;
}

const notFound = (err) => err?.httpStatus === 404;

/**
 * Which of the pack's files are not on `ref`. A clean read gives `{ missing }` (empty when both
 * are there). A read that failed for another reason (a 403, a network error) gives
 * `{ unknown }`: only a 404 counts as missing, nothing else is guessed at.
 * @param {{ github: { getJson: Function }, repo: string, ref: string, paths?: string[] }} io
 * @returns {{ missing: string[] } | { unknown: string }}
 */
export function missingThreatPack({
  github,
  repo,
  ref,
  paths = FACTORY_THREAT_PACK.map((f) => f.path),
}) {
  const missing = [];
  for (const path of paths) {
    try {
      const entry = github.getJson(`repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`);
      // A folder reads as a list: the reusable needs a file.
      if (Array.isArray(entry) || (entry && entry.type && entry.type !== "file")) {
        missing.push(path);
      }
    } catch (err) {
      if (notFound(err)) missing.push(path);
      else return { unknown: String(err?.message ?? err).split("\n")[0] };
    }
  }
  return { missing };
}

const SECURITY_REUSABLE = "security-audit-reusable.yml";
const literal = (v) => (typeof v === "string" && v.trim() && !v.includes("${{") ? v.trim() : null);

/**
 * The Factory security Callers among `callers` (the parsed files of `readWorkflows`): each job that
 * calls the security audit reusable with `factory: true`, with the paths and branch it names. A
 * value that is an expression is not known here, so the Factory's own path or the default branch
 * stands in for it (`trustedBranch` is null for the default branch).
 */
export function factorySecurityJobs(callers) {
  const jobs = [];
  for (const caller of callers) {
    for (const job of caller.jobs ?? []) {
      if (job.uses?.file !== SECURITY_REUSABLE || !isFactoryJob(job)) continue;
      jobs.push({
        where: `${caller.path}:${job.name}`,
        threatModel: literal(job.with?.threat_model_path) ?? THREAT_MODEL,
        findingsLedger: literal(job.with?.findings_ledger_path) ?? FINDINGS_LEDGER,
        trustedBranch: literal(job.with?.trusted_branch),
      });
    }
  }
  return jobs;
}

/**
 * Whether the repository's Threat pack is on the branch the security Stage reads, for doctor and for
 * `factory setup`'s still-to-set list (one judgement, so the two agree).
 *  - `{ applies: false }`: no Factory security Stage runs here (Workflow engine without a Caller).
 *  - `{ branch, paths, missing }`: a clean read; `missing` is empty when the pack is there.
 *  - `{ branch, paths, unknown }`: the read failed for a reason other than 404.
 * The Orchestrate engine always reads the Factory's own paths from the default branch.
 * @param {{ github: object, repo: string, defaultBranch: string, engine: string, callers: any[] }} io
 */
export function threatPackStatus({ github, repo, defaultBranch, engine, callers }) {
  const targets =
    engine === "orchestrate"
      ? [{ threatModel: THREAT_MODEL, findingsLedger: FINDINGS_LEDGER, trustedBranch: null }]
      : factorySecurityJobs(callers);
  if (targets.length === 0) return { applies: false };
  const wanted = new Map();
  for (const t of targets) {
    const branch = t.trustedBranch ?? defaultBranch;
    const paths = wanted.get(branch) ?? new Set();
    paths.add(t.threatModel);
    paths.add(t.findingsLedger);
    wanted.set(branch, paths);
  }
  const missing = [];
  const checked = [];
  let branches = [];
  for (const [branch, set] of wanted) {
    const paths = [...set];
    const read = missingThreatPack({ github, repo, ref: branch, paths });
    if ("unknown" in read) return { applies: true, branch, paths, unknown: read.unknown };
    checked.push(...paths);
    if (read.missing.length) {
      missing.push(...read.missing);
      branches.push(branch);
    }
  }
  if (!branches.length) branches = [...wanted.keys()];
  return { applies: true, branch: branches.join(", "), paths: checked, missing };
}

/** The line init prints once it has written the threat model. */
export const fillInLine = (path) => `Fill in ${path} before the first audit; it is a skeleton.`;

/** The line init prints for Threat pack files it kept. */
export const keptLine = (kept) =>
  `Kept the existing Threat pack file(s), which are yours: ${kept.join(", ")}.`;

/** The note init prints when the pinned tag ships no starters. */
export const noStartersNote = (tag, paths) =>
  `${tag} has no examples/threat-pack/, so no Threat pack was written: create ${paths.join(" and ")} by hand (docs/factory/security.md).`;
