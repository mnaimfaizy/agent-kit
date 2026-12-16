"""Contract test: the Review response reusable workflow keeps the agent away from every write credential.

The design is ADR 0005's (docs/adr/0005-review-responder-holds-no-write-credential.md),
three jobs kept whole:

- `gate` reads the pull request live and refuses what a round must never run on.
  It runs no repository code at all.
- `launch` runs the harness in a sandbox on the pull request's code, so it
  holds nothing worth taking: a read-only job token and no OIDC grant. The
  trusted script and the skill are read from the trusted commit's objects.
- `publish` runs on a fresh runner with only trusted code checked out, and is
  the only job that can write the repository or start a workflow run.

Auto mode (the Handoff) adds a `handoff` job to the review workflow: when the
Caller's mode is exactly `auto` and the review left findings, it dispatches the
Consumer's Review response Caller on the default branch. The response gate
accepts a dispatched run only from `github-actions[bot]`, on the default
branch, in `auto` mode, and for at most two rounds per pull request. A response
round never starts a review.

The script itself is covered by review-response-contract.int.test.mjs.
"""

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
RESPONSE = WORKFLOWS / "agent-review-response-reusable.yml"
REVIEW = WORKFLOWS / "agent-review-reusable.yml"
SCRIPT = ".github/agent-review-response/review-response.mjs"


def load(path: Path) -> dict:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    if True in data:
        data["on"] = data.pop(True)
    return data


def workflow() -> dict:
    return load(RESPONSE)


def jobs() -> dict:
    return workflow()["jobs"]


def step(job: dict, name: str) -> dict:
    found = [s for s in job["steps"] if s.get("name") == name]
    assert len(found) == 1, f"expected one step named {name!r}"
    return found[0]


def step_index(job: dict, name: str) -> int:
    return job["steps"].index(step(job, name))


def run_steps(data: dict) -> list[tuple[str, dict]]:
    return [(job_name, s) for job_name, job in data["jobs"].items() for s in job.get("steps", []) if "run" in s]


def code(text: str) -> str:
    """A run block without its comment lines."""
    return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))


def bash() -> str:
    # The bash on PATH. Not a bare "bash": on Windows, subprocess finds
    # System32's (WSL) before Git bash.
    path = shutil.which("bash")
    assert path, "bash is required to run step scripts"
    return path


def run_bash(script: str, **kwargs) -> subprocess.CompletedProcess:
    # From a file, not `bash -c`: Git-for-Windows bash cuts a `-c` argument
    # near 8,190 characters.
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "step.sh"
        path.write_text(script, encoding="utf-8", newline="\n")
        return subprocess.run([bash(), path.as_posix()], **kwargs)


def test_the_caller_contract() -> None:
    contract = workflow()["on"]["workflow_call"]
    assert set(contract["inputs"]) == {
        "kill_switch",
        "allowlist_actors",
        "trigger_label",
        "pr_number",
        "reviewer_logins",
        "extra_protected_paths",
        "skill_path",
        "setup_commands",
        "verify_commands",
        "format_commands",
        "sandbox_image",
        "setup_registries",
        "setup_paths",
        "ci_workflow",
        "response_mode",
        "harness",
        "model",
        "effort",
        "app_id",
        # The Factory's round (factory-review-respond-workflow-contract.test.py).
        "factory",
        "factory_flags",
        "factory_findings",
        "allowed_paths",
    }
    assert contract["inputs"]["pr_number"]["required"] is True
    assert contract["inputs"]["trigger_label"]["default"] == "agent:address-review"
    # A Consumer copies the skill into the canonical .agents/skills/ (ADR 0052); Agent-kit itself
    # passes its source in skills/ (ADR 0049).
    assert contract["inputs"]["skill_path"]["default"] == ".agents/skills/address-pr-review/SKILL.md"
    assert contract["inputs"]["skill_path"]["required"] is False
    assert contract["inputs"]["kill_switch"]["type"] == "boolean"
    # Manual unless the Caller passes exactly `auto`.
    assert contract["inputs"]["response_mode"]["default"] == ""
    for name in ("allowlist_actors", "reviewer_logins"):
        assert contract["inputs"][name]["default"] == "[]"
    # GitHub access is the job token, except the push with the Caller's optional
    # GitHub App (github-app-workflow-contract.test.py holds where its key goes).
    assert set(contract["secrets"]) == {
        "claude_code_oauth_token",
        "anthropic_api_key",
        "openai_api_key",
        "gemini_api_key",
        "cursor_api_key",
        "app_private_key",
    }
    assert set(workflow()["on"]) == {"workflow_call"}


def test_three_jobs_each_naming_their_permissions() -> None:
    assert list(jobs()) == ["gate", "launch", "publish"]
    for name, job in jobs().items():
        assert isinstance(job.get("permissions"), dict), f"{name}: name the permissions the job holds"
        assert job.get("if", "").find("inputs.kill_switch") != -1, f"{name}: honour the Kill switch"


def test_no_id_token_anywhere_in_the_flow() -> None:
    # With an OIDC grant, any build script of the pull request's could exchange
    # it for a token that writes the repository.
    data = workflow()
    for block in [data["permissions"]] + [job["permissions"] for job in data["jobs"].values()]:
        assert "id-token" not in block
    assert "id-token" not in code(RESPONSE.read_text(encoding="utf-8"))


