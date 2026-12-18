// Implementation scope modes. The Consumer's policy file is read from the trusted base commit,
// never from the branch a plan changes, so a diff cannot widen its own scope.
// Pure and import-free: .github/agent-runtime/implement-publish.mjs carries the path
// classifier whole, and scripts/scope-mode.static.test.mjs holds the two equal.
// See ADR 0074.

export const SCOPE_MODES = Object.freeze(["restricted", "supervised", "custom"]);
export const DEFAULT_MODE = "restricted";
export const POLICY_PATH = ".github/agent-kit/implementation.json";
export const POLICY_VERSION = 1;

/**
 * Paths whose change needs a person's approval: workflows, instructions, skills and the
 * runtime. Restricted mode refuses them; supervised and custom mode ask for a grant.
 * These globs are matched against a plan's Allowed paths, so they name only folders: a wildcard
 * such as `*` + `/README.md` would otherwise reach `.claude/README.md` and block every plan. A
 * plan that names an instruction file or any other sensitive path outright is caught by
 * `classifyPath`, and so is every changed path at publication, at any depth.
 */
export const SENSITIVE_PATHS = Object.freeze([
  ".github/workflows/**",
  ".github/actions/**",
  ".github/agent-runtime/**",
  ".github/agent-kit/**",
  ".github/agent-factory/**",
  ".github/agent-pipeline/**",
  ".github/agent-review-response/**",
  ".github/security-audit/**",
  ".github/CODEOWNERS",
  ".claude/skills/**",
  ".claude/commands/**",
  ".claude/agents/**",
  ".agents/skills/**",
  ".agent/skills/**",
]);

/** Paths no mode grants, on top of secrets and `.git`: what runs on checkout, fetch or an agent's start. */
export const PRIVILEGED_PATHS = Object.freeze([
  ".gitmodules",
  ".mcp.json",
  ".claude.json",
  ".husky/**",
  ".codex/**",
  ".cursor/**",
  ".gemini/**",
  ".opencode/**",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".claude/hooks/**",
  ".agents/hooks.json",
  ".agents/command-policy.mjs",
  ".agents/permissions*.json",
]);

const MODE_POLICY_KEYS = [
  "version",
  "mode",
  "approval_required_paths",
  "scope_paths",
  "can_push_workflows",
];
const MODE_MAX_PATHS = 50;
const MODE_MAX_PATH_LENGTH = 200;

const MODE_INSTRUCTION_FILES = new Set([
  "claude.md",
  "claude.local.md",
  "agents.md",
  "agents.override.md",
  "gemini.md",
  ".cursorrules",
  ".windsurfrules",
  ".clinerules",
  "codeowners",
]);
/** What the kit and the platform read under `.github/`: the rest of it is ordinary source. */
const MODE_GITHUB_SENSITIVE = new Set([
  "workflows",
  "actions",
  "agent-runtime",
  "agent-kit",
  "agent-factory",
  "agent-pipeline",
  "agent-review-response",
  "security-audit",
  "codeowners",
  "copilot-instructions.md",
  "instructions",
]);
const MODE_INSTRUCTION_DIRS = new Set([".claude", ".agents", ".agent", "_agent", "_agents"]);
const MODE_PRIVILEGED_DIRS = new Set([".husky", ".codex", ".cursor", ".gemini", ".opencode"]);
const MODE_PRIVILEGED_FILES = new Set([
  ".gitmodules",
  ".mcp.json",
  ".claude.json",
  "opencode.json",
  "opencode.jsonc",
]);

/** A name as a case-insensitive checkout sees it: Windows drops trailing dots and spaces. */
const foldName = (segment) => segment.toLowerCase().replace(/[. ]+$/, "");

const modeIsText = (v) => typeof v === "string" && v.trim() !== "";

/** Whether `path` is one safe, relative repository path: no empty, `.` or `..` segment. */
export const isSafeChangedPath = (path) =>
  typeof path === "string" &&
  path !== "" &&
  !path.startsWith("/") &&
  // eslint-disable-next-line no-control-regex
  !/[\\\u0000-\u001f\u007f]/.test(path) &&
  path.split("/").every((s) => s !== "" && s !== "." && s !== "..");

