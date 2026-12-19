// The Support Level table (ADR 0028): kit-owned, harness by Stage, each cell a
// level and a link to the run that earned it. It is published inside
// `cli/harnesses.json` (ADR 0030), which `node scripts/gen_harnesses.mjs`
// writes from here and the adapters; preflight, `doctor`, `init` and the docs
// read that file.
//
// A pair starts at `documented` when its adapter merges. A level changes only
// by a pull request that edits its cell here and cites the run:
//
//   documented  merged with its adapter; no run recorded.
//   tried       one recorded run of the Stage on the harness through the
//               Launcher, in this repository, with a valid Stage result and
//               every Guard probe passing. Any other gap is named.
//   verified    a recorded run with no named gap: the Stage's whole outcome
//               landed, and the wall clock and token cap were seen to hold.
//
// A pair whose Guard probe fails has no level (`level: null`) and is refused.

/** Every Stage, in rollout order. Static security audit and Deep scan are two. */
export const STAGES = Object.freeze([
  "deep-scan",
  "security-audit",
  "review",
  "plan",
  "implement",
  "review-response",
  "resolve",
  "ci-repair",
]);

/** The Stages refused on a pair below `tried`, outside a Proving run. */
export const SECURITY_STAGES = Object.freeze(["deep-scan", "security-audit"]);

/** The levels, lowest first. */
export const SUPPORT_LEVELS = Object.freeze(["documented", "tried", "verified"]);

const documented = () => ({ level: "documented", run: null });

/**
 * The Stages this kit runs on each harness: the ones whose reusable workflow's
 * check step does not refuse it as "not wired". The static security audit's
 * step refuses by Support Level instead, so a harness it runs only as a
 * Proving run is wired there too. A contract test holds the two equal, so the
 * pull request that wires a Stage adds it here.
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const WIRED = Object.freeze({
  "claude-code": STAGES,
  codex: [
    "deep-scan",
    "security-audit",
    "review",
    "plan",
    "implement",
    "review-response",
    "resolve",
    "ci-repair",
  ],
  gemini: STAGES,
  antigravity: STAGES,
  opencode: ["deep-scan"],
  cursor: ["plan", "implement", "review"],
});

/**
 * The highest level a harness may hold, where its CLI cannot be pinned (ADR
 * 0028): Cursor CLI's backend changes behind the binary, so it stops at
 * `tried`. Building the table fails on a cell above its cap.
 * @type {Readonly<Record<string, string>>}
 */
export const LEVEL_CAPS = Object.freeze({ cursor: "tried" });

/** @type {Record<string, Record<string, { level: string | null, run: string | null }>>} */
const LEVELS = {
  "claude-code": {
    "deep-scan": {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/issues/458#issuecomment-7249921732",
    },
    "security-audit": {
      level: "verified",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/48485584309",
    },
    review: {
      level: "verified",
      run: "https://github.com/mnaimfaizy/agent-kit/issues/791#issuecomment-7568681997",
    },
    plan: {
      level: "verified",
      run: "https://github.com/mnaimfaizy/agent-kit/issues/791#issuecomment-7568681997",
    },
    implement: {
      level: "verified",
      run: "https://github.com/mnaimfaizy/agent-kit/issues/791#issuecomment-7568681997",
    },
    "review-response": {
      level: "verified",
      run: "https://github.com/mnaimfaizy/agent-kit/issues/791#issuecomment-7568681997",
    },
    resolve: documented(),
    "ci-repair": documented(),
  },
  codex: {
    "deep-scan": documented(),
    "security-audit": {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/46844164694",
    },
    review: {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/46835416383",
    },
    plan: {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/46826363622",
    },
    implement: {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/46833250256",
    },
    "review-response": {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/46837975839",
    },
    resolve: documented(),
    "ci-repair": documented(),
  },
  gemini: {
    "deep-scan": documented(),
    "security-audit": documented(),
    review: {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/47025534828",
    },
    plan: {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/47022825316",
    },
    implement: {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/47023347347",
    },
    "review-response": {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/47027665621",
    },
    resolve: documented(),
    "ci-repair": documented(),
  },
  antigravity: {
    "deep-scan": documented(),
    "security-audit": documented(),
    review: {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/47069605427",
    },
    plan: {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/47068109902",
    },
    implement: {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/47068557808",
    },
    "review-response": {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/47070131711",
    },
    resolve: documented(),
    "ci-repair": documented(),
  },
  opencode: {
    "deep-scan": documented(),
    "security-audit": documented(),
    review: documented(),
    plan: documented(),
    implement: documented(),
    "review-response": documented(),
    resolve: documented(),
    "ci-repair": documented(),
  },
  cursor: {
    "deep-scan": documented(),
    "security-audit": documented(),
    review: documented(),
    plan: {
      level: "tried",
      run: "https://github.com/mnaimfaizy/agent-kit/actions/runs/47244849657",
    },
    implement: documented(),
    "review-response": documented(),
    resolve: documented(),
    "ci-repair": documented(),
  },
};

for (const [harness, cap] of Object.entries(LEVEL_CAPS)) {
  for (const [stage, { level }] of Object.entries(LEVELS[harness])) {
    if (level !== null && SUPPORT_LEVELS.indexOf(level) > SUPPORT_LEVELS.indexOf(cap)) {
      throw new Error(`${harness} on ${stage} is ${level}, above its cap of ${cap} (ADR 0028)`);
    }
  }
}

/**
 * Each pair's cell as `harnesses.json` publishes it: its level and run, and
 * `wired`, whether this kit runs the Stage on the harness at all.
 * @type {Readonly<Record<string, Record<string, { level: string | null, run: string | null, wired: boolean }>>>}
 */
export const SUPPORT_TABLE = Object.freeze(
  Object.fromEntries(
    Object.entries(LEVELS).map(([harness, cells]) => [
      harness,
      Object.fromEntries(
        Object.entries(cells).map(([stage, cell]) => [
          stage,
          { ...cell, wired: WIRED[harness].includes(stage) },
        ]),
      ),
    ]),
  ),
);

/**
 * Whether a `pr` security audit's Fix pass runs on a harness (ADR 0055): only
 * where its `security-audit` cell cites, as `fixPass`, a recorded run that
 * pushed a fix with every Guard probe passing, or on the Proving run that is
 * to earn it. No cell cites one yet.
 * @param {{ fixPass?: string } | undefined} cell
 * @param {boolean} provingRun
 */
export const fixPassOn = (cell, provingRun) => provingRun || typeof cell?.fixPass === "string";

/**
 * The harnesses at `tried` or above on `stage`, in table order: the ones a
 * security Stage runs on outside a Proving run.
 * @param {string} stage
 * @returns {readonly string[]}
 */
export const provenHarnesses = (stage) =>
  Object.freeze(
    Object.keys(SUPPORT_TABLE).filter(
      (harness) =>
        SUPPORT_LEVELS.indexOf(SUPPORT_TABLE[harness][stage].level) >=
        SUPPORT_LEVELS.indexOf("tried"),
    ),
  );