def test_write_permissions_only_in_publish() -> None:
    publish, gate = jobs()["publish"], jobs()["gate"]
    assert publish["permissions"] == {"contents": "write", "pull-requests": "write", "actions": "write"}
    # The gate consumes the Trigger label and says why it refused; beyond
    # reading, it holds no other grant, checks nothing out and runs no
    # repository code.
    assert gate["permissions"] == {"contents": "read", "pull-requests": "write", "packages": "read"}
    assert not any("uses" in s for s in gate["steps"])
    assert "node " not in "\n".join(s.get("run", "") for s in gate["steps"])
    for name, job in jobs().items():
        if name != "publish":
            for scope in ("contents", "actions"):
                assert job["permissions"].get(scope) != "write", f"{name}: {scope}: write belongs to publish"


def test_the_gate_refuses_before_it_proceeds() -> None:
    gate = code(step(jobs()["gate"], "Gate")["run"])
    proceed = gate.index('echo "proceed=true"')
    needles = [
        '"" | *[!0-9]*)',  # the PR number is digits
        "index($actor) != null",  # the Allowlist
        'gh api "repos/$GITHUB_REPOSITORY/pulls/$PR"',  # the PR, live
        '"$(field .state)" != "open"',
        '"$(field .head.repo.full_name)" != "$GITHUB_REPOSITORY"',  # forks
        '"$(field .base.ref)" != "$DEFAULT_BRANCH"',  # default branch only
        '"dependabot[bot]|"* | *"|dependabot/"*)',  # Dependabot
    ]
    for needle in needles:
        at = gate.find(needle)
        assert at != -1 and at < proceed, f"the gate must check {needle!r} before it proceeds"
    # The default branch and the trusted commit are read live, not from the
    # event payload.
    assert 'gh api "repos/$GITHUB_REPOSITORY" --jq .default_branch' in gate
    assert 'gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/$DEFAULT_BRANCH" --jq .object.sha' in gate
    for output in ("head_sha", "trusted_sha", "head_ref"):
        assert f'echo "{output}=' in gate, f"the gate records {output}"
    consume = step(jobs()["gate"], "Consume trigger label")
    # A dispatched round has no label of its own to consume; one a person
    # applied meanwhile is left for its own run.
    assert consume["if"] == "always() && github.event_name != 'workflow_dispatch'"
    assert "@uri" in consume["run"]
    assert 'gh api -X DELETE "repos/$GITHUB_REPOSITORY/issues/$PR/labels/$ENCODED_LABEL" || true' in consume["run"]


def test_publish_runs_trusted_code_on_a_fresh_runner() -> None:
    publish = jobs()["publish"]
    assert publish["needs"] == ["gate", "launch"]
    assert [s["uses"].split("@")[0] for s in publish["steps"] if "uses" in s] == [
        "actions/checkout",
        "actions/download-artifact",
        "actions/create-github-app-token",
    ]
    checkout = publish["steps"][0]
    assert checkout["with"]["ref"] == "${{ needs.gate.outputs.trusted_sha }}"
    body = "\n".join(code(s.get("run", "")) for s in publish["steps"])
    # No pull request commit is ever checked out here, and no build runs.
    assert not re.search(r"git (?:checkout|switch|merge|reset|am|apply)\b", body)
    assert not re.search(r"\b(?:npm|npx|bun|uv|pip) ", body)
    assert f"node {SCRIPT} publish" in body
    # Only after the push step passed: a result or a bundle that failed its
    # checks posts nothing.
    reply = step(publish, "Reply on findings and resolve the fixed ones")
    assert reply["if"] == (
        "always() && !inputs.factory && steps.state.outputs.publish == 'true' && "
        "(steps.lpush.outcome == 'success' || steps.lcheck.outcome == 'success')"
    )


def test_ci_is_started_only_for_the_pushed_commit() -> None:
    publish = jobs()["publish"]
    ci = step(publish, "Start CI for the pushed commit")
    assert ci["if"] == "steps.lpush.outputs.tip != ''"
    assert ci["env"]["CI_WORKFLOW"] == "${{ inputs.ci_workflow }}"
    assert 'release-ci --sha "$TIP" --workflow "$CI_WORKFLOW"' in ci["run"]
    assert "/approve" not in RESPONSE.read_text(encoding="utf-8")


def test_no_expression_is_interpolated_into_a_run_block() -> None:
    # Everything a Caller, a pull request author or the agent can influence
    # reaches a script through the environment.
    for job_name, s in run_steps(workflow()):
        assert "${{" not in s["run"], f"{job_name}/{s.get('name')}: pass the value through env"


def test_checkouts_never_persist_credentials() -> None:
    for job_name, job in jobs().items():
        for s in job["steps"]:
            if s.get("uses", "").startswith("actions/checkout@"):
                assert s["with"]["persist-credentials"] is False, job_name


def test_review_and_response_share_one_group_per_pull_request() -> None:
    expected = {"group": "agent-kit-pr-${{ inputs.pr_number }}", "cancel-in-progress": False}
    for path in (RESPONSE, REVIEW):
        assert load(path).get("concurrency") == expected, f"{path.name}: share the per-PR concurrency group"


