"""Contract for the Fix pass in security-audit-reusable.yml (ADR 0055): the
trusted verdict is staged from the trusted commit and digest-checked, the
Launcher is asked for a patch only where that verdict can judge it, the draft
advisory marks what was fixed, the `result` output is one of four words, and
the patch is the one thing the job hands on. Outside the Factory a second job,
where no agent runs, pushes that patch with the fix token or suggests it, and a
head that is not clean fails the audit's check. Nothing public carries a
finding, a count or a severity."""

import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "security-audit-reusable.yml"
PUBLISH = ROOT / ".github" / "security-audit" / "publish-draft-advisory.sh"
PROMPT = ROOT / ".github" / "security-audit" / "prompt.md"
FIX_FILES = (
    ".github/agent-runtime/security-fix.mjs",
    ".github/agent-runtime/implement-publish.mjs",
    ".github/agent-review-response/review-response.mjs",
)
CLASSIFY = "Classify the findings and the patch"
RESULT = "Factory result (a bare verdict)"
HAND_ON = "Hand on the Fix pass patch"


def steps() -> list:
    return yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]["security_audit"]["steps"]


def step(name: str) -> dict:
    return next(s for s in steps() if s.get("name") == name)


def names() -> list:
    return [s.get("name") for s in steps()]


def bash(script: str, env: dict, cwd: Path) -> subprocess.CompletedProcess:
    path = shutil.which("bash")
    assert path
    file = Path(tempfile.mkdtemp()) / "step.sh"
    file.write_text(script, encoding="utf-8", newline="\n")
    return subprocess.run(
        [path, file.as_posix()], env={**os.environ, **env}, cwd=cwd, capture_output=True, text=True, check=False
    )


def git(cwd: Path, *args: str) -> str:
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "github-actions[bot]",
        "GIT_AUTHOR_EMAIL": "41898282+github-actions[bot]@users.noreply.github.com",
        "GIT_COMMITTER_NAME": "github-actions[bot]",
        "GIT_COMMITTER_EMAIL": "41898282+github-actions[bot]@users.noreply.github.com",
    }
    return subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True, check=True).stdout.strip()


def test_the_audit_brief_asks_for_each_findings_placement() -> None:
    prompt = PROMPT.read_text(encoding="utf-8")
    assert "- **Introduced:** yes | no | unsure" in prompt
    assert "including code the pull request makes reachable" in prompt


def test_the_verdict_is_staged_from_the_trusted_commit_in_pr_mode_only() -> None:
    run = step("Stage trusted audit scripts outside the agent workspace")["run"]
    for file in FIX_FILES:
        assert file in run, file
    assert '"$MODE" = pr' in run
    assert 'git show "$TRUSTED_SHA:$file"' in run


