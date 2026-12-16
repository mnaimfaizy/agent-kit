"""Contract test: the Conflict resolution reusable workflow keeps the agent away from every write credential.

Three jobs, each holding only what it needs (ADRs 0024 to 0026):

- `gate` reads the pull request live and refuses what a run must never touch,
  a fork and an actor off the Allowlist included. It runs no repository code
  and no step of it holds a model credential or the App key.
- `launch` finds the conflicts and runs the resolver through the Launcher. Its
  token only reads, and the model credential is in the one step that runs it.
- `publish` runs on a fresh runner with trusted code, and alone holds the App's
  token, minted right before the push. Comments come from a trusted step.

The gate's, the App check's and publish's own scripts are run under bash with a
fake `gh`. The trusted scripts are covered by resolve-conflicts-publish.int.test.mjs.
"""

import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
REUSABLE = WORKFLOWS / "agent-resolve-conflicts-reusable.yml"
DOGFOOD = WORKFLOWS / "dogfood-resolve-conflicts.yml"
EXAMPLE = ROOT / "examples" / "resolve-conflicts-caller.yml"
LABEL = "agent:resolve-conflicts"
GATE = "Gate"
CONSUME = "Consume trigger label"
APP_CHECK = "Check the GitHub App settings"
PREPARE = "Find the conflicts and build the brief"
AGENT = "Run the resolver (agent-kit stage resolve)"
STATE = "Stop here unless there is a result to publish"
CHECK = "Check the result"
RECEIVE = "Validate the merge"
MINT = "Mint the GitHub App token"
PUSH = "Push the merge"
COMMENT = "Comment the result"
REPOSITORY = "owner/repo"
HEAD = "a" * 40
BASE = "b" * 40
TRUSTED = "c" * 40
MODEL_SECRETS = ("claude_code_oauth_token", "anthropic_api_key", "openai_api_key", "gemini_api_key")


def load(path: Path) -> dict:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    if True in data:
        data["on"] = data.pop(True)
    return data


def jobs() -> dict:
    return load(REUSABLE)["jobs"]


def step(job: str, name: str) -> dict:
    found = [s for s in jobs()[job]["steps"] if s.get("name") == name]
    assert len(found) == 1, f"expected one step named {name!r} in {job}"
    return found[0]


def names(job: str) -> list[str]:
    return [s.get("name") for s in jobs()[job]["steps"]]


def holders(needle: str) -> list[tuple[str, str]]:
    """(job, step) for every step whose definition holds `needle`."""
    return [
        (job_name, s.get("name"))
        for job_name, job in jobs().items()
        for s in job["steps"]
        if needle in yaml.safe_dump(s, width=4096)
    ]


FAKE_GH = """#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GH_LOG"
case "$*" in
  *--body-file*) cat "${@: -1}" >> "$GH_LOG" ;;
  "pr comment"*) exit 0 ;;
  *"-X DELETE"*) exit 0 ;;
  "api repos/owner/repo --jq .default_branch") echo main ;;
  "api repos/owner/repo/pulls/7") cat "$GH_PR" ;;
  "api repos/owner/repo/git/ref/heads/main --jq .object.sha") echo "$TRUSTED" ;;
  "api repos/owner/repo/git/ref/heads/release --jq .object.sha") echo "$BASE" ;;
  *) echo "unexpected gh call: $*" >&2; exit 9 ;;
esac
"""