# ---- Auto mode: the Handoff -------------------------------------------------

HANDOFF_STEP = "Hand off to the Review response"
BOT = "github-actions[bot]"


def review_workflow() -> dict:
    return load(REVIEW)


def script_text() -> str:
    return (ROOT / SCRIPT).read_text(encoding="utf-8")


def summary_marker() -> str:
    found = re.search(r'^export const SUMMARY_MARKER = "([^"]+)";$', script_text(), re.MULTILINE)
    assert found, "the script exports its summary marker"
    return found.group(1)


def max_auto_rounds() -> int:
    found = re.search(r"^export const MAX_AUTO_ROUNDS = (\d+);$", script_text(), re.MULTILINE)
    assert found, "the script exports its round cap"
    return int(found.group(1))


def gate_code() -> str:
    return code(step(jobs()["gate"], "Gate")["run"])


def dispatch_branch(gate: str) -> str:
    """The gate's workflow_dispatch block: from its test to the matching fi."""
    start = gate.index('if [ "$EVENT" = "workflow_dispatch" ]; then')
    return gate[start : gate.index("\nfi\n", start)]


def test_the_round_cap_is_two() -> None:
    assert max_auto_rounds() == 2
    assert summary_marker() == "<!-- agent-review-response -->"


def test_the_review_caller_contract_gains_the_auto_mode_inputs() -> None:
    inputs = review_workflow()["on"]["workflow_call"]["inputs"]
    for name in ("response_mode", "response_workflow", "response_allowlist_actors"):
        assert inputs[name]["default"] == "", name
        assert inputs[name]["required"] is False, name
        assert inputs[name]["type"] == "string", name
    assert inputs["response_reviewer_logins"]["default"] == "[]"
    assert inputs["response_reviewer_logins"]["required"] is False
    # What a Caller must grant: the review's own, plus the handoff's dispatch.
    assert review_workflow()["permissions"] == {
        "contents": "read",
        "issues": "read",
        "pull-requests": "write",
        "actions": "write",
    }


HANDOFF_INPUTS = {"response_mode", "response_workflow", "response_allowlist_actors", "response_reviewer_logins"}
EXAMPLE_CALLER = ROOT / "examples" / "plan-implement-review-caller.yml"
GUIDE = ROOT / "docs" / "review-response.md"
COMMENTED_INPUT = re.compile(r"^(\s*)# (response_\w+): (.*)$", re.MULTILINE)


def test_the_example_review_caller_carries_the_handoff_inputs_commented() -> None:
    text = EXAMPLE_CALLER.read_text(encoding="utf-8")
    commented = {m.group(2): m.group(3) for m in COMMENTED_INPUT.finditer(text)}
    assert set(commented) == HANDOFF_INPUTS
    declared = review_workflow()["on"]["workflow_call"]["inputs"]
    assert set(declared) >= HANDOFF_INPUTS, "the commented inputs are ones the review workflow declares"
    # Copied as it is, the example stays in manual mode.
    as_copied = load(EXAMPLE_CALLER)["jobs"]["review"]["with"]
    assert not HANDOFF_INPUTS & set(as_copied)
    # Uncommented, the lines are review inputs, every one declared.
    uncommented = yaml.safe_load(COMMENTED_INPUT.sub(r"\1\2: \3", text))
    params = uncommented["jobs"]["review"]["with"]
    assert set(params) - set(as_copied) == HANDOFF_INPUTS
    assert set(params) <= set(declared)
    assert params["response_mode"] == "${{ vars.AGENT_KIT_REVIEW_RESPONSE_MODE || 'manual' }}"
    assert params["response_workflow"] == ".github/workflows/agent-review-response.yml"
    assert params["response_allowlist_actors"] == '["your-github-login"]'
    assert params["response_reviewer_logins"] == "[]"
    # The same values as the guide's snippet.
    guide = GUIDE.read_text(encoding="utf-8")
    for name, value in commented.items():
        assert f"    {name}: {value}\n" in guide, f"{name}: keep the example and the guide's snippet equal"


def test_actions_write_is_held_by_the_handoff_job_only() -> None:
    review_jobs = review_workflow()["jobs"]
    assert list(review_jobs) == ["review", "publish", "handoff"]
    # The Launcher path's writes: no agent, and no actions: write.
    assert review_jobs["publish"]["permissions"] == {"contents": "read", "pull-requests": "write"}
    # The reviewer reads pull request code: it never holds actions: write.
    assert review_jobs["review"]["permissions"] == {"contents": "read", "issues": "read", "pull-requests": "write"}
    assert review_jobs["handoff"]["permissions"] == {
        "contents": "read",
        "pull-requests": "write",
        "actions": "write",
    }
    for name, job in review_jobs.items():
        assert "id-token" not in job["permissions"], name
    # In the response workflow, actions: write stays with publish, which starts
    # only the held CI run.
    holders = [name for name, job in jobs().items() if job["permissions"].get("actions") == "write"]
    assert holders == ["publish"]


