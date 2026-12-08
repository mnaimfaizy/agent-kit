"""Contract for the static security audit's Launcher path (#464, ADRs 0024 to
0026): `security-audit-reusable.yml` runs `agent-kit stage audit` for codex and
keeps claude-code-action for claude-code; both paths hand the trusted steps the
same brief and publish the same report; and the one status comment is the kit's
own text.

Two seams: the workflow parsed as YAML, with its step scripts run under bash,
and the status comment script against a fake `gh`.
"""

import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "security-audit-reusable.yml"
PUBLISH = ROOT / ".github" / "security-audit" / "publish-draft-advisory.sh"
STATUS = ROOT / ".github" / "security-audit" / "status-comment.sh"
AUDIT_STAGE = ROOT / "cli" / "src" / "stage" / "audit.mjs"
DOCS = ROOT / "docs" / "security-audit.md"
CLI_VERSION = json.loads((ROOT / "cli" / "package.json").read_text(encoding="utf-8"))["version"]

ON_ACTION = "${{ steps.settings.outputs.launcher != 'true' }}"
ON_LAUNCHER = "${{ steps.settings.outputs.launcher == 'true' }}"
LAUNCH = "Run security audit (agent-kit stage audit)"
CHECK = "Check the harness, model, effort and credential"
ACTION = "Run security audit (Claude Code)"
COMMENT = "Post the status comment"
OUTCOME = "Edit the status comment to the outcome"

AGENT_TEXT = "AGENT-TEXT-MARKER"
REPORT = (
    "## Security audit report\n\n"
    "- **Mode:** pr\n- **Scope:** the diff\n- **Date:** 2026-11-29\n"
    "- **Max severity:** high\n- **Finding count:** 1\n\n"
    f"### F1 — {AGENT_TEXT}\n\n- **Severity:** High\n"
)


def steps() -> list[dict]:
    return yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]["security_audit"]["steps"]


def step(name: str) -> dict:
    return next(s for s in steps() if s.get("name") == name)


def names() -> list[str]:
    return [s.get("name") for s in steps()]


def bash() -> str:
    path = shutil.which("bash")
    assert path, "bash is required to run step scripts"
    return path


def run_script(script: str, env: dict, cwd: Path) -> subprocess.CompletedProcess:
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "step.sh"
        path.write_text(script, encoding="utf-8", newline="\n")
        return subprocess.run(
            [bash(), path.as_posix()],
            env={**os.environ, **env},
            cwd=cwd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )


def executable(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8", newline="\n")
    path.chmod(0o755)


# --- The two paths ----------------------------------------------------------


def test_each_path_runs_only_its_own_steps() -> None:
    for name in (
        "Resolve tool allowlist",
        "Stage read-confinement hook outside the workspace",
        "Install Bun (pinned, checksum-verified)",
        ACTION,
        "Verify read-confinement hook unchanged",
    ):
        assert step(name)["if"] == ON_ACTION, name
    for name in (
        "Install gVisor (pinned, checksum-verified)",
        "Set up Node",
        "Install the agent-kit CLI (pinned)",
        LAUNCH,
    ):
        assert step(name)["if"] == ON_LAUNCHER, name
    assert "steps.settings.outputs.launcher == 'true'" in step(COMMENT)["if"]


def test_the_launcher_is_this_releases_cli_on_gvisor_installed_outside_the_checkout() -> None:
    install = step("Install the agent-kit CLI (pinned)")["run"]
    assert f'"@mnaimfaizy/agent-kit@{CLI_VERSION}"' in install, "release.py's bump_pins moves this pin"
    assert "--ignore-scripts" in install
    assert install.index('cd "$RUNNER_TEMP"') < install.index("npm install"), "no .npmrc of the checkout's"
    deep = yaml.safe_load((ROOT / ".github" / "workflows" / "deep-scan-reusable.yml").read_text(encoding="utf-8"))
    gvisor = "Install gVisor (pinned, checksum-verified)"
    held = next(s for s in deep["jobs"]["deep_scan"]["steps"] if s.get("name") == gvisor)
    assert step(gvisor)["run"] == held["run"], "the release the Deep scan installs"


def run_launch(tmp: Path, code: int = 0, transcript: bool = True, **env: str):
    """The launcher step against a fake `agent-kit` that records its call."""
    called = tmp / "called"
    fake = tmp / "agent-kit"
    executable(
        fake,
        "#!/usr/bin/env bash\n"
        f'printf "%s\\n" "$@" > "{called.as_posix()}.args"\n'
        f'env > "{called.as_posix()}.env"\n'
        'while [ $# -gt 0 ]; do if [ "$1" = --transcript ]; then session="$2"; fi; shift; done\n'
        + ('echo raw > "$session"\n' if transcript else "")
        + f"exit {code}\n",
    )
    (tmp / ".tmp").mkdir(exist_ok=True)
    output = tmp / "output"
    output.write_text("", encoding="utf-8")
    result = run_script(
        step(LAUNCH)["run"],
        {
            "AGENT_KIT": fake.as_posix(),
            "HARNESS": "codex",
            "MODEL": "gpt-6.2-sol",
            "EFFORT": "",
            "MODE": "full",
            "BRIEF": "brief.md",
            "TRUSTED_SHA": "a" * 40,
            "REPORT_PATH": ".tmp/security-audit-report.md",
            "ANTHROPIC_API_KEY": "anthropic-value",
            "CLAUDE_CODE_OAUTH_TOKEN": "oauth-value",
            "OPENAI_API_KEY": "openai-value",
            "GITHUB_OUTPUT": output.as_posix(),
            **env,
        },
        tmp,
    )
    args = Path(f"{called}.args").read_text(encoding="utf-8").splitlines()
    given = dict(
        line.split("=", 1) for line in Path(f"{called}.env").read_text(encoding="utf-8").splitlines() if "=" in line
    )
    return result, args, given, output.read_text(encoding="utf-8")


def test_the_launcher_step_runs_stage_audit_with_the_checked_settings(tmp_path: Path) -> None:
    result, args, env, output = run_launch(tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert args[:2] == ["stage", "audit"]
    flags = dict(zip(args[2:], args[3:], strict=False))
    assert flags["--harness"] == "codex" and flags["--model"] == "gpt-6.2-sol"
    assert flags["--brief"] == "brief.md"
    assert flags["--result"] == ".tmp/security-audit-report.md"
    assert flags["--transcript"] == "./.tmp/security-audit-session.md".removeprefix("./")
    assert flags["--error-log"] == ".tmp/security-audit-cli.log"
    assert flags["--trusted-ref"] == "a" * 40
    assert "--effort" not in args and "--untracked" in args
    assert env.get("OPENAI_API_KEY") == "openai-value"
    assert "ANTHROPIC_API_KEY" not in env and "CLAUDE_CODE_OAUTH_TOKEN" not in env
    assert output == "code=0\n"


def test_the_launcher_step_copies_untracked_files_on_a_full_audit_only(tmp_path: Path) -> None:
    _, args, _, _ = run_launch(tmp_path, MODE="pr", EFFORT="high")
    assert "--untracked" not in args
    assert args[args.index("--effort") + 1] == "high"


def test_a_claude_code_run_keeps_one_credential_the_token_first(tmp_path: Path) -> None:
    _, _, env, _ = run_launch(tmp_path, HARNESS="claude-code")
    assert env.get("CLAUDE_CODE_OAUTH_TOKEN") == "oauth-value"
    assert "ANTHROPIC_API_KEY" not in env and "OPENAI_API_KEY" not in env


def test_a_run_that_failed_after_the_agent_ran_goes_on_to_deliver_the_transcript(tmp_path: Path) -> None:
    result, _, _, output = run_launch(tmp_path, code=3)
    assert result.returncode == 0, result.stdout
    assert output == "code=3\n"


def test_a_run_refused_before_the_agent_fails_the_step(tmp_path: Path) -> None:
    result, _, _, output = run_launch(tmp_path, code=1, transcript=False)
    assert result.returncode == 1
    assert output == "code=1\n"


# --- Tokens --------------------------------------------------------------------

FACTORY_FLAGS = "--max-turns 7 --max-tokens 9 --scan-minutes 3"


def token_flags(args: list[str]) -> list[str]:
    return [value for flag, value in zip(args, args[1:], strict=False) if flag == "--max-tokens"]


def test_a_full_audit_raises_the_launchers_token_cap_and_nothing_else_does(tmp_path: Path) -> None:
    # The Stage's 5,000,000 stopped a full audit of this repository mid-walk (#786).
    for mode, env, expected in (
        ("full", {}, ["25000000"]),
        ("pr", {}, []),
        # The Factory's own cap is the only one on a Factory run.
        ("full", {"FACTORY": "true", "FACTORY_FLAGS": FACTORY_FLAGS}, ["9"]),
        ("pr", {"FACTORY": "true", "FACTORY_FLAGS": FACTORY_FLAGS}, ["9"]),
    ):
        tmp = tmp_path / f"{mode}-{len(env)}"
        tmp.mkdir()
        # Git Bash on Windows cannot `mkdir -m 700`, which the Factory block does.
        shim = tmp / "shim.sh"
        executable(shim, 'mkdir() { command mkdir -p "${@: -1}"; }\n')
        result, args, _, _ = run_launch(tmp, MODE=mode, BASH_ENV=shim.as_posix(), RUNNER_TEMP=tmp.as_posix(), **env)
        assert result.returncode == 0, result.stdout + result.stderr
        assert token_flags(args) == expected, (mode, env)


def test_the_docs_give_the_token_caps_the_code_holds() -> None:
    default = int(re.search(r"tokens: ([\d_]+),", AUDIT_STAGE.read_text(encoding="utf-8")).group(1))
    full = int(re.search(r"args\+=\(--max-tokens (\d+)\)", step(LAUNCH)["run"]).group(1))
    page = DOCS.read_text(encoding="utf-8")
    limits = next(line for line in page.splitlines() if line.startswith("- **Limits.** Setup"))
    assert f"{default:,} tokens, or {full:,} on a `full` audit" in limits
    assert f"keeps {default:,} unless `--max-tokens` says otherwise" in limits


# --- Time ----------------------------------------------------------------------


def test_the_launcher_paths_job_outlasts_its_limits_with_room_to_deliver() -> None:
    job = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]["security_audit"]
    when = r"\$\{\{ \(inputs\.harness == 'codex' \|\| github\.repository == 'mnaimfaizy/agent-kit'\)"
    then = r" && (\d+) \|\| (\d+) \}\}"
    found = re.fullmatch(
        when + then,
        job["timeout-minutes"],
    )
    assert found, job["timeout-minutes"]
    launcher, action = map(int, found.groups())
    assert action == 45, "the claude-code-action path keeps its time"
    limits = AUDIT_STAGE.read_text(encoding="utf-8")
    held = sum(int(re.search(rf"{name}: (\d+),", limits).group(1)) for name in ("setupMinutes", "scanMinutes"))
    assert launcher >= held + 30, (launcher, held)
    # A run that is not the Factory's passes no clock of its own, so those defaults are the
    # run's. The Factory's flags (#515) sit in one block that only `factory` runs.
    run = step(LAUNCH)["run"]
    without_factory = re.sub(r"# The Factory's limits.*?\nfi\n", "", run, flags=re.S)
    assert "-minutes" not in without_factory
    assert "--scan-minutes" in run and 'if [ "${FACTORY:-false}" = true ]' in run


# --- The kit's own repository --------------------------------------------------

OWN_REPOSITORY = "${{ github.repository == 'mnaimfaizy/agent-kit' }}"
CLI_STEP = "Install the agent-kit CLI (pinned)"


def test_only_the_kits_own_repository_makes_a_proving_run(tmp_path: Path) -> None:
    for name in (CHECK, CLI_STEP, LAUNCH):
        assert step(name)["env"]["KIT_REPOSITORY"] == OWN_REPOSITORY, name
    for held, expected in (("false", False), ("", False), ("true", True)):
        (tmp_path / held).mkdir(exist_ok=True)
        _, args, _, _ = run_launch(tmp_path / held, KIT_REPOSITORY=held)
        assert ("--proving-run" in args) is expected, held


def test_the_kits_own_repository_runs_claude_code_on_the_launcher(tmp_path: Path) -> None:
    for held, harness, launcher in (
        ("false", "claude-code", "false"),
        ("true", "claude-code", "true"),
        ("false", "codex", "true"),
    ):
        output = tmp_path / "output"
        output.write_text("", encoding="utf-8")
        result = run_script(
            step(CHECK)["run"],
            {
                "KIT_REPOSITORY": held,
                "HARNESS": harness,
                "MODEL": "",
                "EFFORT": "",
                "EFFORT_INHERITED": "false",
                "MODEL_INHERITED": "false",
                "HAS_OAUTH_TOKEN": "true",
                "HAS_API_KEY": "false",
                "HAS_OPENAI_KEY": "true",
                "GITHUB_OUTPUT": output.as_posix(),
                "GITHUB_STEP_SUMMARY": (tmp_path / "summary").as_posix(),
            },
            tmp_path,
        )
        assert result.returncode == 0, result.stdout + result.stderr
        assert f"launcher={launcher}\n" in output.read_text(encoding="utf-8"), (held, harness)


def git(cwd: Path, *args: str) -> str:
    who = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"]
    return subprocess.run(["git", *who, *args], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()


def test_the_kits_own_audit_runs_the_trusted_commits_cli_never_the_heads(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    entry = repo / "cli" / "bin" / "agent-kit.mjs"
    entry.parent.mkdir(parents=True)
    git(repo, "init", "-q", "-b", "main")
    entry.write_text('console.log("TRUSTED", ...process.argv.slice(2));\n', encoding="utf-8")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "trusted")
    trusted = git(repo, "rev-parse", "HEAD")
    entry.write_text('console.log("HEAD-CODE");\n', encoding="utf-8")
    git(repo, "commit", "-qam", "head")
    entry.write_text('console.log("WORKING-TREE");\n', encoding="utf-8")
    (tmp_path / "temp").mkdir()
    output = tmp_path / "output"
    output.write_text("", encoding="utf-8")
    result = run_script(
        step(CLI_STEP)["run"],
        {
            "KIT_REPOSITORY": "true",
            "TRUSTED_SHA": trusted,
            "RUNNER_TEMP": (tmp_path / "temp").as_posix(),
            "GITHUB_OUTPUT": output.as_posix(),
        },
        repo,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout == "TRUSTED --version\n"
    installed = output.read_text(encoding="utf-8").removeprefix("bin=").strip()
    ran = subprocess.run(
        [bash(), installed, "stage", "audit"], cwd=repo, capture_output=True, text=True, check=True
    ).stdout
    assert ran == "TRUSTED stage audit\n"


# --- The report has the same shape on both paths -----------------------------


def brief_for(tmp: Path, launcher: bool) -> tuple[str, Path]:
    ws = tmp / "ws"
    (ws / "skill").mkdir(parents=True)
    for name in ("skill/SKILL.md", "skill/report-format.md", "prompt.md", "ledger.md", "threat.md"):
        (ws / name).write_text(f"{name}\n", encoding="utf-8")
    (ws / "security-audit-dependabot.json").write_text("[]\n", encoding="utf-8")
    (tmp / "temp").mkdir()
    output = tmp / "output"
    output.write_text("", encoding="utf-8")
    result = run_script(
        step("Build audit brief")["run"],
        {
            "LAUNCHER": str(launcher).lower(),
            "MODE": "full",
            "REPO": "owner/repo",
            "BASE_SHA": "",
            "GITHUB_WORKSPACE": ws.as_posix(),
            "RUNNER_TEMP": (tmp / "temp").as_posix(),
            "GITHUB_OUTPUT": output.as_posix(),
            "REPORT_PATH": ".tmp/security-audit-report.md",
            "SKILL_DIR": "skill",
            "AUDIT_PROMPT_PATH": "prompt.md",
            "FINDINGS_LEDGER_PATH": "ledger.md",
            "THREAT_MODEL_PATH": "threat.md",
        },
        ws,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    path = Path(output.read_text(encoding="utf-8").removeprefix("path=").strip())
    return path.read_text(encoding="utf-8"), ws


def constant(name: str) -> str:
    return re.search(rf'export const {name} = "([^"]+)";', AUDIT_STAGE.read_text(encoding="utf-8")).group(1)


def test_both_paths_hand_the_agent_the_same_brief_but_for_its_paths(tmp_path: Path) -> None:
    (tmp_path / "a").mkdir()
    (tmp_path / "l").mkdir()
    action, ws = brief_for(tmp_path / "a", launcher=False)
    launched, other = brief_for(tmp_path / "l", launcher=True)
    sandbox, result = constant("WORKSPACE"), constant("RESULT_PATH")
    assert f"ONLY to this exact path): {result}" in launched
    assert f"Working directory: {sandbox}\n" in launched
    assert f"{sandbox}/security-audit-dependabot.json" in launched
    expected = action.replace(f"{ws.as_posix()}/.tmp/security-audit-report.md", result).replace(ws.as_posix(), sandbox)
    assert launched == expected
    # The Launcher's brief stays outside the checkout the pull request controls.
    assert not (other / "security-audit-brief.md").exists()


def collect(tmp: Path, report: str | None, code: str = "0", errors: str = "") -> tuple:
    folder = tmp / ".tmp"
    folder.mkdir(parents=True, exist_ok=True)
    paths = {
        "report": folder / "security-audit-report.md",
        "session": folder / "security-audit-session.md",
        "cli": folder / "security-audit-cli.log",
    }
    paths["session"].write_text(f"raw stream {AGENT_TEXT}\n", encoding="utf-8")
    if errors:
        paths["cli"].write_text(errors, encoding="utf-8")
    if report is not None:
        paths["report"].write_text(report, encoding="utf-8")
    output = tmp / "output"
    output.write_text("", encoding="utf-8")
    result = run_script(
        step("Collect transcript")["run"],
        {
            "LAUNCHER": "true",
            "STAGE_CODE": code,
            "EXECUTION_FILE": "",
            "REPORT_PATH": paths["report"].as_posix(),
            "GITHUB_ENV": (tmp / "env").as_posix(),
            "GITHUB_OUTPUT": output.as_posix(),
        },
        tmp,
    )
    return result, output.read_text(encoding="utf-8"), paths


def test_a_completed_launcher_run_delivers_its_report_and_raw_transcript(tmp_path: Path) -> None:
    result, outputs, paths = collect(tmp_path, REPORT)
    assert result.returncode == 0, result.stdout + result.stderr
    assert paths["report"].read_text(encoding="utf-8") == REPORT
    assert paths["session"].read_text(encoding="utf-8") == f"raw stream {AGENT_TEXT}\n"
    assert "empty_report" not in outputs
    assert AGENT_TEXT not in result.stdout + result.stderr
    assert "Final line" not in result.stdout, "the Launcher's transcript is never parsed"


def test_an_incomplete_launcher_run_files_no_report_and_keeps_what_it_left_private(tmp_path: Path) -> None:
    result, outputs, paths = collect(tmp_path, REPORT, code="3", errors="harness error\n")
    assert result.returncode != 0
    assert "empty_report=true" in outputs
    assert not paths["report"].exists()
    session = paths["session"].read_text(encoding="utf-8")
    assert session.startswith(f"raw stream {AGENT_TEXT}\n")
    assert "harness error" in session and "### F1" in session
    assert AGENT_TEXT not in result.stdout + result.stderr


def publish(tmp: Path, report: Path, session: Path) -> dict:
    bin_dir = tmp / "bin"
    bin_dir.mkdir(exist_ok=True)
    captured = tmp / "request.json"
    executable(
        bin_dir / "gh",
        f'#!/usr/bin/env bash\ncat > "{captured.as_posix()}"\nprintf \'{{"ghsa_id":"GHSA-test-test-test"}}\'\n',
    )
    result = subprocess.run(
        [bash(), str(PUBLISH), str(report), "", str(session)],
        env={
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "GITHUB_REPOSITORY": "owner/repo",
            "RUNNER_TEMP": str(tmp),
            "GITHUB_OUTPUT": str(tmp / "publish_output"),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    return json.loads(captured.read_text(encoding="utf-8"))


def test_the_trusted_steps_publish_the_same_report_from_either_path(tmp_path: Path) -> None:
    _, _, launched = collect(tmp_path / "l", REPORT)
    action = tmp_path / "a"
    action.mkdir()
    report = action / "report.md"
    report.write_text(REPORT, encoding="utf-8")
    session = action / "session.md"
    session.write_text(f"raw stream {AGENT_TEXT}\n", encoding="utf-8")
    (tmp_path / "l" / "pub").mkdir()
    (action / "pub").mkdir()
    one = publish(tmp_path / "l" / "pub", launched["report"], launched["session"])
    two = publish(action / "pub", report, session)
    for key in ("summary", "severity", "vulnerabilities"):
        assert one[key] == two[key], key
    body = lambda payload: re.sub(r"Captured at \(UTC\): \S+", "", payload["description"])  # noqa: E731
    assert body(one) == body(two)


# --- The status comment ------------------------------------------------------


def status(tmp: Path, *args: str, gh_exit: int = 0, **env: str):
    bin_dir = tmp / "bin"
    bin_dir.mkdir(exist_ok=True)
    calls = tmp / "gh-calls"
    executable(
        bin_dir / "gh",
        f'#!/usr/bin/env bash\nprintf "%s\\0" "$@" >> "{calls.as_posix()}"\necho 4242\nexit {gh_exit}\n',
    )
    output = tmp / "output"
    output.write_text("", encoding="utf-8")
    result = subprocess.run(
        [bash(), STATUS.as_posix(), *args],
        env={
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "GITHUB_REPOSITORY": "owner/repo",
            "GITHUB_OUTPUT": output.as_posix(),
            "PR": "7",
            "HARNESS": "codex",
            "RUN_URL": "https://github.com/owner/repo/actions/runs/1",
            "STAGE_CODE": "0",
            "PUBLISHED": "",
            "COUNT": "",
            "FORMAT_MISMATCH": "",
            **env,
        },
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    sent = calls.read_text(encoding="utf-8").split("\0") if calls.exists() else []
    calls.unlink(missing_ok=True)
    return result, sent, output.read_text(encoding="utf-8")


def body_of(sent: list[str]) -> str:
    return next(a for a in sent if a.startswith("body=")).removeprefix("body=")


def test_the_status_comment_names_the_stage_the_harness_and_the_run(tmp_path: Path) -> None:
    result, sent, output = status(tmp_path, "start")
    assert result.returncode == 0, result.stderr
    assert "repos/owner/repo/issues/7/comments" in sent
    assert body_of(sent) == (
        "**Agent-kit security audit** · harness `codex` · [run](https://github.com/owner/repo/actions/runs/1)"
        "\n\nStatus: running."
    )
    assert output == "comment_id=4242\n"


def test_the_status_comment_is_edited_to_a_kit_written_outcome(tmp_path: Path) -> None:
    for env, outcome in (
        ({"PUBLISHED": "success", "COUNT": "2"}, "completed with 2 Medium+ finding(s)."),
        ({"PUBLISHED": "success", "COUNT": AGENT_TEXT}, "completed. Full details"),
        ({"PUBLISHED": "success", "COUNT": "0", "FORMAT_MISMATCH": "true"}, "could not be counted"),
        ({"PUBLISHED": "failure"}, "failed: the report could not be filed."),
        ({"PUBLISHED": "skipped", "STAGE_CODE": "3"}, "stopped at a limit"),
        ({"PUBLISHED": "", "STAGE_CODE": ""}, "failed: no report was filed."),
    ):
        result, sent, _ = status(tmp_path, "finish", "4242", **env)
        assert result.returncode == 0, (env, result.stderr)
        assert "repos/owner/repo/issues/comments/4242" in sent and "PATCH" in sent, env
        assert outcome in body_of(sent), (env, body_of(sent))
        assert AGENT_TEXT not in body_of(sent), env


def test_a_comment_that_cannot_be_posted_never_fails_the_audit(tmp_path: Path) -> None:
    result, _, output = status(tmp_path, "start", gh_exit=1)
    assert result.returncode == 0 and output == "", result.stderr
    result, _, _ = status(tmp_path, "finish", "4242", gh_exit=1)
    assert result.returncode == 0, result.stderr
    result, sent, _ = status(tmp_path, "start", PR="7; rm -rf /")
    assert result.returncode == 0 and sent == [], result.stdout


def test_the_comment_steps_run_the_staged_script_with_the_job_token_alone() -> None:
    staging = step("Stage trusted audit scripts outside the agent workspace")["run"]
    assert 'git show "$TRUSTED_SHA:.github/security-audit/status-comment.sh"' in staging
    for name in (COMMENT, OUTCOME):
        s = step(name)
        assert s["env"]["GH_TOKEN"] == "${{ github.token }}", name
        assert s["run"].index("sha256sum -c") < s["run"].rindex('"$SCRIPT" '), name
        assert "advisories_token" not in yaml.safe_dump(s), name
        # Nothing the agent wrote reaches it: only the harness, the link and bounded values.
        assert "REPORT" not in yaml.safe_dump(s) and "SESSION" not in yaml.safe_dump(s), name
    assert step(OUTCOME)["if"] == "${{ always() && steps.status.outputs.comment_id != '' }}"
    assert names().index(COMMENT) < names().index(LAUNCH) < names().index(OUTCOME)
    # The Launcher path comments once: the counts comment is the action path's.
    assert "steps.settings.outputs.launcher != 'true'" in step("PR comment (counts only)")["if"]


# --- The Factory needs the Launcher ----------------------------------------------

REFUSE = "Refuse a Factory audit off the Launcher"


def test_a_factory_audit_on_claude_code_action_is_refused_before_the_agent_starts() -> None:
    refuse = step(REFUSE)
    # It runs only for the Factory, on a path that is not the Launcher.
    assert "inputs.factory" in refuse["if"]
    assert "steps.settings.outputs.launcher != 'true'" in refuse["if"]
    assert "${{" not in refuse["run"]
    r = subprocess.run(
        [bash(), "-c", refuse["run"]],
        env={**os.environ, "HARNESS": "claude-code"},
        capture_output=True,
        text=True,
        check=False,
    )
    assert r.returncode == 1 and "Factory security needs the Launcher" in r.stdout
    # After the harness is checked, before the gate, the brief and every agent step.
    order = names()
    assert order.index(CHECK) < order.index(REFUSE) < order.index("Gate")
    assert order.index(REFUSE) < order.index(ACTION)
    # The settings step is unchanged: it holds no Factory input.
    assert "FACTORY" not in step(CHECK)["env"]


FACTORY_HARNESS = "${{ vars.AGENT_KIT_FACTORY_SECURITY_HARNESS || 'codex' }}"


def test_the_factory_security_caller_reads_only_its_own_harness_variable() -> None:
    # `init` may set the shared variables to `claude-code`, which the refusal rejects.
    for caller in (
        ROOT / "examples" / "factory" / "factory-security.yml",
        ROOT / ".github" / "workflows" / "factory-security.yml",
    ):
        jobs = yaml.safe_load(caller.read_text(encoding="utf-8"))["jobs"]
        assert jobs["target"]["steps"][-1]["env"]["HARNESS"] == FACTORY_HARNESS, caller
        assert jobs["security"]["with"]["harness"] == FACTORY_HARNESS, caller


def test_the_not_wired_advice_names_the_factory_variable_and_that_only_codex_runs_the_factory() -> None:
    # The settings step's env is pinned (stage-settings-contract.test.py), so it cannot branch on
    # `factory`: its one message covers both, naming the variable a Factory Caller reads.
    r = subprocess.run(
        [bash(), "-c", step(CHECK)["run"]],
        env={**os.environ, "HARNESS": "gemini", "KIT_REPOSITORY": "false"},
        capture_output=True,
        text=True,
        check=False,
    )
    assert r.returncode == 1
    assert "::error title=Harness not wired::" in r.stdout
    assert "AGENT_KIT_FACTORY_SECURITY_HARNESS" in r.stdout and "codex" in r.stdout, r.stdout
    assert "Factory" in r.stdout and "only codex" in r.stdout, r.stdout


if __name__ == "__main__":
    import inspect

    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            if inspect.signature(fn).parameters:
                with tempfile.TemporaryDirectory() as tmp:
                    fn(Path(tmp))
            else:
                fn()
    print("security-audit-launcher-contract tests passed")
