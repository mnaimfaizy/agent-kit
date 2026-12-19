// `doctor`'s Factory local checks (spec #500, #520): what GitHub says about the
// Factory, read with an admin `gh` login. Every read is a GET through the shared
// `github` reader, but one: the pinned issues have no REST endpoint, so they are
// one GraphQL query (a read, as `factory setup` makes it). Nothing here writes.
// In CI mode `doctor` lists these checks as skipped; a skipped check is never a pass.
//
//   factory-labels            the labels `factory setup` creates exist
//   factory-control           the control issue exists and is pinned (warns when it is not locked); a live Engine lease is shown
//   factory-app               the App is installed on only this repository with exactly Contents and
//                             Pull requests write (Workflow engine)
//   factory-environment       the `factory-publish` environment and the App key secret
//   factory-client-id         the repository variable `AGENT_KIT_APP_ID`
//   factory-ruleset           an active default-branch ruleset, with no App bypass
//   factory-required-context  no required status check named `factory/*`
//   factory-kill-switch       reports the Kill switch; never fails
//   factory-cap-override      reports the owner's Daily cap override; never fails
//   factory-threat-pack      the Threat pack (`security/threat-model.md`, `security/findings-ledger.md`)
//                             is on the trusted branch, read through the API; without it the security
//                             Stage is refused (`needs threat pack`) and the task pauses
//   factory-sink              reports the optional Run Record sink and its token; a warning at worst,
//                             and it says so when the token's secret could not be read

import { LABEL_PATTERN, result } from "../../checks/result.mjs";
import { coversRef, loadRulesets } from "../../checks/rulesets.mjs";
import { readMode } from "../../checks/review-response.mjs";
import { listNames, readEnvironmentSecrets } from "../../checks/secrets-and-variables.mjs";
import { firstLine } from "../../exec.mjs";
import { BUDGET_SOURCE_OVERRIDE } from "../budget/budget.mjs";
import { standingLease } from "../engine/lease.mjs";
import { isControlBody } from "../init/blueprint.mjs";
import { APP_PERMISSIONS } from "../setup/app.mjs";
import { isSinkRepo, SINK_DOCS, SINK_TOKEN, SINK_VARIABLE } from "../setup/sink.mjs";
import { BRANCH_POLICIES_JQ, listsBranch } from "../setup/reads.mjs";
import { labelsFor } from "../setup/labels.mjs";
import { ciRepairEnabled } from "../ci-repair/enabled.mjs";
import { CONFIG_PATH } from "../init/blueprint.mjs";
import { threatPackFix, threatPackStatus } from "../security/threat-pack.mjs";
import { orchestrateLocalChecks } from "./orchestrate.mjs";
import {
  APP_SECRET,
  APP_VARIABLE,
  CONTROL_TITLE,
  ENVIRONMENT,
  KILL_SWITCH,
} from "../setup/command.mjs";

export const FACTORY_LOCAL_CHECKS = Object.freeze([
  ["factory-labels", "Factory labels exist"],
  ["factory-control", "Factory control issue is pinned"],
  ["factory-app", "Factory App is installed on this repository only, with two permissions"],
  ["factory-environment", "Factory environment and key secret are set"],
  ["factory-client-id", "Factory App client ID is set"],
  ["factory-ruleset", "Default branch has a ruleset with no App bypass"],
  ["factory-required-context", "No ruleset requires a factory/* check"],
  ["factory-kill-switch", "Kill switch (reported, never failed)"],
  ["factory-cap-override", "Daily cap override (reported, never failed)"],
  ["factory-threat-pack", "Threat pack is on the trusted branch"],
  ["factory-sink", "Run Record sink and token (reported, never failed)"],
]);
const TITLE = Object.fromEntries(FACTORY_LOCAL_CHECKS);
const make = (id, status, summary, opts) => result(id, TITLE[id], status, summary, opts);

const notFound = (err) => err?.httpStatus === 404;

/** The pinned issues of the repository: one GraphQL query, a read. */
export function readPinnedNumbers({ runner, cwd, repo, host }) {
  const [owner, name] = repo.split("/");
  const hostArgs = host && host !== "github.com" ? ["--hostname", host] : [];
  const r = runner(
    "gh",
    [
      "api",
      ...hostArgs,
      "graphql",
      "-f",
      "query=query($o:String!,$n:String!){repository(owner:$o,name:$n){pinnedIssues(first:3){nodes{issue{number}}}}}",
      "-f",
      `o=${owner}`,
      "-f",
      `n=${name}`,
    ],
    { cwd },
  );
  if (r.status !== 0) throw new Error(`read pinned issues: ${firstLine(r.stderr) || "gh failed"}`);
  const data = JSON.parse(r.stdout || "null");
  return (data?.data?.repository?.pinnedIssues?.nodes ?? []).map((n) => n.issue.number);
}