def test_handoff_runs_only_in_auto_mode_after_a_review_that_ran() -> None:
    review_jobs = review_workflow()["jobs"]
    handoff = review_jobs["handoff"]
    assert handoff["needs"] == ["review", "publish"]
    condition = handoff["if"]
    # Exactly `auto`: unset, `manual`, `Auto` or anything else stays manual.
    assert "inputs.response_mode == 'auto'" in condition
    assert "!inputs.kill_switch" in condition
    assert "needs.review.result == 'success'" in condition
    assert "needs.review.outputs.proceed == 'true'" in condition
    assert "always()" not in condition
    assert "needs.publish.result == 'success'" in condition
    assert "needs.publish.result == 'skipped'" not in condition
    assert review_jobs["review"]["outputs"]["proceed"] == "${{ steps.gate.outputs.proceed }}"


def test_handoff_runs_only_trusted_code_and_dispatches_on_the_default_branch() -> None:
    handoff = review_workflow()["jobs"]["handoff"]
    checkouts = [s for s in handoff["steps"] if "uses" in s]
    assert [s["uses"].split("@")[0] for s in checkouts] == ["actions/checkout"]
    checkout = checkouts[0]
    # The default branch's tip, read live: never the pull request's code.
    assert checkout["with"]["ref"] == "${{ steps.trusted.outputs.trusted_sha }}"
    assert checkout["with"]["persist-credentials"] is False
    trusted = code(step(handoff, "Read the default branch")["run"])
    assert 'gh api "repos/$GITHUB_REPOSITORY" --jq .default_branch' in trusted
    assert 'gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/$DEFAULT_BRANCH" --jq .object.sha' in trusted
    for needle in (
        '"$(field .state)" != "open"',
        '"$(field .head.repo.full_name)" != "$GITHUB_REPOSITORY"',
        '"$(field .base.ref)" != "$DEFAULT_BRANCH"',
        '"dependabot[bot]|"* | *"|dependabot/"*)',
    ):
        assert needle in trusted, f"the handoff checks {needle!r}"

    handoff_step = step(handoff, HANDOFF_STEP)
    run = code(handoff_step["run"])
    # The trusted script decides; the workflow only acts on its answer.
    assert f'DECISION="$(node {SCRIPT} handoff --pr "$PR")"' in run
    for decision in ("dispatch)", "capped)", "none)"):
        assert decision in run
    # One dispatch, of the Caller's Review response workflow, on the default
    # branch, with the pull request as its one input.
    assert run.count("/dispatches") == 1
    assert '"repos/$GITHUB_REPOSITORY/actions/workflows/${RESPONSE_WORKFLOW##*/}/dispatches"' in run
    assert '-f ref="$DEFAULT_BRANCH"' in run
    assert '-f "inputs[pr_number]=$PR"' in run
    assert "gh workflow run" not in run
    # The Caller file is checked before it is used.
    check = code(step(handoff, "Read the default branch")["run"])
    assert r"^\.github/workflows/[A-Za-z0-9_-][A-Za-z0-9._-]*\.ya?ml$" in check
    env = handoff_step["env"]
    assert env["RESPONSE_WORKFLOW"] == "${{ inputs.response_workflow }}"
    assert env["DEFAULT_BRANCH"] == "${{ steps.trusted.outputs.default_branch }}"
    assert "steps.trusted.outputs.proceed == 'true'" in handoff_step["if"]


def test_handoff_counts_the_findings_the_round_will_see() -> None:
    handoff_step = step(review_workflow()["jobs"]["handoff"], HANDOFF_STEP)
    env = handoff_step["env"]
    # The response Caller's lists, with the review's Allowlist as fallback.
    assert env["RESPONSE_ALLOWLIST"] == "${{ inputs.response_allowlist_actors }}"
    assert env["RESPONSE_REVIEWERS"] == "${{ inputs.response_reviewer_logins }}"
    assert env["REVIEW_ALLOWLIST"] == "${{ inputs.allowlist_actors }}"
    run = code(handoff_step["run"])
    assert 'ALLOWLIST="$(logins "${RESPONSE_ALLOWLIST:-${REVIEW_ALLOWLIST:-[]}}")"' in run
    assert 'REVIEWER_LOGINS="$(logins "${RESPONSE_REVIEWERS:-[]}")"' in run
    assert "export ALLOWLIST REVIEWER_LOGINS" in run
    # Validated as the response gate validates them.
    gate_logins = re.search(r"logins\(\) \{.*?\n\}", gate_code(), re.DOTALL)
    assert gate_logins and gate_logins.group(0) in run
    assert run.index("export ALLOWLIST REVIEWER_LOGINS") < run.index("handoff --pr")


def test_a_refused_dispatch_is_reported_without_failing_the_review() -> None:
    run = code(step(review_workflow()["jobs"]["handoff"], HANDOFF_STEP)["run"])
    branch = run[run.index("dispatch)") : run.index("capped)")]
    # The one dispatch is the condition of the block that reports a refusal.
    found = re.search(r'if ! ERR="\$\(gh api -X POST .*?\n\s*fi\n', branch, re.DOTALL)
    assert found, "a refused dispatch is caught"
    refused = found.group(0)
    assert "/dispatches" in refused
    # The Caller is blamed only when GitHub says it is the problem.
    assert '2>&1 >/dev/null)"; then' in refused
    config = refused.index('*"(HTTP 404)"* | *"(HTTP 422)"*)')
    other = re.compile(r"\n\s*\*\)\n").search(refused, config).start()
    assert "workflow_dispatch" in refused[config:other]
    assert "workflow_dispatch" not in refused[other : refused.index("esac")]
    assert "not its configuration" in refused[other:]
    assert "::error title=Review response handoff failed::" in refused
    assert 'gh pr comment "$PR"' in refused and "response_workflow" in refused
    # Reported, and the review run stays green.
    assert re.search(r"exit 0\n\s*fi\n$", refused)


