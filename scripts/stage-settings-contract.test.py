"""Contract for each Stage's harness, model, effort and model credential (issues #246
and #457, ADRs 0009, 0022 and 0030).

Two seams: each reusable workflow's `workflow_call` inputs and step wiring,
parsed as YAML, and the input check step's own script, run under bash.
"""

import itertools
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
CHECK_STEP = "Check the harness, model, effort and credential"
# The job whose first step is the check, and the job that runs the agent.
REUSABLE = {
    "agent-plan-reusable.yml": ("plan", "plan"),
    "agent-implement-reusable.yml": ("prepare", "implement"),
    "agent-review-reusable.yml": ("review", "review"),
    "agent-review-response-reusable.yml": ("gate", "respond"),
    "security-audit-reusable.yml": ("security_audit", "security_audit"),
}


# The Factory's four Stages write the trusted `refused` output (#687) when they refuse before the
# Launcher; the Review response is no Factory Stage and writes nothing.
def refused_output(name: str, value: str) -> str:
    return f"refused={value}\n" if name != "agent-review-response-reusable.yml" else ""


# How each workflow's messages name its Stage.
STAGE_NAMES = {
    "agent-plan-reusable.yml": "plan",
    "agent-implement-reusable.yml": "implement",
    "agent-review-reusable.yml": "review",
    "agent-review-response-reusable.yml": "Review response",
    "security-audit-reusable.yml": "security audit",
}
DEFAULT_MODEL = "claude-opus-5-5"
PROVIDER_SECRETS = (
    "claude_code_oauth_token",
    "anthropic_api_key",
    "openai_api_key",
    "gemini_api_key",
    "cursor_api_key",
)
# The static security audit, which runs every harness through the Launcher.
AUDIT = "security-audit-reusable.yml"
AUDIT_LAUNCH_STEP = "Run security audit (agent-kit stage audit)"
# The plan, whose check also wires codex, gemini and antigravity, through the Launcher.
PLAN = "agent-plan-reusable.yml"
PLAN_LAUNCH_STEP = "Run planner (agent-kit stage plan)"
# The review, whose check also wires codex, gemini and antigravity, through the Launcher.
REVIEW = "agent-review-reusable.yml"
REVIEW_LAUNCH_STEP = "Run code review (agent-kit stage review)"
# The secrets a Launched Stage's check and Launcher step read beside Claude
# Code's.
REVIEW_SECRETS = ("openai_api_key", "gemini_api_key")
# The implement Stage, wired like the review, with a job of its own for the Launcher.
IMPLEMENT = "agent-implement-reusable.yml"
IMPLEMENT_LAUNCH_STEP = "Run the implementer (agent-kit stage implement)"
# The Review response, wired the same way, with a job of its own for the Launcher.
RESPONSE = "agent-review-response-reusable.yml"
RESPONSE_LAUNCH_STEP = "Run the responder (agent-kit stage review-response)"
# The Stages that run codex, gemini and antigravity through the Launcher.
LAUNCHED = (PLAN, REVIEW, IMPLEMENT, RESPONSE)
# The Stages that also run cursor, in its weaker form (ADR 0025); the rest refuse it by name.
CURSOR_RUNS = (PLAN, REVIEW, IMPLEMENT)
# The harnesses of ADR 0022 that no Stage runs on claude-code-action.
UNWIRED = ("codex", "gemini", "antigravity", "opencode", "cursor", "custom:my-harness")
# The variable token of each workflow's Stage, as in AGENT_KIT_<STAGE>_EFFORT.
STAGE_TOKENS = {
    "agent-plan-reusable.yml": "PLAN",
    "agent-implement-reusable.yml": "IMPLEMENT",
    "agent-review-reusable.yml": "REVIEW",
    "agent-review-response-reusable.yml": "REVIEW_RESPONSE",
    "security-audit-reusable.yml": "SECURITY_AUDIT",
}


def workflow(name: str) -> dict:
    data = yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))
    # PyYAML reads the bare `on:` key as the boolean True.
    data["on"] = data.pop(True)
    return data


def agent_step(job: dict) -> dict:
    return next(s for s in job["steps"] if "claude-code-action" in str(s.get("uses", "")))


def check_step(name: str) -> dict:
    first_job = REUSABLE[name][0]
    return workflow(name)["jobs"][first_job]["steps"][0]


