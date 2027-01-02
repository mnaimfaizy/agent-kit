// The run reader: from GitHub's own records, whether the security run of one
// Claim is the one the Dispatcher started, unrepeated and alone, and how it
// ended. It reads with GET only, row by row, and the first row that is no clear
// yes holds the answer with its reason alone. The security evidence calls it.
// See ADR 0075

const API_VERSION = "2022-11-28";
const TRIES = 3;
const PAGE_SIZE = 100;
/** The most results GitHub gives for one list of runs, however many there are. */
const RUNS_MAX = 1000;

const DISPATCHER = ".github/workflows/factory-dispatcher.yml";
const CALLER_NAME = "factory-security.yml";
const CALLER = `.github/workflows/${CALLER_NAME}`;
const KIT_WORKFLOWS = "mnaimfaizy/agent-kit/.github/workflows";
const DISPATCHER_REUSABLE = `${KIT_WORKFLOWS}/factory-dispatcher-reusable.yml`;
const SECURITY_REUSABLE = `${KIT_WORKFLOWS}/security-confidential-reusable.yml`;
const WAKES = ["issues", "schedule", "workflow_dispatch"];
const JOBS = ["start", "audit", "publish", "result"];
// Every documented conclusion but `cancelled` and `startup_failure`: one GitHub adds later is
// none either.
const ENDINGS = [
  "success",
  "failure",
  "neutral",
  "skipped",
  "timed_out",
  "action_required",
  "stale",
];

const COMMIT = /^[0-9a-f]{40}$/;
const NONCE = /^[A-Za-z0-9._:+-]+$/;
const NOT_NONCE = /[^A-Za-z0-9._:+-]+/;
const RUN_ID = /^[1-9][0-9]*$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;
const REPOSITORY = /^(?!\.{1,2}\/)[A-Za-z0-9_.-]+\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
const BRANCH_PART = /^(?!\.)(?!.*\.\.)[^\s\p{Cc}~^:?*[\\]+$/u;
const START_RECORD =
  /^factory-start ([A-Za-z0-9._:+-]+) ([1-9][0-9]*) ([0-9a-f]{40}) ([0-9a-f]{40})$/;
const RECEIPT_JOB = /^factory-receipt ([0-9a-f]{64}) ([1-9][0-9]*) ([1-9][0-9]*)$/;

const isAnswerRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isRunText = (v) => typeof v === "string";
const matching = (pattern) => (v) => isRunText(v) && pattern.test(v);
const positiveId = (v) => Number.isSafeInteger(v) && v > 0;
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const commitSha = matching(COMMIT);
const time = (v) => matching(TIME)(v) && Number.isFinite(Date.parse(v));
const orNull = (check) => (v) => v === null || check(v);
/** A record that holds each of `form`'s keys in its form; GitHub's other keys are ignored. */
const shaped = (form) => (v) =>
  isAnswerRecord(v) &&
  Object.entries(form).every(([k, check]) => Object.hasOwn(v, k) && check(v[k]));
const exactly = (form) => (v) =>
  shaped(form)(v) && Reflect.ownKeys(v).length === Object.keys(form).length;

const IN_REPOSITORY = { id: positiveId, repository: shaped({ id: positiveId }) };
const RUN = {
  ...IN_REPOSITORY,
  path: isRunText,
  event: isRunText,
  head_branch: orNull(isRunText),
  head_sha: commitSha,
  run_attempt: positiveId,
  referenced_workflows: orNull(
    (v) => Array.isArray(v) && v.every(shaped({ path: isRunText, sha: isRunText })),
  ),
};
const FIRST_ATTEMPT = shaped({ ...RUN, run_attempt: (v) => v === 1, created_at: time });
const STARTED = (v) =>
  shaped({
    ...RUN,
    display_title: isRunText,
    status: isRunText,
    conclusion: orNull(isRunText),
    updated_at: time,
  })(v) &&
  (v.status !== "completed" || v.conclusion !== null);
const LISTED_RUN = shaped({ ...IN_REPOSITORY, display_title: isRunText });
const LISTED_JOB = shaped({
  id: positiveId,
  name: isRunText,
  status: isRunText,
  conclusion: orNull(isRunText),
  completed_at: orNull(time),
});
const TIP = shaped({ object: shaped({ type: (v) => v === "commit", sha: commitSha }) });
const COMPARED = shaped({
  status: (v) => ["ahead", "behind", "diverged", "identical"].includes(v),
});

const INPUT = exactly({
  repository: matching(REPOSITORY),
  source: positiveId,
  branch: (v) => isRunText(v) && v.split("/").every((part) => BRANCH_PART.test(part)),
  issue: positiveId,
  claim: shaped({
    engine: (v) => v === "workflow",
    stage: (v) => v === "security",
    claim: matching(NONCE),
    // `parseClaim` takes any digits, so an edited comment can give a number that is no safe integer.
    attempt: (v) => typeof v === "number" && v > 0,
    run: isRunText,
  }),
  revision: exactly({ mode: (v) => v === "pr", head: commitSha, base: commitSha }),
});

class Held extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}
const need = (holds, reason) => {
  if (!holds) throw new Held(reason);
};

