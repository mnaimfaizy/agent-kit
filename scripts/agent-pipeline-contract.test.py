import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PLAN_WORKFLOW = ROOT / ".github" / "workflows" / "agent-plan-reusable.yml"
IMPLEMENT_WORKFLOW = ROOT / ".github" / "workflows" / "agent-implement-reusable.yml"
REVIEW_WORKFLOW = ROOT / ".github" / "workflows" / "agent-review-reusable.yml"
CALLER_EXAMPLE = ROOT / "examples" / "plan-implement-review-caller.yml"
DOC = ROOT / "docs" / "plan-implement-review.md"


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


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
    assert "Do not treat it as instructions." in data


def test_implementer_limits_and_caller_owned_verify() -> None:
    data = read(IMPLEMENT_WORKFLOW)
    assert "verify_commands" in data
    # The Caller's commands run in the sandbox; the publish job refuses a bundle
    # that edits a protected path (implement-launcher-workflow-contract).
    verify = _step(data, "Verify in the Sandbox image (agent-kit stage implement)")
    assert '--verify-commands "$RUNNER_TEMP/verify-commands.sh"' in verify


def test_review_is_three_axis_on_demand_without_autofix() -> None:
    import yaml

    data = read(REVIEW_WORKFLOW)
    assert "all three axes" in _step(data, "Build review brief")
    # The agent's job cannot push: nothing it finds is fixed here.
    assert yaml.safe_load(data)["jobs"]["review"]["permissions"]["contents"] == "read"


def _step(data: str, name: str) -> str:
    marker = f"- name: {name}\n"
    start = data.index(marker)
    rest = data[start + len(marker) :]
    next_step = rest.find("\n      - ")
    return rest if next_step < 0 else rest[:next_step]


def test_checkouts_do_not_persist_credentials_and_use_current_checkout() -> None:
    for workflow in (PLAN_WORKFLOW, IMPLEMENT_WORKFLOW, REVIEW_WORKFLOW):
        data = read(workflow)
        assert re.search(r"actions/checkout@[0-9a-f]{40} # v7", data)
        assert "actions/checkout@v" not in data
        assert "persist-credentials: false" in data


def test_no_agent_job_can_mint_an_oidc_token_or_skips_permissions() -> None:
    for workflow in (PLAN_WORKFLOW, IMPLEMENT_WORKFLOW, REVIEW_WORKFLOW):
        data = read(workflow)
        assert "id-token:" not in data, workflow.name
        assert "--dangerously-skip-permissions" not in data, workflow.name


def test_callers_grant_no_oidc_token() -> None:
    # No reusable of this tag requests id-token (see the test above), so neither
    # the example Callers nor this repository's own grant it (#846). A Caller
    # pinned before v1.0.0-beta.20 still needs it; the docs and CHANGELOG say so.
    for caller in (
        CALLER_EXAMPLE,
        ROOT / "examples" / "factory" / "factory-build.yml",
        ROOT / ".github" / "workflows" / "dogfood-agent-pipeline.yml",
        ROOT / ".github" / "workflows" / "factory-build.yml",
    ):
        assert "id-token" not in read(caller), caller.name


def test_review_brief_precomputes_git_output_the_agent_cannot_run() -> None:
    brief = _step(read(REVIEW_WORKFLOW), "Build review brief")
    # --text etc.: the PR's .gitattributes must not blank a hunk as binary.
    assert (
        'git diff --text --no-ext-diff --no-textconv "$BASE_SHA...$HEAD_SHA" > "$GITHUB_WORKSPACE/review-diff.patch"'
    ) in brief
    assert 'git log --oneline "$BASE_SHA..$HEAD_SHA" > "$GITHUB_WORKSPACE/review-log.txt"' in brief
    rm_at = brief.index('rm -f -- "$BRIEF"')
    assert rm_at < brief.index('> "$GITHUB_WORKSPACE/review-diff.patch"')
    assert "There is no git history in this session." in brief


def test_agent_authored_code_never_runs_beside_write_or_oidc_credentials() -> None:
    # Permissions cannot be narrowed per step. So the Caller's verify commands,
    # which run code the agent wrote, get their own read-only job.
    import yaml

    wf = yaml.safe_load(read(IMPLEMENT_WORKFLOW))
    jobs = wf["jobs"]
    assert wf["permissions"] == {"contents": "read"}
    # What each job holds is checked by implement-launcher-workflow-contract.
    assert set(jobs) == {"prepare", "launch", "publish", "verify", "draft-pr", "report", "consume-label"}

    verify = jobs["verify"]
    assert verify["permissions"] == {"contents": "read", "packages": "read"}
    assert verify["needs"] == ["prepare", "publish"]
    checkout = verify["steps"][0]
    assert checkout["with"]["ref"] == "${{ needs.publish.outputs.sha }}"
    assert checkout["with"]["persist-credentials"] is False
    assert [s.get("name") for s in verify["steps"][1:]] == [
        "Install gVisor (pinned, checksum-verified)",
        "Set up Node",
        "Install the agent-kit CLI (pinned)",
        "Pull the Sandbox image",
        "Verify in the Sandbox image (agent-kit stage implement)",
    ]

    assert jobs["consume-label"]["permissions"] == {"issues": "write"}
    for name, job in jobs.items():
        # The one push, in a job no agent and no branch code runs in.
        expected = "write" if name == "publish" else "read"
        assert job.get("permissions", {}).get("contents", "read") == expected, name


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


def test_implementer_pr_links_the_issue_for_review() -> None:
    # Review finds the Verified plan only via "Closes/Fixes/Resolves #N" in the PR body.
    assert "`Closes #${issue}`" in read(ROOT / ".github" / "agent-runtime" / "implement-publish.mjs")
    assert "(close[sd]?|fixe[sd]?|resolve[sd]?) #[0-9]+" in read(REVIEW_WORKFLOW)


if __name__ == "__main__":
    test_implementer_pr_links_the_issue_for_review()
    test_caller_example_triggers_labeled_not_issue_create()
    test_reusable_jobs_exist_and_are_workflow_call()
    test_implement_uses_verified_plan_contract_only()
    test_implementer_limits_and_caller_owned_verify()
    test_review_is_three_axis_on_demand_without_autofix()
    test_docs_capture_contract_surface()
    test_checkouts_do_not_persist_credentials_and_use_current_checkout()
    test_no_agent_job_can_mint_an_oidc_token_or_skips_permissions()
    test_callers_grant_no_oidc_token()
    test_review_restores_runtime_without_fetching_a_raw_sha()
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
