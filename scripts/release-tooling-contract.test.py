"""Contract test: the two-step release tooling refuses what broke past cuts.

`scripts/release.py` (run as `prepare-release.sh` and `cut-release.sh`) is
exercised against throwaway git repositories with a bare `origin`, never the
real remote. `gh` is replaced by a fake, so no test reaches GitHub; `--open-pr`
runs the real Kit-owned runner (ADR 0050) over that fake. Each cut
of the 1.0.0 line hit one of these:

- a stale local tag from an earlier `--apply` stopped a later `--apply --publish`;
- the tag carried a private tagger email, and GitHub refused the push (GH007);
- the dry run refused off `main`, where release prep happens.

The workflow half: `publish-cli.yml` creates the GitHub Release from
`release-notes/<tag>.md` before it publishes to npm.
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Iterator, Mapping
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts"
PUBLISH = ROOT / ".github" / "workflows" / "publish-cli.yml"
CI = ROOT / ".github" / "workflows" / "ci.yml"
CLI_OS = ROOT / ".github" / "workflows" / "cli-os.yml"

_spec = importlib.util.spec_from_file_location("agent_kit_release", SCRIPTS / "release.py")
release = importlib.util.module_from_spec(_spec)
# dataclasses look the module up by name while it loads.
sys.modules[_spec.name] = release
_spec.loader.exec_module(release)

NOREPLY = "1+maintainer@users.noreply.github.com"
PRIVATE = "maintainer@example.com"
GIT_ENV_DROP = ("GIT_COMMITTER_EMAIL", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_AUTHOR_NAME", "EMAIL", "GIT_DIR")

SEED = {
    "cli/package.json": '{\n  "name": "x",\n  "version": "1.0.0-beta.1"\n}\n',
    "README.md": (
        "> **Status:** pre-release (`1.0.0-beta`). `v1.0.0-alpha.1` is **broken**; use v1.0.0-alpha.3.\n\n"
        "## Quickstart\n\n```bash\nnpx @mnaimfaizy/agent-kit init --tag v1.0.0-beta.1\n```\n"
    ),
    "examples/audit-caller.yml": "uses: o/agent-kit/.github/workflows/audit.yml@v1.0.0-beta.1\n",
    "docs/releases.md": (
        "Published as (`v1.0.0-beta.1` → `1.0.0-beta.1`).\n\n"
        "## Broken releases\n\n| `v1.0.0-beta.1` | Broken | why | `v1.0.0-beta.2` |\n\n"
        "## Other\n\nNot pins: v11.0.0-beta.1, v1.0.0-beta.10, 1.0.0-beta.1x.\n"
    ),
    "docs/adr/0001-x.md": "Decided at v1.0.0-beta.1.\n",
    "CHANGELOG.md": (
        "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- A new thing.\n\n"
        "## [1.0.0-beta.1] - 2026-01-01\n\n- Shipped in v1.0.0-beta.1.\n"
    ),
    "release-notes/v1.0.0-beta.1.md": "Notes for v1.0.0-beta.1.\n",
    "scripts/release-snapshot-manifest.txt": "README.md\nCHANGELOG.md\ncli/package.json\n",
}


def g(*args: str, env: dict | None = None) -> str:
    done = subprocess.run(["git", *args], capture_output=True, text=True, encoding="utf-8", env=env, check=False)
    assert done.returncode == 0, f"git {' '.join(args)}: {done.stderr}"
    return done.stdout.strip()


def write(path: str, text: str) -> None:
    file = Path(path)
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding="utf-8", newline="")


def read(path: str) -> str:
    return Path(path).read_text(encoding="utf-8")


class FakeGh:
    """Stands in for `gh`: green CI, no Release, no runs, unless a test says otherwise."""

    def __init__(self) -> None:
        self.installed = True
        self.signed_in = True
        self.checks = {name: ("completed", "success") for name in release.REQUIRED_CHECKS + release.CLI_OS_CHECKS}
        self.release_url: str | None = None
        self.runs: list[dict] = []
        # Extra check runs as (name, status, conclusion, started_at), beside the green ones above.
        self.extra_checks: list[tuple[str, str, str, str]] = []
        self.open_pr = False
        # What the runner wrote to GitHub: (API path, request body).
        self.pr_writes: list[tuple[str, dict]] = []
        # Open issues labelled as a failed Guard probe, by URL; None: gh cannot list them.
        self.guard_issues: list[str] | None = []
        self.calls: list[list[str]] = []

    def __call__(self, args: list[str], stdin: str | None = None) -> subprocess.CompletedProcess:
        if not self.installed:
            raise FileNotFoundError("gh")
        self.calls.append(args)

        def done(code: int, out: str = "", err: str = "") -> subprocess.CompletedProcess:
            return subprocess.CompletedProcess(["gh", *args], code, out, err)

        if args[:2] == ["api", "user"]:
            return done(0, "maintainer") if self.signed_in else done(1, err="not logged in")
        if args[0] == "api" and "check-runs" in args[1]:
            rows = [(n, s, c, "2026-11-14T10:00:00Z") for n, (s, c) in self.checks.items()] + self.extra_checks
            return done(0, "".join("\t".join(row) + "\n" for row in rows))
        if args[:2] == ["issue", "list"]:
            if self.guard_issues is None:
                return done(1, err="HTTP 502")
            return done(0, json.dumps([{"url": url} for url in self.guard_issues]))
        if args[:2] == ["release", "view"]:
            return done(0, self.release_url) if self.release_url else done(1, err="release not found")
        if args[:2] == ["run", "list"]:
            return done(0, json.dumps(self.runs))
        raise AssertionError(f"unexpected gh call: {args}")


# `agent-kit pr open` itself, with real `git` and a `gh` that records what it was asked to write.
RUNNER_DRIVER = """
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [cli, log, open, ...argv] = process.argv.slice(2);
const { main } = await import(pathToFileURL(cli).href);
const writes = [];
const pull = { number: 1, html_url: "https://github.com/o/r/pull/1" };
const runner = (cmd, args, opts = {}) => {
  if (cmd === "git") return spawnSync(cmd, args, { cwd: opts.cwd, encoding: "utf8" });
  const at = args.indexOf("--input");
  if (at === -1) {
    return { status: 0, stdout: JSON.stringify(open === "open" ? [pull] : []), stderr: "" };
  }
  writes.push([args[at - 1], JSON.parse(readFileSync(args[at + 1], "utf8"))]);
  return { status: 0, stdout: JSON.stringify(pull), stderr: "" };
};
process.exitCode = await main(argv, {
  cwd: process.cwd(),
  env: {},
  runner,
  stdout: (s) => console.log(s),
  stderr: (s) => console.error(s),
});
writeFileSync(log, JSON.stringify(writes));
"""


def fake_pr_runner(fake: FakeGh, tmp: Path):
    """Stands in for the `node cli/bin/agent-kit.mjs` process only: the runner's code is the real one."""
    driver, log = tmp / "runner-driver.mjs", tmp / "runner-writes.json"
    driver.write_text(RUNNER_DRIVER, encoding="utf-8")

    def run_runner(args: list[str]) -> subprocess.CompletedProcess:
        log.unlink(missing_ok=True)
        done = subprocess.run(
            ["node", str(driver), str(ROOT / "cli" / "src" / "cli.mjs"), str(log), "open" if fake.open_pr else "none"]
            + args,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        if log.is_file():
            fake.pr_writes += [(path, body) for path, body in json.loads(log.read_text(encoding="utf-8"))]
        return done

    return run_runner


@contextlib.contextmanager
def sandbox() -> Iterator[FakeGh]:
    """A repo cloned from a bare `origin` holding tag v1.0.0-beta.1; cwd is the clone."""
    saved_env, saved_cwd = dict(os.environ), os.getcwd()
    saved_gh, saved_slug = release.run_gh, release.repo_slug
    saved_runner = release.run_pr_runner
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        try:
            base = Path(tmp)
            config = base / "gitconfig"
            config.write_text(
                f"[user]\n\tname = Maintainer\n\temail = {NOREPLY}\n[init]\n\tdefaultBranch = main\n"
                "[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n",
                encoding="utf-8",
            )
            for name in GIT_ENV_DROP:
                os.environ.pop(name, None)
            os.environ["GIT_CONFIG_GLOBAL"] = str(config)
            os.environ["GIT_CONFIG_NOSYSTEM"] = "1"
            g("init", "-q", "--bare", str(base / "origin.git"))
            seed = base / "seed"
            g("init", "-q", str(seed))
            os.chdir(seed)
            for path, text in SEED.items():
                write(path, text)
            g("add", "-A")
            g("commit", "-qm", "seed")
            g("tag", "-a", "v1.0.0-beta.1", "-m", "Release v1.0.0-beta.1")
            g("push", "-q", str(base / "origin.git"), "main", "v1.0.0-beta.1")
            os.chdir(base)
            g("clone", "-q", str(base / "origin.git"), "work")
            os.chdir(base / "work")
            fake = FakeGh()
            release.run_gh = fake
            release.run_pr_runner = fake_pr_runner(fake, base)
            release.repo_slug = lambda: "o/r"
            yield fake
        finally:
            os.chdir(saved_cwd)
            os.environ.clear()
            os.environ.update(saved_env)
            release.run_gh, release.repo_slug = saved_gh, saved_slug
            release.run_pr_runner = saved_runner


def run(*argv: str) -> tuple[int, str]:
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = release.main(list(argv))
    return code, out.getvalue() + err.getvalue()


def origin_tag(tag: str) -> str:
    return g("ls-remote", "--tags", "origin", f"refs/tags/{tag}")


def ready_main(tag: str = "v1.0.0-beta.2") -> str:
    """Run prepare, fill in the notes, and merge the branch to main on origin, as the PR would."""
    code, out = run("prepare", "--tag", tag, "--date", "2026-11-14")
    assert code == 0, out
    write(f"release-notes/{tag}.md", f"Real notes for {tag}.\n")
    g("add", "-A")
    g("commit", "-qm", f"chore: prepare {tag}")
    g("switch", "-q", "main")
    g("merge", "-q", "--ff-only", f"chore/release-{tag}")
    g("push", "-q", "origin", "main")
    return g("rev-parse", "HEAD")


def on_main(files: dict[str, str]) -> None:
    """Commit files to main and push them, so prepare's branch (cut from origin/main) has them."""
    for path, text in files.items():
        write(path, text)
    g("add", "-A")
    g("commit", "-qm", "fixture")
    g("push", "-q", "origin", "main")


# --- prepare ----------------------------------------------------------------


def test_prepare_writes_the_release_prep_branch_and_pushes_nothing() -> None:
    with sandbox():
        before = {path: read(path) for path in ("release-notes/v1.0.0-beta.1.md", "docs/adr/0001-x.md")}
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--date", "2026-11-14")
        assert code == 0, out
        assert g("branch", "--show-current") == "chore/release-v1.0.0-beta.2"
        # Every pin of the previous tag moves, found by search, not from a list of files.
        assert json.loads(read("cli/package.json"))["version"] == "1.0.0-beta.2"
        assert "--tag v1.0.0-beta.2" in read("README.md")
        assert "@v1.0.0-beta.2" in read("examples/audit-caller.yml")
        releases = read("docs/releases.md")
        assert releases.startswith("Published as (`v1.0.0-beta.2` → `1.0.0-beta.2`).")
        # History stays: broken-tag rows, other versions, ADRs and older notes.
        assert "| `v1.0.0-beta.1` | Broken |" in releases
        assert "v11.0.0-beta.1, v1.0.0-beta.10, 1.0.0-beta.1x" in releases
        assert "`v1.0.0-alpha.1` is **broken**; use v1.0.0-alpha.3" in read("README.md")
        assert {path: read(path) for path in before} == before
        # [Unreleased] moves into a dated section and is left empty.
        changelog = read("CHANGELOG.md")
        assert "## [Unreleased]\n\n## [1.0.0-beta.2] - 2026-11-14\n\n### Added\n\n- A new thing.\n\n" in changelog
        assert "## [1.0.0-beta.1] - 2026-01-01\n\n- Shipped in v1.0.0-beta.1.\n" in changelog
        # Notes come from the template, tag filled in, marked for the author.
        notes = read("release-notes/v1.0.0-beta.2.md")
        assert release.NOTES_MARKER in notes and "upgrade --tag v1.0.0-beta.2" in notes
        assert "{{" not in notes and "template-end" not in notes
        assert "Release snapshot check passed." in out
        # Nothing reached origin; the commands are printed instead.
        assert g("ls-remote", "--heads", "origin", "chore/release-v1.0.0-beta.2") == ""
        # The pull request goes through the Kit-owned runner, which pushes: no push or `gh` call by hand.
        assert "--open-pr" in out and "Kit-owned runner" in out and "agent-kit.mjs pr open" in out
        assert "git push" not in out and "gh pr create" not in out


def test_prepare_is_safe_to_re_run_and_never_overwrites_notes() -> None:
    with sandbox():
        assert run("prepare", "--tag", "v1.0.0-beta.2", "--date", "2026-11-14")[0] == 0
        write("release-notes/v1.0.0-beta.2.md", "Written by hand.\n")
        files = {path: read(path) for path in ("CHANGELOG.md", "README.md", "cli/package.json")}
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--date", "2026-11-15")
        assert code == 0, out
        assert "re-running" in out and "exists already" in out
        assert {path: read(path) for path in files} == files
        assert read("release-notes/v1.0.0-beta.2.md") == "Written by hand.\n"


REGISTER_FIXTURE = """\
# A comment, as the real register has.

- kind: variable
  old: OLD_FLAG
  replacement: NEW_FLAG_NAME
  release: 1.0.0-beta.2
  allowed_paths:
    - cli/src/x.mjs
- kind: input
  old: gone_input
  replacement: null
  release: 1.0.0-beta.2
  allowed_paths: []
- kind: variable
  old: EARLIER_FLAG
  replacement: EARLIER_NEW
  release: 1.0.0-beta.1
  allowed_paths: []
"""


def test_prepare_puts_the_tag_s_register_entries_in_the_notes() -> None:
    with sandbox():
        on_main({"docs/deprecations.yml": REGISTER_FIXTURE})
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--date", "2026-11-14")
        assert code == 0, out
        notes = read("release-notes/v1.0.0-beta.2.md")
        action = notes.split("### Consumer action\n", 1)[1].split("\n### ", 1)[0]
        assert "the old names no longer work" in action
        table = [line for line in action.splitlines() if line.lstrip().startswith("|")]
        assert table == [
            "  | Kind     | Old          | New                          |",
            "  | -------- | ------------ | ---------------------------- |",
            "  | variable | `OLD_FLAG`   | `NEW_FLAG_NAME`              |",
            "  | input    | `gone_input` | Removed, with no replacement |",
        ], table
        assert "EARLIER_FLAG" not in notes, "an entry for another release is not in these notes"
        # The maintainer still finishes the notes around the table.
        template = release.notes_from_template("v1.0.0-beta.2", [])
        assert action.count(release.NOTES_MARKER) == 1
        assert notes.count(release.NOTES_MARKER) == template.count(release.NOTES_MARKER)
        assert "{{" not in notes


def test_prepare_writes_no_table_without_entries_for_the_release() -> None:
    with sandbox():
        # No register at all: the seed repository has none.
        assert run("prepare", "--tag", "v1.0.0-beta.2", "--date", "2026-11-14")[0] == 0
        without = read("release-notes/v1.0.0-beta.2.md")
    with sandbox():
        # A register whose entries are all for other releases.
        on_main({"docs/deprecations.yml": REGISTER_FIXTURE.replace("release: 1.0.0-beta.2", "release: 1.0.0-beta.1")})
        assert run("prepare", "--tag", "v1.0.0-beta.2", "--date", "2026-11-14")[0] == 0
        assert read("release-notes/v1.0.0-beta.2.md") == without
    assert "|" not in without and "no longer work" not in without
    assert "### Consumer action\n\n- TODO(release-notes): what a Consumer must do" in without


def test_prepare_leaves_the_register_s_release_fields_alone() -> None:
    """#361: a register entry's `release` is the release its change shipped in, history, not a pin."""
    with sandbox():
        on_main({"docs/deprecations.yml": REGISTER_FIXTURE})
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--date", "2026-11-14")
        assert code == 0, out
        # The entry that shipped in the previous tag keeps it; those written ahead keep the new one.
        assert read("docs/deprecations.yml") == REGISTER_FIXTURE
        # A re-run on the release branch reads that branch's register: its notes still list
        # only the new release's entries, never the previous release's.
        Path("release-notes/v1.0.0-beta.2.md").unlink()
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--date", "2026-11-14")
        assert code == 0, out
        assert read("docs/deprecations.yml") == REGISTER_FIXTURE
        notes = read("release-notes/v1.0.0-beta.2.md")
        assert "`OLD_FLAG`" in notes and "`gone_input`" in notes
        assert "EARLIER_FLAG" not in notes, "the previous release's entry is not in these notes"


def test_prepare_never_adds_the_table_to_existing_notes() -> None:
    with sandbox():
        on_main({"docs/deprecations.yml": REGISTER_FIXTURE, "release-notes/v1.0.0-beta.2.md": "Written by hand.\n"})
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--date", "2026-11-14")
        assert code == 0, out
        assert "release-notes/v1.0.0-beta.2.md: exists; left as is." in out
        assert read("release-notes/v1.0.0-beta.2.md") == "Written by hand.\n"


def test_prepare_refuses_a_register_outside_its_shape_before_writing() -> None:
    with sandbox():
        on_main(
            {
                "docs/deprecations.yml": REGISTER_FIXTURE.replace(
                    "  release: 1.0.0-beta.2\n", "  release: '1.0.0-beta.2'\n", 1
                )
            }
        )
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--date", "2026-11-14")
        assert code == 1
        assert "docs/deprecations.yml:6: not in the register's shape" in out, out
        assert not Path("release-notes/v1.0.0-beta.2.md").exists()
        assert "## [Unreleased]\n\n### Added" in read("CHANGELOG.md"), "nothing is written before the refusal"
        # Not even the branch, so a re-run after the fix does not stop on "Branch ... exists".
        assert g("branch", "--show-current") == "main"
        assert g("branch", "--list", "chore/release-v1.0.0-beta.2") == ""


REAL_REGISTER = ROOT / release.REGISTER


def real_register_entries(text: str) -> list[dict[str, str | None]]:
    """The real register, read by the release tool's strict reader. A shape it refuses fails here,
    with the `ReleaseError` naming `docs/deprecations.yml:<line>`, not at the next `prepare`."""
    try:
        return release.register_entries(text, f"in {release.REGISTER}")
    except release.ReleaseError as error:
        raise AssertionError(str(error)) from None


def skip(reason: str) -> None:
    """Skip under pytest; under plain `python` say so and let the `__main__` block go on."""
    if "pytest" in sys.modules:
        import pytest

        pytest.skip(reason)
    print(f"skipped: {reason}", file=sys.stderr)


def installed_prettier(root: Path, env: Mapping[str, str]) -> Path | None:
    """The repository's prettier, or None after a skip. In CI (`CI` is `true` or `1`) it fails instead of skipping,
    so a Tests job without `npm ci` cannot hide the notes check (#295)."""
    # On Windows, npm's .bin/prettier is a POSIX shell shim that subprocess cannot start; use its .cmd.
    prettier = root / "node_modules" / ".bin" / ("prettier.cmd" if os.name == "nt" else "prettier")
    if prettier.is_file():
        return prettier
    reason = f"prettier is not installed ({prettier.relative_to(root).as_posix()} missing); run `npm ci`"
    assert env.get("CI", "").lower() not in ("true", "1"), reason
    skip(reason)
    return None


def test_the_strict_reader_reads_every_entry_of_the_real_register() -> None:
    text = REAL_REGISTER.read_text(encoding="utf-8")
    entries = real_register_entries(text)
    lenient = yaml.safe_load(text)
    assert len(entries) == len(lenient), (
        f"release.py's reader found {len(entries)} entries in {release.REGISTER}, PyYAML {len(lenient)}"
    )


def test_a_missing_prettier_fails_in_ci_instead_of_skipping() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        try:
            installed_prettier(Path(tmp), {"CI": "true"})
        except AssertionError as error:
            assert "prettier is not installed" in str(error) and "npm ci" in str(error), error
        else:
            raise AssertionError("installed_prettier went on without prettier while CI is set")


def test_notes_with_the_real_register_s_entries_pass_prettier() -> None:
    prettier = installed_prettier(ROOT, os.environ)
    if prettier is None:
        return
    entries = real_register_entries(REAL_REGISTER.read_text(encoding="utf-8"))
    tag = f"v{entries[-1]['release']}"
    notes = release.notes_from_template(tag, entries)
    # The table's header row, as `deprecations_block` writes it: the notes are not checked without one.
    assert "  | Kind " in notes, f"the notes for {tag} have no register table"
    with tempfile.TemporaryDirectory() as tmp:
        # Beside copies of the repository's prettier config. Not in release-notes/, which .prettierignore
        # lists (shipped notes are history), so `prettier --check .` never checks notes written there.
        for name in (".prettierrc.json", ".editorconfig"):
            shutil.copy(ROOT / name, Path(tmp) / name)
        page = Path(tmp) / f"{tag}.md"
        page.write_text(notes, encoding="utf-8", newline="")
        done = subprocess.run(
            [str(prettier), "--check", page.name], cwd=tmp, capture_output=True, text=True, check=False
        )
    assert done.returncode == 0, f"the rendered notes for {tag} fail prettier --check:\n{done.stdout}{done.stderr}"


def test_prepare_commits_only_finished_notes_and_can_open_the_pr() -> None:
    with sandbox() as fake:
        assert run("prepare", "--tag", "v1.0.0-beta.2")[0] == 0
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--commit")
        assert code == 1 and "Not committing" in out and release.NOTES_MARKER in out
        write("release-notes/v1.0.0-beta.2.md", "Real notes.\n")
        # GitHub refuses a pushed commit with a private address (GH007) too.
        g("config", "user.email", PRIVATE)
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--commit")
        assert code == 1 and "The commit author uses an address at example.com" in out and PRIVATE not in out
        g("config", "--unset", "user.email")
        write("scratch-secret.txt", "not for the PR\n")
        pushes: list[tuple[str, ...]] = []
        real_git = release.git

        def spy(*args: str, check: bool = True) -> str:
            if args[0] == "push":
                pushes.append(args)
            return real_git(*args, check=check)

        release.git = spy
        try:
            code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--open-pr")
        finally:
            release.git = real_git
        assert code == 0, out
        assert "scratch-secret.txt" not in g("show", "--name-only", "--format=", "HEAD")
        assert "Not committed (untracked, not written by prepare)" in out
        assert "release-notes/v1.0.0-beta.2.md" in g("show", "--name-only", "--format=", "HEAD")
        title = "chore: prepare changelog and release notes for v1.0.0-beta.2"
        assert g("log", "-1", "--format=%s") == title
        # The runner pushes the branch and opens the pull request; release.py does neither itself.
        assert pushes == []
        head = g("rev-parse", "HEAD")
        assert g("ls-remote", "--heads", "origin", "chore/release-v1.0.0-beta.2").startswith(head)
        assert g("rev-parse", "--abbrev-ref", "@{upstream}") == "origin/chore/release-v1.0.0-beta.2"
        assert "Opened https://github.com/o/r/pull/1" in out
        [(path, request)] = fake.pr_writes
        assert path == "repos/o/r/pulls"
        assert request["title"] == title and request["base"] == "main"
        assert request["head"] == "chore/release-v1.0.0-beta.2" and request["draft"] is False
        # The runner accepted the body, so it has the sections and the Reversible line.
        body = request["body"]
        assert "from `v1.0.0-beta.1` to `v1.0.0-beta.2`" in body
        assert "release-notes/v1.0.0-beta.2.md" in body
        assert "bash scripts/cut-release.sh --tag v1.0.0-beta.2 --apply --publish" in body
        assert body.rstrip().splitlines()[-1] == not_assessed_line()
        # A re-run updates the pull request that is open, through the runner too.
        fake.open_pr = True
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--open-pr")
        assert code == 0 and "Updated https://github.com/o/r/pull/1" in out, out
        path, request = fake.pr_writes[-1]
        assert path == "repos/o/r/pulls/1" and request == {"title": title, "body": body}


def not_assessed_line() -> str:
    """The runner's own Merge risk line for a pull request that kit automation writes (ADR 0050)."""
    source = (ROOT / "cli" / "src" / "pull-request" / "body.mjs").read_text(encoding="utf-8")
    match = re.search(r'PR_REVERSIBLE_NOT_ASSESSED =\s*"([^"]+)"', source)
    assert match
    return match.group(1)


def finished_notes(tag: str = "v1.0.0-beta.2") -> None:
    assert run("prepare", "--tag", tag)[0] == 0
    write(f"release-notes/{tag}.md", "Real notes.\n")


def test_open_pr_reports_why_the_runner_opened_nothing() -> None:
    with sandbox() as fake:
        finished_notes()
        # Another clone pushed to the release branch after this one was created.
        g("push", "-q", "origin", "main:refs/heads/chore/release-v1.0.0-beta.2")
        g("switch", "-q", "main")
        write("other.txt", "theirs\n")
        g("add", "other.txt")
        g("commit", "-qm", "theirs")
        g("push", "-q", "--force", "origin", "HEAD:refs/heads/chore/release-v1.0.0-beta.2")
        g("reset", "-q", "--hard", "HEAD~1")
        g("switch", "-q", "chore/release-v1.0.0-beta.2")
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--open-pr")
        assert code == 1 and "The Kit-owned runner opened no pull request" in out, out
        assert "has commits this branch does not" in out
        # No bare `git push` is suggested: its lease would trust what the runner has just fetched.
        assert "run again with --force-with-lease" in out and "git push" not in out
        # The flag keeps the runner's guard: commits this branch never held are not replaced.
        theirs = g("ls-remote", "--heads", "origin", "chore/release-v1.0.0-beta.2")
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--open-pr", "--force-with-lease")
        assert code == 1 and "someone else pushed" in out, out
        assert g("ls-remote", "--heads", "origin", "chore/release-v1.0.0-beta.2") == theirs
        assert fake.pr_writes == []


def test_open_pr_replaces_a_rebased_branch_only_with_force_with_lease() -> None:
    with sandbox() as fake:
        finished_notes()
        assert run("prepare", "--tag", "v1.0.0-beta.2", "--open-pr")[0] == 0
        fake.open_pr = True
        g("commit", "-q", "--amend", "-m", "chore: amended")
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--open-pr")
        assert code == 1 and "run again with --force-with-lease" in out, out
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--open-pr", "--force-with-lease")
        assert code == 0, out
        assert "Its title and body were replaced" in out
        assert g("ls-remote", "--heads", "origin", "chore/release-v1.0.0-beta.2").startswith(g("rev-parse", "HEAD"))


def test_force_with_lease_is_refused_without_open_pr() -> None:
    with sandbox():
        for flags in ((), ("--commit",), ("--push",)):
            code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--force-with-lease", *flags)
            assert code == 1 and "--force-with-lease works only with --open-pr" in out, out
            # Refused before anything is written, the release branch included.
            assert g("branch", "--show-current") == "main"


def test_the_next_step_keeps_a_from_tag() -> None:
    # Without it, `--open-pr` would name another previous tag in the pull request's body.
    with sandbox():
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--from", "v1.0.0-beta.1")
        assert code == 0 and "re-run with --open-pr --from v1.0.0-beta.1." in out, out


def test_open_pr_needs_node_and_a_signed_in_gh() -> None:
    with sandbox() as fake:
        finished_notes()
        fake.signed_in = False
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--open-pr")
        assert code == 1 and "gh is not signed in" in out and "open the pull request" in out, out
        assert fake.pr_writes == []
        assert g("ls-remote", "--heads", "origin", "chore/release-v1.0.0-beta.2") == ""
        fake.signed_in = True

        def no_node(args: list[str]) -> subprocess.CompletedProcess:
            raise FileNotFoundError("node")

        release.run_pr_runner = no_node
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--open-pr")
        assert code == 1 and "Node is required" in out, out


def test_prepare_refuses_a_branch_that_exists_only_on_origin() -> None:
    with sandbox():
        g("push", "-q", "origin", "main:refs/heads/chore/release-v1.0.0-beta.2")
        code, out = run("prepare", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "exists on origin already" in out
        assert "git switch --track origin/chore/release-v1.0.0-beta.2" in out
        assert g("branch", "--show-current") == "main"


def test_bump_leaves_pre_releases_prose_and_tooling_of_a_stable_tag_alone() -> None:
    # A stable old tag moves only where it is pin-shaped.
    pins = (
        "uses: o/r/.github/workflows/a.yml@v1.0.0 #v1.0.0 --tag v1.0.0 TAG=v1.0.0 e.g. `v1.0.0`"
        ' for example `v1.0.0` from tag `v1.0.0` agent-kit@1.0.0 "version": "1.0.0"\n'
    )
    bumped, count = release.bump_text(pins, "v1.0.0", "v1.0.1")
    assert bumped == pins.replace("1.0.0", "1.0.1") and count == 9
    prose = (
        'starts at `v1.0.0`; the `1.0.0` line; "refs/tags/v1.0.0"; "1.0.0" dep; v1.0.0-beta.1, v1.0.0-rc.1;'
        " the 1.0.0 line; v1.0.0.md\n"
    )
    assert release.bump_text(prose, "v1.0.0", "v1.0.1") == (prose, 0)
    bumped, _ = release.bump_text(
        "v1.0.0-beta.5 @1.0.0-beta.5 v1.0.0-beta.50 v1.0.0-beta.5-x\n", "v1.0.0-beta.5", "v1.0.0-beta.6"
    )
    assert bumped == "v1.0.0-beta.6 @1.0.0-beta.6 v1.0.0-beta.50 v1.0.0-beta.5-x\n"
    # "broken" as a word marks history; "unbroken" does not.
    bumped, _ = release.bump_text(
        "unbroken @v1.0.0-beta.5\nis broken: @v1.0.0-beta.5\n", "v1.0.0-beta.5", "v1.0.0-beta.6"
    )
    assert bumped == "unbroken @v1.0.0-beta.6\nis broken: @v1.0.0-beta.5\n"
    # Tooling, contract tests and lockfiles carry example tags or dependency versions, not pins.
    for path in (
        "scripts/release.py",
        "scripts/release-notes-template.md",
        "tests/skills/qa-plan/x.test.mjs",
        "package-lock.json",
        "cli/uv.lock",
    ):
        assert release.is_history(path), path
    # The Deprecation register records the release each change shipped in (#361).
    assert release.is_history("docs/deprecations.yml")
    # So does the findings ledger: `released vX` is the release each fix shipped in.
    assert release.is_history("security/findings-ledger.md")
    # A published approval set is held by its digests, and only the folder at the top is one.
    assert release.is_history("release-approvals/1.0.0/approval.json")
    for path in ("x/release-approvals/1.0.0/approval.json", "release-approvals-old/1.0.0/approval.json"):
        assert not release.is_history(path), path
    assert not release.is_history("docs/getting-started.md")


def test_bump_leaves_phrases_about_older_releases_alone() -> None:
    # beta.14's prep moved "Upgrading from `v1.0.0-beta.13` or earlier." to beta.14 (#572).
    text = (
        "**Upgrading from `v1.0.0-beta.5` or earlier.** Then run --tag v1.0.0-beta.5.\n"
        "Releases before v1.0.0-beta.5 used old names; prior to `v1.0.0-beta.5` too.\n"
        "Tags v1.0.0-beta.5 or older are gone.\n"
        "Pin @v1.0.0-beta.5 before you start.\n"
    )
    kept: list[str] = []
    bumped, count = release.bump_text(text, "v1.0.0-beta.5", "v1.0.0-beta.6", kept)
    assert bumped == (
        "**Upgrading from `v1.0.0-beta.5` or earlier.** Then run --tag v1.0.0-beta.6.\n"
        "Releases before v1.0.0-beta.5 used old names; prior to `v1.0.0-beta.5` too.\n"
        "Tags v1.0.0-beta.5 or older are gone.\n"
        "Pin @v1.0.0-beta.6 before you start.\n"
    )
    assert count == 2
    assert [line.split(":", 1)[0] for line in kept] == ["1", "2", "3"]
    # A stable old tag's pin shapes follow the same rule.
    bumped, _ = release.bump_text("from tag `v1.0.0` or earlier; e.g. `v1.0.0`\n", "v1.0.0", "v1.0.1")
    assert bumped == "from tag `v1.0.0` or earlier; e.g. `v1.0.1`\n"


def test_bump_moves_the_tag_of_the_approval_check_on_its_page() -> None:
    path = "docs/design/release-approval.md"
    text = (ROOT / path).read_text(encoding="utf-8")
    call = "    uses: mnaimfaizy/agent-kit/.github/workflows/release-approval-check-reusable.yml@"
    [line] = [line for line in text.splitlines() if line.startswith(call)]
    assert not release.is_history(path)
    bumped, _ = release.bump_text(text, line.removeprefix(call), "v9.9.9")
    assert [line for line in bumped.splitlines() if line.startswith(call)] == [f"{call}v9.9.9"]


def test_bump_leaves_a_line_marked_release_history_alone() -> None:
    # beta.15's prep moved init's FIRST_HARNESS_TAG, the first tag with cli/harnesses.json (#631).
    text = 'const FIRST_HARNESS_TAG = "v1.0.0-beta.5"; // release:history\nconst PIN = "v1.0.0-beta.5";\n'
    bumped, count = release.bump_text(text, "v1.0.0-beta.5", "v1.0.0-beta.6")
    assert bumped == ('const FIRST_HARNESS_TAG = "v1.0.0-beta.5"; // release:history\nconst PIN = "v1.0.0-beta.6";\n')
    assert count == 1


def test_cutting_releases_names_everything_the_bump_leaves_alone() -> None:
    # docs/cutting-releases.md lists the bump's history rules by hand: keep it in step with them.
    page = (ROOT / "docs/cutting-releases.md").read_text(encoding="utf-8")
    for path in release.HISTORY_PATHS:
        # A page under docs/ links a sibling by its name alone, e.g. (deprecations.yml).
        named = f"`{path}`" in page or (path.startswith("docs/") and f"({path[len('docs/') :]})" in page)
        assert named, f"docs/cutting-releases.md does not name {path}"
    assert f"`{release.HISTORY_MARKER}`" in page
    assert "[Broken releases]" in page


def test_init_marks_its_first_harness_tag_as_history() -> None:
    init = (ROOT / "cli/src/init.mjs").read_text(encoding="utf-8")
    line = next(row for row in init.splitlines() if row.startswith("const FIRST_HARNESS_TAG ="))
    assert release.HISTORY_MARKER in line


def test_prepare_leaves_the_findings_ledger_and_upgrade_notes_alone() -> None:
    with sandbox():
        ledger = "| `some-finding` | released v1.0.0-beta.1 | 2026-01-01 | n/a | fixed |\n"
        on_main(
            {
                "security/findings-ledger.md": ledger,
                "docs/getting-started.md": "**Upgrading from `v1.0.0-beta.1` or earlier.**\n\nTAG=v1.0.0-beta.1\n",
            }
        )
        code, out = run("prepare", "--tag", "v1.0.0-beta.2")
        assert code == 0, out
        assert read("security/findings-ledger.md") == ledger
        upgrade = "**Upgrading from `v1.0.0-beta.1` or earlier.**\n\n"
        assert read("docs/getting-started.md") == upgrade + "TAG=v1.0.0-beta.2\n"
        assert "Left as history" in out and "docs/getting-started.md:1:**Upgrading from" in out
        assert "findings-ledger" not in out


def test_prepare_leaves_every_byte_of_a_published_approval_set_alone() -> None:
    pin = "@mnaimfaizy/agent-kit@1.0.0-beta.1 v1.0.0-beta.1"
    # Spaces at a line's end, a CRLF and no last line break: what a rewrite would also change.
    text = f"// npx {pin}  \r\n// {pin}"
    names = (
        "approval.json",
        "expected.json",
        "verifier/cli/src/harness/custom/schema.mjs",
        "verifier/scripts/candidate-manifest.mjs",
        "verifier/scripts/candidate-manifest.schema.json",
        "verifier/scripts/cli-package-expected.schema.json",
        "verifier/scripts/verify-cli-package.mjs",
    )
    published = [f"release-approvals/1.0.0-beta.1/{name}" for name in names]
    beside = [
        f"{folder}/1.0.0-beta.1/{name}" for folder in ("x/release-approvals", "release-approvals-old") for name in names
    ]
    with sandbox():
        on_main(dict.fromkeys(published + beside, text))
        code, out = run("prepare", "--tag", "v1.0.0-beta.2")
        assert code == 0, out
        for path in published:
            assert Path(path).read_bytes() == text.encode(), path
        for path in beside:
            assert Path(path).read_bytes() == text.replace("beta.1", "beta.2").encode(), path
        changed = g("diff", "--name-only", "HEAD").splitlines()
        assert not [path for path in changed if path.startswith("release-approvals/")]
        assert "  release-approvals/" not in out


def test_ci_judges_every_published_approval_set_before_it_installs_anything() -> None:
    workflow = yaml.safe_load(CI.read_text(encoding="utf-8"))
    lint = workflow["jobs"]["lint"]
    steps = lint["steps"]
    command = "node scripts/release-approval.mjs check-all"
    at = [i for i, step in enumerate(steps) if "release-approval" in str(step)]
    assert len(at) == 1
    # No condition, environment, shell or `continue-on-error`: nothing hides a refusal.
    assert steps[at[0]] == {"name": "Release approvals (every published set)", "run": command}
    assert steps[at[0] - 1]["uses"].startswith("actions/setup-node@")
    assert steps[at[0] + 1]["name"] == "Install dev deps"
    assert all("uses" in step for step in steps[: at[0]]), "nothing of another package has run"
    # A shallow clone cannot answer, so the tool refuses there.
    assert steps[0]["uses"].startswith("actions/checkout@") and steps[0]["with"]["fetch-depth"] == 0
    assert not {"if", "continue-on-error", "needs"} & set(lint)


def test_prepare_re_run_keeps_a_pin_reverted_by_hand() -> None:
    # beta.14's `--open-pr` re-run bumped hand-reverted files again (#572).
    with sandbox():
        assert run("prepare", "--tag", "v1.0.0-beta.2")[0] == 0
        assert "@v1.0.0-beta.2" in read("examples/audit-caller.yml")
        g("checkout", "HEAD", "--", "examples/audit-caller.yml")
        write("release-notes/v1.0.0-beta.2.md", "Real notes.\n")
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--commit")
        assert code == 0, out
        assert read("examples/audit-caller.yml") == SEED["examples/audit-caller.yml"]
        assert "examples/audit-caller.yml" not in g("show", "--name-only", "--format=", "HEAD")
        assert "pins are not bumped again" in out and "  examples/audit-caller.yml (1)" in out


def test_prepare_lists_the_stable_mentions_it_left() -> None:
    with sandbox():
        write("cli/package.json", '{\n  "name": "x",\n  "version": "1.0.0"\n}\n')
        write("docs/notes.md", "The `1.0.0` line starts at `v1.0.0`. Install: --tag v1.0.0\nOnly v1.0.0-rc.1 here.\n")
        g("add", "-A")
        g("commit", "-qm", "stable")
        g("tag", "-a", "v1.0.0", "-m", "Release v1.0.0")
        g("push", "-q", "origin", "main", "v1.0.0")
        code, out = run("prepare", "--tag", "v1.0.1")
        assert code == 0, out
        assert (
            read("docs/notes.md")
            == "The `1.0.0` line starts at `v1.0.0`. Install: --tag v1.0.1\nOnly v1.0.0-rc.1 here.\n"
        )
        assert json.loads(read("cli/package.json"))["version"] == "1.0.1"
        assert "only pin-shaped mentions moved" in out and "docs/notes.md:1:" in out
        assert "docs/notes.md:2:" not in out, "a pre-release of the old tag is not a leftover"


def test_prepare_does_not_commit_unrelated_tracked_edits_on_a_re_run() -> None:
    with sandbox():
        assert run("prepare", "--tag", "v1.0.0-beta.2")[0] == 0
        write("release-notes/v1.0.0-beta.2.md", "Real notes.\n")
        write("docs/adr/0001-x.md", "An unrelated edit.\n")
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--commit")
        assert code == 1 and "do not look like release prep" in out and "docs/adr/0001-x.md" in out
        assert g("log", "-1", "--format=%s") == "seed", "nothing committed"
        assert g("diff", "--cached", "--name-only") == "", "and nothing left staged"
        # README is checked like any other file, on its changed lines only: the hunk header of an
        # edit right below the Quickstart echoes a line that names the new tag.
        g("checkout", "--", "docs/adr/0001-x.md")
        g("add", "-A")
        g("commit", "-qm", "prep so far")
        write("README.md", read("README.md") + "Unrelated README edit.\n")
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--commit")
        assert code == 1 and "do not look like release prep" in out and "  README.md" in out
        assert g("log", "-1", "--format=%s") == "prep so far"
        # A release-prep commit lists what goes in.
        g("checkout", "--", "README.md")
        write("CHANGELOG.md", read("CHANGELOG.md").replace("### Added", "Intro.\n\n### Added", 1))
        code, out = run("prepare", "--tag", "v1.0.0-beta.2", "--commit")
        assert code == 0 and "Committing:\n  CHANGELOG.md" in out, out


def test_release_tool_stops_on_python_before_3_10() -> None:
    text = (SCRIPTS / "release.py").read_text(encoding="utf-8")
    guard = text.index("if sys.version_info < (3, 10):")
    assert guard < text.index("from verify_release_snapshot import"), "check the version before anything runs"
    assert "write_text(" not in text.replace("NOTES_TEMPLATE.read_text", ""), "Path.write_text(newline=) needs 3.10"


def test_prepare_refuses_backward_existing_and_invalid_tags() -> None:
    with sandbox():
        for tag, why in (
            ("v1.0.0-alpha.9", "does not come after"),
            ("v1.0.0-beta.1", "already exists on origin"),
            ("1.0.0-beta.2", "Invalid tag"),
        ):
            code, out = run("prepare", "--tag", tag)
            assert code == 1 and why in out, (tag, out)
        g("tag", "-a", "v1.0.0-beta.2", "-m", "stale")
        code, out = run("prepare", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "git tag -d v1.0.0-beta.2" in out
        assert g("branch", "--show-current") == "main"


def test_prepare_refuses_an_empty_unreleased_section_before_writing() -> None:
    with sandbox():
        write("CHANGELOG.md", "# Changelog\n\n## [Unreleased]\n\n## [1.0.0-beta.1] - 2026-01-01\n\n- Old.\n")
        g("commit", "-qam", "empty")
        g("push", "-q", "origin", "main")
        code, out = run("prepare", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "[Unreleased] section is empty" in out
        assert g("branch", "--show-current") == "main"
        assert g("branch", "--list", "chore/*") == ""
        write("x.txt", "dirty\n")
        code, out = run("prepare", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "working tree has changes" in out


def test_prepare_moves_the_status_line_on_a_stage_change() -> None:
    with sandbox():
        code, out = run("prepare", "--tag", "v1.0.0-rc.1")
        assert code == 0, out
        assert "**Status:** pre-release (`1.0.0-rc`)" in read("README.md")
        assert "--tag v1.0.0-rc.1" in read("README.md")
    with sandbox():
        code, out = run("prepare", "--tag", "v1.0.0")
        assert code == 0, out
        assert "a stable release drops the pre-release Status line" in out


# --- cut --------------------------------------------------------------------


def test_cut_refuses_off_main_dirty_or_behind() -> None:
    with sandbox():
        ready_main()
        g("switch", "-q", "chore/release-v1.0.0-beta.2")
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "Refusing to cut from 'chore/release-v1.0.0-beta.2'" in out
        assert "prepare-release.sh" in out
        g("switch", "-q", "main")
        write("stray.txt", "x\n")
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "working tree" in out
        os.remove("stray.txt")
        g("commit", "-q", "--allow-empty", "-m", "local only")
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "is not origin/main" in out


def test_cut_dry_run_passes_on_a_ready_main_and_writes_nothing() -> None:
    with sandbox():
        head = ready_main()
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 0, out
        assert f"Dry run OK for v1.0.0-beta.2 at {head[:12]}" in out
        assert g("tag", "--list", "v1.0.0-beta.2") == "" and origin_tag("v1.0.0-beta.2") == ""


def test_cut_requires_green_ci_and_a_working_gh() -> None:
    with sandbox() as fake:
        ready_main()
        fake.checks["Tests"] = ("in_progress", "")
        fake.checks["Lint and format"] = ("completed", "failure")
        del fake.checks["Internal links"]
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1
        for phrase in ("'Tests' is in_progress", "'Lint and format' concluded failure", "'Internal links' has not"):
            assert phrase in out, out
        fake.checks = {name: ("completed", "success") for name in release.REQUIRED_CHECKS + release.CLI_OS_CHECKS}
        fake.checks["CLI suites (windows-latest)"] = ("completed", "failure")
        del fake.checks["CLI suites (macos-latest)"]
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "'CLI suites (windows-latest)' concluded failure" in out, out
        assert "'CLI suites (macos-latest)' has not reported" in out, out
        fake.checks |= {name: ("completed", "success") for name in release.CLI_OS_CHECKS}
        fake.extra_checks = [("Tests", "completed", "failure", "2026-11-14T09:00:00Z")]
        assert run("cut", "--tag", "v1.0.0-beta.2")[0] == 0, "an older failed run does not count"
        fake.extra_checks = [("Tests", "completed", "failure", "2026-11-14T11:00:00Z")]
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "'Tests' concluded failure" in out, "a newer failed run does"
        fake.extra_checks = []
        fake.installed = False
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "gh CLI is required to check CI" in out and "cli.github.com" in out
        fake.installed, fake.signed_in = True, False
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "gh auth login" in out


def test_cut_refuses_while_a_failed_guard_probe_s_issue_is_open() -> None:
    with sandbox() as fake:
        ready_main()
        url = "https://github.com/o/r/issues/9"
        fake.guard_issues = [url]
        for flags in ([], ["--apply", "--publish"]):
            code, out = run("cut", "--tag", "v1.0.0-beta.2", *flags)
            assert code == 1 and "Guard probe" in out and url in out, out
        assert g("tag", "--list", "v1.0.0-beta.2") == "" and origin_tag("v1.0.0-beta.2") == ""
        asked = next(call for call in fake.calls if call[:2] == ["issue", "list"])
        assert asked[asked.index("--label") + 1] == release.GUARD_FAILURE_LABEL
        assert asked[asked.index("--state") + 1] == "open"
        assert asked[asked.index("--repo") + 1] == "o/r"
        # It cannot tell, so it refuses.
        fake.guard_issues = None
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "Could not list" in out and "HTTP 502" in out, out
        fake.guard_issues = []
        assert run("cut", "--tag", "v1.0.0-beta.2")[0] == 0, "closed, it blocks nothing"


def test_the_release_blocks_on_the_label_the_weekly_report_sets() -> None:
    script = (ROOT / ".github" / "harness-live" / "report-failure.mjs").read_text(encoding="utf-8")
    assert f'GUARD_LABEL = "{release.GUARD_FAILURE_LABEL}";' in script
    doc = (ROOT / "docs" / "cutting-releases.md").read_text(encoding="utf-8")
    assert f"`{release.GUARD_FAILURE_LABEL}`" in doc


def test_cut_requires_the_version_changelog_and_finished_notes() -> None:
    with sandbox():
        ready_main()
        code, out = run("cut", "--tag", "v1.0.0-beta.3")
        assert code == 1
        assert "does not match tag v1.0.0-beta.3" in out
        assert "no '## [1.0.0-beta.3]' section" in out
        assert "release-notes/v1.0.0-beta.3.md is not committed" in out
        write("release-notes/v1.0.0-beta.2.md", f"{release.NOTES_MARKER}: x\n")
        g("commit", "-qam", "unfinished notes")
        g("push", "-q", "origin", "main")
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "still has TODO(release-notes) lines" in out
        # A relative --notes-file is relative to where the command ran (the wrapper passes that on).
        os.environ["AGENT_KIT_RELEASE_CWD"] = str(Path.cwd() / "docs")
        code, out = run("cut", "--tag", "v1.0.0-beta.2", "--notes-file", "release-notes/v1.0.0-beta.2.md")
        assert code == 1 and "--notes-file must be" in out, "docs/release-notes/... is not the notes file"
        code, out = run("cut", "--tag", "v1.0.0-beta.2", "--notes-file", "../release-notes/v1.0.0-beta.2.md")
        assert "--notes-file must be" not in out, out
        del os.environ["AGENT_KIT_RELEASE_CWD"]
        code, out = run("cut", "--tag", "v1.0.0-beta.2", "--notes-file", "elsewhere.md")
        assert code == 1 and "--notes-file must be release-notes/v1.0.0-beta.2.md" in out


def test_cut_refuses_a_private_tagger_email_without_printing_it() -> None:
    with sandbox():
        ready_main()
        g("config", "user.email", PRIVATE)
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1
        assert "an address at example.com" in out and "GH007" in out
        assert PRIVATE not in out, "never print the address itself"
        assert "users.noreply.github.com" in out and "git var GIT_COMMITTER_IDENT" in out
        assert "GIT_COMMITTER_EMAIL" in out and "--allow-private-email" in out
        assert run("cut", "--tag", "v1.0.0-beta.2", "--allow-private-email")[0] == 0
        # The environment beats git config, and the message says so.
        g("config", "user.email", NOREPLY)
        os.environ["GIT_COMMITTER_EMAIL"] = PRIVATE
        code, out = run("cut", "--tag", "v1.0.0-beta.2")
        assert code == 1 and "GIT_COMMITTER_EMAIL is set in your environment" in out


def test_cut_apply_then_publish_reuses_the_unpushed_tag() -> None:
    with sandbox() as fake:
        head = ready_main()
        code, out = run("cut", "--tag", "v1.0.0-beta.2", "--apply")
        assert code == 0, out
        tag = release.local_tag("v1.0.0-beta.2")
        assert tag and tag.annotated and tag.commit == head and tag.tagger_email == NOREPLY
        assert origin_tag("v1.0.0-beta.2") == "", "--apply alone pushes nothing"
        # The failure from the beta.5 cut: a later --apply --publish found the local tag.
        code, out = run("cut", "--tag", "v1.0.0-beta.2", "--apply", "--publish")
        assert code == 0, out
        assert "Reusing the local annotated tag" in out
        assert origin_tag("v1.0.0-beta.2").startswith(tag.obj)
        assert "Release: not created yet" in out and "Publish CLI workflow" in out
        # The Release is the workflow's job: the cut never creates one.
        assert not [call for call in fake.calls if call[:2] == ["release", "create"]]


def test_cut_refuses_an_unusable_local_tag_and_replaces_it_only_on_request() -> None:
    with sandbox():
        head = ready_main()
        g("tag", "-a", "v1.0.0-beta.2", "-m", "stale", "HEAD~1")
        code, out = run("cut", "--tag", "v1.0.0-beta.2", "--apply", "--publish")
        assert code == 1 and "points at" in out and "git tag -d v1.0.0-beta.2" in out
        assert "--replace-local-tag" in out
        assert release.local_tag("v1.0.0-beta.2").commit != head, "kept without the flag"
        assert origin_tag("v1.0.0-beta.2") == ""
        g("tag", "-d", "v1.0.0-beta.2")
        g("tag", "v1.0.0-beta.2")
        code, out = run("cut", "--tag", "v1.0.0-beta.2", "--apply")
        assert code == 1 and "lightweight" in out
        code, out = run("cut", "--tag", "v1.0.0-beta.2", "--apply", "--replace-local-tag")
        assert code == 0, out
        tag = release.local_tag("v1.0.0-beta.2")
        assert tag.annotated and tag.commit == head


def test_cut_refuses_to_push_a_local_tag_with_a_private_tagger() -> None:
    with sandbox():
        ready_main()
        env = {**os.environ, "GIT_COMMITTER_EMAIL": PRIVATE}
        g("tag", "-a", "v1.0.0-beta.2", "-m", "Release v1.0.0-beta.2", env=env)
        code, out = run("cut", "--tag", "v1.0.0-beta.2", "--apply", "--publish")
        assert code == 1 and "tagger address is not a noreply address" in out
        assert PRIVATE not in out
        assert origin_tag("v1.0.0-beta.2") == ""
        code, out = run("cut", "--tag", "v1.0.0-beta.2", "--apply", "--publish", "--replace-local-tag")
        assert code == 0, out
        assert release.local_tag("v1.0.0-beta.2").tagger_email == NOREPLY


def test_cut_treats_a_tag_on_origin_as_final() -> None:
    with sandbox() as fake:
        ready_main()
        # Someone pushed the tag at another commit; a stale local copy differs too.
        g("tag", "-a", "v1.0.0-beta.2", "-m", "elsewhere", "HEAD~1")
        g("push", "-q", "origin", "v1.0.0-beta.2")
        pushed = origin_tag("v1.0.0-beta.2")
        g("tag", "-d", "v1.0.0-beta.2")
        g("tag", "-a", "v1.0.0-beta.2", "-m", "local")
        fake.release_url = "https://github.com/o/r/releases/tag/v1.0.0-beta.2"
        fake.runs = [
            {"databaseId": 7, "headBranch": "v1.0.0-beta.2", "status": "waiting", "conclusion": "", "url": "u"}
        ]
        code, out = run("cut", "--tag", "v1.0.0-beta.2", "--apply", "--publish", "--replace-local-tag")
        assert code == 0, out
        assert "is final" in out and "differs from origin's" in out
        assert "GitHub Release: https://github.com/o/r/releases/tag/v1.0.0-beta.2" in out
        assert "Review deployments" in out
        assert origin_tag("v1.0.0-beta.2") == pushed, "a tag on origin is never moved or re-pushed"
        assert release.local_tag("v1.0.0-beta.2") is not None, "nor is the local copy deleted"
        fake.runs[0].update(status="completed", conclusion="failure")
        assert "gh run rerun 7 --failed" in run("cut", "--tag", "v1.0.0-beta.2")[1]


def test_cut_and_prepare_wrappers_find_a_working_python() -> None:
    for name, command in (("cut-release.sh", "cut"), ("prepare-release.sh", "prepare")):
        text = (SCRIPTS / name).read_text(encoding="utf-8")
        # #29: on Windows `python3` can be the Microsoft Store stub, which exists but fails.
        assert "for candidate in python3 python; do" in text
        assert """if "$candidate" -c 'import sys'""" in text
        assert f'exec "$PYTHON" scripts/release.py {command} "$@"' in text
        assert text.index('export AGENT_KIT_RELEASE_CWD="$PWD"') < text.index('cd "$ROOT"')
    if shutil.which("bash"):
        done = subprocess.run(
            ["bash", "scripts/cut-release.sh", "--help"], cwd=ROOT, capture_output=True, text=True, check=False
        )
        assert done.returncode == 0 and "--replace-local-tag" in done.stdout, done.stderr
    manifest = (SCRIPTS / "release-snapshot-manifest.txt").read_text(encoding="utf-8").split()
    for path in ("scripts/release.py", "scripts/prepare-release.sh", "scripts/release-notes-template.md"):
        assert path in manifest, f"release-snapshot-manifest.txt must list {path}"


def test_required_checks_are_the_ci_job_names() -> None:
    jobs = yaml.safe_load(CI.read_text(encoding="utf-8"))["jobs"]
    # The groups of suites report through the Tests job, which needs them all.
    assert set(release.REQUIRED_CHECKS) == {job["name"] for key, job in jobs.items() if key != "suites"}
    assert jobs["test"]["needs"] == "suites"
    # Like the ruleset, count only GitHub Actions' checks: another app could report the same name.
    assert 'select(.app.slug == "github-actions")' in (SCRIPTS / "release.py").read_text(encoding="utf-8")


# --- the Release workflow ---------------------------------------------------


def publish_workflow() -> dict:
    data = yaml.safe_load(PUBLISH.read_text(encoding="utf-8"))
    data["on"] = data.pop(True, data.get("on"))
    return data


def test_the_tag_push_creates_the_release_before_npm_publishes() -> None:
    wf = publish_workflow()
    assert wf["on"] == {"push": {"tags": ["v*"]}}
    assert wf["permissions"] == {}
    jobs = wf["jobs"]
    assert set(jobs) == {"release", "cli-os", "publish"}
    rel, pub = jobs["release"], jobs["publish"]
    # Least privilege: only the release job writes, only the publish job mints an OIDC token.
    assert rel["permissions"] == {"contents": "write"}
    assert "environment" not in rel
    assert pub["permissions"] == {"contents": "read", "id-token": "write"}
    assert pub["environment"] == "npm"
    assert pub["needs"] == ["release", "cli-os"], "npm publishes after the Release exists and the CLI passed on each OS"
    names = [step.get("name", "") for step in rel["steps"]]
    create = names.index("Create the Release from release-notes/<tag>.md")
    assert names.index("Check the tagged commit is on main") < create
    step = rel["steps"][create]
    assert step["env"] == {"GH_TOKEN": "${{ github.token }}", "TAG": "${{ github.ref_name }}"}
    script = step["run"]
    # Idempotent: an existing Release is left alone, and no tag is ever created.
    assert script.index('gh release view "$TAG"') < script.index('gh release create "$TAG"')
    assert "--verify-tag" in script
    assert '*"release not found"*' in script, "any other gh release view error stops the job"
    assert 'notes="release-notes/$TAG.md"' in script and '--notes-file "$notes"' in script
    assert "*-alpha.* | *-beta.* | *-rc.*) args+=(--prerelease)" in script
    # Notes are optional for alpha only.
    assert re.search(r'elif \[\[ "\$TAG" == \*-alpha\.\* \]\]; then\s+args\+=\(--notes "Pre-release \$TAG"\)', script)
    assert "beta, rc and stable Releases require notes" in script
    # Unfinished notes are refused here too, not only by the cut.
    assert "grep -q 'TODO(release-notes)' \"$notes\"" in script
    assert script.index("TODO(release-notes)") < script.index('gh release create "$TAG"')
    for job in (rel, pub):
        runs = "\n".join(s.get("run", "") for s in job["steps"])
        assert 'git merge-base --is-ancestor "$GITHUB_SHA" refs/remotes/origin/main' in runs


def test_a_release_needs_the_cli_suites_of_every_os_on_its_commit() -> None:
    cli_os = yaml.safe_load(CLI_OS.read_text(encoding="utf-8"))
    # Every push to main, with no path filter: a commit with no run could not be released.
    assert cli_os[True] == {"push": {"branches": ["main"]}, "workflow_dispatch": None}
    assert cli_os["concurrency"] == {"group": "cli-os-${{ github.sha }}", "cancel-in-progress": False}
    job = cli_os["jobs"]["cli"]
    systems = job["strategy"]["matrix"]["os"]
    assert tuple(job["name"].replace("${{ matrix.os }}", name) for name in systems) == release.CLI_OS_CHECKS
    guard = publish_workflow()["jobs"]["cli-os"]
    assert guard["permissions"] == {"checks": "read"}
    script = guard["steps"][0]["run"]
    assert f"for os in {' '.join(systems)}; do" in script
    assert 'name="CLI suites ($os)"' in script and '.app.slug == "github-actions"' in script


@pytest.mark.skipif(not shutil.which("bash"), reason="needs bash")
@pytest.mark.parametrize(
    ("rows", "passes"),
    [
        (["1 windows-latest success", "1 macos-latest success"], True),
        (["2 windows-latest success", "1 windows-latest failure", "1 macos-latest success"], True),
        (["1 windows-latest success", "2 windows-latest failure", "1 macos-latest success"], False),
        (["1 windows-latest in_progress", "1 macos-latest success"], False),
        (["1 windows-latest success"], False),
        ([], False),
    ],
)
def test_the_publish_guard_reads_the_newest_run_of_each_os(tmp_path: Path, rows: list[str], passes: bool) -> None:
    lines = [f"2026-12-25T0{at}:00:00Z\tCLI suites ({name})\t{state}" for at, name, state in map(str.split, rows)]
    (tmp_path / "rows").write_text("".join(f"{line}\n" for line in lines), encoding="utf-8")
    fake = tmp_path / "gh"
    fake.write_text('#!/usr/bin/env bash\ncat "$(dirname "$0")/rows"\n', encoding="utf-8")
    fake.chmod(0o755)
    script = publish_workflow()["jobs"]["cli-os"]["steps"][0]["run"]
    env = os.environ | {
        "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
        "GITHUB_REPOSITORY": "o/r",
        "GITHUB_SHA": "abc",
    }
    done = subprocess.run(["bash", "-e", "-c", script], env=env, capture_output=True, text=True, check=False)
    assert (done.returncode == 0) is passes, done.stdout + done.stderr


def test_cutting_doc_lists_every_history_path() -> None:
    """The doc's list of what the bump leaves alone is typed by hand: keep it in step with HISTORY_PATHS."""
    doc = (ROOT / "docs" / "cutting-releases.md").read_text(encoding="utf-8")
    line = next(row for row in doc.splitlines() if "It leaves history and fixtures alone:" in row)
    for path in release.HISTORY_PATHS:
        # The register is linked by name from inside docs/, so its link target is the file name.
        shown = f"]({Path(path).name})" if path == release.REGISTER else f"`{path}`"
        assert shown in line, f"cutting-releases.md's history list must name {path!r}"
    for shape in ("*.test.py", "*.test.mjs", "lockfiles", "Broken releases"):
        assert shape in line, f"cutting-releases.md's history list must name {shape!r}"


def test_cutting_doc_describes_the_two_step_flow() -> None:
    doc = (ROOT / "docs" / "cutting-releases.md").read_text(encoding="utf-8")
    for phrase in (
        "scripts/prepare-release.sh --tag",
        "scripts/cut-release.sh --tag",
        "--replace-local-tag",
        "--allow-private-email",
        "GIT_COMMITTER_EMAIL",
        "users.noreply.github.com",
        "GH007",
        "release-notes/<tag>.md",
        "Create the GitHub Release",
    ):
        assert phrase in doc, f"cutting-releases.md must mention {phrase!r}"
    contributing = (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8")
    assert "scripts/prepare-release.sh --tag" in contributing


if __name__ == "__main__":
    test_prepare_writes_the_release_prep_branch_and_pushes_nothing()
    test_prepare_is_safe_to_re_run_and_never_overwrites_notes()
    test_prepare_puts_the_tag_s_register_entries_in_the_notes()
    test_prepare_writes_no_table_without_entries_for_the_release()
    test_prepare_never_adds_the_table_to_existing_notes()
    test_prepare_refuses_a_register_outside_its_shape_before_writing()
    test_the_strict_reader_reads_every_entry_of_the_real_register()
    test_a_missing_prettier_fails_in_ci_instead_of_skipping()
    test_notes_with_the_real_register_s_entries_pass_prettier()
    test_prepare_commits_only_finished_notes_and_can_open_the_pr()
    test_prepare_refuses_a_branch_that_exists_only_on_origin()
    test_bump_leaves_pre_releases_prose_and_tooling_of_a_stable_tag_alone()
    test_prepare_lists_the_stable_mentions_it_left()
    test_prepare_does_not_commit_unrelated_tracked_edits_on_a_re_run()
    test_release_tool_stops_on_python_before_3_10()
    test_prepare_refuses_backward_existing_and_invalid_tags()
    test_prepare_refuses_an_empty_unreleased_section_before_writing()
    test_prepare_moves_the_status_line_on_a_stage_change()
    test_cut_refuses_off_main_dirty_or_behind()
    test_cut_dry_run_passes_on_a_ready_main_and_writes_nothing()
    test_cut_requires_green_ci_and_a_working_gh()
    test_cut_refuses_while_a_failed_guard_probe_s_issue_is_open()
    test_the_release_blocks_on_the_label_the_weekly_report_sets()
    test_cut_requires_the_version_changelog_and_finished_notes()
    test_cut_refuses_a_private_tagger_email_without_printing_it()
    test_cut_apply_then_publish_reuses_the_unpushed_tag()
    test_cut_refuses_an_unusable_local_tag_and_replaces_it_only_on_request()
    test_cut_refuses_to_push_a_local_tag_with_a_private_tagger()
    test_cut_treats_a_tag_on_origin_as_final()
    test_cut_and_prepare_wrappers_find_a_working_python()
    test_required_checks_are_the_ci_job_names()
    test_a_release_needs_the_cli_suites_of_every_os_on_its_commit()
    test_the_tag_push_creates_the_release_before_npm_publishes()
    test_cutting_doc_describes_the_two_step_flow()
    print("release tooling contract: ok")