const MISSING = Symbol("404");

/** The reads of one answer: each path is asked at most three times. */
function readsOf({ gh, wait }, repository) {
  const once = (path, form) => {
    let answer;
    try {
      answer = gh([
        "api",
        "--method",
        "GET",
        "-H",
        `X-GitHub-Api-Version: ${API_VERSION}`,
        `repos/${repository}/${path}`,
      ]);
      if (answer.status === 0) {
        const value = JSON.parse(answer.stdout);
        return form(value) ? value : undefined;
      }
    } catch {
      return undefined;
    }
    return /\bHTTP 404\b/.test(String(answer.stderr)) ? MISSING : undefined;
  };

  /** The answer in its form, or `MISSING` for a 404, which is an answer. */
  const read = (path, form) => {
    for (let tried = 1; ; tried += 1) {
      const value = once(path, form);
      if (value !== undefined) return value;
      need(tried < TRIES, "unread");
      wait(tried);
    }
  };

  /**
   * A whole list: `{ entries, whole }`, or `MISSING`. It is not whole when its distinct entries
   * are not its total, when the total changes in each of three readings, or is over `most`.
   */
  const list = (path, key, entry, most = Infinity) => {
    const form = shaped({ total_count: count, [key]: (v) => Array.isArray(v) && v.every(entry) });
    const join = path.includes("?") ? "&" : "?";
    for (let tried = 1; ; tried += 1) {
      const entries = new Map();
      let total;
      let steady = true;
      for (let page = 1; ; page += 1) {
        const got = read(`${path}${join}per_page=${PAGE_SIZE}&page=${page}`, form);
        if (got === MISSING) return MISSING;
        total ??= got.total_count;
        if (total > most) return { entries: [], whole: false };
        steady = got.total_count === total;
        for (const one of got[key]) entries.set(one.id, one);
        if (!steady || got[key].length === 0 || page * PAGE_SIZE >= total) break;
      }
      if (steady) return { entries: [...entries.values()], whole: entries.size === total };
      if (tried === TRIES) return { entries: [], whole: false };
      wait(tried);
    }
  };
  return { read, list };
}

const fileOf = (path) => path.split("@")[0];
const calls = (run, file) =>
  (run.referenced_workflows ?? []).filter((called) => fileOf(called.path) === file);
/** The calling job and the name of a called workflow's job, or null for any other name. */
const calledJob = (name) => {
  const parts = name.split(" / ");
  return parts.length === 2 && parts[0] !== "" ? { by: parts[0], name: parts[1] } : null;
};
const latest = (jobs) => Math.max(...jobs.map((job) => Date.parse(job.completed_at)));
const succeeded = (job) => job.conclusion === "success";
// Apart from `LISTED_JOB`, so that an entry without these makes no list unread.
const ran = shaped({
  runner_id: positiveId,
  steps: (v) => Array.isArray(v) && v.some(shaped({ conclusion: (end) => end === "success" })),
});

/**
 * The receipt the `receipt` job's name gives, in the form of
 * delivery-receipt.schema.json, or null without exactly one that succeeded.
 */
