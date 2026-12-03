"""Contract for the Factory's QA Stage on the Workflow engine (#510, ADR 0035):

- the `factory-qa` Caller has three jobs (target, start, check) and no agent
  runs in any of them: there is no QA reusable workflow yet, so it calls none;
- only `start` and `check` hold `statuses: write`, and each runs the bundle's
  `qa-*` command from the default branch's checkout;
- `check` runs whatever happened before it, so a Stage with no report is an
  `error`, and only `target` is gated by the Kill switch;
- the blueprint and the dogfood Caller are the same workflow.
"""

from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
BLUEPRINT = ROOT / "examples" / "factory" / "factory-qa.yml"
DOGFOOD = ROOT / ".github" / "workflows" / "factory-qa.yml"
WRITERS = {"start", "check"}
COMMANDS = {
    "target": "qa-target",
    "start": "qa-start",
    "check": "qa-check",
    "release": "stage-release",
}


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def triggers(doc: dict) -> dict:
    # PyYAML reads the bare key `on` as the boolean True.
    return doc[True] if True in doc else doc["on"]


def test_the_caller_has_its_jobs_and_calls_no_reusable() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        doc = load(path)
        assert list(doc["jobs"]) == ["target", "start", "check", "release", "record"], path.name
        assert doc["permissions"] == {"contents": "read"}
        for name, job in doc["jobs"].items():
            assert "uses" not in job, (path.name, name)


def test_the_dispatcher_inputs_and_the_run_name_carry_the_claim() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        doc = load(path)
        inputs = triggers(doc)["workflow_dispatch"]["inputs"]
        assert set(inputs) == {"issue", "attempt", "claim"}
        assert all(i["required"] is True for i in inputs.values())
        assert "claim=${{ inputs.claim }}" in doc["run-name"]


def test_only_the_two_status_jobs_hold_statuses_write_and_no_agent_runs() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        doc = load(path)
        # The record job (#517) has its own contract: scripts/factory-record-workflow-contract.test.py.
        for name, job in {k: v for k, v in doc["jobs"].items() if k != "record"}.items():
            granted = job.get("permissions", {})
            assert (granted.get("statuses") == "write") == (name in WRITERS), (path.name, name)
            script = " ".join(s.get("run", "") for s in job["steps"])
            assert f"agent-factory/sweep.mjs {COMMANDS[name]} " in script, name
            assert "claude" not in script and "codex" not in script
        # The check runs whatever came before it, so a Stage with no report is an `error`.
        check_if = doc["jobs"]["check"]["if"]
        assert "always()" in check_if and "needs.target.result == 'success'" in check_if
        # The Kill switch holds the whole run: only `target` is gated, the rest need it.
        assert "AGENT_KIT_FACTORY_ENABLED == 'true'" in doc["jobs"]["target"]["if"]
        assert "if" not in doc["jobs"]["start"]
        # The bundle is the default branch's, never the pull request's.
        for name in [n for n in doc["jobs"] if n != "record"]:
            checkout = doc["jobs"][name]["steps"][0]
            assert checkout["with"]["ref"] == "${{ github.event.repository.default_branch }}"
            assert checkout["with"]["persist-credentials"] is False


def test_untrusted_values_reach_the_shell_only_through_env() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        for name, job in load(path)["jobs"].items():
            for s in job["steps"]:
                assert "${{" not in s.get("run", ""), (path.name, name)


def test_the_dogfood_caller_is_the_blueprint() -> None:
    blueprint, dogfood = load(BLUEPRINT), load(DOGFOOD)
    assert dogfood.pop("name") == blueprint.pop("name") == "factory-qa"
    assert dogfood == blueprint


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("factory-qa-workflow-contract tests passed")
