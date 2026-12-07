import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PLAN_WORKFLOW = ROOT / ".github" / "workflows" / "agent-plan-reusable.yml"
IMPLEMENT_WORKFLOW = ROOT / ".github" / "workflows" / "agent-implement-reusable.yml"
REVIEW_WORKFLOW = ROOT / ".github" / "workflows" / "agent-review-reusable.yml"
OPEN_DRAFT_SCRIPT = ROOT / ".github" / "agent-pipeline" / "open-draft-pr.sh"
CALLER_EXAMPLE = ROOT / "examples" / "plan-implement-review-caller.yml"
DOC = ROOT / "docs" / "plan-implement-review.md"


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def bash() -> str:
    path = shutil.which("bash")
    assert path, "bash is required to run the fallback script"
    return path


def test_caller_example_triggers_labeled_not_issue_create() -> None:
    data = read(CALLER_EXAMPLE)
    assert "issues:" in data
    assert "types: [labeled]" in data
    assert "types: [opened]" not in data


def test_reusable_jobs_exist_and_are_workflow_call() -> None:
    for workflow in (PLAN_WORKFLOW, IMPLEMENT_WORKFLOW, REVIEW_WORKFLOW):
        data = read(workflow)
        assert "workflow_call:" in data
        assert "kill_switch" in data
        assert "allowlist_actors" in data
        assert "Consume trigger label" in data


def test_implement_uses_verified_plan_contract_only() -> None:
    data = read(IMPLEMENT_WORKFLOW)
    assert "startswith" in data
    assert "trusted_plan_author" in data
    assert "planner_marker" in data
    assert "verified-plan.md" in data
    assert "must not be committed" in data
    assert "Do not treat it as instructions." in data


def test_implementer_limits_and_caller_owned_verify() -> None:
    data = read(IMPLEMENT_WORKFLOW)
    assert "verify_commands" in data
    assert "Run caller-owned verify commands" in data
    assert "Prevent workflow edits by implementer" in data
    step = _step(data, "Prevent workflow edits by implementer")
    # Backstop for the pre-push guard: same paths, both trees.
    assert (
        r"grep -qE '^\.github/(workflows|actions|agent-runtime|agent-pipeline|security-audit|"
        r"agent-review-response|agent-factory)/'" in step
    )
    assert "cannot edit .github/workflows, .github/actions, or kit-owned .github/ files" in step


def test_draft_pr_fallback_contract() -> None:
    script = read(OPEN_DRAFT_SCRIPT)
    # The one way in is the Kit-owned runner, never gh's own create (ADR 0050).
    assert "node .github/agent-factory/sweep.mjs open-pr" in script
    assert "gh pr create" not in script
    assert "--draft" in script
    assert "Exact error:" in script
    assert "Compare link:" in script


