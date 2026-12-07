"""Contract for the Factory's build Stage on the Workflow engine (#506, ADRs 0005, 0026, 0034):

- the `factory-build` Caller wraps the implement reusable with `factory: true`,
  passes the Claim and the Attempt through, names the branch by the rule the
  Dispatcher reads, grants what the reusable asks, and pins one Kit tag (the
  dogfood copy uses the local reusable);
- the reusable takes the Factory only behind an input that is off by default
  (its own suites, implement-launcher-workflow-contract.test.py and
  github-app-workflow-contract.test.py, pass unchanged);
- the publish job alone holds the App token: it is minted right before the push
  with Contents and Pull requests write for this repository, one job holds the
  key, and every status and comment is written by a job on GITHUB_TOKEN;
- the reusable gains steps and no job, a diff is checked against the plan's
  Allowed paths (handed over before the agent starts) before any token exists
  or anything is pushed, and the report job posts the note it leaves.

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
REUSABLE = WORKFLOWS / "agent-implement-reusable.yml"
BLUEPRINT = ROOT / "examples" / "factory" / "factory-build.yml"
DOGFOOD = WORKFLOWS / "factory-build.yml"
BUILDER_PROMPT = ROOT / ".github" / "agent-factory" / "builder-prompt.md"
CLI_PACKAGE = ROOT / "cli" / "package.json"
ACTION = "actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc"
MINT = "Mint the GitHub App token"
PUSH = "Validate the bundle and push the branch"
BRIEF = "Build the implement brief"
SETTINGS = "Check the Factory settings"
CHECK = "Check the build against the plan's Allowed paths"
RECORD = "Record how the build Stage ended"


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def triggers(doc: dict) -> dict:
    # PyYAML reads the bare key `on` as the boolean True.
    return doc[True] if True in doc else doc["on"]


def jobs() -> dict:
    return load(REUSABLE)["jobs"]


def step(job: str, name: str) -> dict:
    return next(s for s in jobs()[job]["steps"] if s.get("name") == name)


def bash() -> str:
    path = shutil.which("bash")
    assert path, "bash is required to run step scripts"
    return path


def node_eval(code: str) -> str:
    done = subprocess.run(
        ["node", "--input-type=module", "-e", code], cwd=ROOT, capture_output=True, text=True, check=True
    )
    return done.stdout.strip()


def test_the_factory_input_is_off_by_default_and_the_claim_and_attempt_are_plain_strings() -> None:
    inputs = triggers(load(REUSABLE))["workflow_call"]["inputs"]
    assert inputs["factory"]["type"] == "boolean" and inputs["factory"]["default"] is False
    assert inputs["factory"]["required"] is False
    for name in ("factory_claim", "factory_attempt"):
        assert inputs[name]["type"] == "string" and inputs[name]["default"] == ""
        assert inputs[name]["required"] is False


def test_the_callers_wrap_the_reusable_with_the_factory_input_and_the_claim() -> None:
    version = json.loads(CLI_PACKAGE.read_text(encoding="utf-8"))["version"]
    expected = {
        BLUEPRINT: f"mnaimfaizy/agent-kit/.github/workflows/agent-implement-reusable.yml@v{version}",
        DOGFOOD: "./.github/workflows/agent-implement-reusable.yml",
    }
    for path, uses in expected.items():
        doc = load(path)
        job = doc["jobs"]["build"]
        assert job["uses"] == uses, path.name
        with_ = job["with"]
        assert with_["factory"] is True
        assert with_["factory_claim"] == "${{ inputs.claim }}"
        assert with_["factory_attempt"] == "${{ inputs.attempt }}"
        assert with_["issue_number"] == "${{ inputs.issue }}"
        assert with_["trigger_label"] == ""
        assert with_["kill_switch"] == "${{ vars.AGENT_KIT_FACTORY_ENABLED != 'true' }}"
        # CI is the Stage's check, and the App's token starts it.
        assert "verify_commands" not in with_ and "ci_workflow" not in with_
        assert with_["app_id"] == "${{ vars.AGENT_KIT_APP_ID || '' }}"
        assert job["secrets"]["app_private_key"] == "${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}"
        assert doc["permissions"] == {"contents": "read"}
        assert "run-name" in doc and "claim=${{ inputs.claim }}" in doc["run-name"]
        offered = set(triggers(load(REUSABLE))["workflow_call"]["secrets"])
        assert set(job["secrets"]) <= offered, set(job["secrets"]) - offered
        # The Caller grants at least what each reusable job asks for.
        want: dict[str, str] = {}
        for reusable_job in jobs().values():
            for scope, level in reusable_job.get("permissions", {}).items():
                if level == "write" or scope not in want:
                    want[scope] = level
        for scope, level in want.items():
            assert job["permissions"].get(scope) == level, (path.name, scope)


def test_the_caller_names_the_branch_by_the_rule_the_dispatcher_reads() -> None:
    template = load(DOGFOOD)["jobs"]["build"]["with"]["branch_name_template"]
    assert load(BLUEPRINT)["jobs"]["build"]["with"]["branch_name_template"] == template
    named = template.replace("{{entityNumber}}", "7").replace("${{ inputs.attempt }}", "3")
    expected = node_eval(
        'import { buildBranch } from "./cli/src/factory/sweep/states.mjs"; console.log(buildBranch(7, 3));'
    )
    assert named == expected == "factory/7/attempt-3"
    # The Dispatcher starts the Caller by this file name.
    caller = node_eval(
        'import { callerFile } from "./cli/src/factory/engine/workflow-engine.mjs"; console.log(callerFile("build"));'
    )
    assert caller == DOGFOOD.name


def minting_jobs(workflow: dict) -> list[str]:
    return [
        name
        for name, job in workflow["jobs"].items()
        for s in job.get("steps", [])
        if "create-github-app-token" in s.get("uses", "")
    ]


# The jobs the reusable had before the Factory. A literal list, so the test reads no git history.
JOBS_BEFORE_THE_FACTORY = [
    "prepare",
    "implement",
    "launch",
    "publish",
    "verify",
    "open-pr",
    "draft-pr",
    "report",
    "keep-draft",
    "consume-label",
]


def test_the_factory_adds_steps_and_no_job() -> None:
    assert list(jobs()) == JOBS_BEFORE_THE_FACTORY, "agent-pipeline-contract holds the job set"


def test_only_the_publish_job_holds_the_app_token_in_a_factory_run() -> None:
    workflow = load(REUSABLE)
    # The two jobs that can hold it; the pull request job is off in the Factory.
    assert minting_jobs(workflow) == ["publish", "draft-pr"]
    assert "!inputs.factory" in workflow["jobs"]["draft-pr"]["if"]
    holders = [
        name
        for name, job in workflow["jobs"].items()
        if "app-token" in yaml.safe_dump(job, width=4096) or "app_private_key }}" in yaml.safe_dump(job, width=4096)
    ]
    assert holders == ["publish", "draft-pr"], "no other job names the token or the key"
    # In the publish job the token reaches the push step alone (which also opens the pull request).
    uses_token = [
        s.get("name")
        for s in workflow["jobs"]["publish"]["steps"]
        if "steps.app-token.outputs" in yaml.safe_dump(s, width=4096)
    ]
    assert uses_token == [PUSH]
    # The Allowed paths check runs without it, and without any GitHub credential.
    check = step("publish", CHECK)
    assert "GH_TOKEN" not in check["env"] and "app-token" not in yaml.safe_dump(check)
    assert "secrets." not in yaml.safe_dump(check)


def test_the_publish_job_reads_the_key_from_the_factory_publish_environment_in_a_factory_run_only() -> None:
    workflow = load(REUSABLE)
    # A Factory run names the environment `factory setup` stores the key in; any other run names none.
    assert workflow["jobs"]["publish"]["environment"] == "${{ inputs.factory && 'factory-publish' || '' }}"
    # No other job names an environment: the environment is scoped to the one job that mints the token.
    others = [name for name, job in workflow["jobs"].items() if name != "publish" and "environment" in job]
    assert others == []
    # The Caller cannot name one (a job that `uses:` a reusable cannot), so it keeps passing the key
    # by name, which GitHub resolves from the environment inside the job that declares it.
    for path in (BLUEPRINT, DOGFOOD):
        build = load(path)["jobs"]["build"]
        assert "environment" not in build
        assert build["secrets"]["app_private_key"] == "${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}"
        assert "inherit" not in str(build["secrets"])


def test_the_token_is_minted_right_before_the_push_for_this_repository_alone() -> None:
    publish = jobs()["publish"]
    names = [s.get("name") for s in publish["steps"]]
    assert names.index(MINT) + 1 == names.index(PUSH), "the mint step is the one right before the push"
    assert names.index(CHECK) < names.index(MINT), "nothing is minted for a build that failed its check"
    mint = step("publish", MINT)
    assert mint["uses"] == ACTION
    # No owner, no repositories (the current repository alone), no workflows
    # permission: Contents and Pull requests write, and an installation token
    # lasts one hour at most.
    assert mint["with"] == {
        "client-id": "${{ inputs.app_id }}",
        "private-key": "${{ secrets.app_private_key }}",
        "permission-contents": "write",
        "permission-pull-requests": "write",
    }
    assert "continue-on-error" not in mint
    for gated in (step("publish", MINT)["if"], step("publish", PUSH)["if"]):
        assert "!inputs.factory || steps.factory-check.outputs.ending == 'ok'" in gated
    assert "inputs.app_id != ''" in mint["if"]


def test_publish_checks_the_diff_before_any_push_from_the_paths_handed_over_before_the_agent() -> None:
    publish = jobs()["publish"]
    assert publish["needs"] == ["prepare", "launch"]
    check = step("publish", CHECK)
    assert check["if"] == "inputs.factory" and check["id"] == "factory-check"
    assert "sweep.mjs build-check" in check["run"] and "${{" not in check["run"]
    assert "--allowed-paths" in check["run"]
    outputs = publish["outputs"]
    assert outputs["factory_ending"] == "${{ steps.factory-check.outputs.ending }}"
    assert outputs["factory_note"] == "${{ steps.factory-check.outputs.note }}"
    # The paths are uploaded by the launch job's trusted step, before the agent runs.
    launch_names = [s.get("name") for s in jobs()["launch"]["steps"]]
    upload = step("launch", "Hand over the Factory's Allowed paths")
    assert upload["with"]["name"] == "agent-kit-factory-plan" and upload["if"] == "inputs.factory"
    assert launch_names.index(upload["name"]) < launch_names.index("Run the implementer (agent-kit stage implement)")
    download = step("publish", "Fetch the Factory's Allowed paths")
    assert download["with"]["name"] == "agent-kit-factory-plan" and download["if"] == "inputs.factory"
    names = [s.get("name") for s in publish["steps"]]
    assert names.index(download["name"]) < names.index(CHECK)


def test_statuses_and_comments_stay_on_the_job_token() -> None:
    publish = jobs()["publish"]
    text = "\n".join(s.get("run", "") for s in publish["steps"])
    for write in ("/comments", "/statuses", "gh issue", "gh pr comment", "--comment"):
        assert write not in text, f"the publish job writes {write} with the App's token"
    # The pull request is opened by the kit's trusted step, with the push step's token.
    push = step("publish", PUSH)
    assert push["env"]["GH_TOKEN"] == "${{ steps.app-token.outputs.token || github.token }}"
    assert "sweep.mjs build-pr" in push["run"]
    # The note is posted by the report job: GITHUB_TOKEN, issues: write, and nothing else.
    report = jobs()["report"]
    assert report["permissions"] == {"issues": "write"}
    record = step("report", RECORD)
    assert record["if"] == "inputs.factory"
    assert record["env"]["GH_TOKEN"] == "${{ github.token }}"
    assert "secrets." not in yaml.safe_dump(record) and "app-token" not in yaml.safe_dump(record)
    assert record["env"]["LAUNCH"] == "${{ needs.launch.result }}"
    assert record["env"]["PUBLISH"] == "${{ needs.publish.result }}"
    assert record["env"]["ENDING"] == "${{ needs.publish.outputs.factory_ending }}"
    assert record["env"]["NOTE"] == "${{ needs.publish.outputs.factory_note }}"
    assert "${{" not in record["run"]
    # It runs even when the status comment could not be posted.
    assert "inputs.factory" in report["if"] and "always()" in report["if"]
    assert step("report", "Edit the status comment to the outcome")["if"] == "needs.prepare.outputs.comment_id != ''"


def run_record(env: dict[str, str]) -> tuple[subprocess.CompletedProcess, list[list[str]]]:
    """The report job's record step, with a gh that logs its arguments."""
    run = step("report", RECORD)["run"]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "bin").mkdir()
        (root / "bin" / "gh").write_text(
            '#!/bin/sh\nprintf \'%s\\0\' "$@" >> "$CALLS"\nprintf \'\\1\' >> "$CALLS"\n', encoding="utf-8"
        )
        (root / "bin" / "gh").chmod(0o755)
        script = root / "step.sh"
        script.write_text(run, encoding="utf-8")
        full = {
            **os.environ,
            "PATH": f"{root / 'bin'}:{os.environ['PATH']}",
            "CALLS": (root / "calls").as_posix(),
            "GITHUB_REPOSITORY": "o/r",
            "ISSUE": "7",
            "CLAIM": "b7",
            "ATTEMPT": "2",
            "LAUNCH": "success",
            "PUBLISH": "success",
            "ENDING": "ok",
            "NOTE": "",
            "PR_URL": "https://github.com/o/r/pull/9",
            **env,
        }
        done = subprocess.run([bash(), script.as_posix()], env=full, cwd=root, capture_output=True, text=True)
        calls = []
        if (root / "calls").exists():
            for call in (root / "calls").read_text(encoding="utf-8").split("\x01"):
                if call:
                    calls.append(call.split("\0")[:-1])
        return done, calls


