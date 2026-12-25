// Data for docs/explainers/deep-scan.html (How a Deep scan finds a vulnerability). Every fact comes
// from the brief, checked against source at main 950fcffd; refs are repository-relative.
const DS = "cli/src/deep-scan.mjs";
const AG = "cli/src/deep-scan/agent.mjs";
const RE = "cli/src/deep-scan/recipe.mjs";
const LC = "cli/src/deep-scan/lifecycle.mjs";
const LI = "cli/src/deep-scan/limits.mjs";
const SR = "cli/src/deep-scan/sandbox-run.mjs";
const MP = "cli/src/deep-scan/model-proxy.mjs";
const PF = "cli/src/deep-scan/preflight.mjs";
const WF = ".github/workflows/deep-scan-reusable.yml";
const DEEP = "skills/security-audit/DEEP.md";
const SK = "skills/security-audit/SKILL.md";
const RF = "skills/security-audit/report-format.md";
const TM = "examples/threat-pack/threat-model.md";
const FL = "examples/threat-pack/findings-ledger.md";
const RUN = "skills/security-response/RUN.md";
const TRI = "skills/security-finding-triage/SKILL.md";
const OF = "skills/security-finding-triage/OUTCOME-FORMAT.md";
const SA = "docs/security-audit.md";

export const P = { DS, AG, RE, LC, LI, SR, MP, PF, WF, DEEP, SK, RF, TM, FL, RUN, TRI, OF, SA };

export const MANIFEST = {
  deepScanSetupOrder: ["setup", "start", "ready", "seed"],
  deepScanDefaultLimits: { setupMinutes: 20, scanMinutes: 60, turns: 200, tokens: 5000000 },
  verificationRunLimits: { setupMinutes: 20, scanMinutes: 15, turns: 50, tokens: 5000000 },
  ciWorkflowLimitDefaults: {
    setup_minutes: 20,
    scan_minutes: 60,
    max_turns: 200,
    max_tokens: 5000000,
  },
  ciPhaseCapMinutes: 150,
  ciJobTimeoutMinutes: 180,
  deepScanStoppedExit: 3,
  deepScanStoppedValues: ["wall clock", "turns", "tokens"],
  sandboxPaths: {
    workspace: "/workspace",
    grounding: "/agent-kit/grounding",
    report: "/agent-kit/out/report.md",
    brief: "/agent-kit/in/brief.md",
  },
  defaultThreatPackPaths: {
    threatModel: ".security/threat-model.md",
    findingsLedger: ".security/findings-ledger.md",
  },
  defaultScanRecipePath: ".security/scan-recipe.yml",
  scanRecipeFields: [
    "image",
    "dockerfile",
    "setup",
    "setup_paths",
    "registries",
    "start",
    "ready",
    "seed",
    "entry_points",
    "fixtures",
    "grounding",
    "notes",
  ],
  skillFilesHandedIn: ["DEEP.md", "SKILL.md", "report-format.md"],
  ledgerStatusValues: ["released <tag>", "fixed", "accepted-risk", "rejected"],
  reproducedValues: ["yes", "no", "not attempted"],
  evidenceClasses: ["dependency-advisory", "code-path", "missing-control"],
};

const M = MANIFEST;
const L = M.deepScanDefaultLimits;
const n = (x) => x.toLocaleString("en-US");
const SB = M.sandboxPaths;

// The illustrative finding: labelled as an example wherever it shows.
const EX_ID = "example-owner-check";

