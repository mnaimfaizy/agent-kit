import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "security-audit-reusable.yml"
NOTIFIER = ROOT / ".github" / "security-audit" / "notify-email.sh"
PUBLISH = ROOT / ".github" / "security-audit" / "publish-draft-advisory.sh"
DEEP_SCAN_WORKFLOW = ROOT / ".github" / "workflows" / "deep-scan-reusable.yml"
SECURITY_AUDIT_DOC = ROOT / "docs" / "security-audit.md"
CALLER_EXAMPLE = ROOT / "examples" / "security-audit-caller.yml"
AUDIT_SKILL = ROOT / "skills" / "security-audit" / "SKILL.md"
RESPONSE_SKILL = ROOT / "skills" / "security-response" / "SKILL.md"
# The headings the reusable workflow prints before the Threat pack it inlines into the brief.
BRIEF_THREAT_PACK_HEADINGS = ("Threat model (inline for CI reliability)", "Findings ledger")


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


SURFACE = json.loads(
    (ROOT / "scripts" / "fixtures" / "security-advisory" / "workflow-call-surface.json").read_text(encoding="utf-8")
)


def call_surface(path: Path) -> dict:
    """A reusable workflow's `workflow_call` surface, in the snapshot's shape."""
    doc = yaml.safe_load(read(path))
    call = (doc[True] if True in doc else doc["on"])["workflow_call"]
    return {
        "inputs": {
            name: {k: v for k, v in spec.items() if k in ("type", "required", "default")}
            for name, spec in call["inputs"].items()
        },
        "secrets": {name: {"required": spec["required"]} for name, spec in call["secrets"].items()},
        "outputs": sorted(call.get("outputs") or {}),
    }


def caller_keys(path: Path, uses: str) -> tuple[set, set]:
    """The inputs and secrets each job of a Caller passes to the reusable workflow `uses` names."""
    inputs, secrets = set(), set()
    for job in yaml.safe_load(read(path))["jobs"].values():
        if uses in str(job.get("uses", "")):
            inputs |= set(job.get("with") or {})
            secrets |= set(job.get("secrets") or {})
    assert inputs, f"{path.name} calls no {uses}"
    return inputs, secrets


def test_reusable_job_surface() -> None:
    # Every input with its type, required and default, every secret with required, and every output
    # a Caller can use: a change to any of them changes what Consumers' Callers may pass.
    assert call_surface(WORKFLOW) == SURFACE["security-audit-reusable.yml"]
    data = read(WORKFLOW)
    assert "workflow_call:" in data
    assert "Publish draft GHSA (required private delivery)" in data
    assert "sha256sum -c" in data
    assert "STAGED_DIR" in data
    assert "./.github/security-audit/publish-draft-advisory.sh" not in data
    assert "inputs.mode == 'pr'" in data


def test_public_log_rule_no_artifact_upload() -> None:
    # The Fix pass's patch is the one artifact (ADR 0055; security-fix-workflow-contract.test.py).
    data = read(WORKFLOW)
    assert "path: ${{ runner.temp }}/security-fix/fix.bundle" in data
    assert 'cat "$REPORT_PATH"' not in data


def test_private_delivery_sink_present() -> None:
    publish = read(PUBLISH)
    assert "/security-advisories" in publish
    assert "vulnerabilities" in publish
    assert "Draft advisory created" in publish


def test_private_org_docs_use_same_job() -> None:
    doc = read(SECURITY_AUDIT_DOC)
    assert "same job applies to public, private, and org repositories" in doc
    assert "enable Advisories first" in doc


def test_caller_contract_ownership_documented() -> None:
    doc = read(SECURITY_AUDIT_DOC)
    assert "The Caller owns:" in doc
    assert "Threat pack paths" in doc
    assert "allowlist policy" in doc
    assert "advisories token secret" in doc


def _step(data: str, name: str) -> str:
    marker = f"- name: {name}\n"
    start = data.index(marker)
    rest = data[start + len(marker) :]
    next_step = rest.find("\n      - ")
    return rest if next_step < 0 else rest[:next_step]


LAUNCH = "Run security audit (agent-kit stage audit)"
CHECK = "Check the harness, model, effort and credential"
HARNESSES = json.loads((ROOT / "cli" / "harnesses.json").read_text(encoding="utf-8"))["harnesses"]
PROVEN = [
    name for name, facts in HARNESSES.items() if facts["supportLevels"]["security-audit"]["level"] != "documented"
]


def test_the_audit_runs_on_the_launcher_alone() -> None:
    data = read(WORKFLOW)
    assert "anthropics/claude-code-action" not in data
    assert "claude-code-action" not in data
    assert "steps.settings.outputs.launcher" not in data
    steps = yaml.safe_load(data)["jobs"]["security_audit"]["steps"]
    launch = next(s for s in steps if s.get("name") == LAUNCH)
    assert "if" not in launch, "every harness takes this step"
    assert '"$AGENT_KIT" stage audit' in launch["run"]


def test_audit_agent_cannot_see_the_advisory_token() -> None:
    data = read(WORKFLOW)
    assert data.index(f"- name: {LAUNCH}") < data.index("Publish draft GHSA (required private delivery)")
    agent = _step(data, LAUNCH)
    assert "advisories_token" not in agent
    assert "github.token" not in agent and "GH_TOKEN:" not in agent
    assert "--dangerously-skip-permissions" not in data
    assert re.search(r"actions/checkout@[0-9a-f]{40} # v7", data)
    assert "gh api user" in data


