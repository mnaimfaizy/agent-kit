// `agent-kit factory setup [--engine workflow|orchestrate] [--repo o/r]`
// (ADR 0043): the GitHub side of adopting the Factory. It needs a terminal and
// an admin `gh` login, refuses in CI, shows and confirms each write before it
// makes it, and can be run again: whatever is already there is left as it is.
// It never sets the Kill switch AGENT_KIT_FACTORY_ENABLED; that is the last
// step it prints.
//
// What it writes, in order: the labels, the pinned and locked Factory control issue, then
// (Workflow engine only) the GitHub App by the manifest flow with its key in
// the `factory-publish` environment secret (a repository secret on a private
// repository of a Free plan) and its client ID in a variable, then the
// default-branch ruleset from `.github/factory/ruleset.json`. On the
// Orchestrate engine it creates no App and no environment: it prints the PAT's
// permissions instead. Every write is in writes.mjs.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { command, sanitizeLine } from "../../checks/result.mjs";
import { askYesNo } from "../../prompt.mjs";
import { CONTROL_MARKER, RULESET_PATH } from "../init/blueprint.mjs";
import { openKitTag } from "../../kit-tag.mjs";
import { firstLine } from "../../exec.mjs";
import { createGitHub } from "../../github.mjs";
import { installUrl, runManifestFlow } from "./app.mjs";
import { labelsFor } from "./labels.mjs";
import * as read from "./reads.mjs";
import { secretPrompt } from "./secret-prompt.mjs";
import { ORCHESTRATE_STILL_TO_SET, stillToSet, threatPackLines } from "./still-to-set.mjs";
import {
  isSinkRepo,
  isTokenShaped,
  SINK_DOCS,
  SINK_TOKEN,
  SINK_TOKEN_SCOPE,
  SINK_VARIABLE,
} from "./sink.mjs";
import * as write from "./writes.mjs";

export const ENVIRONMENT = "factory-publish";
export const APP_VARIABLE = "AGENT_KIT_APP_ID";
export const BOT_VARIABLE = "AGENT_KIT_APP_BOT_ID";
export const APP_SECRET = "AGENT_KIT_APP_PRIVATE_KEY";
export const KILL_SWITCH = "AGENT_KIT_FACTORY_ENABLED";
export const CONTROL_TITLE = "Factory control";
const DOCS = "docs/factory/setup.md";
const HOST_DOCS = "docs/factory/host.md";
/**
 * The PAT's repository permissions, as the token form labels them: the name,
 * the access ("Read and write" or "Read-only"), and the read `doctor` and the
 * engine make to prove the token holds it (`{repo}` and `{branch}` filled in).
 * The one source: the docs list is generated from it (`factory-pat-permissions`,
 * ADR 0010) and every CLI string is built from it with `patPermissionsSummary`.
 */
export const PAT_PERMISSIONS = Object.freeze([
  ["Contents", "Read and write", "repos/{repo}/commits/{branch}"],
  ["Issues", "Read and write", "repos/{repo}/issues?per_page=1"],
  ["Pull requests", "Read and write", "repos/{repo}/pulls?per_page=1"],
  ["Commit statuses", "Read and write", "repos/{repo}/commits/{branch}/statuses?per_page=1"],
  ["Variables", "Read-only", "repos/{repo}/actions/variables?per_page=1"],
  [
    "Repository security advisories",
    "Read and write",
    "repos/{repo}/security-advisories?per_page=1",
  ],
]);

/** "A, B and C" (or just "A"). */
export const nameList = (names) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The permissions in one line: each access, with the names that hold it. */
export function patPermissionsSummary(permissions = PAT_PERMISSIONS) {
  const levels = [...new Set(permissions.map(([, level]) => level))];
  return levels
    .map(
      (level) =>
        `${nameList(permissions.filter(([, l]) => l === level).map(([name]) => name))}: ${level}`,
    )
    .join("; ");
}