def test_harness_model_and_effort_inputs() -> None:
    for name in REUSABLE:
        inputs = workflow(name)["on"]["workflow_call"]["inputs"]
        assert inputs["harness"]["type"] == "string", name
        assert inputs["harness"]["required"] is False, name
        assert inputs["harness"]["default"] == "claude-code", name
        # Empty by default: the check step fills in the harness's own model (ADR 0022).
        assert inputs["model"]["default"] == "", name
        assert inputs["effort"]["type"] == "string", name
        assert inputs["effort"]["required"] is False, name
        assert inputs["effort"]["default"] == "", name


def test_every_model_secret_is_optional_and_named_for_its_provider() -> None:
    for name in REUSABLE:
        secrets = workflow(name)["on"]["workflow_call"]["secrets"]
        for secret in PROVIDER_SECRETS:
            assert secrets[secret]["required"] is False, (name, secret)


def test_check_is_the_first_step_and_reads_inputs_only_through_env() -> None:
    for name, (first_job, agent_job) in REUSABLE.items():
        jobs = workflow(name)["jobs"]
        check = check_step(name)
        assert check.get("name") == CHECK_STEP, name
        assert check["id"] == "settings", name
        expected = {
            "HARNESS": "${{ inputs.harness }}",
            "MODEL": "${{ inputs.model }}",
            "EFFORT": "${{ inputs.effort }}",
            # Whether it is the inherited AGENT_KIT_EFFORT (ADR 0027).
            "EFFORT_INHERITED": (
                f"${{{{ vars.AGENT_KIT_{STAGE_TOKENS[name]}_EFFORT == '' && inputs.effort == vars.AGENT_KIT_EFFORT }}}}"
            ),
            # Whether each secret was passed, never its value.
            "HAS_OAUTH_TOKEN": "${{ secrets.claude_code_oauth_token != '' }}",
            "HAS_API_KEY": "${{ secrets.anthropic_api_key != '' }}",
        }
        if name == REVIEW:
            expected["IS_FORK"] = "${{ inputs.is_fork }}"
            # The Factory's review runs claude-code on the Launcher in any repository (#679).
            expected["FACTORY"] = "${{ inputs.factory }}"
        if name in LAUNCHED:
            token = STAGE_TOKENS[name]
            if name in CURSOR_RUNS:
                expected["HAS_CURSOR_KEY"] = "${{ secrets.cursor_api_key != '' }}"
            expected["HAS_OPENAI_KEY"] = "${{ secrets.openai_api_key != '' }}"
            expected["HAS_GEMINI_KEY"] = "${{ secrets.gemini_api_key != '' }}"
            expected["KIT_REPOSITORY"] = "${{ github.repository == 'mnaimfaizy/agent-kit' }}"
            expected["MODEL_INHERITED"] = (
                f"${{{{ vars.AGENT_KIT_{token}_MODEL == '' && inputs.model != '' "
                "&& inputs.model == vars.AGENT_KIT_MODEL }}"
            )
        if name == AUDIT:
            expected["HAS_OPENAI_KEY"] = "${{ secrets.openai_api_key != '' }}"
            expected["HAS_GEMINI_KEY"] = "${{ secrets.gemini_api_key != '' }}"
            expected["KIT_REPOSITORY"] = "${{ github.repository == 'mnaimfaizy/agent-kit' }}"
            # Whether it is the inherited AGENT_KIT_MODEL, dropped on another provider.
            expected["MODEL_INHERITED"] = (
                "${{ vars.AGENT_KIT_SECURITY_AUDIT_MODEL == '' && inputs.model != '' "
                "&& inputs.model == vars.AGENT_KIT_MODEL }}"
            )
        assert check["env"] == expected, name
        assert check["shell"] == "bash", name
        assert "${{" not in check["run"], name
        # The agent's job runs only after the check's job, or is the same job.
        if first_job != agent_job:
            assert first_job in str(jobs[agent_job].get("needs", "")), name
            assert jobs[first_job]["outputs"]["model"] == "${{ steps.settings.outputs.model }}", name
            assert jobs[first_job]["outputs"]["effort"] == "${{ steps.settings.outputs.effort }}", name


def resolved_model(name: str) -> str:
    first_job, agent_job = REUSABLE[name]
    if first_job == agent_job:
        return "${{ steps.settings.outputs.model }}"
    return f"${{{{ needs.{first_job}.outputs.model }}}}"


# The Stages that still run claude-code on claude-code-action. The audit does not (ADR 0055).
ON_ACTION = {name: jobs for name, jobs in REUSABLE.items() if name != AUDIT}