def b64(text: str) -> str:
    import base64

    return base64.b64encode(text.encode()).decode()


def test_the_report_posts_the_note_the_check_left_and_a_note_for_a_stage_that_left_nothing() -> None:
    # A build that ended in a pull request leaves nothing.
    done, calls = run_record({})
    assert done.returncode == 0 and calls == []
    # The check's own note (a refused diff, or a wider-paths request), as the trusted step wrote it.
    for ending in ("failed", "wider-paths"):
        note = f"<!-- factory:build-failed v=1 claim=b7 -->\nmulti\nline {ending}"
        done, calls = run_record({"ENDING": ending, "NOTE": b64(note), "PUBLISH": "failure", "PR_URL": ""})
        assert done.returncode == 0, done.stdout + done.stderr
        assert calls == [["api", "-X", "POST", "repos/o/r/issues/7/comments", "-f", f"body={note}"]]
    # A Stage that left nothing: one failed Attempt, in the kit's own words.
    for env, said in (
        ({"LAUNCH": "failure", "PUBLISH": "skipped", "ENDING": "", "PR_URL": ""}, "left no usable result"),
        ({"ENDING": "", "PR_URL": ""}, "was not checked"),
        ({"PUBLISH": "failure", "PR_URL": ""}, "push or the pull request failed"),
    ):
        done, calls = run_record(env)
        assert done.returncode == 0, done.stdout + done.stderr
        assert len(calls) == 1 and calls[0][:5] == ["api", "-X", "POST", "repos/o/r/issues/7/comments", "-f"]
        body = calls[0][5].removeprefix("body=")
        assert body.startswith("<!-- factory:build-failed v=1 claim=b7 -->\n") and said in body and "attempt 2" in body
    # The sweep reads that marker back for exactly this Claim, from the engine alone.
    read = node_eval(
        'import { buildFailureFor } from "./cli/src/factory/build/notes.mjs";'
        'const body = "<!-- factory:build-failed v=1 claim=b7 -->\\nx";'
        'const bot = "github-actions[bot]";'
        "console.log(JSON.stringify(buildFailureFor([{ id: 1, author: bot, body }], (l) => l === bot, 'b7')));"
    )
    assert json.loads(read) == {"commentId": 1}


