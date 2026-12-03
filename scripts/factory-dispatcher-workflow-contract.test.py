"""Contract for the Factory's Dispatcher on the Workflow engine (#501, ADRs 0034, 0037, 0043):

- the Kit-owned reusable holds `GITHUB_TOKEN` only (no secrets, no App token, no
  `id-token`), the scoped permissions, and the one concurrency group that
  queues and never cancels;
- the blueprint Caller (and the dogfood copy) wake on issue and pull request
  events, by hand and every 15 minutes, never on `workflow_run`, and pass the
  Kill switch variable as it is;
- the sweep runs from the Consumer's checkout of the default branch, never a
  pull request's ref;
- a Stage is started by `workflow_dispatch` of its Caller, with `issue`,
  `attempt` and `claim` inputs and the claim nonce in the `run-name`;
- the bundle path is Kit-owned.

Two seams: each workflow parsed as YAML, and the bundle path as listed in the
Kit-owned paths.
"""

import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
REUSABLE = WORKFLOWS / "factory-dispatcher-reusable.yml"
BLUEPRINT = ROOT / "examples" / "factory" / "factory-dispatcher.yml"
DOGFOOD = WORKFLOWS / "factory-dispatcher.yml"
PLAN_BLUEPRINT = ROOT / "examples" / "factory" / "factory-plan.yml"
PLAN_DOGFOOD = WORKFLOWS / "factory-plan.yml"
CLI_PACKAGE = ROOT / "cli" / "package.json"

# `contents` and `statuses` write are the merge gate's: it updates a behind branch
# and copies Stage checks to the new head (docs/factory/merge-gate.md).
PERMISSIONS = {
    "contents": "write",
    "issues": "write",
    "pull-requests": "write",
    "actions": "write",
    "statuses": "write",
}
WAKES = {"issues", "pull_request", "workflow_dispatch", "schedule"}


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def triggers(doc: dict) -> dict:
    # PyYAML reads the bare key `on` as the boolean True.
    return doc[True] if True in doc else doc["on"]


def test_the_reusable_holds_github_token_only_with_scoped_permissions() -> None:
    doc = load(REUSABLE)
    assert doc["permissions"] == PERMISSIONS
    call = triggers(doc)["workflow_call"]
    assert "secrets" not in call, "the Dispatcher takes no secret: GITHUB_TOKEN only"
    assert list(call["inputs"]) == ["factory_enabled", "daily_tokens"]
    # The owner's Daily cap override reaches the sweep as a plain environment value (#516).
    env = doc["jobs"]["sweep"]["env"]
    assert env["AGENT_KIT_FACTORY_DAILY_TOKENS"] == "${{ inputs.daily_tokens }}"
    assert env["AGENT_KIT_FACTORY_ENABLED"] == "${{ inputs.factory_enabled }}"
    text = REUSABLE.read_text(encoding="utf-8")
    assert "secrets." not in text and "id-token" not in text and "create-github-app-token" not in text
    assert doc["jobs"]["sweep"].get("permissions") is None, "the job takes the workflow's permissions"
    assert doc["jobs"]["sweep"]["env"]["GH_TOKEN"] == "${{ github.token }}"


def test_the_reusable_serialises_every_run_in_one_queueing_group() -> None:
    concurrency = load(REUSABLE)["concurrency"]
    assert concurrency == {
        "group": "factory-dispatcher-${{ github.repository }}",
        "cancel-in-progress": False,
        "queue": "max",
    }
    for path in (BLUEPRINT, DOGFOOD):
        assert "concurrency" not in load(path), f"{path.name}: a second block for the same group would deadlock"
        assert "concurrency" not in load(path)["jobs"]["dispatcher"]


def test_the_callers_wake_on_issues_prs_dispatch_and_a_15_minute_schedule() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        on = triggers(load(path))
        assert set(on) == WAKES, f"{path.name}: {sorted(on)}"
        assert on["issues"]["types"] == ["labeled", "unlabeled", "closed"]
        assert on["pull_request"]["types"] == ["closed"]
        assert on["schedule"] == [{"cron": "*/15 * * * *"}]
        assert "workflow_run" not in on


