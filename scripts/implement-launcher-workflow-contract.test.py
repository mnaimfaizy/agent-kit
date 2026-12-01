"""Contract for the implement Stage on the Launcher's path (issue #467, ADRs 0024
to 0026): which jobs hold which credential, what each one needs before it runs,
and that a draft pull request opens only through the trusted opener.
"""

import json
import re
import subprocess
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "agent-implement-reusable.yml"
CALLERS = (
    ROOT / "examples" / "plan-implement-review-caller.yml",
    ROOT / ".github" / "workflows" / "dogfood-agent-pipeline.yml",
)
LAUNCH_STEP = "Run the implementer (agent-kit stage implement)"
PATH = "needs.prepare.outputs.launcher"


def jobs() -> dict:
    return yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]


def script(job: dict) -> str:
    return "\n".join(step.get("run", "") for step in job["steps"])


def step(job: dict, name: str) -> dict:
    return next(s for s in job["steps"] if s.get("name") == name)


def uses(job: dict) -> list[str]:
    return [s["uses"].split("@")[0] for s in job["steps"] if "uses" in s]


def test_the_two_paths_exclude_each_other() -> None:
    assert f"{PATH} != 'true'" in jobs()["implement"]["if"]
    assert f"{PATH} == 'true'" in jobs()["launch"]["if"]
    assert f"{PATH} == 'true'" in jobs()["publish"]["if"]
    for name in ("open-pr", "keep-draft"):
        assert "needs.implement." in jobs()[name]["if"], name


def test_the_job_that_runs_the_agent_holds_no_write_credential() -> None:
    launch = jobs()["launch"]
    assert launch["permissions"] == {"contents": "read", "issues": "read"}
    run = script(launch)
    for write in ("git push", "gh pr create", "implement-publish.mjs", "gh api -X"):
        assert write not in run, write
    assert "anthropics/claude-code-action" not in uses(launch)


def test_the_branch_is_named_by_a_trusted_step_before_any_agent() -> None:
    prepare = jobs()["prepare"]
    name = step(prepare, "Name the branch")
    assert name["run"] == "node .github/agent-runtime/implement-branch.mjs"
    assert name["env"]["BRANCH_PREFIX"] == "${{ inputs.branch_prefix }}"
    assert name["env"]["BRANCH_NAME_TEMPLATE"] == "${{ inputs.branch_name_template }}"
    assert "secrets." not in str(name)
    assert prepare["outputs"]["branch"] == "${{ steps.name.outputs.branch }}"
    push = step(jobs()["publish"], "Validate the bundle and push the branch")
    # Never a name the agent's job could set.
    assert push["env"]["BRANCH"] == "${{ needs.prepare.outputs.branch }}"
    assert push["env"]["BASE_SHA"] == "${{ needs.prepare.outputs.base_sha }}"
    assert "needs.launch.outputs" not in WORKFLOW.read_text(encoding="utf-8")


def test_the_launch_gives_the_launcher_the_base_and_takes_both_outputs() -> None:
    launch = jobs()["launch"]
    run = step(launch, LAUNCH_STEP)["run"]
    assert 'git checkout --quiet --detach "$BASE_SHA"' in run
    assert '--trusted-ref "$GITHUB_SHA"' in run
    assert '--bundle "$OUT/branch.bundle"' in run and '--result "$OUT/implement.json"' in run
    assert "stage implement" in run
    upload = next(s for s in launch["steps"] if "upload-artifact" in str(s.get("uses", "")))
    assert upload["with"]["if-no-files-found"] == "error"
    # The raw transcript and the error output are never uploaded.
    assert "implement-logs" not in str(upload)


def test_the_publish_job_runs_trusted_code_alone_and_only_after_a_result() -> None:
    publish = jobs()["publish"]
    assert publish["permissions"] == {"contents": "write"}
    assert "needs.launch.result == 'success'" in publish["if"]
    assert "ref" not in publish["steps"][0]["with"], "the commit the run started on"
    assert publish["steps"][0]["with"]["persist-credentials"] is False
    run = script(publish)
    assert "implement-publish.mjs push" in run
    assert "git checkout" not in run and "npm" not in run


def test_verify_runs_the_pushed_commit_with_no_write_credential() -> None:
    verify = jobs()["verify"]
    assert verify["permissions"] == {"contents": "read"}
    assert verify["needs"] == ["implement", "publish"]
    assert "needs.publish.result == 'success'" in verify["if"]
    ref = verify["steps"][0]["with"]["ref"]
    assert ref == "${{ needs.publish.outputs.sha || needs.implement.outputs.branch }}"