/**
 * Which class a changed path is in: `refused` in every mode, `sensitive` (needs a grant, and is
 * refused in restricted mode) or `ordinary`. `extra` holds the policy's own approval-required
 * globs, matched by `match(glob, path)`; they only ever add to the sensitive class.
 * @param {string} path
 * @param {{ extraSensitive?: readonly string[] }} [policy]
 * @param {(glob: string, path: string) => boolean} [match]
 * @returns {"refused" | "sensitive" | "ordinary" | "unsafe"}
 */
export function classifyPath(path, policy, match) {
  if (!isSafeChangedPath(path)) return "unsafe";
  const segments = path.split("/").map(foldName);
  const at = (dir) => segments.indexOf(dir);
  // Any segment, not the last alone: a checkout that makes `.env` a folder still reads what is in it.
  if (segments.some((s) => s === ".git" || s === ".env" || s.startsWith(".env."))) return "refused";
  if (segments.some((s) => MODE_PRIVILEGED_FILES.has(s) || MODE_PRIVILEGED_DIRS.has(s)))
    return "refused";
  const claude = at(".claude");
  if (claude !== -1) {
    const below = segments[claude + 1];
    if (below === "settings.json" || below === "settings.local.json" || below === "hooks") {
      return "refused";
    }
  }
  const agents = at(".agents");
  if (agents !== -1) {
    const below = segments[agents + 1];
    if (
      below === "hooks.json" ||
      below === "command-policy.mjs" ||
      /^permissions.*\.json$/.test(below ?? "")
    ) {
      return "refused";
    }
  }
  if (
    (segments[0] === ".github" && MODE_GITHUB_SENSITIVE.has(segments[1])) ||
    segments.some((s) => MODE_INSTRUCTION_FILES.has(s) || MODE_INSTRUCTION_DIRS.has(s))
  ) {
    return "sensitive";
  }
  // Folded like the segments above, so `SECRETS/k` and `secrets./k` are one folder to the policy.
  const folded = segments.join("/");
  if (match && (policy?.extraSensitive ?? []).some((glob) => match(glob.toLowerCase(), folded))) {
    return "sensitive";
  }
  return "ordinary";
}

/** Whether a changed path is a workflow file, which only a token with the `workflows` permission may push. */
export const isWorkflowFile = (path) => {
  const segments = String(path).split("/").map(foldName);
  return segments[0] === ".github" && segments[1] === "workflows";
};