export const DATA = {
  about:
    "Deep scan explainer: one Deep scan from the trusted ref to a private draft advisory, then the Security Response Run that writes the findings ledger the next scan reads.",
  zones: [
    {
      id: "repo",
      label: "Repository",
      role: "trusted ref · public",
      refs: [DS + ":327", AG + ":20-29", RE + ":20"],
    },
    {
      id: "launcher",
      label: "Launcher",
      role: "your machine",
      refs: [LC + ":1-27", LI + ":11-16"],
    },
    {
      id: "proxy",
      label: "Model proxy",
      role: "your machine",
      refs: [SR + ":167-217", MP + ":1-7"],
    },
    {
      id: "model",
      label: "Model API",
      role: "outside",
      refs: [SA + ":339"],
    },
    {
      id: "response",
      label: "Security Response Run",
      role: "private",
      refs: [RUN + ":5", TRI + ":21"],
    },
    {
      id: "github",
      label: "GitHub",
      role: "private",
      refs: [WF + ":602-633"],
    },
    {
      id: "sandbox",
      label: "Sandbox",
      role: "sealed",
      refs: [LC + ":53-56", LC + ":242-364"],
    },
  ],
  edges: [
    { id: "repo-launcher", a: "repo", b: "launcher" },
    { id: "launcher-sandbox", a: "launcher", b: "sandbox" },
    { id: "sandbox-proxy", a: "sandbox", b: "proxy" },
    { id: "proxy-model", a: "proxy", b: "model" },
    { id: "launcher-github", a: "launcher", b: "github" },
    { id: "github-response", a: "github", b: "response" },
    { id: "response-repo", a: "response", b: "repo" },
  ],
  actors: {
    launcher: "Launcher action",
    agent: "Agent, inside the sandbox",
    proxy: "Model proxy action",
    ci: "CI delivery step",
    person: "Maintainer",
  },
  // A glyph for each value that must not be told apart by colour alone.
  glyph: {
    "setup egress: registries only": "⇡",
    cut: "✕",
    "model route only": "⇄",
    closed: "■",
  },
  initial: {
    repo: [
      { key: "ref", label: "ref", value: "default branch tip" },
      { key: "pack", label: "Threat pack", value: "threat model + ledger" },
      { key: "recipe", label: "Scan recipe", value: "scan-recipe.yml" },
      { key: "skill", label: "skill", value: "security-audit" },
      { key: "ledger", label: "ledger", value: "earlier lines" },
    ],
    launcher: [
      { key: "phase", label: "phase", value: "idle" },
      { key: "recipe", label: "recipe", value: "none" },
      { key: "preflight", label: "pre-flight", value: "none" },
      { key: "pack", label: "Threat pack", value: "none" },
      { key: "skill", label: "skill", value: "none" },
      { key: "credential", label: "credential", value: "none" },
      {
        key: "limits",
        label: "limits",
        value: `${L.setupMinutes}m · ${L.scanMinutes}m · ${L.turns} turns · ${L.tokens / 1e6}M tokens`,
      },
      { key: "report", label: "report", value: "none" },
    ],
    proxy: [
      { key: "key", label: "caller key", value: "none" },
      { key: "tokens", label: "tokens", value: `0 of ${n(L.tokens)}` },
      { key: "refused", label: "refused", value: "0" },
    ],
    model: [],
    response: [
      { key: "board", label: "board", value: "none" },
      { key: "triage", label: "triage", value: "none" },
      { key: "proposed", label: "ledger row", value: "none" },
    ],
    github: [{ key: "advisory", label: "advisory", value: "none" }],
    sandbox: [
      { key: "status", label: "status", value: "not started", hidden: true },
      { key: "network", label: "network", value: "none", hero: true },
      { key: "workspace", label: SB.workspace, value: "empty" },
      { key: "grounding", label: "grounding", value: "empty" },
      { key: "app", label: "app", value: "not running" },
      { key: "brief", label: "brief", value: "none" },
      { key: "agent", label: "agent", value: "not started" },
      { key: "web", label: "web tools", value: "none given" },
      { key: "candA", label: "example A", value: "none" },
      { key: "candB", label: "example B", value: "none" },
      { key: "low", label: "below floor", value: "none" },
      { key: "report", label: "report", value: "none" },
    ],
  },
  chapters: [
    {
      id: "read",
      title: "Read the trusted ref",
      settles: "What does the scan start from?",
      end: {
        "launcher.phase": "reading done",
        "repo.pack": "✓ threat model + ledger",
        "repo.recipe": "✓ scan-recipe.yml",
        "repo.skill": "✓ security-audit",
      },
      beats: [
        {
          id: "read-1",
          from: "repo",
          to: "launcher",
          actor: "launcher",
          msg: "scan-recipe.yml @ tip",
          caption: "Reads the Scan recipe at the default branch's tip, never the working tree.",
          delta: [
            { zone: "launcher", key: "phase", value: "reading" },
            { zone: "launcher", key: "recipe", value: "✓ " + M.defaultScanRecipePath },
            { zone: "repo", key: "recipe", value: "✓ scan-recipe.yml" },
          ],
          refs: [DS + ":7-10", DS + ":327", RE + ":20"],
          detail: {
            shape: `read with git at the trusted ref (the default branch's tip)\npath: ${M.defaultScanRecipePath}\nnever the working tree, never issue or pull request text`,
            note: "There is no fallback to a full audit: a missing or invalid recipe is a refusal that says what is wrong.",
          },
        },
        {
          id: "read-2",
          in: "launcher",
          actor: "launcher",
          caption: "Refuses if a GitHub token is set or a .env would be copied in.",
          delta: [{ zone: "launcher", key: "preflight", value: "✓ no GitHub token, no .env" }],
          refs: [PF + ":89", PF + ":103-104"],
          detail: {
            shape:
              "refused: GH_TOKEN or GITHUB_TOKEN set in the environment\nrefused: a .env or .env.<anything> the copy-in would carry (templates excepted)",
          },
        },
        {
          id: "read-3",
          from: "repo",
          to: "launcher",
          actor: "launcher",
          msg: "threat model + ledger",
          caption: "Reads the threat model and findings ledger; no Threat pack, no scan.",
          delta: [
            { zone: "launcher", key: "pack", value: "✓ threat model + ledger" },
            { zone: "repo", key: "pack", value: "✓ threat model + ledger" },
          ],
          refs: [AG + ":138-156", AG + ":25-29"],
          detail: {
            shape: `the security-audit Caller's threat_model_path and findings_ledger_path,\nelse ${M.defaultThreatPackPaths.threatModel} and ${M.defaultThreatPackPaths.findingsLedger}\neither missing: the run is refused before any runtime is touched`,
          },
        },
        {
          id: "read-4",
          from: "repo",
          to: "launcher",
          actor: "launcher",
          msg: "skill files",
          caption: "Reads the skill's deep procedure: DEEP.md, SKILL.md, report-format.md.",
          delta: [
            { zone: "launcher", key: "skill", value: "✓ DEEP · SKILL · report-format" },
            { zone: "repo", key: "skill", value: "✓ security-audit" },
            { zone: "launcher", key: "phase", value: "reading done" },
          ],
          refs: [AG + ":22-23", AG + ":114-136"],
          detail: {
            shape: `.agents/skills/security-audit/\n  ${M.skillFilesHandedIn.join("\n  ")}`,
          },
        },
      ],
    },
    {
      id: "seal",
      title: "Build and seal the box",
      settles: "How is the box built and closed?",
      end: {
        "sandbox.network": "model route only",
        "sandbox.workspace": "git archive @ <short>",
        "sandbox.app": "running, seeded",
        "sandbox.agent": "not started",
        "launcher.phase": "setup clock",
      },
      beats: [
        {
          id: "seal-1",
          from: "launcher",
          to: "sandbox",
          actor: "launcher",
          msg: "start: no mount",
          caption: "Starts the sandbox: no mount, no host environment, no Docker socket.",
          delta: [
            { zone: "sandbox", key: "status", value: "started" },
            { zone: "launcher", key: "phase", value: "setup clock" },
          ],
          refs: [LC + ":245-248"],
          detail: {
            note: "The setup wall clock runs from the image step until the agent step starts.",
            refs: [LC + ":16-17"],
          },
        },
        {
          id: "seal-2",
          from: "launcher",
          to: "sandbox",
          actor: "launcher",
          msg: "tar: git archive",
          caption: "Copies in a git archive of the trusted ref, then grounding files.",
          delta: [
            { zone: "sandbox", key: "workspace", value: "git archive @ <short>" },
            { zone: "sandbox", key: "grounding", value: "grounding files" },
          ],
          refs: [LC + ":251-297"],
          detail: {
            shape: `${SB.workspace}             a git archive of the trusted ref, not your working tree\n${SB.grounding}  the recipe's grounding sources\nnothing else`,
          },
        },
        {
          id: "seal-3",
          in: "sandbox",
          actor: "launcher",
          caption: "Runs setup, start, ready, seed with no agent and no model credential.",
          delta: [{ zone: "sandbox", key: "app", value: "running, seeded" }],
          refs: [LC + ":93-94", LC + ":299-343"],
          detail: {
            shape: `in order: ${M.deepScanSetupOrder.join(", ")}\neach recipe command runs before any agent exists`,
            note: "A step that fails ends the run here, before the agent step.",
          },
        },
        {
          id: "seal-4",
          in: "sandbox",
          actor: "launcher",
          caption: "Setup may reach only the recipe's registries.",
          delta: [{ zone: "sandbox", key: "network", value: "setup egress: registries only" }],
          refs: [LC + ":301-303"],
          detail: {
            note: "The dashed stub is setup's egress. It is removed at the cut, and the agent never has it.",
          },
        },
        {
          id: "seal-5",
          in: "sandbox",
          actor: "launcher",
          caption: "Network cut; the host checks that it is cut.",
          delta: [{ zone: "sandbox", key: "network", value: "cut" }],
          refs: [SR + ":157-164", LC + ":345-347"],
          detail: {
            note: "The check runs from the host, never from inside the sandbox. If anything is left open, the run fails here.",
          },
        },
        {
          id: "seal-6",
          from: "sandbox",
          to: "proxy",
          actor: "launcher",
          msg: "model route opens",
          caption: "Opens the model route: the proxy on your machine, the one way out.",
          delta: [
            { zone: "sandbox", key: "network", value: "model route only" },
            { zone: "proxy", key: "key", value: "per-run caller key" },
          ],
          refs: [SR + ":167-217", LC + ":349-364"],
          detail: {
            note: "The host checks again that nothing but the model route is open; if more is, the run fails.",
          },
        },
        {
          id: "seal-7",
          in: "launcher",
          actor: "launcher",
          caption: "Real credential stays here; the sandbox holds a placeholder caller key.",
          delta: [{ zone: "launcher", key: "credential", value: "in memory only" }],
          refs: [LC + ":13-14", SR + ":167-171"],
        },
      ],
    },
    {
      id: "brief",
      title: "Hand in the brief",
      settles: "What does the agent know?",
      end: {
        "sandbox.agent": "running",
        "sandbox.brief": SB.brief,
        "sandbox.web": "none",
        "launcher.phase": "scan clock",
      },
      beats: [
        {
          id: "brief-1",
          from: "launcher",
          to: "sandbox",
          actor: "launcher",
          msg: "brief.md",
          caption: "Hands in the brief: deep procedure, Threat pack, Scan recipe.",
          delta: [
            { zone: "sandbox", key: "brief", value: SB.brief },
            { zone: "sandbox", key: "agent", value: "running" },
          ],
          refs: [LC + ":366-407", AG + ":34", AG + ":286-302", AG + ":351-362"],
          detail: {
            shape: "see the Brief record: Sandbox › brief",
            note: "On a Verification run the finding file goes in here too, after setup and the cut, so no setup step can read it.",
            refs: [LC + ":366-368"],
          },
        },
        {
          id: "brief-2",
          in: "sandbox",
          actor: "agent",
          caption: "No web search: a query shaped by a finding would disclose it.",
          delta: [{ zone: "sandbox", key: "web", value: "none" }],
          refs: [DEEP + ":12"],
          detail: {
            note: `Its grounding is what the launcher copied in, at ${SB.grounding}, plus the repository at ${SB.workspace}.`,
          },
        },
        {
          id: "brief-3",
          in: "launcher",
          actor: "launcher",
          caption: "Setup clock ends; scan clock starts over the agent step alone.",
          delta: [{ zone: "launcher", key: "phase", value: "scan clock" }],
          refs: [LC + ":425-427"],
        },
      ],
    },
    {
      id: "walk",
      title: "Walk the attack paths",
      settles: "How does it find a candidate?",
      disclaimer:
        "Examples A and B and the dropped Low are illustrations, not real findings. Example A follows the example threat model's Authorization path.",
      end: {
        "sandbox.candA": "candidate · Authorization path",
        "sandbox.low": "✕ Low: dropped (below floor)",
        "sandbox.report": "none",
      },
      beats: [
        {
          id: "walk-1",
          in: "sandbox",
          actor: "agent",
          caption: "Reads the threat model: assets, trust boundaries, attack paths to walk.",
          delta: [{ zone: "sandbox", key: "agent", value: "walking the attack paths" }],
          refs: [DEEP + ":24", TM + ":11-33"],
          detail: {
            shape:
              "the example threat model's sections:\n  Assets · Trust boundaries · Attack paths to walk\nits example attack paths: Injection, Authorization, Secrets, Supply chain",
          },
        },
        {
          id: "walk-2",
          in: "sandbox",
          actor: "agent",
          caption: "Walks each attack path through the code, the `full` procedure.",
          delta: [
            { zone: "sandbox", key: "candA", value: "candidate · Authorization path" },
            { zone: "sandbox", key: "candB", value: "candidate · another path" },
          ],
          refs: [DEEP + ":25", SK + ":49"],
          detail: {
            note: "Example A (an example, not a real finding): an endpoint loads a record by id without checking the caller owns it.",
            refs: [TM + ":31"],
          },
        },
        {
          id: "walk-3",
          in: "sandbox",
          actor: "agent",
          caption: "Keeps reachable Medium+ only; a Deep scan never sees less than `full`.",
          delta: [{ zone: "sandbox", key: "low", value: "✕ Low: dropped (below floor)" }],
          refs: [SK + ":33", DEEP + ":25"],
        },
        {
          id: "walk-4",
          from: "sandbox",
          to: "proxy",
          actor: "agent",
          msg: "model call",
          caption: "Each model call goes out through the proxy, which counts tokens.",
          delta: [{ zone: "proxy", key: "tokens", value: `counting, under ${n(L.tokens)}` }],
          refs: [SR + ":197-206", LI + ":1-5"],
          detail: {
            shape: "see the Model call record: Model proxy › caller key",
          },
        },
        {
          id: "walk-5",
          from: "proxy",
          to: "model",
          actor: "proxy",
          msg: "forwarded call",
          caption: "Forwarded only with the run's caller key; the real key swapped in.",
          delta: [],
          refs: [SR + ":167-171", MP + ":27-37"],
        },
      ],
    },
    {
      id: "reproduce",
      title: "Reproduce in the box",
      settles: "How does a candidate become confirmed?",
      disclaimer: "Examples A and B are illustrations, not real findings.",
      end: {
        "sandbox.candA": "✓ yes · Observation ✓ · payload ✕",
        "sandbox.report": "written early, updated",
      },
      beats: [
        {
          id: "reproduce-1",
          in: "sandbox",
          actor: "agent",
          caption: "Attempts a Reproduction through the recipe's entry points and fixtures.",
          delta: [
            { zone: "sandbox", key: "candA", value: "attempting Reproduction" },
            { zone: "sandbox", key: "agent", value: "reproducing" },
          ],
          refs: [DEEP + ":26"],
        },
        {
          id: "reproduce-2",
          in: "sandbox",
          actor: "agent",
          caption: "Records yes with an Observation, no with a reason, or not attempted.",
          delta: [
            { zone: "sandbox", key: "candA", value: "✓ Reproduced: yes" },
            { zone: "sandbox", key: "candB", value: "✕ Reproduced: no" },
          ],
          refs: [DEEP + ":26", RF + ":85-93"],
          detail: {
            shape: `Reproduced: ${M.reproducedValues.join(" | ")}\n  ✓ yes            an Observation follows\n  ✕ no             a one-line reason\n  ⊘ not attempted  why not`,
          },
        },
        {
          id: "reproduce-3",
          in: "sandbox",
          actor: "agent",
          caption: "The Observation is prose: location, position, kind of input, effect seen.",
          delta: [{ zone: "sandbox", key: "candA", value: "✓ yes · Observation ✓ · payload ✕" }],
          refs: [DEEP + ":10", RF + ":91"],
          detail: {
            shape:
              "never in it: payload values, encoded strings, exact requests,\n  command sequences, timing tricks",
            note: "A maintainer can understand the finding and check a fix from it, but cannot paste it into anything.",
          },
        },
        {
          id: "reproduce-4",
          in: "sandbox",
          actor: "agent",
          caption: "Probes further along the attack paths, only the recipe's entry points.",
          delta: [{ zone: "sandbox", key: "agent", value: "probing entry points" }],
          refs: [DEEP + ":27"],
          detail: {
            note: "Never a deployed, production or third-party system, and nothing the recipe's notes keep static-only.",
          },
        },
        {
          id: "reproduce-5",
          in: "sandbox",
          actor: "agent",
          caption: "Writes the report early and updates it; a limit can end the run.",
          delta: [{ zone: "sandbox", key: "report", value: "written early, updated" }],
          refs: [DEEP + ":28"],
          detail: {
            note: "A finding that is not yet in the report when a limit fires is lost.",
          },
        },
      ],
    },
    {
      id: "ledger",
      title: "Check the ledger",
      settles: "Is it new, known, or back?",
      disclaimer: "Examples A and B are illustrations, not real findings.",
      end: {
        "sandbox.candA": "✓ yes · new: no ledger match",
        "sandbox.candB": "skipped: rejected, not reproduced",
      },
      beats: [
        {
          id: "ledger-1",
          in: "sandbox",
          actor: "agent",
          caption: "Matches each finding to ledger concept ids; a match reuses the id.",
          delta: [
            { zone: "sandbox", key: "candA", value: "✓ yes · new: no ledger match" },
            { zone: "sandbox", key: "candB", value: "✕ no · matches a rejected id" },
          ],
          refs: [DEEP + ":30-32"],
          detail: {
            note: `Example A gets a new concept id (${EX_ID}, illustrative). Deep and static runs share one concept-id space.`,
          },
        },
        {
          id: "ledger-2",
          in: "sandbox",
          actor: "agent",
          caption: "Rejected or accepted-risk returns only if reproduced, as reopening.",
          delta: [{ zone: "sandbox", key: "candB", value: "skipped: rejected, not reproduced" }],
          refs: [DEEP + ":36", RF + ":88"],
        },
        {
          id: "ledger-3",
          in: "sandbox",
          actor: "agent",
          caption: "A fixed concept returns only if reproduced, as a regression.",
          delta: [],
          refs: [DEEP + ":37"],
        },
        {
          id: "ledger-4",
          in: "sandbox",
          actor: "agent",
          caption: "Reproduction is confidence, not severity: a reproduced Low is still dropped.",
          delta: [],
          refs: [DEEP + ":13", RF + ":73"],
          detail: {
            note: "And an unreproduced Medium+ finding is still reported.",
          },
        },
      ],
    },
    {
      id: "out",
      title: "One file out",
      settles: "What leaves the box?",
      end: {
        "sandbox.status": "removed",
        "sandbox.report": "copied out: the one file",
        "launcher.report": "on host (+ Stopped: if a limit fired)",
        "github.advisory": "private draft GHSA (CI)",
        "launcher.phase": "teardown done",
      },
      beats: [
        {
          id: "out-1",
          in: "launcher",
          actor: "launcher",
          caption: "Scan over: the route closes before the report comes out.",
          delta: [
            { zone: "sandbox", key: "network", value: "closed" },
            { zone: "sandbox", key: "agent", value: "done" },
            { zone: "launcher", key: "phase", value: "copy out" },
          ],
          refs: [LC + ":442-443"],
        },
        {
          id: "out-2",
          from: "sandbox",
          to: "launcher",
          actor: "launcher",
          msg: "report.md (1 file)",
          caption: "Copies out the one report file, and nothing else.",
          delta: [
            { zone: "sandbox", key: "report", value: "copied out: the one file" },
            { zone: "launcher", key: "report", value: "on host" },
          ],
          refs: [LC + ":491-492", DEEP + ":11"],
          detail: {
            shape: "see the Report file record: Sandbox › report",
            note: "The transcript, shell history, app logs and scratch scripts stay inside and are destroyed with it.",
          },
        },
        {
          id: "out-3",
          in: "launcher",
          actor: "launcher",
          caption: "If a limit fired, the launcher adds the Stopped: line, never the agent.",
          delta: [
            { zone: "launcher", key: "report", value: "on host (+ Stopped: if a limit fired)" },
          ],
          refs: [LC + ":515-517", LI + ":117-129"],
          detail: {
            shape: `- **Stopped:** ${M.deepScanStoppedValues.join(" | ")}\nplaced after the Finding count line; any Stopped: line the agent wrote is removed\na stopped run exits ${M.deepScanStoppedExit}`,
            refs: [LI + ":47-48"],
          },
        },
        {
          id: "out-4",
          in: "launcher",
          actor: "launcher",
          caption: "Tears down the sandbox on every exit path, interrupts included.",
          delta: [
            { zone: "sandbox", key: "status", value: "removed" },
            { zone: "launcher", key: "phase", value: "teardown done" },
          ],
          refs: [LC + ":12-13", SR + ":219-245"],
        },
        {
          id: "out-5",
          from: "launcher",
          to: "github",
          actor: "ci",
          msg: "draft GHSA (CI)",
          caption: "In CI: filed as a private draft advisory; never an artifact.",
          delta: [{ zone: "github", key: "advisory", value: "private draft GHSA (CI)" }],
          refs: [WF + ":602-633"],
          detail: {
            note: "In CI this is the workflow's delivery step, after teardown, not the launcher. It uploads no workflow artifact: artifacts are world-readable on a public repository.",
          },
        },
        {
          id: "out-6",
          in: "launcher",
          actor: "launcher",
          caption: "Locally: nothing is filed or posted; you file the draft yourself.",
          delta: [],
          refs: [LC + ":552-556", SK + ":36"],
        },
      ],
    },
    {
      id: "close",
      title: "The ledger learns",
      settles: "How does the ledger learn?",
      disclaimer: "The ledger line is for example A, an illustration.",
      end: {
        "repo.ledger": "+1 line · Status fixed",
        "response.proposed": "applied by close",
      },
      beats: [
        {
          id: "close-1",
          from: "github",
          to: "response",
          actor: "person",
          msg: "draft advisories",
          caption: "A Security Response Run opens over every draft advisory.",
          delta: [{ zone: "response", key: "board", value: "a row per concept id" }],
          refs: [RUN + ":5", RUN + ":24"],
        },
        {
          id: "close-2",
          in: "response",
          actor: "person",
          caption: "Triage confirms or rejects, and proposes a ledger row; it never edits it.",
          delta: [
            { zone: "response", key: "triage", value: "confirmed" },
            { zone: "response", key: "proposed", value: "proposed ledger row" },
          ],
          refs: [TRI + ":21", OF + ":57-66"],
        },
        {
          id: "close-3",
          from: "response",
          to: "repo",
          actor: "person",
          msg: "ledger PR",
          caption: "Close appends ledger lines through one public pull request the human merges.",
          delta: [
            { zone: "repo", key: "ledger", value: "+1 line · Status fixed" },
            { zone: "response", key: "proposed", value: "applied by close" },
          ],
          refs: [RUN + ":292", RUN + ":302"],
          detail: {
            shape: "see the Ledger line record: Repository › ledger",
          },
        },
        {
          id: "close-4",
          in: "repo",
          actor: "person",
          caption:
            "The line holds concept id, status, dates, advisory, note: never the attack path.",
          delta: [],
          refs: [FL + ":5", FL + ":9"],
        },
        {
          id: "close-5",
          in: "repo",
          actor: "person",
          caption: "A Deep scan adds nothing to the ledger: no reproduced flag, ever.",
          delta: [],
          refs: [DEEP + ":39"],
          detail: {
            note: "The next Deep scan reads this ledger with the brief, and it decides what that scan skips, reopens or flags as a regression.",
          },
        },
      ],
    },
  ],
  checkpoints: [
    {
      id: "cp-rejected",
      before: "ledger-2",
      question:
        "The ledger marks this concept rejected. The scan finds it again but cannot reproduce it. What does the report do?",
      choices: ["Reports it as a new finding", "Skips it", "Reports it as reopening the decision"],
      correct: 1,
      why: "A rejected concept comes back only when reproduced; otherwise the human decision stands.",
      refs: [DEEP + ":36"],
    },
  ],
  halts: [
    {
      id: "halt-merge",
      before: "close-3",
      waitsOn:
        "The maintainer makes every row and advisory final, approves the previewed ledger lines and merges the ledger pull request.",
      gate: "Maintainer merges the ledger PR",
      refs: [RUN + ":296-302"],
    },
  ],
  inspect: {
    "repo:ref": {
      title: "The trusted ref",
      shape:
        "the default branch's tip, as this checkout has it\nthe recipe, the Threat pack and the skill files are all read there, with git",
      refs: [DS + ":327", DS + ":7-10"],
    },
    "repo:pack": {
      title: "Threat pack",
      shape: `threat model: what the agent walks (scope, assets, trust boundaries, attack paths)\nfindings ledger: what repeat scans skip, reopen or flag\ndefaults: ${M.defaultThreatPackPaths.threatModel}, ${M.defaultThreatPackPaths.findingsLedger}`,
      refs: [AG + ":25-29", TM + ":7-37", FL + ":3"],
    },
    "repo:recipe": {
      title: "Scan recipe",
      shape: `${M.defaultScanRecipePath}\nfields: ${M.scanRecipeFields.join(", ")}\nit sits beside the Threat pack, not in it`,
      refs: [RE + ":20", RE + ":28-41", "GLOSSARY.md (Scan recipe)"],
    },
    "repo:skill": {
      title: "The security-audit skill",
      shape: `.agents/skills/security-audit/\n  ${M.skillFilesHandedIn.join("\n  ")}`,
      refs: [AG + ":20-23"],
    },
    "repo:ledger": {
      title: "Ledger line",
      shape: `| Concept id | Status | First seen | Advisory | Notes |\nStatus values: ${M.ledgerStatusValues.map((s) => "`" + s + "`").join(", ")}\n\nexample (illustrative):\n| \`${EX_ID}\` | fixed | <date> | GHSA-<id> | <one public-safe line> |\nnever the attack path, evidence, file location or exploit detail`,
      refs: [FL + ":9-13", FL + ":5"],
    },
    "launcher:phase": {
      title: "Launcher phase",
      shape:
        "reading → setup clock → scan clock → copy out → teardown\nsetup clock: from the image step until the agent step starts\nscan clock: the agent step alone",
      refs: [LC + ":1-27", LC + ":425-427"],
    },
    "launcher:recipe": {
      title: "Recipe check",
      shape: `found at ${M.defaultScanRecipePath} on the trusted ref and validated,\nor refused with what is wrong; no fallback to a full audit`,
      refs: [DS + ":7-10", RE + ":20"],
    },
    "launcher:preflight": {
      title: "Pre-flight refusals",
      shape: "a GitHub token in the environment\na .env the copy-in would carry wholesale",
      refs: [PF + ":89", PF + ":103-104"],
    },
    "launcher:pack": {
      title: "Threat pack, as handed in",
      shape: "both files, read at the trusted ref\neither missing: no scan",
      refs: [AG + ":138-156", AG + ":147-153"],
    },
    "launcher:skill": {
      title: "Skill files, as handed in",
      shape: M.skillFilesHandedIn.join("\n"),
      refs: [AG + ":22-23", AG + ":114-136"],
    },
    "launcher:credential": {
      title: "The real model credential",
      shape:
        "kept in the launcher's process memory; it reaches only the model proxy\nthe sandbox gets a placeholder: the run's caller key",
      refs: [LC + ":13-14", SR + ":167-171"],
    },
    "launcher:limits": {
      title: "Limits",
      shape: `setup ${L.setupMinutes} min · scan ${L.scanMinutes} min · ${L.turns} turns · ${n(L.tokens)} tokens\nfrom launcher flags only (in CI, workflow inputs); the recipe never sets one`,
      refs: [LI + ":11-16", LI + ":1-5", RE + ":45-48"],
    },
    "launcher:report": {
      title: "Report on the host",
      shape: `the one file copied out of ${SB.report}\nthe launcher adds Stopped: when a limit ended the run`,
      refs: [LC + ":491-492", LC + ":515-517"],
    },
    "proxy:key": {
      title: "Model call",
      shape:
        "what the proxy checks:\n  the request carries the run's caller key, the only caller key it accepts\n  the real credential is swapped in here, on the host, never in the sandbox\nper-provider routes: see docs/security-audit.md (Credentials)",
      refs: [SR + ":167-171", MP + ":27-37"],
      link: {
        href: "../security-audit.md#credentials",
        text: "docs/security-audit.md (Credentials)",
      },
    },
    "proxy:tokens": {
      title: "Token cap",
      shape: `the proxy counts the model API's returned usage\npast ${n(L.tokens)} tokens it refuses, and the run stops: Stopped: tokens`,
      refs: [LI + ":1-5", SR + ":197-206"],
    },
    "proxy:refused": {
      title: "Refused requests",
      shape:
        "requests the proxy does not forward are counted in its summary\na public log gets none of it",
      refs: [SR + ":167-217", LC + ":444-450"],
    },
    "response:board": {
      title: "Security Response Run board",
      shape:
        "one pass over every open draft security advisory\none row per concept id, in a private local board\nclosed by writing the findings ledger once every row and advisory is final",
      refs: [RUN + ":5", RUN + ":24", "GLOSSARY.md (Security Response Run)"],
    },
    "response:triage": {
      title: "Triage outcome",
      shape:
        "confirmed | rejected | below-floor | …\ncarries a Proposed ledger row; triage never edits the ledger",
      refs: [TRI + ":21", OF + ":57-66"],
    },
    "response:proposed": {
      title: "Proposed ledger row",
      shape:
        "| Concept id | Status | First seen | Advisory | Notes |\nNotes: one public-safe line\nonly a Security Response Run's close applies it",
      refs: [OF + ":57-66", RUN + ":292"],
    },
    "github:advisory": {
      title: "Draft security advisory",
      shape:
        "a private draft GHSA, filed from the report by the workflow's delivery step\nnever a workflow artifact; nothing in the public log",
      refs: [WF + ":602-633", SK + ":36", "GLOSSARY.md (Private delivery)"],
    },
    "sandbox:status": {
      title: "Sandbox status",
      shape:
        "started with no mount, no host environment, no Docker socket\ntorn down on every exit path, an interrupt included",
      refs: [LC + ":245-248", LC + ":12-13", SR + ":219-245"],
    },
    "sandbox:network": {
      title: "Sandbox network",
      shape:
        "⇡ setup egress: registries only   setup steps only\n✕ cut                             checked from the host\n⇄ model route only                the proxy on your machine\n■ closed                          before the report comes out",
      refs: [LC + ":301-303", SR + ":157-164", SR + ":167-217", LC + ":442-443"],
    },
    "sandbox:workspace": {
      title: "Workspace",
      shape: `${SB.workspace}: a git archive of the trusted ref\nnever the working tree, uncommitted files or a pull request head`,
      refs: [LC + ":251-297", LC + ":53-56"],
    },
    "sandbox:grounding": {
      title: "Grounding",
      shape: `${SB.grounding}: the recipe's grounding sources,\ncopied in or fetched on the host before the agent entered`,
      refs: [LC + ":251-297", DEEP + ":12"],
    },
    "sandbox:app": {
      title: "The running app",
      shape: `setup phase, in order: ${M.deepScanSetupOrder.join(", ")}\nno agent and no model credential while it runs`,
      refs: [LC + ":93-94", LC + ":299-343"],
    },
    "sandbox:brief": {
      title: "Brief",
      shape: `${SB.brief}, its sections in order (no file text shown here):\n  Where things are: ${SB.workspace}, ${SB.grounding}, ${SB.report}\n  The deep procedure: DEEP.md\n  SKILL.md\n  report-format.md\n  The Threat pack: Threat model: <path>, then Findings ledger: <path>\n  The Scan recipe: <path>`,
      refs: [AG + ":279-283", AG + ":286-302", AG + ":351-362", LC + ":53-56"],
    },
    "sandbox:agent": {
      title: "The agent",
      shape:
        "the security-audit skill in deep mode, inside the sandbox\nits whole world: the brief, the repository copy and the grounding",
      refs: [DEEP + ":3", DEEP + ":24-28"],
    },
    "sandbox:web": {
      title: "Web tools",
      shape: "none: a search query shaped by a finding discloses it before Private delivery",
      refs: [DEEP + ":12"],
    },
    "sandbox:candA": {
      title: "Example finding A (an example, not a real finding)",
      shape: `### F1 — the record endpoint skips the owner check (example)\n\n- **Severity:** High (example)\n- **Evidence class:** code-path\n- **Asset:** user records (example)\n- **Location:** \`<path>:<line>\` (example)\n- **Attack path:** a signed-in user → asks for another user's record by id → reads it\n- **Evidence:** the handler loads the record by id and never checks the caller owns it\n- **Preconditions:** an account on the app\n- **Fix direction:** check ownership before returning the record\n- **Concept id:** \`${EX_ID}\`\n- **Reproduced:** yes\n- **Observation:** signed in as one fixture user, asking the record entry point for a\n  record another fixture user owns returned that record. (No request shown.)`,
      refs: [RF + ":29-41", RF + ":83-89", TM + ":31"],
    },
    "sandbox:candB": {
      title: "Example finding B (an example, not a real finding)",
      shape:
        "Reproduced: no, with a one-line reason\nits concept id matches a ledger row with Status rejected\n→ skipped: the human decision stands",
      refs: [DEEP + ":36", RF + ":88"],
    },
    "sandbox:low": {
      title: "Below the Medium floor",
      shape: "a Low candidate is dropped, reproduced or not\nseverity floor: Medium",
      refs: [SK + ":33", DEEP + ":13"],
    },
    "sandbox:report": {
      title: "Report file",
      shape: `${SB.report}\n## Security audit report\n- **Mode:** deep\n- **Scope:** …\n- **Date:** …\n- **Max severity:** …\n- **Finding count:** …\n- **Stopped:** ${M.deepScanStoppedValues.join(" | ")}   (only when a limit fired; the launcher adds it)\nthen the findings, then ### Open questions, then ### Notes`,
      refs: [RF + ":11-17", RF + ":75-79", RF + ":45-53", RF + ":97-103"],
    },
  },
};
