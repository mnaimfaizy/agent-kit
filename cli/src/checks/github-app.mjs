// The Consumer's GitHub App, optional except for the resolve flow,
// whose run ends without it: the repository variable
// AGENT_KIT_APP_ID and the secret AGENT_KIT_APP_PRIVATE_KEY, which the
// implement and Review response Callers pass as `app_id` and
// `app_private_key`. With both, the App's token makes the implement push and
// pull request and the Review response push. Set together or not at all.
// On a Factory the key may be a `factory-publish` environment secret instead,
// which only a job that declares that environment can read.

import { ENVIRONMENT } from "../factory/setup/command.mjs";
import { parseWorkflowCallInputs } from "../workflow-call.mjs";
import { parseYamlSubset } from "../yaml-subset.mjs";
import { result } from "./result.mjs";
import { readMode } from "./review-response.mjs";
import {
  isFactoryJob,
  listNames,
  readEnvironmentSecrets,
  setCommand,
} from "./secrets-and-variables.mjs";
import { hiddenInputs } from "./stages.mjs";

export const APP_VARIABLE = "AGENT_KIT_APP_ID";
export const APP_SECRET = "AGENT_KIT_APP_PRIVATE_KEY";
export const APP_KEY_INPUT = "app_private_key";

const ID = "github-app";
const TITLE = "Your GitHub App is set up";
const INSTALLED_ID = "github-app-installed";
const INSTALLED_TITLE = "Your GitHub App is installed";

/** The Stages whose pushes the App makes, by reusable workflow. */
const PUSHING = {
  "agent-implement-reusable.yml": "implement",
  "agent-review-response-reusable.yml": "review-response",
  "agent-resolve-conflicts-reusable.yml": "resolve",
};

const isPassed = (value) => typeof value === "string" && value.trim() !== "";

/**
 * Each Caller job that pushes: the App halves it passes, whether its pinned
 * workflow takes the input `name` (assumed so where the tag cannot be read),
 * and why its `with:` or `secrets:` cannot be read, if they cannot.
 * @param {(file: string) => string | null} [readReusable]
 */
export function pushingJobs(callers, readReusable = null) {
  return callers.flatMap((caller) => {
    const written = parseYamlSubset(caller.text).jobs;
    return caller.jobs
      .filter((job) => Object.hasOwn(PUSHING, job.uses.file))
      .map((job) => {
        const text = readReusable?.(job.uses.file) ?? null;
        const inputs = text === null ? null : parseWorkflowCallInputs(text);
        return {
          stage: PUSHING[job.uses.file],
          job,
          where: `${caller.path}:${job.name}`,
          factory: isFactoryJob(job),
          passesId: isPassed(job.with.app_id),
          // `secrets: inherit` passes secrets by their own names, so never this one.
          passesKey: job.secrets !== "inherit" && isPassed(job.secrets[APP_KEY_INPUT]),
          takes: (name) => inputs === null || inputs.has(name),
          // Read as empty, either would look like a setting left out.
          hiddenWith: hiddenInputs(written?.[job.name]),
          hiddenSecrets: job.secretsUnsupported,
        };
      });
  });
}

/** The Callers doctor could not read in full, so their jobs may not all be listed. */
export const unreadCallers = (callers) =>
  callers.filter((c) => c.parseIncomplete).map((c) => `${c.path}: ${c.parseIncomplete}`);

/**
 * Whether the variable and the secret are set. `unknown` says why doctor cannot
 * tell; it is null when it can. With `publishEnvironment` (a Factory on the
 * Workflow engine), a key that is no repository or organization secret is looked
 * for in that environment, as `factory-environment` does.
 */
export function readAppSettings({ github, repo, ownerType, publishEnvironment = false }) {
  let variables;
  let secrets;
  try {
    variables = listNames(github, repo, "variable", ownerType);
    secrets = listNames(github, repo, "secret", ownerType);
  } catch (err) {
    return { idSet: false, keySet: false, unknown: `Could not list them: ${err.message}` };
  }
  const idSet = variables.names.has(APP_VARIABLE);
  let keySet = secrets.names.has(APP_SECRET);
  let environment = null;
  if (publishEnvironment && !keySet) {
    environment = readEnvironmentSecrets(github, repo, ENVIRONMENT);
    if (environment.unread) return { idSet, keySet, unknown: environment.unread };
    keySet = environment.names.has(APP_SECRET);
  }
  // A missing half may be set at an organization doctor could not read.
  const hidden = (idSet ? null : variables.orgNote) ?? (keySet ? null : secrets.orgNote);
  return {
    idSet,
    keySet,
    unknown: hidden,
    publishEnvironment,
    noEnvironment: environment !== null && environment.environment === null,
    environmentOnly: environment !== null && keySet,
    // Set when the organization's secrets, which may hold the key too, were not read.
    orgNote: secrets.orgNote,
  };
}

