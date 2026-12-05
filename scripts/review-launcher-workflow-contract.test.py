"""Contract for the review Stage on the Launcher in agent-review-reusable.yml
(#465, ADRs 0024 to 0028): `codex` and `gemini` run `agent-kit stage review`
in a sandbox, and so does `claude-code` in Agent-kit's own repository, as a
Proving run; a Consumer on `claude-code` stays on claude-code-action; every
write is a trusted step working from the Stage result, in a job where no agent
ran; and no tool list applies on the Launcher path.

Two seams: the workflow parsed as YAML, and a step's own script, run under bash.
"""

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "agent-review-reusable.yml"
AUDIT = ROOT / ".github" / "workflows" / "security-audit-reusable.yml"
CALLER = ROOT / "examples" / "plan-implement-review-caller.yml"
LAUNCH = "Run code review (agent-kit stage review)"
ON_LAUNCHER = "steps.gate.outputs.proceed == 'true' && steps.path.outputs.launcher == 'true'"
OFF_LAUNCHER = "steps.path.outputs.launcher != 'true'"
ACTION_STEPS = (
    "Stage read-confinement hook outside the workspace",
    "Install Bun (pinned, checksum-verified)",
    "Run code review (Claude Code)",
    "Verify read-confinement hook unchanged",
    "Fail if the review report was not posted",
    "Post the reviewer's replies",
)
LAUNCHER_STEPS = (
    "Install gVisor (pinned, checksum-verified)",
    "Set up Node",
    "Install the agent-kit CLI (pinned)",
    LAUNCH,
)


def workflow(path: Path = WORKFLOW) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def steps(job: str = "review") -> list[dict]:
    return workflow()["jobs"][job]["steps"]


def step(name: str, job: str = "review") -> dict:
    return next(s for s in steps(job) if s.get("name") == name)


def test_each_path_runs_only_its_own_steps() -> None:
    for name in ACTION_STEPS:
        assert OFF_LAUNCHER in step(name)["if"], name
    for name in (*LAUNCHER_STEPS, "Post the status comment"):
        assert step(name)["if"] == ON_LAUNCHER, name
    names = [s.get("name") for s in steps()]
    assert names.index("Post the status comment") < names.index(LAUNCH)
    assert names.index("Choose how the reviewer runs") < names.index("List the reviewer's open threads")


def test_the_installs_are_the_audits_own() -> None:
    audit = workflow(AUDIT)["jobs"]["security_audit"]["steps"]
    for name in ("Install gVisor (pinned, checksum-verified)", "Set up Node"):
        theirs = next(s for s in audit if s.get("name") == name)
        ours = step(name)
        assert {k: v for k, v in ours.items() if k != "if"} == {k: v for k, v in theirs.items() if k != "if"}, name


def test_the_launcher_step_runs_the_stage_on_the_prepared_files() -> None:
    launch = step(LAUNCH)
    run = launch["run"]
    assert '"$AGENT_KIT" stage review "${args[@]}"' in run
    for flag in (
        '--brief "$GITHUB_WORKSPACE/review-brief.md"',
        '--input "$GITHUB_WORKSPACE/review-diff.patch"',
        '--input "$GITHUB_WORKSPACE/review-log.txt"',
        '--trusted-ref "$TRUSTED_SHA"',
    ):
        assert flag in run, flag
    assert launch["env"]["TRUSTED_SHA"] == "${{ steps.restore.outputs.runtime_sha }}"
    assert not [k for k in launch["env"] if k in ("GH_TOKEN", "GITHUB_TOKEN")]
    # Only a completed run's result leaves the job, and no transcript does.
    assert run.index('if [ "$code" != 0 ]; then exit "$code"; fi') < run.index('echo "result_')
    assert "upload-artifact" not in WORKFLOW.read_text(encoding="utf-8")


