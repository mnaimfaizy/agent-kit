"""Contract for the Factory's review-respond Stage on the Workflow engine (docs/review-response.md):

- the `factory-review-respond` Caller wraps the Review response reusable with
  `factory: true` in two jobs (target, respond): the plan's Allowed paths and the
  pull request come from a trusted job of the Caller's, and the reusable's jobs
  are granted no more than they ask for;
- the run is named by the Claim nonce, so the engine can cancel it;
- the reusable shares the pull request's concurrency group with the review, takes
  the Factory only behind inputs that are off by default, checks the round's
  paths before the App's token is minted, and keeps the job token for replies.

Two seams, as the factory review Caller's contract: each workflow parsed as YAML,
and a step's own script run under bash.
"""

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
REUSABLE = WORKFLOWS / "agent-review-response-reusable.yml"
REVIEW_REUSABLE = WORKFLOWS / "agent-review-reusable.yml"
BLUEPRINT = ROOT / "examples" / "factory" / "factory-review-respond.yml"
DOGFOOD = WORKFLOWS / "factory-review-respond.yml"
CLI_PACKAGE = ROOT / "cli" / "package.json"
RUN_NAME = "factory-review-respond #${{ inputs.issue }} attempt ${{ inputs.attempt }} claim=${{ inputs.claim }}"


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def triggers(doc: dict) -> dict:
    # PyYAML reads the bare key `on` as the boolean True.
    return doc[True] if True in doc else doc["on"]


def step(job: dict, name: str) -> dict:
    return next(s for s in job["steps"] if s.get("name") == name)


def reusable_jobs() -> dict:
    return load(REUSABLE)["jobs"]


def bash() -> str:
    path = shutil.which("bash")
    assert path, "bash is required to run step scripts"
    return path


def test_the_callers_take_the_dispatchers_inputs_and_are_named_by_the_claim() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        doc = load(path)
        assert doc["run-name"] == RUN_NAME, path.name
        assert list(triggers(doc)) == ["workflow_dispatch"], path.name
        inputs = triggers(doc)["workflow_dispatch"]["inputs"]
        assert list(inputs) == ["issue", "attempt", "claim"], path.name
        for name in inputs:
            assert inputs[name]["required"] is True and inputs[name]["type"] == "string", name
        assert doc["permissions"] == {"contents": "read"}, path.name


def test_the_callers_wrap_the_reusable_in_two_jobs_with_the_factory_input() -> None:
    version = json.loads(CLI_PACKAGE.read_text(encoding="utf-8"))["version"]
    expected = {
        BLUEPRINT: f"mnaimfaizy/agent-kit/.github/workflows/agent-review-response-reusable.yml@v{version}",
        DOGFOOD: "./.github/workflows/agent-review-response-reusable.yml",
    }
    reusable = load(REUSABLE)
    offered = triggers(reusable)["workflow_call"]
    for path, uses in expected.items():
        doc = load(path)
        assert list(doc["jobs"]) == ["target", "respond"], path.name
        respond = doc["jobs"]["respond"]
        assert respond["uses"] == uses, path.name
        assert respond["needs"] == "target"
        with_ = respond["with"]
        assert with_["factory"] is True
        assert with_["kill_switch"] == "${{ vars.AGENT_KIT_FACTORY_ENABLED != 'true' }}"
        assert with_["trigger_label"] == ""
        assert with_["pr_number"] == "${{ needs.target.outputs.pr_number }}"
        assert with_["factory_findings"] == "${{ needs.target.outputs.findings }}"
        assert with_["allowed_paths"] == "${{ needs.target.outputs.allowed_paths }}"
        assert with_["factory_issue"] == "${{ inputs.issue }}"
        # The Factory hands nothing off and has no Allowlist or auto mode of its own.
        assert "response_mode" not in with_ and "allowlist_actors" not in with_, path.name
        assert "ci_workflow" not in with_, "the App's push starts CI on its own"
        assert with_["app_id"] == "${{ vars.AGENT_KIT_APP_ID || '' }}"
        # Only inputs and secrets the reusable offers.
        assert set(with_) <= set(offered["inputs"]), set(with_) - set(offered["inputs"])
        assert set(respond["secrets"]) <= set(offered["secrets"])
        assert respond["secrets"]["app_private_key"] == "${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}"
        # The reusable's jobs request exactly this, and the Caller grants no more.
        assert respond["permissions"] == reusable["permissions"], path.name
        assert respond["permissions"] == {
            "contents": "write",
            "pull-requests": "write",
            "actions": "write",
            "packages": "read",
        }


def test_the_target_job_holds_reads_only_and_hands_over_the_plans_paths() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        doc = load(path)
        target = doc["jobs"]["target"]
        assert "AGENT_KIT_FACTORY_ENABLED == 'true'" in target["if"]
        assert target["permissions"] == {"contents": "read", "issues": "read", "pull-requests": "read"}
        assert set(target["outputs"]) == {"pr_number", "findings", "allowed_paths"}
        # No job of the Caller's but the reusable's holds a write.
        for name, job in doc["jobs"].items():
            if name == "respond":
                continue
            assert "write" not in job.get("permissions", {}).values(), (path.name, name)
        # The bundle is the default branch's, never the pull request's.
        checkout = target["steps"][0]
        assert checkout["with"]["ref"] == "${{ github.event.repository.default_branch }}"
        assert checkout["with"]["persist-credentials"] is False
        script = " ".join(s.get("run", "") for s in target["steps"])
        assert "sweep.mjs review-target" in script and "sweep.mjs build-plan" in script
        assert "stage review" not in script and "claude" not in script


