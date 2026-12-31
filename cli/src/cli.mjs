// Argument parsing and dispatch. Exit codes: 0 ok, 1 a check failed (a warning
// under --strict, a refused tag, change or deep-scan, a failed sandbox step or
// Stage), 2 usage error (no terminal for an answer too), 3 a deep-scan or stage
// limit stopped the run (report copied out, sandbox torn down), 20 Reporting
// eligibility or the Start proof refused before anything ran, 130 or 143 SIGINT
// or SIGTERM (likewise). `security publish`: 3 a later call may complete the
// delivery or it may wait for a person, 4 it waits. `publish-local`: 1 every
// refusal, usage too, 3 a request is open or waits for a person, never 2 or 4.

import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { parseArgs } from "node:util";
import { runDeepScan } from "./deep-scan.mjs";
import { runFactoryDashboard } from "./factory/dashboard/command.mjs";
import { runFactoryReport } from "./factory/report/command.mjs";
import { parseDuration, runFactoryRun } from "./factory/run/command.mjs";
import { patPermissionsSummary, runFactorySetup } from "./factory/setup/command.mjs";
import { readLock, stateDirOf } from "./factory/engine/lockfile.mjs";
import { runFactoryStop } from "./factory/stop/command.mjs";
import { runFactorySweep } from "./factory/sweep/command.mjs";
import { formatReport, runDoctor } from "./doctor.mjs";
import { runHarnessTest } from "./harness-test.mjs";
import { watchStarter } from "./host-starter.mjs";
import { REPO_PATTERN, sanitizeLine } from "./checks/result.mjs";
import { runnerFor } from "./exec.mjs";
import { askYesNo } from "./prompt.mjs";
import { CLI_VERSION, isReleaseTag } from "./tags.mjs";
import { runInit } from "./init.mjs";
import { PR_OPEN_OPTIONS } from "./pull-request/command.mjs";
import { runPrOpen } from "./pull-request/local.mjs";
import { runCommit } from "./commit/command.mjs";
import { runRecoveryPlan } from "./recovery/command.mjs";
import { PUBLISH_LOCAL_OPTIONS, runPublishLocal } from "./security/local-publisher.mjs";
import { PUBLISH_OPTIONS, runSecurityPublish } from "./security/publisher.mjs";
import { runStartCheck, START_CHECK_OPTIONS } from "./security/start-proof.mjs";
import { runStage, STAGE_COMMANDS } from "./stage.mjs";
import { parseSkillsFor } from "./skill-links.mjs";
import { runUpgrade } from "./upgrade.mjs";

export const VERSION = CLI_VERSION;

/** What stops `security publish-local` between two steps, and never in one. */
const STOP_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"];

/** Wrap `text` to `width` columns; lines after the first start with `indent` spaces. */
function wrapHelp(text, indent, width) {
  const lines = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width - 0) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  lines.push(line);
  return lines.join(`\n${" ".repeat(indent)}`);
}

