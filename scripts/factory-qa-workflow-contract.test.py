"""Contract for the Factory's QA Stage on the Workflow engine (#510, ADR 0035):

- the `factory-qa` Caller has four jobs (target, start, qa, check) and no agent
  runs in any of them: `qa` calls the QA reusable workflow (#646, ADR 0048), a
  trusted job that decides and posts the QA Report as the engine;
- only `start` and `check` hold `statuses: write`, and each runs the bundle's
  `qa-*` command from the default branch's checkout; `qa` holds the two
  comment permissions and no `statuses`;
- the reusable takes no secret, runs one bundle command from the default
  branch and passes every value through env;
- `check` runs whatever happened before it, so a Stage with no report is an
  `error`, and only `target` is gated by the Kill switch;
- the blueprint and the dogfood Caller are the same workflow.
"""

import json
import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
BLUEPRINT = ROOT / "examples" / "factory" / "factory-qa.yml"
DOGFOOD = ROOT / ".github" / "workflows" / "factory-qa.yml"
REUSABLE = ROOT / ".github" / "workflows" / "factory-qa-reusable.yml"
CLI_PACKAGE = ROOT / "cli" / "package.json"
WRITERS = {"start", "check"}
COMMANDS = {
    "target": "qa-target",
    "start": "qa-start",
    "check": "qa-check",
    "release": "stage-release",
}
JOBS = ["target", "start", "qa", "check", "release", "record"]


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def triggers(doc: dict) -> dict:
    # PyYAML reads the bare key `on` as the boolean True.
    return doc[True] if True in doc else doc["on"]


def test_the_caller_calls_the_qa_reusable_between_start_and_check() -> None:
    version = json.loads(CLI_PACKAGE.read_text(encoding="utf-8"))["version"]
    expected = {
        # The example pins the tag the next release cut bumps, like the other Factory examples.
        BLUEPRINT: f"mnaimfaizy/agent-kit/.github/workflows/factory-qa-reusable.yml@v{version}",
        DOGFOOD: "./.github/workflows/factory-qa-reusable.yml",
    }
    for path, uses in expected.items():
        doc = load(path)
        assert list(doc["jobs"]) == JOBS, path.name
        assert doc["permissions"] == {"contents": "read"}
        for name, job in doc["jobs"].items():
            assert ("uses" in job) == (name == "qa"), (path.name, name)
        qa = doc["jobs"]["qa"]
        assert qa["uses"] == uses, path.name
        assert qa["needs"] == ["target", "start"]
        assert qa["permissions"] == {"contents": "read", "issues": "read", "pull-requests": "write"}
        assert "if" not in qa
        assert qa["with"] == {
            "issue_number": "${{ inputs.issue }}",
            "pr_number": "${{ needs.target.outputs.pr_number }}",
            "head_sha": "${{ needs.target.outputs.head_sha }}",
        }
        assert "secrets" not in qa and "inherit" not in json.dumps(qa)
        # The check waits for the report, and runs whatever the reusable did.
        assert doc["jobs"]["check"]["needs"] == ["target", "start", "qa"]


def test_the_reusable_is_one_trusted_job_with_no_agent_and_no_secret() -> None:
    doc = load(REUSABLE)
    call = triggers(doc)["workflow_call"]
    assert set(call["inputs"]) == {"issue_number", "pr_number", "head_sha"}
    assert all(i["required"] is True and i["type"] == "string" for i in call["inputs"].values())
    assert "secrets" not in call
    granted = {"contents": "read", "issues": "read", "pull-requests": "write"}
    assert doc["permissions"] == granted
    assert list(doc["jobs"]) == ["declare"]
    job = doc["jobs"]["declare"]
    assert job["permissions"] == granted and "statuses" not in job["permissions"]
    assert "if" not in job and "uses" not in job
    checkout, declare = job["steps"]
    # The bundle is the default branch's, never the pull request's.
    assert checkout["with"]["ref"] == "${{ github.event.repository.default_branch }}"
    assert declare["run"] == (
        'node .github/agent-factory/sweep.mjs qa-declare --issue "$ISSUE" --pr "$PR" --sha "$HEAD_SHA"'
    )
    assert declare["env"] == {
        "GH_TOKEN": "${{ github.token }}",
        "ISSUE": "${{ inputs.issue_number }}",
        "PR": "${{ inputs.pr_number }}",
        "HEAD_SHA": "${{ inputs.head_sha }}",
    }
    text = REUSABLE.read_text(encoding="utf-8")
    assert "secrets." not in text and "claude" not in job["steps"][1]["run"]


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
        # The qa job is a call of the reusable: its own contract is above.
        for name, job in {k: v for k, v in doc["jobs"].items() if k not in ("record", "qa")}.items():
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
        for name in [n for n in doc["jobs"] if n not in ("record", "qa")]:
            checkout = doc["jobs"][name]["steps"][0]
            assert checkout["with"]["ref"] == "${{ github.event.repository.default_branch }}"


# Region names differ between sites, so a Resolver region's marker lines are
# left out of the comparison and every other line is compared.
RESOLVER_MARKER = re.compile(r"^ *# /?generated:cli-resolver:[a-z]+(?:-[a-z]+)*\n", re.M)


def without_markers(value):
    if isinstance(value, str):
        return RESOLVER_MARKER.sub("", value)
    if isinstance(value, dict):
        return {k: without_markers(v) for k, v in value.items()}
    if isinstance(value, list):
        return [without_markers(v) for v in value]
    return value


def test_the_dogfood_caller_is_the_blueprint() -> None:
    blueprint, dogfood = load(BLUEPRINT), load(DOGFOOD)
    assert dogfood.pop("name") == blueprint.pop("name") == "factory-qa"
    # They differ in one line: the dogfood calls the reusable in this checkout.
    assert dogfood["jobs"]["qa"].pop("uses").startswith("./.github/workflows/")
    assert blueprint["jobs"]["qa"].pop("uses").startswith("mnaimfaizy/agent-kit/.github/workflows/")
    assert without_markers(dogfood) == without_markers(blueprint)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("factory-qa-workflow-contract tests passed")
