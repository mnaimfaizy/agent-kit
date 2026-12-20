// Inspects a proposed CI repair patch against the repair rules before any check runs. Pure: it is
// handed the patch text and the limits, and reads and runs nothing.

import { pathMatchesGlob } from "../factory/plan/risk.mjs";
import {
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_LINES,
  MANDATORY_PROTECTED_PATHS,
  CI_RECOVERY_POLICY_PATH,
} from "./policy.mjs";

export const REJECT = "reject";
export const APPROVAL = "approval";

// A finding of kind `reject` ends the proposal whatever a person says; `approval` waits for one.
export const RULES = Object.freeze({
  "suppressed-error": REJECT,
  "assertion-removed": REJECT,
  "test-removed": REJECT,
  "weakened-assertion": REJECT,
  "skipped-test": REJECT,
  "excluded-check": REJECT,
  "coverage-lowered": REJECT,
  "retry-added": REJECT,
  "workflow-edit": REJECT,
  "recovery-policy-edit": REJECT,
  "protected-path": REJECT,
  "out-of-scope": REJECT,
  "file-created": REJECT,
  "file-deleted": REJECT,
  "too-many-files": REJECT,
  "too-many-lines": REJECT,
  "empty-patch": REJECT,
  "snapshot-change": APPROVAL,
  "expectation-changed": APPROVAL,
  "dependency-change": APPROVAL,
  "check-command-change": APPROVAL,
  "unreviewable-binary": APPROVAL,
});

// The CLI contract test scans every source file for the import keyword followed by a quote, so
// the rename header is matched by pattern rather than spelled out in one literal.
const RENAME_FROM = /^rename\s+from /;
const unquote = (p) => p.replace(/^"(.*)"$/, "$1");
const stripPrefix = (p) => (p === "/dev/null" ? null : unquote(p).replace(/^[ab]\//, ""));

/**
 * Split a unified diff into files with their added and removed lines. A rename reports both
 * paths, because a protected file moved away is still a protected file changed.
 */
export function parsePatch(patch) {
  const files = [];
  let file = null;
  let newLine = 0;
  let inHunk = false;
  for (const raw of String(patch).split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.startsWith("diff --git ")) {
      const rest = line.slice("diff --git ".length);
      const at = rest.indexOf(" b/");
      file = {
        oldPath: stripPrefix(at === -1 ? rest : rest.slice(0, at)),
        newPath: stripPrefix(at === -1 ? rest : rest.slice(at + 1)),
        status: "modified",
        binary: false,
        added: [],
        removed: [],
      };
      files.push(file);
      inHunk = false;
      continue;
    }
    if (!file) continue;
    if (!inHunk) {
      if (line.startsWith("new file mode")) file.status = "added";
      else if (line.startsWith("deleted file mode")) file.status = "deleted";
      else if (RENAME_FROM.test(line)) {
        file.status = "renamed";
        file.oldPath = unquote(line.slice(12));
      } else if (line.startsWith("rename to ")) file.newPath = unquote(line.slice(10));
      else if (line.startsWith("Binary files") || line.startsWith("GIT binary patch"))
        file.binary = true;
      else if (line.startsWith("--- ")) file.oldPath = stripPrefix(line.slice(4)) ?? file.oldPath;
      else if (line.startsWith("+++ ")) file.newPath = stripPrefix(line.slice(4)) ?? file.newPath;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) {
      newLine = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+")) file.added.push({ text: line.slice(1), line: newLine++ });
    else if (line.startsWith("-")) file.removed.push({ text: line.slice(1) });
    else if (line.startsWith(" ")) newLine += 1;
  }
  return files;
}

const TEST_FILE =
  /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/;
const SNAPSHOT = /\.snap(\.|$)|(^|\/)__snapshots__\/|\.golden$|(^|\/)golden\/|\.approved\./;
const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "bun.lock",
  "uv.lock",
  "poetry.lock",
  "Pipfile.lock",
  "Cargo.lock",
  "go.sum",
  "Gemfile.lock",
  "composer.lock",
]);
const MANIFESTS = new Set([
  "go.mod",
  "Cargo.toml",
  "Gemfile",
  "pom.xml",
  "build.gradle",
  "Pipfile",
]);
const DEPENDENCY_LINE =
  /^\s*"?[@A-Za-z0-9_./-]+"?\s*(?::\s*"[~^<>=*\d]|(==|>=|<=|~=|!=|===|<|>|~)\s*\d)/;
const CHECK_SCRIPT = /"(pre|post)?(test|lint|check|build|verify)[^"]*"\s*:/;