/** The open issue that carries the control marker, with its comments. */
function readControl(github, repo) {
  const issues = github.getLines(
    `repos/${repo}/issues?state=open&per_page=100`,
    '.[] | select(.pull_request == null) | [.number, (.body // ""), .locked] | @json',
  );
  for (const line of issues) {
    const [number, body, locked] = JSON.parse(line);
    // `locked` is a boolean from GitHub; a read that lacks it is "unknown", never "unlocked".
    if (isControlBody(body)) return { number, locked: typeof locked === "boolean" ? locked : null };
  }
  return null;
}

function readComments(github, repo, number) {
  return github
    .getLines(
      `repos/${repo}/issues/${number}/comments?per_page=100`,
      '.[] | [.id, (.user.login // ""), (.body // "")] | @json',
    )
    .map((line) => {
      const [id, author, body] = JSON.parse(line);
      return { id, author, body };
    });
}

/** Whether `login` has write or admin access to `repo`; any failed read is "no". */
function hasWrite(github, repo, login) {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) return false;
  try {
    const [permission] = github.getLines(
      `repos/${repo}/collaborators/${login}/permission`,
      ".permission",
    );
    return permission === "admin" || permission === "write";
  } catch {
    return false;
  }
}

/** Whether the config on the default branch turns CI repair on; a read that fails says no. */
function repairOn({ github, repo, defaultBranch }) {
  try {
    const content = github
      .getLines(
        `repos/${repo}/contents/${CONFIG_PATH}?ref=${encodeURIComponent(defaultBranch)}`,
        ".content",
      )
      .join("");
    return ciRepairEnabled(Buffer.from(content.trim(), "base64").toString("utf8"));
  } catch {
    return false;
  }
}

function checkLabels({ github, repo, defaultBranch }) {
  const have = new Set(
    github.getLines(`repos/${repo}/labels`, ".[].name").map((n) => n.toLowerCase()),
  );
  const wanted = labelsFor({ ciRepair: repairOn({ github, repo, defaultBranch }) });
  const missing = wanted.map((l) => l.name).filter((n) => !have.has(n.toLowerCase()));
  if (missing.length) {
    return make("factory-labels", "fail", `${missing.length} Factory label(s) do not exist.`, {
      details: missing.map((n) => (LABEL_PATTERN.test(n) ? n : JSON.stringify(n))),
      fix: ["agent-kit factory setup"],
    });
  }
  return make("factory-labels", "pass", `All ${wanted.length} Factory labels exist.`);
}

function checkControl({ github, runner, cwd, repo, host, now }) {
  const control = readControl(github, repo);
  if (control === null) {
    return make(
      "factory-control",
      "fail",
      `No open "${CONTROL_TITLE}" issue carries the control marker.`,
      {
        details: ["It holds the Engine lease, the gate's trip marker and the cap notices."],
        fix: ["agent-kit factory setup"],
      },
    );
  }
  const { number, locked } = control;
  const pinned = readPinnedNumbers({ runner, cwd, repo, host });
  const details = [];
  // On a public repository anyone can comment on the issue that holds the lease and the trip
  // marker; locked, only people with write access can.
  const lockFix = `gh api --method PUT repos/${repo}/issues/${number}/lock`;
  const lockNote = `The control issue #${number} is not locked: on a public repository anyone can comment on it. Run \`agent-kit factory setup\`, or \`${lockFix}\`.`;
  // `doctor` does not know the Orchestrate engine's identity, so it counts a lease only when its
  // author has write access to the repository, and says who wrote it.
  const comments = readComments(github, repo, number);
  const writers = new Set(
    [...new Set(comments.map((c) => c.author))].filter((login) => hasWrite(github, repo, login)),
  );
  const lease = standingLease(
    comments.filter((c) => writers.has(c.author)),
    now(),
  );
  if (lease)
    details.push(
      `Engine lease live: ${lease.host} until ${lease.expires} (id ${lease.id}, written by ${lease.author}).`,
    );
  else details.push("No live Engine lease.");
  if (!pinned.includes(number)) {
    return make("factory-control", "fail", `The control issue #${number} is not pinned.`, {
      details: [
        ...details,
        "Pin it from the issue's sidebar, or run `agent-kit factory setup`.",
        ...(locked === false ? [lockNote] : []),
      ],
      fix: ["agent-kit factory setup"],
    });
  }
  if (locked === false) {
    return make("factory-control", "warn", `The control issue #${number} is not locked.`, {
      details: [...details, lockNote],
      fix: ["agent-kit factory setup", lockFix],
    });
  }
  return make("factory-control", "pass", `The control issue #${number} is open and pinned.`, {
    details,
  });
}

