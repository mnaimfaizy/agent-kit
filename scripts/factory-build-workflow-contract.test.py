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
- a diff is checked against the plan's Allowed paths before anything is
  pushed, and the pushed bundle is the checked one.

Two seams: each workflow parsed as YAML, and a step's own script run under bash.
"""

import json
import os
import re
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
DIGEST = "Check this is the bundle the Allowed paths check read"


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
    # The Factory's own jobs hold nothing but the job token.
    for name in ("factory-check", "factory-finish"):
        job = workflow["jobs"][name]
        text = yaml.safe_dump(job, width=4096)
        assert "app" not in {k.split("_")[0] for k in (job.get("env") or {})}
        assert "secrets." not in text and "app-token" not in text
        for s in job["steps"]:
            if "GH_TOKEN" in s.get("env", {}):
                assert s["env"]["GH_TOKEN"] == "${{ github.token }}", (name, s.get("name"))
        assert job["permissions"] == {"contents": "read", "issues": "write"}


def test_the_token_is_minted_right_before_the_push_for_this_repository_alone() -> None:
    publish = jobs()["publish"]
    names = [s.get("name") for s in publish["steps"]]
    assert names.index(MINT) + 1 == names.index(PUSH), "the mint step is the one right before the push"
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


def test_publish_runs_only_for_a_build_that_passed_its_check() -> None:
    publish = jobs()["publish"]
    assert publish["needs"] == ["prepare", "launch", "factory-check"]
    condition = publish["if"]
    assert "!inputs.factory || needs.factory-check.outputs.ending == 'ok'" in condition
    assert "needs.launch.result == 'success'" in condition
    check = jobs()["factory-check"]
    assert check["needs"] == ["prepare", "launch"]
    assert "inputs.factory" in check["if"] and "needs.launch.result == 'success'" in check["if"]
    assert check["outputs"]["ending"] == "${{ steps.check.outputs.ending }}"
    assert check["outputs"]["bundle_sha256"] == "${{ steps.check.outputs.bundle_sha256 }}"
    run = step("factory-check", "Check the build against the plan's Allowed paths")["run"]
    assert "sweep.mjs build-check" in run and "${{" not in run


def test_the_pushed_bundle_is_the_bundle_that_was_checked() -> None:
    digest = step("publish", DIGEST)
    assert digest["if"] == "inputs.factory"
    assert digest["env"]["CHECKED"] == "${{ needs.factory-check.outputs.bundle_sha256 }}"
    names = [s.get("name") for s in jobs()["publish"]["steps"]]
    assert names.index(DIGEST) < names.index(MINT), "refused before the token exists"
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "implement-stage").mkdir()
        bundle = root / "implement-stage" / "branch.bundle"
        bundle.write_bytes(b"bundle")
        sha = subprocess.run(
            [
                shutil.which("shasum") or "sha256sum",
                *(["-a", "256"] if shutil.which("shasum") else []),
                bundle.as_posix(),
            ],
            capture_output=True,
            text=True,
            check=True,
        ).stdout.split()[0]
        script = root / "step.sh"
        script.write_text(digest["run"], encoding="utf-8")
        # The step uses sha256sum (the runner's); fake it where the host has none.
        fake = root / "bin"
        fake.mkdir()
        (fake / "sha256sum").write_text(f'#!/bin/sh\necho "{sha}  $1"\n', encoding="utf-8")
        (fake / "sha256sum").chmod(0o755)
        env = {**os.environ, "PATH": f"{fake}:{os.environ['PATH']}", "RUNNER_TEMP": tmp}
        ok = subprocess.run([bash(), script.as_posix()], env={**env, "CHECKED": sha}, capture_output=True, text=True)
        assert ok.returncode == 0, ok.stdout + ok.stderr
        for checked in ("", "0" * 64):
            bad = subprocess.run(
                [bash(), script.as_posix()], env={**env, "CHECKED": checked}, capture_output=True, text=True
            )
            assert bad.returncode == 1 and "Nothing was pushed" in bad.stdout


def test_statuses_and_comments_stay_on_the_job_token() -> None:
    publish = jobs()["publish"]
    text = "\n".join(s.get("run", "") for s in publish["steps"])
    for write in ("/comments", "/statuses", "gh issue", "gh pr comment", "--comment"):
        assert write not in text, f"the publish job writes {write} with the App's token"
    # The pull request is opened by the kit's trusted step, with the push step's token.
    push = step("publish", PUSH)
    assert push["env"]["GH_TOKEN"] == "${{ steps.app-token.outputs.token || github.token }}"
    assert "sweep.mjs build-pr" in push["run"]
    # The note for a Stage that left nothing is the job token's.
    finish = step("factory-finish", "Record a build that ended without a verified head")
    assert finish["env"]["GH_TOKEN"] == "${{ github.token }}"
    assert "sweep.mjs build-finish" in finish["run"]
    assert "always()" in jobs()["factory-finish"]["if"] and "inputs.factory" in jobs()["factory-finish"]["if"]
    assert finish["env"]["LAUNCH"] == "${{ needs.launch.result }}"
    assert finish["env"]["CHECK"] == "${{ needs.factory-check.outputs.ending }}"
    assert finish["env"]["PUBLISH"] == "${{ needs.publish.result }}"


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
    settings = step("prepare", "Check the harness, model, effort and credential")
    assert settings["env"]["FACTORY"] == "${{ inputs.factory }}"
    assert 'if [ "${FACTORY:-false}" = true ]; then launcher=true; fi' in settings["run"]
    choose = step("prepare", "Choose how the implementer runs")
    assert choose["env"]["FACTORY"] == "${{ inputs.factory }}"
    assert '[ "${FACTORY:-false}" != true ]' in choose["run"]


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
