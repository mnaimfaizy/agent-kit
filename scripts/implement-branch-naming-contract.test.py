"""Contract for the Caller-owned implementer branch name (issue #52).

Two seams: the workflow's `workflow_call` contract and step wiring, parsed as
YAML, and the guardrail step's own script, run under bash.
"""

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
IMPLEMENT_WORKFLOW = ROOT / ".github" / "workflows" / "agent-implement-reusable.yml"
AGENT_STEP = "Run implementer (Claude Code)"
GUARD_STEP = "Check branch naming inputs"


def workflow() -> dict:
    data = yaml.safe_load(IMPLEMENT_WORKFLOW.read_text(encoding="utf-8"))
    # PyYAML reads the bare `on:` key as the boolean True.
    data["on"] = data.pop(True)
    return data


def implement_steps() -> list[dict]:
    return workflow()["jobs"]["implement"]["steps"]


def implement_inputs() -> dict:
    return workflow()["on"]["workflow_call"]["inputs"]


def step(name: str) -> dict:
    return next(s for job in workflow()["jobs"].values() for s in job["steps"] if s.get("name") == name)


def test_caller_can_set_branch_prefix_defaulting_to_the_harness() -> None:
    inputs = implement_inputs()
    assert inputs["branch_prefix"]["type"] == "string"
    assert inputs["branch_prefix"]["required"] is False
    assert inputs["branch_prefix"]["default"] == "{{harness}}/"


def test_caller_can_set_branch_name_template_defaulting_to_action_naming() -> None:
    inputs = implement_inputs()
    assert inputs["branch_name_template"]["type"] == "string"
    assert inputs["branch_name_template"]["required"] is False
    assert inputs["branch_name_template"]["default"] == ""


def test_agent_step_takes_branch_naming_from_caller_inputs() -> None:
    action_inputs = step(AGENT_STEP)["with"]
    # The prefix as the guardrail filled in and checked it.
    assert action_inputs["branch_prefix"] == "${{ needs.prepare.outputs.branch_prefix }}"
    assert action_inputs["branch_name_template"] == "${{ inputs.branch_name_template }}"


def test_guardrail_runs_before_the_agent() -> None:
    # In the prepare job, which both paths' agent jobs need.
    jobs = workflow()["jobs"]
    assert GUARD_STEP in [s.get("name") for s in jobs["prepare"]["steps"]]
    assert jobs["implement"]["needs"] == "prepare"
    assert jobs["launch"]["needs"] == "prepare"


def test_guardrail_reads_inputs_only_through_env() -> None:
    guard = step(GUARD_STEP)
    assert guard["env"]["BRANCH_PREFIX"] == "${{ inputs.branch_prefix }}"
    assert guard["env"]["HARNESS"] == "${{ steps.settings.outputs.harness }}"
    assert guard["env"]["BRANCH_NAME_TEMPLATE"] == "${{ inputs.branch_name_template }}"
    assert guard["shell"] == "bash"
    assert "${{" not in guard["run"]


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


def run_guard(prefix: str, template: str = "", harness: str = "claude-code") -> subprocess.CompletedProcess:
    env = {**os.environ, "BRANCH_PREFIX": prefix, "BRANCH_NAME_TEMPLATE": template, "HARNESS": harness}
    env.pop("GITHUB_OUTPUT", None)
    return run_bash(step(GUARD_STEP)["run"], env=env, capture_output=True, text=True, check=False)


def guard_prefix(prefix: str, harness: str) -> str:
    """The prefix the guardrail hands on, read from its step output."""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "output"
        out.write_text("", encoding="utf-8")
        env = {
            **os.environ,
            "BRANCH_PREFIX": prefix,
            "BRANCH_NAME_TEMPLATE": "",
            "HARNESS": harness,
            "GITHUB_OUTPUT": out.as_posix(),
        }
        result = run_bash(step(GUARD_STEP)["run"], env=env, capture_output=True, text=True, check=False)
        assert result.returncode == 0, result.stdout + result.stderr
        lines = [line for line in out.read_text(encoding="utf-8").splitlines() if line.startswith("prefix=")]
        assert len(lines) == 1, lines
        return lines[0].removeprefix("prefix=")


def test_the_default_prefix_names_the_harness() -> None:
    # claude-code keeps the claude/ branches it has always made; any other
    # harness's branches carry its own name, not claude/.
    default = implement_inputs()["branch_prefix"]["default"]
    assert guard_prefix(default, "claude-code") == "claude/"
    for harness in ("codex", "gemini", "cursor", "antigravity", "opencode"):
        assert guard_prefix(default, harness) == f"{harness}/"
    assert guard_prefix(default, "custom:my-agent") == "my-agent/"
    # A long Custom harness name is cut, so the default never trips the limit.
    assert guard_prefix(default, "custom:" + "a" * 40) == "a" * 15 + "/"


def test_a_callers_own_prefix_is_kept() -> None:
    for prefix in ("", "feat/", "claude/", "agents/{{harness}}-"):
        want = prefix.replace("{{harness}}", "codex")
        assert guard_prefix(prefix, "codex") == want


def test_the_branch_is_named_from_the_checked_prefix() -> None:
    name = step("Name the branch")
    assert name["env"]["BRANCH_PREFIX"] == "${{ steps.branching.outputs.prefix }}"
    assert step(GUARD_STEP)["id"] == "branching"
    assert workflow()["jobs"]["prepare"]["outputs"]["branch_prefix"] == "${{ steps.branching.outputs.prefix }}"