const sameWrites = (permissions) => {
  const have = Object.entries(permissions ?? {}).filter(([k]) => k !== "metadata");
  const want = Object.entries(APP_PERMISSIONS);
  return have.length === want.length && want.every(([k, v]) => permissions?.[k] === v);
};

function checkApp({ github, repo, owner, ownerType, engine }) {
  if (engine === "orchestrate") {
    return make("factory-app", "skip", "The Orchestrate engine uses a PAT: it has no App.");
  }
  if (ownerType !== "Organization") {
    return make(
      "factory-app",
      "skip",
      "GitHub does not show a personal account's app installations to a gh login.",
      {
        details: [
          "Check https://github.com/settings/installations: Contents and Pull requests write, this repository only.",
        ],
      },
    );
  }
  const id = readMode(github, repo, ownerType, APP_VARIABLE)?.trim();
  if (!id) return make("factory-app", "skip", `Needs ${APP_VARIABLE} to know which App is yours.`);
  const rows = github
    .getLines(
      `orgs/${owner}/installations`,
      '.installations[] | [(.app_id | tostring), (.client_id // ""), .repository_selection, (.permissions // {})] | @json',
    )
    .map((l) => JSON.parse(l));
  const found = rows.find(([app, client]) => [app, client].includes(id));
  const settings = `https://github.com/organizations/${owner}/settings/installations`;
  if (!found) {
    return make(
      "factory-app",
      "fail",
      `No app with the id in ${APP_VARIABLE} is installed on ${owner}.`,
      {
        details: [`Install your App on ${repo} only: ${settings}`],
      },
    );
  }
  const [, , selection, permissions] = found;
  const problems = [];
  if (selection === "all")
    problems.push(`It is installed on all of ${owner}'s repositories, not on ${repo} only.`);
  if (!sameWrites(permissions)) {
    const given = Object.entries(permissions ?? {})
      .filter(([k]) => k !== "metadata")
      .map(([k, v]) => `${k}: ${v}`)
      .join(", ");
    problems.push(
      `Its permissions are ${given || "none"}; they must be exactly contents: write and pull_requests: write (Workflows stays off).`,
    );
  }
  if (problems.length) {
    return make("factory-app", "fail", "The Factory App is wider or narrower than it should be.", {
      details: [...problems, `Edit it at ${settings}`],
    });
  }
  return make(
    "factory-app",
    "pass",
    "The Factory App holds exactly Contents and Pull requests write, on selected repositories.",
    {
      details: [
        `gh cannot list which repositories are selected: check that only ${repo} is, at ${settings}`,
      ],
    },
  );
}

/** Whether custom branch policies keep `branch` out. An unreadable list is not a fault. */
function blocksBranch(github, repo, environment, branch) {
  if (!environment.deployment_branch_policy?.custom_branch_policies) return false;
  try {
    const path = `repos/${repo}/environments/${ENVIRONMENT}/deployment-branch-policies`;
    return !listsBranch(github.getLines(path, BRANCH_POLICIES_JQ), branch);
  } catch {
    return false;
  }
}