def run_check(tmp_path: Path, harness: str, kit: bool = False, **env: str) -> tuple[subprocess.CompletedProcess, str]:
    output = tmp_path / "check_output"
    output.write_text("", encoding="utf-8")
    result = run_bash(
        audit_step(CHECK)["run"],
        env={
            **os.environ,
            "HARNESS": harness,
            "MODEL": "",
            "EFFORT": "",
            "EFFORT_INHERITED": "false",
            "MODEL_INHERITED": "false",
            "HAS_OAUTH_TOKEN": "true",
            "HAS_API_KEY": "true",
            "HAS_OPENAI_KEY": "true",
            "HAS_GEMINI_KEY": "true",
            "KIT_REPOSITORY": str(kit).lower(),
            "GITHUB_OUTPUT": output.as_posix(),
            **env,
        },
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    return result, output.read_text(encoding="utf-8")


def test_a_harness_at_tried_or_above_runs_in_any_repository(tmp_path: Path) -> None:
    assert PROVEN == ["claude-code", "codex"]
    for harness in PROVEN:
        result, output = run_check(tmp_path, harness)
        assert result.returncode == 0, (harness, result.stdout, result.stderr)
        assert f"harness={harness}\n" in output
        assert f"model={HARNESSES[harness]['defaultModel']}\n" in output


def test_a_harness_below_tried_is_refused_with_the_support_level_message(tmp_path: Path) -> None:
    for harness in ("gemini", "antigravity", "opencode"):
        result, output = run_check(tmp_path, harness)
        assert result.returncode == 1, harness
        name = HARNESSES[harness]["displayName"]
        assert f"{name} on the security-audit Stage is at Support Level documented, below tried" in result.stdout, (
            result.stdout
        )
        assert "wired" not in result.stdout
        assert output == f"refused=harness:{harness}\n"
    result, output = run_check(tmp_path, "custom:mine")
    assert result.returncode == 1 and output == "refused=harness:custom\n", result.stdout
    assert "mine" not in result.stdout, "the value is never echoed"


def test_agent_kits_own_repository_makes_a_proving_run_below_tried(tmp_path: Path) -> None:
    for harness in ("gemini", "antigravity"):
        result, output = run_check(tmp_path, harness, kit=True)
        assert result.returncode == 0, (harness, result.stdout, result.stderr)
        assert f"harness={harness}\n" in output
        assert f"model={HARNESSES[harness]['defaultModel']}\n" in output
        result, output = run_check(tmp_path, harness, kit=True, HAS_GEMINI_KEY="false")
        assert result.returncode == 1 and output == "refused=credential:gemini_api_key\n", result.stdout
    # opencode runs the Deep scan alone, and Cursor CLI no security Stage.
    for harness in ("opencode", "cursor"):
        result, output = run_check(tmp_path, harness, kit=True)
        assert result.returncode == 1 and output == f"refused=harness:{harness}\n", result.stdout
        # The run is a Proving run already, so the message cannot ask for one.
        assert "only as a Proving run" not in result.stdout, result.stdout
        if harness == "opencode":
            assert "opencode runs the Deep scan alone" in result.stdout, result.stdout


def test_a_claude_code_audit_has_the_delivery_and_limits_of_a_codex_one(tmp_path: Path) -> None:
    """One launcher step and one delivery for both: only the harness, model and key differ."""
    steps = yaml.safe_load(read(WORKFLOW))["jobs"]["security_audit"]["steps"]
    for s in steps:
        assert "harness" not in str(s.get("if", "")), s.get("name")
    for mode in ("pr", "full"):
        calls = {}
        for harness in ("claude-code", "codex"):
            tmp = tmp_path / f"{mode}-{harness}"
            (tmp / ".tmp").mkdir(parents=True)
            fake = tmp / "agent-kit"
            fake.write_text(
                "#!/usr/bin/env bash\n"
                f'printf "%s\\n" "$@" > "{(tmp / "args").as_posix()}"\n'
                f'env > "{(tmp / "env").as_posix()}"\n',
                encoding="utf-8",
                newline="\n",
            )
            fake.chmod(0o755)
            result = run_bash(
                audit_step(LAUNCH)["run"],
                env={
                    **os.environ,
                    "AGENT_KIT": fake.as_posix(),
                    "HARNESS": harness,
                    "MODEL": "m",
                    "EFFORT": "",
                    "MODE": mode,
                    "BRIEF": "brief.md",
                    "TRUSTED_SHA": "a" * 40,
                    "REPORT_PATH": ".tmp/security-audit-report.md",
                    "KIT_REPOSITORY": "false",
                    "FACTORY": "false",
                    "ANTHROPIC_API_KEY": "anthropic-value",
                    "CLAUDE_CODE_OAUTH_TOKEN": "oauth-value",
                    "OPENAI_API_KEY": "openai-value",
                    "GEMINI_API_KEY": "gemini-value",
                    "GITHUB_OUTPUT": (tmp / "output").as_posix(),
                },
                capture_output=True,
                text=True,
                check=False,
                cwd=tmp,
            )
            assert result.returncode == 0, result.stdout + result.stderr
            calls[harness] = (tmp / "args").read_text(encoding="utf-8").splitlines()
            values = (tmp / "env").read_text(encoding="utf-8")
            kept = {v for v in ("anthropic-value", "oauth-value", "openai-value", "gemini-value") if v in values}
            assert kept == ({"oauth-value"} if harness == "claude-code" else {"openai-value"})
        claude, codex = calls["claude-code"], calls["codex"]
        assert [a if a != "claude-code" else "codex" for a in claude] == codex, mode
        assert ("--max-tokens" in codex) == (mode == "full")


def test_audit_restores_runtime_and_stages_scripts_from_a_trusted_commit() -> None:
    data = read(WORKFLOW)
    restore = _step(data, "Restore trusted audit runtime from PR base")
    assert 'git cat-file -e "$BASE_SHA^{commit}"' in restore
    assert 'git fetch --no-tags origin "$BASE_BRANCH"' in restore
    assert 'origin "$BASE_SHA"' not in restore
    assert "git ls-files -z" in restore
    assert 'git ls-tree -r -z --name-only "$RUNTIME_SHA"' in restore
    assert 'git restore --source="$RUNTIME_SHA"' in restore
    assert 'git merge-base --is-ancestor "$BASE_SHA" "$TRUSTED_TIP"' in restore
    assert 'echo "runtime_sha=$RUNTIME_SHA" >> "$GITHUB_OUTPUT"' in restore
    assert ".github/agent-runtime" in restore
    assert ".github/security-audit/prompt.md" in restore
    stage = _step(data, "Stage trusted audit scripts outside the agent workspace")
    assert "publish-draft-advisory.sh" in stage
    assert "steps.restore.outputs.runtime_sha" in stage
    assert "inputs.base_sha" not in stage
    assert "RUNNER_TEMP" in stage


def test_pr_diff_in_the_brief_ignores_pr_attributes() -> None:
    # A PR's .gitattributes must not blank a hunk as binary or run a textconv.
    data = read(WORKFLOW)
    assert 'git diff --text --no-ext-diff --no-textconv --unified=3 "$BASE_SHA"...HEAD' in data
    assert 'git diff --unified=3 "$BASE_SHA"...HEAD' not in data


def test_full_mode_never_checks_out_a_caller_named_head() -> None:
    # Full mode has no restore from a base: a Caller-named head would supply
    # its own prompt, instructions, and hook, and scan_command would run on it.
    data = read(WORKFLOW)
    gate = _step(data, "Gate")
    assert 'elif [ -n "$HEAD_SHA" ] || [ -n "$BASE_SHA" ]; then' in gate
    checkout = _step(data, "Checkout")
    assert "ref: ${{ inputs.mode == 'pr' && inputs.head_sha || github.sha }}" in checkout
    assert "inputs.head_sha != ''" not in data
    assert "inputs.mode == 'full'" in _step(data, "Optional consumer scanner command")
    assert "inputs.mode == 'pr'" in _step(data, "Restore trusted audit runtime from PR base")


def test_gate_proves_advisory_write_access_without_repository_state() -> None:
    # A draft count depends on the repository having a draft; the write probe
    # does not. GitHub checks authorization before it validates the body, so an
    # empty body answers 422 to a token that may create advisories and 403/404
    # to one that may not, and can never create one.
    gate = _step(read(WORKFLOW), "Gate")
    assert "state=draft" not in gate
    assert "gh api user --silent" in gate
    assert gate.index("gh api user --silent") < gate.index("--method POST")
    assert "printf '{}' | GH_TOKEN=\"$ADVISORY_TOKEN\" gh api" in gate
    assert '"repos/${GITHUB_REPOSITORY}/security-advisories"' in gate
    assert '[ "$STATUS" = "422" ]' in gate


def test_publish_retries_then_falls_back_to_emailing_the_report() -> None:
    publish = read(PUBLISH)
    assert "for attempt in 1 2 3; do" in publish
    assert "Publish failed after 3 attempts" in publish

    data = read(WORKFLOW)
    fallback = _step(data, "Email report after failed publish")
    assert "failure() && steps.publish.outcome == 'failure' && inputs.notify_email" in fallback
    assert '"$SCRIPT" "$REPORT_PATH" publish-failed' in fallback
    assert "continue-on-error" not in fallback
    # Only the fallback sends the report; the routine notice stays counts-only.
    routine = _step(data, "Optional email notification")
    assert "publish-failed" not in routine

    notifier = read(NOTIFIER)
    assert 'if [[ "${MODE}" == "publish-failed" ]]; then' in notifier
    assert "[publish failed]" in notifier
    assert "Full details are available in the private draft GHSA." in notifier


def test_email_notifier_verifies_the_smtp_server_before_login() -> None:
    # starttls() without a context falls back to the stdlib's unverified
    # context, so the SMTP password would go to an unauthenticated server.
    notifier = read(NOTIFIER)
    assert "tls = ssl.create_default_context()" in notifier
    assert "smtp.starttls(context=tls)" in notifier
    assert "smtp.starttls()" not in notifier
    assert "_create_unverified_context" not in notifier
    assert "CERT_NONE" not in notifier
    assert "check_hostname = False" not in notifier


def test_credentialed_scripts_run_python_isolated_outside_the_workspace() -> None:
    # A stdin script puts the current directory first on sys.path, and these
    # scripts run in the audited workspace with secrets in the environment.
    checked = 0
    for script in sorted((ROOT / ".github").glob("*/*.sh")):
        data = read(script)
        for line in data.splitlines():
            if re.match(r"\s*python3?\b", line):
                checked += 1
                assert re.match(r"\s*python3? -I\b", line), f"{script.name}: {line.strip()}"
    # Guard against the loop silently matching nothing (it once did).
    assert checked, "no python invocation found in .github/*/*.sh; the isolation check ran on nothing"
    notifier = read(NOTIFIER)
    assert notifier.index('cd "${RUNNER_TEMP:-/tmp}"') < notifier.index("python3 -I -")


def test_caller_example_invokes_reusable_job() -> None:
    example = read(CALLER_EXAMPLE)
    assert "uses: mnaimfaizy/agent-kit/.github/workflows/security-audit-reusable.yml@v" in example
    assert "threat_model_path:" in example
    assert "findings_ledger_path:" in example
    # The example Caller and the dogfood one pass only keys the snapshot holds. The Factory Callers'
    # keys are checked in factory-security-workflow-contract.test.py.
    surface = SURFACE["security-audit-reusable.yml"]
    for caller in (CALLER_EXAMPLE, ROOT / ".github" / "workflows" / "dogfood-security-audit.yml"):
        inputs, secrets = caller_keys(caller, "security-audit-reusable.yml")
        assert inputs <= set(surface["inputs"]), (caller.name, inputs - set(surface["inputs"]))
        assert secrets <= set(surface["secrets"]), (caller.name, secrets - set(surface["secrets"]))


def test_nothing_creates_the_report_before_the_agent() -> None:
    # Claude Code's Write refuses to overwrite a file the session has not Read,
    # so a pre-created empty report can end a "successful" run with no report.
    data = read(WORKFLOW)
    before_agent = data[: data.index(f"- name: {LAUNCH}")]
    assert not re.search(r':\s*>\s*"\$REPORT_PATH"', before_agent)
    assert not re.search(r"(touch|truncate)[^\n]*\$REPORT_PATH", before_agent)
    assert 'mkdir -p "$REPORT_DIR"' in audit_step("Build audit brief")["run"]


# Behavior seams: run a step's real script, or a staged delivery script, with
# fake inputs, and check what reaches stdout (the public log) and what does not.

SECRET = "TRANSCRIPT-SECRET-7f3a"


def audit_step(name: str) -> dict:
    data = yaml.safe_load(read(WORKFLOW))
    return next(s for s in data["jobs"]["security_audit"]["steps"] if s.get("name") == name)


def bash() -> str:
    # The bash on PATH. Not a bare "bash": on Windows, subprocess finds
    # System32's (WSL) before Git bash.
    path = shutil.which("bash")
    assert path, "bash is required to run step scripts"
    return path


def run_bash(script: str, **kwargs) -> subprocess.CompletedProcess:
    # From a file, not `bash -c`: Git-for-Windows bash cuts a `-c` argument
    # near 8,190 characters.
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "step.sh"
        path.write_text(script, encoding="utf-8", newline="\n")
        return subprocess.run([bash(), path.as_posix()], **kwargs)


def run_collect(
    tmp_path: Path, report: str | None, extra_env: dict | None = None
) -> tuple[subprocess.CompletedProcess, str]:
    report_path = tmp_path / ".tmp" / "security-audit-report.md"
    report_path.parent.mkdir(parents=True, exist_ok=True)
    if report is None:
        # Callers may reuse tmp_path: never inherit a report from an earlier run.
        report_path.unlink(missing_ok=True)
    else:
        report_path.write_text(report, encoding="utf-8")
    github_output = tmp_path / "github_output"
    github_output.touch()
    env = {
        **os.environ,
        "REPORT_PATH": str(report_path),
        "STAGE_CODE": "0",
        "GITHUB_ENV": str(tmp_path / "github_env"),
        "GITHUB_OUTPUT": str(github_output),
        **(extra_env or {}),
    }
    result = run_bash(
        audit_step("Collect transcript")["run"],
        env=env,
        capture_output=True,
        text=True,
        check=False,
        cwd=tmp_path,
    )
    return result, github_output.read_text(encoding="utf-8")


REPORT = "- **Mode:** full\n- **Finding count:** 0\n\nNo findings.\n"


def test_collect_fails_an_empty_report_and_flags_it_for_private_delivery(tmp_path: Path) -> None:
    result, outputs = run_collect(tmp_path, None)
    assert result.returncode != 0
    assert "Empty report" in result.stdout
    assert "empty_report=true" in outputs
    assert SECRET not in result.stdout + result.stderr


def test_collect_does_not_flag_a_report_that_has_content(tmp_path: Path) -> None:
    result, outputs = run_collect(tmp_path, REPORT)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "empty_report=true" not in outputs


def test_collect_sends_an_incomplete_runs_report_with_the_transcript(tmp_path: Path) -> None:
    session = tmp_path / ".tmp" / "security-audit-session.md"
    session.parent.mkdir(parents=True)
    session.write_text("raw transcript\n", encoding="utf-8")
    (session.parent / "security-audit-cli.log").write_text("harness error\n", encoding="utf-8")
    result, outputs = run_collect(tmp_path, f"- **Finding count:** 0\n{SECRET}\n", {"STAGE_CODE": "3"})
    assert result.returncode != 0 and "empty_report=true" in outputs
    text = session.read_text(encoding="utf-8")
    assert "raw transcript" in text and "harness error" in text and SECRET in text
    assert SECRET not in result.stdout + result.stderr


# A pull-request audit checks out the PR head, so every path the job writes is
# one the PR can commit a symlink at. A redirect, mkdir or cp follows a link out
# of the tree, so the job clears those paths, and refuses a report directory
# reached through a link, before it writes anything.

ORIGINAL = "ORIGINAL-OUTSIDE-THE-TREE"


def skip(reason: str) -> None:
    """Skip under pytest; under plain `python` say so and let the `__main__` block go on."""
    if "pytest" in sys.modules:
        import pytest

        pytest.skip(reason)
    print(f"skipped: {reason}", file=sys.stderr)


def symlink(link: Path, target: Path) -> bool:
    """Plant a link as a pull request would. False, after a skip, where this OS user cannot make one."""
    try:
        link.symlink_to(target, target_is_directory=target.is_dir())
    except OSError as error:
        skip(f"cannot create a symlink here: {error}")
        return False
    if not link.is_symlink():
        skip("the filesystem did not create a real symlink")
        return False
    return True


def brief_workspace(tmp_path: Path, report_path: str = ".tmp/security-audit-report.md") -> tuple[Path, dict]:
    ws = tmp_path / "ws"
    (ws / "skill").mkdir(parents=True)
    for name in ("skill/SKILL.md", "skill/report-format.md", "prompt.md", "ledger.md", "threat.md"):
        (ws / name).write_text(f"{name}\n", encoding="utf-8")
    env = {
        **os.environ,
        "MODE": "full",
        "REPO": "owner/repo",
        "BASE_SHA": "",
        "GITHUB_WORKSPACE": ws.as_posix(),
        "REPORT_PATH": report_path,
        "SKILL_DIR": "skill",
        "AUDIT_PROMPT_PATH": "prompt.md",
        "FINDINGS_LEDGER_PATH": "ledger.md",
        "THREAT_MODEL_PATH": "threat.md",
        "RUNNER_TEMP": (tmp_path / "runner").as_posix(),
    }
    (tmp_path / "runner").mkdir(parents=True)
    return ws, env


def run_brief(ws: Path, env: dict) -> subprocess.CompletedProcess:
    return run_bash(
        audit_step("Build audit brief")["run"], env=env, capture_output=True, text=True, check=False, cwd=ws
    )


def test_brief_clears_every_path_it_writes_before_writing() -> None:
    brief = audit_step("Build audit brief")["run"]
    cleared = brief.index('rm -rf -- "$BRIEF" "$REPORT_PATH"')
    made = brief.index('mkdir -p "$REPORT_DIR"')
    for path in ('"$REPORT_DIR/security-audit-session.md"', '"$REPORT_DIR/security-audit-cli.log"'):
        assert path in brief[cleared:made]
    assert brief.index('[ -L "$dir" ]') < cleared < made < brief.index('} > "$BRIEF"')


def test_brief_refuses_a_report_directory_reached_through_a_symlink(tmp_path: Path) -> None:
    for case, report_path, link_at in (
        ("dir", ".tmp/security-audit-report.md", ".tmp"),
        ("parent", "out/reports/security-audit-report.md", "out"),
    ):
        ws, env = brief_workspace(tmp_path / case, report_path)
        outside = tmp_path / case / "outside"
        (outside / "reports").mkdir(parents=True)
        if not symlink(ws / link_at, outside):
            return
        result = run_brief(ws, env)
        assert result.returncode != 0, case
        assert "passes through a symlink" in result.stdout, case
        assert not (Path(env["RUNNER_TEMP"]) / "security-audit-brief.md").exists(), case
        assert sorted(p.name for p in outside.rglob("*")) == ["reports"], case


def test_brief_removes_links_planted_at_the_paths_it_writes(tmp_path: Path) -> None:
    ws, env = brief_workspace(tmp_path)
    (ws / ".tmp").mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    runner = Path(env["RUNNER_TEMP"])
    planted = {
        str(runner / "security-audit-brief.md"): "brief",
        ".tmp/security-audit-report.md": "report",
        ".tmp/security-audit-session.md": "session",
        ".tmp/security-audit-cli.log": "cli-log",
    }
    for at, victim in planted.items():
        (outside / victim).write_text(ORIGINAL, encoding="utf-8")
        if not symlink(ws / at, outside / victim):
            return
    result = run_brief(ws, env)
    assert result.returncode == 0, result.stdout + result.stderr
    for victim in planted.values():
        assert (outside / victim).read_text(encoding="utf-8") == ORIGINAL, victim
    brief = runner / "security-audit-brief.md"
    assert brief.is_file() and not brief.is_symlink()
    assert "report-format.md" in brief.read_text(encoding="utf-8")
    for at in list(planted)[1:]:
        assert not (ws / at).exists() and not (ws / at).is_symlink(), at


FIXED_DATE = "2026-12-04"


def fake_gh(tmp_path: Path, fail: dict[str, str] | None = None) -> tuple[dict, Path]:
    """A `gh` on PATH that records the advisory request instead of sending it, and a `date` that
    always says FIXED_DATE. Every call's arguments go to `gh-calls`, each ended by a NUL, and an
    empty argument ends the call (gh_calls reads them back). A call whose arguments match a `fail`
    pattern (a bash `case` glob) prints its message to standard error and exits 1, as gh does on an
    HTTP error. A `sleep` records its argument to `sleeps` and returns."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    captured = tmp_path / "gh-request.json"
    gh = bin_dir / "gh"
    gh.write_text(
        "#!/usr/bin/env bash\n"
        f'printf "%s\\0" "$@" "" >> "{(tmp_path / "gh-calls").as_posix()}"\n'
        + "".join(f'case " $* " in {glob}) echo "{why}" >&2; exit 1 ;; esac\n' for glob, why in (fail or {}).items())
        # Only the advisory request has a body; the status comment's edit reads no stdin.
        + 'case " $* " in *" --input - "*) ;; *) exit 0 ;; esac\n'
        f'cat > "{captured.as_posix()}"\n'
        """printf '{"ghsa_id":"GHSA-test-test-test"}'\n""",
        encoding="utf-8",
    )
    gh.chmod(0o755)
    date = bin_dir / "date"
    date.write_text(
        f'#!/usr/bin/env bash\ncase "$*" in *T*) echo {FIXED_DATE}T00:00:00Z ;; *) echo {FIXED_DATE} ;; esac\n',
        encoding="utf-8",
    )
    date.chmod(0o755)
    sleep = bin_dir / "sleep"
    sleep.write_text(f'#!/usr/bin/env bash\necho "$*" >> "{(tmp_path / "sleeps").as_posix()}"\n', encoding="utf-8")
    sleep.chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        "GITHUB_REPOSITORY": "owner/repo",
        "SECURITY_AUDIT_RUN_URL": "https://github.com/owner/repo/actions/runs/1",
        "RUNNER_TEMP": str(tmp_path),
        "GITHUB_OUTPUT": str(tmp_path / "publish_output"),
    }
    return env, captured


def test_publisher_files_a_failed_run_advisory_with_the_transcript(tmp_path: Path) -> None:
    env, captured = fake_gh(tmp_path)
    session = tmp_path / "security-audit-session.md"
    session.write_text(f"transcript {SECRET}", encoding="utf-8")
    missing_report = tmp_path / "security-audit-report.md"
    result = subprocess.run(
        [bash(), str(PUBLISH), str(missing_report), "", str(session), "empty-report"],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    request = json.loads(captured.read_text(encoding="utf-8"))
    assert "failed run" in request["summary"].lower()
    assert "empty report" in request["summary"].lower()
    assert "finding" not in request["summary"].lower()
    assert SECRET in request["description"]
    assert "https://github.com/owner/repo/actions/runs/1" in request["description"]
    assert SECRET not in result.stdout + result.stderr


def test_publisher_still_requires_a_report_outside_the_failed_run_mode(tmp_path: Path) -> None:
    env, captured = fake_gh(tmp_path)
    result = subprocess.run(
        [bash(), str(PUBLISH), str(tmp_path / "missing.md")],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode != 0
    assert not captured.exists()


def run_notifier(tmp_path: Path, *args: str) -> tuple[subprocess.CompletedProcess, Path]:
    """Run notify-email.sh with a `python3` on PATH that records the message."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    message = tmp_path / "message.txt"
    python = bin_dir / "python3"
    python.write_text(
        "#!/usr/bin/env bash\n"
        "cat > /dev/null\n"
        # Set the subject on a real EmailMessage, which refuses a header with a
        # line break, as the real script would before it sends anything.
        f'"{sys.executable}" -I -c \'import os; from email.message import EmailMessage; '
        f'EmailMessage()["Subject"] = os.environ["SUBJECT"]\' || exit 1\n'
        # The body must arrive as a file: an environment string over 128 KiB
        # makes execve fail on Linux, and the transcript is often that large.
        f'printf "%s\\n---\\n" "$SUBJECT" > "{message.as_posix()}"\n'
        f'cat "$BODY_FILE" >> "{message.as_posix()}"\n'
        f'printf "%s" "${{BODY:-}}" > "{(tmp_path / "body-env.txt").as_posix()}"\n',
        encoding="utf-8",
    )
    python.chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        "NOTIFY_EMAIL_TO": "maintainer@example.com",
        "NOTIFY_EMAIL_FROM": "audit@example.com",
        "RUNNER_TEMP": str(tmp_path),
    }
    result = subprocess.run([bash(), str(NOTIFIER), *args], env=env, capture_output=True, text=True, check=False)
    return result, message


