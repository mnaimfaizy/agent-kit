"""Contract for the Fix pass in security-audit-reusable.yml (ADR 0055): the
trusted verdict is staged from the trusted commit and digest-checked, the
Launcher is asked for a patch only where that verdict can judge it, the draft
advisory marks what was fixed, the `result` output is one of four words, and
the patch is the one thing the job hands on. Nothing public carries a finding,
a count or a severity."""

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
    assert launch["env"]["FIX_PASS"] == "${{ steps.stage.outputs.fix_sha256 != '' }}"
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
    result = bash(step(RESULT)["run"], {**base, **env, "GITHUB_OUTPUT": out.as_posix()}, out.parent)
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
        for word in ("clean", "fixed", "suggest"):
            assert result_of(CLASSIFIED=word, **change) == "held", (word, change)


def test_the_result_is_set_in_the_factory_and_on_every_pr_audit() -> None:
    assert step(RESULT)["if"] == "${{ always() && (inputs.factory || inputs.mode == 'pr') }}"
    data = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    call = (data[True] if True in data else data["on"])["workflow_call"]
    description = call["outputs"]["result"]["description"]
    for word in ("`clean`", "`held`", "`fixed`", "`suggest`"):
        assert word in description, word


def test_the_patch_is_the_one_thing_the_job_hands_on() -> None:
    uploads = [s for s in steps() if "upload-artifact" in s.get("uses", "")]
    assert [s["name"] for s in uploads] == [HAND_ON]
    hand_on = uploads[0]
    assert re.fullmatch(r"actions/upload-artifact@[0-9a-f]{40}", hand_on["uses"])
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


def test_the_job_pushes_nothing_and_posts_no_suggestion() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    assert "git push" not in text
    assert "/reviews" not in text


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
    import json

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
    assert env["SECURITY_AUDIT_FIX_HEAD"] == "${{ steps.classify.outputs.result == 'fixed' && inputs.head_sha || '' }}"


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("security-fix-workflow-contract tests passed")