const USAGE = `Usage: agent-kit <command> [options]

Commands:
  init       Adopt Agent-kit from a tag: copy the Kit-owned paths, write a
             Caller per flow with your answers filled in, the Threat pack
             skeleton and .github/dependabot.yml, then print the GitHub-side
             steps as gh commands. Local files only.
  doctor     Read-only checks of this repository against the Agent-kit tag
             its Callers pin. Never changes anything.
  upgrade    Move this repository to another Agent-kit tag: replace the
             Kit-owned paths, rewrite the uses: pins, print the examples/
             diff, then run doctor's file and pin checks. Local files only.
  deep-scan  Run a Deep scan of this repository's own code in a sandbox.
             Reads the Scan recipe as committed on the default branch and
             validates it, refuses a GitHub token in its environment or a
             committed .env, reads the deep procedure and the Threat pack
             from the same branch and the API key (--credential-from),
             chooses a sandbox runtime from the host or refuses (no
             override), then runs the sandbox: image, copy-in of the
             default branch's tip, setup with egress only to the recipe's
             registries, network cut, the real harness behind a
             key-injecting model proxy on this machine (its only route
             out), copy-out of the report only, and teardown. Every run
             is bounded by wall clocks, a turn limit and a token cap.
             With --verify <file> --ref <ref>, a local-only
             Verification run: does a fix hold for known findings?
  stage      Run one CI Stage in the same sandbox, as the reusable
              workflows do: stage audit, the static security audit, stage
              plan, the plan of an issue, stage review, the pull request
              review, stage implement, the implementer, stage
              review-response, the Review responder, stage resolve,
              the conflict resolver, or stage ci-repair, the CI repairer.
              Copies the checked-out commit in, hands the harness the brief it is given, and writes the
              Stage result and the raw transcript to private files.
              Writes nothing to GitHub.
  factory    factory setup: the GitHub side of adopting the Factory (after
             init --factory): labels, the pinned and locked control issue, the App and
             its key, an optional Run Record sink (Workflow engine), the ruleset.
             Asks before each write.
             factory sweep: one sweep of this repository's factory issues,
             the same sweep the factory-dispatcher workflow runs. With the
             Kill switch AGENT_KIT_FACTORY_ENABLED exactly true, it claims each
             queued, ready-for-agent issue (a Claim comment, read back), sets
             factory:planning and starts that Stage's Caller; a queued issue
             without ready-for-agent goes to factory:needs-decision. Otherwise
             it changes nothing. The Kill switch is read from the environment,
             else from the repository's variables.
             factory report: how the Factory is doing, from the tracker alone
             and your own gh login: merge rate, first-pass success, lead time,
             escalation and revert rates and tokens per merged pull request,
             by Risk tier; the Rollout phase your config matches and whether
             the next bar is met. Reads only; posts nothing.
             factory dashboard: a read-only page on 127.0.0.1 for one
             repository, from the tracker alone and a read-only token: what is
             running now (live and overdue Claims, pending Stage checks, the
             Engine lease or the Kill switch), today against the Daily cap,
             recent pauses, refusals and escalations, and the report's
             analytics. Polls and pushes changes to the page; --once writes
             one HTML file instead. Posts nothing.
             factory stop: stops the Factory at once, as gh run cancel would:
             cancels every queued or running run of the Dispatcher and the
             Stage Callers. Releases no Claim; never sets the Kill switch.
             On a machine running factory run it also asks that engine to drain.
             factory run: the Orchestrate engine (preview): the same sweep, run
             from this machine in a loop, with Stages in Launcher sandboxes.
             Needs AGENT_KIT_GITHUB_TOKEN (a fine-grained token for this one
             repository, or an op:// reference) and a model key.
  commit     Agent-kit maintainers: validate staged paths and the message,
             then commit with installed hooks (--message-file <path>).
             Consumers: see https://github.com/mnaimfaizy/agent-kit/blob/main/docs/patterns/commit-pipeline.md
  recovery   recovery plan: after the implement workflow's verify failed, the one
             report on the issue of what CI recovery would do, with the job's
             own GitHub token. Runs no agent and pushes nothing; reports nothing
             unless the repository variable AGENT_KIT_CI_RECOVERY_ENABLED is true.
  pr         pr open: push the checked-out branch and open its pull request,
             or update the one already open, with your own gh login. Refuses
             a --merge-base that is not the branch's, a body without the one
             section shape and its **Reversible:** line, and a label not on
             the allowlist in .github/agent-kit/pull-request.yml. Requests a
             reviewer only with --reviewer; never runs git push --force.
  harness    harness test custom:<name>: run the live probe suite on your
             own Custom harness file, against a stub model, in the real
             sandbox under gVisor. The first half of a Proving run. It needs
             no model credential.
  security   security publish: internal and dormant; refuses every call.
             security publish-local: internal and dormant; refuses every call.
             security start-check: internal, run by a workflow no Caller uses:
             checks the identity token that shows which workflow started an
             audit.

Options for recovery plan:
  --issue <n>        The issue the implement run is for.
  --head <sha>       The commit whose verify failed (the report is keyed by it).
  --workflow <name>  The workflow name the recovery policy selects.
  --run-kind <kind>  Only implementation is reported; any other is refused.
  --policy-file <p>  The default branch's CI recovery policy file, as read from
                     the trusted commit. Without it the policy counts as absent.
  --repo <o/r>       The repository.

Options for doctor:
  --ci            Check only Kit-owned paths, uses: pins, the Scan recipe and
                  the host's gVisor (no gh needed).
                  Used automatically when gh has no admin login on the repo.
  --strict        Treat warnings as failures.
  --repo <o/r>    The GitHub repository to check (default: gh's choice for
                  the current directory).
On the Orchestrate engine doctor also checks the PAT's reach and reads, through
AGENT_KIT_GITHUB_TOKEN where it holds a literal (not an op:// reference).

Options for pr open (--merge-base, and --title and --body-file or --result-file and --issue):
  --title <text>          The pull request's title.
  --body-file <path>      The body, with the sections of the one pull request
                          shape in order (see cli/README.md), ending with
                          **Reversible:** yes|no — <reason>.
  --result-file <path>    A Stage result to render in place of --body-file,
                          with --issue <n>; --source local|orchestrate and
                          --verified passed|none|unknown. Only a complete
                          outcome closes the issue; others open a draft.
  --merge-base <sha>      The full SHA git merge-base origin/<base> HEAD prints.
  --evidence-file <path>  With --result-file: JSON {records, required?} of the
                          evidence to show in the body.
  --refresh-pr <number>   Rewrite the kit's managed blocks of that open pull
                          request for its current head; opens nothing.
  --replace-body          On an update, send the new body whole instead of
                          keeping the person's text.
  --base <branch>         The base branch (default: origin's HEAD, else main).
  --label <name>          A label on the allowlist (repeatable).
  --reviewer <login>      A reviewer to request (repeatable; none by default).
  --draft                 Open it as a draft.
  --head <branch>         Open it from this already pushed branch; push nothing.
  --force-with-lease      After a rebase: replace the remote branch, but only
                          a commit this branch itself once held.
  --repo <owner/name>     The GitHub repository (default: GITHUB_REPOSITORY,
                          else gh's choice).

Options for init --factory (adopt the Factory blueprint; local files only; each answer is asked
for when missing, on a terminal; --tag and --yes and --force work as below):
  --factory               Write the Factory blueprint instead of the flows: the
                          Callers, the factory config, the risk rules, CODEOWNERS
                          lines, a ruleset JSON and the Kit-owned bundle.
  --engine <e>            workflow (default) or orchestrate (no Callers, no bundle,
                          nothing for the App; the steps printed name the PAT and
                          the host recipe, docs/factory/host.md).
  --codeowners <owners>   Who approves changes to the Guarded paths (@login or
                          @org/team, comma-separated).
  --ci-checks <names>     Your CI's check names, which the ruleset requires
                          (comma-separated; never a factory/* context).

Options for init (each one is asked for when missing, on a terminal):
  --tag <vX>              The Agent-kit tag to adopt.
  --flows <list>          pipeline, audit, review-response and/or resolve
                          (comma-separated).
  --actors <logins>       GitHub logins allowed to trigger runs.
  --default-branch <b>    Default branch (default: origin's HEAD, else main).
  --verify <commands>     verify_commands (pipeline: implement's checks;
                          review-response: the agent's checks; resolve: the
                          merged tree's checks). In a
                          prompt, \\n separates commands.
  --preset <name|none>    Inline examples/setup-presets/<name>.sh as
                          setup_commands (pipeline, review-response, resolve;
                          default none), and the sandbox_image and
                          setup_registries its header names into the
                          implement job.
  --harness <name>        The harness for every Stage (default claude-code);
                          it changes only the printed steps.
  --skills-for <list>     Harnesses that get the Portable skills: claude-code,
                          codex, cursor, gemini-cli, opencode, antigravity
                          (comma-separated; default: --harness and every
                          harness whose folder the repository has). Skills go
                          to .agents/skills/; claude-code also links each one
                          from .claude/skills/.
  --threat-pack-dir <d>   Where the Threat pack goes (audit; default .security).
  --comment-audit-config  Write a starter comment-audit.config.yml, every rule
                          off (on a terminal init asks; with --yes only this
                          flag writes it; an existing config is kept).
  --yes                   Ask nothing; every answer comes from flags.
  --force                 Overwrite existing Callers, Threat pack files and
                          Kit-owned paths (use upgrade to change tags).

Options for deep-scan:
  --harness <name>        The harness that scans: claude-code, codex, gemini,
                          antigravity, opencode or custom:<name>
                          (default: AGENT_KIT_DEEP_SCAN_HARNESS, then
                          AGENT_KIT_HARNESS, then claude-code). The run
                          names it and its Support Level.
  --recipe <path>         The Scan recipe, relative to the repository root
                          (default .security/scan-recipe.yml).
  --default-branch <b>    The branch whose tip the recipe is read from
                          (default: origin's HEAD, else main).
  --credential <kind>     The model credential's kind: api-key (default),
                          the harness's own (Anthropic's for Claude Code,
                          OpenAI's for Codex CLI, Gemini's for Gemini CLI and
                          Antigravity CLI, the model's provider's for
                          opencode),
                          or, on Claude Code alone,
                          subscription, a Claude subscription token from
                          claude setup-token, an opt-in at your own risk: it relies on
                          undocumented Claude Code behaviour, has no
                          refresh, and the token cap is its only spend
                          lever (see docs/security-audit.md#credentials).
  --credential-from <s>   Where the credential is read from: env:<NAME>
                          (default env:ANTHROPIC_API_KEY, or
                          env:CLAUDE_CODE_OAUTH_TOKEN with --credential
                          subscription, env:OPENAI_API_KEY on Codex CLI,
                          env:GEMINI_API_KEY on Gemini CLI and Antigravity
                          CLI, or env:CURSOR_API_KEY on Cursor CLI; on opencode, the variable of its model's
                          provider; op run can
                          fill any) or an
                          op:// reference, read with op read. Never the
                          credential itself. It stays outside the
                          sandbox, in the model proxy; on Cursor CLI, which the
                          proxy cannot front, the key sits in the sandbox.
  --setup-minutes <n>     The setup wall clock: image to agent step
                          (default 20).
  --scan-minutes <n>      The scan wall clock: the agent step (default 60).
  --max-turns <n>         Claude Code's or Gemini CLI's turn limit (default
                          200). Codex CLI, Antigravity CLI and opencode have
                          none, and ignore it.
  --max-tokens <n>        The model proxy's token cap for the run, counting
                          input, output and cache tokens (default 5000000).
                          A limit that fires stops the run, copies out its
                          report with a Stopped: line, and exits 3.
  --model <id>            The model the agent runs on, a plain id in the
                          harness's own words, such as claude-opus-5-5
                          (default: the harness's). On opencode it is
                          provider/model, with the provider anthropic,
                          openai or google.
  --effort <level>        The effort level the harness runs at: low,
                          medium, high, xhigh or max, and ultra on Codex
                          CLI; Gemini CLI, Cursor CLI and opencode have no effort setting,
                          and each Antigravity CLI model takes only some
                          (default: the harness's). The Agent step line
                          names the model
                          and effort asked for, and the Model proxy line
                          the model the API answered with.
  --report <path>         Write the report to this new file, in a folder
                          that exists (default: report.md in a new private
                          folder under your temporary folder). The CI
                          workflow's delivery steps read it from there.
  --verify <file>         A Verification run instead: re-attempt the
                          Reproduction of the findings in <file> (each a
                          ### section with Concept id, Location and
                          Observation, as a deep report gives them) to
                          check whether a fix holds. Confirm-only: no full
                          walk, no exploration, no new findings. Local
                          only (refused in CI), with no --report: the
                          report goes to a new private folder, and nothing
                          is filed or posted. Its defaults: scan 15 min,
                          50 turns, the same token cap.
  --ref <ref>             With --verify, and needed by it: the local
                          branch, tag or commit to export and verify on,
                          such as your fix branch. The recipe, the skill
                          and the Threat pack still come from the default
                          branch.
  --proving-run           Run on a harness whose Support Level for the Deep
                          scan is below tried, to record the evidence that
                          raises it (a Proving run, marked in the output
                          and the run summary). Without it such a run is
                          refused. It relaxes nothing else. No Caller input
                          sets it, and the Deep scan workflow never passes it.
In GitHub Actions (GITHUB_ACTIONS=true) deep-scan keeps the Public-log
rule: it prints nothing the scan shaped (the harness's error output, the
model proxy's refusals), since the Actions log is world-readable.
Exit codes: 0 the report came out, 1 refused or failed, 2 usage error, 3 a
limit stopped the run, 20 Reporting eligibility refused the scan before it
started, by the reporting policy at the default branch's tip (the REFUSED
line names the reason).

Options for stage audit (--harness, --credential, --credential-from,
--model, --effort, --setup-minutes, --scan-minutes, --max-turns and
--max-tokens as for deep-scan; the harness also from
AGENT_KIT_SECURITY_AUDIT_HARNESS. On Claude Code a subscription token in
CLAUDE_CODE_OAUTH_TOKEN is used before an API key. Defaults: setup 10
min, scan 30 min, 100 turns, 5000000 tokens):
  --proving-run           Run on a harness whose Support Level for the audit
                          is below tried, as a Proving run. Without it such
                          a run is refused. No Caller input sets it: the
                          audit workflow passes it only in Agent-kit's own
                          repository.
  --brief <file>          The audit's brief, as the trusted step built it.
  --result <file>         Write the Stage result, the report, to this new
                          file.
  --transcript <file>     Write the harness's raw event stream here
                          (default: a new private folder). Never read.
  --error-log <file>      Write the harness's error output here.
  --usage <file>          Write the run's usage here, as JSON: tokens (the
                          model proxy's count) and stopped (turns, tokens,
                          minutes or null); with a Token split, also split
                          (input, cache write, cache read and output
                          tokens), model and credential (api-key or
                          subscription). Nothing the agent wrote. Absent
                          on a harness the proxy cannot front.
  --trusted-ref <ref>     The commit the harness's instruction files come
                          from (default: the checked-out one). A Custom
                          harness's file is read from it too (without it,
                          from the default branch).
  --untracked             Copy untracked files in too, such as a
                          scanner's output.
  --bundle <file>         Ask for the Fix pass of a pr audit, and write
                          its patch, a git bundle, to this new file. It
                          runs only on a harness with a recorded Fix pass,
                          or as a Proving run, and only when a finding is
                          Introduced and every finding is placed.
  --start-token-file <file> --issue <n> --claim <nonce> --base <sha>
  --age <file> --sealed <file> --handover <file>
                          Internal, and refused in every build so far: an
                          audit a workflow started, whose report leaves only
                          sealed. All seven go together, with --trusted-ref
                          and without --result, --transcript, --error-log,
                          --bundle, --usage and --untracked. The token's file
                          is deleted first, if the command line can be parsed.
Exit codes: 0 the harness exited cleanly and left a valid result, 1
refused or failed, 2 usage error, 3 a limit stopped the run, 20 Reporting
eligibility refused the audit before it started, by the reporting policy at
the trusted commit (the REFUSED line names the reason).

Options for stage plan (stage audit's, without --untracked; the harness
also from AGENT_KIT_PLAN_HARNESS. It runs on a pair at documented, with
a warning. Its result is one Markdown file that opens with "## Agent
plan", and a run a limit stopped leaves nothing to publish. Defaults:
setup 10 min, scan 20 min, 60 turns, 5000000 tokens).

Options for stage review (stage audit's, without --untracked; the
harness also from AGENT_KIT_REVIEW_HARNESS. It runs on a pair at
documented, with a warning. Its result is one JSON file, and a run a
limit stopped leaves nothing to publish. Defaults: setup 10 min, scan
30 min, 120 turns, 10000000 tokens):
  --input <file>          A file the trusted step prepared, such as the
                          diff, copied in beside the brief. Repeat it for
                          each.

Options for stage implement, stage review-response and stage ci-repair (stage review's; the harness also from
AGENT_KIT_IMPLEMENT_HARNESS, AGENT_KIT_REVIEW_RESPONSE_HARNESS and AGENT_KIT_CI_REPAIR_HARNESS. It runs on a pair at documented, with a
warning. The agent commits in the sandbox; the result is a JSON title
and body for implement, and replies and Verdicts for review-response, and
a run a limit stopped leaves neither. Defaults: setup 20 min, scan 60 min,
200 turns (review-response: 150, ci-repair: 100, 20 min and 20000000 tokens), 40000000 tokens):
  --bundle <file>         Where the git bundle of the agent's commits goes.
                          Nothing is pushed.
  --sandbox-image <ref>   The image the harness is layered on (default: the
                          kit's Harness image). A tag is accepted and the
                          digest it resolves to printed. It needs glibc
                          Linux, git and bash.
  --setup-commands <file> Commands run in the sandbox before the network cut.
  --setup-registries <hosts>
                          The hosts those commands may reach, separated by
                          spaces, commas or lines (default: none, so no
                          network).
  --setup-paths <paths>   Absolute paths outside the workspace that setup
                          may change and the agent's container takes, one
                          per line (default: none). Setup runs in a
                          container of its own; only the workspace, these
                          paths and .git/ from the trusted commit reach the
                          agent's. Harness, git, shell and system locations
                          are refused.
  --verify-commands <file>
                          The verify run, with no agent: it runs the setup
                          commands, cuts the network, then runs these on the
                          checked-out commit. It takes --harness, the sandbox
                          and setup flags, --setup-minutes (default 20) and
                          --scan-minutes (default 30, the commands' limit)
                          alone. Exit 0 when they pass.

Options for harness test:
  --trusted-ref <ref>     The commit to read the Custom harness file from
                          (default: the default branch's tip, as this
                          checkout has it).
  --default-branch <name> The default branch, where origin's HEAD does not
                          name it.
Exit codes: 0 every Guard held in every scenario, 1 refused or failed, 2
usage error.

Options for factory setup (needs a terminal and an admin gh login; refuses in CI;
asks before each write; safe to run again; never sets the Kill switch):
  --repo <o/r>    The repository to set up (default: gh's choice for the
                  current directory).
  --engine <e>    workflow (default: labels, the pinned and locked control
                  issue, the GitHub App and its key, an optional Run Record
                  sink, the ruleset) or orchestrate (labels, control issue and
                  ruleset; no App; prints the PAT's steps: one repository, ${wrapHelp(patPermissionsSummary(), 18, 62)}).

Options for factory sweep:
  --repo <o/r>    The repository to sweep (default: GITHUB_REPOSITORY, else
                  gh's choice for the current directory).
  --dry-run       Read the tracker and print the actions, write nothing.
Exit codes: 0 swept or drained, 1 an action failed, 2 usage error.

Options for factory run (the Orchestrate engine, preview; one engine per repository):
  --repo <o/r>    The repository to run (default: GITHUB_REPOSITORY, else gh's
                  choice for the current directory).
  --once          Run one sweep, wait for the Stages it started, and exit.
  --drain <dur>   How long a first Ctrl-C lets running Stages finish before it
                  cancels them (default 10m; 90s, 10m, 2h). A second Ctrl-C
                  stops at once.
  --poll <dur>    The time between sweeps (default 60s, at least 30s).
  --upload-raw    Also upload each run folder to the S3 raw-folder Sink, once its
                  bucket's lifecycle expires raw/ (never the security Stage).
                  Without it nothing raw leaves the machine.
Exit codes: 0 drained or swept, 1 refused (token, lease, lock) or the lease lost
during the run, 2 usage error or a missing secret, 130 stopped at once.

Options for factory dashboard (reads only; serves on 127.0.0.1, never elsewhere):
  --repo <o/r>    The repository to show (default: GITHUB_REPOSITORY, else gh's
                  choice for the current directory).
  --port <n>      The port on 127.0.0.1 (default 7705; 0 picks a free one).
  --interval <t>  How often to read the tracker: 90s, 2m (default 2m; at least 10s).
  --once          Read once, write factory-dashboard.html here and exit.
  --recovery-records <path>, --recovery-identity <login>
                  The same stored CI recovery records as for factory report, read again
                  on every poll. Without them the CI recovery panel shows those figures
                  as unknown.
  Token: AGENT_KIT_DASHBOARD_TOKEN (a fine-grained token that can only read; its
  permissions are in docs/factory/dashboard.md), else your own gh login. Never
  the engine's token.
Exit codes: 0 stopped (or wrote the file), 1 the first read failed with --once or the
port could not be bound, 2 usage error.

Options for factory stop (cancels workflow runs only; needs a gh login with
actions write):
  --repo <o/r>    The repository to stop (default: GITHUB_REPOSITORY, else
                  gh's choice for the current directory).
Exit codes: 0 stopped (or nothing running), 1 a cancel failed, 2 usage error.

Options for factory report (reads only; never posts):
  --repo <o/r>    The repository to report on (default: GITHUB_REPOSITORY, else
                  gh's choice for the current directory).
  --since <Nd>    The window of tasks that reached a terminal state (default 30d).
  --json          Print the stable factory-report/1 JSON instead of text.
  --gate          Add the shadow-to-on bar per tier, from the merge gate's comments.
  --recovery-records <path>
                  A local file (one JSON object) or folder (one <name>.json each) of
                  stored CI recovery records: incidents, budget, history, controls,
                  proposals, audits, estimates, lastObservation, permissionProblems.
                  Read only. A record that is missing, damaged, over the size limit or from a
                  later version shows as unknown, never as zero. Without it those
                  figures are unknown. No private name is printed.
  --recovery-identity <login>
                  The login that writes CI recovery's decision lines on pull requests;
                  only its unedited lines count.
Exit codes: 0 reported, 1 a read failed, 2 usage error (a path that names nothing).

Options for upgrade:
  --tag <vY>      The Agent-kit tag to move to (asked for when missing).
  --from <vX>     The tag you are leaving, when the pins already name <vY>
                  (after a Dependabot bump): deletes paths only <vX> listed
                  and prints the examples/ diff.
  --skills-for <list>
                  Change which harnesses get the Portable skills (as for
                  init); without it, each harness keeps what it has.
  --yes           Do not ask before changing files.
  --force         Replace Kit-owned paths even when they have uncommitted
                  changes (those changes are lost).

  -h, --help      Show this help.
  -v, --version   Show the version.`;