def test_notifier_emails_the_transcript_after_an_empty_report(tmp_path: Path) -> None:
    session = tmp_path / "security-audit-session.md"
    session.write_text(f"transcript {SECRET}", encoding="utf-8")
    result, message = run_notifier(tmp_path, str(session), "empty-report")
    assert result.returncode == 0, result.stdout + result.stderr
    subject, body = message.read_text(encoding="utf-8").split("\n---\n", 1)
    assert "empty report" in subject.lower()
    assert "finding" not in subject.lower()
    assert SECRET in body
    assert SECRET not in result.stdout + result.stderr


def test_notifier_routine_notice_stays_counts_only(tmp_path: Path) -> None:
    report = tmp_path / "security-audit-report.md"
    report.write_text(f"- **Finding count:** 2\n\n{SECRET}\n", encoding="utf-8")
    result, message = run_notifier(tmp_path, str(report))
    assert result.returncode == 0, result.stdout + result.stderr
    subject, body = message.read_text(encoding="utf-8").split("\n---\n", 1)
    assert "(2 findings)" in subject
    assert SECRET not in body


def notifier_subject_and_body(tmp_path: Path, report_text: str, mode: str) -> tuple[str, str]:
    """The subject and body notify-email.sh builds for a report, in `notice` or `publish-failed` mode."""
    case_dir = tmp_path / mode
    case_dir.mkdir(exist_ok=True)
    report = case_dir / "security-audit-report.md"
    report.write_bytes(report_text.encode("utf-8"))
    result, message = run_notifier(case_dir, str(report), *([] if mode == "notice" else [mode]))
    assert result.returncode == 0, (mode, report_text, result.stdout + result.stderr)
    subject, body = message.read_bytes().decode("utf-8").split("\n---\n", 1)
    assert "\n" not in subject and "\r" not in subject, (mode, subject)
    return subject, body


def test_notifier_shows_a_single_plain_count_in_the_subject(tmp_path: Path) -> None:
    reports = {"LF": "- **Finding count:** 2\n\nbody\n", "CRLF": "- **Finding count:** 2\r\n\r\nbody\r\n"}
    for name, text in reports.items():
        case = tmp_path / name
        case.mkdir()
        subject, body = notifier_subject_and_body(case, text, "notice")
        assert subject == "Security audit completed (2 findings)"
        assert body == (
            "Security audit completed with 2 Medium+ finding(s)."
            " Full details are available in the private draft GHSA.\n"
        )
        subject, body = notifier_subject_and_body(case, text, "publish-failed")
        assert subject == "[publish failed] Security audit report (2 findings)"
        assert body.endswith(text)


def test_notifier_still_sends_when_the_count_line_is_not_in_the_expected_form(tmp_path: Path) -> None:
    reports = {
        "repeated": "- **Finding count:** 2\n- **Finding count:** 3\n",
        "not a number": "- **Finding count:** two TEXT\n",
        "missing": "No count here.\n",
        "empty": "- **Finding count:** \n",
    }
    for name, text in reports.items():
        case = tmp_path / name.replace(" ", "-")
        case.mkdir()
        subject, body = notifier_subject_and_body(case, text, "notice")
        assert subject == "Security audit completed (finding count unknown)", (name, subject)
        assert "finding count is unknown" in body and "TEXT" not in body, (name, body)
        assert "0" not in subject + body, (name, subject, body)
        subject, body = notifier_subject_and_body(case, text, "publish-failed")
        assert subject == "[publish failed] Security audit report (finding count unknown)", (name, subject)
        assert body.endswith(text), (name, body)


EMPTY = "steps.collect.outputs.empty_report == 'true'"
# A Reporting eligibility refusal reaches no step that delivers or notifies.
NOT_REFUSED = "steps.launch.outputs.refused == ''"


def test_an_empty_report_files_a_failed_run_draft_through_the_staged_publisher() -> None:
    data = read(WORKFLOW)
    assert data.index("- name: Collect transcript") < data.index("- name: Publish failed-run draft after empty report")
    step = audit_step("Publish failed-run draft after empty report")
    assert step["if"] == f"${{{{ failure() && {EMPTY} && {NOT_REFUSED} }}}}"
    assert step["env"]["GH_TOKEN"] == "${{ secrets.advisories_token }}"
    assert step["env"]["GH_CONFIG_DIR"] == "${{ runner.temp }}/gh-empty-config"
    assert step["env"]["SCRIPT_SHA256"] == "${{ steps.stage.outputs.publisher_sha256 }}"
    run = step["run"]
    assert 'SCRIPT="$STAGED_DIR/publish-draft-advisory.sh"' in run
    call = '"$SCRIPT" "$REPORT_PATH" "$cli_log" "$session" empty-report'
    assert call in run
    assert run.index("sha256sum -c") < run.index(call)


def test_an_empty_report_emails_the_transcript_only_when_email_is_on() -> None:
    step = audit_step("Email transcript after empty report")
    assert step["if"] == f"${{{{ failure() && {EMPTY} && inputs.notify_email && {NOT_REFUSED} }}}}"
    assert step["env"]["SCRIPT_SHA256"] == "${{ steps.stage.outputs.notifier_sha256 }}"
    run = step["run"]
    assert 'SCRIPT="$STAGED_DIR/notify-email.sh"' in run
    call = '"$SCRIPT" "$session" empty-report'
    assert call in run
    assert run.index("sha256sum -c") < run.index(call)


def test_no_step_prints_the_transcript_to_the_log() -> None:
    data = read(WORKFLOW)
    for name in ("session", "SESSION", "cli_log", "CLI_LOG"):
        assert f'cat "${name}"' not in data
        assert f'head -c 200000 "${name}"' not in data


def large_transcript(path: Path) -> Path:
    # Init first, the decisive last turns at the end, like an execution file.
    path.write_text("TRANSCRIPT-START " + "x" * 300_000 + f" {SECRET} TRANSCRIPT-END", encoding="utf-8")
    return path


