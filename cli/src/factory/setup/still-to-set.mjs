// The "still to set" list (#681): for each Factory Stage, the model credential its resolved harness
// needs and whether the repository holds it, and the advisories token the security Stage needs.
// `factory setup` ends with it and the live-run wizard prints it, so the list is built here once,
// from doctor's own pieces: the same Caller parsing (`readWorkflows`), the same pinned-tag harness
// facts, the same variable chain evaluation (`factoryStageNeeds`, the judgement `stage-credential`
// makes) and the same requirement derivation (`deriveRequirements`, which is where the advisories
// token rule lives). Setup and doctor cannot disagree.
//
// Read-only: it lists secret and variable names through `gh api` GETs and never reads, asks for or
// handles a key's value. A login that cannot list secrets is said so, never guessed at.
//
//   node cli/src/factory/setup/still-to-set.mjs [--repo owner/name]
//
// prints the list for the repository checked out in the current folder (the wizard's way in).

import { pathToFileURL } from "node:url";

import { readWorkflows } from "../../callers.mjs";
import { checkPins } from "../../checks/pins.mjs";
import { REPO_PATTERN, sanitizeLine } from "../../checks/result.mjs";
import { deriveRequirements, listNames, setCommand } from "../../checks/secrets-and-variables.mjs";
import { factoryStageNeeds, readHarnessFacts } from "../../checks/stages.mjs";
import { firstLine, systemRunner } from "../../exec.mjs";
import { createGitHub } from "../../github.mjs";
import { openKitTag, serverFromEnv } from "../../kit-tag.mjs";
import { threatPackStatus } from "../security/threat-pack.mjs";

const HEADING = "Still to set";

/** What a login that is not asked for a value does: the command `gh` prompts the value for. */
const setLine = (name, repo) => {
  const wanted = setCommand("secret", name, repo);
  return wanted.cmd ? `    $ ${wanted.cmd}   (gh asks for the value)` : `    ${wanted.note}`;
};

/**
 * The Threat pack's line (#804), from the judgement doctor's `factory-threat-pack` check makes:
 * empty when the pack is on the trusted branch or no Factory security Stage runs here.
 * @param {{ github: object, repo: string, defaultBranch?: string, engine: string, callers: any[] }} io
 * @returns {string[]}
 */
export function threatPackLines({ github, repo, defaultBranch, engine, callers }) {
  if (!defaultBranch) {
    return [
      "  security: not checked: the default branch is not known, so the Threat pack was not read",
    ];
  }
  const status = threatPackStatus({ github, repo, defaultBranch, engine, callers });
  if (!status.applies) return [];
  if ("unknown" in status) {
    return [
      `  security: not checked: the Threat pack could not be read on ${status.branch} (${status.unknown})`,
    ];
  }
  if (!status.missing.length) return [];
  return [
    `  security: the Threat pack is not on ${status.branch}: ${status.missing.join(", ")} (agent-kit init --factory writes starters; commit them before the first task, or the security Stage pauses with "needs threat pack")`,
  ];
}

/**
 * The list, as lines of text.
 * @param {{ runner: Function, cwd: string, info: { repo: string, owner: string, ownerType?: string,
 *   host?: string, inOrganization?: boolean, defaultBranch?: string }, env?: Record<string, string | undefined>,
 *   openTag?: typeof openKitTag }} io
 * @returns {string[]}
 */
