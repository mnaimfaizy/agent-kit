"""Contract for the plan Stage on the Launcher in agent-plan-reusable.yml
(#466, ADRs 0024 to 0028): `codex` and `gemini` run `agent-kit stage plan` in a
sandbox, and so does `claude-code` in Agent-kit's own repository, as a Proving
run; a Consumer on `claude-code` stays on claude-code-action; and the plan
comment is posted by a trusted step from the Stage result, in a job where no
agent ran.

Two seams: the workflow parsed as YAML, and a step's own script, run under bash.
"""

import hashlib
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
WORKFLOW = WORKFLOWS / "agent-plan-reusable.yml"
REVIEW = WORKFLOWS / "agent-review-reusable.yml"
CALLER = ROOT / "examples" / "plan-implement-review-caller.yml"
LAUNCH = "Run planner (agent-kit stage plan)"
ON_LAUNCHER = "steps.path.outputs.launcher == 'true'"
OFF_LAUNCHER = "steps.path.outputs.launcher != 'true'"
ACTION_STEPS = (
    "Stage read-confinement hook outside the workspace",
    "Install Bun (pinned, checksum-verified)",
    "Run planner (Claude Code)",
    "Verify read-confinement hook unchanged",
)
LAUNCHER_STEPS = (
    "Post the status comment",
    "Install gVisor (pinned, checksum-verified)",
    "Set up Node",
    "Install the agent-kit CLI (pinned)",
    LAUNCH,
)


def workflow(path: Path = WORKFLOW) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def steps(job: str = "plan") -> list[dict]:
    return workflow()["jobs"][job]["steps"]


def step(name: str, job: str = "plan") -> dict:
    return next(s for s in steps(job) if s.get("name") == name)


def bash() -> str:
    path = shutil.which("bash")
    assert path, "bash is required to run step scripts"
    return path


def test_each_path_runs_only_its_own_steps() -> None:
    for name in ACTION_STEPS:
        assert step(name)["if"] == OFF_LAUNCHER, name
    for name in LAUNCHER_STEPS:
        assert step(name)["if"] == ON_LAUNCHER, name
    names = [s.get("name") for s in steps()]
    assert names.index("Choose how the planner runs") < names.index("Post the status comment") < names.index(LAUNCH)
    # The label is consumed on either path, however the run ends.
    assert step("Consume trigger label")["if"] == "always()"


def commands(run: str) -> list[str]:
    """A step script's lines, without its comments."""
    lines = (line.strip() for line in run.splitlines())
    return [line for line in lines if not line.startswith("#")]


def test_the_installs_are_the_reviews_own() -> None:
    review = yaml.safe_load(REVIEW.read_text(encoding="utf-8"))["jobs"]["review"]["steps"]
    for name in ("Install gVisor (pinned, checksum-verified)", "Set up Node"):
        theirs = next(s for s in review if s.get("name") == name)
        ours = step(name)
        assert {k: v for k, v in ours.items() if k != "if"} == {k: v for k, v in theirs.items() if k != "if"}, name
    ours = step("Install the agent-kit CLI (pinned)")["run"]
    theirs = next(s for s in review if s.get("name") == "Install the agent-kit CLI (pinned)")["run"]
    assert commands(ours) == commands(theirs)


def test_the_launcher_path_plans_on_the_default_branch() -> None:
    checkout = next(s for s in steps() if s.get("uses", "").startswith("actions/checkout@"))["with"]
    assert checkout["persist-credentials"] is False
    assert checkout["ref"] == (
        "${{ steps.settings.outputs.launcher == 'true' && github.event.repository.default_branch || '' }}"
    )