def test_the_cap_is_reported_once_per_pull_request() -> None:
    run = code(step(review_workflow()["jobs"]["handoff"], HANDOFF_STEP)["run"])
    branch = run[run.index("capped)") : run.index("none)")]
    marker = "<!-- agent-review-handoff capped -->"
    # Checked by author and marker before the one comment that carries it.
    check = f'select(.user.login == "{BOT}" and (.body | startswith("{marker}")))'
    assert check in branch
    assert branch.index(check) < branch.index('if [ "$POSTED" -eq 0 ]; then') < branch.index("gh pr comment")
    assert branch.count("gh pr comment") == 1
    assert f'"{marker}"' in branch.split("gh pr comment")[0]
    # Never counted as a Response round.
    assert not marker.startswith(summary_marker())


def test_no_expression_is_interpolated_into_a_review_run_block() -> None:
    for job_name, s in run_steps(review_workflow()):
        assert "${{" not in s["run"], f"{job_name}/{s.get('name')}: pass the value through env"


def test_a_dispatch_is_accepted_only_from_the_bot_in_auto_mode() -> None:
    env = step(jobs()["gate"], "Gate")["env"]
    assert env["EVENT"] == "${{ github.event_name }}"
    assert env["ACTOR"] == "${{ github.actor }}"
    # A person re-running a dispatched run is its triggering actor.
    assert env["TRIGGERING_ACTOR"] == "${{ github.triggering_actor }}"
    assert env["MODE"] == "${{ inputs.response_mode }}"
    gate = gate_code()
    branch = dispatch_branch(gate)
    assert f'"$ACTOR" != "{BOT}"' in branch
    assert f'"$TRIGGERING_ACTOR" != "{BOT}"' in branch
    assert '"$MODE" != "auto"' in branch
    # A person is told to use the label.
    assert "apply the" in branch and "label" in branch
    assert gate.index(branch) < gate.index('echo "proceed=true"')


def test_a_dispatch_off_the_default_branch_is_refused() -> None:
    gate = gate_code()
    needle = '[ "$GITHUB_REF" != "refs/heads/$DEFAULT_BRANCH" ]'
    at = gate.find(needle)
    assert at != -1, "a dispatched run is held to the default branch"
    # Checked once the default branch is read live, and before proceeding.
    assert gate.index('gh api "repos/$GITHUB_REPOSITORY" --jq .default_branch') < at < gate.index('echo "proceed=true"')
    assert 'if [ "$DISPATCHED" = true ]; then' in gate[:at]


def test_a_dispatched_round_stops_at_the_cap() -> None:
    gate = gate_code()
    marker = summary_marker()
    # Counted as the script counts them: the bot's comments that start with
    # the summary marker, since anyone can write the marker in a comment.
    assert f'select(.user.login == "{BOT}" and (.body | startswith("{marker}")))' in gate
    assert f'[ "$ROUNDS" -ge {max_auto_rounds()} ]' in gate
    assert gate.index('[ "$ROUNDS" -ge') < gate.index('echo "proceed=true"')


def test_the_allowlist_still_gates_the_label_path() -> None:
    gate = gate_code()
    # The bot is on no Caller's Allowlist: only the dispatch path skips the
    # actor check, and guidance still comes only from the Allowlist.
    assert 'if [ -n "$GUIDANCE" ] && [ "$DISPATCHED" = false ]; then' in gate
    assert 'echo "allowlist=$GUIDANCE"' in gate


def test_a_response_round_never_starts_a_review() -> None:
    text = code(RESPONSE.read_text(encoding="utf-8"))
    # No dispatch, no new label (one applied with the job token starts no run
    # anyway), no review requested: the only workflow run a round starts is
    # the held CI run of the Caller's ci_workflow, for the commit it pushed.
    for needle in ("/dispatches", "workflow run", "--add-label", "requested_reviewers", "agent:review"):
        assert needle not in text, f"the response workflow must not contain {needle!r}"
    # The only /labels call allowed is Consume trigger label's REST DELETE.
    label_lines = [line.strip() for line in text.splitlines() if "/labels" in line]
    assert label_lines == ['gh api -X DELETE "repos/$GITHUB_REPOSITORY/issues/$PR/labels/$ENCODED_LABEL" || true']
    starts = [s for _, s in run_steps(workflow()) if "release-ci" in s["run"]]
    assert [s["name"] for s in starts] == ["Start CI for the pushed commit"]
    # The script approves only a held `pull_request` run of that workflow.
    assert 'run.event === "pull_request"' in script_text()
    assert 'run.conclusion === "action_required"' in script_text()


