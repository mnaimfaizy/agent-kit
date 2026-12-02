"""Contract for the Factory's review Stage on the Workflow engine (#509, ADRs 0011, 0035):

- the `factory-review` Caller wraps the review reusable with `factory: true`
  in four jobs (target, start, review, check): the Stage check is written by
  jobs that hold `statuses: write` and run no agent, and the reusable's own
  jobs are granted no more than they ask for;
- the reusable takes the Factory only behind an input that is off by default,
  so a run without it keeps today's steps (its own contract suites,
  review-launcher-workflow-contract.test.py and
  review-report-workflow-contract.test.py, pass unchanged);
- with the input on, a harness on claude-code-action is refused before the agent
  starts, the reviewer is told to start a nit with `nit:`, and the publish job
  asks for the Review report's strict header.

Two seams: each workflow parsed as YAML, and a step's own script run under bash.
"""

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
REUSABLE = WORKFLOWS / "agent-review-reusable.yml"
BLUEPRINT = ROOT / "examples" / "factory" / "factory-review.yml"
DOGFOOD = WORKFLOWS / "factory-review.yml"
CLI_PACKAGE = ROOT / "cli" / "package.json"
SETTINGS = "Check the harness, model, effort and credential"
BRIEF = "Build review brief"
PUBLISH = "Publish the review"
WRITERS = {"start", "check"}


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def triggers(doc: dict) -> dict:
    # PyYAML reads the bare key `on` as the boolean True.
    return doc[True] if True in doc else doc["on"]


def step(name: str, job: str = "review") -> dict:
    return next(s for s in load(REUSABLE)["jobs"][job]["steps"] if s.get("name") == name)


def bash() -> str:
    path = shutil.which("bash")
    assert path, "bash is required to run step scripts"
    return path


def test_the_factory_input_is_off_by_default() -> None:
    inputs = triggers(load(REUSABLE))["workflow_call"]["inputs"]
    assert inputs["factory"]["type"] == "boolean" and inputs["factory"]["default"] is False
    assert inputs["factory"]["required"] is False


def test_the_callers_wrap_the_reusable_in_four_jobs_with_the_factory_input() -> None:
    version = json.loads(CLI_PACKAGE.read_text(encoding="utf-8"))["version"]
    expected = {
        BLUEPRINT: f"mnaimfaizy/agent-kit/.github/workflows/agent-review-reusable.yml@v{version}",
        DOGFOOD: "./.github/workflows/agent-review-reusable.yml",
    }
    for path, uses in expected.items():
        doc = load(path)
        assert list(doc["jobs"]) == ["target", "start", "review", "check"], path.name
        assert doc["permissions"] == {"contents": "read"}
        review = doc["jobs"]["review"]
        assert review["uses"] == uses, path.name
        assert review["needs"] == ["target", "start"]
        with_ = review["with"]
        assert with_["factory"] is True
        assert with_["kill_switch"] == "${{ vars.AGENT_KIT_FACTORY_ENABLED != 'true' }}"
        assert with_["trigger_label"] == ""
        assert with_["issue_number"] == "${{ inputs.issue }}"
        for name in ("pr_number", "head_sha", "base_sha", "base_ref"):
            assert with_[name] == "${{ needs.target.outputs." + name + " }}", name
        # The Factory hands nothing off: the Dispatcher decides what a failed review means.
        assert "response_mode" not in with_ and "response_workflow" not in with_
        # The reusable's jobs request these, and the Caller grants no more.
        assert review["permissions"] == {
            "contents": "read",
            "issues": "read",
            "pull-requests": "write",
            "actions": "write",
        }
        called = set(review["secrets"])
        offered = set(triggers(load(REUSABLE))["workflow_call"]["secrets"])
        assert called <= offered, called - offered
        # The planner marker is a prefix of the factory's numbered plan comment.
        assert with_["planner_marker"] == "<!-- agent-kit-plan"


def test_only_the_two_status_jobs_hold_statuses_write_and_no_agent_runs_in_them() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        doc = load(path)
        for name, job in doc["jobs"].items():
            granted = job.get("permissions", {})
            assert (granted.get("statuses") == "write") == (name in WRITERS), (path.name, name)
            assert granted.get("statuses") != "write" or "uses" not in job, name
        for name in WRITERS:
            script = " ".join(s.get("run", "") for s in doc["jobs"][name]["steps"])
            assert "agent-factory/sweep.mjs review-" in script, name
            assert "stage review" not in script and "claude" not in script
        # The check runs whatever the review did, so a Stage with no report is an `error`.
        check_if = doc["jobs"]["check"]["if"]
        assert "always()" in check_if and "needs.target.result == 'success'" in check_if
        # The Kill switch holds the whole run: only `target` is gated, the rest need it.
        assert "AGENT_KIT_FACTORY_ENABLED == 'true'" in doc["jobs"]["target"]["if"]
        # The bundle is the default branch's, never the pull request's.
        for name in ("target", "start", "check"):
            checkout = doc["jobs"][name]["steps"][0]
            assert checkout["with"]["ref"] == "${{ github.event.repository.default_branch }}"
            assert checkout["with"]["persist-credentials"] is False