/** The half-set failure: what is there, what is not, and where the missing one goes. */
function halfSet(repo, settings, jobs) {
  const { idSet, publishEnvironment, noEnvironment } = settings;
  const [there, missing, kind] = idSet
    ? [APP_VARIABLE, APP_SECRET, "secret"]
    : [APP_SECRET, APP_VARIABLE, "variable"];
  const details = ["Set both, or neither: a run whose Caller passes one without the other fails."];
  // No --body: gh prompts for the value, so it never lands in shell history.
  let fix = [setCommand(kind, missing, repo).cmd];
  if (idSet && publishEnvironment) {
    const environment = noEnvironment
      ? `there is no ${ENVIRONMENT} environment`
      : `the ${ENVIRONMENT} environment does not hold it`;
    details.push(
      `${APP_SECRET} is not a repository secret, and ${environment}. \`factory setup\` stores ` +
        "it in that environment (a repository secret on a private repository of a Free plan).",
      ...jobs
        .filter((job) => job.passesKey && !job.factory)
        .map((job) => `${job.where}: not a Factory run, so it reads no environment secret.`),
    );
    fix = ["agent-kit factory setup"];
  }
  return result(ID, TITLE, "fail", `${there} is set and ${missing} is not.`, { details, fix });
}

/**
 * The resolve flow's run ends at its GitHub App setup check with neither half
 * set, so the job token that would push is never reached. A Factory resolve job
 * runs factory-resolve-reusable.yml, which is no pushing job here, and
 * `factory-client-id` reports its App.
 */
function neitherSet(repo, resolving) {
  return result(
    ID,
    TITLE,
    "fail",
    "A resolve Caller is set up and no GitHub App is: the App is required for the resolve flow.",
    {
      details: [
        ...resolving.map(
          (job) =>
            `${job.where}: its run ends at the GitHub App setup check and nothing is pushed.`,
        ),
        `Set ${APP_VARIABLE} and ${APP_SECRET}, and have the Caller pass both as app_id and ${APP_KEY_INPUT}.`,
      ],
      // No --body: gh prompts for the value, so it never lands in shell history.
      fix: [
        setCommand("variable", APP_VARIABLE, repo).cmd,
        setCommand("secret", APP_SECRET, repo).cmd,
      ],
    },
  );
}

/**
 * @param {{ repo: string, settings: ReturnType<typeof readAppSettings>,
 *   jobs: ReturnType<typeof pushingJobs>, unread?: string[], tag?: string }} opts
 */
export function checkGitHubApp(opts) {
  const { repo, settings, jobs, unread = [], tag } = opts;
  const { idSet, keySet, unknown, environmentOnly, orgNote } = settings;
  if (unknown) return result(ID, TITLE, "skip", unknown);
  if (!idSet && !keySet) {
    const resolving = jobs.filter((job) => job.stage === "resolve" && !job.factory);
    if (resolving.length) return neitherSet(repo, resolving);
    const implement = jobs.some((job) => job.stage === "implement" && !job.factory);
    return result(
      ID,
      TITLE,
      "pass",
      "No GitHub App of your own is set: the job token makes the pushes.",
      {
        details: implement
          ? [
              "Recommended where the implementer runs: with your App, CI starts on its pushes " +
                'without "Approve workflows to run"; without it, ci_workflow starts one workflow.',
            ]
          : [],
      },
    );
  }
  if (idSet !== keySet) return halfSet(repo, settings, jobs);
  const failed = [];
  const unpassed = [];
  const keyless = [];
  const unchecked = [...unread];
  const notes = [];
  for (const item of jobs) {
    const { where, passesId, passesKey, takes, hiddenWith, hiddenSecrets } = item;
    // With app_id and no key a run fails whatever an unread organization secret holds.
    const halfAnyway = Boolean(orgNote) && passesId && !passesKey;
    if (hiddenWith || hiddenSecrets) {
      unchecked.push(`${where}: not checked: ${hiddenWith ?? hiddenSecrets}.`);
    } else if (environmentOnly && !item.factory && takes("app_id") && !halfAnyway) {
      // The key resolves empty here: with app_id the run fails, without it the job token pushes.
      const cannot = `${where}: not a Factory run, so it reads no ${ENVIRONMENT} environment secret`;
      if (orgNote) unchecked.push(`${cannot}. ${orgNote}`);
      else if (passesId) keyless.push(`${cannot}: its runs fail with "GitHub App half set".`);
      else notes.push(`${cannot} and pushes with the job token.`);
    } else if (!takes("app_id")) {
      unpassed.push(`${where}: ${tag ?? "the pinned tag"}'s workflow takes no GitHub App.`);
    } else if (passesId && !passesKey) {
      failed.push(`${where}: passes app_id and not the ${APP_KEY_INPUT} secret; its runs fail.`);
    } else if (passesKey && !passesId) {
      failed.push(`${where}: passes the ${APP_KEY_INPUT} secret and not app_id; its runs fail.`);
    } else if (!passesId) {
      unpassed.push(
        `${where}: passes neither app_id (vars.${APP_VARIABLE}) nor the ${APP_KEY_INPUT} ` +
          `secret (secrets.${APP_SECRET}), so it pushes without your App.`,
      );
    }
  }
  if (failed.length) {
    return result(ID, TITLE, "fail", `${failed.length} Caller job(s) pass half of your App.`, {
      details: [...failed, ...keyless, ...unpassed, ...unchecked, ...notes],
    });
  }
  if (keyless.length) {
    return result(
      ID,
      TITLE,
      "warn",
      `${keyless.length} Caller job(s) cannot read your App's key.`,
      {
        details: [
          ...keyless,
          "Without app_id and app_private_key, such a job pushes with the job token.",
          ...unpassed,
          ...unchecked,
          ...notes,
        ],
      },
    );
  }
  if (unpassed.length) {
    return result(ID, TITLE, "warn", `${unpassed.length} Caller job(s) do not use your App.`, {
      details: [...unpassed, ...unchecked, ...notes],
    });
  }
  if (unchecked.length) {
    return result(ID, TITLE, "skip", "Some Caller jobs could not be read.", {
      details: [...unchecked, ...notes],
    });
  }
  const set = "The variable and the secret are set";
  let summary = `${set}; no Caller job pushes, so nothing uses them.`;
  if (jobs.length > notes.length) {
    const which = notes.length ? "Caller job that can use them" : "pushing Caller job";
    summary = `${set}, and each ${which} passes them.`;
  } else if (notes.length) {
    summary = `${set}; no Caller job uses them.`;
  }
  if (environmentOnly) {
    notes.push(
      `${APP_SECRET} is a ${ENVIRONMENT} environment secret: only a job that declares that ` +
        "environment reads it, as a Factory build's publish job does.",
    );
  }
  return result(ID, TITLE, "pass", summary, { details: notes });
}