def stage_scripts(repo: Path, mode: str) -> tuple:
    runner = Path(tempfile.mkdtemp())
    output = runner / "output"
    output.touch()
    result = bash(
        step("Stage trusted audit scripts outside the agent workspace")["run"],
        {
            "TRUSTED_SHA": git(repo, "rev-parse", "HEAD"),
            "MODE": mode,
            "RUNNER_TEMP": runner.as_posix(),
            "GITHUB_OUTPUT": output.as_posix(),
            "BASE_BRANCH": "",
        },
        repo,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    outputs = dict(line.split("=", 1) for line in output.read_text().splitlines())
    return runner, outputs


def trusted_repo(files: tuple = FIX_FILES) -> Path:
    repo = Path(tempfile.mkdtemp())
    git(repo, "init", "-q")
    for file in (
        ".github/security-audit/publish-draft-advisory.sh",
        ".github/security-audit/notify-email.sh",
        ".github/security-audit/status-comment.sh",
        *files,
    ):
        (repo / file).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / file, repo / file)
    (repo / "app.js").write_text("app\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "init")
    return repo


def test_a_repository_without_the_verdicts_files_runs_the_audit_without_a_fix_pass() -> None:
    for missing in FIX_FILES:
        _, outputs = stage_scripts(trusted_repo(tuple(f for f in FIX_FILES if f != missing)), "pr")
        assert "fix_sha256" not in outputs, missing
    _, outputs = stage_scripts(trusted_repo(), "full")
    assert "fix_sha256" not in outputs


def classify(repo: Path, runner: Path, digest: str, report: str, code: str = "0") -> tuple:
    (repo / ".tmp").mkdir(exist_ok=True)
    (repo / ".tmp" / "report.md").write_text(report, encoding="utf-8")
    output = runner / "classified"
    output.write_text("")
    result = bash(
        step(CLASSIFY)["run"],
        {
            "STAGE_CODE": code,
            "FIX_SHA256": digest,
            "STAGED_DIR": (runner / "security-audit-staged").as_posix(),
            "RUNNER_TEMP": runner.as_posix(),
            "REPORT_PATH": ".tmp/report.md",
            "HEAD_SHA": git(repo, "rev-parse", "HEAD"),
            "FINDINGS_LEDGER_PATH": "security/ledger.md",
            "THREAT_MODEL_PATH": "security/model.md",
            "SKILL_DIR": ".agents/skills/security-audit",
            "AUDIT_PROMPT_PATH": ".github/security-audit/prompt.md",
            "GITHUB_OUTPUT": output.as_posix(),
        },
        repo,
    )
    return result, output.read_text().strip()


def patch(repo: Path, runner: Path, path: str) -> None:
    head = git(repo, "rev-parse", "HEAD")
    (repo / path).parent.mkdir(parents=True, exist_ok=True)
    (repo / path).write_text("fixed\n")
    git(repo, "add", path)
    git(repo, "commit", "-qm", "fix(security): apply the security audit Fix pass")
    (runner / "security-fix").mkdir(exist_ok=True)
    git(repo, "bundle", "create", "-q", (runner / "security-fix" / "fix.bundle").as_posix(), f"^{head}", "HEAD")
    git(repo, "reset", "-q", "--hard", head)


def fixture(name: str) -> str:
    return (ROOT / "scripts" / "fixtures" / "security-fix" / f"{name}.md").read_text(encoding="utf-8")


def test_the_classify_step_runs_the_staged_verdict_and_prints_nothing() -> None:
    for path, expected in (("app.js", "fixed"), (".github/workflows/ci.yml", "suggest")):
        repo = trusted_repo()
        runner, outputs = stage_scripts(repo, "pr")
        patch(repo, runner, path)
        result, output = classify(repo, runner, outputs["fix_sha256"], fixture("introduced-only"))
        assert result.returncode == 0, result.stdout + result.stderr
        assert result.stdout + result.stderr == ""
        assert output == f"result={expected}"


def test_a_staged_file_changed_after_staging_gives_no_verdict() -> None:
    repo = trusted_repo()
    runner, outputs = stage_scripts(repo, "pr")
    staged = runner / "security-audit-staged" / "fix" / FIX_FILES[2]
    staged.write_text(staged.read_text() + "\n// changed\n")
    result, output = classify(repo, runner, outputs["fix_sha256"], fixture("no-findings"))
    assert result.returncode != 0
    assert output == ""


def test_an_incomplete_run_gives_no_verdict() -> None:
    repo = trusted_repo()
    runner, outputs = stage_scripts(repo, "pr")
    result, output = classify(repo, runner, outputs["fix_sha256"], fixture("no-findings"), code="3")
    assert result.returncode == 0 and output == ""


def test_a_failed_classification_never_stops_the_private_delivery() -> None:
    assert step(CLASSIFY)["continue-on-error"] is True
    order = names()
    assert order.index(CLASSIFY) < order.index("Publish draft GHSA (required private delivery)")
    assert order.index("Collect transcript") < order.index(CLASSIFY)


def test_the_launcher_is_asked_for_a_patch_only_where_the_verdict_is_staged() -> None:
    launch = step("Run security audit (agent-kit stage audit)")
    assert launch["env"]["FIX_PASS"] == (
        "${{ steps.stage.outputs.fix_sha256 != '' && steps.delivery.outputs.fix_pass != 'false' }}"
    )
    assert 'if [ "${FIX_PASS:-false}" = true ]; then' in launch["run"]
    assert 'args+=(--bundle "$RUNNER_TEMP/security-fix/fix.bundle")' in launch["run"]


def result_of(**env: str) -> str:
    out = Path(tempfile.mkdtemp()) / "output"
    out.touch()
    base = {
        "STAGE_CODE": "0",
        "EMPTY_REPORT": "",
        "PUBLISHED": "success",
        "MISMATCH": "false",
        "COUNT": "2",
        "CLASSIFIES": "true",
        "CLASSIFIED": "",
    }
    env = {**base, **env}
    # The publish and parse steps leave the mismatch and the count in a private file, not in env.
    verdict_dir = out.parent / "security-audit-verdict"
    verdict_dir.mkdir()
    (verdict_dir / "publish").write_text(f"format_mismatch={env.pop('MISMATCH')}\n", encoding="utf-8")
    (verdict_dir / "count").write_text(f"{env.pop('COUNT')}\n", encoding="utf-8")
    env |= {"GITHUB_OUTPUT": out.as_posix(), "RUNNER_TEMP": out.parent.as_posix()}
    result = bash(step(RESULT)["run"], env, out.parent)
    assert result.returncode == 0 and result.stdout + result.stderr == ""
    return out.read_text().strip().removeprefix("result=")


def test_the_result_is_the_trusted_verdict_and_held_without_one() -> None:
    for word in ("clean", "held", "fixed", "suggest"):
        assert result_of(CLASSIFIED=word) == word
    # Pre-existing findings alone are clean, whatever the count.
    assert result_of(CLASSIFIED="clean", COUNT="5") == "clean"
    assert result_of(CLASSIFIED="") == "held"
    assert result_of(CLASSIFIED="", COUNT="0") == "held"
    assert result_of(CLASSIFIED="passed") == "held"


def test_a_verdict_counts_only_for_a_completed_filed_audit() -> None:
    for change in (
        {"PUBLISHED": "failure"},
        {"STAGE_CODE": "3"},
        {"EMPTY_REPORT": "true"},
        {"MISMATCH": "true"},
    ):
        for word in ("clean", "held", "fixed", "suggest"):
            assert result_of(CLASSIFIED=word, **change) == "incomplete", (word, change)


def test_the_result_is_set_in_the_factory_and_on_every_pr_audit() -> None:
    assert step(RESULT)["if"] == "${{ always() && (inputs.factory || inputs.mode == 'pr') }}"
    data = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    call = (data[True] if True in data else data["on"])["workflow_call"]
    description = call["outputs"]["result"]["description"]
    for word in ("`clean`", "`held`", "`fixed`", "`suggest`", "`incomplete`"):
        assert word in description, word


def test_the_patch_is_the_one_thing_the_job_hands_on() -> None:
    uploads = [s for s in steps() if "upload-artifact" in s.get("uses", "")]
    assert [s["name"] for s in uploads] == [HAND_ON]
    hand_on = uploads[0]
    assert hand_on["with"] == {
        "name": "security-fix-patch",
        "path": "${{ runner.temp }}/security-fix/fix.bundle",
        "if-no-files-found": "error",
        "retention-days": 1,
    }
    assert hand_on["if"] == (
        "${{ always() && (steps.factory_result.outputs.result == 'fixed' "
        "|| steps.factory_result.outputs.result == 'suggest') }}"
    )


def jobs() -> dict:
    return yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]


