"""Contract for the Factory's security Stage on the Workflow engine (#511, ADR 0035):

- the `factory-security` Caller wraps the security audit reusable with
  `factory: true` in five jobs (target, start, security, publish, check): the
  Stage check is written by jobs that hold `statuses: write` and run no agent,
  and the reusable's job is granted no more than it asks for;
- the `publish` job alone mints the App's token, with Contents write and nothing
  else (so never Workflows), only after the patch was checked, and no agent and
  no pull request code runs in it (ADR 0055);
- the Caller hands the check only the audit job's result, its bare verdict
  output and whether the fix was pushed, never a count, a severity or a link;
- the reusable takes the Factory only behind an input that is off by default
  (its own contract suites, security-audit-contract.test.py and
  security-audit-launcher-contract.test.py, hold today's behavior);
- the blueprint and the dogfood Caller are the same workflow, but for the header
  and the reusable's ref.
"""

import json
import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
REUSABLE = WORKFLOWS / "security-audit-reusable.yml"
BLUEPRINT = ROOT / "examples" / "factory" / "factory-security.yml"
DOGFOOD = WORKFLOWS / "factory-security.yml"
CLI_PACKAGE = ROOT / "cli" / "package.json"
SURFACE = json.loads(
    (ROOT / "scripts" / "fixtures" / "security-advisory" / "workflow-call-surface.json").read_text(encoding="utf-8")
)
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


def test_the_callers_wrap_the_audit_with_the_factory_input() -> None:
    version = json.loads(CLI_PACKAGE.read_text(encoding="utf-8"))["version"]
    expected = {
        BLUEPRINT: f"mnaimfaizy/agent-kit/.github/workflows/security-audit-reusable.yml@v{version}",
        DOGFOOD: "./.github/workflows/security-audit-reusable.yml",
    }
    for path, uses in expected.items():
        doc = load(path)
        jobs = ["target", "start", "security", "publish", "check", "release", "record"]
        assert list(doc["jobs"]) == jobs, path.name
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
        # Only keys of the reusable's snapshot, which security-audit-contract.test.py holds it to.
        surface = SURFACE["security-audit-reusable.yml"]
        assert set(with_) <= set(surface["inputs"]), set(with_) - set(surface["inputs"])
        assert set(security["secrets"]) <= set(surface["secrets"]), set(security["secrets"]) - set(surface["secrets"])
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


def mints(job: dict) -> list[dict]:
    return [s for s in job.get("steps", []) if "create-github-app-token" in s.get("uses", "")]


def test_the_app_token_is_the_publish_jobs_alone_with_contents_write_and_nothing_else() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        doc = load(path)
        assert [name for name, job in doc["jobs"].items() if mints(job)] == ["publish"], path.name
        [mint] = mints(doc["jobs"]["publish"])
        # Only the permission named is granted: no `workflows`, so GitHub refuses a workflow file.
        assert mint["with"] == {
            "client-id": "${{ vars.AGENT_KIT_APP_ID }}",
            "private-key": "${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}",
            "permission-contents": "write",
        }
        assert mint["if"] == "steps.patch.outputs.verdict == 'fixed'"
        publish = doc["jobs"]["publish"]
        assert publish["environment"] == "factory-publish"
        assert publish["permissions"] == {"contents": "read", "issues": "write", "pull-requests": "write"}


def test_no_agent_and_no_pull_request_code_runs_in_the_job_that_holds_the_token() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        publish = load(path)["jobs"]["publish"]
        assert "uses" not in publish
        actions = [s["uses"].split("@")[0] for s in publish["steps"] if "uses" in s]
        assert actions == [
            "actions/checkout",
            "actions/download-artifact",
            "actions/create-github-app-token",
        ], path.name
        checkout = publish["steps"][0]["with"]
        assert checkout["ref"] == "${{ github.event.repository.default_branch }}"
        for step in publish["steps"]:
            run = step.get("run", "")
            assert "stage audit" not in run and "claude" not in run and "npm" not in run, run
            # Every command is the Kit-owned bundle's, from the default branch.
            if "node " in run:
                assert run.startswith("node .github/agent-factory/sweep.mjs security-"), run
        assert not any("CLAUDE" in k or "API_KEY" in k for s in publish["steps"] for k in s.get("env", {}))


def test_the_patch_is_checked_before_a_token_exists_and_the_advisory_marked_only_after_the_push() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        publish = load(path)["jobs"]["publish"]
        assert publish["needs"] == ["target", "security"]
        assert """contains(fromJSON('["fixed","suggest"]'), needs.security.outputs.result)""" in publish["if"]
        assert "needs.security.result == 'success'" in publish["if"]
        assert "AGENT_KIT_FACTORY_ENABLED == 'true'" in publish["if"]
        steps = publish["steps"]
        at = {key: i for i, s in enumerate(steps) for key in ("patch", "app-token", "push") if s.get("id") == key}
        assert at["patch"] < at["app-token"] < at["push"], path.name
        mark = next(i for i, s in enumerate(steps) if "security-fix-mark" in s.get("run", ""))
        assert mark > at["push"]
        assert steps[mark]["if"] == "steps.push.outputs.pushed == 'true'"
        assert steps[mark]["env"]["GH_TOKEN"] == "${{ secrets.AGENT_KIT_ADVISORIES_TOKEN }}"
        holders = [s for s in steps if "app-token.outputs.token" in str(s.get("env", {}))]
        assert [s["id"] for s in holders] == ["push"]
        assert publish["outputs"] == {"pushed": "${{ steps.push.outputs.pushed }}"}


def test_both_callers_default_the_audits_harness_to_claude_code() -> None:
    expected = "${{ vars.AGENT_KIT_FACTORY_SECURITY_HARNESS || 'claude-code' }}"
    for path in (BLUEPRINT, DOGFOOD):
        jobs = load(path)["jobs"]
        assert jobs["security"]["with"]["harness"] == expected, path.name
        limits = next(s for s in jobs["target"]["steps"] if s.get("id") == "limits")
        assert limits["env"]["HARNESS"] == expected, path.name
        assert "'codex'" not in path.read_text(encoding="utf-8"), path.name


def test_the_check_job_learns_only_the_job_result_the_bare_verdict_and_the_push() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        env = load(path)["jobs"]["check"]["steps"][-1]["env"]
        assert env["AUDIT_JOB_RESULT"] == "${{ needs.security.result }}"
        assert env["AUDIT_RESULT"] == "${{ needs.security.outputs.result }}"
        assert env["FIX_PUSHED"] == "${{ needs.publish.outputs.pushed }}"
        assert set(env) == {"GH_TOKEN", "HEAD_SHA", "AUDIT_JOB_RESULT", "AUDIT_RESULT", "FIX_PUSHED", "REFUSED"}
        assert load(path)["jobs"]["check"]["needs"] == ["target", "security", "publish"]


# Region names differ between sites, so a Resolver region's marker lines are
# left out of the comparison and every other line is compared.
RESOLVER_MARKER = re.compile(r"^ *# /?generated:cli-resolver:[a-z]+(?:-[a-z]+)*\n", re.M)


def without_markers(value):
    if isinstance(value, str):
        return RESOLVER_MARKER.sub("", value)
    if isinstance(value, dict):
        return {k: without_markers(v) for k, v in value.items()}
    if isinstance(value, list):
        return [without_markers(v) for v in value]
    return value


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
    assert without_markers(dogfood) == without_markers(blueprint)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("factory-security-workflow-contract tests passed")
