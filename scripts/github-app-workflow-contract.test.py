"""Contract for the Consumer's optional GitHub App (issue #469, ADR 0026): the
token is minted only in the trusted publish jobs, for this repository, and used
for the implement push and pull request and the Review response push alone.
"""

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
IMPLEMENT = "agent-implement-reusable.yml"
RESPONSE = "agent-review-response-reusable.yml"
FLOWS = (IMPLEMENT, RESPONSE)
# actions/create-github-app-token v3.4.0
ACTION = "actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc"
CHECK = "Check the GitHub App settings"
MINT = "Mint the GitHub App token"
PUSH = {IMPLEMENT: "Validate the bundle and push the branch", RESPONSE: "Validate and push the round's commits"}
TOKEN = "${{ steps.app-token.outputs.token }}"
OR_JOB_TOKEN = "${{ steps.app-token.outputs.token || github.token }}"
JOB_TOKEN = "${{ github.token }}"
# The trusted publish jobs: the only ones that may mint the token. The pull
# request opens after verify, in a job of its own.
MINTING = {IMPLEMENT: ["publish", "draft-pr"], RESPONSE: ["publish"]}
FIRST_JOB = {IMPLEMENT: "prepare", RESPONSE: "gate"}


def load(name: str) -> dict:
    data = yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))
    if True in data:
        data["on"] = data.pop(True)
    return data


def step(job: dict, name: str) -> dict:
    return next(s for s in job["steps"] if s.get("name") == name)


def holders(workflow: dict, needle: str) -> list[tuple[str, str]]:
    """(job, step) for every step whose definition holds `needle`."""
    return [
        (job_name, s.get("name"))
        for job_name, job in workflow["jobs"].items()
        for s in job["steps"]
        if needle in yaml.safe_dump(s, width=4096)
    ]


def run_script(script: str, env: dict) -> subprocess.CompletedProcess:
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "step.sh"
        path.write_text(script, encoding="utf-8", newline="\n")
        return subprocess.run(
            [bash, path.as_posix()], capture_output=True, text=True, env={**os.environ, **env}, cwd=tmp
        )


@pytest.mark.parametrize("name", FLOWS)
def test_the_app_is_an_optional_input_and_secret(name: str) -> None:
    call = load(name)["on"]["workflow_call"]
    app_id = call["inputs"]["app_id"]
    assert (app_id["required"], app_id["type"], app_id["default"]) == (False, "string", "")
    assert call["secrets"]["app_private_key"]["required"] is False


@pytest.mark.parametrize("name", FLOWS)
def test_one_app_setting_without_the_other_fails_the_run_with_a_named_cause(name: str) -> None:
    check = load(name)["jobs"][FIRST_JOB[name]]["steps"][1]
    assert check["name"] == CHECK, "it runs right after the harness settings check, before any work"
    assert "if" not in check
    expected = {
        "APP_ID": "${{ inputs.app_id }}",
        # Whether the secret was passed, never its value.
        "HAS_APP_KEY": "${{ secrets.app_private_key != '' }}",
    }
    if name == IMPLEMENT:
        # Only the publish job sees an environment secret, so a Factory run checks the key there.
        expected["FACTORY"] = "${{ inputs.factory }}"
    assert check["env"] == expected
    env = {"FACTORY": "false"} if name == IMPLEMENT else {}
    for app_id, has_key in (("", "false"), ("12345", "true")):
        done = run_script(check["run"], {**env, "APP_ID": app_id, "HAS_APP_KEY": has_key})
        assert done.returncode == 0, (app_id, has_key, done.stdout)
    for app_id, has_key, missing in (
        ("12345", "false", "AGENT_KIT_APP_PRIVATE_KEY"),
        ("", "true", "AGENT_KIT_APP_ID"),
    ):
        done = run_script(check["run"], {**env, "APP_ID": app_id, "HAS_APP_KEY": has_key})
        assert done.returncode == 1
        assert "::error title=GitHub App half set::" in done.stdout
        assert f"{missing} is missing" in done.stdout
        assert "12345" not in done.stdout