def test_the_report_names_the_pull_request_the_publish_job_opened() -> None:
    env = step("report", "Edit the status comment to the outcome")["env"]
    assert env["PR_URL"] == "${{ needs.draft-pr.outputs.url || needs.publish.outputs.pr_url }}"
    assert jobs()["publish"]["outputs"]["pr_url"] == "${{ steps.push.outputs.url }}"


def run_push(factory: str) -> list[str]:
    """The push step's script with fakes for node and base64: the calls it makes."""
    run = step("publish", PUSH)["run"]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "bin").mkdir()
        (root / "implement-stage").mkdir()
        (root / ".github" / "agent-review-response").mkdir(parents=True)
        (root / ".github" / "agent-review-response" / "review-response.mjs").write_text("//", encoding="utf-8")
        out = root / "output.txt"
        out.write_text("", encoding="utf-8")
        (root / "bin" / "node").write_text(
            '#!/bin/sh\necho "$@" >> "$CALLS"\ncase "$*" in *" push "*) echo "sha=%s" >> "$GITHUB_OUTPUT";; esac\n'
            % ("a" * 40),
            encoding="utf-8",
        )
        (root / "bin" / "base64").write_text("#!/bin/sh\necho cmVzdWx0\n", encoding="utf-8")
        for name in ("node", "base64"):
            (root / "bin" / name).chmod(0o755)
        script = root / "step.sh"
        script.write_text(run, encoding="utf-8")
        env = {
            **os.environ,
            "PATH": f"{root / 'bin'}:{os.environ['PATH']}",
            "RUNNER_TEMP": tmp,
            "GITHUB_OUTPUT": out.as_posix(),
            "CALLS": (root / "calls").as_posix(),
            "BASE_SHA": "b" * 40,
            "BRANCH": "factory/7/attempt-1",
            "BASE": "main",
            "FACTORY": factory,
            "ISSUE": "7",
            "GH_TOKEN": "app",
        }
        done = subprocess.run([bash(), script.as_posix()], env=env, cwd=root, capture_output=True, text=True)
        assert done.returncode == 0, done.stdout + done.stderr
        return (root / "calls").read_text(encoding="utf-8").splitlines()