def effort_flag(name: str) -> str:
    """The agent step's --effort line: the checked effort, only when there is one."""
    first_job, agent_job = REUSABLE[name]
    source = "steps.settings.outputs.effort" if first_job == agent_job else f"needs.{first_job}.outputs.effort"
    return f"${{{{ {source} != '' && format('--effort {{0}}', {source}) || '' }}}}"


def test_agent_gets_the_resolved_model_and_effort_only_when_set() -> None:
    for name, (_, agent_job) in ON_ACTION.items():
        args = agent_step(workflow(name)["jobs"][agent_job])["with"]["claude_args"].splitlines()
        assert f"--model {resolved_model(name)}" in args, name
        assert effort_flag(name) in args, name
        assert sum("effort" in a for a in args) == 1, name


def test_agent_step_takes_either_claude_code_credential() -> None:
    # The API key only when no subscription token was passed, so a repository
    # that holds both secrets keeps the token it has been running on.
    for name, (_, agent_job) in ON_ACTION.items():
        params = agent_step(workflow(name)["jobs"][agent_job])["with"]
        assert params["claude_code_oauth_token"] == "${{ secrets.claude_code_oauth_token }}", name
        assert params["anthropic_api_key"] == (
            "${{ secrets.claude_code_oauth_token == '' && secrets.anthropic_api_key || '' }}"
        ), name


def test_each_model_secret_value_reaches_the_agent_step_alone() -> None:
    for name, (_, agent_job) in REUSABLE.items():
        for job_name, job in workflow(name)["jobs"].items():
            for step in job["steps"]:
                if step.get("name") == CHECK_STEP:
                    continue
                if job_name == agent_job and "claude-code-action" in str(step.get("uses", "")):
                    continue
                if name == AUDIT and step.get("name") == AUDIT_LAUNCH_STEP:
                    continue
                if name == REVIEW and step.get("name") == REVIEW_LAUNCH_STEP:
                    continue
                if name == PLAN and step.get("name") == PLAN_LAUNCH_STEP:
                    continue
                if name == IMPLEMENT and step.get("name") == IMPLEMENT_LAUNCH_STEP:
                    continue
                if name == RESPONSE and step.get("name") == RESPONSE_LAUNCH_STEP:
                    continue
                for secret in PROVIDER_SECRETS:
                    assert f"secrets.{secret}" not in yaml.safe_dump(step), (name, job_name, step.get("name"))
        text = (WORKFLOWS / name).read_text(encoding="utf-8")
        for unused in ("openai_api_key", "gemini_api_key", "cursor_api_key"):
            read = name in (AUDIT, *LAUNCHED) and unused in REVIEW_SECRETS
            read = read or (name in CURSOR_RUNS and unused == "cursor_api_key")
            if not read:
                assert f"secrets.{unused}" not in text, (name, unused)


