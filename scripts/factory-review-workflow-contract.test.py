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
  starts, the reviewer is told the merge gate reads its result, and the publish
  job passes `--factory`, so the Review report says the merge gate decides. The
  severity rule is the Launcher's, in every review's brief (ADR 0054).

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
        assert list(doc["jobs"]) == ["target", "start", "review", "check", "release", "record"], path.name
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


REFUSE = "Refuse a Factory review off the Launcher"


def test_a_factory_review_off_the_launcher_is_refused_before_the_agent_starts() -> None:
    refuse = step(REFUSE)
    # It runs only for the Factory, once the gate passed and the path is not the Launcher.
    assert "inputs.factory" in refuse["if"]
    assert "steps.path.outputs.launcher != 'true'" in refuse["if"]
    assert "steps.gate.outputs.proceed == 'true'" in refuse["if"]
    assert "${{" not in refuse["run"]
    r = subprocess.run(
        [bash(), "-c", refuse["run"]],
        env={**os.environ, "HARNESS": "claude-code"},
        capture_output=True,
        text=True,
        check=False,
    )
    assert r.returncode == 1 and "Factory review needs the Launcher" in r.stdout
    # The one reachable case: the kit's own claude-code review while the trusted commit has no
    # review Stage. The message says so and does not call claude-code itself refused.
    assert "trusted commit has no review Stage" in r.stdout
    assert "set AGENT_KIT_REVIEW_HARNESS to codex, gemini or antigravity" in r.stdout
    assert "or cursor" not in r.stdout
    # It comes after the path is chosen and before the brief, the threads and every agent step.
    names = [s.get("name") for s in load(REUSABLE)["jobs"]["review"]["steps"]]
    assert names.index("Choose how the reviewer runs") < names.index(REFUSE)
    assert names.index(REFUSE) < names.index(BRIEF) < names.index("Run code review (Claude Code)")
    # The settings step is the one stage-settings-contract.test.py pins.
    # The one addition (#679): it reads whether this is the Factory's review, to pick the Launcher.
    assert step(SETTINGS)["env"]["FACTORY"] == "${{ inputs.factory }}"


def test_the_factory_review_caller_defaults_to_claude_code() -> None:
    # #679: like plan and build; both copies resolve the same expression.
    want = "${{ vars.AGENT_KIT_REVIEW_HARNESS || vars.AGENT_KIT_HARNESS || 'claude-code' }}"
    for path in (BLUEPRINT, DOGFOOD):
        review = load(path)["jobs"]["review"]
        assert review["with"]["harness"] == want, path


def test_the_factory_rule_is_in_the_brief_only_for_the_factory() -> None:
    assert step(BRIEF)["env"]["FACTORY"] == "${{ inputs.factory }}"
    run = step(BRIEF)["run"]
    guard = run.index('if [ "${FACTORY:-}" = true ]')
    rule = run.index("FACTORY_RULES")
    assert guard < rule and "the merge gate reads it" in run[rule:]
    # Severity is the result file's field now, in the Launcher's own brief (ADR 0054).
    assert "`nit:`" not in run
    # The rule sits after the Launcher's own rules, so today's text is untouched.
    assert run.index("LAUNCHER_RULES") < guard
    assert run.index("<<'FACTORY_RULES'") < run.rindex("FACTORY_RULES\n")


def test_the_publish_job_passes_factory_only_for_the_factory() -> None:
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
            script.write_text(
                "set -euo pipefail\nPR=7 HEAD_SHA=h OUT=o HARNESS=codex RUN_URL=u\n" + fragment, encoding="utf-8"
            )
            env = {**os.environ, "PATH": f"{node.parent}:{os.environ['PATH']}", "FACTORY": factory}
            env.update({"PR": "7", "HEAD_SHA": "h", "OUT": "o", "HARNESS": "codex", "RUN_URL": "u"})
            r = subprocess.run(
                [bash(), script.as_posix()], env=env, cwd=root, capture_output=True, text=True, check=False
            )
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