if __name__ == "__main__":
    test_the_caller_contract()
    test_three_jobs_each_naming_their_permissions()
    test_no_id_token_anywhere_in_the_flow()
    test_write_permissions_only_in_publish()
    test_the_gate_refuses_before_it_proceeds()
    test_publish_runs_trusted_code_on_a_fresh_runner()
    test_ci_is_started_only_for_the_pushed_commit()
    test_no_expression_is_interpolated_into_a_run_block()
    test_checkouts_never_persist_credentials()
    test_review_and_response_share_one_group_per_pull_request()
    test_the_round_cap_is_two()
    test_the_review_caller_contract_gains_the_auto_mode_inputs()
    test_the_example_review_caller_carries_the_handoff_inputs_commented()
    test_actions_write_is_held_by_the_handoff_job_only()
    test_handoff_runs_only_in_auto_mode_after_a_review_that_ran()
    test_handoff_runs_only_trusted_code_and_dispatches_on_the_default_branch()
    test_handoff_counts_the_findings_the_round_will_see()
    test_a_refused_dispatch_is_reported_without_failing_the_review()
    test_the_cap_is_reported_once_per_pull_request()
    test_no_expression_is_interpolated_into_a_review_run_block()
    test_a_dispatch_is_accepted_only_from_the_bot_in_auto_mode()
    test_a_dispatch_off_the_default_branch_is_refused()
    test_a_dispatched_round_stops_at_the_cap()
    test_the_allowlist_still_gates_the_label_path()
    test_a_response_round_never_starts_a_review()
    print("review-response-workflow contract: ok")


# ---------------------------------------------------------------------------
# The Launcher path (ADRs 0024 to 0026): the same round, the harness run by
# `agent-kit stage review-response` in a sandbox.
# ---------------------------------------------------------------------------

LAUNCH_STEP = "Run the responder (agent-kit stage review-response)"
LPUSH_STEP = "Validate and push the round's commits (Launcher)"
PUBLISH_SCRIPT = ".github/agent-runtime/review-response-publish.mjs"


def test_the_responders_job_runs_only_for_a_round_the_gate_passed() -> None:
    launch = jobs()["launch"]
    assert launch["needs"] == "gate"
    assert "needs.gate.outputs.launcher == 'true'" in launch["if"]
    assert "inputs.kill_switch" in launch["if"]
    assert "needs.gate.outputs.proceed == 'true'" in launch["if"]


def test_the_job_that_runs_the_responder_holds_no_write_credential() -> None:
    launch = jobs()["launch"]
    assert launch["permissions"] == {"contents": "read", "pull-requests": "read", "packages": "read"}
    text = "\n".join(s.get("run", "") for s in launch["steps"])
    for write in ("git push", "gh pr ", "gh api -X", "release-ci", "review-response.mjs publish", PUBLISH_SCRIPT):
        assert write not in text, write
    assert "anthropics/claude-code-action" not in [s["uses"].split("@")[0] for s in launch["steps"] if "uses" in s]
    for checkout in (s for s in launch["steps"] if s.get("uses", "").startswith("actions/checkout")):
        assert checkout["with"]["persist-credentials"] is False


def test_the_model_credential_reaches_one_step_and_no_github_token_does() -> None:
    launch = jobs()["launch"]
    for s in launch["steps"]:
        block = yaml.safe_dump(s)
        has_model = re.search(r"secrets\.(?:claude_code_oauth|anthropic_api|openai_api|gemini_api)", block)
        assert bool(has_model) == (s.get("name") == LAUNCH_STEP), s.get("name")
    agent = step(launch, LAUNCH_STEP)
    assert not re.search(r"GH_TOKEN|GITHUB_TOKEN|github\.token", yaml.safe_dump(agent))
    assert "--proving-run" in agent["run"]
    assert '"$AGENT_KIT" stage review-response' in agent["run"]


def test_the_work_list_and_the_brief_are_built_before_any_pull_request_code_runs() -> None:
    launch = jobs()["launch"]
    names = [s.get("name") for s in launch["steps"]]
    extract = step(launch, "Extract the work list and build the brief")
    assert names.index(extract["name"]) < names.index(LAUNCH_STEP)
    run = extract["run"]
    # The trusted script and the skill come from the trusted commit's objects.
    assert 'git cat-file blob "$TRUSTED_SHA:.github/agent-review-response/review-response.mjs"' in run
    assert 'git cat-file blob "$TRUSTED_SHA:$SKILL_PATH"' in run
    assert "--response-file /agent-kit/out/review-response.json" in run
    assert 'node "$SCRIPT" check-protected' in run
    # The Caller's checks go into the brief as text, never onto a command line.
    assert "$VERIFY" in run and "$FORMAT" in run
    assert launch["outputs"] == {"state": "${{ steps.extract.outputs.state }}"}


def test_the_dogfood_cli_comes_from_the_gates_trusted_commit() -> None:
    # Agent-kit's own run unpacks cli/ from TRUSTED_SHA, the default branch's
    # tip the gate read. github.sha is the merge commit on a labelled pull
    # request: it holds the pull request's cli/, and the launch job's checkout
    # does not even have it.
    launch = jobs()["launch"]
    assert launch["env"]["TRUSTED_SHA"] == "${{ needs.gate.outputs.trusted_sha }}"
    cli = step(launch, "Install the agent-kit CLI (pinned)")
    assert "TRUSTED_SHA" not in cli.get("env", {})
    assert 'git archive "$TRUSTED_SHA" -- cli' in cli["run"]
    assert "${{ github.sha }}" not in RESPONSE.read_text(encoding="utf-8")


