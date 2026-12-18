// The paths a build bundle's commits may never touch, whichever engine pushes it. The
// Workflow engine's publish step refuses them through receiveRound
// (.github/agent-review-response/review-response.mjs) and isHarnessPath
// (.github/agent-runtime/implement-publish.mjs). The Orchestrate engine runs from the
// npm package, which ships cli/src alone, so it keeps the same rules here.
// scripts/factory-bundle-paths.test.mjs holds the two copies equal.

/** Refused by name at any depth: what a harness loads as instructions or configuration. */
const PROTECTED_FILES = new Set([
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
  ".mcp.json",
  ".claude.json",
  ".gitmodules",
]);
const PROTECTED_DIRS_ANY_DEPTH = [".claude", ".agents/skills", ".husky"];
const PROTECTED_ROOT_DIRS = [".github/agent-runtime", ".github/workflows", ".github/actions"];

/** Every Kit-owned path (kit-owned-paths.txt), refused from the root. */
export const KIT_OWNED_PATHS = Object.freeze([
  ".agents/skills/code-review/",
  ".agents/skills/security-audit/",
  ".agents/skills/security-finding-triage/",
  ".agents/skills/security-response/",
  ".agents/skills/explainer/",
  ".agents/skills/instruction-drift-audit/",
  ".agents/skills/comment-audit/",
  ".agents/skills/qa-plan/",
  ".agents/skills/manual-qa/",
  ".agents/skills/plain-prose/",
  ".agents/skills/orchestrate/",
  ".agents/skills/address-pr-review/",
  ".agents/skills/resolve-merge-conflicts/",
  ".agents/skills/fix-ci/",
  ".github/agent-runtime/",
  ".github/agent-pipeline/",
  ".github/security-audit/",
  ".github/agent-review-response/",
  ".github/agent-factory/",
]);

/** What the other harnesses load from a checkout, refused at any depth. */
const HARNESS_NAMES = new Set(
  [
    "AGENTS.override.md",
    "GEMINI.md",
    ".agent",
    ".agents",
    "_agent",
    "_agents",
    ".codex",
    ".cursor",
    ".cursorrules",
    ".env",
    ".gemini",
    ".opencode",
    "opencode.json",
    "opencode.jsonc",
  ].map((name) => name.toLowerCase()),
);

/**
 * A segment as a case-insensitive checkout sees it: APFS and NTFS fold case, and Windows drops
 * trailing dots and spaces, so `.Claude/x` and `CLAUDE.md.` land on protected paths there.
 */
const foldSegment = (segment) => segment.toLowerCase().replace(/[. ]+$/, "");
const fold = (path) => path.split("/").map(foldSegment).join("/");

function isUnder(path, dir) {
  const [p, d] = [fold(path), fold(dir)];
  return p === d || p.startsWith(`${d}/`);
}

const FOLDED_PROTECTED_FILES = new Set([...PROTECTED_FILES].map(fold));

function isProtected(path) {
  const segments = fold(path).split("/");
  if (FOLDED_PROTECTED_FILES.has(segments.at(-1))) return true;
  if (segments.some((segment) => HARNESS_NAMES.has(segment))) return true;
  const rooted = [...PROTECTED_ROOT_DIRS, ...KIT_OWNED_PATHS.map((p) => p.replace(/\/$/, ""))];
  if (rooted.some((dir) => isUnder(path, dir))) return true;
  return PROTECTED_DIRS_ANY_DEPTH.some((dir) => {
    const parts = fold(dir).split("/");
    return segments.some((_, at) => parts.every((part, offset) => segments[at + offset] === part));
  });
}

/**
 * Harmless in a Linux object store and dangerous in a checkout elsewhere: the branch is cloned
 * on Windows too.
 */
function isUnportable(path) {
  if (/[\\:<>"|?*\u0000-\u001f\u007f]/.test(path)) return true;
  return path.split("/").some((segment) => {
    if (/[. ]$/.test(segment)) return true;
    const folded = foldSegment(segment);
    const stem = folded.split(".")[0];
    return (
      folded === ".git" ||
      folded === "git~1" ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)$/.test(stem)
    );
  });
}

/** A closing keyword before an issue reference, as receiveRound's `closesAnIssue` reads it. */
export const closesAnIssue = (message) =>
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[\s:]*(?:(?:[\w.-]+\/[\w.-]+)?#\d|gh-\d|https?:\/\/[^\s/]+\/[\w.-]+\/[\w.-]+\/issues\/\d)/i.test(
    String(message),
  );

/**
 * The one author and committer an agent's commit may have: the implement Stage's `IDENTITY`
 * (cli/src/stage/implement.mjs), which the Factory build and the security Fix pass commit as
 * too. scripts/factory-bundle-paths.test.mjs holds the copies equal.
 */
export const AGENT_COMMIT_IDENTITY = Object.freeze({
  name: "github-actions[bot]",
  email: "41898282+github-actions[bot]@users.noreply.github.com",
});

/**
 * Why a commit, read raw with `git cat-file commit`, is not the Stage's own, or null when it
 * is: `identity` when its author or committer, name and email, is not `identity` (timestamp
 * and zone are free; a header that does not parse counts as not matching), `trailer` when the
 * message has a `Co-authored-by:` or `Signed-off-by:` line in any case. The kit adds neither
 * trailer, so any is refused rather than stripped, which would change the sha.
 * The review-response publish step's `agentCommitRefusal` holds the same rule.
 */
export function agentCommitRefusal(raw, identity = AGENT_COMMIT_IDENTITY) {
  const text = String(raw);
  const end = text.indexOf("\n\n");
  const header = end < 0 ? text : text.slice(0, end);
  const message = end < 0 ? "" : text.slice(end + 2);
  const seen = { author: [], committer: [] };
  for (const line of header.split("\n")) {
    const found = /^(author|committer) ([^<>\n]*) <([^<>\n]*)> \d+ [+-]\d{4}$/.exec(line);
    if (found) seen[found[1]].push([found[2], found[3]]);
    else if (/^(?:author|committer) /.test(line)) return "identity";
  }
  for (const role of ["author", "committer"]) {
    const [only, ...rest] = seen[role];
    if (rest.length > 0 || !only || only[0] !== identity.name || only[1] !== identity.email) {
      return "identity";
    }
  }
  return /^[ \t]*(?:co-authored-by|signed-off-by)[ \t]*:/im.test(message) ? "trailer" : null;
}

/** Why a bundle's commit may not touch `path`, or null when it may. */
export function refusedBundlePath(path) {
  if (isProtected(path)) return "the bundle touches a protected path";
  if (isUnportable(path)) return "the bundle touches a path that is unsafe to check out";
  return null;
}