const CONTROL_BODY = `${CONTROL_MARKER}
The Agent-kit Factory's control issue, pinned and locked to collaborators. It holds the Engine lease, the merge gate's trip marker and the daily-cap notices. Do not close it or edit this marker. See ${DOCS}.
`;

/** Whether the environment says this runs in CI. */
export const inCi = (env) =>
  ["CI", "GITHUB_ACTIONS", "BUILDKITE", "GITLAB_CI", "TF_BUILD", "JENKINS_URL"].some((k) => {
    const v = String(env[k] ?? "").toLowerCase();
    return v !== "" && v !== "0" && v !== "false";
  });

/** A ruleset file that setup may import, or why not. */
export function checkRulesetFile(text) {
  let ruleset;
  try {
    ruleset = JSON.parse(text);
  } catch {
    return { error: `${RULESET_PATH} is not JSON` };
  }
  if (typeof ruleset?.name !== "string" || !ruleset.name)
    return { error: `${RULESET_PATH} has no name` };
  if (Array.isArray(ruleset.bypass_actors) ? ruleset.bypass_actors.length : true) {
    return { error: `${RULESET_PATH} has bypass actors (a Factory ruleset has none)` };
  }
  const types = new Set((ruleset.rules ?? []).map((r) => r.type));
  const lacking = ["pull_request", "required_status_checks", "non_fast_forward", "deletion"].filter(
    (t) => !types.has(t),
  );
  if (lacking.length) return { error: `${RULESET_PATH} lacks the ${lacking.join(", ")} rule(s)` };
  if (/"context"\s*:\s*"factory\//i.test(text)) {
    return {
      error: `${RULESET_PATH} requires a factory/* context (the merge gate checks those itself)`,
    };
  }
  return { name: ruleset.name };
}

/**
 * @param {{
 *   runner: any, env: NodeJS.ProcessEnv, repo?: string, engine?: string, cwd: string,
 *   prompt: ((q: string) => Promise<string>) | null,
 *   promptSecret?: ((q: string) => Promise<string>) | null,
 *   appFlow?: typeof runManifestFlow, openTag?: typeof openKitTag, signal?: AbortSignal,
 *   out: (s: string) => void, err: (s: string) => void,
 * }} io
 * @returns {Promise<number>} 0 done, 1 a step failed or this login is no admin, 2 refused to start
 */