/** Only meaningful once both halves are set. */
export function checkGitHubAppInstalled({ github, repo, owner, ownerType }) {
  const skip = (summary, details = []) =>
    result(INSTALLED_ID, INSTALLED_TITLE, "skip", summary, { details });
  if (ownerType !== "Organization") {
    return skip("GitHub does not show a personal account's app installations to a gh login.", [
      "Check https://github.com/settings/installations.",
    ]);
  }
  let id;
  let rows;
  try {
    id = readMode(github, repo, ownerType, APP_VARIABLE)?.trim();
    rows = github.getLines(
      `orgs/${owner}/installations`,
      '.installations[] | [(.app_id | tostring), (.client_id // ""), .repository_selection] | join(" ")',
    );
  } catch (err) {
    return skip(`Could not list ${owner}'s app installations: ${err.message}`);
  }
  if (!id) return skip(`Could not read ${APP_VARIABLE}'s value.`);
  const found = rows
    .map((row) => row.split(" "))
    .find(([app, client]) => [app, client].includes(id));
  const settings = `https://github.com/organizations/${owner}/settings/installations`;
  if (!found) {
    return result(
      INSTALLED_ID,
      INSTALLED_TITLE,
      "fail",
      `No app with the id in ${APP_VARIABLE} is installed on ${owner}.`,
      { details: [`Install your App on ${repo}: ${settings}`] },
    );
  }
  if (found[2] === "all") {
    return result(
      INSTALLED_ID,
      INSTALLED_TITLE,
      "pass",
      `Installed on all of ${owner}'s repositories.`,
    );
  }
  return skip(`Installed on selected ${owner} repositories; gh cannot see which.`, [
    `Check that ${repo} is selected: ${settings}`,
  ]);
}

/**
 * A note, never a warning or failure: no Stage pushes as the Claude GitHub App
 * any more, so one still installed can go. Only an organization's
 * installations are visible to a `gh` login, so a personal account, or a list
 * that cannot be read, gets no row.
 * @returns {object[]} one row when the App is installed, else none
 */
export function noteClaudeApp({ github, owner, ownerType }) {
  if (ownerType !== "Organization") return [];
  let rows;
  try {
    rows = github.getLines(
      `orgs/${owner}/installations`,
      '.installations[] | [.app_slug, .repository_selection] | join(" ")',
    );
  } catch {
    return [];
  }
  if (!rows.some((row) => row.split(" ")[0] === "claude")) return [];
  return [
    result(
      "claude-app-unused",
      "Claude GitHub App no longer needed",
      "pass",
      `The Claude GitHub App is installed on ${owner}, and no Stage uses it: you can remove it.`,
      { details: [`https://github.com/organizations/${owner}/settings/installations`] },
    ),
  ];
}
