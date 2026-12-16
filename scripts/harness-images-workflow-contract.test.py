"""Contract for the two Harness image workflows (ADR 0029).

harness-images.yml builds a Harness image in the pull request that changes its
pin, with no package write, and pushes it only in a run a maintainer starts by
hand; it fails until the adapter records the digest it pushed.
harness-images-refresh.yml opens the monthly pull request that moves the bases
and rebuilds every image. The script both run is held by
harness-images-script.static.test.mjs.
"""

import json
import re
import shlex
import subprocess
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
IMAGES = ROOT / "docker" / "harness-images"
HARNESSES = sorted(p.stem for p in IMAGES.glob("*.Dockerfile"))


def load(name: str) -> tuple[str, dict]:
    text = (WORKFLOWS / name).read_text(encoding="utf-8")
    data = yaml.safe_load(text)
    # YAML 1.1 reads the `on` key as the boolean true.
    data["on"] = data.pop(True)
    return text, data


def script_of(job: dict) -> str:
    return "\n".join(step.get("run", "") for step in job["steps"])


def assert_pinned(job: dict) -> None:
    for step in job["steps"]:
        if "uses" in step:
            assert re.search(r"@[0-9a-f]{40}$", step["uses"]), step["uses"]
        # Nothing of an event or an input is pasted into a shell.
        assert "${{" not in step.get("run", ""), step.get("run")
    for image in re.findall(r"(?:tonistiigi/binfmt|moby/buildkit)\S*", script_of(job)):
        assert re.search(r"@sha256:[0-9a-f]{64}", image), image


def check_body(body: str) -> dict:
    """What the runner's own checker says of a pull request body (ADR 0050)."""
    module = (ROOT / "cli" / "src" / "pull-request" / "body.mjs").as_uri()
    script = (
        f"import * as m from {json.dumps(module)};"
        "let body = '';"
        "for await (const chunk of process.stdin.setEncoding('utf8')) body += chunk;"
        "console.log(JSON.stringify({ problems: m.checkPullRequestBody(body),"
        " notAssessed: m.PR_REVERSIBLE_NOT_ASSESSED }));"
    )
    result = subprocess.run(
        ["node", "--input-type=module", "--eval", script],
        input=body,
        capture_output=True,
        encoding="utf-8",
        check=True,
    )
    return json.loads(result.stdout)


def test_the_image_workflow_runs_on_the_pull_request_that_changes_a_pin():
    _, flow = load("harness-images.yml")
    assert set(flow["on"]) == {"pull_request", "workflow_dispatch"}
    assert set(flow["on"]["pull_request"]["paths"]) == {
        "docker/harness-images/**",
        "cli/src/harness/**",
        ".github/workflows/harness-images.yml",
    }
    assert flow["permissions"] == {"contents": "read"}


def test_the_image_workflow_publishes_then_checks_every_harness():
    _, flow = load("harness-images.yml")
    job = flow["jobs"]["image"]
    assert job["if"] == "github.event_name == 'workflow_dispatch'"
    assert job["permissions"] == {"contents": "read", "packages": "write"}
    assert sorted(job["strategy"]["matrix"]["harness"]) == HARNESSES
    assert job["strategy"]["fail-fast"] is False
    assert job["timeout-minutes"] <= 60
    assert_pinned(job)
    run = script_of(job)
    assert "--install arm64" in run
    login = run.index("docker login ghcr.io")
    publish = run.index('image.mjs publish "$HARNESS"')
    assert login < publish < run.index('image.mjs check "$HARNESS"')
    assert "--password-stdin" in run
    checkout = job["steps"][0]
    assert checkout["with"]["persist-credentials"] is False


def test_a_pull_request_builds_without_package_write_from_any_branch():
    """A pull request's own image.mjs runs in the job, so it gets no package
    write, whether it comes from a fork or from a branch of this repository
    that an agent pushed. Only a run started by hand pushes."""
    _, flow = load("harness-images.yml")
    jobs = flow["jobs"]
    assert set(jobs) == {"build", "image"}
    job = jobs["build"]
    assert job["if"] == "github.event_name == 'pull_request'"
    assert job["permissions"] == {"contents": "read"}
    assert sorted(job["strategy"]["matrix"]["harness"]) == HARNESSES
    assert_pinned(job)
    run = script_of(job)
    assert run.index('image.mjs build "$HARNESS"') < run.index('image.mjs check "$HARNESS"')
    assert "image.mjs publish" not in run
    assert "docker login" not in run
    assert "github.token" not in str(job)
    assert "secrets." not in str(job)
    assert job["steps"][0]["with"]["persist-credentials"] is False
    # No step may decide on its own whether it pushes.
    for name, j in jobs.items():
        for step in j["steps"]:
            assert "if" not in step, (name, step)