def fix_step(name: str) -> dict:
    return next(s for s in jobs()["security_fix"]["steps"] if s.get("name") == name)


DELIVERY = "Check the Fix pass patch can be delivered"
ROUTE = "Read where the patch goes"
PUSH = "Push the fix and mark the advisory"
SUGGEST = "Suggest the fix"
HOLD = "Hold the merge until the head is clean"
FIX_TOKEN = "secrets.security_fix_token"


def test_the_audit_job_pushes_nothing_and_posts_no_suggestion() -> None:
    text = json.dumps(steps())
    assert "git push" not in text
    assert "/reviews" not in text
    assert "security-push.mjs push" not in text


def test_the_fix_token_is_optional_and_only_the_push_step_holds_it() -> None:
    data = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    call = (data[True] if True in data else data["on"])["workflow_call"]
    assert call["secrets"]["security_fix_token"]["required"] is False

    held = []
    for job_name, job in jobs().items():
        assert FIX_TOKEN not in json.dumps(job.get("env", {})), job_name
        for each in job["steps"]:
            # Whether it was passed is a boolean, not the token.
            text = json.dumps(each).replace("${{ secrets.security_fix_token != '' }}", "")
            if FIX_TOKEN in text:
                held.append((job_name, each["name"]))
    assert held == [("security_fix", PUSH)]
    assert fix_step(PUSH)["env"]["AGENT_KIT_SECURITY_FIX_TOKEN"] == "${{ secrets.security_fix_token }}"