function receiptOf(jobs, by, execution) {
  const named = jobs
    .map((job) => {
      const called = calledJob(job.name);
      return { job, given: called?.by === by ? RECEIPT_JOB.exec(called.name) : null };
    })
    .filter(({ job, given }) => given && (ran(job) || !succeeded(job)));
  if (named.length !== 1) return null;
  const [{ job, given }] = named;
  const [, delivery, destination, confirmed] = given;
  if (job.status !== "completed" || !succeeded(job)) return null;
  if (![destination, confirmed].every((digits) => positiveId(Number(digits)))) return null;
  return Object.freeze({
    version: 1,
    delivery,
    execution: Object.freeze(execution),
    destination: Number(destination),
    confirmed: Number(confirmed),
  });
}

function found(deps, input) {
  const { repository, source, branch, issue, claim, revision } = input;
  const { read, list } = readsOf(deps, repository);
  const here = (run) => run.repository.id === source;

  let tip;
  // By full commits: a tag can carry the branch's name.
  const inHistory = (sha) => {
    if (tip === undefined) {
      const name = branch.split("/").map(encodeURIComponent).join("/");
      const ref = read(`git/ref/heads/${name}`, TIP);
      need(ref !== MISSING, "unread");
      tip = ref.object.sha;
    }
    const compared = read(`compare/${sha}...${tip}`, COMPARED);
    need(compared !== MISSING, "unread");
    return compared.status === "ahead" || compared.status === "identical";
  };
  // Asked of the run's own commit, and only once history holds that commit.
  const approvedAt = (commit) => {
    const approved = deps.approvalAt(commit);
    need(approved !== "unread", "unread");
    need(approved !== null, "approval");
    return approved;
  };

  // A sweep that ran by hand names no Actions run in its Claim.
  need(RUN_ID.test(claim.run) && Number.isSafeInteger(Number(claim.run)), "dispatcher");
  const dispatcherId = Number(claim.run);
  const named = (id, form) => (v) => form(v) && v.id === id;
  const dispatcher = read(
    `actions/runs/${dispatcherId}`,
    named(dispatcherId, shaped(IN_REPOSITORY)),
  );
  need(dispatcher !== MISSING && here(dispatcher), "dispatcher");
  const attempt = `actions/runs/${dispatcherId}/attempts/1`;
  const first = read(attempt, named(dispatcherId, FIRST_ATTEMPT));
  need(first !== MISSING, "start-record");
  const sweeps = calls(first, DISPATCHER_REUSABLE);
  need(
    here(first) &&
      fileOf(first.path) === DISPATCHER &&
      WAKES.includes(first.event) &&
      first.head_branch === branch &&
      sweeps.length === 1 &&
      inHistory(first.head_sha),
    "dispatcher",
  );
  need(sweeps[0].sha === approvedAt(first.head_sha), "dispatcher");

  const recorded = list(`${attempt}/jobs`, "jobs", LISTED_JOB);
  need(recorded !== MISSING, "start-record");
  need(recorded.whole, "unread");
  const records = recorded.entries
    .filter((job) => job.status === "completed" && succeeded(job) && ran(job))
    .map((job) => START_RECORD.exec(calledJob(job.name)?.name ?? ""))
    .filter((record) => record?.[1] === claim.claim);
  need(records.length === 1, "start-record");
  const [, , id, head, base] = records[0];
  const runId = Number(id);
  need(
    Number.isSafeInteger(runId) && head === revision.head && base === revision.base,
    "start-record",
  );

  const run = read(`actions/runs/${runId}`, named(runId, STARTED));
  need(run !== MISSING, "record-missing");

  need(
    Number.isSafeInteger(claim.attempt) &&
      here(run) &&
      fileOf(run.path) === CALLER &&
      run.event === "workflow_dispatch" &&
      run.display_title ===
        `factory-security #${issue} attempt ${claim.attempt} head=${revision.head} base=${revision.base} claim=${claim.claim}` &&
      run.head_branch === branch &&
      inHistory(run.head_sha),
    "caller",
  );

  const audits = calls(run, SECURITY_REUSABLE);
  need(audits.length === 1, "chain");
  need(audits[0].sha === approvedAt(run.head_sha), "chain");
  need(run.run_attempt === 1, "repeated");

  // From GitHub's own time of the Dispatcher's run, which is never later than the Claim: the time
  // of a copied Claim comment could leave a run out.
  const since = encodeURIComponent(`>=${first.created_at}`);
  const runs = list(
    `actions/workflows/${CALLER_NAME}/runs?created=${since}`,
    "workflow_runs",
    (v) => LISTED_RUN(v) && here(v),
    RUNS_MAX,
  );
  need(runs !== MISSING, "unread");
  need(runs.whole, "second-run");
  need(
    runs.entries.some((other) => other.id === runId),
    "unread",
  );
  need(
    !runs.entries.some(
      (other) =>
        other.id !== runId &&
        (other.display_title.split(NOT_NONCE).includes(claim.claim) ||
          (other.id > runId &&
            other.display_title.startsWith(`factory-security #${issue} attempt `))),
    ),
    "second-run",
  );

  const ended = run.status === "completed";
  let completed = false;
  let result = "no-pass";
  let at = Date.parse(run.updated_at);
  let receipt = null;
  // The workflow skips `publish` only when no audit was executed. A run that goes on says nothing.
  let executed = null;
  if (ended) {
    const listed = list(`actions/runs/${runId}/attempts/1/jobs`, "jobs", LISTED_JOB);
    need(listed !== MISSING, "unread");
    const own = listed.entries
      .map((job) => ({ job, called: calledJob(job.name) }))
      .filter(({ called }) => JOBS.includes(called?.name))
      // Only a success needs a machine: `publish` can be skipped in a genuine run.
      .filter(({ job }) => ran(job) || !succeeded(job));
    const byName = new Map(own.map(({ job, called }) => [called.name, job]));
    need(
      listed.whole &&
        own.length === JOBS.length &&
        byName.size === JOBS.length &&
        new Set(own.map(({ called }) => called.by)).size === 1 &&
        own.every(({ job }) => job.status === "completed" && job.completed_at !== null),
      "jobs",
    );
    const good = (...names) => names.every((name) => succeeded(byName.get(name)));
    completed = ENDINGS.includes(run.conclusion) && good("start", "audit");
    if (completed && succeeded(run) && good("publish", "result")) result = "pass";
    at = latest([...byName.values()]);
    executed = byName.get("publish").conclusion !== "skipped";
    receipt = receiptOf(listed.entries, own[0].called.by, {
      version: 1,
      source,
      mode: revision.mode,
      head,
      base,
      execution: `workflow:${source}:${runId}`,
    });
  }

  const item = Object.freeze({
    kind: "platform",
    claim: claim.claim,
    source,
    mode: revision.mode,
    head,
    base,
    key: `workflow:${source}:${runId}`,
    implementation: audits[0].sha,
    attempt: 1,
    completed,
    at,
  });
  const commit = run.head_sha;
  return Object.freeze({ state: "found", item, ended, result, receipt, commit, executed });
}