def test_the_findings_scope_is_all_only_when_the_config_says_all() -> None:
    jq = shutil.which("jq")
    if jq is None:
        return
    for path in (BLUEPRINT, DOGFOOD):
        run = step(load(path)["jobs"]["target"], "Read how many threads the round takes")["run"]
        for config, want in (
            (None, "blocking"),
            ({}, "blocking"),
            ({"review_respond": {"findings": "all"}}, "all"),
            ({"review_respond": {"findings": "blocking"}}, "blocking"),
            ({"review_respond": {"findings": "ALL"}}, "blocking"),
            ({"review_respond": {"findings": ["all"]}}, "blocking"),
        ):
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                (root / ".github" / "factory").mkdir(parents=True)
                if config is not None:
                    (root / ".github" / "factory" / "config.json").write_text(json.dumps(config), encoding="utf-8")
                out = root / "out"
                out.write_text("", encoding="utf-8")
                env = {**os.environ, "GITHUB_OUTPUT": str(out)}
                r = subprocess.run([bash(), "-c", run], cwd=root, env=env, capture_output=True, text=True, check=False)
                assert r.returncode == 0, r.stdout + r.stderr
                assert out.read_text(encoding="utf-8").strip() == f"findings={want}", (config, want)


def test_the_reusable_shares_the_review_concurrency_group_and_takes_the_factory_off_by_default() -> None:
    reusable, review = load(REUSABLE), load(REVIEW_REUSABLE)
    assert reusable["concurrency"] == review["concurrency"]
    assert reusable["concurrency"]["group"] == "agent-kit-pr-${{ inputs.pr_number }}"
    inputs = triggers(reusable)["workflow_call"]["inputs"]
    assert inputs["factory"]["type"] == "boolean" and inputs["factory"]["default"] is False
    assert inputs["factory_findings"]["default"] == "blocking"
    assert inputs["allowed_paths"]["default"] == "" and inputs["factory_issue"]["default"] == ""
    for name in ("factory", "factory_findings", "allowed_paths", "factory_issue"):
        assert inputs[name]["required"] is False, name


def test_publish_checks_the_paths_before_the_token_is_minted_and_keeps_the_job_token_for_replies() -> None:
    publish = reusable_jobs()["publish"]
    names = [s.get("name") for s in publish["steps"]]
    check = "Check the round against the plan's Allowed paths (Factory)"
    mint = "Mint the GitHub App token"
    assert names.index(check) < names.index(mint)
    fcheck = step(publish, check)
    assert fcheck["if"].endswith("inputs.factory")
    # Before any token exists: only the job token, and the Caller's paths as data.
    assert fcheck["env"]["GH_TOKEN"] == "${{ github.token }}"
    assert "app-token" not in json.dumps(fcheck)
    assert "review-response-publish.mjs check" in fcheck["run"] and "${{" not in fcheck["run"]
    # The App's key is read in the job that names the environment.
    assert publish["environment"] == "${{ inputs.factory && 'factory-publish' || '' }}"
    assert "Check the App key is present (Factory)" in names
    # The note on the issue is the App token's, one grant more than the push.
    assert step(publish, mint)["with"]["permission-issues"] == "${{ inputs.factory && 'write' || '' }}"
    push = step(publish, "Validate and push the round's commits (Launcher)")
    assert push["env"]["GH_TOKEN"] == "${{ steps.app-token.outputs.token || github.token }}"
    assert push["env"]["APP_TOKEN"] == "${{ inputs.factory && steps.app-token.outputs.token || '' }}"
    reply = step(publish, "Reply on findings and resolve the fixed ones")
    assert reply["env"]["GH_TOKEN"] == "${{ github.token }}"
    assert "APP_TOKEN" not in reply["env"]
    # The publish job gains no permission for the Factory.
    assert publish["permissions"] == {"contents": "write", "pull-requests": "write", "actions": "write"}
    # No App, or one that cannot mint, refuses the round: no result-only check, no replies.
    assert "!inputs.factory" in step(publish, "Check the result without a push")["if"]
    assert "steps.fkey.outcome == 'failure'" in step(publish, "Say the round's result was not published")["if"]
    assert (
        "inputs.factory && steps.app-token.outcome == 'failure'"
        in step(publish, "Say the round's result was not published")["if"]
    )
    # A failed check is said on the pull request, not silently skipped.
    unpublished = step(publish, "Say the round's result was not published")
    assert "steps.fcheck.outcome == 'failure'" in unpublished["if"]


def test_the_gate_refuses_a_factory_round_without_the_app_and_takes_the_factorys_dispatch() -> None:
    gate = reusable_jobs()["gate"]
    settings = step(gate, "Check the GitHub App settings")
    assert settings["env"]["FACTORY"] == "${{ inputs.factory }}"
    assert "GitHub App missing" in settings["run"] and "AGENT_KIT_APP_ID" in settings["run"]
    check = step(gate, "Gate")
    assert check["env"]["FACTORY"] == "${{ inputs.factory }}"
    # Auto mode's own two limits do not apply to a Factory round.
    assert '[ "$FACTORY" != true ] && [ "$MODE" != "auto" ]' in check["run"]
    assert '[ "$FACTORY" != true ] && [ "$ROUNDS" -ge 2 ]' in check["run"]


def test_the_launch_job_builds_the_factory_work_list() -> None:
    extract = step(reusable_jobs()["launch"], "Extract the work list and build the brief")
    assert extract["env"]["FACTORY"] == "${{ inputs.factory }}"
    assert extract["env"]["FACTORY_FINDINGS"] == "${{ inputs.factory_findings }}"


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("factory-review-respond-workflow-contract tests passed")
