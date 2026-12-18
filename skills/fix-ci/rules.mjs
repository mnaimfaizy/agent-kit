// Judges a proposed correction before any check runs. Pure: it gets the patch text and the scope.

export const REJECT = "reject";
export const APPROVAL = "approval";

// `reject` ends the proposal whatever a person says; `approval` waits for the digest of this exact patch.
export const RULES = Object.freeze({
  "empty-patch": REJECT,
  "out-of-scope": REJECT,
  "protected-path": REJECT,
  "file-created": REJECT,
  "file-deleted": REJECT,
  "too-many-files": REJECT,
  "too-many-lines": REJECT,
  "suppressed-error": REJECT,
  "skipped-test": REJECT,
  "excluded-check": REJECT,
  "retry-added": REJECT,
  "assertion-removed": REJECT,
  "weakened-assertion": REJECT,
  "test-removed": REJECT,
  "coverage-lowered": REJECT,
  "expectation-changed": APPROVAL,
  "snapshot-change": APPROVAL,
  "dependency-change": APPROVAL,
  "check-command-change": APPROVAL,
  "unreviewable-binary": APPROVAL,
});

export const MAX_FILES = 10;
export const MAX_LINES = 400;

const PROTECTED = [".github/workflows/**", ".github/agent-factory/**", "ci-recovery.config.yml"];