def test_a_failed_verify_opens_no_pull_request() -> None:
    draft = jobs()["draft-pr"]
    assert draft["needs"] == ["prepare", "publish", "verify"]
    assert "needs.publish.result == 'success'" in draft["if"]
    assert "(needs.verify.result == 'success' || needs.verify.result == 'skipped')" in draft["if"]
    assert "always()" not in draft["if"]
    # Nothing deletes the pushed branch.
    assert "--delete" not in WORKFLOW.read_text(encoding="utf-8")


def test_the_draft_pr_opener_is_the_one_way_a_pull_request_opens() -> None:
    launcher = ("prepare", "launch", "publish", "draft-pr", "report")
    opening = [n for n in launcher if re.search(r"open-pr|gh pr create|create_pull_request|/pulls", script(jobs()[n]))]
    assert opening == ["draft-pr"]
    draft = jobs()["draft-pr"]
    assert draft["permissions"] == {
        "contents": "read",
        "issues": "write",
        "pull-requests": "write",
        "actions": "write",
    }
    assert "ref" not in draft["steps"][0]["with"]
    assert "download-artifact" not in str(uses(draft)), "the result comes from the publish job"
    open_step = step(draft, "Open the draft pull request")
    assert open_step["env"]["RESULT"] == "${{ needs.publish.outputs.result }}"
    assert open_step["env"]["SHA"] == "${{ needs.publish.outputs.sha }}"
    ci = step(draft, "Start CI for the pushed commit")
    assert 'release-ci --sha "$SHA" --workflow "$CI_WORKFLOW"' in ci["run"]
    assert ci["env"]["CI_WORKFLOW"] == "${{ inputs.ci_workflow }}"


def test_the_status_comment_carries_no_agent_text() -> None:
    report = jobs()["report"]
    assert report["permissions"] == {"issues": "write"}
    assert "result" not in str(report["steps"][0]["env"].get("RESULT", ""))
    assert "needs.publish.outputs.result" not in str(report)


def test_no_launcher_run_script_interpolates_an_expression() -> None:
    for name in ("prepare", "launch", "publish", "draft-pr", "report"):
        for s in jobs()[name]["steps"]:
            assert "${{" not in s.get("run", ""), (name, s.get("name"))


def test_every_caller_grants_the_jobs_permissions_and_dogfood_names_its_ci() -> None:
    wanted: dict[str, str] = {}
    for job in jobs().values():
        for scope, level in job["permissions"].items():
            if wanted.get(scope) != "write":
                wanted[scope] = level
    for caller in CALLERS:
        job = yaml.safe_load(caller.read_text(encoding="utf-8"))["jobs"]["implement"]
        granted = job["permissions"]
        for scope, level in wanted.items():
            assert granted.get(scope) in ("write", level), (caller.name, scope)
        assert "ci_workflow:" in caller.read_text(encoding="utf-8"), caller.name
    dogfood = yaml.safe_load(CALLERS[1].read_text(encoding="utf-8"))["jobs"]["implement"]["with"]
    assert dogfood["ci_workflow"] == ".github/workflows/ci.yml"
    assert (ROOT / dogfood["ci_workflow"]).is_file()


def test_the_brief_cannot_be_closed_early_by_issue_text() -> None:
    brief = step(jobs()["launch"], "Build the implement brief")["run"]
    assert 'sed "$UNTAG"' in brief
    assert brief.count('sed "$UNTAG"') == 2


def test_every_plan_extraction_undoes_the_publish_steps_escapes() -> None:
    extracts = [
        s
        for job in jobs().values()
        for s in job["steps"]
        if s.get("name") == "Extract verified plan only from trusted marker + author"
    ]
    assert len(extracts) == 2
    # The review reads the same comment for its Spec source.
    review = yaml.safe_load((WORKFLOW.parent / "agent-review-reusable.yml").read_text("utf-8"))
    extracts.append(step(review["jobs"]["review"], "Build review brief"))
    marker = "<!-- marker -->"
    text = "```js\nimport x from '@scope/pkg'; // <!-- note -->\n```"
    # The comment as the trusted plan publish posts it: the marker is its own, the
    # agent's text has every mention and comment opener escaped.
    posted = text.replace("@", "@​").replace("<!--", "&lt;!--")
    comments = [{"user": {"login": "bot"}, "body": f"{marker}\n{posted}"}]
    for extract in extracts:
        program = re.search(r"""--arg marker "\$MARKER" '(.*?)'\)""", extract["run"], re.DOTALL)
        assert program
        out = subprocess.run(
            ["jq", "-s", "-r", "--arg", "author", "bot", "--arg", "marker", marker, program[1]],
            input=json.dumps(comments),
            capture_output=True,
            encoding="utf-8",
            check=True,
        ).stdout
        assert out == f"{marker}\n{text}\n"