def test_the_fix_job_runs_no_agent_on_a_runner_of_its_own_and_never_in_the_factory() -> None:
    job = jobs()["security_fix"]
    assert job["needs"] == "security_audit"
    assert job["if"] == (
        "${{ !cancelled() && !inputs.factory && inputs.mode == 'pr' && "
        "(needs.security_audit.outputs.result == 'fixed' || needs.security_audit.outputs.result == 'suggest') }}"
    )
    assert job["permissions"] == {"contents": "read", "pull-requests": "write"}
    text = json.dumps(job)
    for secret in ("anthropic_api_key", "claude_code_oauth_token", "openai_api_key", "gemini_api_key"):
        assert secret not in text, secret
    assert "stage audit" not in text


def test_the_fix_job_runs_the_trusted_commits_script_and_never_the_head() -> None:
    checkout = jobs()["security_fix"]["steps"][0]
    assert checkout["uses"].startswith("actions/checkout@")
    assert checkout["with"] == {
        "ref": "${{ needs.security_audit.outputs.trusted_sha || '0000000000000000000000000000000000000000' }}",
        "fetch-depth": 0,
        "persist-credentials": False,
    }
    outputs = jobs()["security_audit"]["outputs"]
    assert outputs["trusted_sha"] == "${{ steps.restore.outputs.runtime_sha }}"
    assert outputs["head_sha"] == "${{ steps.delivery.outputs.head }}"


def test_only_a_patch_routed_to_push_is_pushed() -> None:
    assert fix_step(PUSH)["if"] == "${{ steps.route.outputs.route == 'push' }}"
    assert fix_step(SUGGEST)["if"] == "${{ steps.route.outputs.route == 'suggest' }}"
    assert fix_step(ROUTE)["id"] == "route"
    for name, command in ((ROUTE, "route"), (PUSH, "push"), (SUGGEST, "suggest")):
        assert f"security-push.mjs {command} " in fix_step(name)["run"], name
    assert "ADVISORY_TOKEN" not in fix_step(SUGGEST)["env"]


def delivery(repo: Path, head_repo: str = "o/r", **env: str) -> tuple:
    work = Path(tempfile.mkdtemp())
    gh = work / "gh"
    gh.write_text(f'#!/usr/bin/env bash\necho "$@" >> "{work}/gh.log"\necho "{head_repo}"\n', encoding="utf-8")
    gh.chmod(0o755)
    output = work / "output"
    output.touch()
    sha = git(repo, "rev-parse", "HEAD")
    result = bash(
        step(DELIVERY)["run"],
        {
            "PATH": f"{work}{os.pathsep}{os.environ['PATH']}",
            "GITHUB_REPOSITORY": "o/r",
            "GITHUB_OUTPUT": output.as_posix(),
            "PR_NUMBER": "7",
            "HEAD_SHA": sha,
            "TRUSTED_SHA": sha,
            "HARNESS": "claude-code",
            "KIT_REPOSITORY": "true",
            "HAS_FIX_TOKEN": "true",
            **env,
        },
        repo,
    )
    outputs = dict(line.split("=", 1) for line in output.read_text().splitlines())
    return result, outputs