def test_the_push_step_opens_the_pull_request_only_in_a_factory_run() -> None:
    plain = run_push("false")
    assert len(plain) == 1 and "implement-publish.mjs push" in plain[0]
    factory = run_push("true")
    assert len(factory) == 2 and "implement-publish.mjs push" in factory[0]
    assert "sweep.mjs build-pr" in factory[1]
    assert f"--sha {'a' * 40}" in factory[1] and "--issue 7" in factory[1]
    # The commit the run started from: the runner proves it is the branch's merge base.
    assert f"--merge-base {'b' * 40}" in factory[1]
    assert "--branch factory/7/attempt-1" in factory[1]
    env = step("publish", PUSH)["env"]
    assert env["FACTORY"] == "${{ inputs.factory }}" and env["ISSUE"] == "${{ inputs.issue_number }}"
    assert "${{" not in step("publish", PUSH)["run"]


def run_settings(extra: dict[str, str], bundle: bool = True) -> subprocess.CompletedProcess:
    """The `Check the Factory settings` script, for a Consumer's repository."""
    run = step("prepare", SETTINGS)["run"]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        if bundle:
            (root / ".github" / "agent-factory").mkdir(parents=True)
            (root / ".github" / "agent-factory" / "sweep.mjs").write_text("//", encoding="utf-8")
        script = root / "step.sh"
        script.write_text(run, encoding="utf-8")
        env = {
            **os.environ,
            "APP_ID": "12345",
            "VERIFY": "",
            "CLAIM": "n7a2",
            "ATTEMPT": "2",
            "ISSUE": "7",
            "TEMPLATE": "factory/{{entityNumber}}/attempt-2",
            **extra,
        }
        return subprocess.run([bash(), script.as_posix()], env=env, cwd=root, capture_output=True, text=True)