def test_a_factory_run_checks_the_key_in_the_publish_job_not_in_prepare() -> None:
    workflow = load(IMPLEMENT)
    check = step(workflow["jobs"]["prepare"], CHECK)
    # In prepare (no environment) an environment-only key reads empty: a Factory run needs the id alone.
    for app_id, has_key, code in (("12345", "false", 0), ("12345", "true", 0), ("", "false", 1), ("", "true", 1)):
        done = run_script(check["run"], {"FACTORY": "true", "APP_ID": app_id, "HAS_APP_KEY": has_key})
        assert done.returncode == code, (app_id, has_key, done.stdout)
    publish = workflow["jobs"]["publish"]
    key_check = step(publish, "Check the App key is present")
    assert "inputs.factory" in key_check["if"] and "inputs.app_id != ''" in key_check["if"]
    assert key_check["env"] == {"HAS_APP_KEY": "${{ secrets.app_private_key != '' }}"}
    done = run_script(key_check["run"], {"HAS_APP_KEY": "false"})
    assert done.returncode == 1
    assert "AGENT_KIT_APP_PRIVATE_KEY" in done.stdout and "factory-publish" in done.stdout
    assert run_script(key_check["run"], {"HAS_APP_KEY": "true"}).returncode == 0
    names = [s.get("name") for s in publish["steps"]]
    assert names.index(key_check["name"]) < names.index(MINT), "it runs before the mint"


@pytest.mark.parametrize("name", FLOWS)
def test_the_token_is_minted_only_in_the_trusted_publish_jobs(name: str) -> None:
    workflow = load(name)
    minting = [
        job_name
        for job_name, job in workflow["jobs"].items()
        for s in job["steps"]
        if "create-github-app-token" in s.get("uses", "")
    ]
    assert minting == MINTING[name]
    for job_name in minting:
        mint = step(workflow["jobs"][job_name], MINT)
        assert mint["uses"] == ACTION
        assert mint["id"] == "app-token"
        assert "inputs.app_id != ''" in mint["if"]
        # No owner and no repositories: the token reaches this repository alone.
        assert mint["with"] == {
            "client-id": "${{ inputs.app_id }}",
            "private-key": "${{ secrets.app_private_key }}",
            "permission-contents": "write",
            "permission-pull-requests": "write",
        }
        # A mint that fails stops the job: no fallback to the job token.
        assert "continue-on-error" not in mint
    # The private key goes to the mint step and nowhere else.
    assert holders(workflow, "secrets.app_private_key }}") == [(job_name, MINT) for job_name in minting]


def test_the_implement_app_token_pushes_and_opens_the_pull_request_alone() -> None:
    workflow = load(IMPLEMENT)
    opening = "Open the draft pull request"
    assert holders(workflow, "steps.app-token.outputs") == [("publish", PUSH[IMPLEMENT]), ("draft-pr", opening)]
    assert step(workflow["jobs"]["publish"], PUSH[IMPLEMENT])["env"]["GH_TOKEN"] == OR_JOB_TOKEN
    env = step(workflow["jobs"]["draft-pr"], opening)["env"]
    # The script's reads and its error comment stay on the job token.
    assert env["GH_TOKEN"] == JOB_TOKEN
    assert env["APP_TOKEN"] == TOKEN


def test_the_review_response_app_token_pushes_alone() -> None:
    workflow = load(RESPONSE)
    launcher_push = "Validate and push the round's commits (Launcher)"
    assert holders(workflow, "steps.app-token.outputs") == [
        ("publish", PUSH[RESPONSE]),
        ("publish", launcher_push),
    ]
    # On the Launcher path the trusted script makes the one push, with the App's token.
    assert step(workflow["jobs"]["publish"], launcher_push)["env"]["GH_TOKEN"] == OR_JOB_TOKEN
    push = step(workflow["jobs"]["publish"], PUSH[RESPONSE])
    assert push["env"]["GH_TOKEN"] == JOB_TOKEN
    assert push["env"]["PUSH_TOKEN"] == OR_JOB_TOKEN
    # The push alone authenticates with it; the fetch before it does not.
    calls = re.findall(r'^\s*(?:if ! )?(?:GH_TOKEN="\$PUSH_TOKEN" )?with_token \w+', push["run"], re.MULTILINE)
    assert [c.strip().removeprefix("if ! ") for c in calls] == [
        "with_token fetch",
        'GH_TOKEN="$PUSH_TOKEN" with_token push',
    ]


def test_a_review_response_mint_that_fails_says_so_on_the_pull_request() -> None:
    publish = load(RESPONSE)["jobs"]["publish"]
    names = [s.get("name") for s in publish["steps"]]
    note = step(publish, "Note a token that could not be minted")
    assert names.index(note["name"]) > names.index(PUSH[RESPONSE]), "the push step empties the notes file"
    assert note["if"] == "failure() && steps.app-token.outcome == 'failure'"
    done = run_script(f"RUNNER_TEMP=.\n{note['run']}\ncat round-notes.txt", {})
    assert done.returncode == 0, done.stderr
    assert "were not pushed" in done.stdout and "GitHub App" in done.stdout