const COMMAND_OPTIONS = {
  commit: ["message-file"],
  doctor: ["ci", "strict", "repo"],
  factory: [
    "repo",
    "dry-run",
    "engine",
    "since",
    "json",
    "gate",
    "recovery-records",
    "recovery-identity",
    "once",
    "drain",
    "poll",
    "upload-raw",
    "port",
    "interval",
  ],
  harness: ["trusted-ref", "default-branch"],
  pr: Object.keys(PR_OPEN_OPTIONS),
  recovery: ["issue", "head", "run-kind", "workflow", "policy-file", "repo"],
  init: [
    "tag",
    "flows",
    "actors",
    "default-branch",
    "verify",
    "preset",
    "harness",
    "threat-pack-dir",
    "skills-for",
    "comment-audit-config",
    "yes",
    "force",
    "factory",
    "engine",
    "codeowners",
    "ci-checks",
  ],
  upgrade: ["tag", "from", "skills-for", "yes", "force"],
  "deep-scan": [
    "harness",
    "recipe",
    "default-branch",
    "credential",
    "credential-from",
    "setup-minutes",
    "scan-minutes",
    "max-turns",
    "max-tokens",
    "model",
    "effort",
    "report",
    "verify",
    "ref",
    "proving-run",
  ],
  stage: [
    "harness",
    "credential",
    "credential-from",
    "setup-minutes",
    "scan-minutes",
    "max-turns",
    "max-tokens",
    "model",
    "effort",
    "proving-run",
    "brief",
    "result",
    "bundle",
    "transcript",
    "error-log",
    "usage",
    "trusted-ref",
    "untracked",
    "input",
    "sandbox-image",
    "setup-registries",
    "setup-commands",
    "setup-paths",
    "verify-commands",
    "start-token-file",
    "issue",
    "claim",
    "base",
    "age",
    "sealed",
    "handover",
  ],
};