def test_the_factory_settings_are_checked_before_any_agent_starts() -> None:
    assert step("prepare", SETTINGS)["if"] == "inputs.factory"
    names = [s.get("name") for s in jobs()["prepare"]["steps"]]
    assert names.index(SETTINGS) < names.index("Name the branch")
    ok = run_settings({})
    assert ok.returncode == 0, ok.stdout
    for extra, said in (
        ({"APP_ID": ""}, "needs the GitHub App"),
        ({"VERIFY": "npm test"}, "takes no verify_commands"),
        ({"TEMPLATE": "factory/{{entityNumber}}/attempt-1"}, "branch_name_template must be"),
        ({"TEMPLATE": ""}, "branch_name_template must be"),
        ({"CLAIM": "a b"}, "factory_claim"),
        ({"ATTEMPT": "0"}, "factory_attempt"),
        ({"ISSUE": "x"}, "issue_number"),
    ):
        bad = run_settings(extra)
        assert bad.returncode == 1 and said in bad.stdout, (extra, bad.stdout)
    missing = run_settings({}, bundle=False)
    assert missing.returncode == 1 and "sweep.mjs is missing" in missing.stdout


def test_the_factory_keeps_a_consumer_on_claude_code_on_the_launcher() -> None:
    # The settings step's env is held by stage-settings-contract: the Factory touches the next step.
    assert "FACTORY" not in step("prepare", "Check the harness, model, effort and credential")["env"]
    choose = step("prepare", "Choose how the implementer runs")
    assert choose["env"]["FACTORY"] == "${{ inputs.factory }}"
    assert 'if [ "${FACTORY:-false}" = true ]; then LAUNCHER=true; fi' in choose["run"]
    assert '[ "${FACTORY:-false}" != true ]' in choose["run"], "never demoted to claude-code-action"


