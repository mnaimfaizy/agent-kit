"""Contract for the Factory's review-respond Stage on the Workflow engine (docs/review-response.md):

- the `factory-review-respond` Caller wraps the Review response reusable with
  `factory: true` in four jobs (target, refuse, respond, settle): the plan's Allowed paths and the
  pull request come from a trusted job of the Caller's, and the reusable's jobs
  are granted no more than they ask for;
- a pull request that changes a protected path is refused before the reusable starts, and said
  on the task's issue for the Claim, so the sweep can rebuild the task;
- the run is named by the Claim nonce, so the engine can cancel it;
- the reusable shares the pull request's concurrency group with the review, takes
  the Factory only behind inputs that are off by default, checks the round's
  paths before the App's token is minted, and keeps the job token for replies.

Two seams, as the factory review Caller's contract: each workflow parsed as YAML,
and a step's own script run under bash.
"""

import json
import os
import re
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


def test_the_callers_wrap_the_reusable_in_four_jobs_with_the_factory_input() -> None:
    version = json.loads(CLI_PACKAGE.read_text(encoding="utf-8"))["version"]
    expected = {
        BLUEPRINT: f"mnaimfaizy/agent-kit/.github/workflows/agent-review-response-reusable.yml@v{version}",
        DOGFOOD: "./.github/workflows/agent-review-response-reusable.yml",
    }
    reusable = load(REUSABLE)
    offered = triggers(reusable)["workflow_call"]
    for path, uses in expected.items():
        doc = load(path)
        assert list(doc["jobs"]) == ["target", "refuse", "respond", "settle"], path.name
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
        # The Factory hands nothing off and has no Allowlist or auto mode of its own.
        assert "response_mode" not in with_ and "allowlist_actors" not in with_, path.name
        assert "ci_workflow" not in with_, "the App's push starts CI on its own"
        # The reusable never sees the App: the Caller's settle job pushes.
        assert "app_id" not in with_ and "app_private_key" not in respond["secrets"]
        # Only inputs and secrets the reusable offers.
        assert set(with_) <= set(offered["inputs"]), set(with_) - set(offered["inputs"])
        assert set(respond["secrets"]) <= set(offered["secrets"])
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
        assert set(target["outputs"]) == {
            "pr_number",
            "refused",
            "extra_protected_paths",
            "findings",
            "allowed_paths",
            "limit_flags",
        }
        # No job of the Caller's but the reusable's holds a write.
        for name, job in doc["jobs"].items():
            if name in ("refuse", "respond", "settle"):
                continue
            assert "write" not in job.get("permissions", {}).values(), (path.name, name)
        # The bundle is the default branch's, never the pull request's.
        checkout = target["steps"][0]
        assert checkout["with"]["ref"] == "${{ github.event.repository.default_branch }}"
        assert checkout["with"]["persist-credentials"] is False
        script = " ".join(s.get("run", "") for s in target["steps"])
        assert "sweep.mjs review-target" in script and "sweep.mjs build-plan" in script
        assert re.search(r"(?<![-\w])stage review", script) is None and "claude" not in script


def test_a_pull_request_on_a_protected_path_is_refused_before_the_reusable_and_said_for_the_claim() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        doc = load(path)
        gate = step(doc["jobs"]["target"], "Check the pull request against the protected paths")
        assert "review-response.mjs check-protected" in gate["run"], path.name
        # The check reads the default branch's script, with the job token that only reads.
        assert gate["env"]["GH_TOKEN"] == "${{ github.token }}"
        # One list of extra protected paths, read by the check, the reusable and the settle job.
        listed = "${{ needs.target.outputs.extra_protected_paths }}"
        assert gate["env"]["EXTRA_PROTECTED_PATHS"] == "${{ steps.extra.outputs.paths }}", path.name
        assert doc["jobs"]["respond"]["with"]["extra_protected_paths"] == listed, path.name
        assert doc["jobs"]["settle"]["env"]["EXTRA_PROTECTED_PATHS"] == listed, path.name
        refuse = doc["jobs"]["refuse"]
        assert refuse["needs"] == "target"
        assert refuse["if"] == "${{ needs.target.outputs.refused == 'true' }}"
        assert refuse["permissions"] == {"issues": "write"}
        assert all("uses" not in s for s in refuse["steps"]), "no pull request code is checked out"
        body = refuse["steps"][0]["run"]
        assert "<!-- factory:review-response-refused v=1 claim=$CLAIM -->" in body
        assert refuse["steps"][0]["env"]["CLAIM"] == "${{ inputs.claim }}"
        # Neither the reusable nor the push runs on a refused pull request.
        assert doc["jobs"]["respond"]["if"] == "${{ needs.target.outputs.refused != 'true' }}"


def test_the_files_the_gate_check_reads_are_the_name_status_the_script_expects() -> None:
    jq = shutil.which("jq")
    if jq is None:
        return
    for path in (BLUEPRINT, DOGFOOD):
        gate = step(load(path)["jobs"]["target"], "Check the pull request against the protected paths")
        filter_text = gate["run"].split("jq -j '", 1)[1].split("' >", 1)[0]
        for changed, refused in ((["docs/a.md"], False), (["docs/a.md", "CLAUDE.md"], True)):
            files = json.dumps([{"status": "modified", "filename": name} for name in changed])
            listed = subprocess.run(
                [jq, "-j", filter_text], input=files, capture_output=True, text=True, check=True
            ).stdout
            node = shutil.which("node")
            assert node, "node is required"
            checked = subprocess.run(
                [node, str(ROOT / ".github" / "agent-review-response" / "review-response.mjs"), "check-protected"],
                input=listed,
                capture_output=True,
                text=True,
                cwd=ROOT,
            )
            assert (checked.returncode != 0) is refused, (path.name, changed, checked.stderr)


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
    assert inputs["allowed_paths"]["default"] == ""
    for name in ("factory", "factory_findings", "allowed_paths"):
        assert inputs[name]["required"] is False, name