/**
 * @param {string[]} argv
 * @param {{
 *   cwd: string,
 *   stdout: (s: string) => void,
 *   stderr: (s: string) => void,
 *   runner?: import("./exec.mjs").Runner,
 *   spawn?: Function,
 *   spawnAsync?: Function,
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   fetch?: typeof globalThis.fetch,
 *   signals?: { on: Function, off: Function },
 *   signal?: AbortSignal,
 *   reportDir?: string,
 *   modelApi?: string,
 *   timers?: { setTimeout: Function, clearTimeout: Function },
 *   openTag?: Function,
 *   openRepo?: Function,
 *   hostRunner?: import("./exec.mjs").Runner,
 *   prompt?: ((question: string) => Promise<string>) | null,
 * }} io  `prompt` is null (or absent) when there is no terminal to ask on.
 *   Without `runner`, each command runs through its own allowlist
 *   (`runnerFor`); `spawn` and `spawnAsync` replace only the process
 *   boundary behind it. `platform`, `env`, `fetch`, `signals`, `reportDir`,
 *   `modelApi` and `timers` (default the host's, the real model API and
 *   the real clock) are for tests, never flags.
 * @returns {Promise<number>} exit code
 */
export async function main(argv, io) {
  const { cwd, openTag, openRepo, prompt = null } = io;
  // Anything printed can echo arguments or file contents: sanitize every line.
  const clean = (text) => String(text).split("\n").map(sanitizeLine).join("\n");
  const stdout = (text) => io.stdout(clean(text));
  const stderr = (text) => io.stderr(clean(text));
  // It builds no runner and prints only its own result line, so it is parsed apart.
  if (argv[0] === "security") {
    const starts = argv[1] === "start-check";
    const isLocal = argv[1] === "publish-local";
    let options = null;
    try {
      options = parseArgs({
        args: argv.slice(1),
        options: starts ? START_CHECK_OPTIONS : isLocal ? PUBLISH_LOCAL_OPTIONS : PUBLISH_OPTIONS,
        allowPositionals: true,
        strict: true,
      });
    } catch {}
    if (starts) {
      const fetch = io.fetch ?? globalThis.fetch;
      return runStartCheck(options, { env: io.env ?? process.env, stdout, fetch });
    }
    if (isLocal) {
      const signals = io.signals ?? process;
      const stop = new AbortController();
      const onStop = () => stop.abort();
      for (const name of STOP_SIGNALS) signals.on(name, onStop);
      const unwatch = watchStarter(io.env ?? process.env, onStop);
      try {
        const { signal } = stop;
        return await runPublishLocal(options, { env: io.env ?? process.env, stdout, signal });
      } finally {
        unwatch();
        for (const name of STOP_SIGNALS) signals.off(name, onStop);
      }
    }
    return runSecurityPublish(options, { env: io.env ?? process.env, stdout });
  }
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        ...PR_OPEN_OPTIONS,
        "message-file": { type: "string" },
        "run-kind": { type: "string" },
        workflow: { type: "string" },
        "policy-file": { type: "string" },
        ci: { type: "boolean" },
        strict: { type: "boolean" },
        repo: { type: "string" },
        "dry-run": { type: "boolean" },
        since: { type: "string" },
        json: { type: "boolean" },
        gate: { type: "boolean" },
        "recovery-records": { type: "string" },
        "recovery-identity": { type: "string" },
        once: { type: "boolean" },
        drain: { type: "string" },
        poll: { type: "string" },
        port: { type: "string" },
        interval: { type: "string" },
        "upload-raw": { type: "boolean" },
        factory: { type: "boolean" },
        engine: { type: "string" },
        codeowners: { type: "string" },
        "ci-checks": { type: "string" },
        tag: { type: "string" },
        from: { type: "string" },
        flows: { type: "string" },
        actors: { type: "string" },
        "default-branch": { type: "string" },
        verify: { type: "string" },
        preset: { type: "string" },
        "threat-pack-dir": { type: "string" },
        "skills-for": { type: "string" },
        "comment-audit-config": { type: "boolean" },
        harness: { type: "string" },
        recipe: { type: "string" },
        credential: { type: "string" },
        "credential-from": { type: "string" },
        "setup-minutes": { type: "string" },
        "scan-minutes": { type: "string" },
        "max-turns": { type: "string" },
        "max-tokens": { type: "string" },
        model: { type: "string" },
        effort: { type: "string" },
        report: { type: "string" },
        ref: { type: "string" },
        "proving-run": { type: "boolean" },
        brief: { type: "string" },
        result: { type: "string" },
        bundle: { type: "string" },
        transcript: { type: "string" },
        "error-log": { type: "string" },
        usage: { type: "string" },
        "trusted-ref": { type: "string" },
        untracked: { type: "boolean" },
        input: { type: "string", multiple: true },
        "sandbox-image": { type: "string" },
        "setup-registries": { type: "string" },
        "setup-commands": { type: "string" },
        "setup-paths": { type: "string" },
        "verify-commands": { type: "string" },
        "start-token-file": { type: "string" },
        claim: { type: "string" },
        age: { type: "string" },
        sealed: { type: "string" },
        handover: { type: "string" },
        yes: { type: "boolean", short: "y" },
        force: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (err) {
    stderr(`${err.message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    stdout(VERSION);
    return 0;
  }
  const [command, ...rest] = positionals;
  if (values.help || !command) {
    (command || values.help ? stdout : stderr)(USAGE);
    return values.help ? 0 : 2;
  }
  if (!Object.hasOwn(COMMAND_OPTIONS, command)) {
    stderr(`Unknown command: ${command}\n\n${USAGE}`);
    return 2;
  }
  // `stage` takes its Stage's name; no other command takes an argument.
  if (command === "stage") {
    // `build` runs in process, from the engine (it has no flags for its folders): not a shell Stage.
    const names = Object.entries(STAGE_COMMANDS)
      .filter(([, definition]) => !definition.FACTORY)
      .map(([name]) => name)
      .join(", ");
    if (!rest.length) {
      stderr(`stage needs a Stage name: ${names}`);
      return 2;
    }
    if (rest.length > 1) {
      stderr(`stage takes one Stage, got: ${rest.join(" ")}`);
      return 2;
    }
  } else if (command === "factory") {
    if (
      rest.length !== 1 ||
      !["sweep", "setup", "report", "dashboard", "stop", "run"].includes(rest[0])
    ) {
      stderr(
        "factory takes `sweep`, `setup`, `report`, `dashboard`, `stop` or `run`, as in: agent-kit factory setup",
      );
      return 2;
    }
    const runOnly =
      rest[0] === "run"
        ? []
        : ["once", "drain", "poll", "upload-raw"]
            .filter((k) => !(k === "once" && rest[0] === "dashboard"))
            .filter((k) => values[k] !== undefined);
    const dashboardOnly =
      rest[0] === "dashboard" ? [] : ["port", "interval"].filter((k) => values[k] !== undefined);
    if (dashboardOnly.length) {
      stderr(`factory ${rest[0]} does not take ${dashboardOnly.map((k) => `--${k}`).join(", ")}`);
      return 2;
    }
    if (runOnly.length) {
      stderr(`factory ${rest[0]} does not take ${runOnly.map((k) => `--${k}`).join(", ")}`);
      return 2;
    }
    const own =
      rest[0] === "report"
        ? []
        : [
            "since",
            "json",
            "gate",
            ...(rest[0] === "dashboard" ? [] : ["recovery-records", "recovery-identity"]),
          ].filter((k) => values[k] !== undefined);
    if (own.length) {
      stderr(`factory ${rest[0]} does not take ${own.map((k) => `--${k}`).join(", ")}`);
      return 2;
    }
  } else if (command === "harness") {
    if (rest.length !== 2 || rest[0] !== "test") {
      stderr("harness takes `test custom:<name>`, as in: agent-kit harness test custom:mine");
      return 2;
    }
  } else if (command === "recovery") {
    if (rest.length !== 1 || rest[0] !== "plan") {
      stderr("recovery takes `plan`, as in: agent-kit recovery plan --issue 7 --head <sha> ...");
      return 2;
    }
  } else if (command === "pr") {
    if (rest.length !== 1 || rest[0] !== "open") {
      stderr("pr takes `open`, as in: agent-kit pr open --title <text> --body-file <path>");
      return 2;
    }
  } else if (rest.length) {
    stderr(`${command} takes no arguments, got: ${rest.join(" ")}`);
    return 2;
  }
  const foreign = Object.keys(values).filter(
    (k) => k !== "help" && k !== "version" && !COMMAND_OPTIONS[command].includes(k),
  );
  if (foreign.length) {
    stderr(`${command} does not take ${foreign.map((k) => `--${k}`).join(", ")}\n\n${USAGE}`);
    return 2;
  }
  const runner =
    io.runner ??
    // `stage` and `harness test` run in the Deep scan's sandbox, on the same
    // commands.
    // `factory sweep` and `pr open` reach only `git` and `gh`, on `doctor`'s allowlist.
    runnerFor(
      command === "stage" || command === "harness"
        ? "deep-scan"
        : command === "factory"
          ? rest[0] === "run"
            ? "factory-run"
            : "doctor"
          : command === "pr" || command === "commit" || command === "recovery"
            ? "doctor"
            : command,
      {
        ...(io.spawn ? { spawn: io.spawn } : {}),
        ...(io.spawnAsync ? { spawnAsync: io.spawnAsync } : {}),
      },
    );

  if (command === "commit") {
    if (!values["message-file"]) {
      stderr("commit needs --message-file <path>");
      return 2;
    }
    return runCommit({
      cwd,
      runner,
      messageFile: values["message-file"],
      out: stdout,
      err: stderr,
    });
  }
  if (command === "recovery") {
    return runRecoveryPlan({
      values,
      runner,
      cwd,
      env: io.env ?? process.env,
      out: stdout,
      err: stderr,
    });
  }
  if (command === "pr") {
    return runPrOpen({
      values,
      runner,
      cwd,
      env: io.env ?? process.env,
      out: stdout,
      err: stderr,
    });
  }
  if (command === "init") {
    stdout(`agent-kit init ${VERSION}`);
    const factoryOnly = ["engine", "codeowners", "ci-checks"].filter(
      (k) => values[k] !== undefined,
    );
    if (!values.factory && factoryOnly.length) {
      stderr(`${factoryOnly.map((k) => `--${k}`).join(", ")} only go with init --factory`);
      return 2;
    }
    const flowFlags = [
      "flows",
      "actors",
      "verify",
      "preset",
      "harness",
      "threat-pack-dir",
      "comment-audit-config",
    ].filter((k) => values[k] !== undefined);
    if (values.factory && flowFlags.length) {
      stderr(`init --factory does not take ${flowFlags.map((k) => `--${k}`).join(", ")}`);
      return 2;
    }
    return runInit({
      ...(values.factory
        ? {
            factory: {
              engine: values.engine ?? "workflow",
              flags: { codeowners: values.codeowners, ciChecks: values["ci-checks"] },
            },
          }
        : {}),
      cwd,
      runner,
      flags: {
        tag: values.tag,
        flows: values.flows,
        actors: values.actors,
        defaultBranch: values["default-branch"],
        verify: values.verify,
        preset: values.preset,
        harness: values.harness,
        threatPackDir: values["threat-pack-dir"],
        skillsFor: values["skills-for"],
      },
      force: Boolean(values.force),
      yes: Boolean(values.yes),
      commentAuditConfig: Boolean(values["comment-audit-config"]),
      prompt,
      confirm: prompt ? (q) => askYesNo(prompt, q) : null,
      out: stdout,
      err: stderr,
      ...(openTag ? { openTag } : {}),
    });
  }
  if (command === "deep-scan") {
    stdout(`agent-kit deep-scan ${VERSION}`);
    return runDeepScan({
      cwd,
      runner,
      harness: values.harness,
      recipePath: values.recipe,
      defaultBranch: values["default-branch"],
      credential: values.credential,
      credentialFrom: values["credential-from"],
      model: values.model,
      effort: values.effort,
      reportPath: values.report,
      verifyPath: values.verify,
      ref: values.ref,
      provingRun: Boolean(values["proving-run"]),
      limitFlags: limitFlagsOf(values),
      ...hostOf(io),
      ...(io.fetch !== undefined ? { fetch: io.fetch } : {}),
      ...(io.reportDir !== undefined ? { reportDir: io.reportDir } : {}),
      out: stdout,
      err: stderr,
    });
  }
  if (command === "stage") {
    stdout(`agent-kit stage ${VERSION}`);
    return runStage({
      cwd,
      runner,
      stage: rest[0],
      harness: values.harness,
      model: values.model,
      effort: values.effort,
      credential: values.credential,
      credentialFrom: values["credential-from"],
      briefPath: values.brief,
      resultPath: values.result,
      bundlePath: values.bundle,
      transcriptPath: values.transcript,
      errorLogPath: values["error-log"],
      usagePath: values.usage,
      trustedRef: values["trusted-ref"],
      untracked: Boolean(values.untracked),
      inputPaths: values.input,
      sandboxImage: values["sandbox-image"],
      setupRegistries: values["setup-registries"],
      setupPath: values["setup-commands"],
      setupPaths: values["setup-paths"],
      verifyPath: values["verify-commands"],
      startTokenPath: values["start-token-file"],
      issue: values.issue,
      claim: values.claim,
      base: values.base,
      agePath: values.age,
      sealedPath: values.sealed,
      handoverPath: values.handover,
      provingRun: Boolean(values["proving-run"]),
      limitFlags: limitFlagsOf(values),
      ...hostOf(io),
      out: stdout,
      err: stderr,
    });
  }
  if (command === "harness") {
    stdout(`agent-kit harness test ${VERSION}`);
    return runHarnessTest({
      cwd,
      runner,
      harness: rest[1],
      trustedRef: values["trusted-ref"],
      defaultBranch: values["default-branch"],
      ...hostOf(io),
      ...(io.scenarioRunner !== undefined ? { scenarioRunner: io.scenarioRunner } : {}),
      out: stdout,
      err: stderr,
    });
  }
  if (command === "factory" && rest[0] === "run") {
    const unfit = [
      "dry-run",
      "engine",
      "since",
      "json",
      "gate",
      "recovery-records",
      "recovery-identity",
    ].filter((k) => values[k] !== undefined);
    if (unfit.length) {
      stderr(`factory run does not take ${unfit.map((k) => `--${k}`).join(", ")}`);
      return 2;
    }
    if (values.repo !== undefined && !REPO_PATTERN.test(values.repo)) {
      stderr(`--repo must be owner/name, got: ${JSON.stringify(values.repo)}`);
      return 2;
    }
    const drainMs = values.drain === undefined ? undefined : parseDuration(values.drain);
    const pollMs = values.poll === undefined ? undefined : parseDuration(values.poll);
    if (drainMs === null || pollMs === null) {
      stderr(`${drainMs === null ? "--drain" : "--poll"} is a duration such as 90s, 10m or 2h`);
      return 2;
    }
    stdout(`agent-kit factory run ${VERSION}`);
    return runFactoryRun({
      runner,
      env: io.env ?? process.env,
      repo: values.repo,
      once: Boolean(values.once),
      uploadRaw: Boolean(values["upload-raw"]),
      cwd,
      ...(drainMs === undefined ? {} : { drainMs }),
      ...(pollMs === undefined ? {} : { pollMs }),
      ...(io.clock ? { clock: io.clock } : {}),
      ...(io.nonce ? { nonce: io.nonce } : {}),
      ...(io.signals ? { signals: io.signals } : {}),
      ...(io.platform ? { platform: io.platform } : {}),
      ...(io.engineHost ?? {}),
      out: stdout,
      err: stderr,
    });
  }
  if (command === "factory" && rest[0] === "report") {
    const unfit = ["dry-run", "engine"].filter((k) => values[k] !== undefined);
    if (unfit.length) {
      stderr(`factory report does not take ${unfit.map((k) => `--${k}`).join(", ")}`);
      return 2;
    }
    if (values.repo !== undefined && !REPO_PATTERN.test(values.repo)) {
      stderr(`--repo must be owner/name, got: ${JSON.stringify(values.repo)}`);
      return 2;
    }
    return runFactoryReport({
      runner,
      env: io.env ?? process.env,
      repo: values.repo,
      since: values.since,
      json: Boolean(values.json),
      gate: Boolean(values.gate),
      recoveryRecords: values["recovery-records"],
      recoveryIdentity: values["recovery-identity"],
      ...(io.clock ? { clock: io.clock } : {}),
      out: stdout,
      err: stderr,
    });
  }
  if (command === "factory" && rest[0] === "dashboard") {
    const unfit = ["dry-run", "engine"].filter((k) => values[k] !== undefined);
    if (unfit.length) {
      stderr(`factory dashboard does not take ${unfit.map((k) => `--${k}`).join(", ")}`);
      return 2;
    }
    if (values.repo !== undefined && !REPO_PATTERN.test(values.repo)) {
      stderr(`--repo must be owner/name, got: ${JSON.stringify(values.repo)}`);
      return 2;
    }
    return runFactoryDashboard({
      runner,
      env: io.env ?? process.env,
      cwd,
      repo: values.repo,
      port: values.port,
      interval: values.interval,
      once: Boolean(values.once),
      recoveryRecords: values["recovery-records"],
      recoveryIdentity: values["recovery-identity"],
      ...(io.clock ? { clock: io.clock } : {}),
      ...(io.signal ? { signal: io.signal } : {}),
      out: stdout,
      err: stderr,
    });
  }
  if (command === "factory" && rest[0] === "stop") {
    const unfit = ["dry-run", "engine"].filter((k) => values[k] !== undefined);
    if (unfit.length) {
      stderr(`factory stop does not take ${unfit.map((k) => `--${k}`).join(", ")}`);
      return 2;
    }
    if (values.repo !== undefined && !REPO_PATTERN.test(values.repo)) {
      stderr(`--repo must be owner/name, got: ${JSON.stringify(values.repo)}`);
      return 2;
    }
    stdout(`agent-kit factory stop ${VERSION}`);
    return runFactoryStop({
      gh: (args) => runner("gh", args),
      env: io.env ?? process.env,
      repo: values.repo,
      local: io.localEngine ?? {
        holder: (slug) =>
          readLock({
            dir: stateDirOf(homedir(), slug),
            fs: { readFileSync },
          }),
        host: hostname(),
        kill: (pid) => process.kill(pid, "SIGTERM"),
      },
      out: stdout,
      err: stderr,
    });
  }
  if (command === "factory" && rest[0] === "setup") {
    stdout(`agent-kit factory setup ${VERSION}`);
    if (values["dry-run"]) {
      stderr("factory setup does not take --dry-run");
      return 2;
    }
    if (values.repo !== undefined && !REPO_PATTERN.test(values.repo)) {
      stderr(`--repo must be owner/name, got: ${JSON.stringify(values.repo)}`);
      return 2;
    }
    return runFactorySetup({
      runner,
      env: io.env ?? process.env,
      repo: values.repo,
      engine: values.engine ?? "workflow",
      cwd,
      prompt,
      ...(io.appFlow ? { appFlow: io.appFlow } : {}),
      out: stdout,
      err: stderr,
    });
  }
  if (command === "factory") {
    if (values.engine !== undefined) {
      stderr("factory sweep does not take --engine");
      return 2;
    }
    stdout(`agent-kit factory sweep ${VERSION}`);
    if (values.repo !== undefined && !REPO_PATTERN.test(values.repo)) {
      stderr(`--repo must be owner/name, got: ${JSON.stringify(values.repo)}`);
      return 2;
    }
    return runFactorySweep({
      runner,
      env: io.env ?? process.env,
      repo: values.repo,
      dryRun: Boolean(values["dry-run"]),
      ...(io.clock ? { clock: io.clock } : {}),
      ...(io.nonce ? { nonce: io.nonce } : {}),
      out: stdout,
      err: stderr,
    });
  }
  if (command === "upgrade") {
    return upgrade(values, { cwd, runner, openRepo, prompt, stdout, stderr });
  }

  if (values.repo !== undefined && !REPO_PATTERN.test(values.repo)) {
    stderr(`--repo must be owner/name, got: ${JSON.stringify(values.repo)}`);
    return 2;
  }
  // `doctor`'s one host probe, `runsc --version`, has a runner of its own: the
  // `doctor` list above is shared with `factory`, `pr` and `commit`.
  // A test that injects `runner` gets no host probe unless it injects `hostRunner` too.
  const hostRunner =
    io.hostRunner ??
    (io.runner
      ? undefined
      : runnerFor("doctor-host", {
          ...(io.spawn ? { spawn: io.spawn } : {}),
          ...(io.spawnAsync ? { spawnAsync: io.spawnAsync } : {}),
        }));
  const report = runDoctor({
    cwd,
    runner,
    ...(hostRunner ? { hostRunner } : {}),
    ...(io.platform ? { platform: io.platform } : {}),
    ci: Boolean(values.ci),
    strict: Boolean(values.strict),
    repo: values.repo,
    ...(openTag ? { openTag } : {}),
  });
  stdout(formatReport(report, { version: VERSION }));
  return report.exitCode;
}

/** The limit flags' values, keyed by flag name. */
const limitFlagsOf = (values) => ({
  "setup-minutes": values["setup-minutes"],
  "scan-minutes": values["scan-minutes"],
  "max-turns": values["max-turns"],
  "max-tokens": values["max-tokens"],
});

/** The host's seams `deep-scan` and `stage` share, where `io` replaces them. */
const hostOf = (io) =>
  Object.fromEntries(
    ["platform", "env", "signals", "modelApi", "timers"]
      .filter((name) => io[name] !== undefined)
      .map((name) => [name, io[name]]),
  );

async function upgrade(values, { cwd, runner, openRepo, prompt, stdout, stderr }) {
  if (!prompt) {
    // No terminal: every answer must come from a flag.
    const needed = [];
    if (values.tag === undefined) needed.push("--tag <vY>");
    if (!values.yes) needed.push("--yes");
    if (needed.length) {
      stderr(`agent-kit upgrade: there is no terminal to ask on, so pass ${needed.join(" and ")}.`);
      return 2;
    }
  }
  let tag = values.tag;
  if (tag === undefined) tag = await prompt("Agent-kit tag to upgrade to (for example v1.0.0): ");
  if (values.from !== undefined && !isReleaseTag(values.from)) {
    stderr(`--from must be a Release-line tag, got: ${JSON.stringify(values.from)}`);
    return 2;
  }
  if (!isReleaseTag(tag)) {
    stderr(
      `--tag must be a Release-line tag (vX.Y.Z or vX.Y.Z-stage.N), got: ${JSON.stringify(tag)}`,
    );
    return 2;
  }
  let skillsFor;
  if (values["skills-for"] !== undefined) {
    const parsed = parseSkillsFor(values["skills-for"]);
    if (parsed.error) {
      stderr(parsed.error);
      return 2;
    }
    skillsFor = parsed.value;
  }
  stdout(`agent-kit upgrade ${VERSION}`);
  return runUpgrade({
    skillsFor,
    cwd,
    runner,
    tag,
    from: values.from,
    force: Boolean(values.force),
    yes: Boolean(values.yes),
    confirm: prompt ? (q) => askYesNo(prompt, q) : null,
    out: stdout,
    ...(openRepo ? { openRepo } : {}),
  });
}