def delivery_repo() -> Path:
    return trusted_repo((*FIX_FILES, ".github/agent-runtime/security-push.mjs"))


def test_the_delivery_check_comes_before_the_agent() -> None:
    order = names()
    assert order.index(DELIVERY) < order.index("Run security audit (agent-kit stage audit)")
    check = step(DELIVERY)
    assert check["if"] == "${{ inputs.mode == 'pr' && !inputs.factory && steps.stage.outputs.fix_sha256 != '' }}"
    assert check["env"]["HAS_FIX_TOKEN"] == "${{ secrets.security_fix_token != '' }}"


def test_a_missing_fix_token_refuses_a_same_repository_pull_request() -> None:
    repo = delivery_repo()
    for head_repo in ("o/r", "O/R"):
        result, _ = delivery(repo, head_repo, HAS_FIX_TOKEN="false")
        assert result.returncode == 1, result.stdout + result.stderr
        assert "AGENT_KIT_SECURITY_FIX_TOKEN" in result.stdout


def test_a_fork_needs_no_fix_token() -> None:
    for head_repo in ("someone/r", ""):
        result, outputs = delivery(delivery_repo(), head_repo, HAS_FIX_TOKEN="false")
        assert result.returncode == 0, result.stdout + result.stderr
        assert outputs.get("fix_pass") != "false"


def test_where_the_fix_pass_is_off_the_token_is_not_asked_for() -> None:
    repo = delivery_repo()
    result, outputs = delivery(repo, HAS_FIX_TOKEN="false", KIT_REPOSITORY="false")
    assert result.returncode == 0, result.stdout + result.stderr
    assert outputs["head"] == git(repo, "rev-parse", "HEAD")


def test_without_the_push_script_there_is_no_fix_pass() -> None:
    result, outputs = delivery(trusted_repo(), HAS_FIX_TOKEN="false")
    assert result.returncode == 0, result.stdout + result.stderr
    assert outputs["fix_pass"] == "false"
    assert "security-push.mjs" in result.stdout


def fix_commit(message: str, committer: str) -> Path:
    repo = delivery_repo()
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "a",
        "GIT_AUTHOR_EMAIL": "a@example.com",
        "GIT_COMMITTER_NAME": committer,
        "GIT_COMMITTER_EMAIL": "42+octo@users.noreply.github.com",
    }
    subprocess.run(["git", "commit", "-q", "--allow-empty", "-m", message], cwd=repo, env=env, check=True)
    return repo


MESSAGE = "fix(security): apply the security audit Fix pass"
COMMITTER = "Agent-kit security fix"


def test_the_kits_own_fix_commit_gets_no_second_fix_pass() -> None:
    result, outputs = delivery(fix_commit(MESSAGE, COMMITTER), HAS_FIX_TOKEN="false")
    assert result.returncode == 0, result.stdout + result.stderr
    assert outputs["fix_pass"] == "false"


def test_any_other_commit_keeps_its_fix_pass() -> None:
    for message, committer in ((MESSAGE, "Someone"), ("a change", COMMITTER), (f"{MESSAGE}\n\nmore", COMMITTER)):
        result, outputs = delivery(fix_commit(message, committer))
        assert result.returncode == 0, result.stdout + result.stderr
        assert "fix_pass" not in outputs, (message, committer)


def test_the_check_matches_what_the_push_step_commits() -> None:
    push = (ROOT / ".github" / "agent-runtime" / "security-push.mjs").read_text(encoding="utf-8")
    assert f'FIX_COMMITTER_NAME = "{COMMITTER}"' in push
    run = step(DELIVERY)["run"]
    assert f'"{COMMITTER}"' in run and f'"{MESSAGE}"' in run