function checkEnvironment({ github, repo, ownerType, engine, defaultBranch }) {
  if (engine === "orchestrate") {
    return make(
      "factory-environment",
      "skip",
      "The Orchestrate engine uses a PAT: it has no environment or key secret.",
    );
  }
  const { environment, names, unread } = readEnvironmentSecrets(github, repo, ENVIRONMENT);
  if (unread) return make("factory-environment", "skip", unread);
  const repoSecret = listNames(github, repo, "secret", ownerType).names.has(APP_SECRET);
  if (!environment) {
    if (repoSecret) {
      return make(
        "factory-environment",
        "pass",
        `The key is a repository secret (${APP_SECRET}); there is no ${ENVIRONMENT} environment.`,
        {
          details: [
            "An environment secret limited to the default branch is safer; `factory setup` stores it there where the plan allows.",
          ],
        },
      );
    }
    return make(
      "factory-environment",
      "fail",
      `The ${ENVIRONMENT} environment does not exist, and ${APP_SECRET} is not a repository secret.`,
      {
        fix: ["agent-kit factory setup"],
      },
    );
  }
  if (!names.has(APP_SECRET) && !repoSecret) {
    return make("factory-environment", "fail", `${APP_SECRET} is not set in ${ENVIRONMENT}.`, {
      fix: ["agent-kit factory setup"],
    });
  }
  const details = [];
  let status = "pass";
  if (!environment.deployment_branch_policy) {
    status = "warn";
    details.push(
      `${ENVIRONMENT} is open to every branch, and a Factory run may have created ${ENVIRONMENT} (GitHub creates an environment the first time a job names it): limit its deployment branches to the default branch (Settings > Environments > ${ENVIRONMENT} > Deployment branches and tags).`,
    );
  } else if (blocksBranch(github, repo, environment, defaultBranch)) {
    status = "warn";
    details.push(
      `${ENVIRONMENT} does not let ${defaultBranch} deploy, so the build cannot push and the gate cannot merge: add ${defaultBranch} to its deployment branches (Settings > Environments > ${ENVIRONMENT} > Deployment branches and tags).`,
    );
  }
  return make("factory-environment", status, `${ENVIRONMENT} exists and ${APP_SECRET} is set.`, {
    details,
  });
}

function checkClientId({ github, repo, ownerType, engine }) {
  if (engine === "orchestrate") {
    return make(
      "factory-client-id",
      "skip",
      "The Orchestrate engine uses a PAT: it has no App client ID.",
    );
  }
  const names = listNames(github, repo, "variable", ownerType);
  if (names.names.has(APP_VARIABLE)) {
    return make("factory-client-id", "pass", `${APP_VARIABLE} is set.`);
  }
  if (names.orgNote) return make("factory-client-id", "skip", names.orgNote);
  return make("factory-client-id", "fail", `${APP_VARIABLE} is not set.`, {
    details: ["The build's publish job and the merge job read it to mint the App token."],
    fix: ["agent-kit factory setup"],
  });
}

function defaultBranchRulesets(rulesets, defaultBranch) {
  return rulesets.filter(
    (r) => r.target === "branch" && coversRef(r, `refs/heads/${defaultBranch}`, { defaultBranch }),
  );
}

function checkRuleset({ rulesets, defaultBranch }) {
  const mine = defaultBranchRulesets(rulesets, defaultBranch);
  if (!mine.length) {
    return make(
      "factory-ruleset",
      "fail",
      `No active ruleset covers the default branch (${defaultBranch}).`,
      {
        details: ["Import .github/factory/ruleset.json: `agent-kit factory setup` does."],
        fix: ["agent-kit factory setup"],
      },
    );
  }
  const label = (r) => `"${r.name ?? `ruleset ${r.id}`}"`;
  const bypassed = mine.filter((r) =>
    (r.bypass_actors ?? []).some((a) => a.actor_type === "Integration"),
  );
  if (bypassed.length) {
    return make(
      "factory-ruleset",
      "fail",
      "A GitHub App can bypass the default branch's ruleset.",
      {
        details: [
          ...bypassed.map((r) => `${label(r)} lists an App (Integration) as a bypass actor.`),
          "The App pushes factory branches and merges: it must not be able to bypass the branch rules.",
        ],
      },
    );
  }
  const hidden = mine.filter((r) => !Array.isArray(r.bypass_actors));
  if (hidden.length) {
    return make(
      "factory-ruleset",
      "warn",
      "A ruleset's bypass list is not visible to this login.",
      {
        details: hidden.map((r) => `${label(r)}: check by hand that no App can bypass it.`),
      },
    );
  }
  return make(
    "factory-ruleset",
    "pass",
    `${mine.length} active ruleset${mine.length === 1 ? "" : "s"} cover ${defaultBranch}, with no App bypass.`,
  );
}

const FACTORY_CONTEXT = /^factory\//i;

