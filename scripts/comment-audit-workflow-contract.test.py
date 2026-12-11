"""Contract for the weekly comment audit: it runs no agent, holds no secret,
and its token can only read the repository and write issues.
"""

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
REUSABLE = WORKFLOWS / "comment-audit-reusable.yml"
DOGFOOD = WORKFLOWS / "dogfood-comment-audit.yml"
EXAMPLE = ROOT / "examples" / "comment-audit-caller.yml"
GRANT = {"contents": "read", "issues": "write"}


def load(path: Path) -> dict:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    # PyYAML reads the bare `on` key as boolean True.
    data["on"] = data.pop(True)
    return data


def job() -> dict:
    jobs = load(REUSABLE)["jobs"]
    assert list(jobs) == ["file-tickets"]
    return jobs["file-tickets"]


def filing_step() -> dict:
    return next(s for s in job()["steps"] if s.get("name") == "File the audit's tickets")


def test_the_token_reads_the_repository_and_writes_issues_only() -> None:
    for path in (REUSABLE, DOGFOOD, EXAMPLE):
        data = load(path)
        assert data["permissions"] == GRANT, path.name
        for each in data["jobs"].values():
            assert each.get("permissions", GRANT) == GRANT, path.name


def test_it_takes_no_secret_and_runs_no_agent() -> None:
    text = REUSABLE.read_text(encoding="utf-8")
    assert "secrets" not in load(REUSABLE)["on"]["workflow_call"]
    assert "secrets." not in text
    for needle in ("agent-kit stage", "ANTHROPIC", "OPENAI", "GEMINI", "model"):
        assert needle not in "\n".join(s.get("run", "") for s in job()["steps"]), needle


def test_the_kill_switch_skips_the_job() -> None:
    assert job()["if"] == "${{ !inputs.kill_switch }}"


def test_the_checkout_leaves_no_token_behind() -> None:
    checkout = job()["steps"][0]
    assert checkout["uses"].startswith("actions/checkout@")
    assert checkout["with"]["persist-credentials"] is False
    # A manual run from another branch still files tickets about the default one.
    assert checkout["with"]["ref"] == "${{ github.event.repository.default_branch }}"


def test_inputs_reach_the_script_through_the_environment() -> None:
    step = filing_step()
    assert "${{" not in step["run"]
    assert step["env"]["SKILL_DIR"] == "${{ inputs.skill_dir }}"
    assert step["env"]["NEEDS_TRIAGE_LABEL"] == "${{ inputs.needs_triage_label }}"
    assert step["env"]["GH_TOKEN"] == "${{ github.token }}"


def test_each_caller_runs_weekly_and_by_hand() -> None:
    for path in (DOGFOOD, EXAMPLE):
        triggers = load(path)["on"]
        assert "workflow_dispatch" in triggers, path.name
        [schedule] = triggers["schedule"]
        fields = schedule["cron"].split()
        assert fields[2:4] == ["*", "*"] and fields[4].isdigit(), path.name


def test_this_repository_runs_its_own_skill_source() -> None:
    [caller] = load(DOGFOOD)["jobs"].values()
    assert caller["uses"] == "./.github/workflows/comment-audit-reusable.yml"
    assert caller["with"]["skill_dir"] == "skills/comment-audit"
    assert (ROOT / caller["with"]["skill_dir"] / "tickets.mjs").is_file()


def test_a_consumer_gets_no_ticket_about_a_kit_owned_path() -> None:
    lines = (ROOT / "kit-owned-paths.txt").read_text(encoding="utf-8").splitlines()
    entries = [line for line in lines if line and not line.startswith(("#", "format-"))]
    owned = {line.split(" -> ")[-1] for line in entries}
    step = filing_step()
    listed = re.search(r"^ *kit_owned=\(\n(.*?)\n *\)$", step["run"], re.M | re.S)
    assert listed, "the step lists the Kit-owned paths in kit_owned=( ... )"
    assert set(listed.group(1).split()) == owned
    # This repository is their source, so here they are audited.
    assert step["env"]["KIT_REPOSITORY"] == "${{ github.repository == 'mnaimfaizy/agent-kit' }}"


def test_a_skill_dir_outside_the_checkout_is_refused() -> None:
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "step.sh"
        script.write_text(filing_step()["run"], encoding="utf-8", newline="\n")
        for skill_dir in ("/etc", "../elsewhere", "a/../../b", "-r", ""):
            env = {**os.environ, "SKILL_DIR": skill_dir, "NEEDS_TRIAGE_LABEL": "needs-triage"}
            result = subprocess.run([bash, script.as_posix()], capture_output=True, text=True, env=env, cwd=tmp)
            assert result.returncode == 1, f"{skill_dir!r}: {result.stdout}{result.stderr}"
            assert "skill_dir" in result.stdout, skill_dir


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("comment-audit-workflow-contract tests passed")