def test_the_check_names_the_harnesses_whose_fix_pass_is_cited() -> None:
    facts = json.loads((ROOT / "cli" / "harnesses.json").read_text(encoding="utf-8"))
    cited = sorted(
        name
        for name, harness in facts["harnesses"].items()
        if harness["supportLevels"].get("security-audit", {}).get("fixPass")
    )
    listed = re.search(r'^\s*fix_pass_harnesses="([^"]*)"$', step(DELIVERY)["run"], re.MULTILINE)
    assert listed and sorted(listed.group(1).split()) == cited


def test_a_head_that_is_not_clean_fails_the_check_outside_the_factory() -> None:
    hold = step(HOLD)
    assert hold["if"] == (
        "${{ (success() || (failure() && steps.launch.outputs.refused == 'reporting-eligibility')) && "
        "!inputs.factory && inputs.mode == 'pr' && steps.factory_result.outputs.result != 'clean' }}"
    )
    # Last, so the patch is handed on and the status comment edited first.
    assert names()[-1] == HOLD
    result = bash(hold["run"], {}, ROOT)
    assert result.returncode == 1


def test_both_callers_pass_the_fix_token_and_audit_a_pushed_head() -> None:
    for caller in (
        ROOT / "examples" / "security-audit-caller.yml",
        ROOT / ".github" / "workflows" / "dogfood-security-audit.yml",
    ):
        data = yaml.safe_load(caller.read_text(encoding="utf-8"))
        assert data["jobs"]["audit"]["secrets"]["security_fix_token"] == "${{ secrets.AGENT_KIT_SECURITY_FIX_TOKEN }}"
        on = data[True] if True in data else data["on"]
        assert "synchronize" in on["pull_request"]["types"], caller.name


def publish(report: str, fix_head: str) -> str:
    """The advisory body the publisher builds, taken from a fake gh."""
    work = Path(tempfile.mkdtemp())
    (work / "report.md").write_text(report, encoding="utf-8")
    gh = work / "gh"
    gh.write_text('#!/usr/bin/env bash\ncat > "$PAYLOAD_FILE"\necho \'{"ghsa_id":"GHSA-x"}\'\n', encoding="utf-8")
    gh.chmod(0o755)
    result = subprocess.run(
        [shutil.which("bash"), PUBLISH.as_posix(), "report.md"],
        cwd=work,
        env={
            **os.environ,
            "PATH": f"{work}{os.pathsep}{os.environ['PATH']}",
            "GITHUB_REPOSITORY": "o/r",
            "RUNNER_TEMP": work.as_posix(),
            "PAYLOAD_FILE": (work / "payload.json").as_posix(),
            "SECURITY_AUDIT_MODE": "pr",
            "SECURITY_AUDIT_FIX_HEAD": fix_head,
            "GITHUB_OUTPUT": "",
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "FINDING-" not in result.stdout + result.stderr
    return json.loads((work / "payload.json").read_text(encoding="utf-8"))["description"]


HEAD = "a" * 40
MARKER = f"<!-- agent-kit:security-fix-pending head={HEAD} -->"


def test_a_fixed_run_files_the_report_unmarked_behind_the_push_steps_marker() -> None:
    report = fixture("mixed")
    body = publish(report, HEAD)
    # Nothing has been pushed, so nothing is marked fixed (dr8).
    assert "**Fixed:**" not in body
    assert body.startswith(f"{MARKER}\n{report}")


def test_there_is_no_marker_without_a_fixed_runs_head() -> None:
    for fix_head in ("", "false", "not-a-sha", f"{HEAD} -->"):
        body = publish(fixture("mixed"), fix_head)
        assert body.startswith("## Security audit report"), fix_head
        assert "security-fix-pending" not in body


def test_the_publisher_is_given_the_head_only_on_a_fixed_verdict() -> None:
    env = step("Publish draft GHSA (required private delivery)")["env"]
    # The full head the push step uses, so its marker matches however the Caller
    # spelled head_sha. The Factory has no delivery step and passes it in full.
    assert env["SECURITY_AUDIT_FIX_HEAD"] == (
        "${{ steps.classify.outputs.result == 'fixed' && (steps.delivery.outputs.head || inputs.head_sha) || '' }}"
    )


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("security-fix-workflow-contract tests passed")
