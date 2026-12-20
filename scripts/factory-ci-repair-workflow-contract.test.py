"""Contract for the Factory's ci-repair Stage on the Workflow engine: the Caller's trigger,
Kill switch and settings order; the agent job holds no GitHub credential; the publish job
alone holds the App key and mints a Contents-only token right before the push; and the
Claim is released from what the run did. Each workflow is parsed as YAML, and a step's own
script is run under bash.
"""

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
REUSABLE = WORKFLOWS / "factory-ci-repair-reusable.yml"
BLUEPRINT = ROOT / "examples" / "factory" / "factory-ci-repair.yml"
DOGFOOD = WORKFLOWS / "factory-ci-repair.yml"
CLI_PACKAGE = ROOT / "cli" / "package.json"
ACTION = "actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc"
SETTINGS = "Check the harness, model, effort and credential"
CHECK = "Check the repair"
MINT = "Mint the GitHub App token"
PUSH = "Push the repaired head"
LAUNCH = "Run the repair agent (agent-kit stage ci-repair)"


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def triggers(doc: dict) -> dict:
    # PyYAML reads the bare key `on` as the boolean True.
    return doc[True] if True in doc else doc["on"]


def jobs() -> dict:
    return load(REUSABLE)["jobs"]


def step(job: str, name: str) -> dict:
    return next(s for s in jobs()[job]["steps"] if s.get("name") == name)


def names(job: str) -> list:
    return [s.get("name") for s in jobs()[job]["steps"]]


@pytest.mark.parametrize("path", [BLUEPRINT, DOGFOOD])
def test_the_caller_starts_by_dispatch_with_the_claim_in_the_run_name(path: Path) -> None:
    doc = load(path)
    assert set(triggers(doc)) == {"workflow_dispatch"}
    assert set(triggers(doc)["workflow_dispatch"]["inputs"]) == {"issue", "attempt", "claim"}
    assert doc["run-name"].endswith("claim=${{ inputs.claim }}")


@pytest.mark.parametrize("path", [BLUEPRINT, DOGFOOD])
def test_each_setting_resolves_on_its_own_through_the_documented_order(path: Path) -> None:
    call = load(path)["jobs"]["repair"]
    assert call["if"] == "${{ vars.AGENT_KIT_FACTORY_ENABLED == 'true' }}"
    for key, name in (("harness", "HARNESS"), ("model", "MODEL"), ("effort", "EFFORT")):
        expression = call["with"][key]
        order = [
            f"vars.AGENT_KIT_FACTORY_CI_REPAIR_{name}",
            f"vars.AGENT_KIT_CI_RECOVERY_{name}",
            f"vars.AGENT_KIT_{name}",
        ]
        assert [expression.index(o) for o in order] == sorted(expression.index(o) for o in order)
        assert expression.count("||") >= 3


def test_the_caller_pins_the_cli_s_tag_and_the_dogfood_copy_uses_the_local_reusable() -> None:
    version = json.loads(CLI_PACKAGE.read_text(encoding="utf-8"))["version"]
    uses = load(BLUEPRINT)["jobs"]["repair"]["uses"]
    assert uses == f"mnaimfaizy/agent-kit/.github/workflows/factory-ci-repair-reusable.yml@v{version}"
    assert load(DOGFOOD)["jobs"]["repair"]["uses"] == "./.github/workflows/factory-ci-repair-reusable.yml"


@pytest.mark.parametrize("path", [BLUEPRINT, DOGFOOD])
def test_the_caller_grants_what_the_reusable_s_jobs_ask_and_no_more(path: Path) -> None:
    granted = load(path)["jobs"]["repair"]["permissions"]
    asked: dict = {}
    for job in jobs().values():
        for scope, level in job["permissions"].items():
            asked[scope] = "write" if "write" in (level, asked.get(scope)) else "read"
    assert granted == asked
    # The target job's read of the failed steps' logs, and nothing else of Actions.
    assert granted["actions"] == "read"
    for name, job in load(path)["jobs"].items():
        if name != "repair":
            assert "actions" not in job.get("permissions", {}), name


def test_the_agent_job_holds_no_github_credential() -> None:
    job = jobs()["repair"]
    assert job["permissions"] == {"contents": "read"}
    assert "environment" not in job
    for s in job["steps"]:
        text = json.dumps(s)
        for credential in ("github.token", "GITHUB_TOKEN:", "GH_TOKEN:", "APP_TOKEN", "app_private_key"):
            assert credential not in text, f"{s.get('name')}: {credential}"


def test_the_model_secrets_reach_the_launcher_s_step_alone() -> None:
    for name, job in jobs().items():
        for s in job["steps"]:
            holds = [v for v in s.get("env", {}).values() if "secrets." in str(v) and "!= ''" not in str(v)]
            if holds:
                assert (name, s["name"]) == ("repair", LAUNCH)