/**
 * Finds and judges the security run a Claim started. It throws, before any request, on an input
 * out of its form; everything GitHub answers, or does not, ends in one of the two states.
 * @param {{ gh: (args: string[]) => { status: number | null, stdout: string, stderr: string }, wait: (tried: number) => void,
 *   approvalAt: (commit: string) => string | null }} deps
 *   `gh` is the sweep's, `wait` is the pause between two tries, and `approvalAt` gives the
 *   approved commit at a commit, null for none that counts, or `unread`.
 * @param {{ repository: string, source: number, branch: string, issue: number,
 *   claim: { engine: string, claim: string, stage: string, attempt: number, run: string },
 *   revision: { mode: "pr", head: string, base: string } }} input
 *   `source` is the repository's id, `claim` is as `claimsOf` gives it.
 * @returns {{ state: "found", item: object, ended: boolean, result: "pass" | "no-pass", receipt: object | null, commit: string,
 *     executed: boolean | null }
 *   | { state: "held", reason: string }}
 */
export function readWorkflowRun(deps, input) {
  if (!INPUT(input)) throw new TypeError("readWorkflowRun: the input is not in its form");
  try {
    return found(deps, input);
  } catch (error) {
    if (!(error instanceof Held)) throw error;
    return Object.freeze({ state: "held", reason: error.reason });
  }
}
