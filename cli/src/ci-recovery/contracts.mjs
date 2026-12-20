export const CONTRACT_VERSION = 1;

export const CATEGORIES = [
  "format",
  "lint",
  "type",
  "build",
  "test",
  "contract",
  "documentation",
  "dependency",
  "configuration",
  "flaky",
  "infrastructure",
  "permissions",
  "security",
  "unknown",
];
export const ORIGINS = ["introduced", "inherited", "external", "unknown"];
export const OWNER_KINDS = [
  "implementation",
  "pull-request",
  "orchestrate-delegation",
  "factory-task",
  "long-lived-branch",
  "corrective-pull-request",
];
export const ACTION_KINDS = [
  "monitor",
  "notify",
  "retry-job",
  "investigate",
  "suggest",
  "repair-code",
];

const isContractObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v, what) => {
  if (typeof v !== "string" || v === "") throw new Error(`${what} must be a non-empty string`);
  return v;
};

export function headId(run) {
  return `${text(run.repository, "run.repository")}@${text(run.head?.sha, "run.head.sha")}`;
}

export function runAttemptId(run) {
  if (!Number.isInteger(run.attempt) || run.attempt < 1)
    throw new Error("run.attempt must be a positive integer");
  return `${text(run.provider, "run.provider")}:${text(run.repository, "run.repository")}:${text(run.runId, "run.runId")}:${run.attempt}`;
}

export function parseOwner(raw) {
  if (!isContractObject(raw)) throw new Error("owner must be an object");
  if (!OWNER_KINDS.includes(raw.kind))
    throw new Error(`owner.kind must be one of ${OWNER_KINDS.join(", ")}`);
  if (raw.source !== "trusted-record") throw new Error("owner.source must be trusted-record");
  return { kind: raw.kind, id: text(raw.id, "owner.id"), source: raw.source };
}

function parseObservations(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("finding.observations must be an array");
  return raw.map((o) => {
    if (!isContractObject(o)) throw new Error("observation must be an object");
    if (o.value === undefined) throw new Error("observation.value is required");
    return { kind: text(o.kind, "observation.kind"), value: structuredClone(o.value) };
  });
}

function parseFinding(raw, checkNames) {
  if (!isContractObject(raw)) throw new Error("finding must be an object");
  const observations = parseObservations(raw.observations);
  let category = raw.category;
  if (!CATEGORIES.includes(category)) {
    observations.push({ kind: "unrecognised-category", value: category ?? null });
    category = "unknown";
  }
  let origin = raw.origin;
  if (!ORIGINS.includes(origin)) {
    observations.push({ kind: "unrecognised-origin", value: origin ?? null });
    origin = "unknown";
  }
  const check = text(raw.check, "finding.check");
  if (!checkNames.has(check)) throw new Error(`finding.check ${check} names no check of the run`);
  const finding = {
    id: text(raw.id, "finding.id"),
    check,
    category,
    origin,
  };
  if (raw.signature !== undefined) finding.signature = text(raw.signature, "finding.signature");
  finding.observations = observations;
  return finding;
}

function parseCheck(raw) {
  if (!isContractObject(raw)) throw new Error("check must be an object");
  const check = { name: text(raw.name, "check.name") };
  if (raw.job !== undefined) check.job = text(raw.job, "check.job");
  check.conclusion = text(raw.conclusion, "check.conclusion");
  return check;
}

function parseChecks(raw) {
  if (!Array.isArray(raw)) throw new Error("run.checks must be an array");
  return raw.map(parseCheck);
}

function parseRun(raw) {
  if (!isContractObject(raw)) throw new Error("run must be an object");
  if (!isContractObject(raw.head)) throw new Error("run.head must be an object");
  const run = {
    provider: text(raw.provider, "run.provider"),
    repository: text(raw.repository, "run.repository"),
    runId: text(raw.runId, "run.runId"),
    attempt: raw.attempt,
    workflow: text(raw.workflow, "run.workflow"),
    head: { sha: text(raw.head.sha, "run.head.sha") },
    conclusion: text(raw.conclusion, "run.conclusion"),
    checks: parseChecks(raw.checks),
  };
  if (raw.head.ref !== undefined) run.head.ref = text(raw.head.ref, "run.head.ref");
  runAttemptId(run);
  return run;
}

export function parseAction(raw) {
  if (!isContractObject(raw)) throw new Error("action must be an object");
  if (!ACTION_KINDS.includes(raw.kind))
    throw new Error(`action.kind must be one of ${ACTION_KINDS.join(", ")}`);
  const action = { kind: raw.kind, head: text(raw.head, "action.head") };
  if (raw.kind === "retry-job") {
    if (raw.patchDigest !== undefined) throw new Error("a retry-job action carries no patchDigest");
    if (!Array.isArray(raw.jobs) || raw.jobs.length === 0)
      throw new Error("a retry-job action needs a non-empty jobs list");
    action.jobs = raw.jobs.map((j) => text(j, "action.jobs[]"));
  } else if (raw.kind === "repair-code") {
    action.patchDigest = text(raw.patchDigest, "action.patchDigest");
  }
  action.changesHead = raw.kind === "repair-code";
  return action;
}

function uniqueIds(findings) {
  const ids = new Set(findings.map((f) => f.id));
  if (ids.size !== findings.length) throw new Error("finding ids must be unique");
  return findings;
}

export function parse(input) {
  const raw = typeof input === "string" ? JSON.parse(input) : input;
  if (!isContractObject(raw)) throw new Error("record must be an object");
  if (raw.version !== CONTRACT_VERSION)
    throw new Error(`unsupported record version ${raw.version}`);
  if (!Array.isArray(raw.findings)) throw new Error("findings must be an array");
  const run = parseRun(raw.run);
  const checkNames = new Set(run.checks.map((c) => c.name));
  return {
    version: CONTRACT_VERSION,
    run,
    owner: parseOwner(raw.owner),
    findings: uniqueIds(raw.findings.map((f) => parseFinding(f, checkNames))),
  };
}

export function serialise(record) {
  return JSON.stringify(parse(record));
}

export const emptyLedger = () => ({ decisions: {} });

export function decide(ledger, event, action) {
  const key = `${runAttemptId(event.run)}#${text(event.id, "event.id")}`;
  const seen = ledger.decisions[key];
  if (seen) return { ledger, decision: seen, replay: true };
  const parsed = parseAction(action);
  if (parsed.head !== event.run.head?.sha)
    throw new Error("action.head must be the head of the event's run");
  const decision = { key, event: event.id, action: parsed };
  return {
    ledger: { decisions: { ...ledger.decisions, [key]: decision } },
    decision,
    replay: false,
  };
}