def test_the_launcher_gets_the_pull_requests_head_and_the_trusted_instruction_files() -> None:
    run = step(jobs()["launch"], LAUNCH_STEP)["run"]
    assert '--trusted-ref "$TRUSTED_SHA"' in run
    assert '--result "$OUT/review-response.json" --bundle "$OUT/branch.bundle"' in run
    # Caller code travels as files, and the image and registries as flags.
    assert '--setup-commands "$RUNNER_TEMP/setup-commands.sh" --setup-registries "$SETUP_REGISTRIES"' in run
    # The paths that cross from setup's container to the harness's (ADR 0047).
    assert '--setup-paths "$SETUP_PATHS"' in run
    assert step(jobs()["launch"], LAUNCH_STEP)["env"]["SETUP_PATHS"] == ("${{ inputs.setup_paths }}")
    assert '--sandbox-image "$SANDBOX_IMAGE"' in run
    # The raw transcript stays on the runner: nothing uploads it.
    artifact = next(s for s in jobs()["launch"]["steps"] if s.get("uses", "").startswith("actions/upload-artifact"))
    assert "session.log" not in artifact["with"]["path"] and "cli.log" not in artifact["with"]["path"]
    assert artifact["with"]["name"] == "agent-kit-review-response-stage"


def test_the_launchers_setup_runs_with_install_scripts_off_for_every_harness() -> None:
    # The Launcher runs setup in a container of its own, which the step's env
    # does not reach: the setup file itself turns install scripts off, ahead
    # of the Caller's commands. Run the step's own block, then the file it
    # writes, as the Launcher runs it (`bash -eo pipefail`).
    run = code(step(jobs()["launch"], LAUNCH_STEP)["run"])
    found = re.search(r'^if \[ -n "\$\{SETUP_COMMANDS//\[\[:space:\]\]/\}" \]; then\n.*?^fi$', run, re.M | re.S)
    assert found, "the launch step writes the setup file in one if block"
    block = found.group(0)
    # After the harness case, and keyed to no harness.
    assert "HARNESS" not in block
    assert run.index("esac") < found.start()
    caller = 'echo "$npm_config_ignore_scripts $YARN_ENABLE_SCRIPTS" > seen'
    with tempfile.TemporaryDirectory() as tmp:
        env = {"PATH": os.environ["PATH"], "RUNNER_TEMP": tmp, "SETUP_COMMANDS": caller, "SETUP_REGISTRIES": ""}
        run_bash(f"set -euo pipefail\nargs=()\n{block}", env={**env, "SETUP_PATHS": ""}, check=True)
        written = (Path(tmp) / "setup-commands.sh").read_text(encoding="utf-8")
        assert written == f"export npm_config_ignore_scripts=true YARN_ENABLE_SCRIPTS=false\n{caller}\n"
        subprocess.run(
            [bash(), "--noprofile", "--norc", "-eo", "pipefail", "setup-commands.sh"],
            env={"PATH": os.environ["PATH"]},
            cwd=tmp,
            check=True,
        )
        assert (Path(tmp) / "seen").read_text(encoding="utf-8").strip() == "true false"


def test_the_publish_job_checks_the_result_and_the_bundle_before_it_pushes_or_posts() -> None:
    publish = jobs()["publish"]
    names = [s.get("name") for s in publish["steps"]]
    lpush = step(publish, LPUSH_STEP)
    assert lpush["if"] == (
        "steps.state.outputs.publish == 'true' && needs.gate.outputs.launcher == 'true' "
        "&& steps.worklist.outcome == 'success'"
    )
    run = lpush["run"]
    assert f"node {PUBLISH_SCRIPT} push" in run
    assert '--work-list "$RUNNER_TEMP/review-response-trusted/work-list.json"' in run
    assert '--start "$START_HEAD"' in run
    # The push alone takes the App's token.
    assert lpush["env"]["GH_TOKEN"] == "${{ steps.app-token.outputs.token || github.token }}"
    assert names.index(LPUSH_STEP) < names.index("Start CI for the pushed commit")
    assert names.index(LPUSH_STEP) < names.index("Reply on findings and resolve the fixed ones")
    # A Launcher run that did not complete posts nothing but its own failure line.
    state = code(step(publish, "Stop here unless the round has something to publish")["run"])
    assert '[ "$LAUNCHER" = true ] && [ "$LAUNCH_RESULT" != success ]' in state
    assert publish["env"]["LAUNCH_RESULT"] == "${{ needs.launch.result }}"
    reply = step(publish, "Reply on findings and resolve the fixed ones")
    assert "review-response-stage/review-response.json" in reply["env"]["RESPONSE_FILE"]
    assert reply["env"]["ROUND"] == "${{ steps.lpush.outputs.round }}"