def test_guardrail_accepts_the_defaults() -> None:
    assert run_guard("claude/").returncode == 0


def test_guardrail_accepts_an_empty_or_policy_style_prefix() -> None:
    for prefix in ("", "feat/", "agent-"):
        assert run_guard(prefix).returncode == 0, f"refused prefix {prefix!r}"


def test_guardrail_refuses_a_prefix_that_cannot_start_a_branch_name() -> None:
    for prefix in ("bad prefix/", "two..dots/", "-dash", "tilde~/"):
        result = run_guard(prefix)
        assert result.returncode != 0, f"accepted prefix {prefix!r}"
        assert "branch_prefix" in result.stdout + result.stderr


def test_guardrail_accepts_a_template_that_names_the_issue() -> None:
    for template in ("fix/{{entityNumber}}-{{description}}", "{{prefix}}{{entityType}}-{{entityNumber}}"):
        assert run_guard("claude/", template).returncode == 0, f"refused template {template!r}"


def test_guardrail_refuses_a_template_without_the_issue_number() -> None:
    # Without {{entityNumber}} every run can share one name, even the base branch.
    for template in ("main", "{{prefix}}{{description}}", "fix/{{entityType}}-{{timestamp}}"):
        result = run_guard("claude/", template)
        assert result.returncode != 0, f"accepted template {template!r}"
        assert "branch_name_template" in result.stdout + result.stderr


def test_no_run_script_interpolates_branch_naming() -> None:
    # {{label}} and {{description}} come from issue text, so the branch name is
    # attacker-influenced: it reaches scripts through env or outputs only.
    tainted = ("inputs.branch_prefix", "inputs.branch_name_template", "outputs.branch")
    for job_name, job in workflow()["jobs"].items():
        for s in job.get("steps", []):
            script = s.get("run", "")
            for expr in tainted:
                assert expr not in script, f"{job_name} / {s.get('name')}: run script names {expr}"


def test_guardrail_refuses_a_prefix_the_default_naming_would_truncate() -> None:
    # Default naming is <prefix>issue-<N>-<YYYYMMDD-HHMM>, cut to 50 characters.
    # Past 24 characters the cut eats the timestamp, then the issue number.
    assert run_guard("p" * 24 + "/").returncode != 0
    assert run_guard("p" * 23 + "/").returncode == 0
    result = run_guard("a-very-long-team-prefix/agents/")
    assert result.returncode != 0
    assert "branch_prefix" in result.stdout + result.stderr


def test_guardrail_refuses_a_long_prefix_even_with_a_template() -> None:
    # When the template's name already exists on the remote, the action falls
    # back to default naming, which truncates a long prefix's name too.
    result = run_guard("a-very-long-team-prefix/agents/", "{{prefix}}{{entityNumber}}")
    assert result.returncode != 0
    assert "branch_prefix" in result.stdout + result.stderr


def test_guardrail_judges_a_template_with_an_empty_description() -> None:
    # A title with no ASCII letters or digits makes {{description}} empty. The
    # action collapses the empty path segments that leaves, but not a leading "-".
    for template in ("{{description}}/{{entityNumber}}", "fix/{{entityNumber}}-{{description}}"):
        assert run_guard("claude/", template).returncode == 0, f"refused template {template!r}"
    result = run_guard("claude/", "{{description}}-{{entityNumber}}")
    assert result.returncode != 0
    assert "branch_name_template" in result.stdout + result.stderr


def test_guardrail_refuses_characters_the_action_rejects() -> None:
    # git accepts these, but the action's own name check does not.
    for prefix in ("bang!/", "quote'/", "café/", "dollar$/"):
        result = run_guard(prefix)
        assert result.returncode != 0, f"accepted prefix {prefix!r}"
        assert "branch_prefix" in result.stdout + result.stderr
    for template in ("fix /{{entityNumber}}", "fix/{{entityNumber}}!", "{{unknown}}-{{entityNumber}}"):
        result = run_guard("claude/", template)
        assert result.returncode != 0, f"accepted template {template!r}"
        assert "branch_name_template" in result.stdout + result.stderr


if __name__ == "__main__":
    test_caller_can_set_branch_prefix_defaulting_to_the_harness()
    test_caller_can_set_branch_name_template_defaulting_to_action_naming()
    test_agent_step_takes_branch_naming_from_caller_inputs()
    test_guardrail_runs_before_the_agent()
    test_guardrail_reads_inputs_only_through_env()
    test_guardrail_accepts_the_defaults()
    test_guardrail_accepts_an_empty_or_policy_style_prefix()
    test_guardrail_refuses_a_prefix_that_cannot_start_a_branch_name()
    test_guardrail_accepts_a_template_that_names_the_issue()
    test_guardrail_refuses_a_template_without_the_issue_number()
    test_no_run_script_interpolates_branch_naming()
    test_guardrail_refuses_a_prefix_the_default_naming_would_truncate()
    test_guardrail_refuses_a_long_prefix_even_with_a_template()
    test_guardrail_judges_a_template_with_an_empty_description()
    test_guardrail_refuses_characters_the_action_rejects()
    print("implement-branch-naming contract tests passed")