def test_extra_tools_are_no_part_of_the_launcher_path() -> None:
    # The review takes no such input, and the Launcher path says in one fixed
    # line that no tool list applies there.
    inputs = workflow()[True]["workflow_call"]["inputs"]
    assert "extra_allowed_tools" not in inputs
    launch = step(LAUNCH)
    line = (
        'echo "No tool list applies on the Launcher path (extra_allowed_tools included): '
        'the sandbox bounds what the reviewer can do."'
    )
    run = launch["run"]
    assert line in [part.strip() for part in run.splitlines()]
    assert run.index(line) < run.index('"$AGENT_KIT" stage review')
    assert "allowedTools" not in run and "--allowed" not in run


def test_the_publish_job_holds_no_agent_and_only_trusted_code() -> None:
    jobs = workflow()["jobs"]
    publish = jobs["publish"]
    assert publish["needs"] == "review"
    assert publish["permissions"] == {"contents": "read", "pull-requests": "write"}
    assert "always()" in publish["if"] and "needs.review.outputs.launcher == 'true'" in publish["if"]
    uses = [s["uses"].split("@")[0] for s in publish["steps"] if "uses" in s]
    assert uses == ["actions/checkout"]
    checkout = publish["steps"][0]["with"]
    assert checkout["ref"] == "${{ needs.review.outputs.runtime_sha }}"
    assert checkout["persist-credentials"] is False
    text = yaml.safe_dump(publish)
    assert "secrets." not in text and "stage review" not in text
    assert jobs["review"]["outputs"]["runtime_sha"] == "${{ steps.restore.outputs.runtime_sha }}"


def test_publish_runs_only_for_a_completed_review_with_the_job_token() -> None:
    publish = step("Publish the review", "publish")
    assert publish["if"] == "needs.review.result == 'success' && needs.review.outputs.stage_code == '0'"
    assert publish["env"]["GH_TOKEN"] == "${{ github.token }}"
    run = publish["run"]
    # No --text: a binary file shows no lines, so no comment is put on it.
    assert 'git diff --no-ext-diff --no-textconv "$BASE_SHA...$HEAD_SHA"' in run
    assert "node .github/agent-runtime/review-threads.mjs publish" in run
    # Agent text reaches the script as files alone, never the script's text.
    assert "${{" not in run
    finish = step("Edit the status comment to the outcome", "publish")
    assert finish["if"] == "${{ always() && needs.review.outputs.status_comment != '' }}"
    assert finish["env"]["PUBLISHED"] == "${{ steps.publish.outcome }}"
    assert finish["env"]["WROTE"] == "${{ steps.publish.outputs.wrote }}"
    assert '"--wrote=$WROTE"' in finish["run"]