def run_settings(factory: str, harness: str) -> subprocess.CompletedProcess:
    env = {
        **os.environ,
        "HARNESS": harness,
        "MODEL": "",
        "EFFORT": "",
        "EFFORT_INHERITED": "false",
        "MODEL_INHERITED": "false",
        "HAS_OAUTH_TOKEN": "false",
        "HAS_API_KEY": "false",
        "HAS_OPENAI_KEY": "false",
        "HAS_GEMINI_KEY": "false",
        "HAS_CURSOR_KEY": "false",
        "IS_FORK": "true",
        "KIT_REPOSITORY": "false",
        "FACTORY": factory,
    }
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        script = root / "step.sh"
        script.write_text(step(SETTINGS)["run"], encoding="utf-8")
        env["GITHUB_OUTPUT"] = str(root / "out.txt")
        env["GITHUB_STEP_SUMMARY"] = str(root / "summary.md")
        (root / "out.txt").write_text("", encoding="utf-8")
        return subprocess.run(
            [bash(), script.as_posix()], env=env, cwd=root, capture_output=True, text=True, check=False
        )


def test_a_factory_review_on_claude_code_action_is_refused_before_the_agent_starts() -> None:
    assert step(SETTINGS)["env"]["FACTORY"] == "${{ inputs.factory }}"
    refused = run_settings("true", "claude-code")
    assert refused.returncode == 1
    assert "Factory review needs the Launcher" in refused.stdout
    # The Launcher harnesses are not refused for it, and today's run is not either.
    for factory, harness in (("true", "codex"), ("true", "gemini"), ("true", "cursor"), ("false", "claude-code")):
        r = run_settings(factory, harness)
        assert "Factory review needs the Launcher" not in r.stdout + r.stderr, (factory, harness)


def test_the_nit_rule_is_in_the_brief_only_for_the_factory() -> None:
    assert step(BRIEF)["env"]["FACTORY"] == "${{ inputs.factory }}"
    run = step(BRIEF)["run"]
    guard = run.index('if [ "${FACTORY:-}" = true ]')
    rule = run.index("FACTORY_RULES")
    assert guard < rule and run.count("`nit:`") == 1
    # The rule sits after the Launcher's own rules, so today's text is untouched.
    assert run.index("LAUNCHER_RULES") < guard
    assert run.index("<<'FACTORY_RULES'") < run.rindex("FACTORY_RULES\n")


def test_the_publish_job_asks_for_the_header_only_for_the_factory() -> None:
    publish = step(PUBLISH, "publish")
    assert publish["env"]["FACTORY"] == "${{ inputs.factory }}"
    run = publish["run"]
    assert "${{" not in run
    start = run.index("FACTORY_ARGS=()")
    fragment = run[start:]
    for factory, want in (("true", " --factory"), ("false", "")):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            node = root / "bin" / "node"
            node.parent.mkdir()
            node.write_text(f'#!/bin/sh\necho "$@" > {root}/calls\n', encoding="utf-8")
            node.chmod(0o755)
            script = root / "step.sh"
            script.write_text("set -euo pipefail\nPR=7 HEAD_SHA=h OUT=o HARNESS=codex RUN_URL=u\n" + fragment, encoding="utf-8")
            env = {**os.environ, "PATH": f"{node.parent}:{os.environ['PATH']}", "FACTORY": factory}
            env.update({"PR": "7", "HEAD_SHA": "h", "OUT": "o", "HARNESS": "codex", "RUN_URL": "u"})
            r = subprocess.run([bash(), script.as_posix()], env=env, cwd=root, capture_output=True, text=True, check=False)
            assert r.returncode == 0, r.stdout + r.stderr
            args = (root / "calls").read_text(encoding="utf-8").strip()
            assert args.endswith("--run-url u" + want), (factory, args)
    # Without the input today's command line is the one the launcher contract pins.
    assert "node .github/agent-runtime/review-threads.mjs publish" in run


def test_the_header_is_written_in_the_publish_job_that_ran_no_agent() -> None:
    doc = load(REUSABLE)
    assert doc["jobs"]["publish"]["permissions"] == {"contents": "read", "pull-requests": "write"}
    # The reusable gains no permission for the Factory: statuses are the Caller's own jobs.
    for name, job in doc["jobs"].items():
        assert "statuses" not in job.get("permissions", {}), name
    assert "statuses" not in doc["permissions"]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("factory-review-workflow-contract tests passed")