function checkRequiredContext({ github, repo, rulesets, defaultBranch }) {
  const found = [];
  for (const r of rulesets) {
    for (const rule of r.rules ?? []) {
      if (rule.type !== "required_status_checks") continue;
      for (const c of rule.parameters?.required_status_checks ?? []) {
        if (FACTORY_CONTEXT.test(String(c.context)))
          found.push(`ruleset "${r.name ?? r.id}" requires ${c.context}.`);
      }
    }
  }
  const details = [];
  try {
    const protection = github.getJson(
      `repos/${repo}/branches/${defaultBranch}/protection/required_status_checks`,
    );
    const contexts = [
      ...(protection.contexts ?? []),
      ...(protection.checks ?? []).map((c) => c.context),
    ];
    for (const c of contexts) {
      if (FACTORY_CONTEXT.test(String(c)))
        found.push(`branch protection on ${defaultBranch} requires ${c}.`);
    }
  } catch (err) {
    if (!notFound(err))
      details.push(`Branch protection could not be read: ${firstLine(err.message)}`);
  }
  if (found.length) {
    return make("factory-required-context", "fail", "A factory/* check is required for merging.", {
      details: [
        ...found,
        "The merge gate checks the Stage checks itself, by creator (ADR 0041): a required context would block every pull request that is not a factory one.",
      ],
    });
  }
  return make(
    "factory-required-context",
    "pass",
    "No ruleset or branch protection requires a factory/* check.",
    { details },
  );
}

function checkThreatPack({ github, repo, defaultBranch, engine, callers }) {
  const status = threatPackStatus({ github, repo, defaultBranch, engine, callers });
  if (!status.applies) {
    return make(
      "factory-threat-pack",
      "skip",
      "No Caller job runs the security Stage with factory: true, so no Threat pack is needed.",
    );
  }
  if ("unknown" in status) {
    return make(
      "factory-threat-pack",
      "skip",
      `Could not read the Threat pack on ${status.branch}, so it was not checked (${status.unknown}).`,
    );
  }
  if (status.missing.length) {
    return make(
      "factory-threat-pack",
      "fail",
      `The Threat pack is not on ${status.branch}: the security Stage is refused ("needs threat pack") and the task pauses.`,
      { details: [...status.missing, threatPackFix(status.branch)] },
    );
  }
  return make(
    "factory-threat-pack",
    "pass",
    `${status.paths.join(" and ")} are on ${status.branch}.`,
  );
}

function reportKillSwitch({ github, repo, ownerType }) {
  const value = readMode(github, repo, ownerType, KILL_SWITCH);
  if (value === null) {
    return make(
      "factory-kill-switch",
      "pass",
      `${KILL_SWITCH} is not set: the Factory is drained (off).`,
    );
  }
  if (value === "true")
    return make("factory-kill-switch", "pass", `${KILL_SWITCH} is true: the Factory is on.`);
  return make(
    "factory-kill-switch",
    "pass",
    `${KILL_SWITCH} is ${JSON.stringify(value.slice(0, 40))}, not exactly true: the Factory is drained (off).`,
  );
}

function reportCapOverride({ github, repo, ownerType }) {
  const value = readMode(github, repo, ownerType, BUDGET_SOURCE_OVERRIDE);
  if (value === null || value.trim() === "") {
    return make(
      "factory-cap-override",
      "pass",
      `${BUDGET_SOURCE_OVERRIDE} is not set: budget.daily_tokens is the Daily cap.`,
    );
  }
  return make(
    "factory-cap-override",
    "pass",
    `${BUDGET_SOURCE_OVERRIDE} is ${JSON.stringify(value.trim().slice(0, 40))}: it overrides budget.daily_tokens.`,
  );
}

/**
 * The optional Run Record sink, reported and never failed. The token is a secret, so its
 * presence is read from the secrets list; where that cannot be read (a login or token without the
 * right, or the organization's secrets unreadable) the report says the token was not checked
 * and never calls it unset.
 */
