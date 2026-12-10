"""Contract for the Factory's security Stage on the Workflow engine (#511, ADR 0035):

- the `factory-security` Caller wraps the security audit reusable with
  `factory: true` in four jobs (target, start, security, check): the Stage check
  is written by jobs that hold `statuses: write` and run no agent, and the
  reusable's job is granted no more than it asks for;
- the Caller hands the check only the audit job's result and its bare verdict
  output, never a count, a severity or a link;
- the reusable takes the Factory only behind an input that is off by default
  (its own contract suites, security-audit-contract.test.py and
  security-audit-launcher-contract.test.py, hold today's behavior);
- the blueprint and the dogfood Caller are the same workflow, but for the header
  and the reusable's ref.
"""

import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
REUSABLE = WORKFLOWS / "security-audit-reusable.yml"
BLUEPRINT = ROOT / "examples" / "factory" / "factory-security.yml"
DOGFOOD = WORKFLOWS / "factory-security.yml"
CLI_PACKAGE = ROOT / "cli" / "package.json"
WRITERS = {"start", "check"}
COMMANDS = {"target": "security-target", "start": "security-start", "check": "security-check"}


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def triggers(doc: dict) -> dict:
    # PyYAML reads the bare key `on` as the boolean True.
    return doc[True] if True in doc else doc["on"]


def test_the_factory_input_is_off_by_default() -> None:
    inputs = triggers(load(REUSABLE))["workflow_call"]["inputs"]
    assert inputs["factory"]["type"] == "boolean" and inputs["factory"]["default"] is False
    assert inputs["factory"]["required"] is False


def test_the_callers_wrap_the_audit_in_four_jobs_with_the_factory_input() -> None:
    version = json.loads(CLI_PACKAGE.read_text(encoding="utf-8"))["version"]
    expected = {
        BLUEPRINT: f"mnaimfaizy/agent-kit/.github/workflows/security-audit-reusable.yml@v{version}",
        DOGFOOD: "./.github/workflows/security-audit-reusable.yml",
    }
    for path, uses in expected.items():
        doc = load(path)
        assert list(doc["jobs"]) == ["target", "start", "security", "check", "release", "record"], path.name
        assert doc["permissions"] == {"contents": "read"}
        security = doc["jobs"]["security"]
        assert security["uses"] == uses, path.name
        assert security["needs"] == ["target", "start"]
        with_ = security["with"]
        assert with_["factory"] is True
        assert with_["mode"] == "pr"
        assert with_["kill_switch"] == "${{ vars.AGENT_KIT_FACTORY_ENABLED != 'true' }}"
        assert with_["trigger_label"] == ""
        for name in ("pr_number", "head_sha", "base_sha", "base_ref"):
            assert with_[name] == "${{ needs.target.outputs." + name + " }}", name
        # No email: a notice would carry detail outside the private advisory.
        assert "notify_email" not in with_
        # The reusable's job requests these, and the Caller grants no more.
        assert security["permissions"] == {
            "contents": "read",
            "pull-requests": "write",
            "security-events": "write",
        }
        reusable = triggers(load(REUSABLE))["workflow_call"]
        assert set(with_) <= set(reusable["inputs"]), set(with_) - set(reusable["inputs"])
        assert set(security["secrets"]) <= set(reusable["secrets"])
        assert security["secrets"]["advisories_token"] == "${{ secrets.AGENT_KIT_ADVISORIES_TOKEN }}"
        assert "result" in reusable["outputs"]


def test_only_the_two_status_jobs_hold_statuses_write_and_no_agent_runs_in_them() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        doc = load(path)
        for name, job in doc["jobs"].items():
            granted = job.get("permissions", {})
            assert (granted.get("statuses") == "write") == (name in WRITERS), (path.name, name)
            assert granted.get("statuses") != "write" or "uses" not in job, name
        for name, command in COMMANDS.items():
            script = " ".join(s.get("run", "") for s in doc["jobs"][name]["steps"])
            assert f"agent-factory/sweep.mjs {command} " in script, name
            assert "stage audit" not in script and "claude" not in script
        # The check runs whatever the audit did, so one that could not run is held.
        check_if = doc["jobs"]["check"]["if"]
        assert "always()" in check_if and "needs.target.result == 'success'" in check_if
        # The Kill switch holds the whole run: only `target` is gated, the rest need it.
        assert "AGENT_KIT_FACTORY_ENABLED == 'true'" in doc["jobs"]["target"]["if"]
        # The bundle is the default branch's, never the pull request's.
        for name in COMMANDS:
            checkout = doc["jobs"][name]["steps"][0]
            assert checkout["with"]["ref"] == "${{ github.event.repository.default_branch }}"
            assert checkout["with"]["persist-credentials"] is False


def test_both_callers_default_the_audits_harness_to_claude_code() -> None:
    expected = "${{ vars.AGENT_KIT_FACTORY_SECURITY_HARNESS || 'claude-code' }}"
    for path in (BLUEPRINT, DOGFOOD):
        jobs = load(path)["jobs"]
        assert jobs["security"]["with"]["harness"] == expected, path.name
        limits = next(s for s in jobs["target"]["steps"] if s.get("id") == "limits")
        assert limits["env"]["HARNESS"] == expected, path.name
        assert "'codex'" not in path.read_text(encoding="utf-8"), path.name


def test_the_check_job_learns_only_the_job_result_and_the_bare_verdict() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        env = load(path)["jobs"]["check"]["steps"][-1]["env"]
        assert env["AUDIT_JOB_RESULT"] == "${{ needs.security.result }}"
        assert env["AUDIT_RESULT"] == "${{ needs.security.outputs.result }}"
        assert set(env) == {"GH_TOKEN", "HEAD_SHA", "AUDIT_JOB_RESULT", "AUDIT_RESULT", "REFUSED"}


def test_untrusted_values_reach_the_shell_only_through_env() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        for name, job in load(path)["jobs"].items():
            for s in job.get("steps", []):
                assert "${{" not in s.get("run", ""), (path.name, name)


def test_the_dogfood_caller_is_the_blueprint() -> None:
    blueprint, dogfood = load(BLUEPRINT), load(DOGFOOD)
    assert dogfood["name"] == blueprint["name"] == "factory-security"
    local = "./.github/workflows/security-audit-reusable.yml"
    assert dogfood["jobs"]["security"].pop("uses") == local
    # Agent-kit reads the skill from its source, not through the .claude/skills
    # link (ADR 0049); a Consumer's blueprint keeps the reusable's default.
    assert dogfood["jobs"]["security"]["with"].pop("skill_dir") == "skills/security-audit"
    assert "skill_dir" not in blueprint["jobs"]["security"]["with"]
    assert (
        blueprint["jobs"]["security"]
        .pop("uses")
        .endswith("/security-audit-reusable.yml@v" + json.loads(CLI_PACKAGE.read_text(encoding="utf-8"))["version"])
    )
    assert dogfood == blueprint


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("factory-security-workflow-contract tests passed")