@pytest.mark.parametrize(
    ("results", "outcome"),
    [
        (
            {"PUBLISH": "failure", "PUBLISH_APP": "failure"},
            "no token could be minted for your GitHub App, so nothing was pushed",
        ),
        ({"PUBLISH": "failure", "PUBLISH_APP": "success"}, "the result or the bundle was refused"),
        ({"DRAFT_APP": "failure"}, "opened no pull request: no token could be minted for your GitHub App"),
        ({"DRAFT_APP": "skipped"}, "but opened no pull request."),
    ],
)
def test_an_implement_mint_that_fails_is_named_in_the_report(results: dict, outcome: str) -> None:
    jobs = load(IMPLEMENT)["jobs"]
    for job_name in MINTING[IMPLEMENT]:
        assert jobs[job_name]["outputs"]["app_token"] == "${{ steps.app-token.outcome }}"
    report = step(jobs["report"], "Edit the status comment to the outcome")
    assert report["env"]["PUBLISH_APP"] == "${{ needs.publish.outputs.app_token }}"
    assert report["env"]["DRAFT_APP"] == "${{ needs.draft-pr.outputs.app_token }}"
    env = {"LAUNCH": "success", "PUBLISH": "success", "VERIFY": "success", "PUBLISH_APP": "", "DRAFT_APP": ""}
    env |= {"PR_URL": "", "BRANCH": "agent/1", "RUN_URL": "u", "COMMENT": "1", "GITHUB_REPOSITORY": "a/b"}
    # The step silences gh's stdout, so the stand-in prints what it was given to stderr.
    done = run_script('gh() { echo "$@" >&2; }\n' + report["run"], env | results)
    assert done.returncode == 0, done.stderr
    assert outcome in done.stderr


def test_the_action_implementer_says_app_id_is_ignored() -> None:
    note = step(load(IMPLEMENT)["jobs"]["implement"], "Say the GitHub App goes unused here")
    assert note["if"] == "inputs.app_id != ''"
    done = run_script(note["run"], {})
    assert done.returncode == 0, done.stderr
    assert "app_id is ignored" in done.stdout and "claude-code-action" in done.stdout


@pytest.mark.parametrize(
    ("name", "job_name", "step_name"),
    [
        (IMPLEMENT, "prepare", "Post the status comment"),
        (IMPLEMENT, "report", "Edit the status comment to the outcome"),
        (IMPLEMENT, "consume-label", "Consume trigger label"),
        (RESPONSE, "gate", "Consume trigger label"),
        (RESPONSE, "publish", "Stop here unless the round has something to publish"),
        (RESPONSE, "publish", "Reply on findings and resolve the fixed ones"),
    ],
)
def test_comments_threads_replies_and_verdicts_stay_on_the_job_token(name: str, job_name: str, step_name: str) -> None:
    assert step(load(name)["jobs"][job_name], step_name)["env"]["GH_TOKEN"] == JOB_TOKEN


@pytest.mark.parametrize(
    ("name", "job_name", "sha"),
    [(IMPLEMENT, "draft-pr", "SHA"), (RESPONSE, "publish", "TIP")],
)
def test_with_the_app_ci_workflow_is_ignored_with_a_log_line(name: str, job_name: str, sha: str) -> None:
    ci = step(load(name)["jobs"][job_name], "Start CI for the pushed commit")
    assert ci["env"]["APP_ID"] == "${{ inputs.app_id }}"
    # `node` fails the step: with the App, no held run is looked for.
    done = run_script(
        f"node() {{ exit 9; }}\n{ci['run']}",
        {"APP_ID": "12345", "CI_WORKFLOW": ".github/workflows/ci.yml", sha: "a" * 40},
    )
    assert done.returncode == 0, done.stderr
    assert "ci_workflow is ignored" in done.stdout
    assert "CI not started" not in done.stdout


def test_dogfood_passes_the_app_settings_and_examples_offer_them() -> None:
    for file, job_name in (("dogfood-agent-pipeline.yml", "implement"), ("dogfood-review-response.yml", "respond")):
        job = load(file)["jobs"][job_name]
        assert job["with"]["app_id"] == "${{ vars.AGENT_KIT_APP_ID || '' }}", file
        assert job["secrets"]["app_private_key"] == "${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}", file
    for file in ("plan-implement-review-caller.yml", "review-response-caller.yml"):
        text = (ROOT / "examples" / file).read_text(encoding="utf-8")
        # Commented: the tag the examples pin may not declare them yet.
        assert "# app_id: ${{ vars.AGENT_KIT_APP_ID || '' }}" in text, file
        assert "# app_private_key: ${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}" in text, file