def test_a_result_at_its_cap_crosses_in_parts_a_variable_can_hold() -> None:
    # Linux refuses one environment string over 131072 bytes.
    launch = step(LAUNCH)["run"]
    assert 'echo "result_$part=${encoded:$((part * 100000)):100000}"' in launch
    publish = step("Publish the review", "publish")
    outputs = workflow()["jobs"]["review"]["outputs"]
    for part in range(4):
        assert outputs[f"result_{part}"] == f"${{{{ steps.launch.outputs.result_{part} }}}}"
        assert publish["env"][f"RESULT_{part}"] == f"${{{{ needs.review.outputs.result_{part} }}}}"
    assert '"$RESULT_0" "$RESULT_1" "$RESULT_2" "$RESULT_3" | base64 -d' in publish["run"]
    # The four parts hold the base64 of a file at the 256 KiB cap.
    assert 4 * 100000 >= 4 * ((256 * 1024 + 2) // 3)


def test_the_examples_grant_what_the_jobs_request() -> None:
    granted = workflow(CALLER)["jobs"]["review"]["permissions"]
    for job in workflow()["jobs"].values():
        for scope, level in job["permissions"].items():
            assert granted[scope] in (level, "write"), scope


def run_publish(have: bool) -> subprocess.CompletedProcess:
    """The publish step's script, with the reviewed commits in the checkout or not."""
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "step.sh"
        found = "return 0" if have else 'if [ "$1" = cat-file ]; then return 1; fi; return 0'
        fakes = f"git() {{ {found}; }}\nnode() {{ echo NODE-RAN; }}\n"
        script.write_text(fakes + step("Publish the review", "publish")["run"], encoding="utf-8", newline="\n")
        env = {
            **os.environ,
            "RUNNER_TEMP": Path(tmp).as_posix(),
            "PR": "7",
            "BASE_SHA": "b" * 40,
            "HEAD_SHA": "a" * 40,
            "HARNESS": "codex",
            "RUN_URL": "https://github.com/o/r/actions/runs/1",
            "RESULT_0": "",
            "RESULT_1": "",
            "RESULT_2": "",
            "RESULT_3": "",
            "LISTED": "",
        }
        return subprocess.run([bash, script.as_posix()], env=env, capture_output=True, text=True, check=False)


def test_publish_names_the_cause_when_the_reviewed_head_is_gone() -> None:
    # A force push or a deleted branch during the run leaves the head on no
    # branch the checkout fetched: nothing is posted, and the run says why.
    gone = run_publish(have=False)
    assert gone.returncode == 1, gone.stdout + gone.stderr
    assert "::error title=Review not published::" in gone.stdout
    assert "force push" in gone.stdout and "Nothing was published" in gone.stdout
    assert "NODE-RAN" not in gone.stdout
    there = run_publish(have=True)
    assert there.returncode == 0, there.stdout + there.stderr
    assert "NODE-RAN" in there.stdout


def run_choice(harness: str, has_stage: bool, launcher: str = "true", kit: bool = True, factory: bool = False) -> str:
    """The path step's output, with `git cat-file` answering `has_stage`."""
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "step.sh"
        fake = f"git() {{ {'true' if has_stage else 'false'}; }}\n"
        script.write_text(fake + step("Choose how the reviewer runs")["run"], encoding="utf-8", newline="\n")
        output = Path(tmp) / "output"
        env = {
            **os.environ,
            "LAUNCHER": launcher,
            "HARNESS": harness,
            "KIT_REPOSITORY": str(kit).lower(),
            "FACTORY": str(factory).lower(),
            "RUNTIME_SHA": "0" * 40,
            "GITHUB_OUTPUT": output.as_posix(),
            "GITHUB_STEP_SUMMARY": (Path(tmp) / "summary").as_posix(),
        }
        r = subprocess.run([bash, script.as_posix()], env=env, capture_output=True, text=True, check=False)
        assert r.returncode == 0, r.stdout + r.stderr
        return output.read_text(encoding="utf-8")


def test_the_dogfood_review_waits_for_a_trusted_commit_that_has_the_stage() -> None:
    assert run_choice("claude-code", True) == "launcher=true\n"
    assert run_choice("claude-code", False) == "launcher=false\n"
    assert run_choice("claude-code", True, launcher="false") == "launcher=false\n"
    assert run_choice("codex", False) == "launcher=true\n"


def test_a_factory_review_runs_claude_code_on_the_launcher_in_any_repository() -> None:
    # #679: the settings step leaves a Consumer's claude-code on the action
    # (launcher=false); the Factory moves it to the Launcher, with no stage
    # file in the Consumer's own tree to wait for.
    assert run_choice("claude-code", False, launcher="false", kit=False, factory=True) == "launcher=true\n"
    assert run_choice("claude-code", True, launcher="false", kit=False, factory=True) == "launcher=true\n"
    # Without the Factory a Consumer stays on claude-code-action.
    assert run_choice("claude-code", True, launcher="false", kit=False, factory=False) == "launcher=false\n"
    # Agent-kit's own repository keeps today's rule, Factory or not.
    assert run_choice("claude-code", False, kit=True, factory=True) == "launcher=false\n"
    assert run_choice("claude-code", True, kit=True, factory=True) == "launcher=true\n"
    assert run_choice("claude-code", True, kit=True, factory=False) == "launcher=true\n"
    # Another harness is not moved by the Factory.
    assert run_choice("codex", False, launcher="true", kit=False, factory=True) == "launcher=true\n"


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("review-launcher-workflow-contract tests passed")