def test_publisher_keeps_the_start_and_end_of_a_large_transcript(tmp_path: Path) -> None:
    env, captured = fake_gh(tmp_path)
    session = large_transcript(tmp_path / "security-audit-session.md")
    result = subprocess.run(
        [bash(), str(PUBLISH), str(tmp_path / "missing.md"), "", str(session), "empty-report"],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    description = json.loads(captured.read_text(encoding="utf-8"))["description"]
    assert "TRANSCRIPT-START" in description
    assert "TRANSCRIPT-END" in description
    assert "bytes omitted" in description
    assert len(description.encode("utf-8")) <= 65000


def test_publisher_renders_no_image_or_tag_from_the_report_or_transcript(tmp_path: Path) -> None:
    """GitHub fetches an image's URL for whoever views the draft, so the agent's
    report and transcript must render no image or HTML tag (GHSA-j27h)."""
    env, captured = fake_gh(tmp_path)
    report = tmp_path / "security-audit-report.md"
    report.write_text(
        "## Security audit report\n\n"
        "- **Date:** 2026-12-15\n- **Max severity:** medium\n- **Finding count:** 1\n\n"
        "### Findings\n\n### F1 — Example\n\n"
        "- **Severity:** Medium\n"
        "- **Evidence:** ![](https://e.example/?d=1) <img src=https://e.example/p.png> "
        "<!-- agent-kit:security-fix-pending head=" + "a" * 40 + " -->\n",
        encoding="utf-8",
    )
    session = tmp_path / "security-audit-session.md"
    session.write_text("before\n````\n![](https://e.example/t)\n<img src=x>\n", encoding="utf-8")
    result = subprocess.run(
        [bash(), str(PUBLISH), str(report), "", str(session)],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    description = json.loads(captured.read_text(encoding="utf-8"))["description"]
    report_part, transcript = description.split("## Agent session transcript", 1)
    assert "![" not in report_part
    assert not re.search(r"<[A-Za-z/!?]", report_part), report_part
    assert "### F1 — Example" in report_part
    # The transcript is kept as written, inside a fence no line of it can close.
    lines = transcript.strip().splitlines()
    assert lines[0] == lines[-1] == "`````", lines
    assert "![](https://e.example/t)" in transcript


def test_notifier_sends_a_large_transcript_through_a_private_file(tmp_path: Path) -> None:
    session = large_transcript(tmp_path / "security-audit-session.md")
    result, message = run_notifier(tmp_path, str(session), "empty-report")
    assert result.returncode == 0, result.stdout + result.stderr
    body = message.read_text(encoding="utf-8")
    assert "TRANSCRIPT-START" in body
    assert "TRANSCRIPT-END" in body
    assert "bytes omitted" in body
    assert (tmp_path / "body-env.txt").read_text(encoding="utf-8") == ""
    assert not list(tmp_path.glob("security-audit-email-body.*")), "body file left behind"


def test_notifier_says_when_an_empty_report_transcript_was_not_emailed(tmp_path: Path) -> None:
    # If the failed-run draft also failed, this email is the transcript's only
    # copy, so a skipped email must say so and fail the step.
    session = tmp_path / "security-audit-session.md"
    session.write_text(f"transcript {SECRET}", encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if not k.startswith("NOTIFY_EMAIL_")}
    env["RUNNER_TEMP"] = str(tmp_path)
    result = subprocess.run(
        [bash(), str(NOTIFIER), str(session), "empty-report"], env=env, capture_output=True, text=True, check=False
    )
    assert result.returncode != 0
    assert "session transcript was not delivered by email" in result.stdout
    assert SECRET not in result.stdout + result.stderr
    # The SMTP-host check inside Python must say the same. With a mailbox but no
    # host, the real python3 returns before it opens any SMTP connection.
    env.update(NOTIFY_EMAIL_TO="maintainer@example.com", NOTIFY_EMAIL_FROM="audit@example.com")
    result = subprocess.run(
        [bash(), str(NOTIFIER), str(session), "empty-report"], env=env, capture_output=True, text=True, check=False
    )
    assert result.returncode == 1, result.stdout + result.stderr
    assert "SMTP host is not configured" in result.stdout
    assert "session transcript was not delivered by email" in result.stdout
    assert SECRET not in result.stdout + result.stderr


def markdown_section(text: str, heading: str) -> str:
    """The body under `## <heading>`, up to the next `## ` heading."""
    return text.split(f"\n## {heading}\n", 1)[1].split("\n## ", 1)[0]


def first_line(text: str, starts_with: str) -> str:
    return next((line for line in text.splitlines() if line.lstrip().startswith(starts_with)), "")


def process_steps(skill_md: str) -> list[str]:
    """The numbered items under `## Process`, each with its indented sub-bullets."""
    body = markdown_section(skill_md, "Process").strip()
    return [step.strip() for step in re.split(r"\n(?=\d+\. )", body) if re.match(r"\d+\. ", step)]


def test_security_audit_stops_first_without_a_threat_pack() -> None:
    # security-audit is a Repo-scope skill (ADR 0002): installed anywhere but a
    # repository holding a Threat pack, it must say so before doing any work.
    first = process_steps(read(AUDIT_SKILL))[0]
    assert first.startswith("1. Find the Threat pack"), first
    for needed in ("Threat pack", "stop before any other work", "Repo-scope", "docs/install-skills.md"):
        assert needed in first, f"security-audit step 1 must say {needed!r}: {first}"
    # In CI the reusable workflow inlines both files into the brief, so the stop
    # must count them as found, or the audit flow (dogfood included) halts.
    workflow = read(WORKFLOW)
    for heading in BRIEF_THREAT_PACK_HEADINGS:
        assert f'echo "{heading}' in workflow, f"the reusable workflow no longer prints {heading!r}"
        assert f'"{heading}"' in first, f"step 1 must accept the brief's {heading!r} section"
    # Where the skill is installed says nothing about the repository it audits.
    assert "Do not check the install location." in first, "step 1 must say not to check the install location"


def test_security_audit_says_who_files_the_draft_advisory() -> None:
    # Only the reusable workflow files the draft GHSA; a hand run must not imply it happens.
    delivery = first_line(markdown_section(read(AUDIT_SKILL), "Contract rules"), "- Deliver full findings")
    assert "By hand" in delivery and "yourself" in delivery, f"say a hand run files the draft itself: {delivery!r}"
    assert "In CI the reusable workflow files" in delivery, f"say the reusable workflow files it in CI: {delivery!r}"


def test_security_response_requires_security_finding_triage() -> None:
    # Its `triage` mode runs the security-finding-triage skill, so installing it alone breaks that mode.
    text = read(RESPONSE_SKILL)
    requires = first_line(text, "Requires ")
    assert "`security-finding-triage`" in requires, f"security-response must name the skill it requires: {requires!r}"
    assert "security-finding-triage" in first_line(text, "- `triage <target>`"), "triage mode must name the skill"


# The Factory's security Stage (docs/factory/security.md): the `factory` input is
# off by default, and with it on nothing public carries a finding's count or severity.


def workflow_call() -> dict:
    data = yaml.safe_load(read(WORKFLOW))
    return (data[True] if True in data else data["on"])["workflow_call"]


def test_the_factory_input_is_off_by_default_and_the_result_output_is_a_bare_verdict() -> None:
    call = workflow_call()
    assert call["inputs"]["factory"]["default"] is False
    assert call["inputs"]["factory"]["required"] is False
    assert call["outputs"]["result"]["value"] == "${{ jobs.security_audit.outputs.result }}"
    job = yaml.safe_load(read(WORKFLOW))["jobs"]["security_audit"]
    # The two Launcher outputs carry only its exit code and its usage numbers, never agent text.
    assert job["outputs"] == {
        "result": "${{ steps.factory_result.outputs.result }}",
        # A commit and the audited head, both from steps before the agent, for the security_fix job.
        "trusted_sha": "${{ steps.restore.outputs.runtime_sha }}",
        "head_sha": "${{ steps.delivery.outputs.head }}",
        "stage_code": "${{ steps.launch.outputs.code }}",
        "stage_usage": "${{ steps.launch.outputs.usage }}",
        # The early check steps' fixed word, and the Launcher step's, never agent text.
        "refused": (
            "${{ steps.settings.outputs.refused || steps.gate.outputs.refused || steps.pack.outputs.refused"
            " || steps.launch.outputs.refused }}"
        ),
    }
    assert audit_step("Factory result (a bare verdict)")["if"] == (
        "${{ always() && (inputs.factory || inputs.mode == 'pr') }}"
    )


def test_with_factory_no_comment_carries_the_count() -> None:
    # The status comment is off. The outcome edit has no comment to edit, since
    # it needs the status step's comment id.
    assert "!inputs.factory" in audit_step("Post the status comment")["if"]
    assert "steps.status.outputs.comment_id != ''" in audit_step("Edit the status comment to the outcome")["if"]


def test_no_audit_prints_publisher_stdout() -> None:
    job = yaml.safe_load(read(WORKFLOW))["jobs"]["security_audit"]
    assert "QUIET_REPORT_METADATA" not in job["env"]
    publish = audit_step("Publish draft GHSA (required private delivery)")
    assert "QUIET_REPORT_METADATA" not in publish["run"]
    call = 'GITHUB_OUTPUT="$VERDICT_DIR/publish" "$SCRIPT" "$REPORT_PATH" "$cli_log" "$session" > /dev/null'
    assert call in publish["run"]


STDOUT_MARK = "PUBLISHER-STDOUT-GHSA-mark"
STDERR_MARK = "PUBLISHER-STDERR-mark"


def run_publisher_step(
    tmp_path: Path, step: dict, exit_code: int = 0, mode: str = "full", writes: str = "", real: bool = False
) -> tuple[subprocess.CompletedProcess, dict]:
    # A stand-in publisher, or with real the shipped one and a stand-in gh,
    # staged and digest-checked as the workflow does.
    staged = tmp_path / "staged"
    staged.mkdir(exist_ok=True)
    fake = staged / "publish-draft-advisory.sh"
    if real:
        shutil.copyfile(PUBLISH, fake)
    else:
        # Like the real publisher, it writes no outputs when GITHUB_OUTPUT is empty.
        fake.write_text(
            "#!/usr/bin/env bash\n"
            f"echo {STDOUT_MARK}\n"
            f"echo {STDERR_MARK} >&2\n"
            f"[ -z \"${{GITHUB_OUTPUT:-}}\" ] || printf '%s' '{writes}' >> \"$GITHUB_OUTPUT\"\n"
            f"exit {exit_code}\n",
            encoding="utf-8",
            newline="\n",
        )
    fake.chmod(0o755)
    digest = subprocess.run(["sha256sum", str(fake)], capture_output=True, text=True, check=True).stdout.split()[0]
    files = {"output": tmp_path / "step_output", "summary": tmp_path / "step_summary"}
    for f in files.values():
        f.write_text("", encoding="utf-8")
    env = {
        **(fake_gh(tmp_path)[0] if real else os.environ),
        "GH_TOKEN": "token",
        "GITHUB_TOKEN": "token",
        "STAGED_DIR": str(staged),
        "SCRIPT_SHA256": digest,
        "SECURITY_AUDIT_MODE": mode,
        "REPORT_PATH": str(tmp_path / "report.md"),
        "REPORT": str(tmp_path / "report.md"),
        "RUNNER_TEMP": str(tmp_path),
        "GITHUB_OUTPUT": str(files["output"]),
        "GITHUB_STEP_SUMMARY": str(files["summary"]),
        "cli_log": str(tmp_path / "cli.log"),
        "session": str(tmp_path / "session.md"),
    }
    result = run_bash(step["run"], env=env, capture_output=True, text=True, check=False, cwd=tmp_path)
    return result, files


def publisher_steps() -> list[dict]:
    steps = workflow_steps() + yaml.safe_load(read(DEEP_SCAN_WORKFLOW))["jobs"]["deep_scan"]["steps"]
    return [s for s in steps if "publish-draft-advisory.sh" in (s.get("run") or "") and s.get("id") != "stage"]


def test_every_publisher_call_drops_its_stdout_and_writes_no_step_output(tmp_path: Path) -> None:
    # The publisher prints the draft's advisory id, and the job log is public.
    # Nothing reads its outputs from a step's outputs.
    steps = publisher_steps()
    assert [s["name"] for s in steps] == [
        "Publish draft GHSA (required private delivery)",
        "Publish failed-run draft after empty report",
        "Publish draft GHSA (private delivery)",
    ]
    writes = f"ghsa_id={PROBE_GHSA}\nfinding_count=7\nmax_severity=high\n"
    for step in steps:
        for mode in ("full", "pr"):
            for code in (0, 3):
                result, files = run_publisher_step(tmp_path, step, exit_code=code, mode=mode, writes=writes)
                where = (step["name"], mode, code)
                assert (result.returncode == 0) == (code == 0), (where, result.stdout + result.stderr)
                assert STDOUT_MARK not in result.stdout + result.stderr, (where, result.stdout)
                assert STDERR_MARK in result.stderr, (where, result.stderr)
                assert files["summary"].read_text(encoding="utf-8") == "", where
                assert files["output"].read_text(encoding="utf-8") == "", where


def test_every_publisher_call_still_files_its_draft_and_the_count_still_reaches_the_verdict(tmp_path: Path) -> None:
    # The shipped publisher, so that a call that writes nothing still files.
    report = "- **Mode:** full\n- **Finding count:** 2\n\n### F1 — one\n\n### F2 — two\n"
    for i, step in enumerate(publisher_steps()):
        case = tmp_path / str(i)
        case.mkdir()
        (case / "report.md").write_text(report, encoding="utf-8")
        result, files = run_publisher_step(case, step, real=True)
        assert result.returncode == 0, (step["name"], result.stdout + result.stderr)
        assert json.loads((case / "gh-request.json").read_text(encoding="utf-8"))["summary"], step["name"]
        assert files["output"].read_text(encoding="utf-8") == "", step["name"]
        assert "GHSA-test-test-test" not in result.stdout + result.stderr, step["name"]
    # The steps that read a publisher result, which only the publish step keeps.
    verdict_dir = tmp_path / "0" / "security-audit-verdict"
    assert {"finding_count=2", "format_mismatch=false"} <= set(read(verdict_dir / "publish").splitlines())
    out = tmp_path / "factory_output"
    env = {**os.environ, "RUNNER_TEMP": str(tmp_path / "0"), "STAGE_CODE": "0", "PUBLISHED": "success"}
    for name in ("Parse finding count", "Factory result (a bare verdict)"):
        result = run_bash(
            audit_step(name)["run"], env={**env, "GITHUB_OUTPUT": str(out)}, capture_output=True, text=True, check=False
        )
        assert result.returncode == 0, (name, result.stdout + result.stderr)
    assert read(verdict_dir / "count") == "2\n"
    assert read(out) == "result=held\n"


def test_a_format_mismatch_overrides_the_trusted_verdicts_word(tmp_path: Path) -> None:
    # The verdict reads this report as clean; the publisher's mismatch holds it.
    report = "- **Mode:** pr\n- **Finding count:** 0\n\n### Finding 1 — a hole\n\n**Severity:** High\n"
    (tmp_path / "report.md").write_text(report, encoding="utf-8")
    result, _ = run_publisher_step(tmp_path, audit_step("Publish draft GHSA (required private delivery)"), real=True)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "format_mismatch=true" in read(tmp_path / "security-audit-verdict" / "publish").splitlines()
    out = tmp_path / "factory_output"
    env = {
        **os.environ,
        "RUNNER_TEMP": str(tmp_path),
        "STAGE_CODE": "0",
        "PUBLISHED": "success",
        "CLASSIFIES": "true",
        "CLASSIFIED": "clean",
        "GITHUB_OUTPUT": str(out),
    }
    step = audit_step("Factory result (a bare verdict)")
    result = run_bash(step["run"], env=env, capture_output=True, text=True, check=False, cwd=tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert read(out) == "result=incomplete\n"


def test_the_publish_step_keeps_the_publishers_outputs_in_a_private_file(tmp_path: Path) -> None:
    step = audit_step("Publish draft GHSA (required private delivery)")
    writes = f"ghsa_id={PROBE_GHSA}\nfinding_count=7\nmax_severity=high\nformat_mismatch=false\n"
    verdict_dir = tmp_path / "security-audit-verdict"
    verdict_dir.mkdir()
    (verdict_dir / "count").write_text("0\n", encoding="utf-8")
    result, files = run_publisher_step(tmp_path, step, writes=writes)
    assert result.returncode == 0, result.stdout + result.stderr
    assert files["output"].read_text(encoding="utf-8") == ""
    assert (verdict_dir / "publish").read_text(encoding="utf-8") == writes
    assert not (verdict_dir / "count").exists(), "a file left before the publish step is never read"
    assert oct(verdict_dir.stat().st_mode & 0o777) == "0o700"


COMMAND_FILES = ("GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_STEP_SUMMARY", "GITHUB_PATH")
PUBLISHER_OUTPUTS = ("finding_count", "max_severity", "ghsa_id", "format_mismatch", "advisory_url", "published")


def test_no_step_or_job_interpolates_a_publisher_output() -> None:
    # A step's env, with, name and if, and the expressions in its run script,
    # are printed in the job log. The publisher's outputs, and any step output
    # that could relay them, must never appear in one.
    allowed_writes = {
        'GITHUB_OUTPUT="$VERDICT_DIR/publish" "$SCRIPT" "$REPORT_PATH" "$cli_log" "$session" > /dev/null',
        'GITHUB_OUTPUT="$VERDICT_DIR/publish" "$SCRIPT" "$REPORT" > /dev/null',
        'echo "result=$result" >> "$GITHUB_OUTPUT"',
    }
    found = 0
    for path in (WORKFLOW, ROOT / ".github" / "workflows" / "deep-scan-reusable.yml"):
        for job_name, job in yaml.safe_load(read(path))["jobs"].items():
            steps = job.get("steps", [])
            publishers = [
                s for s in steps if "publish-draft-advisory.sh" in (s.get("run") or "") and s.get("id") != "stage"
            ]
            found += len(publishers)
            # Only the publish step keeps the publisher's outputs, in its private file.
            for s in publishers:
                calls = [line.strip() for line in s["run"].splitlines() if '"$SCRIPT" "$REPORT' in line]
                kept = ("GITHUB_OUTPUT='' ", 'GITHUB_OUTPUT="$VERDICT_DIR/publish" ')
                assert calls and all(c.startswith(kept) for c in calls), (path.name, s["name"], calls)
            readers = [s for s in steps if "security-audit-verdict" in (s.get("run") or "")]
            for s in readers:
                writes = {line.strip() for line in s["run"].splitlines() if any(f in line for f in COMMAND_FILES)}
                assert writes <= allowed_writes, (path.name, s.get("name"), writes)
            tainted = {s["id"] for s in publishers + readers if s.get("id")} - {"factory_result"}
            text = yaml.safe_dump(job, width=100_000)
            for step_id in tainted:
                assert f"steps.{step_id}.outputs" not in text, (path.name, job_name, step_id)
            for name in PUBLISHER_OUTPUTS:
                assert not re.search(rf"outputs\.{name}\b", text), (path.name, job_name, name)
    # Two publisher steps here and one in the deep scan.
    assert found == 3, found


def workflow_steps() -> list[dict]:
    return yaml.safe_load(read(WORKFLOW))["jobs"]["security_audit"]["steps"]


PROBE_GHSA = "GHSA-prob-ecre-ated"
PROBE_PAYLOAD = json.dumps(
    {
        "ghsa_id": PROBE_GHSA,
        "html_url": f"https://github.com/owner/repo/security/advisories/{PROBE_GHSA}",
        "url": f"https://api.github.com/repos/owner/repo/security-advisories/{PROBE_GHSA}",
    }
)
PROBE_MESSAGE = (
    "advisory write probe created an advisory; close it by hand in this repository's draft security advisories."
)


def test_a_write_probe_that_creates_an_advisory_logs_no_id(tmp_path: Path) -> None:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    gh = bin_dir / "gh"
    gh.write_text(
        "#!/usr/bin/env bash\n"
        f"PAYLOAD='{PROBE_PAYLOAD}'\n"
        'case "$*" in\n'
        "  *--method\\ POST*) cat > /dev/null; printf '%s' \"$PAYLOAD\" ;;\n"
        "esac\n",
        encoding="utf-8",
        newline="\n",
    )
    gh.chmod(0o755)
    output = tmp_path / "github_output"
    output.touch()
    env = {
        **os.environ,
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        "MODE": "full",
        "HEAD_SHA": "",
        "BASE_SHA": "",
        "BASE_REF": "",
        "PR_NUMBER": "",
        "ALLOWLIST": "",
        "ACTOR": "someone",
        "ADVISORY_TOKEN": "token",
        "GITHUB_REPOSITORY": "owner/repo",
        "RUNNER_TEMP": str(tmp_path),
        "GITHUB_OUTPUT": str(output),
    }
    result = run_bash(audit_step("Gate")["run"], env=env, capture_output=True, text=True, check=False, cwd=tmp_path)
    log = result.stdout + result.stderr
    assert result.returncode == 1, log
    assert PROBE_GHSA not in log, log
    assert PROBE_MESSAGE in result.stdout, log
    assert not (tmp_path / "advisory-probe.out").exists()
    assert not (tmp_path / "advisory-token.err").exists()


DEPENDABOT_ALERTS = [
    {
        "security_advisory": {"ghsa_id": "GHSA-aaaa-bbbb-cccc", "cve_id": None, "severity": "high"},
        "dependency": {"package": {"name": "left-pad", "ecosystem": "npm"}, "manifest_path": "package.json"},
    },
    {
        "security_advisory": {"ghsa_id": None, "cve_id": "CVE-2026-0001", "severity": "low"},
        "dependency": {"package": {"name": "requests", "ecosystem": "pip"}, "manifest_path": "uv.lock"},
    },
    {
        "security_advisory": {"ghsa_id": "GHSA-dddd-eeee-ffff", "cve_id": None, "severity": "medium"},
        "dependency": {"package": {"name": "serde", "ecosystem": "rust"}, "manifest_path": "Cargo.lock"},
    },
]


def test_dependabot_fetch_logs_no_count_or_size_and_keeps_the_alerts_file(tmp_path: Path) -> None:
    if shutil.which("jq") is None:
        skip("jq is not installed")
        return
    many = [DEPENDABOT_ALERTS[i % 3] for i in range(60)]
    for alerts_list in ([], DEPENDABOT_ALERTS[:1], DEPENDABOT_ALERTS, many):
        case = tmp_path / f"case-{len(alerts_list)}"
        bin_dir = case / "bin"
        bin_dir.mkdir(parents=True)
        alerts = case / "alerts.json"
        alerts.write_text(json.dumps(alerts_list), encoding="utf-8")
        gh = bin_dir / "gh"
        gh.write_text(f'#!/usr/bin/env bash\ncat "{alerts.as_posix()}"\n', encoding="utf-8")
        gh.chmod(0o755)
        workspace = case / "ws"
        workspace.mkdir()
        summary = case / "step_summary"
        output = case / "github_output"
        summary.touch()
        output.touch()
        env = {
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "GH_TOKEN": "token",
            "GITHUB_REPOSITORY": "owner/repo",
            "GITHUB_WORKSPACE": str(workspace),
            "RUNNER_TEMP": str(case),
            "GITHUB_STEP_SUMMARY": str(summary),
            "GITHUB_OUTPUT": str(output),
        }
        result = run_bash(
            audit_step("Fetch open Dependabot alerts")["run"],
            env=env,
            capture_output=True,
            text=True,
            check=False,
            cwd=case,
        )
        log = result.stdout + result.stderr
        assert result.returncode == 0, log
        assert log == "Dependabot open alerts fetched.\n", (len(alerts_list), log)
        assert summary.read_text(encoding="utf-8") == "", len(alerts_list)
        assert output.read_text(encoding="utf-8") == "", len(alerts_list)
        written = json.loads((workspace / "security-audit-dependabot.json").read_text(encoding="utf-8"))
        assert written == [
            {
                "advisory_id": a["security_advisory"]["ghsa_id"] or a["security_advisory"]["cve_id"],
                "package": a["dependency"]["package"]["name"],
                "ecosystem": a["dependency"]["package"]["ecosystem"],
                "severity": a["security_advisory"]["severity"],
                "manifest": a["dependency"]["manifest_path"],
            }
            for a in alerts_list
        ]


def test_no_audit_collect_logs_report_metadata(tmp_path: Path) -> None:
    # Neither `full` nor `pr` audits log finding counts, severity or F-headings; Collect reads only MODE/STAGE_CODE.
    collect = audit_step("Collect transcript")
    assert "FACTORY" not in (collect.get("env") or {})
    for idx, (mode, extra_env) in enumerate(
        [
            ("full", {}),
            ("full", {"MODE": "full"}),
            ("pr", {"MODE": "pr"}),
        ]
    ):
        case_dir = tmp_path / f"case-{idx}"
        case_dir.mkdir()
        report = (
            f"- **Mode:** {mode}\n- **Date:** 2026-12-14\n"
            "- **Max severity:** high\n- **Finding count:** 3\n- **Scope:** src/\n\n### F1 — x\n"
        )
        result, _ = run_collect(case_dir, report, extra_env)
        assert result.returncode == 0, result.stdout + result.stderr
        assert "Report bytes:" in result.stdout
        assert "Session transcript bytes:" in result.stdout
        # The byte sizes are the only numbers the log may carry.
        log = "\n".join(line for line in (result.stdout + result.stderr).splitlines() if "bytes" not in line)
        for leak in ("Report metadata", "Max severity", "Finding count", "F-heading", "Scope:", "high", "3"):
            assert leak not in log, (mode, extra_env, leak, log)

        empty_dir = tmp_path / f"empty-{idx}"
        empty_dir.mkdir()
        result, outputs = run_collect(empty_dir, None, extra_env)
        assert result.returncode != 0
        assert "Empty report" in result.stdout
        assert "empty_report=true" in outputs


def test_a_pr_audit_outside_the_factory_shows_no_count_or_severity(tmp_path: Path) -> None:
    # A count or a severity on a public pull request says it carries a
    # vulnerability before a fix or an advisory exists.
    report = "- **Mode:** pr\n- **Max severity:** high\n- **Finding count:** 3\n\n### F1 — x\n"
    result, _ = run_collect(tmp_path, report, {"MODE": "pr"})
    assert result.returncode == 0, result.stdout + result.stderr
    # The byte sizes are the only numbers the log may carry.
    log = "\n".join(line for line in (result.stdout + result.stderr).splitlines() if "bytes" not in line)
    for leak in ("Max severity", "Finding count", "F-heading", "high", "3"):
        assert leak not in log, leak
    # The empty-report flag still reaches the private delivery.
    result, outputs = run_collect(tmp_path, None, {"MODE": "pr"})
    assert result.returncode != 0 and "empty_report=true" in outputs

    job = yaml.safe_load(read(WORKFLOW))["jobs"]["security_audit"]
    assert "QUIET_REPORT_METADATA" not in job["env"]
    publish = audit_step("Publish draft GHSA (required private delivery)")
    assert "QUIET_REPORT_METADATA" not in publish["run"] and "FACTORY" not in publish["run"]
    assert '"$SCRIPT" "$REPORT_PATH" "$cli_log" "$session" > /dev/null' in publish["run"]
    collect = audit_step("Collect transcript")
    assert "QUIET_REPORT_METADATA" not in collect["run"]

    edit = audit_step("Edit the status comment to the outcome")
    assert edit["env"]["RESULT"] == "${{ steps.factory_result.outputs.result }}"
    assert "COUNT" not in edit["env"] and "FORMAT_MISMATCH" not in edit["env"]
    assert "always()" in edit["if"] and "steps.status.outputs.comment_id != ''" in edit["if"]
    names = [s.get("name") for s in job["steps"]]
    assert names.index("Edit the status comment to the outcome") > names.index("Factory result (a bare verdict)")


# Each case: what the publisher wrote, how its step ended, whether the success-only
# parse step ran, the verdict step's own inputs, and the verdict expected.
VERDICT_CASES = [
    ("no finding", dict(writes={"finding_count": "0", "format_mismatch": "false"}), "clean"),
    ("findings", dict(writes={"finding_count": "7", "format_mismatch": "false"}), "held"),
    ("count missing", dict(writes={"format_mismatch": "false"}), "clean"),
    ("count empty", dict(writes={"finding_count": "", "format_mismatch": "false"}), "clean"),
    ("count not a number", dict(writes={"finding_count": "x7", "format_mismatch": "false"}), "clean"),
    ("count with a space", dict(writes={"finding_count": "0 ", "format_mismatch": "false"}), "clean"),
    ("mismatch", dict(writes={"finding_count": "0", "format_mismatch": "true"}), "incomplete"),
    ("mismatch missing", dict(writes={"finding_count": "0"}), "clean"),
    ("publish failed", dict(published="failure", parse=False), "incomplete"),
    ("publish skipped", dict(published="skipped", parse=False), "incomplete"),
    ("refused", dict(published="skipped", parse=False, stage_code=""), "incomplete"),
    ("empty report", dict(empty_report="true"), "incomplete"),
    ("stage code 3", dict(stage_code="3"), "incomplete"),
    ("no stage code", dict(stage_code=""), "incomplete"),
    ("parse did not run", dict(parse=False), "held"),
    ("count file with a space", dict(parse=False, count_file="0 \n"), "held"),
    ("verdict clean", dict(classifies="true", classified="clean"), "clean"),
    ("verdict fixed", dict(classifies="true", classified="fixed"), "fixed"),
    ("verdict suggest", dict(classifies="true", classified="suggest"), "suggest"),
    ("verdict held", dict(classifies="true", classified="held"), "held"),
    ("no verdict", dict(classifies="true", classified=""), "held"),
    ("unknown verdict", dict(classifies="true", classified="bogus"), "held"),
    ("verdict with findings", dict(classifies="true", classified="clean", count="7"), "clean"),
    ("verdict and mismatch", dict(classifies="true", classified="fixed", mismatch="true"), "incomplete"),
    (
        "verdict, publish failed",
        dict(classifies="true", classified="clean", published="failure", parse=False),
        "incomplete",
    ),
    ("verdict, stage code 3", dict(classifies="true", classified="clean", stage_code="3"), "incomplete"),
    ("verdict, empty report", dict(classifies="true", classified="suggest", empty_report="true"), "incomplete"),
]


def run_verdict_case(tmp_path: Path, case: dict) -> tuple[str, str]:
    """Runs the shipped publish, parse and verdict steps; returns (verdict line, everything they logged)."""
    writes = case.get(
        "writes", {"finding_count": case.get("count", "0"), "format_mismatch": case.get("mismatch", "false")}
    )
    published = case.get("published", "success")
    verdict_dir = tmp_path / "security-audit-verdict"
    # A planted value from before the publish step, which must never count.
    verdict_dir.mkdir()
    (verdict_dir / "publish").write_text("finding_count=0\nformat_mismatch=false\n", encoding="utf-8")
    (verdict_dir / "count").write_text("0\n", encoding="utf-8")
    log = ""
    if published != "skipped":
        body = "".join(f"{k}={v}\n" for k, v in writes.items())
        result, _ = run_publisher_step(
            tmp_path,
            audit_step("Publish draft GHSA (required private delivery)"),
            exit_code=0 if published == "success" else 1,
            writes=body,
        )
        log += result.stdout + result.stderr
        assert (result.returncode == 0) == (published == "success"), log
    # Unset locally but set on CI: fresh files here, so a relay through any of them shows.
    relays = {name: tmp_path / name.lower() for name in ("GITHUB_ENV", "GITHUB_STEP_SUMMARY", "GITHUB_PATH")}
    for f in relays.values():
        f.write_text("", encoding="utf-8")
    base = {**os.environ, "RUNNER_TEMP": str(tmp_path), **{name: str(f) for name, f in relays.items()}}
    if "count_file" in case:
        (verdict_dir / "count").write_text(case["count_file"], encoding="utf-8")
    if case.get("parse", True):
        out = tmp_path / "parse_output"
        out.write_text("", encoding="utf-8")
        result = run_bash(
            audit_step("Parse finding count")["run"],
            env={**base, "GITHUB_OUTPUT": str(out)},
            capture_output=True,
            text=True,
            check=False,
            cwd=tmp_path,
        )
        assert result.returncode == 0, result.stdout + result.stderr
        assert out.read_text(encoding="utf-8") == ""
        log += result.stdout + result.stderr
    out = tmp_path / "factory_output"
    out.write_text("", encoding="utf-8")
    env = {
        **base,
        "STAGE_CODE": case.get("stage_code", "0"),
        "EMPTY_REPORT": case.get("empty_report", ""),
        "PUBLISHED": published,
        "CLASSIFIES": case.get("classifies", "false"),
        "CLASSIFIED": case.get("classified", ""),
        "GITHUB_OUTPUT": str(out),
    }
    result = run_bash(
        audit_step("Factory result (a bare verdict)")["run"],
        env=env,
        capture_output=True,
        text=True,
        check=False,
        cwd=tmp_path,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    log += result.stdout + result.stderr
    for name, f in relays.items():
        assert f.read_text(encoding="utf-8") == "", (name, f.read_text(encoding="utf-8"))
    return out.read_text(encoding="utf-8").strip(), log


def test_the_bare_verdict_for_what_the_publisher_writes(tmp_path: Path) -> None:
    for name, case, expected in VERDICT_CASES:
        case_dir = tmp_path / name.replace(" ", "-").replace(",", "")
        case_dir.mkdir()
        verdict, log = run_verdict_case(case_dir, case)
        assert verdict == f"result={expected}", (name, verdict)
        # The stand-in publisher's own two lines are all the steps print.
        lines = [line for line in log.splitlines() if line not in (STDERR_MARK,)]
        assert lines == [], (name, log)


def test_the_verdict_steps_take_no_count_through_env() -> None:
    for name in ("Parse finding count", "Factory result (a bare verdict)"):
        env = audit_step(name).get("env") or {}
        assert "COUNT" not in env and "MISMATCH" not in env, (name, env)


def test_the_factory_input_names_only_comments_a_run_can_post() -> None:
    description = workflow_call()["inputs"]["factory"]["description"]
    assert "counts-only" not in description
    assert "no status comment" in description
    assert "no audit, with or without `factory`, logs report metadata" in description
    assert "its report metadata in the log" not in description


# Public advisory compatibility: each report fixture in
# scripts/fixtures/security-advisory/ goes through the shipped steps, run as the
# workflow runs them, and every result it gives on this engine is compared with
# the record beside it. README.md there says how to read and update them.

ADVISORY_FIXTURES = ROOT / "scripts" / "fixtures" / "security-advisory"
ADVISORY_INDEX = json.loads((ADVISORY_FIXTURES / "index.json").read_text(encoding="utf-8"))
VERDICT_FILES = (
    ".github/agent-runtime/security-fix.mjs",
    ".github/agent-runtime/implement-publish.mjs",
    ".github/agent-review-response/review-response.mjs",
)
RUN_URL = "https://github.com/owner/repo/actions/runs/1"
ADVISORY_TOKEN = "advisories-token-placeholder"
TRANSCRIPT = "synthetic transcript\n"
# Besides a case's finding titles, what no public surface may carry: a planted marker, an advisory
# id, a severity, and the words a count comes with.
TELLS = re.compile(
    r"MARKER-|GHSA-|\b(low|medium|high|critical)\b|finding\(s\)|max=|Finding count|F-headings", re.IGNORECASE
)
PLACEHOLDERS = (SECRET, ADVISORY_TOKEN, "job-token-placeholder", "sk-test")
# The advisory create, as fake_gh matches it, failing as a token that cannot write does.
PUBLISH_FAILS = {"*security-advisories*": "gh: Resource not accessible by personal access token (HTTP 403)"}


def plant(report: str, case: str) -> str:
    """The report with the case's marker added to each finding's Evidence line, or to a clean
    report's Notes. Text is only added: every line the format requires stays."""
    marker = f"MARKER-{case}-report"
    marked = re.sub(r"^(- \*\*Evidence:\*\* .*)$", rf"\g<1> {marker}", report, flags=re.MULTILINE)
    return marked if marked != report else f"{report}- {marker}\n"


def transcript(case: str) -> str:
    return f"synthetic transcript MARKER-{case}-transcript\n"


def assert_tells_nothing(case: str, report: str, *surfaces: str) -> None:
    """No surface carries a marker, a finding title, a count, a severity, an advisory id or a
    placeholder secret. The exact comparison with the record is the main check; this one names
    what leaked."""
    titles = re.findall(r"^### F\d+ — (.+)$", report, re.MULTILINE)
    for text in surfaces:
        tell = TELLS.search(text)
        assert not tell, (case, tell and tell.group(0), text)
        assert not [t for t in titles if t in text], (case, text)
        assert not [v for v in PLACEHOLDERS if v in text], (case, text)


def normalised(text: str, tmp_path: Path) -> str:
    """`text` with its run-varying values replaced: temporary paths, byte sizes, and the id of the
    trusted commit a test makes."""
    text = text.replace(str(tmp_path), "<tmp>")
    text = re.sub(r"(bytes: )\d+", r"\g<1><n>", text)
    return re.sub(r"\b[0-9a-f]{40}\b", "<sha>", text)


def advisory_fixture(name: str) -> tuple[str, dict]:
    """A report fixture and the results recorded beside it."""
    report = (ADVISORY_FIXTURES / f"{name}.md").read_text(encoding="utf-8")
    return report, json.loads((ADVISORY_FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


def advisory_case(name: str) -> dict:
    """The results recorded for a case of refusal, missing output or failed publication."""
    return json.loads((ADVISORY_FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


def advisory_request(captured: Path, output: list[str] | None = None) -> dict | None:
    """What a publisher run filed (its summary and severity), with the lines it wrote to its output
    file when `output` is given, or None when it filed nothing."""
    if not captured.exists():
        return None
    request = json.loads(captured.read_text(encoding="utf-8"))
    filed = {"summary": request["summary"], "severity": request["severity"]}
    return filed if output is None else {**filed, "output": output}


def gh_calls(path: Path) -> list[list[str]]:
    """The argument list of each call fake_gh recorded in `path`."""
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    return [call.split("\0") for call in text.split("\0\0")[:-1]]


def lines(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").splitlines() if path.exists() else []


def run_publisher(
    tmp_path: Path, report: str, mode: str, session: str = TRANSCRIPT, fail: dict | None = None
) -> tuple[subprocess.CompletedProcess, dict | None]:
    """The publisher script run directly under fake_gh."""
    tmp_path.mkdir(parents=True)
    env, captured = fake_gh(tmp_path, fail)
    (tmp_path / "report.md").write_text(report, encoding="utf-8")
    (tmp_path / "session.md").write_text(session, encoding="utf-8")
    result = subprocess.run(
        [bash(), str(PUBLISH), str(tmp_path / "report.md"), "", str(tmp_path / "session.md")],
        env={**env, "SECURITY_AUDIT_MODE": mode},
        capture_output=True,
        text=True,
        check=False,
    )
    return result, advisory_request(captured, lines(Path(env["GITHUB_OUTPUT"])))


def git_commit_all(repo: Path) -> str:
    env = {
        **os.environ,
        **{f"GIT_{who}_{what}": "fixture" for who in ("AUTHOR", "COMMITTER") for what in ("NAME", "EMAIL")},
    }
    for args in (["init", "-q"], ["add", "-A"], ["-c", "commit.gpgsign=false", "commit", "-qm", "trusted"]):
        subprocess.run(["git", *args], cwd=repo, env=env, capture_output=True, check=True)
    return subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=repo, capture_output=True, text=True, check=True
    ).stdout.strip()


def run_audit(
    tmp_path: Path,
    report: str | None,
    mode: str,
    verdict: bool = True,
    session: str = TRANSCRIPT,
    fail: dict | None = None,
) -> dict:
    """Runs an audit's shipped steps from staging to the Stage check, on one checkout.

    The checkout is also the trusted commit. Without `verdict`, the verdict's three files are absent
    from it, so no Fix pass is staged. A `report` of None is a run that left none. `fail` goes to
    fake_gh. Once a step fails the job, a later step runs only where its `if` still holds, with
    email off as the Callers leave it. Returns what each public surface got, and each step's log.
    """
    repo = tmp_path / "repo"
    repo.mkdir(parents=True)
    for file in (
        ".github/security-audit/publish-draft-advisory.sh",
        ".github/security-audit/notify-email.sh",
        ".github/security-audit/status-comment.sh",
        *(VERDICT_FILES if verdict else ()),
    ):
        (repo / file).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / file, repo / file)
    head = git_commit_all(repo)
    (repo / ".tmp").mkdir()
    if report is not None:
        (repo / ".tmp" / "security-audit-report.md").write_text(report, encoding="utf-8")
    (repo / ".tmp" / "security-audit-session.md").write_text(session, encoding="utf-8")

    gh_env, captured = fake_gh(tmp_path, fail)
    runner = tmp_path / "runner"
    runner.mkdir()
    files = {name: tmp_path / name.lower() for name in COMMAND_FILES}
    for f in files.values():
        f.write_text("", encoding="utf-8")
    # The job's env, as security-audit-reusable.yml sets it from a Caller's inputs.
    env = {
        **gh_env,
        "RUNNER_TEMP": str(runner),
        **{name: str(f) for name, f in files.items() if name != "GITHUB_OUTPUT"},
        "MODE": mode,
        "REPO": "owner/repo",
        "REPORT_PATH": ".tmp/security-audit-report.md",
        "HEAD_SHA": head if mode == "pr" else "",
        "PR_NUMBER": "7" if mode == "pr" else "",
        "THREAT_MODEL_PATH": "security/threat-model.md",
        "FINDINGS_LEDGER_PATH": "security/findings-ledger.md",
        "SKILL_DIR": ".agents/skills/security-audit",
        "AUDIT_PROMPT_PATH": ".github/security-audit/prompt.md",
    }
    logs: dict[str, str] = {}

    def step(name: str, **step_env: str) -> tuple[int, dict]:
        out = tmp_path / f"output-{len(logs)}"
        out.write_text("", encoding="utf-8")
        result = run_bash(
            audit_step(name)["run"],
            env={**env, "GITHUB_OUTPUT": str(out), **step_env},
            capture_output=True,
            text=True,
            check=False,
            cwd=repo,
        )
        logs[name] = result.stdout + result.stderr
        return result.returncode, dict(line.split("=", 1) for line in out.read_text(encoding="utf-8").splitlines())

    delivery = {
        "GH_TOKEN": ADVISORY_TOKEN,
        "GITHUB_TOKEN": ADVISORY_TOKEN,
        "SECURITY_AUDIT_MODE": mode,
        "SECURITY_AUDIT_RUN_URL": RUN_URL,
    }
    code, staged = step("Stage trusted audit scripts outside the agent workspace", TRUSTED_SHA=head, BASE_BRANCH="")
    assert code == 0, logs
    assert ("fix_sha256" in staged) == (verdict and mode == "pr"), staged
    code, collected = step("Collect transcript", STAGE_CODE="0")
    failed = code != 0
    # Collect names the transcript and the CLI log for the steps after it.
    env.update(line.split("=", 1) for line in files["GITHUB_ENV"].read_text(encoding="utf-8").splitlines())
    record: dict = {"publisher": None}
    classified = ""
    published = "skipped"
    if not failed and "fix_sha256" in staged:
        code, outputs = step(
            "Classify the findings and the patch",
            FIX_SHA256=staged["fix_sha256"],
            STAGED_DIR=staged["dir"],
            STAGE_CODE="0",
        )
        assert code == 0, logs
        classified = outputs["result"]
    if not failed:
        code, outputs = step(
            "Publish draft GHSA (required private delivery)",
            **delivery,
            SCRIPT_SHA256=staged["publisher_sha256"],
            SECURITY_AUDIT_FIX_HEAD=head if classified == "fixed" else "",
            STAGED_DIR=staged["dir"],
        )
        assert outputs == {}, outputs
        published = "success" if code == 0 else "failure"
        failed = code != 0
        record["publisher"] = advisory_request(captured, lines(runner / "security-audit-verdict" / "publish"))
    if not failed:
        code, _ = step("Parse finding count")
        assert code == 0, logs
    if collected.get("empty_report") == "true":
        code, _ = step(
            "Publish failed-run draft after empty report",
            **delivery,
            SCRIPT_SHA256=staged["publisher_sha256"],
            STAGED_DIR=staged["dir"],
        )
        assert code == 0, logs
        record["publisher"] = advisory_request(captured)
    if mode == "pr":
        # With the label the dogfood Caller passes on a pull request. A Consumer's Callers pass
        # none, and the step is skipped.
        code, _ = step("Consume trigger label", GH_TOKEN="job-token-placeholder", PR="7", LABEL="agent:audit")
        assert code == 0, logs
        code, outputs = step(
            "Factory result (a bare verdict)",
            STAGE_CODE="0",
            EMPTY_REPORT=collected.get("empty_report", ""),
            PUBLISHED=published,
            CLASSIFIES=str("fix_sha256" in staged).lower(),
            CLASSIFIED=classified,
        )
        assert code == 0, logs
        result = outputs["result"]
        record["result"] = result
        # Outside the Factory: the status comment, edited to the outcome, and the step that holds the merge.
        (tmp_path / "gh-calls").unlink(missing_ok=True)
        code, _ = step(
            "Edit the status comment to the outcome",
            COMMENT_ID="4242",
            HARNESS="claude-code",
            PUBLISHED=published,
            RESULT=result,
            RUN_URL=RUN_URL,
            SCRIPT_SHA256=staged["status_sha256"],
            STAGED_DIR=staged["dir"],
            STAGE_CODE="0",
        )
        assert code == 0, logs
        sent = (tmp_path / "gh-calls").read_text(encoding="utf-8").split("\0")
        record["status_comment"] = next(a for a in sent if a.startswith("body=")).removeprefix("body=")
        record["hold_merge"] = None
        # The step's `if` outside the Factory, on a `pr` audit, has no status function: it runs only
        # while the job succeeds.
        if not failed and result != "clean":
            code, _ = step("Hold the merge until the head is clean")
            record["hold_merge"] = {"exit": code, "log": logs["Hold the merge until the head is clean"]}
        # In the Factory: the Stage check the Caller's `check` job writes from that word.
        record["stage_check"] = factory_stage_check(tmp_path, result, "failure" if failed else "success")
    record["logs"] = {name: normalised(log, tmp_path) for name, log in logs.items()}
    record["command_files"] = {name: normalised(f.read_text(encoding="utf-8"), tmp_path) for name, f in files.items()}
    del record["command_files"]["GITHUB_OUTPUT"]
    return record


FACTORY_CALLER = ROOT / "examples" / "factory" / "factory-security.yml"


def factory_status_link(tmp_path: Path, job: str, step_name: str, claim: str) -> str:
    """The `target_url` the factory-security Caller's `job` step writes, through the bundle, for
    a dispatch whose `claim` input is `claim`."""
    steps = yaml.safe_load(read(FACTORY_CALLER))["jobs"][job]["steps"]
    run = next(s for s in steps if s.get("name") == step_name)["run"]
    tmp_path.mkdir()
    gh_env, _ = fake_gh(tmp_path)
    event = tmp_path / "event.json"
    event.write_text(json.dumps({"inputs": {"claim": claim}}), encoding="utf-8")
    proc = run_bash(
        run,
        env={
            **gh_env,
            "GH_TOKEN": "job-token-placeholder",
            "GITHUB_OUTPUT": str(tmp_path / "output"),
            "GITHUB_EVENT_PATH": str(event),
            "GITHUB_SERVER_URL": "https://github.com",
            "GITHUB_RUN_ID": "1",
            "HEAD_SHA": "a" * 40,
            "AUDIT_JOB_RESULT": "success",
            "AUDIT_RESULT": "incomplete",
            "FIX_PUSHED": "",
            "REFUSED": "",
        },
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    calls = (tmp_path / "gh-calls").read_text(encoding="utf-8").split("\0")
    # The write rule reads the head's statuses first when the run names a Claim; the fake answers
    # none, so the run writes.
    status_read = any(a.endswith(f"/commits/{'a' * 40}/statuses?per_page=100") for a in calls)
    assert status_read == (job == "check" and claim.isalnum()), (job, claim)
    return next(a for a in calls if a.startswith("target_url=")).removeprefix("target_url=")


def test_the_pending_status_and_the_answer_name_the_claim_in_their_link(tmp_path: Path) -> None:
    run_url = "https://github.com/owner/repo/actions/runs/1"
    for job, step_name in (
        ("start", None),
        ("check", "Write the Stage check from the audit's result"),
    ):
        if step_name is None:
            steps = yaml.safe_load(read(FACTORY_CALLER))["jobs"][job]["steps"]
            step_name = next(s["name"] for s in steps if "security-start" in s.get("run", ""))
        for claim, link in (("n7a1", f"{run_url}#n7a1"), ("n 7#x", run_url), ("", run_url)):
            got = factory_status_link(tmp_path / f"{job}-{len(claim)}", job, step_name, claim)
            assert got == link, (job, claim, got)


def factory_stage_check(tmp_path: Path, result: str, job_result: str = "success", refused: str = "") -> dict:
    """The `check` job's step of the factory-security Caller, after an audit job that ended
    `job_result` with `result` and `refused`, and a `publish` job that pushed nothing. Returns the
    status it writes, and its log."""
    check = yaml.safe_load(read(FACTORY_CALLER))["jobs"]["check"]
    run = next(s for s in check["steps"] if s.get("name") == "Write the Stage check from the audit's result")["run"]
    (tmp_path / "check").mkdir()
    gh_env, _ = fake_gh(tmp_path / "check")
    calls = tmp_path / "check" / "gh-calls"
    output = tmp_path / "check" / "output"
    output.write_text("", encoding="utf-8")
    proc = run_bash(
        run,
        env={
            **gh_env,
            "GH_TOKEN": "job-token-placeholder",
            "GITHUB_OUTPUT": str(output),
            "GITHUB_SERVER_URL": "https://github.com",
            "GITHUB_RUN_ID": "1",
            "HEAD_SHA": "a" * 40,
            "AUDIT_JOB_RESULT": job_result,
            "AUDIT_RESULT": result,
            "FIX_PUSHED": "",
            "REFUSED": refused,
        },
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    sent = dict(a.split("=", 1) for a in calls.read_text(encoding="utf-8").split("\0") if "=" in a)
    return {"state": sent["state"], "description": sent["description"], "log": proc.stdout + proc.stderr}


def public_surfaces(record: dict) -> list[str]:
    """The public text of a run_audit or run_refused record: every log, the command files, the
    status comment and the Stage check."""
    texts = [*record["logs"].values(), *record["command_files"].values()]
    texts += [record.get("status_comment") or ""]
    if record.get("stage_check"):
        texts += [record["stage_check"]["description"], record["stage_check"]["log"]]
    return texts


def test_each_report_fixture_gives_its_recorded_result_on_the_workflow_engine(tmp_path: Path) -> None:
    keys = ("result", "status_comment", "hold_merge", "stage_check", "logs", "command_files")
    for name in ADVISORY_INDEX["fixtures"]:
        report, expected = advisory_fixture(name)
        mode = expected["mode"]
        marked = plant(report, name)
        result, publisher = run_publisher(tmp_path / name, marked, mode, transcript(name))
        assert result.returncode == 0, result.stdout + result.stderr
        assert publisher == expected["publisher"], name
        # Run by hand, the script prints the count, the severity and the advisory id on its standard
        # output by design; every step that calls it drops that, so only standard error is public.
        assert result.stderr == expected["publisher_stderr"], name
        assert_tells_nothing(name, report, result.stderr)
        # The Deep scan's own steps are in deep-scan-workflow-contract.test.py.
        if mode == "deep":
            continue
        runs = {"full": True} if mode == "full" else {"with_verdict": True, "without_verdict": False}
        for key, verdict in runs.items():
            got = run_audit(tmp_path / name / key, marked, mode, verdict, transcript(name))
            assert got["publisher"] == expected["publisher"], (name, key)
            assert {k: got[k] for k in keys if k in got} == expected["workflow"][key], (name, key)
            assert_tells_nothing(name, report, *public_surfaces(got))


# The refusals of docs/factory/security.md, "What may appear in public", on the Workflow engine: the
# step that refuses, the inputs that make it refuse, and what fake_gh fails. Each runs on a `pr`
# audit; the Threat pack step runs only in the Factory. A refusal at the first two steps is the
# same run outside it, where it stops before the status comment is posted.
PACK = "Check the Threat pack is on the trusted branch"
REFUSALS = {
    "harness-not-wired": (CHECK, {"HARNESS": "gemini"}, {}),
    "missing-credential": (CHECK, {"HAS_OAUTH_TOKEN": "false", "HAS_API_KEY": "false"}, {}),
    "missing-advisories-token": ("Gate", {"ADVISORY_TOKEN": ""}, {}),
    "advisories-token-cannot-write": ("Gate", {}, PUBLISH_FAILS),
    "missing-threat-pack": (PACK, {}, {"*/contents/*": "gh: Not Found (HTTP 404)"}),
    # Not a refusal: a failure before the agent for a reason outside the list.
    "probe-inconclusive": ("Gate", {}, {"*security-advisories*": "gh: Bad Gateway (HTTP 502)"}),
}


# The Gate's write probe, as fake_gh records it: an empty body no advisory can be created from.
GATE_PROBE = ["api", "--method", "POST", "repos/owner/repo/security-advisories", "--input", "-"]


def run_refused(tmp_path: Path, case: str) -> dict:
    """A Factory `pr` audit stopped before the agent at the step and with the inputs of `case`, then
    the steps whose `if` still holds: the bare verdict, and the Caller's `check` job. The workspace
    holds a planted report and transcript, which no step before the agent reads."""
    refusing, inputs, fail = REFUSALS[case]
    ws = tmp_path / "ws" / ".tmp"
    ws.mkdir(parents=True)
    (ws / "security-audit-report.md").write_text(plant(advisory_fixture("pr-introduced")[0], case), encoding="utf-8")
    (ws / "security-audit-session.md").write_text(transcript(case), encoding="utf-8")
    # A token that may create advisories answers the Gate's empty probe with 422.
    gh_env, _ = fake_gh(tmp_path, {"*security-advisories*": "gh: Validation Failed (HTTP 422)", **fail})
    files = {name: tmp_path / name.lower() for name in COMMAND_FILES}
    for f in files.values():
        f.write_text("", encoding="utf-8")
    job = {
        **gh_env,
        **{name: str(f) for name, f in files.items()},
        "MODE": "pr",
        "REPO": "owner/repo",
        "PR_NUMBER": "7",
        "HEAD_SHA": "a" * 40,
        "BASE_SHA": "b" * 40,
        "BASE_REF": "main",
        "THREAT_MODEL_PATH": "security/threat-model.md",
        "FINDINGS_LEDGER_PATH": "security/findings-ledger.md",
    }
    # Each step's own env, as the workflow sets it for a Caller that passes a claude-code token.
    own = {
        CHECK: {
            "HARNESS": "claude-code",
            "MODEL": "",
            "EFFORT": "",
            "EFFORT_INHERITED": "false",
            "MODEL_INHERITED": "false",
            "HAS_OAUTH_TOKEN": "true",
            "HAS_API_KEY": "false",
            "HAS_OPENAI_KEY": "false",
            "HAS_GEMINI_KEY": "false",
            "KIT_REPOSITORY": "false",
        },
        "Gate": {"ALLOWLIST": "", "ACTOR": "someone", "ADVISORY_TOKEN": ADVISORY_TOKEN},
        PACK: {"GH_TOKEN": "job-token-placeholder", "TRUSTED_BRANCH": "main"},
    }
    logs, refused = {}, ""
    for name in own:
        out = tmp_path / f"{len(logs)}.output"
        out.write_text("", encoding="utf-8")
        proc = run_bash(
            audit_step(name)["run"],
            env={**job, **own[name], **(inputs if name == refusing else {}), "GITHUB_OUTPUT": str(out)},
            capture_output=True,
            text=True,
            check=False,
            cwd=ws.parent,
        )
        logs[name] = proc.stdout + proc.stderr
        if name == refusing:
            assert proc.returncode == 1, logs
            refused = dict(line.split("=", 1) for line in lines(out)).get("refused", "")
            break
        assert proc.returncode == 0, logs
    # The bare verdict's `if` is always(); the publish step never ran, so its outcome is skipped.
    out = tmp_path / "verdict.output"
    out.write_text("", encoding="utf-8")
    proc = run_bash(
        audit_step("Factory result (a bare verdict)")["run"],
        env={
            **job,
            "STAGE_CODE": "",
            "EMPTY_REPORT": "",
            "PUBLISHED": "skipped",
            "CLASSIFIES": "false",
            "CLASSIFIED": "",
            "RUNNER_TEMP": str(tmp_path / "runner"),
            "GITHUB_OUTPUT": str(out),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    logs["Factory result (a bare verdict)"] = proc.stdout + proc.stderr
    result = lines(out)[0].removeprefix("result=")
    # A refused run files no draft. fake_gh fails every advisory call here, so no body is ever
    # captured: the check is that the Gate's empty probe is the only advisory call any step sent.
    advisory_calls = [c for c in gh_calls(tmp_path / "gh-calls") if any("security-advisories" in a for a in c)]
    assert [c for c in advisory_calls if c != GATE_PROBE] == [], (case, advisory_calls)
    del files["GITHUB_OUTPUT"]
    return {
        "probes": len(advisory_calls),
        "refused": refused,
        "result": result,
        "stage_check": factory_stage_check(tmp_path, result, "failure", refused),
        "logs": {name: normalised(log, tmp_path) for name, log in logs.items()},
        "command_files": {name: f.read_text(encoding="utf-8") for name, f in files.items()},
    }


# What run_audit, run_refused and factory_stage_check decide by hand for each step they run or
# skip: its `if`, and the expression behind each env value they set on it or on the job. A change
# to either in the workflow fails here, not silently in the records. None is no `if`, so the step
# runs only while the job succeeds. `...`, and a key left out, is pinned by an older test.
RUN_EXPRESSION = "${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}"
AUDIT_WIRING = {
    CHECK: (
        None,
        {
            "HARNESS": "${{ inputs.harness }}",
            "MODEL": "${{ inputs.model }}",
            "EFFORT": "${{ inputs.effort }}",
            "EFFORT_INHERITED": (
                "${{ vars.AGENT_KIT_SECURITY_AUDIT_EFFORT == '' && inputs.effort == vars.AGENT_KIT_EFFORT }}"
            ),
            "MODEL_INHERITED": (
                "${{ vars.AGENT_KIT_SECURITY_AUDIT_MODEL == '' && inputs.model != '' "
                "&& inputs.model == vars.AGENT_KIT_MODEL }}"
            ),
            "HAS_OAUTH_TOKEN": "${{ secrets.claude_code_oauth_token != '' }}",
            "HAS_API_KEY": "${{ secrets.anthropic_api_key != '' }}",
            "HAS_OPENAI_KEY": "${{ secrets.openai_api_key != '' }}",
            "HAS_GEMINI_KEY": "${{ secrets.gemini_api_key != '' }}",
        },
    ),
    "Gate": (
        None,
        {
            "ALLOWLIST": "${{ inputs.allowlist_actors }}",
            "ACTOR": "${{ github.actor }}",
            "ADVISORY_TOKEN": "${{ secrets.advisories_token }}",
        },
    ),
    PACK: (..., {"GH_TOKEN": "${{ github.token }}", "TRUSTED_BRANCH": "${{ inputs.trusted_branch }}"}),
    "Stage trusted audit scripts outside the agent workspace": (
        None,
        {
            "TRUSTED_SHA": (
                "${{ inputs.mode == 'pr' && (steps.restore.outputs.runtime_sha || "
                "'0000000000000000000000000000000000000000') || github.sha }}"
            ),
            "BASE_BRANCH": "${{ inputs.base_ref }}",
        },
    ),
    "Collect transcript": (None, {"STAGE_CODE": "${{ steps.launch.outputs.code }}"}),
    "Classify the findings and the patch": (
        "${{ inputs.mode == 'pr' && steps.stage.outputs.fix_sha256 != '' }}",
        {
            "STAGE_CODE": "${{ steps.launch.outputs.code }}",
            "FIX_SHA256": "${{ steps.stage.outputs.fix_sha256 }}",
            "STAGED_DIR": "${{ steps.stage.outputs.dir }}",
        },
    ),
    "Publish draft GHSA (required private delivery)": (
        "${{ success() && steps.launch.outputs.refused == '' }}",
        {
            "GH_TOKEN": "${{ secrets.advisories_token }}",
            "GITHUB_TOKEN": "${{ secrets.advisories_token }}",
            "SECURITY_AUDIT_MODE": "${{ inputs.mode }}",
            "SECURITY_AUDIT_RUN_URL": RUN_EXPRESSION,
            "SCRIPT_SHA256": "${{ steps.stage.outputs.publisher_sha256 }}",
            "STAGED_DIR": "${{ steps.stage.outputs.dir }}",
        },
    ),
    "Optional email notification": (
        "${{ success() && inputs.notify_email && steps.launch.outputs.refused == '' }}",
        {},
    ),
    "Publish failed-run draft after empty report": (
        ...,
        {
            "GITHUB_TOKEN": "${{ secrets.advisories_token }}",
            "SECURITY_AUDIT_MODE": "${{ inputs.mode }}",
            "SECURITY_AUDIT_RUN_URL": RUN_EXPRESSION,
            "STAGED_DIR": "${{ steps.stage.outputs.dir }}",
        },
    ),
    "Parse finding count": (None, {}),
    "Consume trigger label": (
        "${{ always() && inputs.mode == 'pr' && inputs.trigger_label != '' }}",
        {"GH_TOKEN": "${{ github.token }}", "PR": "${{ inputs.pr_number }}", "LABEL": "${{ inputs.trigger_label }}"},
    ),
    "Factory result (a bare verdict)": (
        ...,
        {
            "STAGE_CODE": "${{ steps.launch.outputs.code }}",
            "EMPTY_REPORT": "${{ steps.collect.outputs.empty_report }}",
            "PUBLISHED": "${{ steps.publish.outcome }}",
            "CLASSIFIES": "${{ steps.stage.outputs.fix_sha256 != '' }}",
            "CLASSIFIED": "${{ steps.classify.outputs.result }}",
        },
    ),
    # run_audit takes its comment as posted on every standalone `pr` audit.
    "Post the status comment": ("${{ inputs.mode == 'pr' && inputs.pr_number != '' && !inputs.factory }}", {}),
    "Edit the status comment to the outcome": (
        ...,
        {
            "HARNESS": "${{ steps.settings.outputs.harness }}",
            "RUN_URL": RUN_EXPRESSION,
            "STAGE_CODE": "${{ steps.launch.outputs.code }}",
            "PUBLISHED": "${{ steps.publish.outcome }}",
            "COMMENT_ID": "${{ steps.status.outputs.comment_id }}",
            "SCRIPT_SHA256": "${{ steps.stage.outputs.status_sha256 }}",
            "STAGED_DIR": "${{ steps.stage.outputs.dir }}",
        },
    ),
}
AUDIT_JOB_ENV = {
    "MODE": "${{ inputs.mode }}",
    "THREAT_MODEL_PATH": "${{ inputs.threat_model_path }}",
    "FINDINGS_LEDGER_PATH": "${{ inputs.findings_ledger_path }}",
    "AUDIT_PROMPT_PATH": "${{ inputs.audit_prompt_path }}",
    "SKILL_DIR": "${{ inputs.skill_dir }}",
    "REPORT_PATH": "${{ inputs.report_path }}",
    "PR_NUMBER": "${{ inputs.pr_number }}",
    "HEAD_SHA": "${{ inputs.head_sha }}",
    "BASE_SHA": "${{ inputs.base_sha }}",
    "BASE_REF": "${{ inputs.base_ref }}",
    "REPO": "${{ github.repository }}",
}
# The factory-security Caller's `check` job runs after every audit; its step has no `if` of its
# own. Its env values are pinned in factory-security-workflow-contract.test.py and
# factory-refusal-workflow-contract.test.py.
CHECK_JOB_IF = "${{ always() && needs.target.result == 'success' }}"


def test_the_harnesses_run_each_step_on_the_workflows_condition_and_env() -> None:
    for name, (condition, env) in AUDIT_WIRING.items():
        step = audit_step(name)
        if condition is not ...:
            assert step.get("if") == condition, name
        assert {key: step["env"][key] for key in env} == env, name
    assert yaml.safe_load(read(WORKFLOW))["jobs"]["security_audit"]["env"] == AUDIT_JOB_ENV
    check = yaml.safe_load(read(FACTORY_CALLER))["jobs"]["check"]
    assert check["if"] == CHECK_JOB_IF
    assert [s.get("if") for s in check["steps"] if "run" in s] == [None]


def test_each_refusal_files_nothing_and_logs_only_its_reason_on_the_workflow_engine(tmp_path: Path) -> None:
    expected = advisory_case("refused")["workflow"]
    assert sorted(expected) == sorted(REFUSALS)
    report = advisory_fixture("pr-introduced")[0]
    for case in REFUSALS:
        got = run_refused(tmp_path / case, case)
        assert got == expected[case], case
        assert_tells_nothing(case, report, *public_surfaces(got))


def test_a_run_that_leaves_no_report_files_the_failed_run_draft_on_the_workflow_engine(tmp_path: Path) -> None:
    for mode, expected in advisory_case("no-report")["workflow"].items():
        got = run_audit(tmp_path / mode, None, mode, session=transcript(f"no-report-{mode}"))
        assert got == expected, mode
        assert_tells_nothing(mode, "", *public_surfaces(got))


def test_a_draft_that_cannot_be_filed_holds_on_the_workflow_engine(tmp_path: Path) -> None:
    case = advisory_case("publish-failed")
    # Run directly, with every call failing: three tries, no `published=true`, and no report text
    # on standard error, the script's only public output when a step calls it.
    report = advisory_fixture(case["publisher"]["fixture"])[0]
    marked = plant(report, "publish-failed")
    result, filed = run_publisher(
        tmp_path / "direct", marked, "pr", transcript("publish-failed"), {"*": "gh: HTTP 403"}
    )
    calls = (tmp_path / "direct" / "gh-calls").read_text(encoding="utf-8").split("\0")
    got = {
        "fixture": case["publisher"]["fixture"],
        "exit": result.returncode,
        "tries": calls.count("--method"),
        "sleeps": lines(tmp_path / "direct" / "sleeps"),
        "output": lines(tmp_path / "direct" / "publish_output"),
        "stderr": result.stderr,
    }
    assert filed is None
    assert got == case["publisher"]
    assert_tells_nothing("publish-failed", report, result.stderr)
    for mode, expected in case["workflow"].items():
        report = advisory_fixture(expected["fixture"])[0]
        got = run_audit(tmp_path / mode, plant(report, mode), mode, session=transcript(mode), fail=PUBLISH_FAILS)
        assert {"fixture": expected["fixture"], **got} == expected, mode
        assert_tells_nothing(mode, report, *public_surfaces(got))


REQUIRED_HEADER = ("Mode", "Scope", "Date", "Max severity", "Finding count")
REQUIRED_FINDING = (
    "Severity",
    "Evidence class",
    "Asset",
    "Location",
    "Attack path",
    "Evidence",
    "Preconditions",
    "Fix direction",
    "Concept id",
)
SEVERITIES = ("none", "medium", "high", "critical")


def report_sections(report: str) -> list[tuple[str, list[str]]]:
    """Each `###` section of a report: its heading and its `- **Key:**` keys, in order."""
    sections = []
    for block in report.split("\n### ")[1:]:
        heading, _, body = block.partition("\n")
        sections.append((heading, re.findall(r"^- \*\*([^*]+):\*\*", body, re.MULTILINE)))
    return sections


def test_each_report_fixture_holds_every_line_its_mode_requires() -> None:
    # skills/security-audit/report-format.md, for each fixture's mode.
    for name in ADVISORY_INDEX["fixtures"]:
        report, expected = advisory_fixture(name)
        mode = expected["mode"]
        assert report.startswith("## Security audit report\n\n"), name
        header = report.split("\n### ")[0]
        assert re.findall(r"^- \*\*([^*]+):\*\*", header, re.MULTILINE) == list(REQUIRED_HEADER), name
        assert f"- **Mode:** {mode}\n" in header, name
        sections = report_sections(report)
        findings = [(h, keys) for h, keys in sections if re.match(r"F\d+ — ", h)]
        count = int(re.search(r"^- \*\*Finding count:\*\* (\d+)$", header, re.MULTILINE).group(1))
        assert len(findings) == count, name
        assert [h.split(" ")[0] for h, _ in findings] == [f"F{i}" for i in range(1, count + 1)], name
        # Severity descending, and the header's Max severity is the first.
        ranks = [SEVERITIES.index(s.lower()) for s in re.findall(r"^- \*\*Severity:\*\* (\w+)$", report, re.MULTILINE)]
        assert ranks == sorted(ranks, reverse=True), name
        assert f"- **Max severity:** {SEVERITIES[max(ranks, default=0)]}\n" in header, name
        for heading, keys in findings:
            required = list(REQUIRED_FINDING)
            if mode == "pr":
                required.insert(required.index("Evidence class") + 1, "Introduced")
            if mode == "deep":
                required.append("Reproduced")
            assert keys == required, (name, heading, keys)
        names = [h for h, _ in sections]
        if count == 0:
            assert "Findings" in names and "\n### Findings\n\nNone.\n" in report, name
        if mode == "deep":
            assert names.index("Open questions") > names.index(findings[-1][0]), name
        else:
            assert "Open questions" not in names and "Reproduced" not in report and "Stopped" not in report, name
        if mode != "pr":
            assert "Introduced" not in report, name
        assert names[-1] == "Notes", name


def blob_id(path: Path) -> str:
    """The Git blob id of a file's bytes, as `git hash-object` gives it."""
    data = path.read_bytes()
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def test_the_fixtures_were_recorded_against_these_parsers() -> None:
    # A reviewed change to either parser updates its id here, and any result it changes.
    for parser, recorded in ADVISORY_INDEX["parsers"].items():
        assert set(recorded["fixtures"]) <= {*ADVISORY_INDEX["fixtures"], *ADVISORY_INDEX["cases"]}, parser
        assert blob_id(ROOT / parser) == recorded["blob"], (
            f"{parser} changed since the fixtures were recorded; check and re-record: {', '.join(recorded['fixtures'])}"
        )


def test_the_fixture_index_names_every_fixture_and_each_path_that_does_not_exist() -> None:
    names = sorted(p.stem for p in ADVISORY_FIXTURES.glob("*.md") if p.name != "README.md")
    assert sorted(ADVISORY_INDEX["fixtures"]) == names
    assert {p.stem for p in ADVISORY_FIXTURES.glob("*.json")} == {
        *names,
        *ADVISORY_INDEX["cases"],
        "index",
        "workflow-call-surface",
    }
    assert [(n["path"], n["engine"]) for n in ADVISORY_INDEX["none"]] == [
        ("Standalone pr audit", "Orchestrate"),
        ("Standalone full audit", "Orchestrate"),
        ("Deep scan", "Orchestrate"),
    ]


def test_each_mark_quotes_its_public_source() -> None:
    marked = 0
    records = {name: advisory_fixture(name)[1] for name in ADVISORY_INDEX["fixtures"]}
    records |= {name: advisory_case(name) for name in ADVISORY_INDEX["cases"]}
    for name, record in records.items():
        for mark in record.get("marks", []):
            marked += 1
            # A quote from a code comment is read without the comment's `#` or `//` at each line start.
            text = re.sub(r"^\s*(#|//) ?", "", read(ROOT / mark["source"]), flags=re.MULTILINE)
            source = " ".join(text.split())
            assert " ".join(mark["quote"].split()) in source, (name, mark["source"], mark["quote"])
    assert marked


def test_no_fixture_file_holds_a_placeholder_secret() -> None:
    for path in ADVISORY_FIXTURES.iterdir():
        text = path.read_text(encoding="utf-8")
        for value in (SECRET, ADVISORY_TOKEN, "job-token-placeholder", "sk-test"):
            assert value not in text, (path.name, value)


if __name__ == "__main__":
    import inspect

    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn(*([Path(tempfile.mkdtemp())] if inspect.signature(fn).parameters else []))
    print("security-audit-contract tests passed")
