"""Contract for .github/workflows/harness-live-cursor.yml (ADR 0031, Tier B).

Cursor CLI's live run against its real backend: a protected environment holds
CURSOR_API_KEY; it runs weekly and by hand, never on a pull request, and the
key reaches one step alone. A pull request that changes Cursor's pin runs only
the keyless version check.
"""

from pathlib import Path

import yaml

WORKFLOW = Path(__file__).resolve().parent.parent / ".github" / "workflows" / "harness-live-cursor.yml"
LIVE = Path(__file__).resolve().parent.parent / ".github" / "workflows" / "harness-live.yml"


def load(path: Path) -> dict:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    data["on"] = data.pop(True, data.get("on"))  # YAML reads a bare `on` as True
    return data


def test_runs_weekly_by_hand_and_on_cursor_pin_pull_requests() -> None:
    triggers = load(WORKFLOW)["on"]
    assert set(triggers) == {"pull_request", "schedule", "workflow_dispatch"}
    assert len(triggers["schedule"]) == 1
    paths = triggers["pull_request"]["paths"]
    assert "cli/src/harness/cursor.mjs" in paths
    assert "docker/harness-images/cursor.Dockerfile" in paths


def test_no_pull_request_runs_it_or_reaches_the_key() -> None:
    """A pull request's own scripts run in its job, and a branch an agent
    pushed has had no review: no pull request, from a fork or from this
    repository, gets the environment or the key."""
    jobs = load(WORKFLOW)["jobs"]
    assert set(jobs) == {"pin", "cursor"}
    assert jobs["cursor"]["if"] == "github.event_name != 'pull_request'"
    pin = jobs["pin"]
    assert pin["if"] == "github.event_name == 'pull_request'"
    assert "environment" not in pin
    assert "permissions" not in pin
    assert "secrets." not in str(pin)
    runs = [s.get("run", "") for s in pin["steps"]]
    assert "node cli/src/harness-live/cursor-version.mjs" in runs
    assert not any("cursor-real.mjs" in r for r in runs)
    text = WORKFLOW.read_text(encoding="utf-8")
    assert "pull_request_target" not in text


def test_the_key_comes_from_a_protected_environment_and_reaches_one_step() -> None:
    job = load(WORKFLOW)["jobs"]["cursor"]
    assert job["environment"] == "cursor-live"
    assert load(WORKFLOW)["permissions"] == {"contents": "read"}
    holders = [s["name"] for s in job["steps"] if "CURSOR_API_KEY" in str(s.get("env", {}))]
    assert holders == ["Run Cursor CLI against its real backend"]
    assert WORKFLOW.read_text(encoding="utf-8").count("secrets.CURSOR_API_KEY") == 1
    assert "persist-credentials: false" in WORKFLOW.read_text(encoding="utf-8")


def test_installs_the_same_gvisor_as_the_stub_model_suite() -> None:
    def gvisor(path: Path) -> str:
        steps = load(path)["jobs"]["suite" if path == LIVE else "cursor"]["steps"]
        return next(s["run"] for s in steps if s.get("name", "").startswith("Install gVisor"))

    assert gvisor(WORKFLOW) == gvisor(LIVE)


def test_the_stub_model_suite_has_a_cursor_leg() -> None:
    suite = load(LIVE)["jobs"]["suite"]
    assert "cursor" in suite["strategy"]["matrix"]["leg"]
    assert "guard_failed_cursor" in suite["outputs"] and "failed_cursor" in suite["outputs"]