def test_the_refresh_runs_monthly_and_by_hand_on_main_only():
    _, flow = load("harness-images-refresh.yml")
    assert set(flow["on"]) == {"schedule", "workflow_dispatch"}
    [schedule] = flow["on"]["schedule"]
    minute, hour, day, month, weekday = schedule["cron"].split()
    assert minute.isdigit() and hour.isdigit() and day.isdigit(), schedule
    assert (month, weekday) == ("*", "*"), "once a month"
    assert flow["permissions"] == {}
    [job] = flow["jobs"].values()
    assert job["if"] == "github.ref == 'refs/heads/main'"


def test_the_refresh_rebuilds_every_image_then_opens_a_pull_request():
    _, flow = load("harness-images-refresh.yml")
    job = flow["jobs"]["refresh"]
    assert job["permissions"] == {
        "contents": "write",
        "packages": "write",
        "pull-requests": "write",
        "actions": "write",
    }
    assert_pinned(job)
    run = script_of(job)
    order = [
        "image.mjs refresh",
        'image.mjs publish "$harness"',
        'image.mjs record "$harness"',
        "git commit",
        "git merge-base origin/main HEAD",
        # The runner pushes the branch with this login: the checkout holds none.
        "gh auth setup-git",
        "node .github/agent-factory/sweep.mjs open-pr",
        # A pull request opened with the job token starts no workflow.
        'gh workflow run ci.yml --ref "$branch"',
        'gh workflow run harness-images.yml --ref "$branch"',
        # The new images are proven live before the merge (ADR 0031).
        'gh workflow run harness-live.yml --ref "$branch"',
    ]
    at = [run.index(step) for step in order]
    assert at == sorted(at), run
    for harness in HARNESSES:
        assert harness in job["env"]["HARNESSES"].split()
    # The runner is the only writer of the branch and the pull request.
    assert "git push" not in run
    assert "gh pr " not in run
    assert "--force" not in run


def test_the_refresh_opens_its_pull_request_through_the_runner():
    """ADR 0050: a workflow calls the Kit-owned runner as `sweep.mjs open-pr`."""
    _, flow = load("harness-images-refresh.yml")
    job = flow["jobs"]["refresh"]
    checkout = job["steps"][0]
    # The runner proves the branch's merge base from its history.
    assert checkout["with"] == {"fetch-depth": 0, "persist-credentials": False}
    run = script_of(job).replace("\\\n", " ")
    assert 'merge_base="$(git merge-base origin/main HEAD)"' in run
    [call] = [line for line in run.splitlines() if "sweep.mjs open-pr" in line]
    # No --head, so the runner pushes the branch itself. No label, no reviewer.
    assert shlex.split(call) == [
        "node",
        ".github/agent-factory/sweep.mjs",
        "open-pr",
        "--base",
        "main",
        "--merge-base",
        "$merge_base",
        "--title",
        "chore: refresh the Harness images ($month)",
        "--body-file",
        "$RUNNER_TEMP/pr-body.md",
    ]
    [body] = re.findall(r"""^cat > "\$RUNNER_TEMP/pr-body\.md" <<'BODY'\n(.*?\n)BODY$""", run, re.M | re.S)
    verdict = check_body(body)
    assert verdict["problems"] == []
    # The kit's own automation never judges a diff (ADR 0050).
    assert body.rstrip().splitlines()[-1] == verdict["notAssessed"]


if __name__ == "__main__":
    test_the_image_workflow_runs_on_the_pull_request_that_changes_a_pin()
    test_the_image_workflow_publishes_then_checks_every_harness()
    test_a_pull_request_builds_without_package_write_from_any_branch()
    test_the_refresh_runs_monthly_and_by_hand_on_main_only()
    test_the_refresh_rebuilds_every_image_then_opens_a_pull_request()
    test_the_refresh_opens_its_pull_request_through_the_runner()
    print("harness images workflow contract tests passed")