def test_the_reusable_checks_the_paths_and_hands_the_round_over_without_pushing() -> None:
    publish = reusable_jobs()["publish"]
    names = [s.get("name") for s in publish["steps"]]
    check = "Check the round against the plan's Allowed paths (Factory)"
    fcheck = step(publish, check)
    assert fcheck["if"].endswith("inputs.factory")
    assert fcheck["env"]["GH_TOKEN"] == "${{ github.token }}"
    assert "review-response-publish.mjs check" in fcheck["run"] and "${{" not in fcheck["run"]
    # The shared reusable keeps its permissions, its job list and its environment.
    assert publish["permissions"] == {"contents": "write", "pull-requests": "write", "actions": "write"}
    assert "environment" not in publish and list(reusable_jobs()) == ["gate", "launch", "publish"]
    # It only checks the result in Factory mode, and the Caller's job replies.
    push = step(publish, "Validate and push the round's commits (Launcher)")
    assert "ARGS+=(--no-push true)" in push["run"]
    assert "!inputs.factory" in step(publish, "Reply on findings and resolve the fixed ones")["if"]
    assert publish["outputs"]["round_ready"] == "${{ steps.lpush.outcome == 'success' && inputs.factory }}"
    outputs = triggers(load(REUSABLE))["workflow_call"]["outputs"]
    assert set(outputs) == {"head_ref", "head_sha", "round_ready"}
    assert names.index(check) < names.index("Validate and push the round's commits (Launcher)")
    unpublished = step(publish, "Say the round's result was not published")
    assert "steps.fcheck.outcome == 'failure'" in unpublished["if"]


def test_the_settle_job_writes_the_note_before_the_push_and_replies_after() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        settle = load(path)["jobs"]["settle"]
        assert settle["environment"] == "factory-publish"
        assert settle["permissions"] == {"contents": "write", "issues": "write", "pull-requests": "write"}
        assert "needs.respond.outputs.round_ready == 'true'" in settle["if"]
        assert "AGENT_KIT_FACTORY_ENABLED == 'true'" in settle["if"]
        names = [s.get("name") for s in settle["steps"]]
        order = [
            "Check the round against the plan's Allowed paths",
            "Check the App key is present",
            "Mint the GitHub App token",
            "Rebuild the Work list from the open threads",
            "Leave the head note and push the round's commits",
            "Reply on findings and resolve the fixed ones",
        ]
        assert [n for n in names if n in order] == order, path.name
        # Trusted code only: the default branch, never the pull request's.
        assert settle["steps"][0]["with"]["ref"] == "${{ github.event.repository.default_branch }}"
        assert settle["steps"][0]["with"]["persist-credentials"] is False
        mint = step(settle, "Mint the GitHub App token")
        assert mint["with"] == {
            "client-id": "${{ vars.AGENT_KIT_APP_ID }}",
            "private-key": "${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}",
            "permission-contents": "write",
        }
        # The note and every read are the job token's, the engine's; the App's token is the push's alone.
        push = step(settle, "Leave the head note and push the round's commits")
        assert push["env"]["GH_TOKEN"] == "${{ github.token }}"
        assert push["env"]["APP_TOKEN"] == "${{ steps.app-token.outputs.token }}"
        assert "--factory true" in push["run"] and "${{" not in push["run"]
        reply = step(settle, "Reply on findings and resolve the fixed ones")
        assert reply["env"]["GH_TOKEN"] == "${{ github.token }}" and "APP_TOKEN" not in reply["env"]
        assert reply["env"]["ROUND"] == "${{ steps.push.outputs.round }}"
        # Said only for a refusal or a failed push: never after the push and its note are done.
        said = step(settle, "Say the round was not published")["if"]
        for failing in ("fcheck", "fkey", "app-token", "worklist", "push"):
            assert f"steps.{failing}.outcome == 'failure'" in said, failing
        assert "steps.reply" not in said and said.count("outcome") == 5
        assert step(settle, "Check the round against the plan's Allowed paths")["id"] == "fcheck"
        assert step(settle, "Check the App key is present")["id"] == "fkey"
        # The key is read in the job that names the environment, and nowhere else.
        assert "secrets.AGENT_KIT_APP_PRIVATE_KEY" not in json.dumps(load(path)["jobs"]["respond"])


def test_the_target_job_refuses_a_round_without_the_app() -> None:
    for path in (BLUEPRINT, DOGFOOD):
        refuse = step(load(path)["jobs"]["target"], "Check the Factory's App is set up")
        assert refuse["env"]["HAS_APP_ID"] == "${{ vars.AGENT_KIT_APP_ID != '' }}"
        assert "AGENT_KIT_APP_ID" in refuse["run"] and "factory-publish" in refuse["run"]
        assert "agent-kit factory setup" in refuse["run"]


def test_the_gate_takes_the_factorys_dispatch() -> None:
    check = step(reusable_jobs()["gate"], "Gate")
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