def run_step(script: str, env: dict, pr: dict | None = None, files: dict | None = None):
    """A step's script under bash with a fake `gh`: the result, its outputs and the `gh` calls."""
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        bin_dir = tmp_path / "bin"
        bin_dir.mkdir()
        gh = bin_dir / "gh"
        gh.write_text(FAKE_GH, encoding="utf-8", newline="\n")
        gh.chmod(gh.stat().st_mode | stat.S_IEXEC)
        file = tmp_path / "step.sh"
        file.write_text(script, encoding="utf-8", newline="\n")
        output = tmp_path / "output"
        log = tmp_path / "gh.log"
        pr_file = tmp_path / "pr.json"
        output.write_text("", encoding="utf-8")
        log.write_text("", encoding="utf-8")
        pr_file.write_text(json.dumps(pr or {}), encoding="utf-8")
        # What an earlier step left under RUNNER_TEMP.
        for name, text in (files or {}).items():
            (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
            (tmp_path / name).write_text(text, encoding="utf-8")
        result = subprocess.run(
            [bash, file.as_posix()],
            cwd=ROOT,
            env={
                **os.environ,
                "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
                "GITHUB_REPOSITORY": REPOSITORY,
                "GITHUB_OUTPUT": output.as_posix(),
                "RUNNER_TEMP": tmp_path.as_posix(),
                "GH_LOG": log.as_posix(),
                "GH_PR": pr_file.as_posix(),
                "TRUSTED": TRUSTED,
                "BASE": BASE,
                **env,
            },
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        outputs = dict(line.split("=", 1) for line in output.read_text(encoding="utf-8").splitlines())
        return result, outputs, log.read_text(encoding="utf-8")


def pull_request(**changes) -> dict:
    pr = {
        "state": "open",
        "user": {"login": "someone"},
        "head": {"ref": "feature/x", "sha": HEAD, "repo": {"full_name": REPOSITORY}},
        "base": {"ref": "release"},
    }
    for key, value in changes.items():
        if isinstance(value, dict):
            pr[key] = {**pr[key], **value}
        else:
            pr[key] = value
    return pr


def run_gate(actor: str = "maintainer", allowlist: str = '["maintainer"]', pr: dict | None = None):
    return run_step(
        step("gate", GATE)["run"],
        {"PR": "7", "ALLOWLIST": allowlist, "ACTOR": actor},
        pr=pr or pull_request(),
    )


def test_the_caller_contract() -> None:
    contract = load(REUSABLE)["on"]["workflow_call"]
    assert set(contract["inputs"]) == {
        "kill_switch",
        "allowlist_actors",
        "trigger_label",
        "pr_number",
        "verify_commands",
        "extra_protected_paths",
        "skill_path",
        "setup_commands",
        "sandbox_image",
        "setup_registries",
        "setup_paths",
        "harness",
        "model",
        "effort",
        "app_id",
    }
    assert contract["inputs"]["trigger_label"]["default"] == LABEL
    assert contract["inputs"]["allowlist_actors"]["default"] == "[]"
    assert set(contract["secrets"]) == {*MODEL_SECRETS, "cursor_api_key", "app_private_key"}


def test_both_callers_start_on_the_label() -> None:
    for path in (EXAMPLE, DOGFOOD):
        caller = load(path)
        # GitHub starts no `pull_request` run for a pull request that conflicts.
        assert caller["on"] == {"pull_request_target": {"types": ["labeled"]}}, path.name
        job = caller["jobs"]["resolve"]
        assert job["if"] == f"github.event.label.name == '{LABEL}'", path.name
        assert job["uses"].split("@")[0].endswith("agent-resolve-conflicts-reusable.yml"), path.name
        given = job["with"]
        assert given["trigger_label"] == LABEL, path.name
        assert given["kill_switch"] == "${{ vars.AGENT_KIT_RESOLVE_ENABLED != 'true' }}", path.name
        for key, setting in (("harness", "HARNESS"), ("model", "MODEL"), ("effort", "EFFORT")):
            assert f"vars.AGENT_KIT_RESOLVE_{setting} || vars.AGENT_KIT_{setting}" in given[key], path.name
        assert json.loads(given["allowlist_actors"]), path.name
        assert "steps" not in job, "the Caller runs nothing of its own"
        assert caller["permissions"] == {"contents": "read", "pull-requests": "write", "packages": "read"}, path.name


def test_the_kill_switch_stops_every_job() -> None:
    for name, job in jobs().items():
        assert "!inputs.kill_switch" in job["if"], name


def test_no_jobs_token_can_write_the_repository_or_start_a_run() -> None:
    assert jobs()["gate"]["permissions"] == {"contents": "read", "pull-requests": "write", "packages": "read"}
    assert jobs()["launch"]["permissions"] == {"contents": "read", "pull-requests": "read", "packages": "read"}
    assert jobs()["publish"]["permissions"] == {"contents": "read", "pull-requests": "write"}


def test_only_publish_holds_the_app_token_minted_right_before_the_push() -> None:
    assert holders("create-github-app-token") == [("publish", MINT)]
    mint = step("publish", MINT)
    # contents: write and nothing else: never the workflows permission.
    assert {k: v for k, v in mint["with"].items() if k.startswith("permission-")} == {"permission-contents": "write"}
    order = names("publish")
    assert order.index(PUSH) == order.index(MINT) + 1
    assert order.index(CHECK) < order.index(RECEIVE) < order.index(MINT)
    assert holders("steps.app-token.outputs.token") == [("publish", PUSH)]
    assert mint["if"] == step("publish", PUSH)["if"] == "steps.receive.outputs.tree != ''"
    assert holders("${{ secrets.app_private_key }}") == [("publish", MINT)]


def test_the_bundle_is_read_with_no_token_and_the_push_step_gets_the_tree_alone() -> None:
    receive = step("publish", RECEIVE)
    assert receive["id"] == "receive"
    assert receive["if"] == "steps.result.outputs.result == 'resolved'"
    assert "token" not in yaml.safe_dump(receive.get("env", {})).lower()
    assert "resolve-conflicts-publish.mjs receive" in receive["run"]
    assert '--bundle "$RUNNER_TEMP/resolve-stage/branch.bundle"' in receive["run"]
    push = step("publish", PUSH)
    assert push["env"]["TREE"] == "${{ steps.receive.outputs.tree }}"
    assert "resolve-conflicts-publish.mjs push --tree" in push["run"]
    for name in ("--bundle", "--result", "--skill", "resolve.json"):
        assert name not in push["run"], name


def test_the_model_credential_is_in_the_one_step_that_runs_the_resolver() -> None:
    for secret in MODEL_SECRETS:
        assert holders(f"${{{{ secrets.{secret} }}}}") == [("launch", AGENT)], secret
    env = step("launch", AGENT)["env"]
    assert "GH_TOKEN" not in env and "GITHUB_TOKEN" not in env
    assert "github.token" not in yaml.safe_dump(env)
    assert '"$AGENT_KIT" stage resolve' in step("launch", AGENT)["run"]


def test_no_checkout_keeps_a_credential_and_every_action_is_pinned() -> None:
    for name, job in jobs().items():
        for s in job["steps"]:
            uses = s.get("uses")
            if not uses:
                continue
            assert re.fullmatch(r"[^@]+@[0-9a-f]{40}", uses), uses
            if uses.startswith("actions/checkout@"):
                assert s["with"]["persist-credentials"] is False, name
    # The gate runs no repository code at all, and publish only trusted code.
    assert not [s for s in jobs()["gate"]["steps"] if "uses" in s]
    assert jobs()["publish"]["steps"][0]["with"]["ref"] == "${{ needs.gate.outputs.trusted_sha }}"


def test_untrusted_text_reaches_scripts_through_the_environment_alone() -> None:
    for name, job in jobs().items():
        for s in job["steps"]:
            assert "${{" not in s.get("run", ""), (name, s.get("name"))


def test_trusted_code_is_read_from_the_trusted_commit() -> None:
    run = step("launch", PREPARE)["run"]
    assert 'git archive "$TRUSTED_SHA" -- .github/agent-runtime .github/agent-review-response' in run
    assert 'git cat-file blob "$TRUSTED_SHA:${SKILL_PATH%/SKILL.md}/$name"' in run
    assert 'node "$STAGED/.github/agent-runtime/resolve-conflicts.mjs" prepare' in run


def test_the_gate_lets_an_allowlisted_actor_through() -> None:
    r, outputs, gh = run_gate()
    assert r.returncode == 0, (r.stdout, r.stderr)
    assert outputs == {
        "pr": "7",
        "head_ref": "feature/x",
        "head_sha": HEAD,
        "base_ref": "release",
        "base_sha": BASE,
        "trusted_sha": TRUSTED,
        "proceed": "true",
    }
    assert "pr comment" not in gh


def test_the_gate_stops_an_actor_off_the_allowlist() -> None:
    for allowlist in ('["maintainer"]', "[]", ""):
        r, outputs, gh = run_gate(actor="stranger", allowlist=allowlist)
        assert r.returncode == 0, (allowlist, r.stdout, r.stderr)
        assert outputs == {"proceed": "false"}, allowlist
        assert "Conflict resolution skipped: `stranger` is not on the Allowlist." in gh
        assert "api " not in gh, "nothing about the pull request is read for a stranger"


def test_the_gate_refuses_a_fork_with_a_comment() -> None:
    for repo in ({"full_name": "attacker/repo"}, None):
        r, outputs, gh = run_gate(pr=pull_request(head={"repo": repo}))
        assert r.returncode == 0, (r.stdout, r.stderr)
        assert outputs == {"proceed": "false"}
        assert "pr comment 7" in gh and "does not run on pull requests from forks" in gh


def test_the_gate_refuses_what_it_must_never_push_to() -> None:
    cases = [
        pull_request(head={"ref": "main"}),
        pull_request(head={"ref": "x;rm -rf"}),
        pull_request(head={"ref": "dependabot/npm/x"}),
        pull_request(user={"login": "dependabot[bot]"}),
    ]
    for pr in cases:
        r, outputs, gh = run_gate(pr=pr)
        assert r.returncode == 0, (r.stdout, r.stderr)
        assert outputs == {"proceed": "false"}, pr
        assert "Conflict resolution skipped" in gh, pr
    r, outputs, _ = run_gate(pr=pull_request(state="closed"))
    assert outputs == {"proceed": "false"}


def test_nothing_after_a_refusal_runs() -> None:
    order = names("gate")
    assert order[:2] == [GATE, CONSUME], "refusals come before any look at a credential"
    assert step("gate", CONSUME)["if"] == "always()"
    for s in jobs()["gate"]["steps"][2:]:
        assert "steps.check.outputs.proceed == 'true'" in s["if"], s["name"]
    assert "needs.gate.outputs.proceed == 'true'" in jobs()["launch"]["if"]
    assert "needs.gate.outputs.proceed == 'true'" in jobs()["publish"]["if"]


def test_the_label_is_consumed() -> None:
    r, _, gh = run_step(step("gate", CONSUME)["run"], {"PR": "7", "LABEL": LABEL})
    assert r.returncode == 0, (r.stdout, r.stderr)
    assert "api -X DELETE repos/owner/repo/issues/7/labels/agent%3Aresolve-conflicts" in gh


def test_the_app_is_required_and_a_missing_half_is_named() -> None:
    script = step("gate", APP_CHECK)["run"]
    r, _, _ = run_step(script, {"APP_ID": "1", "HAS_APP_KEY": "true"})
    assert r.returncode == 0, (r.stdout, r.stderr)
    for app_id, has_key, missing in (
        ("", "true", "AGENT_KIT_APP_ID"),
        ("1", "false", "AGENT_KIT_APP_PRIVATE_KEY"),
        ("", "false", "AGENT_KIT_APP_ID"),
    ):
        r, _, _ = run_step(script, {"APP_ID": app_id, "HAS_APP_KEY": has_key})
        assert r.returncode == 1 and f"{missing} is missing" in r.stdout, (app_id, has_key, r.stdout)


def run_state(state: str, launch: str = "success"):
    return run_step(
        step("publish", STATE)["run"],
        {
            "PR": "7",
            "STATE": state,
            "LAUNCH_RESULT": launch,
            "HEAD_REF": "feature/x",
            "BASE_REF": "main",
            "PATHS": "CLAUDE.md",
            "RUN_URL": "https://example.test/run",
        },
    )


def test_a_clean_merge_gets_a_comment_and_nothing_is_pushed() -> None:
    r, outputs, gh = run_state("clean")
    assert r.returncode == 0, (r.stdout, r.stderr)
    assert "nothing to resolve" in gh and "Nothing was pushed." in gh
    assert outputs == {}, "no later publish step runs"
    for name in ("Fetch the Stage result and the bundle", CHECK, COMMENT):
        assert step("publish", name)["if"] == "steps.state.outputs.publish == 'true'", name
    # The resolver runs for a conflict only.
    for s in jobs()["launch"]["steps"][2:]:
        assert "steps.prepare.outputs.state == 'ready'" in s["if"], s["name"]


def test_publish_says_why_when_there_is_nothing_to_publish() -> None:
    r, outputs, gh = run_state("protected")
    assert r.returncode == 0 and outputs == {} and "a protected path conflicts (CLAUDE.md)" in gh
    for state, launch in (("ready", "failure"), ("", "failure")):
        r, outputs, gh = run_state(state, launch)
        assert r.returncode == 1 and outputs == {} and "Conflict resolution failed" in gh, state
    r, outputs, gh = run_state("ready")
    assert r.returncode == 0 and outputs == {"publish": "true"} and gh == ""


def question() -> dict:
    quote = [{"path": "src/a.js", "quote": "const timeout = 30;"}]
    return {
        "version": 1,
        "result": "needs-decision",
        "branch": "feature/x",
        "base": "origin/main",
        "from": HEAD,
        "head": HEAD,
        "base_sha": BASE,
        "questions": [
            {
                "question": "Which timeout should stay?",
                "options": ["Keep 30 seconds.", "Keep 60 seconds."],
                "evidence": {"branch": quote, "base": quote},
                "recommendation": {"option": 2, "why": "The base's change is newer."},
            }
        ],
    }


def test_the_comment_is_written_by_a_trusted_step_from_the_checked_result() -> None:
    env = step("publish", COMMENT)["env"]
    assert env["GH_TOKEN"] == "${{ github.token }}"
    run = step("publish", COMMENT)["run"]
    assert "node .github/agent-runtime/resolve-conflicts-publish.mjs comment" in run
    assert "--body-file" in run
    assert names("publish").index(COMMENT) > names("publish").index(PUSH)


def test_a_question_is_checked_and_posted_in_the_skills_format() -> None:
    # Publish's own two steps, with the skill copied as the workflow copies it.
    r, outputs, gh = run_step(
        step("publish", CHECK)["run"] + step("publish", COMMENT)["run"].replace("set -euo pipefail", ""),
        {
            "PR": "7",
            "SKILL_PATH": "skills/resolve-merge-conflicts/SKILL.md",
            "HEAD_REF": "feature/x",
            "HEAD_SHA": HEAD,
            "BASE_REF": "main",
            "BASE_SHA": BASE,
            "LABEL": LABEL,
            "PUSHED": "",
        },
        files={"resolve-stage/resolve.json": json.dumps(question())},
    )
    assert r.returncode == 0, (r.stdout, r.stderr)
    assert outputs == {"result": "needs-decision"}
    assert "<!-- agent-kit:conflict-resolution v=1 result=needs-decision " in gh
    assert "Answer each question on a line of its own: `A1:`." in gh
    assert f"Then add the `{LABEL}` label to this pull request again." in gh


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("resolve-conflicts-workflow-contract tests passed")