def test_the_launcher_step_runs_the_stage_on_the_prepared_brief() -> None:
    launch = step(LAUNCH)
    run = launch["run"]
    assert '"$AGENT_KIT" stage plan "${args[@]}"' in run
    for flag in ('--brief "$GITHUB_WORKSPACE/planner-brief.md"', '--trusted-ref "$TRUSTED_SHA"'):
        assert flag in run, flag
    assert launch["env"]["TRUSTED_SHA"] == "${{ steps.path.outputs.trusted_sha }}"
    for var in ("ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "GEMINI_API_KEY"):
        assert launch["env"][var] == "${{ secrets." + var.lower() + " }}", var
    assert not [k for k in launch["env"] if k in ("GH_TOKEN", "GITHUB_TOKEN")]
    assert "id-token" not in WORKFLOW.read_text(encoding="utf-8")
    # No tool list applies there, and the log says so in one fixed line.
    assert "No tool list applies on the Launcher path" in run
    assert "allowedTools" not in run
    # Only a completed run's result leaves the job, and no transcript does.
    assert run.index('if [ "$code" != 0 ]; then exit "$code"; fi') < run.index('echo "result_')
    assert "upload-artifact" not in WORKFLOW.read_text(encoding="utf-8")


def test_the_publish_job_holds_no_agent_and_only_trusted_code() -> None:
    jobs = workflow()["jobs"]
    publish = jobs["publish"]
    assert publish["needs"] == "plan"
    assert publish["permissions"] == {"contents": "read", "issues": "write"}
    assert "always()" in publish["if"] and "needs.plan.outputs.launcher == 'true'" in publish["if"]
    assert "!inputs.kill_switch" in publish["if"]
    uses = [s["uses"].split("@")[0] for s in publish["steps"] if "uses" in s]
    assert uses == ["actions/checkout"]
    checkout = publish["steps"][0]["with"]
    assert checkout["ref"] == "${{ needs.plan.outputs.trusted_sha }}"
    assert checkout["persist-credentials"] is False
    text = yaml.safe_dump(publish)
    assert "secrets." not in text and "stage plan" not in text and "claude-code-action" not in text
    assert jobs["plan"]["outputs"]["trusted_sha"] == "${{ steps.path.outputs.trusted_sha }}"


def test_publish_runs_only_for_a_completed_plan_with_the_job_token() -> None:
    publish = step("Publish the plan", "publish")
    assert publish["if"] == "needs.plan.result == 'success' && needs.plan.outputs.stage_code == '0'"
    assert publish["env"]["GH_TOKEN"] == "${{ github.token }}"
    assert publish["env"]["MARKER"] == "${{ inputs.planner_marker }}"
    run = publish["run"]
    assert "node .github/agent-runtime/plan-comment.mjs publish" in run
    # Agent text reaches the script as files alone, never the script's text.
    assert "${{" not in run
    finish = step("Edit the status comment to the outcome", "publish")
    assert finish["if"] == "${{ always() && needs.plan.outputs.status_comment != '' }}"
    assert finish["env"]["PUBLISHED"] == "${{ steps.publish.outcome }}"
    assert finish["env"]["STAGE_CODE"] == "${{ needs.plan.outputs.stage_code }}"


def test_both_issue_publish_routes_use_the_same_triage_contract() -> None:
    direct = step("Post trusted plan comment")
    launcher = step("Publish the plan", "publish")
    planner = step("Run planner (Claude Code)")
    assert planner["id"] == "claude"
    assert direct["if"] == "steps.path.outputs.launcher != 'true' && steps.claude.outputs.conclusion == 'success'"
    assert "git " not in direct["run"]
    names = [s.get("name") for s in steps()]
    assert names.index("Choose how the planner runs") < names.index("Run planner (Claude Code)")
    assert 'node "$PUBLISHER" publish' in direct["run"]
    assert direct["env"]["PUBLISHER_SHA256"] == "${{ steps.path.outputs.publisher_sha256 }}"
    assert "## Agent plan: questions" in step("Build planner brief with fenced untrusted issue text")["run"]
    inputs = workflow()[True]["workflow_call"]["inputs"]
    dogfood = workflow(WORKFLOWS / "dogfood-agent-pipeline.yml")["jobs"]["plan"]["with"]
    for flag, env in (
        ("needs-triage", "NEEDS_TRIAGE"),
        ("needs-info", "NEEDS_INFO"),
        ("ready-for-agent", "READY_FOR_AGENT"),
        ("ready-for-human", "READY_FOR_HUMAN"),
        ("wontfix", "WONTFIX"),
    ):
        key = f"{env.lower()}_label"
        assert inputs[key]["default"] == flag
        assert key not in dogfood
        for publish in (direct, launcher):
            assert publish["env"][env] == f"${{{{ inputs.{key} }}}}"
            assert f'"--{flag}=${env}"' in publish["run"]


def test_a_result_at_its_cap_crosses_in_parts_a_variable_can_hold() -> None:
    # Linux refuses one environment string over 131072 bytes.
    launch = step(LAUNCH)["run"]
    assert 'echo "result_$part=${encoded:$((part * 100000)):100000}"' in launch
    publish = step("Publish the plan", "publish")
    outputs = workflow()["jobs"]["plan"]["outputs"]
    for part in range(4):
        assert outputs[f"result_{part}"] == f"${{{{ steps.launch.outputs.result_{part} }}}}"
        assert publish["env"][f"RESULT_{part}"] == f"${{{{ needs.plan.outputs.result_{part} }}}}"
    assert '"$RESULT_0" "$RESULT_1" "$RESULT_2" "$RESULT_3" | base64 -d' in publish["run"]
    # The four parts hold the base64 of a file at the 256 KiB cap.
    assert 4 * 100000 >= 4 * ((256 * 1024 + 2) // 3)


def test_the_example_grants_what_the_jobs_request() -> None:
    caller = workflow(CALLER)
    granted = caller["jobs"]["plan"].get("permissions") or caller["permissions"]
    for job in workflow()["jobs"].values():
        for scope, level in job["permissions"].items():
            assert granted[scope] in (level, "write"), scope


def run_choice(
    harness: str, launcher: str = "true", has_stage: bool = True, has_script: bool = True
) -> tuple[subprocess.CompletedProcess, dict[str, str]]:
    """Run the path step with the Git objects for the checkout stubbed out."""
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "step.sh"
        fakes = (
            "git() {\n"
            '  if [ "$1" = rev-parse ]; then echo ' + "c" * 40 + "; return 0; fi\n"
            '  if [ "$1" = show ]; then echo "trusted publisher"; return 0; fi\n'
            '  case "$3" in\n'
            f"    *cli/src/stage/plan.mjs) return {0 if has_stage else 1} ;;\n"
            f"    *plan-comment.mjs) return {0 if has_script else 1} ;;\n"
            "  esac\n"
            "  return 99\n"
            "}\n"
        )
        script.write_text(fakes + step("Choose how the planner runs")["run"], encoding="utf-8", newline="\n")
        output = Path(tmp) / "github_output"
        output.write_text("", encoding="utf-8")
        env = {
            **os.environ,
            "LAUNCHER": launcher,
            "HARNESS": harness,
            "GITHUB_OUTPUT": output.as_posix(),
            "GITHUB_STEP_SUMMARY": (Path(tmp) / "summary").as_posix(),
            "RUNNER_TEMP": Path(tmp).as_posix(),
        }
        result = subprocess.run(
            [bash(), script.as_posix()], env=env, capture_output=True, text=True, encoding="utf-8", check=False
        )
        publisher = Path(tmp) / "plan-comment.mjs"
        result.publisher = publisher.read_text(encoding="utf-8") if publisher.exists() else None
        if publisher.exists():
            publisher.chmod(0o644)
        summary = Path(tmp) / "summary"
        result.summary = summary.read_text(encoding="utf-8") if summary.exists() else ""
        return result, dict(line.split("=", 1) for line in output.read_text(encoding="utf-8").splitlines())


def test_the_kits_claude_code_plan_waits_for_the_trusted_commit_to_hold_the_stage() -> None:
    for has_stage in (True, False):
        r, out = run_choice("claude-code", has_stage=has_stage)
        assert r.returncode == 0, r.stdout + r.stderr
        expected = {"launcher": str(has_stage).lower(), "trusted_sha": "c" * 40}
        if not has_stage:
            expected["publisher_sha256"] = hashlib.sha256(b"trusted publisher\n").hexdigest()
        assert out == expected
    # A Consumer on claude-code stays on the action, whatever the commit holds.
    r, out = run_choice("claude-code", launcher="false")
    assert r.returncode == 0 and out["launcher"] == "false", r.stdout
    assert r.publisher == "trusted publisher\n"
    launched, _ = run_choice("codex")
    assert launched.publisher is None


def test_the_fallback_to_the_action_warns_of_the_documented_level() -> None:
    r, _ = run_choice("claude-code", has_stage=False)
    warning = "claude-code is at Support Level documented for the plan Stage: no run of it has been recorded."
    assert f"::warning title=Support Level documented::{warning}" in r.stdout
    assert "Harness: `claude-code` · Support Level: `documented` · Proving run: no" in r.summary
    assert f"> [!WARNING]\n> {warning}" in r.summary
    r, _ = run_choice("claude-code")
    assert "Support Level" not in r.stdout + r.summary


def run_direct_publish(
    publisher: str | None, expected_hash: str, *, publish_exit: int = 0, kind: str = ""
) -> subprocess.CompletedProcess:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        if publisher is not None:
            (root / "plan-comment.mjs").write_text(publisher, encoding="utf-8", newline="\n")
        (root / "agent-plan.md").write_text("## Agent plan\nExample plan.\n", encoding="utf-8")
        output = root / "github_output"
        output.touch()
        script = root / "step.sh"
        fakes = (
            'node() { echo "publisher called"; '
            'if [ -n "$PUBLISH_KIND" ]; then echo "kind=$PUBLISH_KIND" >> "$GITHUB_OUTPUT"; fi; '
            'return "$PUBLISH_EXIT"; }\n'
            'gh() { printf "gh called: %s\\n" "$*"; }\n'
        )
        publish = step("Post trusted plan comment")
        script.write_text(fakes + publish["run"], encoding="utf-8", newline="\n")
        env = {
            **os.environ,
            **dict.fromkeys(publish["env"], "test"),
            "GITHUB_REPOSITORY": "o/r",
            "GITHUB_OUTPUT": output.as_posix(),
            "PUBLISHER_SHA256": expected_hash,
            "PUBLISH_EXIT": str(publish_exit),
            "PUBLISH_KIND": kind,
            "RUNNER_TEMP": root.as_posix(),
            "GITHUB_WORKSPACE": root.as_posix(),
        }
        return subprocess.run(
            [bash(), script.as_posix()], env=env, cwd=root, capture_output=True, text=True, check=False
        )


def test_direct_publish_checks_the_staged_publisher_before_writing() -> None:
    good = hashlib.sha256(b"trusted publisher\n").hexdigest()
    for contents, expected_hash, publishes in (
        ("trusted publisher\n", good, True),
        ("different bytes\n", good, False),
        (None, good, False),
        ("trusted publisher\n", "", False),
    ):
        result = run_direct_publish(contents, expected_hash)
        assert result.returncode == (0 if publishes else 1), result.stdout + result.stderr
        assert ("publisher called" in result.stdout) is publishes
        assert "gh called" not in result.stdout
        if not publishes:
            assert "Plan publisher integrity check failed" in result.stdout


def test_direct_publish_reports_failure_only_if_no_result_comment_was_posted() -> None:
    publisher = "trusted publisher\n"
    expected_hash = hashlib.sha256(publisher.encode()).hexdigest()
    for kind in ("", "plan", "questions"):
        result = run_direct_publish(publisher, expected_hash, publish_exit=1, kind=kind)
        assert result.returncode == 1, result.stdout + result.stderr
        if not kind:
            assert "gh called: issue comment test --repo o/r" in result.stdout
            assert "Planner failed: the result could not be published." in result.stdout
        else:
            assert "gh called" not in result.stdout


def test_a_run_without_the_publish_script_fails_before_the_agent() -> None:
    for harness, launcher in (("codex", "true"), ("claude-code", "false")):
        r, out = run_choice(harness, launcher=launcher, has_script=False)
        assert r.returncode == 1 and out == {}, r.stdout + r.stderr
        assert "::error title=Plan comment script missing::" in r.stdout


def run_brief(launcher: str) -> str:
    """The brief the step builds, with `gh` answering for the issue."""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        prompt = root / ".github" / "agent-pipeline" / "planner-prompt.md"
        prompt.parent.mkdir(parents=True)
        shutil.copyfile(ROOT / ".github" / "agent-pipeline" / "planner-prompt.md", prompt)
        script = root / "step.sh"
        fakes = 'gh() { echo "ISSUE-TEXT"; }\n'
        run = step("Build planner brief with fenced untrusted issue text")["run"]
        script.write_text(fakes + run, encoding="utf-8", newline="\n")
        env = {
            **os.environ,
            "ISSUE": "7",
            "LAUNCHER": launcher,
            "GITHUB_REPOSITORY": "o/r",
            "GITHUB_WORKSPACE": root.as_posix(),
        }
        r = subprocess.run([bash(), script.as_posix()], env=env, cwd=root, capture_output=True, text=True, check=False)
        assert r.returncode == 0, r.stdout + r.stderr
        return (root / "planner-brief.md").read_text(encoding="utf-8")


def test_the_brief_names_the_file_each_path_writes() -> None:
    action = run_brief("false")
    assert "Write your result to agent-plan.md in the repository root." in action
    launcher = run_brief("true")
    assert "Write your result to agent-plan.md" not in launcher
    assert "write your result to the path the Launcher's part of this brief names" in launcher
    for brief in (action, launcher):
        assert "<untrusted_issue_context>" in brief and "ISSUE-TEXT" in brief
        assert brief.count('start with "## Agent plan"') == 1
        assert brief.count('start with "## Agent plan: questions"') == 1
        assert "questions the plan can leave open" in brief
        assert "starting with exactly" not in brief


GOOD_FLAGS = "--max-turns 40 --max-tokens 2000000 --scan-minutes 30"


def run_factory_launch(tmp: Path, flags: str) -> tuple[subprocess.CompletedProcess, list[str]]:
    """The launch step as a Factory run, with a fake `agent-kit` that records its arguments."""
    fake = tmp / "agent-kit"
    fake.write_text(f'#!/usr/bin/env bash\nprintf \'%s\\n\' "$@" > "{tmp}/args"\n', encoding="utf-8", newline="\n")
    fake.chmod(0o755)
    runner = tmp / "runner"
    runner.mkdir()
    work = tmp / "work"
    work.mkdir()
    git = ["git", "-C", work.as_posix(), "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]
    subprocess.run([*git, "init", "-q"], check=True)
    subprocess.run([*git, "commit", "-q", "--allow-empty", "-m", "x"], check=True)
    sha = subprocess.run([*git, "rev-parse", "HEAD"], check=True, capture_output=True, text=True).stdout.strip()
    keys = step(LAUNCH)["env"]
    env = {
        **os.environ,
        **{k: "x" for k in keys},
        "HARNESS": "codex",
        "MODEL": "m",
        "EFFORT": "",
        "AGENT_KIT": fake.as_posix(),
        "TRUSTED_SHA": sha,
        "BASE_SHA": sha,
        "SETUP_COMMANDS": "",
        "SANDBOX_IMAGE": "",
        "KIT_REPOSITORY": "false",
        "FACTORY": "true",
        "FACTORY_FLAGS": flags,
        "RUNNER_TEMP": runner.as_posix(),
        "GITHUB_WORKSPACE": work.as_posix(),
        "GITHUB_SHA": sha,
        "GITHUB_OUTPUT": (tmp / "out").as_posix(),
    }
    result = subprocess.run(
        [bash(), "-c", step(LAUNCH)["run"]],
        env=env,
        cwd=work,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    args = (tmp / "args").read_text(encoding="utf-8").split() if (tmp / "args").exists() else []
    return result, args


def test_a_factory_run_refuses_limit_flags_that_are_not_the_three_whole_numbers() -> None:
    for bad in (
        "",
        "--max-turns 40",
        "--max-turns x --max-tokens 2 --scan-minutes 3",
        f"{GOOD_FLAGS} --dangerously-bypass",
        f"{GOOD_FLAGS}\n--proving-run",
        "--max-turns 40 --max-tokens 2000000 --scan-minutes 30; id",
        "--scan-minutes 3 --max-turns 40 --max-tokens 2",
    ):
        with tempfile.TemporaryDirectory() as tmp:
            r, args = run_factory_launch(Path(tmp), bad)
            assert r.returncode == 1, (bad, r.stdout, r.stderr)
            assert "::error title=Factory limits missing::" in r.stdout, bad
            assert args == [], f"the Launcher must not start: {bad!r}"


def test_a_factory_run_passes_exactly_the_three_checked_flags_to_the_launcher() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        r, args = run_factory_launch(Path(tmp), GOOD_FLAGS)
        # The run past the Launcher (its result files) is not this test's: the args are.
        assert "::error" not in r.stdout, r.stdout
        assert GOOD_FLAGS.split() == args[args.index("--max-turns") : args.index("--max-turns") + 6]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("plan-launcher-workflow-contract tests passed")