function reportSink({ github, repo, ownerType, engine }) {
  if (engine === "orchestrate") {
    return make(
      "factory-sink",
      "skip",
      `The Orchestrate engine reads ${SINK_VARIABLE} and ${SINK_TOKEN} from its own environment, not from the repository's settings: doctor cannot see them.`,
    );
  }
  let raw;
  try {
    raw = readMode(github, repo, ownerType, SINK_VARIABLE);
  } catch (err) {
    return make(
      "factory-sink",
      "skip",
      `records: could not read ${SINK_VARIABLE} (${firstLine(err.message)}), so the sink was not checked.`,
    );
  }
  const sink = raw === null ? "" : raw.trim();
  let token = { set: false };
  try {
    const listed = listNames(github, repo, "secret", ownerType);
    if (listed.names.has(SINK_TOKEN)) token = { set: true };
    else if (listed.orgNote)
      token = {
        unchecked: "the organization's secrets could not be read, and it may be set there",
      };
  } catch (err) {
    token = {
      unchecked: `this login cannot read the repository's secrets: ${firstLine(err.message)}`,
    };
  }
  const tokenNote = token.unchecked ? `${SINK_TOKEN} was not checked (${token.unchecked}).` : null;

  if (sink === "") {
    if (token.set) {
      return make(
        "factory-sink",
        "warn",
        `records: ${SINK_VARIABLE} is not set, so no Run Record is kept (${SINK_TOKEN} is set).`,
        { details: [`Set ${SINK_VARIABLE} to the private sink repository: ${SINK_DOCS}`] },
      );
    }
    return make(
      "factory-sink",
      "pass",
      tokenNote
        ? `records: not kept: ${SINK_VARIABLE} is not set. ${tokenNote}`
        : `records: not kept (optional): neither ${SINK_VARIABLE} nor ${SINK_TOKEN} is set. To keep them: ${SINK_DOCS}`,
    );
  }
  if (!isSinkRepo(sink)) {
    return make(
      "factory-sink",
      "warn",
      `records: ${SINK_VARIABLE} is ${JSON.stringify(sink.slice(0, 40))}, which is not owner/name, so the record job keeps no Run Record.`,
      { details: [`Set it to the private sink repository, owner/name: ${SINK_DOCS}`] },
    );
  }
  let isPrivate = null;
  try {
    isPrivate = github.getJson(`repos/${sink}`).private === true;
  } catch {
    isPrivate = null;
  }
  if (isPrivate === false) {
    return make(
      "factory-sink",
      "warn",
      `records: ${sink} is public: the record job refuses a public sink, so every Run Record write is refused.`,
      { details: [`Make ${sink} private, or point ${SINK_VARIABLE} at a private repository.`] },
    );
  }
  if (!token.set && !token.unchecked) {
    return make(
      "factory-sink",
      "warn",
      `records: ${SINK_TOKEN} is not set, so no Run Record is kept in ${sink}.`,
      {
        details: [`It is a fine-grained token on ${sink} only, with Contents write: ${SINK_DOCS}`],
      },
    );
  }
  const where =
    isPrivate === true
      ? `${sink} (private)`
      : `${sink}; could not read ${sink}, so whether it is private was not checked (the record job refuses a public one)`;
  return make(
    "factory-sink",
    "pass",
    token.unchecked
      ? `records: ${SINK_VARIABLE} is ${where}. ${tokenNote}`
      : `records: kept in ${where}.`,
  );
}

/**
 * The Factory's local checks. `guard(id, run, title)` turns a throw into a failed check.
 * @param {{ github: object, runner: Function, cwd: string, info: { repo: string, owner: string, ownerType: string, host?: string|null, defaultBranch: string }, engine: "workflow"|"orchestrate", guard: Function, now?: () => number, env?: Record<string, string|undefined>, callers?: any[] }} input
 */
export function factoryLocalChecks({
  github,
  runner,
  cwd,
  info,
  engine,
  guard,
  now = Date.now,
  env = process.env,
  callers = [],
}) {
  const { repo, owner, ownerType, defaultBranch } = info;
  const host = info.host ?? null;
  const base = {
    github,
    runner,
    cwd,
    repo,
    owner,
    ownerType,
    host,
    engine,
    now,
    defaultBranch,
    callers,
  };
  let rulesets = null;
  let rulesetError = null;
  try {
    rulesets = loadRulesets(github, repo);
  } catch (err) {
    rulesetError = `Could not read rulesets: ${firstLine(err.message)}`;
  }
  const g = (id, run) => guard(id, run, TITLE[id]);
  const skip = (id, why) => make(id, "skip", why);
  return [
    g("factory-labels", () => checkLabels(base)),
    g("factory-control", () => checkControl(base)),
    g("factory-app", () => checkApp(base)),
    g("factory-environment", () => checkEnvironment(base)),
    g("factory-client-id", () => checkClientId(base)),
    rulesets
      ? g("factory-ruleset", () => checkRuleset({ rulesets, defaultBranch }))
      : skip("factory-ruleset", rulesetError),
    rulesets
      ? g("factory-required-context", () => checkRequiredContext({ ...base, rulesets }))
      : skip("factory-required-context", rulesetError),
    g("factory-kill-switch", () => reportKillSwitch(base)),
    g("factory-cap-override", () => reportCapOverride(base)),
    g("factory-threat-pack", () => checkThreatPack(base)),
    g("factory-sink", () => reportSink(base)),
    ...(engine === "orchestrate" ? orchestrateLocalChecks({ runner, cwd, info, guard, env }) : []),
  ];
}
