"""Contract for the static security audit's Launcher path (#464, #814, ADRs
0024 to 0026): `security-audit-reusable.yml` runs `agent-kit stage audit` on
every harness; the trusted steps get its report and transcript; and the one
status comment is the kit's own text.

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
STATUS = ROOT / ".github" / "security-audit" / "status-comment.sh"
AUDIT_STAGE = ROOT / "cli" / "src" / "stage" / "audit.mjs"
DOCS = ROOT / "docs" / "security-audit.md"
CLI_VERSION = json.loads((ROOT / "cli" / "package.json").read_text(encoding="utf-8"))["version"]

LAUNCH = "Run security audit (agent-kit stage audit)"
CHECK = "Check the harness, model, effort and credential"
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


# --- The Launcher ----------------------------------------------------------


def test_the_launcher_is_this_releases_cli_on_gvisor_installed_outside_the_checkout() -> None:
    install = step("Install the agent-kit CLI (pinned)")["run"]
    assert f'"@mnaimfaizy/agent-kit@{CLI_VERSION}"' in install, "release.py's bump_pins moves this pin"
    assert "--ignore-scripts" in install
    assert install.index('cd "$RUNNER_TEMP"') < install.index("npm install"), "no .npmrc of the checkout's"
    deep = yaml.safe_load((ROOT / ".github" / "workflows" / "deep-scan-reusable.yml").read_text(encoding="utf-8"))
    gvisor = "Install gVisor (pinned, checksum-verified)"
    held = next(s for s in deep["jobs"]["deep_scan"]["steps"] if s.get("name") == gvisor)
    pinned = 'GVISOR_RELEASE="'
    ours = step(gvisor)["run"]
    assert ours[ours.index(pinned) :] == held["run"][held["run"].index(pinned) :], "the release the Deep scan installs"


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
        ("full", {}, ["40000000"]),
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


def test_the_job_outlasts_the_launchers_limits_with_room_to_deliver() -> None:
    job = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]["security_audit"]
    minutes = job["timeout-minutes"]
    limits = AUDIT_STAGE.read_text(encoding="utf-8")
    held = sum(int(re.search(rf"{name}: (\d+),", limits).group(1)) for name in ("setupMinutes", "scanMinutes"))
    assert minutes >= held + 30, (minutes, held)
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


# --- The brief and the report ----------------------------------------------------


def constant(name: str) -> str:
    return re.search(rf'export const {name} = "([^"]+)";', AUDIT_STAGE.read_text(encoding="utf-8")).group(1)


def test_the_brief_names_the_sandboxs_paths_and_stays_outside_the_checkout(tmp_path: Path) -> None:
    ws = tmp_path / "ws"
    (ws / "skill").mkdir(parents=True)
    for name in ("skill/SKILL.md", "skill/report-format.md", "prompt.md", "ledger.md", "threat.md"):
        (ws / name).write_text(f"{name}\n", encoding="utf-8")
    (ws / "security-audit-dependabot.json").write_text("[]\n", encoding="utf-8")
    (tmp_path / "temp").mkdir()
    output = tmp_path / "output"
    output.write_text("", encoding="utf-8")
    result = run_script(
        step("Build audit brief")["run"],
        {
            "MODE": "full",
            "REPO": "owner/repo",
            "BASE_SHA": "",
            "GITHUB_WORKSPACE": ws.as_posix(),
            "RUNNER_TEMP": (tmp_path / "temp").as_posix(),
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
    brief = Path(output.read_text(encoding="utf-8").removeprefix("path=").strip()).read_text(encoding="utf-8")
    sandbox, report = constant("WORKSPACE"), constant("RESULT_PATH")
    assert f"ONLY to this exact path): {report}" in brief
    assert f"Working directory: {sandbox}\n" in brief
    assert f"{sandbox}/security-audit-dependabot.json" in brief
    assert not (ws / "security-audit-brief.md").exists()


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
            "STAGE_CODE": code,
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


def test_an_incomplete_launcher_run_files_no_report_and_keeps_what_it_left_private(tmp_path: Path) -> None:
    result, outputs, paths = collect(tmp_path, REPORT, code="3", errors="harness error\n")
    assert result.returncode != 0
    assert "empty_report=true" in outputs
    assert not paths["report"].exists()
    session = paths["session"].read_text(encoding="utf-8")
    assert session.startswith(f"raw stream {AGENT_TEXT}\n")
    assert "harness error" in session and "### F1" in session
    assert AGENT_TEXT not in result.stdout + result.stderr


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
        (
            {"PUBLISHED": "success", "RESULT": "clean"},
            "completed: passed. Any findings are in the private draft advisory.",
        ),
        (
            {"PUBLISHED": "success", "RESULT": "fixed"},
            "completed: a fix was written; it is pushed to this pull request or posted as review suggestions next.",
        ),
        (
            {"PUBLISHED": "success", "RESULT": "suggest"},
            "completed: a fix was written for a person to apply; it is posted as review suggestions next.",
        ),
        ({"PUBLISHED": "success", "RESULT": "held"}, "completed: held for a maintainer."),
        ({"PUBLISHED": "success", "RESULT": AGENT_TEXT}, "completed: held for a maintainer."),
        ({"PUBLISHED": "success"}, "completed: held for a maintainer."),
        ({"PUBLISHED": "failure"}, "failed: the report could not be filed."),
        ({"PUBLISHED": "skipped", "STAGE_CODE": "3"}, "stopped at a limit"),
        ({"PUBLISHED": "", "STAGE_CODE": ""}, "failed: no report was filed."),
    ):
        result, sent, _ = status(tmp_path, "finish", "4242", **env)
        assert result.returncode == 0, (env, result.stderr)
        assert "repos/owner/repo/issues/comments/4242" in sent and "PATCH" in sent, env
        assert outcome in body_of(sent), (env, body_of(sent))
        assert AGENT_TEXT not in body_of(sent), env


def test_the_status_comment_never_carries_a_count_or_a_severity(tmp_path: Path) -> None:
    # Whatever the result, and even with a stray COUNT in the env.
    for result_word in ("clean", "fixed", "suggest", "held", AGENT_TEXT, ""):
        result, sent, _ = status(tmp_path, "finish", "4242", PUBLISHED="success", RESULT=result_word, COUNT="2")
        assert result.returncode == 0, result.stderr
        body = body_of(sent)
        outside_the_link = body.replace("https://github.com/owner/repo/actions/runs/1", "")
        assert not re.search(r"\d", outside_the_link), (result_word, body)
        for leak in ("finding(s)", "Medium+"):
            assert leak not in body, (result_word, body)
        assert not re.search(r"critical|high|medium|low", body, re.IGNORECASE), (result_word, body)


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
    # The audit comments once: the status comment carries a bare result, no count.
    assert "PR comment (counts only)" not in names()


# --- The Factory's Caller ----------------------------------------------------

FACTORY_HARNESS = "${{ vars.AGENT_KIT_FACTORY_SECURITY_HARNESS || 'claude-code' }}"


def test_the_factory_security_caller_reads_only_its_own_harness_variable() -> None:
    for caller in (
        ROOT / "examples" / "factory" / "factory-security.yml",
        ROOT / ".github" / "workflows" / "factory-security.yml",
    ):
        jobs = yaml.safe_load(caller.read_text(encoding="utf-8"))["jobs"]
        assert jobs["target"]["steps"][-1]["env"]["HARNESS"] == FACTORY_HARNESS, caller
        assert jobs["security"]["with"]["harness"] == FACTORY_HARNESS, caller


def test_the_refusal_advice_names_the_factory_variable(tmp_path: Path) -> None:
    # The settings step holds no `factory` input, so its one message covers both,
    # naming the variable a Factory Caller reads.
    r = run_script(step(CHECK)["run"], {"HARNESS": "gemini", "KIT_REPOSITORY": "false"}, tmp_path)
    assert r.returncode == 1
    assert "::error title=Support Level below tried::" in r.stdout
    assert "AGENT_KIT_FACTORY_SECURITY_HARNESS" in r.stdout and "claude-code" in r.stdout, r.stdout
    assert "FACTORY" not in step(CHECK)["env"]


REFUSED_OUTPUT = "refused=reporting-eligibility\n"
NOT_REFUSED = "steps.launch.outputs.refused == ''"
# Each step that delivers or notifies, with its condition before the refusal was added.
DELIVERY = {
    "Publish draft GHSA (required private delivery)": "success()",
    "Optional email notification": "success() && inputs.notify_email",
    "Email report after failed publish": "failure() && steps.publish.outcome == 'failure' && inputs.notify_email",
    "Publish failed-run draft after empty report": "failure() && steps.collect.outputs.empty_report == 'true'",
    "Email transcript after empty report": (
        "failure() && steps.collect.outputs.empty_report == 'true' && inputs.notify_email"
    ),
}


def test_exit_20_with_no_transcript_is_the_refusal_with_no_code(tmp_path: Path) -> None:
    result, _, _, output = run_launch(tmp_path, code=20, transcript=False)
    assert result.returncode == 20
    assert output == REFUSED_OUTPUT


def test_exit_20_with_no_transcript_writes_no_usage_on_a_factory_run(tmp_path: Path) -> None:
    result, _, _, output = run_launch(
        tmp_path,
        code=20,
        transcript=False,
        FACTORY="true",
        FACTORY_FLAGS="--max-turns 7 --max-tokens 9 --scan-minutes 3",
        RUNNER_TEMP=tmp_path.as_posix(),
    )
    assert result.returncode == 20
    assert output == REFUSED_OUTPUT


def test_exit_20_after_a_transcript_and_every_other_code_are_as_before(tmp_path: Path) -> None:
    for code, transcript, step_code in (
        (20, True, 0),
        (0, True, 0),
        (3, True, 0),
        (1, False, 1),
        (21, False, 21),
        (2, False, 2),
    ):
        tmp = tmp_path / f"{code}-{transcript}"
        tmp.mkdir()
        result, _, _, output = run_launch(tmp, code=code, transcript=transcript)
        assert result.returncode == step_code, (code, transcript)
        assert output == f"code={code}\n", (code, transcript)


def test_the_refused_value_is_a_fixed_string_never_the_runs_text() -> None:
    run = step(LAUNCH)["run"]
    lines = [line.strip() for line in run.splitlines() if "refused=" in line]
    assert lines == ['echo "refused=reporting-eligibility" >> "$GITHUB_OUTPUT"']


def test_the_jobs_refused_output_adds_the_launchers_and_the_descriptions_name_it() -> None:
    doc = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    refused = doc["jobs"]["security_audit"]["outputs"]["refused"]
    assert refused == (
        "${{ steps.settings.outputs.refused || steps.gate.outputs.refused || "
        "steps.pack.outputs.refused || steps.launch.outputs.refused }}"
    )
    outputs = doc[True]["workflow_call"]["outputs"]
    assert "`reporting-eligibility`" in outputs["refused"]["description"]
    assert "exits 20 and wrote no transcript" in outputs["refused"]["description"]
    assert "refused the run by Reporting eligibility" in outputs["stage_code"]["description"]


def test_every_delivery_step_after_the_launcher_also_needs_no_refusal() -> None:
    order = names()
    for name, before in DELIVERY.items():
        assert order.index(name) > order.index(LAUNCH), name
        assert step(name)["if"] == f"${{{{ {before} && {NOT_REFUSED} }}}}", name


def hold(refused: str, tmp: Path) -> subprocess.CompletedProcess:
    return run_script(step("Hold the merge until the head is clean")["run"], {"REFUSED": refused}, tmp)


def test_hold_the_merge_names_the_refusal_and_no_advisory_when_refused(tmp_path: Path) -> None:
    held = step("Hold the merge until the head is clean")
    assert held["if"] == f"${{{{ {HOLD_IF} }}}}"
    assert held["env"] == {"REFUSED": "${{ steps.launch.outputs.refused }}"}
    refused = hold("reporting-eligibility", tmp_path)
    assert refused.returncode == 1
    assert "Refused by Reporting eligibility" in refused.stdout
    assert "draft advisory" not in refused.stdout
    for other in ("", "threat-pack", "harness:gemini"):
        today = hold(other, tmp_path)
        assert today.returncode == 1, other
        assert "::error title=This head is not clean::" in today.stdout, other
        assert "Reporting eligibility" not in today.stdout, other


HOLD = "Hold the merge until the head is clean"
HOLD_BEFORE = "!inputs.factory && inputs.mode == 'pr' && steps.factory_result.outputs.result != 'clean'"
HOLD_IF = f"(success() || (failure() && steps.launch.outputs.refused == 'reporting-eligibility')) && {HOLD_BEFORE}"
STATUS_FUNCTIONS = ("success()", "failure()", "always()", "cancelled()")


class Context(dict):
    # A missing output reads as "", as in a workflow expression.
    def __getattr__(self, name: str):
        return self[name] if name in self else Context()

    def __eq__(self, other: object) -> bool:
        return other == "" if not self else dict.__eq__(self, other)

    def __ne__(self, other: object) -> bool:
        return not self == other

    __hash__ = None


def runs(condition: str, status: str, state: dict) -> bool:
    # A workflow puts `success() &&` in front of a condition with no status function.
    expr = condition.strip()
    if expr.startswith("${{") and expr.endswith("}}"):
        expr = expr[3:-2].strip()
    if not any(f in expr for f in STATUS_FUNCTIONS):
        expr = f"success() && ({expr})"
    python = re.sub(r"!(?!=)", " not ", expr.replace("&&", " and ").replace("||", " or "))
    for f in STATUS_FUNCTIONS:
        python = python.replace(f, f.replace("()", "_()"))

    def ctx(value):
        return Context({k: ctx(v) for k, v in value.items()}) if isinstance(value, dict) else value

    names = {
        "success_": lambda: status == "success",
        "failure_": lambda: status == "failure",
        "always_": lambda: True,
        "cancelled_": lambda: status == "cancelled",
        "inputs": ctx(state.get("inputs", {})),
        "steps": ctx(state.get("steps", {})),
    }
    return bool(eval(python, {"__builtins__": {}}, names))


def states():
    # Each way the job can stand when the steps after the Launcher are reached.
    for status in ("success", "failure", "cancelled"):
        for refused in ("", "reporting-eligibility"):
            if refused and status == "success":
                continue
            for factory in (False, True):
                for mode in ("pr", "full"):
                    for result in ("", "clean", "held", "incomplete", "fixed"):
                        for notify in (False, True):
                            for publish in ("", "success", "failure"):
                                for empty in ("", "true"):
                                    yield (
                                        status,
                                        {
                                            "inputs": {"factory": factory, "mode": mode, "notify_email": notify},
                                            "steps": {
                                                "launch": {"outputs": {"refused": refused}},
                                                "factory_result": {"outputs": {"result": result}},
                                                "publish": {"outcome": publish},
                                                "collect": {"outputs": {"empty_report": empty}},
                                            },
                                        },
                                    )


def test_the_condition_helper_adds_the_implied_success() -> None:
    state = {"inputs": {"mode": "pr", "factory": False}, "steps": {}}
    assert runs("${{ inputs.mode == 'pr' }}", "success", state)
    assert not runs("${{ inputs.mode == 'pr' }}", "failure", state)
    assert not runs("${{ inputs.mode == 'pr' }}", "cancelled", state)
    assert runs("${{ always() && inputs.mode == 'pr' }}", "failure", state)
    assert runs("${{ failure() && !inputs.factory }}", "failure", state)
    assert not runs("${{ failure() && !inputs.factory }}", "success", state)
    assert runs("${{ steps.none.outputs.x == '' }}", "success", state)
    assert not runs("${{ success() || inputs.mode != 'pr' }}", "failure", state)


def test_hold_the_merge_runs_after_the_refusal_and_otherwise_as_before() -> None:
    held = step(HOLD)["if"]
    for status, state in states():
        refused = state["steps"]["launch"]["outputs"]["refused"]
        before = runs(HOLD_BEFORE, status, state)
        now = runs(held, status, state)
        if refused and status == "failure":
            inputs, result = state["inputs"], state["steps"]["factory_result"]["outputs"]["result"]
            assert now == (not inputs["factory"] and inputs["mode"] == "pr" and result != "clean"), (status, state)
        else:
            assert now == before, (status, state)
    # Without its status functions the step would be skipped after the refusal.
    refusal = {
        "inputs": {"factory": False, "mode": "pr"},
        "steps": {
            "launch": {"outputs": {"refused": "reporting-eligibility"}},
            "factory_result": {"outputs": {"result": "incomplete"}},
        },
    }
    assert runs(held, "failure", refusal)
    assert not runs(HOLD_BEFORE, "failure", refusal)
    stripped = held.replace("success() || ", "").replace("failure() && ", "")
    assert not any(f in stripped for f in STATUS_FUNCTIONS)
    assert not runs(stripped, "failure", refusal)


def test_each_changed_delivery_condition_is_as_before_unless_refused() -> None:
    for name, before in DELIVERY.items():
        now = step(name)["if"]
        for status, state in states():
            refused = state["steps"]["launch"]["outputs"]["refused"]
            if refused:
                assert not runs(now, status, state), (name, status, state)
            else:
                assert runs(now, status, state) == runs(before, status, state), (name, status, state)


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
