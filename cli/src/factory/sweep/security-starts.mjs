// Starting the security Stage where the reporting policy is confidential or
// cannot be read: when a sweep may start one and, on the Dispatcher, the list of
// starts that its `record` job turns into Start records. The reader of those
// records counts a start only from the places checked here.
// See ADR 0075

import { isMapping, parseYamlSubset } from "../../yaml-subset.mjs";

const START_EVENTS = Object.freeze(["issues", "schedule", "workflow_dispatch"]);
const START_COMMIT = /^[0-9a-f]{40}$/;
const START_CLAIM = /^[A-Za-z0-9._:+-]+$/;
/** The most jobs GitHub lets one matrix have. */
const START_RECORDS_MAX = 256;

/** Every notice is one of these texts, so none can carry a value of the policy, the Caller or an answer. */
export const SECURITY_START_NOTICES = Object.freeze({
  policy:
    "the reporting policy could not be read at the commit this sweep runs from: no security Stage starts",
  "record-job":
    "the reporting policy is confidential and this Dispatcher workflow does not say that it keeps Start records: no security Stage starts until the workflow and the bundle are of one version",
  place:
    "the reporting policy is confidential and this is not the first attempt of the default branch's own factory-dispatcher.yml, woken by issues, schedule or workflow_dispatch: no security Stage starts",
  caller:
    "the reporting policy is confidential and factory-security.yml does not take the inputs `head` and `base`: no security Stage starts",
  output:
    "the reporting policy is confidential and GITHUB_OUTPUT is not set, so no Start record can be kept: no security Stage starts",
  "branch-policy":
    "the reporting policy of the default branch could not be read: no security Stage starts",
  "by-hand": "the reporting policy is confidential: a sweep by hand starts no security Stage",
  "claim-base":
    "a security Claim that was written for a confidential audit is not resumed: the task waits until the Claim expires, and is then held",
  resume:
    "a security Claim is never resumed under a confidential reporting policy, or one that cannot be read: the task waits until the Claim expires",
  pull: "the pull request could not be read as open in this repository, at the head the sweep judged: no security Claim is written and no security Stage starts",
  full: `this sweep has ${START_RECORDS_MAX} Start records, the most it can keep: no further security Stage starts in it`,
  "no-run":
    "GitHub accepted the start of the security Stage and gave no run id: it has no Start record, and it is not started again",
  unwritten:
    "the Start record of a started security Stage could not be written: no further security Stage starts in this sweep",
});

const ownOf = (value, key) =>
  isMapping(value) && Object.hasOwn(value, key) ? value[key] : undefined;

/** Whether a Caller's text declares the `workflow_dispatch` inputs `head` and `base`. */
export function takesRevision(text) {
  if (typeof text !== "string") return false;
  const on = ownOf(parseYamlSubset(text), "on");
  const inputs = ownOf(ownOf(on, "workflow_dispatch"), "inputs");
  return isMapping(inputs) && ["head", "base"].every((name) => Object.hasOwn(inputs, name));
}

const attempted = (read) => {
  try {
    return read();
  } catch {
    return undefined;
  }
};

function startsFromTheDefaultBranch({ env, slug, defaultBranch }) {
  if (!START_EVENTS.includes(env.GITHUB_EVENT_NAME) || env.GITHUB_RUN_ATTEMPT !== "1") return false;
  const branch = attempted(defaultBranch);
  if (typeof branch !== "string" || branch === "") return false;
  const ref = `refs/heads/${branch}`;
  return (
    env.GITHUB_REF === ref &&
    env.GITHUB_WORKFLOW_REF === `${slug}/.github/workflows/factory-dispatcher.yml@${ref}`
  );
}

function stopCode({ mode, delivery, env, slug, defaultBranch, caller }) {
  if (delivery !== "confidential") return mode === "dispatcher" ? "policy" : "branch-policy";
  if (mode === "hand") return "by-hand";
  // The Orchestrate engine runs the audit on its own host, which keeps its own record.
  if (mode === "orchestrate") return null;
  if (env.AGENT_KIT_START_RECORDS !== "1") return "record-job";
  if (!startsFromTheDefaultBranch({ env, slug, defaultBranch })) return "place";
  if (attempted(() => takesRevision(caller())) !== true) return "caller";
  if (!env.GITHUB_OUTPUT) return "output";
  return null;
}

/**
 * The rules of one sweep's security starts, or null where the policy is absent
 * or private and nothing differs. `capability` is what the plan reads. Only the
 * `dispatcher` mode reads `env`, `defaultBranch`, `caller` and `append`.
 * @param {{
 *   mode: "dispatcher" | "hand" | "orchestrate",
 *   delivery: string,
 *   env: Record<string, string | undefined>,
 *   slug: string,
 *   gh: (args: string[]) => { status: number | null, stdout: string, stderr: string },
 *   defaultBranch: () => string,
 *   caller: () => string | null,
 *   append: (line: string) => void,
 * }} deps
 */
export function securityStartsOf({ mode, delivery, env, slug, gh, defaultBranch, caller, append }) {
  if (delivery === "absent" || delivery === "private") return null;
  const code = stopCode({ mode, delivery, env, slug, defaultBranch, caller });
  const notice = (name) => Object.freeze({ code: name, message: SECURITY_START_NOTICES[name] });
  const revisions = new Map();
  const records = [];
  let closed = false;

  const pullAt = (number, head) => {
    if (!Number.isSafeInteger(number) || number < 1 || !START_COMMIT.test(String(head)))
      return null;
    const result = gh(["api", `repos/${slug}/pulls/${number}`]);
    if (result.status !== 0) return null;
    const pull = JSON.parse(result.stdout);
    const base = pull?.base?.sha;
    const holds =
      pull?.number === number &&
      pull.state === "open" &&
      pull.head?.repo?.full_name === slug &&
      pull.head.sha === head &&
      typeof base === "string" &&
      START_COMMIT.test(base);
    return holds ? Object.freeze({ head, base }) : null;
  };

  return {
    capability: Object.freeze({
      stop: code === null ? null : notice(code),
      resume: notice("resume"),
    }),

    /**
     * Whether the Claim of `action` may be written, asked right before it is: null, or
     * `{ message }` with the notice, which is null when this sweep has already said it.
     */
    refusal(action) {
      if (closed) return { message: null };
      if (records.length >= START_RECORDS_MAX) {
        closed = true;
        return { message: SECURITY_START_NOTICES.full };
      }
      const { claim } = action.claim;
      const revision =
        code === null && typeof claim === "string" && START_CLAIM.test(claim)
          ? attempted(() => pullAt(action.pull, action.head))
          : null;
      if (!revision) return { message: SECURITY_START_NOTICES.pull };
      revisions.set(claim, revision);
      return null;
    },

    /** The head and base the start of `claim` was checked at, or undefined. */
    revisionOf: (claim) => revisions.get(claim),

    /** Adds the started run to the list and writes the whole list. Returns a notice, or null. */
    record(claim, run) {
      if (mode === "orchestrate") return null;
      if (!Number.isSafeInteger(run) || run < 1) return SECURITY_START_NOTICES["no-run"];
      const { head, base } = revisions.get(claim);
      records.push({ claim, run: String(run), head, base });
      try {
        append(`starts=${JSON.stringify(records)}`);
        return null;
      } catch {
        closed = true;
        return SECURITY_START_NOTICES.unwritten;
      }
    },
  };
}