def run_brief(factory: str) -> str:
    run = step("launch", BRIEF)["run"]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "bin").mkdir()
        (root / "bin" / "gh").write_text('#!/bin/sh\ncase "$*" in *title*) echo T;; *) echo ISSUE-TEXT;; esac\n')
        (root / "bin" / "gh").chmod(0o755)
        shutil.copytree(ROOT / ".github" / "agent-factory", root / ".github" / "agent-factory")
        (root / "temp" / "implement-in").mkdir(parents=True)
        (root / "temp" / "implement-in" / "allowed-paths.txt").write_text("docs/**\nREADME.md\n", encoding="utf-8")
        script = root / "step.sh"
        script.write_text(run, encoding="utf-8")
        env = {
            **os.environ,
            "PATH": f"{root / 'bin'}:{os.environ['PATH']}",
            "RUNNER_TEMP": (root / "temp").as_posix(),
            "GITHUB_REPOSITORY": "o/r",
            "GH_TOKEN": "x",
            "ISSUE": "7",
            "VERIFY": "",
            "FACTORY": factory,
        }
        done = subprocess.run([bash(), script.as_posix()], env=env, cwd=root, capture_output=True, text=True)
        assert done.returncode == 0, done.stdout + done.stderr
        return (root / "temp" / "implement-brief.md").read_text(encoding="utf-8")


def test_the_brief_names_the_allowed_paths_and_the_wider_paths_ending_only_for_the_factory() -> None:
    assert step("launch", BRIEF)["env"]["FACTORY"] == "${{ inputs.factory }}"
    plain = run_brief("false")
    assert "Allowed paths" not in plain and "wider-paths" not in plain
    factory = run_brief("true")
    assert "## Allowed paths (Factory build)" in factory
    assert "- docs/**" in factory and "- README.md" in factory
    assert "agent-kit-wider-paths" in factory and "wider-paths:" in factory
    # The untrusted issue text is still fenced, and still before the kit's own rules.
    assert factory.index("</untrusted_issue_context>") < factory.index("## Allowed paths (Factory build)")
    assert factory.startswith(plain[: plain.index("</untrusted_issue_context>")])
    assert BUILDER_PROMPT.is_file()


def test_the_plan_is_read_by_the_kit_owned_step_only_in_the_factory() -> None:
    read = step("launch", "Read the Factory's verified plan and its Allowed paths")
    assert read["if"] == "inputs.factory"
    assert "sweep.mjs build-plan" in read["run"] and "${{" not in read["run"]
    assert step("launch", "Extract verified plan only from trusted marker + author")["if"] == "${{ !inputs.factory }}"
    # The agent's job still holds no write credential.
    launch = jobs()["launch"]
    assert launch["permissions"] == {"contents": "read", "issues": "read", "packages": "read"}


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("factory-build-workflow-contract tests passed")