def test_the_callers_grant_what_the_reusable_asks_and_pass_the_kill_switch_unchanged() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        doc = load(path)
        assert doc["permissions"] == PERMISSIONS
        job = doc["jobs"]["dispatcher"]
        assert job["with"] == {
            "factory_enabled": "${{ vars.AGENT_KIT_FACTORY_ENABLED }}",
            "daily_tokens": "${{ vars.AGENT_KIT_FACTORY_DAILY_TOKENS }}",
        }
        assert "secrets" not in job
        # A fork's pull request has a read-only token and nothing to sweep.
        assert "head.repo.full_name == github.repository" in job["if"]


def test_the_blueprint_pins_one_kit_tag_and_the_dogfood_copy_uses_the_local_reusable() -> None:
    version = json.loads(CLI_PACKAGE.read_text(encoding="utf-8"))["version"]
    uses = load(BLUEPRINT)["jobs"]["dispatcher"]["uses"]
    assert uses == f"mnaimfaizy/agent-kit/.github/workflows/factory-dispatcher-reusable.yml@v{version}"
    assert load(DOGFOOD)["jobs"]["dispatcher"]["uses"] == "./.github/workflows/factory-dispatcher-reusable.yml"


def test_the_sweep_runs_from_the_default_branch_checkout_never_a_pr_ref() -> None:
    steps = load(REUSABLE)["jobs"]["sweep"]["steps"]
    by_name = {s.get("name", s.get("uses")): s for s in steps}
    checkout = next(s for s in steps if str(s.get("uses", "")).startswith("actions/checkout@"))
    assert checkout["with"]["ref"] == "${{ steps.base.outputs.branch }}"
    assert checkout["with"]["persist-credentials"] is False
    sweep = by_name["Sweep the factory"]
    assert sweep["run"] == "node .github/agent-factory/sweep.mjs"
    order = [s.get("name", s.get("uses")) for s in steps]
    assert order.index("Find the default branch") < order.index(checkout["uses"]) < order.index("Sweep the factory")
    assert "github.head_ref" not in REUSABLE.read_text(encoding="utf-8")


def test_a_person_event_is_acted_on_only_when_its_sender_may_write() -> None:
    steps = load(REUSABLE)["jobs"]["sweep"]["steps"]
    check = next(s for s in steps if s.get("id") == "sender")
    assert "admin | maintain | write" in check["run"]
    for step in steps:
        if step is not check:
            assert step["if"] == "steps.sender.outputs.proceed == 'true'", step.get("name", step.get("uses"))


def test_a_stage_caller_is_started_by_dispatch_with_the_claim_nonce_in_its_run_name() -> None:
    for path in (PLAN_BLUEPRINT, PLAN_DOGFOOD):
        doc = load(path)
        on = triggers(doc)
        assert set(on) == {"workflow_dispatch"}, path.name
        inputs = on["workflow_dispatch"]["inputs"]
        assert set(inputs) == {"issue", "attempt", "claim"}
        assert all(spec["required"] is True for spec in inputs.values())
        assert "claim=${{ inputs.claim }}" in doc["run-name"]
        assert doc["permissions"] == {"contents": "read"}


def test_the_bundle_path_is_kit_owned_and_holds_the_sweep() -> None:
    entries = [
        line
        for line in (ROOT / "kit-owned-paths.txt").read_text(encoding="utf-8").splitlines()
        if line and not line.startswith("#")
    ]
    assert ".github/agent-factory/" in entries
    assert (ROOT / ".github" / "agent-factory" / "sweep.mjs").is_file()


if __name__ == "__main__":
    test_the_reusable_holds_github_token_only_with_scoped_permissions()
    test_the_reusable_serialises_every_run_in_one_queueing_group()
    test_the_callers_wake_on_issues_prs_dispatch_and_a_15_minute_schedule()
    test_the_callers_grant_what_the_reusable_asks_and_pass_the_kill_switch_unchanged()
    test_the_blueprint_pins_one_kit_tag_and_the_dogfood_copy_uses_the_local_reusable()
    test_the_sweep_runs_from_the_default_branch_checkout_never_a_pr_ref()
    test_a_person_event_is_acted_on_only_when_its_sender_may_write()
    test_a_stage_caller_is_started_by_dispatch_with_the_claim_nonce_in_its_run_name()
    test_the_bundle_path_is_kit_owned_and_holds_the_sweep()
    print("ok")
