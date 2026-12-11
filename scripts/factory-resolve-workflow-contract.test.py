"""Contract for the Factory's resolve Stage on the Workflow engine (#832, ADRs 0026, 0029, 0034):

- the `factory-resolve` Caller starts by workflow_dispatch with the Claim, stops on the Kill
  switch, passes AGENT_KIT_RESOLVE_* with the AGENT_KIT_* fallbacks, and pins one Kit tag
  (the dogfood copy uses the local reusable);
- the agent job holds no GitHub credential;
- the publish job alone holds the App key: the token is minted right before the push, after
  the check, with Contents write and no `workflows` permission;
- a harness the Stage is not wired for is refused before the Launcher starts;
- a run with nothing to publish leaves the failed Attempt's note.

Two seams: each workflow parsed as YAML, and a step's own script run under bash.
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
REUSABLE = WORKFLOWS / "factory-resolve-reusable.yml"
BLUEPRINT = ROOT / "examples" / "factory" / "factory-resolve.yml"
DOGFOOD = WORKFLOWS / "factory-resolve.yml"
CLI_PACKAGE = ROOT / "cli" / "package.json"
ACTION = "actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc"
SETTINGS = "Check the harness, model, effort and credential"
CHECK = "Check the resolution"
MINT = "Mint the GitHub App token"
PUSH = "Push the resolved head"
LAUNCH = "Run the resolver (agent-kit stage resolve)"
FAILED = "Note why nothing was pushed"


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
    inputs = triggers(doc)["workflow_dispatch"]["inputs"]
    assert set(inputs) == {"issue", "attempt", "claim"}
    assert doc["run-name"].endswith("claim=${{ inputs.claim }}")


@pytest.mark.parametrize("path", [BLUEPRINT, DOGFOOD])
def test_the_caller_stops_on_the_kill_switch_and_takes_the_resolve_variables(path: Path) -> None:
    call = load(path)["jobs"]["resolve"]
    assert call["if"] == "${{ vars.AGENT_KIT_FACTORY_ENABLED == 'true' }}"
    given = call["with"]
    for key, name in (("harness", "HARNESS"), ("model", "MODEL"), ("effort", "EFFORT")):
        assert f"vars.AGENT_KIT_RESOLVE_{name} || vars.AGENT_KIT_{name}" in given[key]
    assert call["secrets"]["app_private_key"] == "${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}"


def test_the_caller_pins_the_cli_s_tag_and_the_dogfood_copy_uses_the_local_reusable() -> None:
    version = json.loads(CLI_PACKAGE.read_text(encoding="utf-8"))["version"]
    uses = load(BLUEPRINT)["jobs"]["resolve"]["uses"]
    assert uses == f"mnaimfaizy/agent-kit/.github/workflows/factory-resolve-reusable.yml@v{version}"
    assert load(DOGFOOD)["jobs"]["resolve"]["uses"] == "./.github/workflows/factory-resolve-reusable.yml"


@pytest.mark.parametrize("path", [BLUEPRINT, DOGFOOD])
def test_the_caller_grants_what_the_reusable_s_jobs_ask(path: Path) -> None:
    granted = load(path)["jobs"]["resolve"]["permissions"]
    for job in jobs().values():
        for scope, level in job["permissions"].items():
            assert granted.get(scope) in ({"write"} if level == "write" else {"read", "write"}), scope


def test_the_agent_job_holds_no_github_credential() -> None:
    job = jobs()["resolve"]
    assert job["permissions"] == {"contents": "read"}
    assert "environment" not in job
    for s in job["steps"]:
        text = json.dumps(s)
        for credential in ("github.token", "GITHUB_TOKEN:", "GH_TOKEN:", "APP_TOKEN", "app_private_key"):
            assert credential not in text, f"{s.get('name')}: {credential}"
        if s.get("uses", "").startswith("actions/checkout@"):
            assert s["with"]["persist-credentials"] is False


def test_the_model_secrets_reach_the_launcher_s_step_alone() -> None:
    for name, job in jobs().items():
        for s in job["steps"]:
            env = s.get("env", {})
            holds = [v for v in env.values() if "secrets." in str(v) and "!= ''" not in str(v)]
            if holds:
                assert (name, s["name"]) == ("resolve", LAUNCH)


def test_the_publish_job_alone_mints_the_token_right_before_the_push() -> None:
    for name, job in jobs().items():
        minted = [s for s in job["steps"] if s.get("uses", "").startswith("actions/create-github-app-token@")]
        assert bool(minted) == (name == "publish")
    order = names("publish")
    assert order.index(CHECK) < order.index(MINT)
    assert order.index(PUSH) == order.index(MINT) + 1
    assert jobs()["publish"]["environment"] == "factory-publish"


def test_the_token_may_write_contents_and_never_workflows() -> None:
    mint = step("publish", MINT)
    assert mint["uses"] == ACTION
    permissions = {k: v for k, v in mint["with"].items() if k.startswith("permission-")}
    assert permissions == {"permission-contents": "write"}
    for job in jobs().values():
        assert "workflows" not in job["permissions"]


def test_the_token_reaches_the_push_step_alone_and_nothing_is_minted_before_the_check_passes() -> None:
    holders = [s["name"] for s in jobs()["publish"]["steps"] if "steps.app-token.outputs.token" in json.dumps(s)]
    assert holders == [PUSH]
    for name in (MINT, PUSH):
        assert step("publish", name)["if"] == "steps.check.outputs.ending == 'ok'"
    assert step("publish", PUSH)["env"]["GH_TOKEN"] == "${{ github.token }}"


def test_the_allowed_paths_are_handed_over_before_the_agent_starts() -> None:
    assert "Hand over the Allowed paths" in names("target")
    assert jobs()["resolve"]["needs"] == "target"
    assert "$RUNNER_TEMP/resolve-plan/allowed-paths.txt" in step("publish", CHECK)["run"]


def test_the_answers_to_a_conflict_request_are_handed_over_with_the_allowed_paths() -> None:
    handed = step("target", "Hand over the Allowed paths")["with"]["path"].split()
    assert " ".join(handed) == ("${{ runner.temp }}/allowed-paths.txt ${{ runner.temp }}/resolve-answers.md")


def test_a_run_that_asks_a_person_mints_no_token_and_posts_its_note() -> None:
    # `ending=question` is not `ok`, so no token and no push; the note step posts what the check
    # or the target wrote.
    assert step("publish", PUSH)["if"] == "steps.check.outputs.ending == 'ok'"
    assert step("publish", FAILED)["env"]["NOTE"] == "${{ steps.check.outputs.note || needs.target.outputs.note }}"


def test_a_base_that_changes_workflow_files_is_asked_about_before_the_agent_job() -> None:
    target = step("target", "Find the pull request to resolve")
    assert '--claim "$CLAIM"' in target["run"]
    assert target["env"]["CLAIM"] == "${{ inputs.claim }}"
    outputs = jobs()["target"]["outputs"]
    assert outputs["ending"] == "${{ steps.target.outputs.ending }}"
    assert outputs["note"] == "${{ steps.target.outputs.note }}"
    assert "needs.target.outputs.ending != 'question'" in jobs()["resolve"]["if"]


def test_a_run_with_nothing_to_publish_notes_the_failed_attempt() -> None:
    publish = jobs()["publish"]
    assert "!cancelled()" in publish["if"] and "needs.target.result == 'success'" in publish["if"]
    assert "always()" in step("publish", FAILED)["if"]
    assert "resolve-failed" in step("publish", FAILED)["run"]


def test_the_limits_are_the_resolve_stage_s_and_the_launcher_gets_them() -> None:
    assert "stage-limits --stage resolve" in step("target", "Read the Factory's limits")["run"]
    assert step("resolve", LAUNCH)["env"]["FACTORY_FLAGS"] == "${{ needs.target.outputs.limit_flags }}"
    assert '"$AGENT_KIT" stage resolve ' in step("resolve", LAUNCH)["run"]


def test_the_launcher_gets_the_pull_request_s_head_and_the_prepared_inputs() -> None:
    run = step("resolve", LAUNCH)["run"]
    assert 'git checkout --quiet --detach "$HEAD_SHA"' in run
    assert 'for file in "$IN"/inputs/*; do args+=(--input "$file"); done' in run
    assert step("resolve", LAUNCH)["env"]["HEAD_SHA"] == "${{ needs.target.outputs.head_sha }}"
    # The checkout is the pull request's code by then: no step runs it on the runner.
    assert names("resolve").index(LAUNCH) > names("resolve").index("Prepare the resolver's files")


def test_setup_runs_with_dependency_install_scripts_off() -> None:
    assert "export npm_config_ignore_scripts=true YARN_ENABLE_SCRIPTS=false" in step("resolve", LAUNCH)["run"]


def test_the_result_and_the_bundle_the_launcher_writes_are_the_ones_publish_checks() -> None:
    handed = step("resolve", "Hand over the resolution")["with"]["path"]
    assert "resolve-stage/resolve.json" in handed and "resolve-stage/branch.bundle" in handed
    assert '--result "$IN/resolve.json"' in step("publish", CHECK)["run"]


@pytest.mark.parametrize("path", [BLUEPRINT, DOGFOOD])
def test_the_claim_is_released_and_a_run_record_written_for_the_resolve_stage(path: Path) -> None:
    doc = load(path)["jobs"]
    assert "--stage resolve" in doc["release"]["steps"][-1]["run"]
    assert doc["record"]["steps"][-1]["env"]["STAGE"] == "resolve"


def test_the_publish_job_says_a_run_asked_only_once_its_note_is_posted() -> None:
    ending = jobs()["publish"]["outputs"]["ending"]
    assert "steps.push.outcome == 'success' && 'ok'" in ending
    assert (
        "(steps.check.outputs.ending == 'question' || needs.target.outputs.ending == 'question')"
        " && steps.note.outcome == 'success' && 'question'"
    ) in ending
    assert ending.endswith("|| 'failed' }}")
    assert step("publish", FAILED)["id"] == "note"


@pytest.mark.parametrize("path", [BLUEPRINT, DOGFOOD])
@pytest.mark.parametrize(
    ("ending", "released"),
    [
        ("ok", "--exit-code 0 --launcher-code 0"),
        ("question", "--exit-code 0 --launcher-code 0"),
        ("failed", "--exit-code 1"),
        ("", "--exit-code 1"),
    ],
)
def test_the_release_fails_only_a_run_that_neither_pushed_nor_asked(path: Path, ending: str, released: str) -> None:
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    script = load(path)["jobs"]["release"]["steps"][-1]["run"]
    env = {
        "PATH": os.environ["PATH"],
        "ISSUE": "12",
        "CLAIM": "n7a1",
        "ATTEMPT": "1",
        "STAGE_CODE": "0",
        "STAGE_USAGE": "",
        "REFUSED": "",
        "ENDING": ending,
    }
    # `node` is the release command: print what it is asked to write.
    done = subprocess.run(
        [bash, "-c", 'node() { echo "$@"; }\n' + script], env=env, capture_output=True, text=True, check=True
    )
    assert done.stdout.strip().endswith(f"--stage resolve {released}")


@pytest.mark.parametrize("path", [BLUEPRINT, DOGFOOD])
def test_a_run_asked_before_the_launcher_is_released_done_with_no_tokens(path: Path) -> None:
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
            "ENDING": "question",
        }
        done = subprocess.run(
            [bash, "-c", 'node() { echo "$@"; }\n' + script], env=env, capture_output=True, text=True, check=True
        )
        usage = Path(tmp) / "usage.json"
        assert done.stdout.strip().endswith(f"--stage resolve --exit-code 0 --usage {usage}")
        assert json.loads(usage.read_text(encoding="utf-8")) == {"stopped": None, "tokens": 0}


def run_step(script: str, **env: str) -> tuple:
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "output"
        output.touch()
        done = subprocess.run(
            [bash, "-c", script],
            env={"PATH": os.environ["PATH"], "GITHUB_OUTPUT": str(output), **env},
            capture_output=True,
            text=True,
            check=False,
        )
        return done.returncode, output.read_text(encoding="utf-8")


def test_an_empty_app_id_is_refused_in_target_before_the_resolver_runs() -> None:
    order = names("target")
    assert order.index("Check the App id is set") == order.index(SETTINGS) + 1
    app = step("target", "Check the App id is set")
    assert app["env"]["APP_ID"] == "${{ inputs.app_id }}"
    assert jobs()["target"]["outputs"]["app_missing"] == "${{ steps.app.outputs.missing }}"
    assert "needs.target.outputs.app_missing != 'true'" in jobs()["resolve"]["if"]
    assert run_step(app["run"], APP_ID="") == (0, "missing=true\n")
    assert run_step(app["run"], APP_ID="12345") == (0, "")


def test_the_key_is_checked_in_publish_the_one_job_that_sees_it() -> None:
    key = step("publish", "Check the App key is set")
    assert "APP_ID" not in key["env"]
    assert key["env"]["HAS_APP_KEY"] == "${{ secrets.app_private_key != '' }}"
    assert run_step(key["run"], HAS_APP_KEY="false")[0] == 1
    assert run_step(key["run"], HAS_APP_KEY="true")[0] == 0
    for name, job in jobs().items():
        if name != "publish":
            assert "secrets.app_private_key" not in json.dumps(job)


def test_a_run_the_app_setup_stopped_notes_which_step_did() -> None:
    note = step("publish", FAILED)
    assert note["env"]["SETUP"] == (
        "${{ (needs.target.outputs.app_missing == 'true' && 'app-id') || "
        "(steps.app.outcome == 'failure' && 'app-key') || "
        "(steps.app-token.outcome == 'failure' && 'app-token') || '' }}"
    )
    assert '--setup "$SETUP"' in note["run"]
    assert step("publish", MINT)["id"] == "app-token"


def run_settings(harness: str, model: str = "", effort: str = "", **have: bool):
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "output"
        output.touch()
        env = {
            "PATH": os.environ["PATH"],
            "GITHUB_OUTPUT": str(output),
            "HARNESS": harness,
            "MODEL": model,
            "EFFORT": effort,
        }
        for name in ("HAS_OAUTH_TOKEN", "HAS_API_KEY", "HAS_OPENAI_KEY", "HAS_GEMINI_KEY"):
            env[name] = "true" if have.get(name, True) else "false"
        done = subprocess.run(
            [bash, "-c", step("target", SETTINGS)["run"]], env=env, capture_output=True, text=True, check=False
        )
        lines = output.read_text(encoding="utf-8").splitlines()
        return done.returncode, dict(line.split("=", 1) for line in lines)


def test_the_harness_check_comes_before_anything_else_runs() -> None:
    assert names("target")[0] == SETTINGS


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


def test_a_missing_model_secret_is_refused_by_name() -> None:
    code, out = run_settings("codex", HAS_OPENAI_KEY=False)
    assert code == 1
    assert out == {"refused": "credential:openai_api_key"}


@pytest.mark.parametrize(("model", "effort"), [("a b", ""), ("", "lots")])
def test_a_model_or_effort_that_is_not_plain_stops_the_run(model: str, effort: str) -> None:
    assert run_settings("claude-code", model, effort)[0] == 1