const unquote = (p) => p.replace(/^"(.*)"$/, "$1");
const stripPrefix = (p) => (p === "/dev/null" ? null : unquote(p).replace(/^[ab]\//, ""));

/** Split a unified diff into files with their added and removed lines; a rename reports both paths. */
export function parsePatch(patch) {
  const files = [];
  let file = null;
  let line = 0;
  let inHunk = false;
  const lines = String(patch)
    .split("\n")
    .map((raw) => raw.replace(/\r$/, ""));
  for (const [n, text] of lines.entries()) {
    // A `diff -u` patch has no `diff --git` line; a removed line that starts with `-- ` is told apart by the `+++` and `@@` lines after it.
    const plainHeader =
      text.startsWith("--- ") &&
      lines[n + 1]?.startsWith("+++ ") &&
      lines[n + 2]?.startsWith("@@") &&
      (file === null || inHunk);
    if (plainHeader) {
      const named = (header) => stripPrefix(header.slice(4).split("\t")[0]);
      const oldPath = named(text);
      const newPath = named(lines[n + 1]);
      file = {
        oldPath,
        newPath,
        status: oldPath === null ? "added" : newPath === null ? "deleted" : "modified",
        binary: false,
        added: [],
        removed: [],
      };
      files.push(file);
      inHunk = false;
      continue;
    }
    if (text.startsWith("diff --git ")) {
      const rest = text.slice("diff --git ".length);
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
      if (text.startsWith("new file mode")) file.status = "added";
      else if (text.startsWith("deleted file mode")) file.status = "deleted";
      else if (text.startsWith("rename from ")) {
        file.status = "renamed";
        file.oldPath = unquote(text.slice(12));
      } else if (text.startsWith("rename to ")) file.newPath = unquote(text.slice(10));
      else if (text.startsWith("Binary files") || text.startsWith("GIT binary patch"))
        file.binary = true;
      else if (text.startsWith("--- "))
        file.oldPath = stripPrefix(text.slice(4).split("\t")[0]) ?? file.oldPath;
      else if (text.startsWith("+++ "))
        file.newPath = stripPrefix(text.slice(4).split("\t")[0]) ?? file.newPath;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) {
      line = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (text.startsWith("+")) file.added.push({ text: text.slice(1), line: line++ });
    else if (text.startsWith("-")) file.removed.push({ text: text.slice(1) });
    else if (text.startsWith(" ")) line += 1;
  }
  return files;
}

/** `**` crosses folders, `*` and `?` do not, and a glob ending in `/` means everything under it. */
export function globToRegExp(glob) {
  let source = "";
  const text = glob.endsWith("/") ? `${glob}**` : glob;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "*" && text[i + 1] === "*") {
      i += 1;
      if (text[i + 1] === "/") {
        i += 1;
        source += "(?:.*/)?";
      } else source += ".*";
    } else if (c === "*") source += "[^/]*";
    else if (c === "?") source += "[^/]";
    else source += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

const matchesAny = (globs, path) => globs.some((g) => globToRegExp(g).test(path));
const baseName = (p) => p.split("/").pop();

const TEST_FILE =
  /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/;
const SNAPSHOT = /\.snap(\.|$)|(^|\/)__snapshots__\/|\.golden$|(^|\/)golden\/|\.approved\./;
const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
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
const CHECKER_CONFIG = new RegExp(
  [
    String.raw`eslint\.config\.[cm]?[jt]s`,
    String.raw`\.eslintrc(\.[a-z]+)?`,
    String.raw`\.eslintignore`,
    String.raw`(tsconfig|jsconfig)[^/]*\.json`,
    String.raw`\.prettierrc(\.[a-z]+)?`,
    String.raw`prettier\.config\.[cm]?[jt]s`,
    String.raw`\.prettierignore`,
    String.raw`\.mocharc(\.[a-z]+)?`,
    String.raw`(jest|vitest|playwright|biome)\.config\.[^/]+`,
    String.raw`biome\.jsonc?`,
    String.raw`\.?ruff\.toml`,
    String.raw`(\.mypy\.ini|mypy\.ini|pytest\.ini|tox\.ini|setup\.cfg|\.flake8|\.pylintrc|noxfile\.py)`,
    String.raw`pyproject\.toml`,
    String.raw`\.pre-commit-config\.ya?ml`,
    String.raw`\.golangci\.[a-z]+`,
    String.raw`(GNU)?[Mm]akefile`,
    String.raw`\.stylelintrc(\.[a-z]+)?`,
  ]
    .map((p) => `(?:${p})`)
    .join("|")
    .replace(/^/, "^(?:") + ")$",
);
const CHECK_SCRIPT = /"(pre|post)?(test|lint|check|build|verify|format)[^"]*"\s*:/;

const ASSERTION =
  /\b(assert(\.\w+)?|expect|should|self\.assert\w*|t\.(is|equal|deepEqual|true|ok|truthy))\s*\(|^\s*assert\s/;
const TEST_DECLARATION =
  /^\s*(it|test|describe)(\.\w+)?\s*\(|^\s*(async\s+)?def\s+test_|^\s*func\s+Test/;
const TRIVIAL_ASSERTION =
  /\bassert(\.ok)?\(\s*(true|1)\s*[,)]|\bexpect\(\s*true\s*\)\.(toBe|toEqual)\(\s*true|\bassert\.(equal|strictEqual|deepEqual|deepStrictEqual)\(\s*([\w.]+)\s*,\s*\5\s*[,)]|^\s*assert\s+(True|1)\s*$/;
const SUPPRESSION = [
  /\bcatch\s*(\([^)]*\))?\s*\{\s*(\/\*[^*]*\*\/\s*)?\}/,
  /\|\|\s*(true|:)\s*($|[;)&|])/,
  /eslint-disable|@ts-(ignore|expect-error|nocheck)|#\s*noqa|#\s*type:\s*ignore|#\s*pylint:\s*disable|#\s*nosec|istanbul ignore|c8 ignore|pragma:\s*no cover/,
  /\bexcept(\s+[\w.]+(\s+as\s+\w+)?)?:\s*pass\b/,
  /\bcontinue-on-error\b/,
  /\bset\s+\+e\b/,
  /\.catch\(\s*(\(\s*\w*\s*\)|\w+)?\s*=>\s*(\{\s*\}|undefined|null|void 0)\s*\)/,
];
// A handler laid out over two added lines is as empty as one on a single line.
const SUPPRESSION_ACROSS_LINES = [
  /\bexcept\b[^\n]*:\s*\n\s*pass\b/,
  /\bcatch\b[^\n]*\{\s*\n\s*\}/,
  /\.catch\([^\n]*=>\s*\{\s*\n\s*\}\s*\)/,
];
const SKIP = [
  /\b(it|test|describe|suite|t)\.(skip|todo|only)\w*/,
  /\b(xit|xdescribe|xtest)\s*\(/,
  /\b(skip|todo|only)\s*:\s*(true|["'`])/,
  /@pytest\.mark\.(skip|xfail)|@unittest\.skip|\bpytest\.(skip|xfail)\s*\(/,
];
const EXCLUDES =
  /testPathIgnorePatterns|coveragePathIgnorePatterns|--deselect\b|--ignore[= ]|--exclude\b/;
const RETRY = /\bretr(y|ies|yTimes)\b\s*[:=(]|--retries\b|--retry\b|rerun-failures|\bflaky\b/i;
const COVERAGE_CONFIG =
  /(^|\/)((jest|vitest)\.config\.[^/]+|\.nycrc[^/]*|\.c8rc[^/]*|\.coveragerc|pyproject\.toml|setup\.cfg|package\.json|\.?codecov\.ya?ml)$/;
const COMMENT = /^\s*(\/\/|\/\*|\*|#)/;
const THRESHOLD =
  /\b(fail[_-]under|min[_-]?coverage|threshold|lines|branches|functions|statements)\b["']?\s*[:=]\s*(\d+(?:\.\d+)?)/;

const trailingComment = (text) => text.replace(/\s*(\/\/|#).*$/, "");

function contiguousRuns(added) {
  const runs = [];
  for (const l of added) {
    const run = runs.at(-1);
    if (run && run.at(-1).line + 1 === l.line) run.push(l);
    else runs.push([l]);
  }
  return runs;
}

// A line that moved or was reflowed leaves the file's checks as they were, so only what one side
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

function dependencyChange(file, path) {
  const name = baseName(path);
  if (LOCKFILES.has(name) || MANIFESTS.has(name) || /^requirements.*\.txt$/.test(name)) return true;
  if (name !== "package.json" && name !== "pyproject.toml") return false;
  return [...file.added, ...file.removed].some((l) => DEPENDENCY_LINE.test(l.text));
}

/**
 * Without `allowedPaths` nothing is in scope.
 * `runnerFiles` are the files the checks run; a non-test one changing asks for approval.
 * @param {{ patch: string, allowedPaths?: string[], runnerFiles?: string[], maxFiles?: number, maxLines?: number }} input
 * @returns {{ verdict: "rejected" | "needs-approval" | "clean", findings: object[], files: string[], lines: number, additiveTest: boolean }}
 */
export function inspectPatch({
  patch,
  allowedPaths = [],
  runnerFiles = [],
  maxFiles = MAX_FILES,
  maxLines = MAX_LINES,
}) {
  const findings = [];
  const note = (rule, path, detail = {}) => {
    if (!findings.some((f) => f.rule === rule && f.path === path && f.line === detail.line))
      findings.push({ rule, kind: RULES[rule], path, ...detail });
  };
  const files = parsePatch(patch);
  if (files.length === 0) note("empty-patch", null);

  let lines = 0;
  const touched = new Set();
  for (const file of files) {
    lines += file.added.length + file.removed.length;
    const paths = [...new Set([file.oldPath, file.newPath].filter(Boolean))];
    for (const p of paths) touched.add(p);
    const path = file.newPath ?? file.oldPath;
    if (file.status === "added") note("file-created", path);
    if (file.status === "deleted") note("file-deleted", path);
    if (file.status === "renamed") {
      note("file-created", file.newPath);
      note("file-deleted", file.oldPath);
    }
    for (const p of paths) {
      if (matchesAny(PROTECTED, p)) note("protected-path", p);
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
    for (const run of contiguousRuns(added)) {
      // A comment or a blank line inside a handler leaves it as empty as no line at all.
      const code = run.filter((l) => l.text.trim() !== "" && !COMMENT.test(l.text));
      for (let i = 0; i + 1 < code.length; i += 1) {
        const pair = `${trailingComment(code[i].text)}\n${trailingComment(code[i + 1].text)}`;
        if (SUPPRESSION_ACROSS_LINES.some((re) => re.test(pair)))
          note("suppressed-error", path, { line: code[i].line });
      }
    }
    each(added, SKIP, "skipped-test");
    each(added, [EXCLUDES], "excluded-check");
    each(added, [RETRY], "retry-added");
    if (isTest) each(added, [TRIVIAL_ASSERTION], "weakened-assertion");
    // Turning a rule off or loosening a compiler option passes the check without fixing anything.
    if (
      (baseName(path) === "package.json" &&
        [...added, ...removed].some((l) => CHECK_SCRIPT.test(l.text))) ||
      paths.some((p) => CHECKER_CONFIG.test(baseName(p))) ||
      (!isTest && paths.some((p) => runnerFiles.includes(p)))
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
      const read = (list) => {
        const found = new Map();
        for (const l of list) {
          const m = THRESHOLD.exec(l.text);
          if (m) found.set(m[1], Number(m[2]));
        }
        return found;
      };
      const was = read(removed);
      const now = read(added);
      for (const [key, before] of was)
        if (!now.has(key) || now.get(key) < before) note("coverage-lowered", path, { key });
    }
  }
  if (files.length > maxFiles) note("too-many-files", null, { count: files.length, max: maxFiles });
  if (lines > maxLines) note("too-many-lines", null, { count: lines, max: maxLines });

  // A test that only grows is the shape of a regression test; it does not prove the test fails without the fix.
  const additiveTest = files.some(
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
  return { verdict, findings, files: [...touched], lines, additiveTest };
}