def test_the_publish_job_alone_mints_a_contents_only_token_right_before_the_push() -> None:
    for name, job in jobs().items():
        minted = [s for s in job["steps"] if s.get("uses", "").startswith("actions/create-github-app-token@")]
        assert bool(minted) == (name == "publish")
    order = names("publish")
    assert order.index(CHECK) < order.index(MINT)
    assert order.index(PUSH) == order.index(MINT) + 1
    assert jobs()["publish"]["environment"] == "factory-publish"
    mint = step("publish", MINT)
    assert mint["uses"] == ACTION
    assert {k: v for k, v in mint["with"].items() if k.startswith("permission-")} == {"permission-contents": "write"}
    for job in jobs().values():
        assert "workflows" not in job["permissions"]


def test_only_the_target_job_may_read_actions_and_only_to_read() -> None:
    """The log-reading permission is the trusted target job's alone: no agent job and no publish job has it."""
    for name, job in jobs().items():
        level = job["permissions"].get("actions")
        assert level == ("read" if name == "target" else None), name
    assert "actions" not in load(REUSABLE)["permissions"]
    # The agent job holds no Actions permission and no credential at all.
    assert jobs()["repair"]["permissions"] == {"contents": "read"}
    # The job's token is the one the step-log read uses, and no step of the agent job sees it.
    assert step("target", "Find the pull request head to repair")["env"]["GH_TOKEN"] == "${{ github.token }}"
    assert jobs()["target"]["timeout-minutes"] == 5


def test_the_pull_request_text_is_refreshed_only_after_a_push_that_landed_and_never_changes_the_ending() -> None:
    refresh = step("publish", "Refresh the pull request text")
    assert refresh["if"] == "steps.push.outcome == 'success'"
    assert refresh["continue-on-error"] is True
    assert refresh["env"]["GH_TOKEN"] == "${{ github.token }}"
    assert "steps.app-token.outputs.token" not in json.dumps(refresh)
    assert "--refresh-pr" in refresh["run"]
    assert names("publish").index("Refresh the pull request text") > names("publish").index(PUSH)


def test_the_token_reaches_the_push_step_alone_and_only_after_the_check_passes() -> None:
    holders = [s["name"] for s in jobs()["publish"]["steps"] if "steps.app-token.outputs.token" in json.dumps(s)]
    assert holders == [PUSH]
    for name in (MINT, PUSH):
        assert step("publish", name)["if"] == "steps.check.outputs.ending == 'ok'"
    assert step("publish", PUSH)["env"]["GH_TOKEN"] == "${{ github.token }}"


def test_the_pinned_head_and_the_failed_check_names_are_handed_over_before_the_agent_starts() -> None:
    assert "Hand over the Allowed paths" in names("target")
    upload = step("target", "Hand over the Allowed paths")
    assert "repair-evidence.json" in upload["with"]["path"]
    assert "allowed-paths.txt" in upload["with"]["path"]


def test_the_excerpts_travel_in_the_plan_artifact_which_lives_one_day() -> None:
    """ADR 0066: excerpts last for the current execution, so the artifact that holds them expires after one day."""
    upload = step("target", "Hand over the Allowed paths")
    assert upload["with"]["name"] == "agent-kit-ci-repair-plan"
    assert "repair-excerpts.json" in upload["with"]["path"]
    assert upload["with"]["retention-days"] == 1
    # The agent job fetches that artifact and no other that could hold a log.
    fetched = [
        s["with"]["name"]
        for job in jobs().values()
        for s in job["steps"]
        if s.get("uses", "").startswith("actions/download-artifact@")
    ]
    assert set(fetched) == {"agent-kit-ci-repair-plan", "agent-kit-ci-repair-stage"}


def test_the_stage_reads_the_ci_repair_limits_and_hands_them_to_the_launcher() -> None:
    assert "--stage ci_repair " in step("target", "Read the Factory's limits")["run"]
    launch = step("repair", LAUNCH)
    assert launch["env"]["FACTORY_FLAGS"] == "${{ needs.target.outputs.limit_flags }}"
    assert "stage ci-repair" in launch["run"]


def test_a_run_that_cannot_repair_notes_why_and_the_publish_job_still_runs() -> None:
    target = step("target", "Find the pull request head to repair")
    assert "ci-repair-target" in target["run"]
    assert jobs()["repair"]["if"].count("needs.target.outputs.ending != 'failed'") == 1
    note = step("publish", "Note why nothing was pushed")
    assert "ci-repair-note" in note["run"]
    assert note["env"]["NOTE"] == "${{ steps.check.outputs.note || needs.target.outputs.note }}"