const ASSERTION =
  /\b(assert(\.\w+)?|expect|should|self\.assert\w*|t\.(is|equal|deepEqual|true|ok|truthy))\s*\(|^\s*assert\s/;
const TEST_DECLARATION =
  /^\s*(it|test|describe)(\.\w+)?\s*\(|^\s*(async\s+)?def\s+test_|^\s*func\s+Test/;
const TRIVIAL_ASSERTION =
  /\bassert(\.ok)?\(\s*(true|1)\s*[,)]|\bexpect\(\s*true\s*\)\.(toBe|toEqual)\(\s*true|\bassert\.(equal|strictEqual|deepEqual|deepStrictEqual)\(\s*([\w.]+)\s*,\s*\5\s*[,)]|^\s*assert\s+(True|1)\s*$/;
const SUPPRESSION = [
  /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/,
  /\|\|\s*(true|:)\s*($|[;)&|])/,
  /eslint-disable|@ts-(ignore|expect-error|nocheck)|#\s*noqa|#\s*type:\s*ignore|#\s*pylint:\s*disable|#\s*nosec|NOSONAR|istanbul ignore|c8 ignore|pragma:\s*no cover/,
  /\bexcept(\s+[\w.]+(\s+as\s+\w+)?)?:\s*pass\b/,
  /\bcontinue-on-error\b/,
  /\bset\s+\+e\b/,
  /\.catch\(\s*(\(\s*\w*\s*\)|\w+)?\s*=>\s*(\{\s*\}|undefined|null|void 0)\s*\)/,
  /\.catch\(\s*(async\s+)?function\s*\w*\s*\([^)]*\)\s*\{\s*\}\s*\)/,
];
// A handler laid out over two added lines is as empty as one on a single line.
const SUPPRESSION_ACROSS_LINES = [/\bexcept\b[^\n]*:\s*\n\s*pass\b/, /\bcatch\b[^\n]*\{\s*\n\s*\}/];
const SKIP = [
  /\b(it|test|describe|suite|t)\.(skip|todo|only)\w*/,
  /\b(xit|xdescribe|xtest)\s*\(/,
  /\b(skip|todo|only)\s*:\s*(true|["'`])/,
  /@pytest\.mark\.(skip|xfail)|@unittest\.skip|\bpytest\.(skip|xfail)\s*\(/,
  /\bt\.(skip|todo)\s*\(/,
];
const EXCLUDES =
  /testPathIgnorePatterns|coveragePathIgnorePatterns|--deselect\b|--ignore[= ]|--exclude\b/;
const RETRY =
  /\bretr(y|ies|yTimes)\b\s*[:=(]|--retries\b|--retry\b|rerun-failures|nick-fields\/retry|\bflaky\b/i;
const COVERAGE_CONFIG =
  /(^|\/)((jest|vitest)\.config\.[^/]+|\.nycrc[^/]*|\.c8rc[^/]*|\.coveragerc|pyproject\.toml|setup\.cfg|package\.json|\.?codecov\.ya?ml)$/;
const COMMENT = /^\s*(\/\/|\/\*|\*|#)/;
const THRESHOLD =
  /\b(fail[_-]under|min[_-]?coverage|threshold|lines|branches|functions|statements)\b["']?\s*[:=]\s*(\d+(?:\.\d+)?)/;

// A line that moved or reflowed leaves the file's checks as they were, so only what one side
// holds that the other does not is judged.
function cancel(removed, added) {
  const left = [...added];
  const gone = [];
  for (const r of removed) {
    const at = left.findIndex((a) => a.text.trim() === r.text.trim());
    if (at === -1) gone.push(r);
    else left.splice(at, 1);
  }
  return { removed: gone, added: left };
}

const matchesAny = (globs, path) => globs.some((g) => pathMatchesGlob(g, path));
const baseName = (p) => p.split("/").pop();

function dependencyChange(file, path) {
  const name = baseName(path);
  if (LOCKFILES.has(name) || MANIFESTS.has(name) || /^requirements.*\.txt$/.test(name)) return true;
  if (name !== "package.json" && name !== "pyproject.toml") return false;
  return [...file.added, ...file.removed].some((l) => DEPENDENCY_LINE.test(l.text));
}

/**
 * Inspect `patch` against the repair rules. `allowedPaths` is the scope the recovery was
 * authorised for; without it nothing is in scope. Consumers' `protectedPaths` only add to the
 * mandatory ones.
 * @param {{ patch: string, allowedPaths?: string[], protectedPaths?: string[], maxFiles?: number, maxLines?: number }} input
 * @returns {{ verdict: "rejected" | "needs-approval" | "clean", findings: object[], files: number, lines: number, additiveRegressionTest: boolean }}
 */
export function inspectPatch({
  patch,
  allowedPaths = [],
  protectedPaths = [],
  maxFiles = DEFAULT_MAX_FILES,
  maxLines = DEFAULT_MAX_LINES,
}) {
  const findings = [];
  const note = (rule, path, detail = {}) => {
    if (!findings.some((f) => f.rule === rule && f.path === path && f.line === detail.line))
      findings.push({ rule, kind: RULES[rule], path, ...detail });
  };
  const protectedGlobs = [...MANDATORY_PROTECTED_PATHS, ...protectedPaths];
  const files = parsePatch(patch);
  if (files.length === 0) note("empty-patch", null);

  let lines = 0;
  for (const file of files) {
    lines += file.added.length + file.removed.length;
    const paths = [...new Set([file.oldPath, file.newPath].filter(Boolean))];
    const path = file.newPath ?? file.oldPath;
    if (file.status === "added") note("file-created", path);
    if (file.status === "deleted") note("file-deleted", path);
    if (file.status === "renamed") {
      note("file-created", file.newPath);
      note("file-deleted", file.oldPath);
    }
    for (const p of paths) {
      if (p === CI_RECOVERY_POLICY_PATH) note("recovery-policy-edit", p);
      else if (pathMatchesGlob(".github/workflows/**", p)) note("workflow-edit", p);
      else if (matchesAny(protectedGlobs, p)) note("protected-path", p);
      if (!matchesAny(allowedPaths, p)) note("out-of-scope", p);
      if (SNAPSHOT.test(p)) note("snapshot-change", p);
      if (dependencyChange(file, p)) note("dependency-change", p);
    }
    if (file.binary) note("unreviewable-binary", path);

    const isTest = paths.some((p) => TEST_FILE.test(p));
    const { removed, added } = cancel(file.removed, file.added);
    const each = (list, patterns, rule) => {
      for (const l of list)
        if (patterns.some((re) => re.test(l.text))) note(rule, path, { line: l.line });
    };
    each(added, SUPPRESSION, "suppressed-error");
    for (let i = 0; i + 1 < added.length; i += 1) {
      if (added[i + 1].line !== added[i].line + 1) continue;
      const pair = `${added[i].text}\n${added[i + 1].text}`;
      if (SUPPRESSION_ACROSS_LINES.some((re) => re.test(pair)))
        note("suppressed-error", path, { line: added[i].line });
    }
    each(added, SKIP, "skipped-test");
    each(added, [EXCLUDES], "excluded-check");
    each(added, [RETRY], "retry-added");
    if (isTest) each(added, [TRIVIAL_ASSERTION], "weakened-assertion");
    if (
      path &&
      baseName(path) === "package.json" &&
      [...added, ...removed].some((l) => CHECK_SCRIPT.test(l.text))
    )
      note("check-command-change", path);

    if (isTest) {
      const count = (list, re) => list.filter((l) => re.test(l.text)).length;
      // A commented-out assertion no longer runs, so it must not count as one that was kept.
      const live = (list) => list.filter((l) => !COMMENT.test(l.text));
      const gone = count(live(removed), ASSERTION);
      const came = count(live(added), ASSERTION);
      if (gone > came) note("assertion-removed", path);
      else if (gone > 0) note("expectation-changed", path);
      if (count(removed, TEST_DECLARATION) > count(added, TEST_DECLARATION))
        note("test-removed", path);
    } else if (paths.some((p) => COVERAGE_CONFIG.test(p))) {
      const was = new Map();
      for (const l of removed) {
        const m = THRESHOLD.exec(l.text);
        if (m) was.set(m[1], Number(m[2]));
      }
      const now = new Map();
      for (const l of added) {
        const m = THRESHOLD.exec(l.text);
        if (m) now.set(m[1], Number(m[2]));
      }
      for (const [key, before] of was)
        if (!now.has(key) || now.get(key) < before) note("coverage-lowered", path, { key });
    }
  }
  if (files.length > maxFiles) note("too-many-files", null, { count: files.length, max: maxFiles });
  if (lines > maxLines) note("too-many-lines", null, { count: lines, max: maxLines });

  const additiveRegressionTest =
    files.length > 0 &&
    files.every(
      (f) =>
        f.status === "modified" &&
        f.removed.length === 0 &&
        TEST_FILE.test(f.newPath ?? "") &&
        f.added.some((l) => TEST_DECLARATION.test(l.text)),
    );
  const verdict = findings.some((f) => f.kind === REJECT)
    ? "rejected"
    : findings.length > 0
      ? "needs-approval"
      : "clean";
  return { verdict, findings, files: files.length, lines, additiveRegressionTest };
}