def test_the_audit_launcher_step_holds_the_model_secrets_it_reads() -> None:
    step = next(s for s in workflow(AUDIT)["jobs"]["security_audit"]["steps"] if s.get("name") == AUDIT_LAUNCH_STEP)
    for var in ("ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "GEMINI_API_KEY"):
        assert step["env"][var] == "${{ secrets." + var.lower() + " }}", var
    assert not [k for k in step["env"] if k in ("GH_TOKEN", "GITHUB_TOKEN")], "no GitHub token (ADR 0026)"


def test_the_plan_launcher_step_holds_the_model_secrets_it_reads() -> None:
    step = next(s for s in workflow(PLAN)["jobs"]["plan"]["steps"] if s.get("name") == PLAN_LAUNCH_STEP)
    for var in ("ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "GEMINI_API_KEY", "CURSOR_API_KEY"):
        assert step["env"][var] == "${{ secrets." + var.lower() + " }}", var
    assert not [k for k in step["env"] if k in ("GH_TOKEN", "GITHUB_TOKEN")], "no GitHub token (ADR 0026)"


def test_the_review_launcher_step_holds_the_model_secrets_it_reads() -> None:
    step = next(s for s in workflow(REVIEW)["jobs"]["review"]["steps"] if s.get("name") == REVIEW_LAUNCH_STEP)
    for var in ("ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "GEMINI_API_KEY", "CURSOR_API_KEY"):
        assert step["env"][var] == "${{ secrets." + var.lower() + " }}", var
    assert not [k for k in step["env"] if k in ("GH_TOKEN", "GITHUB_TOKEN")], "no GitHub token (ADR 0026)"


def test_the_implement_launcher_step_holds_the_model_secrets_it_reads() -> None:
    job = workflow(IMPLEMENT)["jobs"]["launch"]
    step = next(s for s in job["steps"] if s.get("name") == IMPLEMENT_LAUNCH_STEP)
    for var in ("ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "GEMINI_API_KEY", "CURSOR_API_KEY"):
        assert step["env"][var] == "${{ secrets." + var.lower() + " }}", var
    assert not [k for k in step["env"] if k in ("GH_TOKEN", "GITHUB_TOKEN")], "no GitHub token (ADR 0026)"
    assert step["env"]["MODEL"] == "${{ needs.prepare.outputs.model }}"
    assert step["env"]["EFFORT"] == "${{ needs.prepare.outputs.effort }}"
    assert 'if [ -n "$EFFORT" ]; then args+=(--effort "$EFFORT"); fi' in step["run"]


def test_the_review_response_launcher_step_holds_the_model_secrets_it_reads() -> None:
    job = workflow(RESPONSE)["jobs"]["launch"]
    step = next(s for s in job["steps"] if s.get("name") == RESPONSE_LAUNCH_STEP)
    for var in ("ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "GEMINI_API_KEY"):
        assert step["env"][var] == "${{ secrets." + var.lower() + " }}", var
    assert not [k for k in step["env"] if k in ("GH_TOKEN", "GITHUB_TOKEN")], "no GitHub token (ADR 0026)"
    assert step["env"]["MODEL"] == "${{ needs.gate.outputs.model }}"
    assert step["env"]["EFFORT"] == "${{ needs.gate.outputs.effort }}"
    assert 'if [ -n "$EFFORT" ]; then args+=(--effort "$EFFORT"); fi' in step["run"]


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


def run_check(
    name: str,
    model: str = DEFAULT_MODEL,
    effort: str = "",
    harness: str = "claude-code",
    oauth: bool = True,
    api_key: bool = False,
    fork: bool = False,
    openai: bool = False,
    inherited_model: bool = False,
    gemini: bool = False,
    inherited_effort: bool = False,
) -> tuple[subprocess.CompletedProcess, str]:
    """The check step's result, and what it wrote to GITHUB_OUTPUT."""
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "github_output"
        output.write_text("", encoding="utf-8")
        env = {
            **os.environ,
            "HARNESS": harness,
            "MODEL": model,
            "EFFORT": effort,
            # The Stage's own effort, unless the test says it is inherited.
            "EFFORT_INHERITED": str(inherited_effort).lower(),
            # As GitHub renders `secrets.x != ''`.
            "HAS_OAUTH_TOKEN": str(oauth).lower(),
            "HAS_API_KEY": str(api_key).lower(),
            "HAS_OPENAI_KEY": str(openai).lower(),
            "MODEL_INHERITED": str(inherited_model).lower(),
            "HAS_GEMINI_KEY": str(gemini).lower(),
            "HAS_CURSOR_KEY": "true",
            "IS_FORK": str(fork).lower(),
            "GITHUB_OUTPUT": output.as_posix(),
            # The check step writes the Stage's Support Level to the run summary.
            "GITHUB_STEP_SUMMARY": (Path(tmp) / "github_step_summary").as_posix(),
        }
        result = run_bash(check_step(name)["run"], env=env, capture_output=True, text=True, check=False)
        return result, output.read_text(encoding="utf-8")


def outputs(name: str, model: str, effort: str, harness: str = "claude-code") -> str:
    """What the check step writes to GITHUB_OUTPUT. A Stage that also has a Launcher path names the path it takes."""
    written = f"model={model}\neffort={effort}\n"
    if name == AUDIT:
        written += f"harness={harness}\n"
    if name in LAUNCHED:
        written += f"harness={harness}\nlauncher={str(harness != 'claude-code').lower()}\n"
    return written


def test_check_accepts_plain_values() -> None:
    for name in REUSABLE:
        for model in ("claude-opus-5-5", "claude-opus-5-5[1m]", "us.anthropic.claude-sonnet-5-5-v1:0"):
            for effort in ("", "low", "medium", "high", "xhigh", "max"):
                r, output = run_check(name, model, effort)
                assert r.returncode == 0, (name, model, effort, r.stdout, r.stderr)
                assert output == outputs(name, model, effort), (name, output)


def test_check_fills_an_empty_model_with_the_harness_default() -> None:
    for name in REUSABLE:
        r, output = run_check(name, model="")
        assert r.returncode == 0, (name, r.stdout, r.stderr)
        assert output == outputs(name, DEFAULT_MODEL, ""), (name, output)


def test_check_reads_an_empty_harness_as_claude_code() -> None:
    for name in REUSABLE:
        r, _ = run_check(name, harness="")
        assert r.returncode == 0, (name, r.stdout, r.stderr)


def test_check_refuses_a_harness_not_yet_wired_for_the_stage() -> None:
    # The audit refuses by Support Level instead (security-audit-contract.test.py).
    for name, stage in STAGE_NAMES.items():
        if name == AUDIT:
            continue
        for harness in UNWIRED:
            if name in LAUNCHED and harness in ("codex", "gemini", "antigravity"):
                continue
            if harness == "cursor" and name in CURSOR_RUNS:
                continue
            r, output = run_check(name, harness=harness)
            assert r.returncode == 1, (name, harness)
            if harness == "cursor":
                assert "::error title=Cursor CLI refused::" in r.stdout, (name, r.stdout)
                assert output == refused_output(name, "harness:cursor"), (name, harness)
                continue
            assert "::error title=Harness not wired::" in r.stdout, (name, harness, r.stdout)
            assert f"The {harness} harness is not yet wired for the {stage} Stage" in r.stdout, r.stdout
            # The Factory's trusted `refused` output (#687): the harness's name, `custom` for custom:<name>.
            assert output == refused_output(name, f"harness:{harness.split(':')[0]}"), (name, harness)


def test_the_audit_runs_codex_through_the_launcher() -> None:
    for model, resolved in (("", "gpt-6.2-sol"), ("gpt-6.2-mini", "gpt-6.2-mini")):
        for effort in ("", "high", "ultra"):
            r, output = run_check(AUDIT, model, effort, harness="codex", oauth=False, openai=True)
            assert r.returncode == 0, (model, effort, r.stdout, r.stderr)
            assert output == outputs(AUDIT, resolved, effort, "codex"), output


def test_the_audit_on_codex_needs_the_openai_key() -> None:
    r, output = run_check(AUDIT, model="", harness="codex", oauth=True, api_key=True)
    assert r.returncode == 1, r.stdout
    assert "::error title=No model credential::" in r.stdout and "openai_api_key" in r.stdout
    assert output == "refused=credential:openai_api_key\n"


def test_the_audit_refuses_another_providers_model_unless_it_is_inherited() -> None:
    for harness, model, default in (
        ("codex", "claude-opus-5-5", "gpt-6.2-sol"),
        ("codex", "gemini-3-pro", "gpt-6.2-sol"),
        ("claude-code", "gpt-6.2-sol", DEFAULT_MODEL),
        ("claude-code", "auto", DEFAULT_MODEL),
    ):
        r, output = run_check(AUDIT, model, harness=harness, openai=True)
        assert r.returncode == 1, (harness, r.stdout)
        assert "another provider's model" in r.stdout and output == ""
        r, output = run_check(AUDIT, model, harness=harness, openai=True, inherited_model=True)
        assert r.returncode == 0, (harness, r.stdout)
        assert "::notice title=Model dropped::" in r.stdout
        assert output == outputs(AUDIT, default, "", harness), output


def test_the_launched_stages_run_codex_gemini_and_antigravity_through_the_launcher() -> None:
    for name, (harness, default, efforts) in itertools.product(
        LAUNCHED,
        (
            ("codex", "gpt-6.2-sol", ("", "high", "ultra")),
            ("gemini", "auto", ("",)),
            ("antigravity", "gemini-3.1-pro", ("", "low", "high", "max")),
        ),
    ):
        keys = {"openai": harness == "codex", "gemini": harness in ("gemini", "antigravity")}
        for effort in efforts:
            r, output = run_check(name, "", effort, harness=harness, oauth=False, **keys)
            assert r.returncode == 0, (harness, effort, r.stdout, r.stderr)
            assert output == outputs(name, default, effort, harness), output
        r, output = run_check(name, "", harness=harness, oauth=True, api_key=True)
        assert r.returncode == 1, r.stdout
        assert "::error title=No model credential::" in r.stdout
        assert f"{'openai' if harness == 'codex' else 'gemini'}_api_key" in r.stdout
        assert output == refused_output(name, f"credential:{'openai' if harness == 'codex' else 'gemini'}_api_key")
        # A fork's run has no secrets, and the review's gate does nothing for it.
        if name == REVIEW:
            r, _ = run_check(name, "", harness=harness, oauth=False, fork=True)
            assert r.returncode == 0, r.stdout


def test_gemini_has_no_effort_setting_on_a_launched_stage() -> None:
    for name in LAUNCHED:
        r, output = run_check(name, "", "high", harness="gemini", gemini=True)
        assert r.returncode == 1 and output == "", r.stdout
        assert "gemini has no effort setting" in r.stdout


def test_antigravity_takes_the_efforts_but_ultra_on_a_launched_stage() -> None:
    for name in LAUNCHED:
        r, output = run_check(name, "", "ultra", harness="antigravity", gemini=True)
        assert r.returncode == 1 and output == "", r.stdout
        assert "::error title=Invalid effort input::" in r.stdout
        r, output = run_check(name, "", "ultra", harness="antigravity", gemini=True, inherited_effort=True)
        assert r.returncode == 0, r.stdout
        assert "::notice title=Effort dropped::" in r.stdout
        assert output == outputs(name, "gemini-3.1-pro", "", "antigravity"), output


def test_the_launched_stages_refuse_another_providers_model_unless_it_is_inherited() -> None:
    for name, (harness, model, default) in itertools.product(
        LAUNCHED,
        (
            ("codex", "claude-opus-5-5", "gpt-6.2-sol"),
            ("gemini", "claude-opus-5-5", "auto"),
            ("gemini", "gpt-6.2-sol", "auto"),
            ("antigravity", "claude-opus-5-5", "gemini-3.1-pro"),
            ("antigravity", "gpt-6.2-sol", "gemini-3.1-pro"),
            ("antigravity", "auto", "gemini-3.1-pro"),
            ("claude-code", "gpt-6.2-sol", DEFAULT_MODEL),
        ),
    ):
        r, output = run_check(name, model, harness=harness, openai=True, gemini=True)
        assert r.returncode == 1, (harness, r.stdout)
        assert "another provider's model" in r.stdout and output == ""
        r, output = run_check(name, model, harness=harness, openai=True, gemini=True, inherited_model=True)
        assert r.returncode == 0, (harness, r.stdout)
        assert "::notice title=Model dropped::" in r.stdout
        assert output == outputs(name, default, "", harness), output


def test_check_refuses_an_unknown_harness_and_lists_the_accepted_names() -> None:
    for name in REUSABLE:
        for harness in ("claude", "Codex", "custom:", "custom:a b", "custom:../x", "foo\n::foo", "codex --foo"):
            r, output = run_check(name, harness=harness)
            assert r.returncode == 1, (name, harness)
            assert "::error title=Unknown harness::" in r.stdout, (name, harness, r.stdout)
            assert "claude-code, codex, gemini, antigravity, opencode, cursor, custom:<name>" in r.stdout, r.stdout
            # The value is never echoed into the log.
            assert "foo" not in r.stdout and "../x" not in r.stdout
            assert output == ""


def test_check_takes_either_claude_code_credential_and_names_both_when_neither_is_passed() -> None:
    for name in REUSABLE:
        for oauth, api_key in ((True, False), (False, True), (True, True)):
            r, _ = run_check(name, oauth=oauth, api_key=api_key)
            assert r.returncode == 0, (name, oauth, api_key, r.stdout)
        r, output = run_check(name, oauth=False, api_key=False)
        assert r.returncode == 1, name
        assert "::error title=No model credential::" in r.stdout, (name, r.stdout)
        assert "claude_code_oauth_token" in r.stdout and "anthropic_api_key" in r.stdout
        assert output == refused_output(name, "credential:claude_code_oauth_token")


def test_review_of_a_fork_pull_request_needs_no_credential() -> None:
    # GitHub withholds secrets from a fork's run, and the gate then does nothing.
    name = "agent-review-reusable.yml"
    r, _ = run_check(name, oauth=False, api_key=False, fork=True)
    assert r.returncode == 0, r.stdout


def test_check_refuses_anything_that_could_add_flags() -> None:
    for name in REUSABLE:
        for model in ("x --foo", "claude-opus-5-5\n--foo", "-claude", "claude'x", 'a"b', "a$(b)"):
            r, output = run_check(name, model)
            assert r.returncode != 0, (name, model)
            assert "model input" in r.stdout, (name, model, r.stdout)
            # The value is never echoed into the log, where it could be a workflow command.
            assert "foo" not in r.stdout
            assert output == ""
        for effort in ("high\n--foo", "high --foo", "HIGH", "ultra", " low"):
            r, _ = run_check(name, effort=effort)
            assert r.returncode != 0, (name, effort)
            assert "effort input" in r.stdout, (name, effort, r.stdout)
            assert "foo" not in r.stdout


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("stage-settings-contract tests passed")
