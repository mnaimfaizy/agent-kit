"""Contract for the merge gate's `factory-merge` Caller (#513, ADR 0041):

- it is started by `workflow_dispatch` alone, with `issue`, `pull`, `head` and `method`
  inputs, and the head is in the `run-name`;
- the `merge` job mints the App's token for this repository alone, with Contents and
  Pull requests write only, and that token is the `GH_TOKEN` of the one step that merges
  and of no other step; the job takes `contents: read`;
- the `merge` job alone runs in the `factory-publish` environment, where `factory setup`
  stores the App's key;
- the merge runs `merge-run` with the exact head and the configured method: no workflow
  or command file says `--admin` or `--auto`, and no queue is used;
- the `record` job holds `GITHUB_TOKEN` alone and no App token, so statuses and comments
  stay on one identity;
- nothing runs unless the Kill switch variable is exactly `true`; merges are queued, never
  cancelled;
- the blueprint and the dogfood copy are the same file bar one comment.

Two seams: each workflow parsed as YAML, and the merge command's source text.
"""

from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
BLUEPRINT = ROOT / "examples" / "factory" / "factory-merge.yml"
DOGFOOD = ROOT / ".github" / "workflows" / "factory-merge.yml"
COMMAND = ROOT / "cli" / "src" / "factory" / "merge" / "command.mjs"
ENGINE = ROOT / "cli" / "src" / "factory" / "engine" / "workflow-engine.mjs"
APP_ACTION = "actions/create-github-app-token@"


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def triggers(doc: dict) -> dict:
    # PyYAML reads the bare key `on` as the boolean True.
    return doc[True] if True in doc else doc["on"]


def test_it_is_started_by_dispatch_alone_with_the_head_in_its_run_name() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        doc = load(path)
        on = triggers(doc)
        assert set(on) == {"workflow_dispatch"}, path.name
        inputs = on["workflow_dispatch"]["inputs"]
        assert set(inputs) == {"issue", "pull", "head", "method"}
        assert all(spec["required"] is True for spec in inputs.values())
        assert "head=${{ inputs.head }}" in doc["run-name"]
        assert doc["permissions"] == {"contents": "read"}


def test_merges_are_queued_and_never_cancelled() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        assert load(path)["concurrency"] == {
            "group": "factory-merge-${{ github.repository }}",
            "cancel-in-progress": False,
        }


def test_nothing_runs_unless_the_kill_switch_is_on() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        for name, job in load(path)["jobs"].items():
            assert "vars.AGENT_KIT_FACTORY_ENABLED == 'true'" in job["if"], f"{path.name}: {name}"


def test_the_merge_job_mints_a_scoped_app_token_and_only_the_merge_step_holds_it() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        job = load(path)["jobs"]["merge"]
        assert job["permissions"] == {"contents": "read"}
        mint = next(s for s in job["steps"] if str(s.get("uses", "")).startswith(APP_ACTION))
        assert mint["id"] == "app-token"
        # The current repository alone (no `repositories` or `owner` input), Contents and Pull requests write only.
        assert set(mint["with"]) == {
            "client-id",
            "private-key",
            "permission-contents",
            "permission-pull-requests",
        }
        assert mint["with"]["permission-contents"] == "write"
        assert mint["with"]["permission-pull-requests"] == "write"
        assert mint["with"]["client-id"] == "${{ vars.AGENT_KIT_APP_ID }}"
        assert mint["with"]["private-key"] == "${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}"
        holders = [s for s in job["steps"] if "steps.app-token.outputs.token" in str(s)]
        merge = next(s for s in job["steps"] if s.get("name") == "Merge at the exact head")
        assert holders == [merge]
        assert merge["env"]["GH_TOKEN"] == "${{ steps.app-token.outputs.token }}"
        assert merge["run"].startswith("node .github/agent-factory/sweep.mjs merge-run ")
        assert '--head "$HEAD_SHA"' in merge["run"] and '--method "$METHOD"' in merge["run"]
        for step in job["steps"]:
            if step is not merge and step is not mint:
                assert "steps.app-token" not in str(step), step.get("name", step.get("uses"))


def test_the_merge_job_alone_runs_in_the_environment_that_holds_the_app_key() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        jobs = load(path)["jobs"]
        assert jobs["merge"].get("environment") == "factory-publish", path
        assert "environment" not in jobs["record"], path


def test_the_record_job_holds_github_token_and_no_app_token() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        job = load(path)["jobs"]["record"]
        assert job["needs"] == "merge"
        assert job["permissions"] == {"contents": "read", "pull-requests": "write"}
        text = yaml.safe_dump(job)
        assert APP_ACTION not in text and "app-token" not in text and "AGENT_KIT_APP" not in text
        step = next(s for s in job["steps"] if "merge-record" in s.get("run", ""))
        assert step["env"]["GH_TOKEN"] == "${{ github.token }}"


def test_no_admin_or_auto_flag_exists_in_the_workflow_the_command_or_the_dispatch() -> None:
    for path in (BLUEPRINT, DOGFOOD, COMMAND, ENGINE):
        text = path.read_text(encoding="utf-8")
        for forbidden in ("--admin", "--auto", "enable-auto-merge", "enablePullRequestAutoMerge", "merge-queue"):
            assert forbidden not in text.replace("`--auto`", "").replace("`--admin`", ""), f"{path.name}: {forbidden}"


def test_the_command_merges_at_the_exact_head_with_the_configured_method() -> None:
    text = COMMAND.read_text(encoding="utf-8")
    assert '"--match-head-commit",' in text
    assert "`--${t.method}`" in text
    assert "t.head" in text


def test_the_dogfood_copy_is_the_blueprint_bar_its_header_comment() -> None:
    blueprint = BLUEPRINT.read_text(encoding="utf-8").splitlines()
    dogfood = [line for line in DOGFOOD.read_text(encoding="utf-8").splitlines() if not line.startswith("# Dogfood:")]
    assert blueprint == dogfood
