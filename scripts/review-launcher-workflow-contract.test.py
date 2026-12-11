"""Contract for the review Stage on the Launcher in agent-review-reusable.yml
(#465, ADRs 0024 to 0028): every harness, `claude-code` included (#843), runs
`agent-kit stage review` in a sandbox, in every repository; every write is a
trusted step working from the Stage result, in a job where no agent ran; and no
tool list applies on the Launcher path.

Two seams: the workflow parsed as YAML, and a step's own script, run under bash.
"""

import os
import re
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
FALLBACK = "Without a subagent tool, run the three axes one after another yourself."
ON_LAUNCHER = "steps.gate.outputs.proceed == 'true' && steps.path.outputs.launcher == 'true'"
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


def test_the_launchers_steps_run_on_the_launcher() -> None:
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


def test_no_tool_list_applies() -> None:
    # The Launcher path says in one fixed line that no tool list applies there.
    run = step(LAUNCH)["run"]
    line = 'echo "No tool list applies on the Launcher path: the sandbox bounds what the reviewer can do."'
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


def test_the_job_timeout_leaves_the_launcher_room() -> None:
    # The job must outlast the Launcher's own limits, or GitHub cancels it before `stopped: minutes`.
    assert workflow()["jobs"]["review"]["timeout-minutes"] == 130


def run_settings(harness: str) -> tuple[dict[str, str], str]:
    """The settings step's outputs and the run summary it wrote."""
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "step.sh"
        script.write_text(
            step("Check the harness, model, effort and credential")["run"], encoding="utf-8", newline="\n"
        )
        output, summary = Path(tmp) / "output", Path(tmp) / "summary"
        output.write_text("", encoding="utf-8")
        summary.write_text("", encoding="utf-8")
        env = {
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
            "HAS_CURSOR_KEY": "true",
            "IS_FORK": "false",
            "GITHUB_OUTPUT": output.as_posix(),
            "GITHUB_STEP_SUMMARY": summary.as_posix(),
        }
        r = subprocess.run([bash, script.as_posix()], env=env, capture_output=True, text=True, check=False)
        assert r.returncode == 0, r.stdout + r.stderr
        outputs = dict(line.split("=", 1) for line in output.read_text(encoding="utf-8").splitlines())
        return outputs, summary.read_text(encoding="utf-8")


def run_limits(**limits: str) -> subprocess.CompletedProcess[str]:
    """The limits step run on the defaults, with `limits` over them."""
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "step.sh"
        script.write_text(step("Check the Launcher's limits")["run"], encoding="utf-8", newline="\n")
        env = {
            **os.environ,
            "SETUP_MINUTES": "10",
            "SCAN_MINUTES": "30",
            "MAX_TURNS": "120",
            "MAX_TOKENS": "10000000",
            **limits,
        }
        return subprocess.run([bash, script.as_posix()], env=env, capture_output=True, text=True, check=False)


def test_the_limit_inputs_default_to_the_clis_review_limits() -> None:
    inputs = workflow()[True]["workflow_call"]["inputs"]
    assert {name: inputs[name]["default"] for name in ("setup_minutes", "scan_minutes", "max_turns", "max_tokens")} == {
        "setup_minutes": 10,
        "scan_minutes": 30,
        "max_turns": 120,
        "max_tokens": 10000000,
    }


def test_the_limits_step_refuses_a_limit_that_is_not_a_positive_number_or_past_the_job() -> None:
    ok = run_limits(SETUP_MINUTES="10", SCAN_MINUTES="90")
    assert ok.returncode == 0, ok.stdout + ok.stderr
    for limits, said_ in (
        ({"MAX_TOKENS": "0"}, "max_tokens must be a positive whole number"),
        ({"MAX_TURNS": "12; rm -rf /"}, "max_turns must be a positive whole number"),
        ({"SCAN_MINUTES": "-5"}, "scan_minutes must be a positive number of minutes"),
        ({"SETUP_MINUTES": "11", "SCAN_MINUTES": "90"}, "at most 100"),
    ):
        refused = run_limits(**limits)
        assert refused.returncode == 1 and said_ in refused.stdout, (limits, refused.stdout + refused.stderr)


def test_the_launcher_takes_the_limit_inputs_and_the_factory_flags_in_their_place() -> None:
    run = next(s["run"] for s in steps() if '"$AGENT_KIT" stage review' in s.get("run", ""))
    assert 'args+=(--setup-minutes "$SETUP_MINUTES")' in run
    factory, plain = run.split('if [ "${FACTORY:-false}" = true ]; then')[1].split("\nelse\n", 1)
    assert "--max-tokens" not in factory.split('args+=("${limit_flags[@]}"')[1]
    assert 'args+=(--scan-minutes "$SCAN_MINUTES" --max-turns "$MAX_TURNS" --max-tokens "$MAX_TOKENS")' in plain


def test_this_repositorys_review_runs_with_raised_limits() -> None:
    caller = yaml.safe_load((ROOT / ".github/workflows/dogfood-agent-pipeline.yml").read_text(encoding="utf-8"))
    given = caller["jobs"]["review"]["with"]
    assert (given["scan_minutes"], given["max_turns"], given["max_tokens"]) == (60, 360, 30000000)
    assert given.get("setup_minutes", 10) + given["scan_minutes"] <= 100


def test_claude_code_runs_on_the_launcher_with_no_support_level_line_of_the_workflows() -> None:
    # The Launcher writes the run summary: the settings step writes nothing to it.
    for harness in ("claude-code", "codex"):
        outputs, summary = run_settings(harness)
        assert outputs["launcher"] == "true" and summary == "", harness


def said(source: str) -> str:
    """The prose of a brief's source: its echoed or listed strings, joined."""
    return " ".join(re.findall(r'^\s*(?:echo )?"(.*)",?$', source, re.M))


def test_every_review_brief_says_the_one_line_for_a_run_without_subagents() -> None:
    # A Claude Code run on an API key has no sub-agent tool, and nor do other
    # harnesses (#785).
    run = next(s["run"] for s in steps() if "launcher_brief()" in s.get("run", ""))
    workflow_brief = run.split("launcher_brief() {")[1].split("LAUNCHER_RULES")[0]
    for name, source in (
        ("the reusable's launcher_brief", workflow_brief),
        ("the Factory's brief", (ROOT / "cli/src/factory/review/brief.mjs").read_text(encoding="utf-8")),
        ("the Launcher's preamble", (ROOT / "cli/src/stage/review.mjs").read_text(encoding="utf-8")),
    ):
        assert FALLBACK in said(source), name


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("review-launcher-workflow-contract tests passed")