const modeStripDot = (glob) => glob.replace(/^\.\//, "").replace(/\/+$/, "");

/** Why one policy glob is not acceptable, or null. */
function modeGlobProblem(glob) {
  if (!modeIsText(glob) || glob.length > MODE_MAX_PATH_LENGTH)
    return "must be text of at most 200 characters";
  const text = modeStripDot(glob);
  return isSafeChangedPath(text) ? null : "must be a safe relative path";
}

/** Whether a scope glob is `**`, a path or a folder as `path/**`, with no wildcard in `path`. */
const MODE_SCOPE_SHAPE = /^(?:\*\*|[^*?[\]]+(?:\/\*\*)?)$/;

function modePathList(value, key, { scope = false } = {}) {
  if (!Array.isArray(value)) return { errors: [`${key} must be a list of paths`] };
  if (value.length > MODE_MAX_PATHS)
    return { errors: [`${key} holds more than ${MODE_MAX_PATHS} paths`] };
  const errors = [];
  const list = [];
  for (const glob of value) {
    const problem = modeGlobProblem(glob);
    if (problem) {
      errors.push(`${key}: an entry ${problem}`);
      continue;
    }
    const text = modeStripDot(glob);
    if (scope && !MODE_SCOPE_SHAPE.test(text)) {
      errors.push(
        `${key}: \`${text.slice(0, 80)}\` must be \`**\`, a path or \`path/**\`, and no other wildcard`,
      );
      continue;
    }
    list.push(text);
  }
  return { errors, list };
}

/**
 * The Consumer's policy, read from the trusted base's `POLICY_PATH`. `undefined` or `null` is a
 * file that does not exist: restricted mode. A file that does exist and is not valid refuses
 * every automated change, rather than guessing what its author meant.
 * @param {string | null | undefined} text
 * @returns {{ ok: true, source: "default" | "file", policy: object } | { ok: false, errors: string[] }}
 */
export function resolvePolicy(text) {
  if (text === undefined || text === null) {
    return { ok: true, source: "default", policy: modeBuildPolicy({}) };
  }
  let data;
  try {
    data = JSON.parse(String(text));
  } catch {
    return { ok: false, errors: [`${POLICY_PATH} is not JSON`] };
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return { ok: false, errors: [`${POLICY_PATH} is not one object`] };
  }
  const errors = [];
  const unknown = Object.keys(data).filter((k) => !MODE_POLICY_KEYS.includes(k));
  if (unknown.length) errors.push(`unknown key: ${unknown.map((k) => k.slice(0, 40)).join(", ")}`);
  if (data.version !== POLICY_VERSION) errors.push(`version must be ${POLICY_VERSION}`);
  const mode = data.mode ?? DEFAULT_MODE;
  if (!SCOPE_MODES.includes(mode)) errors.push(`mode must be one of ${SCOPE_MODES.join(", ")}`);
  let extra = [];
  if ("approval_required_paths" in data) {
    const read = modePathList(data.approval_required_paths, "approval_required_paths");
    errors.push(...read.errors);
    extra = read.list ?? [];
  }
  let scope = null;
  if ("scope_paths" in data) {
    if (mode !== "custom") {
      errors.push("scope_paths applies to the custom mode only");
    } else {
      const read = modePathList(data.scope_paths, "scope_paths", { scope: true });
      errors.push(...read.errors);
      scope = read.list ?? null;
      if (read.list?.length === 0) errors.push("scope_paths must name at least one path");
    }
  } else if (mode === "custom") {
    errors.push("the custom mode needs scope_paths");
  }
  if ("can_push_workflows" in data && typeof data.can_push_workflows !== "boolean") {
    errors.push("can_push_workflows must be true or false");
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    source: "file",
    policy: modeBuildPolicy({
      mode,
      extra,
      scope,
      canPushWorkflows: data.can_push_workflows === true,
    }),
  };
}

function modeBuildPolicy({
  mode = DEFAULT_MODE,
  extra = [],
  scope = null,
  canPushWorkflows = false,
}) {
  const extraSensitive = [...new Set(extra)];
  return {
    mode,
    approvalRequiredPaths: [...SENSITIVE_PATHS, ...extraSensitive],
    extraSensitive,
    scopePaths: scope,
    canPushWorkflows,
    // What a grant is bound to besides the plan: a grant made under one policy is no grant under another.
    identity: JSON.stringify([mode, [...extraSensitive].sort(), [...(scope ?? [])].sort()]),
  };
}

const modePrefixOf = (glob) => {
  const segments = modeStripDot(glob).split("/");
  const at = segments.findIndex((s) => /[*?]/.test(s));
  return at === -1 ? segments : segments.slice(0, at);
};

/**
 * Whether every path the Allowed glob names lies inside the custom scope. Containment is read
 * from the fixed part of the glob, so a wildcard that may name a path outside is outside.
 * @param {string} glob
 * @param {readonly string[]} scopePaths
 */
export function withinScope(glob, scopePaths) {
  const prefix = modePrefixOf(glob);
  return scopePaths.some((scope) => {
    const root = modeStripDot(scope);
    if (root === "**") return true;
    const base = root.replace(/\/\*\*$/, "").split("/");
    if (base.length > prefix.length) return false;
    // The wildcard sits below the scope's own path, which then names a folder.
    return base.every((segment, i) => foldName(segment) === foldName(prefix[i]));
  });
}
