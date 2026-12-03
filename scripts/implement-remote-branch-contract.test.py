"""Behavioral contract for the implementer's remote branch gate."""

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def git_env():
    return {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}


def git(cwd, *args):
    return subprocess.run(
        ["git", *args], cwd=cwd, env=git_env(), check=True, capture_output=True, text=True
    ).stdout.strip()


def gate(tmp_path, state):
    remote = tmp_path / "remote.git"
    work = tmp_path / "work"
    git(tmp_path, "init", "--bare", str(remote))
    git(tmp_path, "clone", str(remote), str(work))
    git(work, "config", "user.name", "Test")
    git(work, "config", "user.email", "test@example.com")
    git(work, "checkout", "-b", "main")
    (work / "file").write_text("base")
    git(work, "add", "file")
    git(work, "commit", "-m", "base")
    git(work, "push", "origin", "main")
    git(work, "checkout", "-b", "feature")
    if state in ("no-work", "stale", "pushed", "invalid-base", "base-missing"):
        git(work, "push", "origin", "feature")
    if state in ("absent", "stale", "pushed"):
        (work / "file").write_text("work")
        git(work, "commit", "-am", "work")
    if state == "pushed":
        git(work, "push", "origin", "feature")
    if state == "lookup-error":
        remote = tmp_path / "missing.git"
    data = yaml.safe_load((ROOT / ".github/workflows/agent-implement-reusable.yml").read_text(encoding="utf-8"))
    step = next(s for s in data["jobs"]["implement"]["steps"] if s.get("id") == "branch")
    script = tmp_path / "gate.sh"
    script.write_text(step["run"], encoding="utf-8")
    output = tmp_path / "output"
    result = subprocess.run(
        [
            str(Path(shutil.which("git")).resolve().parents[1] / "bin" / "bash.exe") if os.name == "nt" else "bash",
            script.as_posix(),
        ],
        cwd=work,
        env={
            **git_env(),
            "BASE": "-bad" if state == "invalid-base" else "missing" if state == "base-missing" else "main",
            "GITHUB_OUTPUT": output.as_posix(),
            "GH_TOKEN": "test",
            "REMOTE_URL": remote.as_uri(),
            "GIT_CONFIG_KEY_0": "core.fsmonitor",
            "GIT_CONFIG_VALUE_0": "false",
            "GIT_CONFIG_KEY_1": "core.hooksPath",
            "GIT_CONFIG_VALUE_1": "/dev/null",
        },
        capture_output=True,
        text=True,
    )
    return result, output.read_text(encoding="utf-8") if output.exists() else ""


def test_remote_branch_gate(tmp_path):
    for state, expected in [
        ("absent", "absent"),
        ("no-work", "no commits"),
        ("stale", "no commits"),
        ("lookup-error", "lookup"),
        ("invalid-base", "invalid base"),
        ("base-missing", "lookup"),
    ]:
        case = tmp_path / state
        case.mkdir()
        result, output = gate(case, state)
        assert result.returncode != 0, (state, result.stdout, result.stderr)
        assert expected in (result.stdout + result.stderr).lower(), (state, result.stdout, result.stderr)
        assert "branch=" not in output
    case = tmp_path / "pushed"
    case.mkdir()
    result, output = gate(case, "pushed")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "branch=feature" in output


def test_downstream_jobs_require_success():
    jobs = yaml.safe_load((ROOT / ".github/workflows/agent-implement-reusable.yml").read_text(encoding="utf-8"))["jobs"]
    branch = next(s for s in jobs["implement"]["steps"] if s.get("id") == "branch")
    assert branch["env"]["REMOTE_URL"] == "${{ github.server_url }}/${{ github.repository }}.git"
    assert "needs.prepare.outputs.launcher != 'true'" in jobs["implement"]["if"]
    assert "needs.prepare.outputs.launcher == 'true'" in jobs["publish"]["if"]
    assert set(jobs["verify"]["needs"]) == {"prepare", "implement", "publish"}
    assert "(needs.implement.result == 'success' || needs.publish.result == 'success')" in jobs["verify"]["if"]
    assert "needs.implement.result == 'success'" in jobs["open-pr"]["if"]
    assert "needs.publish.result == 'success'" in jobs["draft-pr"]["if"]


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        test_remote_branch_gate(Path(tmp))
    test_downstream_jobs_require_success()
    print("implement remote branch contract tests passed")