export async function runFactorySetup({
  runner,
  env,
  repo,
  engine = "workflow",
  cwd,
  prompt,
  promptSecret = secretPrompt(),
  appFlow = runManifestFlow,
  openTag = openKitTag,
  signal,
  out,
  err,
}) {
  if (!["workflow", "orchestrate"].includes(engine)) {
    err(`--engine takes workflow or orchestrate, got ${JSON.stringify(engine)}`);
    return 2;
  }
  if (inCi(env)) {
    err(
      "agent-kit factory setup: refusing to run in CI. It writes repository settings and needs a person: run it in a terminal.",
    );
    return 2;
  }
  if (!prompt) {
    err(
      "agent-kit factory setup: there is no terminal to confirm on. Run it in a terminal; it asks before each write.",
    );
    return 2;
  }
  const ask = (q) => askYesNo(prompt, q);
  const gh = async (args, stdin) => {
    if (stdin !== undefined && !runner.start) {
      // A value that must travel on stdin is never dropped or put in an argument.
      return { status: 1, stdout: "", stderr: "this runner cannot pass a secret on stdin" };
    }
    if (stdin !== undefined) {
      const r = await runner.start("gh", args, { cwd, stdin });
      return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
    }
    const r = runner("gh", args, { cwd });
    return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
  };

  let info;
  try {
    info = await read.readRepo(gh, repo);
  } catch (e) {
    err(`agent-kit factory setup: ${e.message}`);
    return 1;
  }
  out(`Factory setup for ${info.repo} (${engine} engine).`);
  if (!info.admin) {
    err(
      `agent-kit factory setup: this gh login is not an admin on ${info.repo}. Sign in as one (gh auth login) and run it again.`,
    );
    return 1;
  }
  const slug = info.repo;
  let failed = 0;
  const skipped = [];
  const line = (s) => out(sanitizeLine(s));

  /** Show what a write will do, ask, run it. Returns "done", "skipped" or "failed". */
  async function step(title, lines, run) {
    out("");
    line(`${title}:`);
    for (const l of lines) line(`  ${l}`);
    if (!(await ask("Go ahead? [y/N] "))) {
      skipped.push(title);
      out("Skipped.");
      return "skipped";
    }
    const r = await run();
    if (r.ok) {
      out("Done.");
      return "done";
    }
    failed += 1;
    line(`FAILED  ${r.reason}`);
    return "failed";
  }

  try {
    // Labels.
    const have = await read.readLabels(gh, slug);
    const ciRepair = await read.readCiRepairEnabled(gh, slug, info.defaultBranch);
    const missing = labelsFor({ ciRepair }).filter((l) => !have.has(l.name));
    if (!missing.length) out("\nLabels: all present.");
    else {
      await step(
        "Create labels",
        missing.map((l) => l.name),
        async () => {
          for (const label of missing) {
            const r = await write.createLabel(gh, slug, label);
            if (!r.ok) return r;
          }
          return { ok: true };
        },
      );
    }

    // The pinned control issue.
    let control = await read.readControlIssue(gh, slug);
    if (control === null) {
      const r = await step(
        "Create the Factory control issue",
        [`title ${CONTROL_TITLE}, with the marker ${CONTROL_MARKER}`],
        async () => {
          const made = await write.createControlIssue(gh, slug, {
            title: CONTROL_TITLE,
            body: CONTROL_BODY,
          });
          if (made.ok) control = made.number;
          return made;
        },
      );
      if (r === "done") out(`Control issue: #${control}.`);
    } else out(`\nControl issue: #${control} exists.`);
    if (control !== null) {
      if (await read.readIssueLocked(gh, slug, control)) out("Control issue: locked.");
      else
        await step(
          `Lock the control issue #${control} to collaborators`,
          [
            "gh api --method PUT .../lock: only people with write access can comment (the issue holds the lease and the trip marker)",
          ],
          () => write.lockIssue(gh, slug, control),
        );
      if ((await read.readPinned(gh, slug)).includes(control)) out("Control issue: pinned.");
      else
        await step(`Pin the control issue #${control}`, ["gh issue pin"], () =>
          write.pinIssue(gh, slug, control),
        );
    }

    if (engine === "workflow") await appStep();
    else printPat();

    try {
      await recordsStep();
    } catch (e) {
      // An optional offer never stops the ruleset step.
      line(`\nRun Records: skipped, ${e.message}`);
    }

    // The ruleset.
    await rulesetStep();

    // The last thing before the result: what each Stage still lacks, as doctor would say.
    stillToSetStep();
  } catch (e) {
    err(`agent-kit factory setup: ${e.message}`);
    return 1;
  }

  // The Dispatcher recognises the Factory's own App by its bot's numeric user ID (#640).
  function printBotIdByHand(slugName) {
    out(
      `The Dispatcher needs ${BOT_VARIABLE}, the App bot's user ID, to wake on the App's merges. Set it by hand:`,
    );
    out(`  $ gh api users/${slugName}%5Bbot%5D --jq .id`);
    out(`  $ gh variable set ${BOT_VARIABLE} --repo ${slug} --body <that id>`);
  }

  async function appStep() {
    const variables = await read.readVariableNames(gh, slug);
    const envExists = await read.readEnvironmentExists(gh, slug, ENVIRONMENT);
    const inEnv = envExists
      ? (await read.readSecretNames(gh, slug, ENVIRONMENT)).has(APP_SECRET)
      : false;
    const inRepo = (await read.readSecretNames(gh, slug)).has(APP_SECRET);
    if (
      envExists &&
      (await read.readEnvironmentBlocksBranch(gh, slug, ENVIRONMENT, info.defaultBranch))
    ) {
      out("");
      line(
        `WARNING  ${ENVIRONMENT} does not let ${info.defaultBranch} deploy: add ${info.defaultBranch} to its deployment branches, or the build cannot push and the gate cannot merge.`,
      );
    }
    if (variables.has(APP_VARIABLE) && (inEnv || inRepo)) {
      out(
        `\nApp: ${APP_VARIABLE} and ${APP_SECRET} (${inEnv ? `environment ${ENVIRONMENT}` : "repository secret"}) are set; left as they are.`,
      );
      if (!variables.has(BOT_VARIABLE)) {
        // The App's slug is not recorded anywhere setup can read: point to where it is shown.
        const apps = info.inOrganization
          ? `https://${info.host}/organizations/${info.owner}/settings/apps`
          : `https://${info.host}/settings/apps`;
        out(
          `The App's slug is in its page's address, ${apps}/<app-slug>: open the App from ${apps}.`,
        );
        printBotIdByHand("<app-slug>");
      }
      return;
    }
    if (variables.has(APP_VARIABLE) || inEnv || inRepo) {
      out(
        `\nApp: only part of it is set (${[variables.has(APP_VARIABLE) && APP_VARIABLE, (inEnv || inRepo) && APP_SECRET].filter(Boolean).join(", ")}). Delete it, or set the rest by hand, then run this again. Left as it is.`,
      );
      return;
    }
    // One question per write, all before the App exists: its key is shown once
    // and cannot be fetched again, so nothing may stay undecided afterwards.
    out("");
    line(
      `The GitHub App: Contents and Pull requests write, Workflows off, installed on ${slug} only.`,
    );
    line(
      `It opens one page on 127.0.0.1 that sends GitHub the App manifest; you click Create there, then install the App.`,
    );
    const useEnv = !envExists
      ? await ask(
          `Create the environment ${ENVIRONMENT}, limited to ${info.defaultBranch}, for the App's key? [y/N] `,
        )
      : true;
    if (!useEnv) {
      skipped.push("App");
      return out("Skipped the App: it needs the key's home first.");
    }
    if (!(await ask(`Store the App's key as ${APP_SECRET} (never printed)? [y/N] `))) {
      skipped.push("App key");
      return out("Skipped the App: its key would have nowhere to go.");
    }
    if (
      !(await ask(
        `Set the repository variable ${APP_VARIABLE} to the App's client ID (and ${BOT_VARIABLE} to its bot's user ID)? [y/N] `,
      ))
    ) {
      skipped.push("App client ID");
      return out("Skipped the App: its client ID would have nowhere to go.");
    }
    if (!(await ask("Create the App now (you click Create on GitHub)? [y/N] "))) {
      skipped.push("App");
      return out("Skipped the App.");
    }

    let scope = envExists ? ENVIRONMENT : null;
    if (!envExists) {
      const made = await write.createEnvironment(gh, slug, {
        name: ENVIRONMENT,
        branch: info.defaultBranch,
      });
      if (made.ok) scope = ENVIRONMENT;
      else if (made.unlimited) {
        // A second run finds the environment and does not retry the limit.
        failed += 1;
        line(`FAILED  ${made.reason}`);
        return out(
          `The environment ${ENVIRONMENT} exists with no branch allowed: add ${info.defaultBranch} to its deployment branches, or delete the environment, before running this again.`,
        );
      } else if (info.private) {
        line(`${made.reason}`);
        out(
          "An environment's secrets need a paid plan on a private repository. The key can go in a repository secret instead.",
        );
        if (!(await ask("Store the key as a repository secret instead? [y/N] "))) {
          skipped.push("App");
          return out("Skipped the App.");
        }
      } else {
        failed += 1;
        return line(`FAILED  ${made.reason}`);
      }
    }
    let created;
    try {
      created = await appFlow({
        repoInfo: info,
        announce: (url) => {
          out("");
          out(`Open this page in your browser and click Create: ${url}`);
          out("Waiting for GitHub...");
        },
        signal,
      });
    } catch (e) {
      failed += 1;
      return line(`FAILED  the App was not created: ${e.message}`);
    }
    const converted = await write.convertManifest(gh, created.code);
    if (!converted.ok) {
      failed += 1;
      return line(`FAILED  ${converted.reason}`);
    }
    const app = converted.app;
    out(`Created the App ${app.slug}.`);
    const key = await write.setSecret(gh, slug, { name: APP_SECRET, value: app.pem, env: scope });
    if (!key.ok) {
      failed += 1;
      line(`FAILED  ${key.reason}`);
      out(
        `The App ${app.slug} exists but its key was not stored. Delete it at https://${info.host}/settings/apps/${app.slug}/advanced and run this again.`,
      );
      return;
    }
    out(
      `Stored ${APP_SECRET} in ${scope ? `the ${scope} environment` : "the repository's secrets"}.`,
    );
    const variable = await write.setVariable(gh, slug, { name: APP_VARIABLE, value: app.clientId });
    if (!variable.ok) {
      failed += 1;
      return line(`FAILED  ${variable.reason} (set it by hand to ${app.clientId})`);
    }
    out(`Set ${APP_VARIABLE}.`);
    const botId = await read.readBotId(gh, app.slug);
    const botVariable = botId
      ? await write.setVariable(gh, slug, { name: BOT_VARIABLE, value: botId })
      : { ok: false, reason: `GitHub gave no user ID for ${app.slug}[bot]` };
    if (botVariable.ok) out(`Set ${BOT_VARIABLE}.`);
    else {
      // GitHub giving no ID is a note; a refused write is a failure, as for the client ID.
      if (botId) {
        failed += 1;
        line(`FAILED  ${botVariable.reason}`);
      } else line(`NOTE  ${botVariable.reason}`);
      printBotIdByHand(app.slug);
    }
    out("");
    out(`Install the App on ${slug} only: ${installUrl({ host: info.host, slug: app.slug })}`);
    if (!(await ask("Have you installed it? [y/N] "))) {
      skipped.push("App installation");
      out("Install it before turning the Factory on: the build cannot push without it.");
    }
  }

  function printPat() {
    out("");
    out("Orchestrate engine: no App and no environment. Make the engine a fine-grained PAT:");
    line(`  1. Create it at https://${info.host}/settings/personal-access-tokens/new`);
    line(`  2. Repository access: Only select repositories, and select ${slug} alone.`);
    out("  3. Repository permissions, and nothing else:");
    for (const [name, level] of PAT_PERMISSIONS) out(`       ${name}: ${level}`);
    out("  4. Give it to `factory run` as AGENT_KIT_GITHUB_TOKEN: the token itself, or an");
    out("     op:// reference read with `op read`. Never `gh auth token`.");
    out(`  5. Run it unattended from the host recipe: ${HOST_DOCS}`);
  }

  /**
   * The optional Run Record sink (#680). The Workflow engine's record job reads a repository
   * variable and a repository secret, so setup can set them. The Orchestrate engine reads the
   * same two names from its own environment: a repository setting does nothing for it, so setup
   * prints the names instead. Declining is a normal outcome: it is not "skipped".
   */
  async function recordsStep() {
    if (engine === "orchestrate") {
      out("");
      line(
        `Run Records (optional): the engine reads ${SINK_VARIABLE} (a private repository, owner/name) and ${SINK_TOKEN} (${SINK_TOKEN_SCOPE}) from its own environment when \`factory run\` starts, not from repository settings, so setup sets neither. With either unset it keeps no Run Record. ${SINK_DOCS}`,
      );
      return;
    }
    const variables = await read.readVariableNames(gh, slug);
    const secrets = await read.readSecretNames(gh, slug);
    // An organization's shared values count, as they do for the record job and for doctor.
    let orgUnreadable = false;
    if (info.inOrganization) {
      const orgVariables = await read.readOrgNames(gh, slug, "variable");
      const orgSecrets = await read.readOrgNames(gh, slug, "secret");
      orgUnreadable = orgVariables.unreadable || orgSecrets.unreadable;
      for (const n of orgVariables.names) variables.add(n);
      for (const n of orgSecrets.names) secrets.add(n);
    }
    const hasSink = variables.has(SINK_VARIABLE);
    const hasToken = secrets.has(SINK_TOKEN);
    const orgNote = orgUnreadable
      ? " (the organization's shared settings could not be read, so one may be set there)"
      : "";
    if (hasSink && hasToken) {
      return out(
        `\nRun Records: ${SINK_VARIABLE} and ${SINK_TOKEN} are set for ${slug} (on it or by its organization); left as they are.`,
      );
    }
    if (hasSink || hasToken) {
      out("");
      line(
        `Run Records: only ${hasSink ? SINK_VARIABLE : SINK_TOKEN} is set for ${slug}${orgNote}, so the record job keeps no Run Record while the other is missing. Left as it is; to set the other on the repository by hand:`,
      );
      out(
        hasSink
          ? `  $ ${command("gh", "secret", "set", SINK_TOKEN, "--repo", slug)}   (gh asks for the value)`
          : `  $ ${command("gh", "variable", "set", SINK_VARIABLE, "--repo", slug, "--body", "<owner/name>")}`,
      );
      return;
    }
    if (
      !(await ask(
        `Keep Run Records, in a private repository you name (optional; ${SINK_DOCS})${orgNote}? [y/N] `,
      ))
    ) {
      return;
    }
    const answer = String((await prompt("Sink repository (owner/name, private): ")) ?? "").trim();
    if (answer === "") return out("No sink repository given: Run Records not set up.");
    if (!isSinkRepo(answer)) {
      return line(
        `Run Records: ${JSON.stringify(answer.slice(0, 60))} is not an owner/name. Nothing was set.`,
      );
    }
    const sink = await read.readSink(gh, answer);
    if (sink.status === "missing") {
      return line(
        `Run Records: ${answer} does not exist, or this gh login cannot see it. Nothing was set.`,
      );
    }
    if (sink.status === "error") {
      return line(`Run Records: could not read ${answer}: ${sink.reason}. Nothing was set.`);
    }
    if (sink.status === "public") {
      return line(
        `Run Records: ${sink.repo} is public, and the record job refuses a public sink. Make it private or name another. Nothing was set.`,
      );
    }
    const token = (...rest) => command("gh", "secret", "set", SINK_TOKEN, "--repo", slug, ...rest);
    const variable = command(
      "gh",
      "variable",
      "set",
      SINK_VARIABLE,
      "--repo",
      slug,
      "--body",
      sink.repo,
    );
    out("");
    line(`Run Records into ${sink.repo} (private):`);
    line(`  the secret ${SINK_TOKEN} on ${slug}: ${SINK_TOKEN_SCOPE}`);
    line(`  the variable ${SINK_VARIABLE} on ${slug}: ${sink.repo}`);
    line("  A value set on the repository overrides one set by the organization.");
    if (!promptSecret) {
      out("This terminal cannot hide what you type, so setup sets nothing. Run both yourself:");
      out(`  $ ${token()}   (gh asks for the value)`);
      return out(`  $ ${variable}`);
    }
    if (!(await ask("Go ahead? [y/N] "))) return out("Skipped.");
    const typed = String(
      (await promptSecret(`The token for ${sink.repo} (hidden; Enter to skip): `)) ?? "",
    );
    if (typed === "") return out("No token given: Run Records not set up. Nothing was set.");
    if (!isTokenShaped(typed)) {
      return line(
        "Run Records: that is not a token (it must be one line, with no spaces). Nothing was set.",
      );
    }
    const stored = await write.setSecret(gh, slug, { name: SINK_TOKEN, value: typed });
    if (!stored.ok) {
      failed += 1;
      return line(`FAILED  ${stored.reason}`);
    }
    out(`Stored ${SINK_TOKEN} on ${slug}.`);
    const set = await write.setVariable(gh, slug, { name: SINK_VARIABLE, value: sink.repo });
    if (!set.ok) {
      failed += 1;
      line(`FAILED  ${set.reason}`);
      return line(
        `${SINK_TOKEN} is set, but ${SINK_VARIABLE} was refused, so no Run Record is kept yet. Set it by hand: ${variable}`,
      );
    }
    out(`Set ${SINK_VARIABLE}. Run Records go to ${sink.repo}.`);
  }

  /**
   * The "still to set" list (#681): which Factory Stage still lacks a model key, and the security
   * Stage its advisories token, built from doctor's own resolution (still-to-set.mjs). It only
   * reads names and never asks for a key's value; a login that cannot list secrets is said so.
   * Like the Run Record offer, it never stops the steps after it.
   */
  function stillToSetStep() {
    out("");
    let lines;
    if (engine === "orchestrate") {
      lines = ORCHESTRATE_STILL_TO_SET;
      try {
        lines = [
          ...lines,
          ...threatPackLines({
            github: createGitHub(runner, { cwd, hostname: info.host ?? null }),
            repo: info.repo,
            defaultBranch: info.defaultBranch,
            engine,
            callers: [],
          }),
        ];
      } catch (e) {
        lines = [
          ...lines,
          `  security: not checked: the Threat pack was not read (${firstLine(e.message)})`,
        ];
      }
    } else {
      try {
        lines = stillToSet({ runner, cwd, info, env, openTag });
      } catch (e) {
        lines = [`Still to set: not checked, ${e.message}. Run agent-kit doctor.`];
      }
    }
    for (const l of lines) line(l);
  }

  async function rulesetStep() {
    let root = cwd;
    const top = runner("git", ["-C", cwd, "rev-parse", "--show-toplevel"]);
    if (top.status === 0) root = String(top.stdout).trim();
    const file = join(root, RULESET_PATH);
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      out(
        `\nRuleset: no ${RULESET_PATH} here. Run \`agent-kit init --factory\` first, then this again.`,
      );
      return;
    }
    const checked = checkRulesetFile(text);
    if (checked.error) {
      failed += 1;
      return line(`\nFAILED  Ruleset: ${checked.error}`);
    }
    if ((await read.readRulesetNames(gh, slug)).has(checked.name)) {
      return out(`\nRuleset: "${checked.name}" exists; left as it is.`);
    }
    await step(
      "Import the default-branch ruleset",
      [
        `${RULESET_PATH} as "${checked.name}": pull requests and your CI required, no force-push, no deletion, no bypass`,
      ],
      () => write.createRuleset(gh, slug, { file }),
    );
  }

  out("");
  if (skipped.length) out(`Skipped: ${skipped.join(", ")}. Run this again to do them.`);
  if (failed) {
    out(
      `Result: ${failed} step(s) failed (exit 1). Run this again after fixing them: it leaves what is done.`,
    );
  } else {
    out("Result: done. Nothing here turned the Factory on.");
  }
  out("");
  out(
    `Last, only when you have reviewed and pushed ${engine === "workflow" ? "the Callers" : "the blueprint files"}, turn the Factory on (the Kill switch; no agent-kit command ever sets it):`,
  );
  out(`  $ ${command("gh", "variable", "set", KILL_SWITCH, "--body", "true")}`);
  return failed ? 1 : 0;
}
