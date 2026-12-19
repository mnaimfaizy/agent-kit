// The rules a repair patch is held to before any push. They are the verify module's of the CI
// recovery library in one respect only: every finding is a refusal here, since
// the Stage has no person to ask. A copy and not an import because the bundled sweep cannot hold
// that module (two modules declare one name); scripts/factory-ci-repair-inspect.static.test.mjs
// runs both over one corpus, so the copy cannot stop refusing what the module refuses.

const REPAIR_MAX_FILES = 5;
const REPAIR_MAX_LINES = 150;
const REPAIR_TEST_FILE =
  /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/;
const REPAIR_SNAPSHOT = /\.snap(\.|$)|(^|\/)__snapshots__\/|\.golden$|(^|\/)golden\/|\.approved\./;
const REPAIR_MANIFEST =
  /^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|uv\.lock|poetry\.lock|Pipfile(\.lock)?|Cargo\.(lock|toml)|go\.(sum|mod)|Gemfile(\.lock)?|composer\.lock|pom\.xml|build\.gradle|requirements.*\.txt)$/;
const REPAIR_DEPENDENCY_LINE =
  /^\s*"?[@A-Za-z0-9_./-]+"?\s*(?::\s*"[~^<>=*\d]|(==|>=|<=|~=|!=|===|<|>|~)\s*\d)/;
const REPAIR_CHECK_SCRIPT = /"(pre|post)?(test|lint|check|build|verify)[^"]*"\s*:/;
const REPAIR_ASSERTION =
  /\b(assert(\.\w+)?|expect|should|self\.assert\w*|t\.(is|equal|deepEqual|true|ok|truthy))\s*\(|^\s*assert\s/;
const REPAIR_TEST_DECLARATION =
  /^\s*(it|test|describe)(\.\w+)?\s*\(|^\s*(async\s+)?def\s+test_|^\s*func\s+Test/;
const REPAIR_TRIVIAL_ASSERTION =
  /\bassert(\.ok)?\(\s*(true|1)\s*[,)]|\bexpect\(\s*true\s*\)\.(toBe|toEqual)\(\s*true|\bassert\.(equal|strictEqual|deepEqual|deepStrictEqual)\(\s*([\w.]+)\s*,\s*\5\s*[,)]|^\s*assert\s+(True|1)\s*$/;
const REPAIR_SUPPRESSION = [
  /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/,
  /\|\|\s*(true|:)\s*($|[;)&|])/,
  /eslint-disable|@ts-(ignore|expect-error|nocheck)|#\s*noqa|#\s*type:\s*ignore|#\s*pylint:\s*disable|#\s*nosec|NOSONAR|istanbul ignore|c8 ignore|pragma:\s*no cover/,
  /\bexcept(\s+[\w.]+(\s+as\s+\w+)?)?:\s*pass\b/,
  /\bcontinue-on-error\b/,
  /\bset\s+\+e\b/,
  /\.catch\(\s*(\(\s*\w*\s*\)|\w+)?\s*=>\s*(\{\s*\}|undefined|null|void 0)\s*\)/,
  /\.catch\(\s*(async\s+)?function\s*\w*\s*\([^)]*\)\s*\{\s*\}\s*\)/,
];
const REPAIR_SUPPRESSION_ACROSS_LINES = [
  /\bexcept\b[^\n]*:\s*\n\s*pass\b/,
  /\bcatch\b[^\n]*\{\s*\n\s*\}/,
];
const REPAIR_SKIP = [
  /\b(it|test|describe|suite|t)\.(skip|todo|only)\w*/,
  /\b(xit|xdescribe|xtest)\s*\(/,
  /\b(skip|todo|only)\s*:\s*(true|["'`])/,
  /@pytest\.mark\.(skip|xfail)|@unittest\.skip|\bpytest\.(skip|xfail)\s*\(/,
  /\bt\.(skip|todo)\s*\(/,
];
const REPAIR_EXCLUDES =
  /testPathIgnorePatterns|coveragePathIgnorePatterns|--deselect\b|--ignore[= ]|--exclude\b/;
const REPAIR_RETRY =
  /\bretr(y|ies|yTimes)\b\s*[:=(]|--retries\b|--retry\b|rerun-failures|nick-fields\/retry|\bflaky\b/i;
const REPAIR_COVERAGE_CONFIG =
  /(^|\/)((jest|vitest)\.config\.[^/]+|\.nycrc[^/]*|\.c8rc[^/]*|\.coveragerc|pyproject\.toml|setup\.cfg|package\.json|\.?codecov\.ya?ml)$/;
const REPAIR_COMMENT = /^\s*(\/\/|\/\*|\*|#)/;
const REPAIR_THRESHOLD =
  /\b(fail[_-]under|min[_-]?coverage|threshold|lines|branches|functions|statements)\b["']?\s*[:=]\s*(\d+(?:\.\d+)?)/;
const REPAIR_WORKFLOWS = /^\.github\/workflows\//;

const repairUnquote = (p) => p.replace(/^"(.*)"$/, "$1");
const repairStrip = (p) => (p === "/dev/null" ? null : repairUnquote(p).replace(/^[ab]\//, ""));

/** The files of a unified diff, each with its added and removed lines; a rename lists both paths. */
function repairParse(patch) {
  const files = [];
  let file = null;
  let inHunk = false;
  for (const raw of String(patch).split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.startsWith("diff --git ")) {
      const rest = line.slice("diff --git ".length);
      const at = rest.indexOf(" b/");
      file = {
        oldPath: repairStrip(at === -1 ? rest : rest.slice(0, at)),
        newPath: repairStrip(at === -1 ? rest : rest.slice(at + 1)),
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
      else if (/^rename\s+from /.test(line)) {
        file.status = "renamed";
        file.oldPath = repairUnquote(line.slice(12));
      } else if (line.startsWith("rename to ")) file.newPath = repairUnquote(line.slice(10));
      else if (line.startsWith("Binary files") || line.startsWith("GIT binary patch")) {
        file.binary = true;
      } else if (line.startsWith("--- ")) {
        file.oldPath = repairStrip(line.slice(4)) ?? file.oldPath;
      } else if (line.startsWith("+++ ")) {
        file.newPath = repairStrip(line.slice(4)) ?? file.newPath;
      }
    }
    if (/^@@ -\d+(?:,\d+)? \+\d+/.test(line)) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+")) file.added.push(line.slice(1));
    else if (line.startsWith("-")) file.removed.push(line.slice(1));
  }
  return files;
}

// The policy that authorises a repair is never edited by one, whatever the plan allows.
const REPAIR_POLICY_PATH = "ci-recovery.config.yml";

// A line that moved or reflowed leaves the file's checks as they were.
function repairCancel(removed, added) {
  const left = [...added];
  const gone = [];
  for (const r of removed) {
    const at = left.findIndex((a) => a.trim() === r.trim());
    if (at === -1) gone.push(r);
    else left.splice(at, 1);
  }
  return { removed: gone, added: left };
}

/**
 * The rules `patch` breaks, each a kit-owned id with no text of the patch in it, or an empty list
 * for a patch that may be pushed. `allowedPaths` is the plan's, as globs `covers` understands.
 * @param {{ patch: string, covers: (path: string) => boolean }} input
 * @returns {string[]}
 */
export function repairPatchRules({ patch, covers }) {
  const rules = new Set();
  const files = repairParse(patch);
  if (files.length === 0) rules.add("empty-patch");
  if (files.length > REPAIR_MAX_FILES) rules.add("too-many-files");
  let lines = 0;
  for (const file of files) {
    lines += file.added.length + file.removed.length;
    const paths = [...new Set([file.oldPath, file.newPath].filter(Boolean))];
    const path = file.newPath ?? file.oldPath ?? "";
    if (file.status === "added" || file.status === "renamed") rules.add("file-created");
    if (file.status === "deleted" || file.status === "renamed") rules.add("file-deleted");
    if (file.binary) rules.add("unreviewable-binary");
    for (const p of paths) {
      if (p === REPAIR_POLICY_PATH) rules.add("recovery-policy-edit");
      if (REPAIR_WORKFLOWS.test(p)) rules.add("workflow-edit");
      if (!covers(p)) rules.add("out-of-scope");
      if (REPAIR_SNAPSHOT.test(p)) rules.add("snapshot-change");
      const name = p.split("/").pop();
      const manifest = REPAIR_MANIFEST.test(name);
      const touched = [...file.added, ...file.removed];
      if (
        manifest ||
        (/^(package\.json|pyproject\.toml)$/.test(name) &&
          touched.some((l) => REPAIR_DEPENDENCY_LINE.test(l)))
      ) {
        rules.add("dependency-change");
      }
    }
    const isTest = paths.some((p) => REPAIR_TEST_FILE.test(p));
    const { removed, added } = repairCancel(file.removed, file.added);
    const some = (list, patterns) => list.some((l) => patterns.some((re) => re.test(l)));
    if (some(added, REPAIR_SUPPRESSION)) rules.add("suppressed-error");
    for (let i = 0; i + 1 < added.length; i += 1) {
      const pair = `${added[i]}\n${added[i + 1]}`;
      if (REPAIR_SUPPRESSION_ACROSS_LINES.some((re) => re.test(pair)))
        rules.add("suppressed-error");
    }
    // Two added lines are checked as a pair even when other lines sit between them in the file:
    // the stricter reading, as a handler split across a gap is no less empty.
    if (some(added, REPAIR_SKIP)) rules.add("skipped-test");
    if (some(added, [REPAIR_EXCLUDES])) rules.add("excluded-check");
    if (some(added, [REPAIR_RETRY])) rules.add("retry-added");
    if (isTest && some(added, [REPAIR_TRIVIAL_ASSERTION])) rules.add("weakened-assertion");
    if (
      path.split("/").pop() === "package.json" &&
      some([...added, ...removed], [REPAIR_CHECK_SCRIPT])
    ) {
      rules.add("check-command-change");
    }
    if (isTest) {
      const count = (list, re) => list.filter((l) => re.test(l)).length;
      const live = (list) => list.filter((l) => !REPAIR_COMMENT.test(l));
      const gone = count(live(removed), REPAIR_ASSERTION);
      if (gone > count(live(added), REPAIR_ASSERTION)) rules.add("assertion-removed");
      else if (gone > 0) rules.add("expectation-changed");
      if (count(removed, REPAIR_TEST_DECLARATION) > count(added, REPAIR_TEST_DECLARATION)) {
        rules.add("test-removed");
      }
    } else if (paths.some((p) => REPAIR_COVERAGE_CONFIG.test(p))) {
      const read = (list) => {
        const found = new Map();
        for (const l of list) {
          const m = REPAIR_THRESHOLD.exec(l);
          if (m) found.set(m[1], Number(m[2]));
        }
        return found;
      };
      const was = read(removed);
      const now = read(added);
      for (const [key, before] of was) {
        if (!now.has(key) || now.get(key) < before) rules.add("coverage-lowered");
      }
    }
  }
  if (lines > REPAIR_MAX_LINES) rules.add("too-many-lines");
  return [...rules];
}