export function stillToSet({ runner, cwd, info, env = {}, openTag = openKitTag }) {
  const { repo } = info;
  const note = (why) => [
    `${HEADING}: not checked, ${why}. Nothing is guessed: run agent-kit doctor.`,
  ];
  let root = cwd;
  const top = runner("git", ["-C", cwd, "rev-parse", "--show-toplevel"]);
  if (top.status === 0) root = String(top.stdout).trim();

  let workflows;
  try {
    workflows = readWorkflows(root);
  } catch (err) {
    return note(`the Callers could not be read (${firstLine(err.message)})`);
  }
  const { files, callers } = workflows;
  const pins = checkPins(files);
  if (!pins.tag) {
    return note(
      "no single Agent-kit tag is pinned in .github/workflows/ (agent-kit doctor says why)",
    );
  }
  let snapshot;
  try {
    snapshot = openTag({
      runner,
      repo: pins.repo,
      tag: pins.tag,
      serverUrl: info.host ? `https://${info.host}` : serverFromEnv(env),
      forDeletion: false,
    });
  } catch (err) {
    return note(`the pinned tag ${pins.tag} could not be opened (${firstLine(err.message)})`);
  }
  try {
    let facts;
    try {
      facts = readHarnessFacts(snapshot);
    } catch (err) {
      return note(`${pins.tag}'s harness facts could not be read (${firstLine(err.message)})`);
    }
    if (facts === null) {
      return note(`${pins.tag} predates harness choice, so each Stage runs claude-code`);
    }
    const github = createGitHub(runner, { cwd, hostname: info.host ?? null });
    const ownerType = info.ownerType ?? (info.inOrganization ? "Organization" : "User");
    const needs = factoryStageNeeds({ github, repo, ownerType, callers, facts });
    if (!needs.listed) {
      return note(
        `${needs.reason}: this gh login may not list secrets (only an admin can), so which are missing is not known`,
      );
    }
    const requirements = deriveRequirements(callers, (file) =>
      snapshot.readFile(`.github/workflows/${file}`),
    );
    const names = listNames(github, repo, "secret", ownerType).names;
    const lines = [];
    const missing = needs.stages.filter((s) => s.status === "missing");
    for (const stage of missing) {
      const accepted = stage.accepted ? ` needs ${stage.accepted.join(" or ")}` : "";
      lines.push(
        `  ${stage.stage}: harness ${stage.harness ?? "unknown"} (${stage.source})${accepted || `: ${stage.text}`}`,
      );
      if (stage.secret) lines.push(setLine(stage.secret, repo));
    }
    // The advisories token of a Factory security Caller: required by doctor's own rule.
    for (const want of requirements.secrets.filter((x) => x.holds)) {
      if (want.names.some((n) => names.has(n.toUpperCase()))) continue;
      if (needs.orgNote) {
        // It may be an organization secret this login cannot list: not known, so not guessed.
        lines.push(
          `  security: not checked: ${want.names.join(" or ")} is not among the secrets this login could list`,
        );
        continue;
      }
      lines.push(
        `  security: the advisories token ${want.names.join(" or ")} is not set: the Factory's security Stage holds every audit without it (a token with repository security advisories write)`,
      );
      lines.push(setLine(want.names[0], repo));
    }
    for (const problem of requirements.problems.filter((p) => /advisories_token/.test(p))) {
      lines.push(`  security: ${problem}`);
    }
    lines.push(
      ...threatPackLines({
        github,
        repo,
        defaultBranch: info.defaultBranch,
        engine: "workflow",
        callers,
      }),
    );
    const unchecked = needs.stages.filter((s) => s.status === "unchecked");
    for (const stage of unchecked) lines.push(`  ${stage.stage}: not checked: ${stage.text}`);
    if (needs.orgNote) lines.push(`  ${needs.orgNote}`);
    if (needs.stages.length === 0) {
      return [
        `${HEADING}: no Caller job runs a Stage with factory: true, so there is nothing to list (agent-kit init --factory writes them).`,
      ];
    }
    if (lines.length === 0) {
      return [
        `${HEADING}: nothing. Each Factory Stage has its model credential, and the security Stage its advisories token and the Threat pack.`,
      ];
    }
    return [
      `${HEADING} (read from your Callers at ${pins.tag}, as agent-kit doctor reads them; setup never asks for a key's value):`,
      ...lines,
    ];
  } finally {
    snapshot.cleanup?.();
  }
}

/** The Orchestrate engine's version of the list: its keys are its environment's, checked at start-up. */
export const ORCHESTRATE_STILL_TO_SET = [
  `${HEADING}: on the Orchestrate engine the model keys are not repository secrets. \`factory run\` reads them from its own environment and, before its first Claim, refuses to start naming each Stage (plan, build, review, security) whose harness has no key there. The security Stage also needs the Threat pack (security/threat-model.md and security/findings-ledger.md) on the default branch.`,
];

/** Run as a script: print the list for the repository in the current folder. */
async function main(argv) {
  const at = argv.indexOf("--repo");
  const repoArg = at >= 0 ? argv[at + 1] : undefined;
  if (repoArg !== undefined && !REPO_PATTERN.test(repoArg)) {
    process.stderr.write(
      `still-to-set: --repo must be owner/name, got ${JSON.stringify(repoArg)}\n`,
    );
    return 2;
  }
  const cwd = process.cwd();
  const github = createGitHub(systemRunner, { cwd });
  let info;
  try {
    info = github.repoInfo(repoArg);
  } catch (err) {
    process.stderr.write(
      `still-to-set: gh could not read the repository (${firstLine(err.message)})\n`,
    );
    return 1;
  }
  for (const line of stillToSet({ runner: systemRunner, cwd, info, env: process.env })) {
    process.stdout.write(`${sanitizeLine(line)}\n`);
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2));
}