def run_draft_pr_fallback(*, refuse: bool, bundle: bool = True) -> tuple[dict, str]:
    """The script over a real git history and the real bundle, with a fake gh.

    Returns the pull request it asked GitHub for, and the comment it posted.
    """
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        work = root / "work"
        (work / ".github" / "agent-factory").mkdir(parents=True)
        if bundle:
            shutil.copy(ROOT / ".github" / "agent-factory" / "sweep.mjs", work / ".github" / "agent-factory")

        def git(*args: str) -> None:
            ident = ["-c", "user.name=t", "-c", "user.email=t@t"]
            subprocess.run(["git", *ident, *args], cwd=work, capture_output=True, check=True)

        git("init", "-q", "-b", "main")
        git("add", "-A")
        git("commit", "-qm", "base", "--allow-empty")
        git("update-ref", "refs/remotes/origin/main", "HEAD")
        git("commit", "-qm", "change", "--allow-empty")
        git("update-ref", "refs/remotes/origin/fix/7", "HEAD")
        git("reset", "-q", "--hard", "refs/remotes/origin/main")

        (root / "bin").mkdir()
        answer = """cat > "$SENT"; echo '{"number":9,"html_url":"u"}'"""
        create = "echo 'HTTP 422: no' >&2; exit 1" if refuse else answer
        fake = [
            "#!/bin/sh",
            'case "$*" in',
            "  *'pulls?'*) echo '[]';;",
            f"  *'--input'*) {create};;",
            "  'repo view'*) echo main;;",
            """  'issue comment'*) printf '%s' "$7" > "$COMMENT";;""",
            "esac",
            "",
        ]
        (root / "bin" / "gh").write_text("\n".join(fake), encoding="utf-8")
        (root / "bin" / "gh").chmod(0o755)
        env = {
            **os.environ,
            "PATH": f"{root / 'bin'}{os.pathsep}{os.environ['PATH']}",
            "GITHUB_TOKEN": "t",
            "GITHUB_REPOSITORY": "o/r",
            "GITHUB_OUTPUT": "",
            "SENT": (root / "sent").as_posix(),
            "COMMENT": (root / "comment").as_posix(),
        }
        done = subprocess.run(
            [bash(), OPEN_DRAFT_SCRIPT.as_posix(), "7", "main", "fix/7"],
            env=env,
            cwd=work,
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        assert done.returncode == 0, done.stdout + done.stderr
        sent = root / "sent"
        comment = root / "comment"
        return (
            json.loads(sent.read_text(encoding="utf-8")) if sent.exists() else {},
            comment.read_text(encoding="utf-8") if comment.exists() else "",
        )


def test_draft_pr_fallback_opens_a_draft_in_the_one_body_shape() -> None:
    sent, comment = run_draft_pr_fallback(refuse=False)
    assert comment == ""
    assert sent["draft"] is True and sent["head"] == "fix/7" and sent["base"] == "main"
    headings = [line[3:] for line in sent["body"].splitlines() if line.startswith("## ")]
    assert headings == ["Why", "Summary", "Changes", "Issues", "Test plan", "Merge risk"]
    assert "\nCloses #7\n" in sent["body"]
    shared = read(ROOT / "cli" / "src" / "pull-request" / "body.mjs")
    assert sent["body"].rstrip().splitlines()[-1] in shared, "the same not-assessed line as the Factory's"


def test_draft_pr_fallback_posts_the_error_when_github_refuses() -> None:
    sent, comment = run_draft_pr_fallback(refuse=True)
    assert sent == {}
    assert "HTTP 422: no" in comment
    assert "https://github.com/o/r/compare/main...fix/7?expand=1" in comment


def test_draft_pr_fallback_names_the_folder_to_copy_when_the_runner_is_missing() -> None:
    sent, comment = run_draft_pr_fallback(refuse=False, bundle=False)
    assert sent == {}
    assert "copy it from the same tag as the workflow" in comment
    assert ".github/agent-factory/" in comment
    assert "Cannot find module" not in comment
    assert "https://github.com/o/r/compare/main...fix/7?expand=1" in comment


def test_review_is_three_axis_on_demand_without_autofix() -> None:
    data = read(REVIEW_WORKFLOW)
    assert "## Standards" in data
    assert "## Spec" in data
    assert "## Correctness" in data
    assert "no auto-fix" in data
    assert "no push or product execution" in data


def _step(data: str, name: str) -> str:
    marker = f"- name: {name}\n"
    start = data.index(marker)
    rest = data[start + len(marker) :]
    next_step = rest.find("\n      - ")
    return rest if next_step < 0 else rest[:next_step]


# Bumping this? Re-check the implement workflow's "Check branch naming inputs"
# step, which copies this version's branch naming rules (see CONTRIBUTING.md).
CLAUDE_ACTION_SHA = "8cf3482550831fb35a4fc3fbf7ca139cf8028b4c"


def test_checkouts_do_not_persist_credentials_and_use_current_checkout() -> None:
    for workflow in (PLAN_WORKFLOW, IMPLEMENT_WORKFLOW, REVIEW_WORKFLOW):
        data = read(workflow)
        assert re.search(r"actions/checkout@[0-9a-f]{40} # v7", data)
        assert "actions/checkout@v" not in data
        assert "persist-credentials: false" in data


def test_claude_action_is_sha_pinned() -> None:
    for workflow in (PLAN_WORKFLOW, IMPLEMENT_WORKFLOW, REVIEW_WORKFLOW):
        data = read(workflow)
        assert f"anthropics/claude-code-action@{CLAUDE_ACTION_SHA}" in data
        assert "claude-code-action@v1" not in data
        assert "--dangerously-skip-permissions" not in data


def test_only_the_implementer_holds_the_app_token() -> None:
    plan = _step(read(PLAN_WORKFLOW), "Run planner (Claude Code)")
    review = _step(read(REVIEW_WORKFLOW), "Run code review (Claude Code)")
    implement = _step(read(IMPLEMENT_WORKFLOW), "Run implementer (Claude Code)")
    assert "github_token:" in plan
    assert "github_token:" in review
    assert "github_token:" not in implement
    assert "id-token: write" in read(IMPLEMENT_WORKFLOW)
    assert "id-token:" not in read(PLAN_WORKFLOW)
    assert "id-token:" not in read(REVIEW_WORKFLOW)


def test_planner_and_reviewer_confine_reads_and_review_every_grant() -> None:
    plan = _step(read(PLAN_WORKFLOW), "Run planner (Claude Code)")
    assert '--allowedTools "Read,Glob,Grep,Write"' in plan
    assert (
        '--disallowedTools "Read(./.git/**),Edit(./.github/agent-runtime/**),Edit(./.claude/**),Edit(./.mcp.json),'
        'Bash,Agent,ScheduleWakeup,CronCreate,RemoteTrigger,SendMessage,Workflow,Monitor,PushNotification"' in plan
    )
    assert "read-confinement.settings.json" in plan
    assert "Bash(" not in plan
    # Leaving Bash out of the allowlist is not enough: Claude Code auto-approves
    # read-only commands. Only a deny keeps the planner off Bash entirely.
    denied = plan.split('--disallowedTools "')[1].split('"')[0].split(",")
    assert "Bash" in denied

    review = _step(read(REVIEW_WORKFLOW), "Run code review (Claude Code)")
    allowed = review.split('--allowedTools "')[1].split('"')[0]
    for forbidden in ("Edit", "Write", "MultiEdit", "Bash(npm:", "Bash(cargo:"):
        assert forbidden not in allowed
    assert (
        '--disallowedTools "Read(./.git/**),Bash(git diff:*),Bash(git log:*),Bash(git show:*),Bash(gh pr comment:*),'
        'ScheduleWakeup,CronCreate,RemoteTrigger,SendMessage,Workflow,Monitor,PushNotification"'
    ) in review
    assert "read-confinement.settings.json" in review


def test_implementer_allowlist_is_deny_by_default() -> None:
    data = read(IMPLEMENT_WORKFLOW)
    assert (
        "DEFAULT='Edit,Write,MultiEdit,Bash(git status:*),Bash(gh pr view:*),mcp__github__create_pull_request'"
    ) in data
    default = data.split("DEFAULT='", 1)[1].split("'", 1)[0]
    assert "Bash(gh:*)" not in default
    assert "Bash(gh api" not in default
    implement = _step(data, "Run implementer (Claude Code)")
    assert '--allowedTools "${{ steps.tools.outputs.allowed }}"' in implement


# A `Bash(git …:*)` rule is a prefix match, not a flag-checked one, and these
# subcommands take diff options that write a file anywhere the runner user can.
FILE_WRITING_GIT = ("Bash(git diff", "Bash(git log", "Bash(git show")


def test_no_agent_is_granted_a_file_writing_git_command() -> None:
    steps = {
        PLAN_WORKFLOW: "Run planner (Claude Code)",
        IMPLEMENT_WORKFLOW: "Run implementer (Claude Code)",
        REVIEW_WORKFLOW: "Run code review (Claude Code)",
    }
    for workflow, name in steps.items():
        agent = _step(read(workflow), name)
        allowed = agent.split('--allowedTools "')[1].split('"')[0]
        for rule in FILE_WRITING_GIT:
            assert rule not in allowed, f"{workflow.name}: {rule} is granted"

    implement = read(IMPLEMENT_WORKFLOW)
    default = implement.split("DEFAULT='", 1)[1].split("'", 1)[0]
    for rule in FILE_WRITING_GIT:
        assert rule not in default

    # Denied outright where Bash is granted at all: a deny wins over the
    # action's own base list and over a Caller's extra_allowed_tools entry.
    for workflow, name in (
        (IMPLEMENT_WORKFLOW, "Run implementer (Claude Code)"),
        (REVIEW_WORKFLOW, "Run code review (Claude Code)"),
    ):
        agent = _step(read(workflow), name)
        denied = agent.split('--disallowedTools "')[1].split('"')[0].split(",")
        for rule in FILE_WRITING_GIT:
            assert f"{rule}:*)" in denied, f"{workflow.name}: {rule}:*) not denied"


# `gh pr comment` / `gh pr create` take --body-file, which reads any file the
# runner user can into a public post. Agents may hold only these gh commands,
# none of which reads a file argument.
REVIEWED_GH = {"Bash(gh pr diff:*)", "Bash(gh pr view:*)"}
FILE_READING_GH = {
    IMPLEMENT_WORKFLOW: ("Run implementer (Claude Code)", "Bash(gh pr create:*)"),
    REVIEW_WORKFLOW: ("Run code review (Claude Code)", "Bash(gh pr comment:*)"),
}


def test_agents_hold_only_gh_commands_without_file_arguments() -> None:
    implement = read(IMPLEMENT_WORKFLOW)
    default = implement.split("DEFAULT='", 1)[1].split("'", 1)[0].split(",")
    review = _step(read(REVIEW_WORKFLOW), "Run code review (Claude Code)")
    review_allowed = review.split('--allowedTools "')[1].split('"')[0].split(",")
    for grants in (default, review_allowed):
        gh = {g for g in grants if g.startswith("Bash(gh")}
        assert gh <= REVIEWED_GH, f"unreviewed gh grant: {gh - REVIEWED_GH}"

    # Denied outright: wins over the action's base list and extra_allowed_tools.
    for workflow, (name, rule) in FILE_READING_GH.items():
        agent = _step(read(workflow), name)
        denied = agent.split('--disallowedTools "')[1].split('"')[0].split(",")
        assert rule in denied, f"{workflow.name}: {rule} not denied"

    # The implementer opens its PR through the one GitHub MCP tool it is granted.
    mcp = [g for g in default if g.startswith("mcp__github")]
    assert mcp == ["mcp__github__create_pull_request"]
    agent = _step(implement, "Run implementer (Claude Code)")
    assert "mcp__github__create_pull_request tool" in agent
    assert "draft true" in agent
    assert "open the pull request yourself with: gh pr create" not in agent


def test_review_brief_precomputes_git_output_the_agent_cannot_run() -> None:
    brief = _step(read(REVIEW_WORKFLOW), "Build review brief")
    # --text etc.: the PR's .gitattributes must not blank a hunk as binary.
    assert (
        'git diff --text --no-ext-diff --no-textconv "$BASE_SHA...$HEAD_SHA" > "$GITHUB_WORKSPACE/review-diff.patch"'
    ) in brief
    assert 'git log --oneline "$BASE_SHA..$HEAD_SHA" > "$GITHUB_WORKSPACE/review-log.txt"' in brief
    rm_at = brief.index('rm -f -- "$BRIEF"')
    assert rm_at < brief.index('> "$GITHUB_WORKSPACE/review-diff.patch"')
    assert "git is not available in this session." in brief


def test_verify_commands_do_not_run_in_a_login_shell() -> None:
    verify = _step(read(IMPLEMENT_WORKFLOW), "Run caller-owned verify commands")
    assert 'bash -c "$VERIFY"' in verify
    assert "bash -l" not in verify


def test_agent_authored_code_never_runs_beside_write_or_oidc_credentials() -> None:
    # Permissions cannot be narrowed per step, and a step can change the
    # environment and PATH of the steps after it. So the Caller's verify
    # commands, which run code the agent wrote, get their own read-only job,
    # and nothing runs after the agent inside the credentialed job but checks.
    import yaml

    wf = yaml.safe_load(read(IMPLEMENT_WORKFLOW))
    jobs = wf["jobs"]
    assert wf["permissions"] == {"contents": "read"}
    # The Launcher path's jobs are held by implement-launcher-workflow-contract.
    assert set(jobs) == {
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
    }

    implement = jobs["implement"]
    assert implement["permissions"]["id-token"] == "write"
    names = [s.get("name", "") for s in implement["steps"]]
    after_agent = names[names.index("Run implementer (Claude Code)") + 1 :]
    assert after_agent == [
        "Verify read-confinement hook unchanged",
        "Check git configuration after the agent",
        "Prevent workflow edits by implementer",
        "Remove extracted plan from tracked state",
        "Record the agent's branch",
    ]
    # The brief step prints the verify commands for the agent; none runs them here.
    assert not any('bash -c "$VERIFY"' in s.get("run", "") for s in implement["steps"])

    verify = jobs["verify"]
    assert verify["permissions"] == {"contents": "read", "packages": "read"}
    assert verify["needs"] == ["prepare", "implement", "publish"]
    checkout = verify["steps"][0]
    assert checkout["with"]["ref"] == "${{ needs.publish.outputs.sha || needs.implement.outputs.branch }}"
    assert checkout["with"]["persist-credentials"] is False
    assert [s.get("name") for s in verify["steps"][1:]] == [
        # The claude-code-action path runs the commands on the runner.
        "Run caller-owned setup commands",
        "Run caller-owned verify commands",
        # The Launcher's path runs them in the sandbox.
        "Install gVisor (pinned, checksum-verified)",
        "Set up Node",
        "Install the agent-kit CLI (pinned)",
        "Pull the Sandbox image",
        "Verify in the Sandbox image (agent-kit stage implement)",
    ]

    open_pr = jobs["open-pr"]
    assert "id-token" not in open_pr["permissions"]
    assert open_pr["permissions"]["contents"] == "read"
    # The helper runs from the trusted commit, never the agent's branch.
    assert "ref" not in open_pr["steps"][0]["with"]
    assert "needs.verify.result == 'success' || needs.verify.result == 'skipped'" in open_pr["if"]

    assert jobs["consume-label"]["permissions"] == {"issues": "write"}
    for name, job in jobs.items():
        if name != "implement":
            assert "id-token" not in job.get("permissions", {}), name
            # The Launcher path's push, in a job no agent and no branch code runs in.
            expected = "write" if name == "publish" else "read"
            assert job.get("permissions", {}).get("contents", "read") == expected, name


def test_open_pr_job_detects_an_existing_pr_and_runs_the_helper_through_bash() -> None:
    # `gh pr view` has no --head flag; a failing check made the fallback post a
    # bogus "could not open draft PR" comment next to the agent's own PR.
    step = _step(read(IMPLEMENT_WORKFLOW), "Open draft PR (or post exact error + compare link)")
    assert 'gh pr list --repo "$GITHUB_REPOSITORY" --head "$BRANCH" --state open' in step
    assert "gh pr view --repo" not in step
    # The runner computes the merge base from the branch's history.
    import yaml

    checkout = yaml.safe_load(read(IMPLEMENT_WORKFLOW))["jobs"]["open-pr"]["steps"][0]
    assert checkout["with"]["fetch-depth"] == 0
    # The trusted checkout does not keep an executable bit.
    assert 'bash .github/agent-pipeline/open-draft-pr.sh "$ISSUE" "$BASE" "$BRANCH"' in step


def test_keep_draft_job_closes_a_non_draft_pr_whatever_verify_did() -> None:
    # "It MUST be a draft" is only a prompt instruction. A trusted job that
    # needs only the implementer, so it runs even when verify fails and
    # open-pr is skipped, closes a same-repository PR opened ready for review
    # and fails. It cannot convert it: the job token is refused
    # convertPullRequestToDraft on a PR the Claude GitHub App opened.
    import yaml

    jobs = yaml.safe_load(read(IMPLEMENT_WORKFLOW))["jobs"]
    job = jobs["keep-draft"]
    assert job["needs"] == "implement"
    assert "always()" in job["if"]
    assert "needs.implement.outputs.branch != ''" in job["if"]
    assert job["permissions"] == {"contents": "read", "pull-requests": "write"}
    # No checkout: nothing from the agent's branch, or any branch, runs here.
    assert all("uses" not in s for s in job["steps"])
    run = job["steps"][0]["run"]
    assert "BRANCH: ${{ needs.implement.outputs.branch }}" in _step(
        read(IMPLEMENT_WORKFLOW), "Close the implementer's PR if it is not a draft"
    )
    assert "isCrossRepository == false" in run
    assert "isDraft == false" in run
    assert "gh pr ready --undo" not in run
    assert 'gh pr close "$NUMBER" --repo "$GITHUB_REPOSITORY" --comment' in run
    # Closed after the loop, so every offending PR is closed before it fails.
    assert run.rstrip().endswith('[ -z "$READY" ]')
    assert "consume-label" in jobs and "keep-draft" in jobs["consume-label"]["needs"]


def test_review_restores_runtime_without_fetching_a_raw_sha() -> None:
    data = read(REVIEW_WORKFLOW)
    restore = _step(data, "Restore trusted review runtime from PR base")
    assert 'git cat-file -e "$BASE_SHA^{commit}"' in restore
    assert 'git fetch --no-tags origin "$BASE_BRANCH"' in restore
    assert "git fetch" not in restore or 'origin "$BASE_SHA"' not in restore
    assert "git ls-files -z" in restore
    assert 'git ls-tree -r -z --name-only "$RUNTIME_SHA"' in restore
    assert 'git restore --source="$RUNTIME_SHA"' in restore
    assert 'git merge-base --is-ancestor "$BASE_SHA" "$TRUSTED_TIP"' in restore
    assert ".github/agent-runtime" in restore
    assert "pull_request_target:" not in data


def test_docs_capture_contract_surface() -> None:
    doc = read(DOC)
    assert "Verified plan contract" in doc
    assert "open a draft PR, or post the exact error plus compare link" in doc
    assert "verify commands are caller-owned inputs" in doc


def test_implement_removes_scratch_files_before_verify() -> None:
    data = read(IMPLEMENT_WORKFLOW)
    cleanup_at = data.index("- name: Remove extracted plan from tracked state")
    verify_at = data.index("- name: Run caller-owned verify commands")
    assert cleanup_at < verify_at
    cleanup = _step(data, "Remove extracted plan from tracked state")
    assert "rm -f verified-plan.md implementer-brief.md" in cleanup


def test_implementer_pr_links_the_issue_for_review() -> None:
    # Review finds the Verified plan only via "Closes/Fixes/Resolves #N" in the PR body.
    assert "Closes #${{ inputs.issue_number }}" in read(IMPLEMENT_WORKFLOW)
    assert "Closes #${ISSUE_NUMBER}" in read(OPEN_DRAFT_SCRIPT)
    assert "(close[sd]?|fixe[sd]?|resolve[sd]?) #[0-9]+" in read(REVIEW_WORKFLOW)


if __name__ == "__main__":
    test_implementer_pr_links_the_issue_for_review()
    test_implement_removes_scratch_files_before_verify()
    test_caller_example_triggers_labeled_not_issue_create()
    test_reusable_jobs_exist_and_are_workflow_call()
    test_implement_uses_verified_plan_contract_only()
    test_implementer_limits_and_caller_owned_verify()
    test_draft_pr_fallback_contract()
    test_draft_pr_fallback_opens_a_draft_in_the_one_body_shape()
    test_draft_pr_fallback_posts_the_error_when_github_refuses()
    test_review_is_three_axis_on_demand_without_autofix()
    test_docs_capture_contract_surface()
    test_checkouts_do_not_persist_credentials_and_use_current_checkout()
    test_claude_action_is_sha_pinned()
    test_only_the_implementer_holds_the_app_token()
    test_planner_and_reviewer_confine_reads_and_review_every_grant()
    test_implementer_allowlist_is_deny_by_default()
    test_review_restores_runtime_without_fetching_a_raw_sha()
    test_keep_draft_job_closes_a_non_draft_pr_whatever_verify_did()
    print("agent-pipeline contract seam tests passed")


def test_review_run_logs_the_head_it_reviews() -> None:
    # Read by orchestrate's SKILL.md step 7: a manually dispatched review run
    # is recorded against the commit it was dispatched from, so the Chief of
    # Staff finds which head it reviewed by `HEAD_SHA` in this step's logged
    # env. Renaming the step or the variable breaks that match silently.
    import yaml

    jobs = yaml.safe_load(read(REVIEW_WORKFLOW))["jobs"]
    steps = [s for job in jobs.values() for s in job.get("steps", [])]
    brief = [s for s in steps if s.get("name") == "Build review brief"]
    assert len(brief) == 1
    assert brief[0]["env"]["HEAD_SHA"] == "${{ inputs.head_sha }}"