def test_publish_rebuilds_the_work_list_itself_and_never_takes_the_launch_jobs_copy() -> None:
    jobs_ = jobs()
    publish = jobs_["publish"]
    names = [s.get("name") for s in publish["steps"]]
    rebuild = step(publish, "Rebuild the Work list from the open threads")
    run = code(rebuild["run"])
    assert "review-response.mjs extract" in run and "review-response-trusted/work-list.json" in run
    assert "--with-reviewer-threads true" in run
    # The launch job's extract, whose list becomes the brief, does not ask for it.
    launch_run = code(step(jobs_["launch"], "Extract the work list and build the brief")["run"])
    assert "--with-reviewer-threads" not in launch_run
    assert rebuild["env"]["ALLOWLIST"] == "${{ needs.gate.outputs.allowlist }}"
    assert rebuild["env"]["REVIEWER_LOGINS"] == "${{ needs.gate.outputs.reviewer_logins }}"
    assert names.index(rebuild["name"]) < names.index(LPUSH_STEP)
    assert "steps.worklist.outcome == 'success'" in step(publish, LPUSH_STEP)["if"]
    # The launch job uploads the result and the bundle, not a Work list.
    launch_names = [s.get("name") for s in jobs_["launch"]["steps"]]
    assert "Put the Work list beside the Stage result" not in launch_names
    upload = step(jobs_["launch"], "Hand over the Stage result and the bundle")
    assert "work-list.json" not in upload["with"]["path"]


def test_a_missing_app_token_still_posts_the_replies_and_the_summary_after_the_result_check() -> None:
    publish = jobs()["publish"]
    names = [s.get("name") for s in publish["steps"]]
    check = step(publish, "Check the result without a push")
    assert "steps.app-token.outcome == 'failure'" in check["if"]
    assert "--no-push true" in code(check["run"])
    assert names.index("Note a token that could not be minted") < names.index(check["name"])
    assert names.index(check["name"]) < names.index("Reply on findings and resolve the fixed ones")
    reply = step(publish, "Reply on findings and resolve the fixed ones")
    assert "steps.lcheck.outcome == 'success'" in reply["if"]
    assert "steps.lpush.outcome == 'success'" in reply["if"]


def test_the_rebuild_runs_without_a_token_and_no_run_line_hides_a_lost_continuation() -> None:
    rebuild = step(jobs()["publish"], "Rebuild the Work list from the open threads")
    assert "!cancelled()" in rebuild["if"]
    for job in jobs().values():
        for s in job["steps"]:
            for line in str(s.get("run", "")).splitlines():
                body = line.strip()
                if body.startswith("#") or body.startswith("echo") or body.startswith("printf"):
                    continue
                assert not re.search(r"\S {6,}\S", body), f"a lost continuation in {s.get('name')}: {body[:60]}"


def test_a_failed_rebuild_or_push_check_still_tells_the_pull_request() -> None:
    publish = jobs()["publish"]
    names = [s.get("name") for s in publish["steps"]]
    say = step(publish, "Say the round's result was not published")
    assert names[-1] == say["name"]
    for failing in ("worklist", "lpush", "lcheck"):
        assert f"steps.{failing}.outcome == 'failure'" in say["if"]
    assert say["if"].startswith("always()")
    run = code(say["run"])
    assert 'gh pr comment "$PR"' in run
    # The text holds the step's reason, never the agent's text or the result.
    assert "RESPONSE" not in run and "review-response.json" not in run
    assert say["env"]["GH_TOKEN"] == "${{ github.token }}"


def test_ci_is_still_started_for_the_pushed_commit_and_the_app_path_ignores_it() -> None:
    ci = step(jobs()["publish"], "Start CI for the pushed commit")
    assert ci["env"]["TIP"] == "${{ steps.lpush.outputs.tip }}"
    run = code(ci["run"])
    assert 'if [ -n "$APP_ID" ]' in run
    assert "ci_workflow is ignored: the GitHub App's token pushed, so CI starts on its own." in run
    assert run.index('if [ -n "$APP_ID" ]') < run.index("release-ci")


def test_the_app_token_is_minted_only_when_there_is_a_bundle_to_push() -> None:
    mint = step(jobs()["publish"], "Mint the GitHub App token")
    assert "steps.have.outputs.bundle == 'true'" in mint["if"]
    assert "inputs.app_id != ''" in mint["if"]
    assert mint["with"]["permission-contents"] == "write"


def test_each_wired_cell_is_a_harness_the_gate_lets_through() -> None:
    gate = code(step(jobs()["gate"], "Check the harness, model, effort and credential")["run"])
    assert "claude-code | codex | gemini | antigravity) launcher=true" in gate


def test_the_sandbox_inputs_default_to_the_kit_image_and_no_network() -> None:
    inputs = workflow()["on"]["workflow_call"]["inputs"]
    assert inputs["sandbox_image"]["default"] == ""
    assert inputs["setup_registries"]["default"] == ""
    assert inputs["setup_paths"]["default"] == ""


def test_a_private_image_is_pulled_by_a_trusted_step_alone() -> None:
    gate = jobs()["gate"]
    resolve = step(gate, "Resolve the Sandbox image")
    assert resolve["if"] == "${{ steps.path.outputs.launcher == 'true' && inputs.sandbox_image != '' }}"
    pull = step(jobs()["launch"], "Pull the Sandbox image")
    assert pull["env"]["IMAGE"] == "${{ needs.gate.outputs.sandbox_image }}"
    # The job token reaches docker login in these two steps only.
    for job in (gate, jobs()["launch"]):
        for s in job["steps"]:
            if s.get("name") in ("Resolve the Sandbox image", "Pull the Sandbox image"):
                continue
            assert "docker login" not in s.get("run", ""), s.get("name")