def test_the_publish_job_names_how_the_run_ended() -> None:
    ending = jobs()["publish"]["outputs"]["ending"]
    assert "steps.push.outputs.code == '0' && 'ok'" in ending
    assert "steps.push.outputs.code == '3' && 'unknown'" in ending
    assert "steps.check.outputs.ending == 'transient' && steps.note.outcome == 'success' && 'transient'" in ending
    assert ending.endswith("|| 'failed' }}")


@pytest.mark.parametrize("path", [BLUEPRINT, DOGFOOD])
@pytest.mark.parametrize(
    ("code", "ending", "released"),
    [
        ("0", "ok", "--exit-code 0 --launcher-code 0"),
        ("0", "transient", "--exit-code 0 --launcher-code 0"),
        ("0", "failed", "--exit-code 1"),
        ("0", "unknown", "--exit-code 1"),
        ("0", "", "--exit-code 1"),
        ("3", "failed", "--exit-code 3 --launcher-code 3"),
    ],
)
def test_the_release_is_done_only_for_a_repaired_or_a_transient_run(
    path: Path, code: str, ending: str, released: str
) -> None:
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    script = load(path)["jobs"]["release"]["steps"][-1]["run"]
    env = {
        "PATH": os.environ["PATH"],
        "ISSUE": "12",
        "CLAIM": "n7a1",
        "ATTEMPT": "1",
        "STAGE_CODE": code,
        "STAGE_USAGE": "",
        "REFUSED": "",
        "ENDING": ending,
    }
    done = subprocess.run(
        [bash, "-c", 'node() { echo "$@"; }\n' + script], env=env, capture_output=True, text=True, check=True
    )
    assert done.stdout.strip().endswith(f"--stage ci-repair {released}")


@pytest.mark.parametrize("path", [BLUEPRINT, DOGFOOD])
@pytest.mark.parametrize("ending", ["failed", "unknown"])
def test_a_run_that_ended_before_the_launcher_is_released_failed_with_no_tokens(path: Path, ending: str) -> None:
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    script = load(path)["jobs"]["release"]["steps"][-1]["run"]
    with tempfile.TemporaryDirectory() as tmp:
        env = {
            "PATH": os.environ["PATH"],
            "RUNNER_TEMP": tmp,
            "ISSUE": "12",
            "CLAIM": "n7a1",
            "ATTEMPT": "1",
            "STAGE_CODE": "",
            "STAGE_USAGE": "",
            "REFUSED": "",
            "ENDING": ending,
        }
        done = subprocess.run(
            [bash, "-c", 'node() { echo "$@"; }\n' + script], env=env, capture_output=True, text=True, check=True
        )
        usage = Path(tmp) / "usage.json"
        assert done.stdout.strip().endswith(f"--stage ci-repair --exit-code 1 --usage {usage}")
        assert json.loads(usage.read_text(encoding="utf-8")) == {"stopped": None, "tokens": 0}


@pytest.mark.parametrize("path", [BLUEPRINT, DOGFOOD])
def test_the_claim_is_released_and_a_run_record_written_for_the_ci_repair_stage(path: Path) -> None:
    doc = load(path)["jobs"]
    assert "--stage ci-repair" in doc["release"]["steps"][-1]["run"]
    assert doc["record"]["steps"][-1]["env"]["STAGE"] == "ci-repair"


def run_settings(harness: str, **have: bool):
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "output"
        output.touch()
        env = {"PATH": os.environ["PATH"], "GITHUB_OUTPUT": str(output), "HARNESS": harness, "MODEL": "", "EFFORT": ""}
        for name in ("HAS_OAUTH_TOKEN", "HAS_API_KEY", "HAS_OPENAI_KEY", "HAS_GEMINI_KEY"):
            env[name] = "true" if have.get(name, True) else "false"
        done = subprocess.run(
            [bash, "-c", step("target", SETTINGS)["run"]], env=env, capture_output=True, text=True, check=False
        )
        return done.returncode, dict(line.split("=", 1) for line in output.read_text(encoding="utf-8").splitlines())


@pytest.mark.parametrize("harness", ["claude-code", "codex", "gemini", "antigravity"])
def test_a_wired_harness_passes_with_a_default_model(harness: str) -> None:
    code, out = run_settings(harness)
    assert code == 0
    assert out["harness"] == harness and out["model"]


@pytest.mark.parametrize(
    ("harness", "refused"),
    [("cursor", "harness:cursor"), ("opencode", "harness:opencode"), ("custom:mine", "harness:custom")],
)
def test_a_harness_the_stage_is_not_wired_for_is_refused(harness: str, refused: str) -> None:
    code, out = run_settings(harness)
    assert code == 1
    assert out == {"refused": refused}
