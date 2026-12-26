"""Contract for the implement Stage on the Launcher's path (issue #467, ADRs 0024
to 0026): which jobs hold which credential, what each one needs before it runs,
and that a draft pull request opens only through the trusted opener.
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
WORKFLOW = ROOT / ".github" / "workflows" / "agent-implement-reusable.yml"
CALLERS = (
    ROOT / "examples" / "plan-implement-review-caller.yml",
    ROOT / ".github" / "workflows" / "dogfood-agent-pipeline.yml",
)
LAUNCH_STEP = "Run the implementer (agent-kit stage implement)"
PATH = "needs.prepare.outputs.launcher"
VERIFY_STEP = "Verify in the Sandbox image (agent-kit stage implement)"


def jobs() -> dict:
    return yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]


def script(job: dict) -> str:
    return "\n".join(step.get("run", "") for step in job["steps"])


def step(job: dict, name: str) -> dict:
    return next(s for s in job["steps"] if s.get("name") == name)


def uses(job: dict) -> list[str]:
    return [s["uses"].split("@")[0] for s in job["steps"] if "uses" in s]


def test_the_agents_jobs_run_only_on_the_launcher() -> None:
    assert f"{PATH} == 'true'" in jobs()["launch"]["if"]
    assert f"{PATH} == 'true'" in jobs()["publish"]["if"]


def test_the_job_that_runs_the_agent_holds_no_write_credential() -> None:
    launch = jobs()["launch"]
    assert launch["permissions"] == {"contents": "read", "issues": "read", "packages": "read"}
    run = script(launch)
    for write in ("git push", "gh pr create", "implement-publish.mjs", "gh api -X"):
        assert write not in run, write
    assert "anthropics/claude-code-action" not in uses(launch)


def test_the_branch_is_named_by_a_trusted_step_before_any_agent() -> None:
    prepare = jobs()["prepare"]
    name = step(prepare, "Name the branch")
    assert name["run"] == "node .github/agent-runtime/implement-branch.mjs"
    assert name["env"]["BRANCH_PREFIX"] == "${{ steps.branching.outputs.prefix }}"
    assert name["env"]["BRANCH_NAME_TEMPLATE"] == "${{ inputs.branch_name_template }}"
    assert "secrets." not in str(name)
    assert prepare["outputs"]["branch"] == "${{ steps.name.outputs.branch }}"
    push = step(jobs()["publish"], "Validate the bundle and push the branch")
    # Never a name the agent's job could set.
    assert push["env"]["BRANCH"] == "${{ needs.prepare.outputs.branch }}"
    assert push["env"]["BASE_SHA"] == "${{ needs.prepare.outputs.base_sha }}"
    assert "needs.launch.outputs" not in WORKFLOW.read_text(encoding="utf-8")


def test_the_launch_gives_the_launcher_the_base_and_takes_both_outputs() -> None:
    launch = jobs()["launch"]
    run = step(launch, LAUNCH_STEP)["run"]
    assert 'git checkout --quiet --detach "$BASE_SHA"' in run
    assert '--trusted-ref "$GITHUB_SHA"' in run
    assert '--bundle "$OUT/branch.bundle"' in run and '--result "$OUT/implement.json"' in run
    assert "stage implement" in run
    upload = next(s for s in launch["steps"] if "upload-artifact" in str(s.get("uses", "")))
    assert upload["with"]["if-no-files-found"] == "error"
    # The raw transcript and the error output are never uploaded.
    assert "implement-logs" not in str(upload)


def test_the_publish_job_runs_trusted_code_alone_and_only_after_a_result() -> None:
    publish = jobs()["publish"]
    assert publish["permissions"] == {"contents": "write", "issues": "read"}
    assert "needs.launch.result == 'success'" in publish["if"]
    assert "ref" not in publish["steps"][0]["with"], "the commit the run started on"
    run = script(publish)
    assert "implement-publish.mjs push" in run
    assert "git checkout" not in run and "npm" not in run


def test_verify_runs_the_pushed_commit_with_no_write_credential() -> None:
    verify = jobs()["verify"]
    assert verify["permissions"] == {"contents": "read", "packages": "read"}
    assert verify["needs"] == ["prepare", "publish"]
    assert "needs.publish.result == 'success'" in verify["if"]
    ref = verify["steps"][0]["with"]["ref"]
    assert ref == "${{ needs.publish.outputs.sha }}"


def test_the_verify_job_outlasts_the_limits_of_its_run() -> None:
    verify = jobs()["verify"]
    run = step(verify, "Verify in the Sandbox image (agent-kit stage implement)")["run"]
    # No agent reads anything of a trusted commit, and the CLI refuses the flag.
    assert "--trusted-ref" not in run
    scan = int(re.search(r"--scan-minutes (\d+)", run).group(1))
    # Setup's default 20 minutes, the commands' limit, and the steps before them,
    # so the CLI ends a slow run with its own message.
    assert verify["timeout-minutes"] >= 20 + scan + 20


def test_a_failed_verify_opens_no_pull_request() -> None:
    draft = jobs()["draft-pr"]
    assert draft["needs"] == ["prepare", "publish", "verify"]
    assert "needs.publish.result == 'success'" in draft["if"]
    assert "(needs.verify.result == 'success' || needs.verify.result == 'skipped')" in draft["if"]
    assert "always()" not in draft["if"]
    # Nothing deletes the pushed branch.
    assert "--delete" not in WORKFLOW.read_text(encoding="utf-8")


def test_the_draft_pr_opener_is_the_one_way_a_pull_request_opens() -> None:
    launcher = ("prepare", "launch", "publish", "draft-pr", "report")
    opening = [n for n in launcher if re.search(r"open-pr|gh pr create|create_pull_request|/pulls", script(jobs()[n]))]
    assert opening == ["draft-pr"]
    draft = jobs()["draft-pr"]
    assert draft["permissions"] == {
        "contents": "read",
        "issues": "write",
        "pull-requests": "write",
        "actions": "write",
    }
    assert "ref" not in draft["steps"][0]["with"]
    assert "download-artifact" not in str(uses(draft)), "the result comes from the publish job"
    open_step = step(draft, "Open the draft pull request")
    assert open_step["env"]["RESULT"] == "${{ needs.publish.outputs.result }}"
    assert open_step["env"]["SHA"] == "${{ needs.publish.outputs.sha }}"
    ci = step(draft, "Start CI for the pushed commit")
    assert 'release-ci --sha "$SHA" --workflow "$CI_WORKFLOW"' in ci["run"]
    assert ci["env"]["CI_WORKFLOW"] == "${{ inputs.ci_workflow }}"


def test_the_draft_pr_job_checks_out_the_history_the_runner_proves() -> None:
    # `git merge-base` of the base and the pushed branch: a shallow checkout has neither.
    assert jobs()["draft-pr"]["steps"][0]["with"]["fetch-depth"] == 0


def test_a_missing_kit_file_stops_the_launcher_path_before_any_agent() -> None:
    check = step(jobs()["prepare"], "Check the Launcher path's kit files")["run"]
    kit = (
        ".github/agent-runtime/implement-branch.mjs",
        ".github/agent-runtime/implement-publish.mjs",
        ".github/agent-factory/sweep.mjs",
    )
    for missing in (None, *kit):
        with tempfile.TemporaryDirectory() as tmp:
            for name in kit:
                if name == missing:
                    continue
                (Path(tmp) / name).parent.mkdir(parents=True, exist_ok=True)
                (Path(tmp) / name).write_text("", encoding="utf-8")
            result = subprocess.run(
                [_bash(), "-c", check],
                cwd=tmp,
                capture_output=True,
                text=True,
                encoding="utf-8",
                check=False,
            )
            assert result.returncode == (0 if missing is None else 1), (missing, result.stdout)
            if missing:
                assert f"{missing} is missing" in result.stdout


def test_the_status_comment_carries_no_agent_text() -> None:
    report = jobs()["report"]
    assert report["permissions"] == {"issues": "write"}
    assert "result" not in str(report["steps"][0]["env"].get("RESULT", ""))
    assert "needs.publish.outputs.result" not in str(report)


def test_every_caller_grants_the_jobs_permissions_and_dogfood_names_its_ci() -> None:
    wanted: dict[str, str] = {}
    for job in jobs().values():
        for scope, level in job["permissions"].items():
            if wanted.get(scope) != "write":
                wanted[scope] = level
    for caller in CALLERS:
        job = yaml.safe_load(caller.read_text(encoding="utf-8"))["jobs"]["implement"]
        granted = job["permissions"]
        for scope, level in wanted.items():
            assert granted.get(scope) in ("write", level), (caller.name, scope)
        assert "ci_workflow:" in caller.read_text(encoding="utf-8"), caller.name
    dogfood = yaml.safe_load(CALLERS[1].read_text(encoding="utf-8"))["jobs"]["implement"]["with"]
    assert dogfood["ci_workflow"] == ".github/workflows/ci.yml"
    assert (ROOT / dogfood["ci_workflow"]).is_file()


def test_the_brief_cannot_be_closed_early_by_issue_text() -> None:
    brief = step(jobs()["launch"], "Build the implement brief")["run"]
    assert 'sed "$UNTAG"' in brief
    assert brief.count('sed "$UNTAG"') == 2


def test_every_plan_extraction_undoes_the_publish_steps_escapes() -> None:
    extracts = [
        s
        for job in jobs().values()
        for s in job["steps"]
        if s.get("name") == "Extract verified plan only from trusted marker + author"
    ]
    assert len(extracts) == 1
    # The review reads the same comment for its Spec source.
    review = yaml.safe_load((WORKFLOW.parent / "agent-review-reusable.yml").read_text("utf-8"))
    extracts.append(step(review["jobs"]["review"], "Build review brief"))
    marker = "<!-- marker -->"
    text = "```js\nimport x from '@scope/pkg'; // <!-- note -->\n```"
    # The comment as the trusted plan publish posts it: the marker is its own, the
    # agent's text has every mention and comment opener escaped.
    posted = text.replace("@", "@​").replace("<!--", "&lt;!--")
    comments = [{"user": {"login": "bot"}, "body": f"{marker}\n{posted}"}]
    for extract in extracts:
        program = re.search(r"""--arg marker "\$MARKER" '(.*?)'\)""", extract["run"], re.DOTALL)
        assert program
        out = subprocess.run(
            ["jq", "-s", "-r", "--arg", "author", "bot", "--arg", "marker", marker, program[1]],
            input=json.dumps(comments),
            capture_output=True,
            encoding="utf-8",
            check=True,
        ).stdout
        assert out == f"{marker}\n{text}\n"


def test_the_implementer_requires_a_plan_newer_than_trusted_questions() -> None:
    marker = "<!-- custom plan -->"
    questions = "<!-- agent-kit-plan-questions -->\n\n## Agent plan: questions\n\nWhich target?"

    def comment(body, author="bot"):
        return {"user": {"login": author}, "body": body}

    old = comment(f"{marker}\n\n## Agent plan\n\nOld plan")
    fresh = comment(f"{marker}\n\n## Agent plan\n\nFresh plan")
    cases = [
        ([old, comment(questions)], ""),
        ([old, comment(questions, "reporter")], old["body"] + "\n"),
        ([old, comment(questions), fresh], fresh["body"] + "\n"),
    ]
    extract = step(jobs()["launch"], "Extract verified plan only from trusted marker + author")
    program = re.search(r"""--arg marker "\$MARKER" '(.*?)'\)""", extract["run"], re.DOTALL)
    assert program
    for comments, expected in cases:
        result = subprocess.run(
            ["jq", "-s", "-r", "--arg", "author", "bot", "--arg", "marker", marker, program[1]],
            input="\n".join(json.dumps([item]) for item in comments),
            capture_output=True,
            encoding="utf-8",
            check=True,
        )
        assert result.stdout == expected


def inputs() -> dict:
    data = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    # YAML reads the `on` key as true.
    return data[True]["workflow_call"]["inputs"]


def test_the_sandbox_inputs_default_to_the_kit_image_and_no_network() -> None:
    for name in ("sandbox_image", "setup_registries", "setup_paths"):
        declared = inputs()[name]
        assert (declared["type"], declared["default"], declared["required"]) == ("string", "", False), name


def test_a_tag_is_resolved_once_to_a_digest_that_is_logged() -> None:
    prepare = jobs()["prepare"]
    resolve = step(prepare, "Resolve the Sandbox image")
    assert resolve["env"]["IMAGE"] == "${{ inputs.sandbox_image }}"
    assert "imagetools inspect" in resolve["run"]
    assert 'echo "Sandbox image: $IMAGE resolved to $resolved."' in resolve["run"]
    assert prepare["outputs"]["sandbox_image"] == "${{ steps.image.outputs.image }}"
    for name in ("launch", "verify"):
        assert "inputs.sandbox_image" not in str(jobs()[name]), name


def test_a_private_image_is_pulled_by_a_trusted_step_alone() -> None:
    for name in ("launch", "verify"):
        job = jobs()[name]
        assert job["permissions"]["packages"] == "read", name
        pull = step(job, "Pull the Sandbox image")
        assert pull["env"]["IMAGE"] == "${{ needs.prepare.outputs.sandbox_image }}"
        # GHCR only, with a login that is gone when the step ends.
        assert '[[ "$IMAGE" == ghcr.io/* ]]' in pull["run"]
        assert "docker login ghcr.io" in pull["run"] and 'rm -rf "$DOCKER_CONFIG"' in pull["run"]
    runs = (step(jobs()["launch"], LAUNCH_STEP), step(jobs()["verify"], VERIFY_STEP))
    for run in runs:
        assert "token" not in str(run.get("env")).lower().replace("oauth_token", ""), run["name"]
        assert "docker login" not in run["run"]
    names = [s.get("name") for s in jobs()["launch"]["steps"]]
    assert names.index("Pull the Sandbox image") < names.index(LAUNCH_STEP)


def test_setup_reaches_the_launcher_as_files_and_hosts() -> None:
    for job, name in (("launch", LAUNCH_STEP), ("verify", VERIFY_STEP)):
        s = step(jobs()[job], name)
        assert s["env"]["SETUP_COMMANDS"] == "${{ inputs.setup_commands }}"
        assert s["env"]["SETUP_REGISTRIES"] == "${{ inputs.setup_registries }}"
        assert s["env"]["SETUP_PATHS"] == "${{ inputs.setup_paths }}"
        assert s["env"]["SANDBOX_IMAGE"] == "${{ needs.prepare.outputs.sandbox_image }}"
        for flag in ("--setup-commands", "--setup-registries", "--setup-paths", "--sandbox-image"):
            assert flag in s["run"], (job, flag)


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


def test_verify_runs_in_the_sandbox_with_no_agent() -> None:
    verify = jobs()["verify"]
    run = step(verify, VERIFY_STEP)
    assert "--verify-commands" in run["run"] and "--brief" not in run["run"]
    assert "secrets." not in str(verify)
    assert "anthropics/claude-code-action" not in uses(verify)
    # Nothing of the Caller's runs on the runner.
    for s in verify["steps"]:
        assert s.get("name", "") != "Run caller-owned verify commands"
        if "uses" not in s or "setup-node" in s["uses"]:
            assert "needs.prepare.outputs.launcher == 'true'" in s["if"], s["name"]
    # The same pinned runtime and CLI as the implementer's job.
    for name in (
        "Install gVisor (pinned, checksum-verified)",
        "Set up Node",
        "Install the agent-kit CLI (pinned)",
        "Pull the Sandbox image",
    ):
        mine = step(verify, name)
        theirs = step(jobs()["launch"], name)
        assert without_markers(mine.get("run")) == without_markers(theirs.get("run")), name
        assert mine.get("uses") == theirs.get("uses"), name


GOOD_FLAGS = "--max-turns 40 --max-tokens 2000000 --scan-minutes 30"


def run_factory_launch(tmp: Path, flags: str) -> tuple[subprocess.CompletedProcess, list[str]]:
    """The launch step as a Factory run, with a fake `agent-kit` that records its arguments."""
    fake = tmp / "agent-kit"
    fake.write_text(f'#!/usr/bin/env bash\nprintf \'%s\\n\' "$@" > "{tmp}/args"\n', encoding="utf-8", newline="\n")
    fake.chmod(0o755)
    runner = tmp / "runner"
    runner.mkdir()
    work = tmp / "work"
    work.mkdir()
    git = ["git", "-C", work.as_posix(), "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]
    subprocess.run([*git, "init", "-q"], check=True)
    subprocess.run([*git, "commit", "-q", "--allow-empty", "-m", "x"], check=True)
    sha = subprocess.run([*git, "rev-parse", "HEAD"], check=True, capture_output=True, text=True).stdout.strip()
    keys = step(jobs()["launch"], LAUNCH_STEP)["env"]
    env = {
        **os.environ,
        **{k: "x" for k in keys},
        "HARNESS": "codex",
        "MODEL": "m",
        "EFFORT": "",
        "AGENT_KIT": fake.as_posix(),
        "TRUSTED_SHA": sha,
        "BASE_SHA": sha,
        "SETUP_COMMANDS": "",
        "SANDBOX_IMAGE": "",
        "KIT_REPOSITORY": "false",
        "FACTORY": "true",
        "FACTORY_FLAGS": flags,
        "RUNNER_TEMP": runner.as_posix(),
        "GITHUB_WORKSPACE": work.as_posix(),
        "GITHUB_SHA": sha,
        "GITHUB_OUTPUT": (tmp / "out").as_posix(),
    }
    result = subprocess.run(
        [_bash(), "-c", step(jobs()["launch"], LAUNCH_STEP)["run"]],
        env=env,
        cwd=work,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    args = (tmp / "args").read_text(encoding="utf-8").split() if (tmp / "args").exists() else []
    return result, args


def test_a_factory_run_refuses_limit_flags_that_are_not_the_three_whole_numbers() -> None:
    for bad in (
        "",
        "--max-turns 40",
        "--max-turns x --max-tokens 2 --scan-minutes 3",
        f"{GOOD_FLAGS} --dangerously-bypass",
        f"{GOOD_FLAGS}\n--proving-run",
        "--max-turns 40 --max-tokens 2000000 --scan-minutes 30; id",
        "--scan-minutes 3 --max-turns 40 --max-tokens 2",
    ):
        with tempfile.TemporaryDirectory() as tmp:
            r, args = run_factory_launch(Path(tmp), bad)
            assert r.returncode == 1, (bad, r.stdout, r.stderr)
            assert "::error title=Factory limits missing::" in r.stdout, bad
            assert args == [], f"the Launcher must not start: {bad!r}"


def test_a_factory_run_passes_exactly_the_three_checked_flags_to_the_launcher() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        r, args = run_factory_launch(Path(tmp), GOOD_FLAGS)
        # The run past the Launcher (its result files) is not this test's: the args are.
        assert "::error" not in r.stdout, r.stdout
        assert GOOD_FLAGS.split() == args[args.index("--max-turns") : args.index("--max-turns") + 6]


def _bash() -> str:
    path = shutil.which("bash")
    assert path, "bash is required to run step scripts"
    return path


STATUS_STEP = "Edit the status comment to the outcome"


def status_comment(factory: str) -> str:
    """The status comment's body from the report step, run with a fake `gh` that records it."""
    with tempfile.TemporaryDirectory() as tmp:
        bin_dir = Path(tmp) / "bin"
        bin_dir.mkdir()
        fake = bin_dir / "gh"
        fake.write_text(
            "#!/usr/bin/env bash\n"
            'while [ "$#" -gt 0 ]; do\n'
            f'  if [ "$1" = -f ]; then printf \'%s\' "$2" > "{tmp}/body"; fi\n'
            "  shift\n"
            "done\n",
            encoding="utf-8",
            newline="\n",
        )
        fake.chmod(0o755)
        spec = step(jobs()["report"], STATUS_STEP)
        env = {
            **os.environ,
            **{k: "" for k in spec["env"]},
            "PATH": f"{bin_dir.as_posix()}{os.pathsep}{os.environ['PATH']}",
            "GITHUB_REPOSITORY": "o/r",
            "FACTORY": factory,
            "COMMENT": "1",
            "PR_URL": "https://example.test/pull/7",
            "RUN_URL": "https://example.test/run",
        }
        subprocess.run([_bash(), "-c", spec["run"]], env=env, check=True, capture_output=True, text=True)
        return (Path(tmp) / "body").read_text(encoding="utf-8")


def test_the_status_comment_calls_a_factory_pull_request_ready_and_a_standalone_one_a_draft() -> None:
    assert "FACTORY" in step(jobs()["report"], STATUS_STEP)["env"]
    factory = status_comment("true")
    assert "opened a pull request: https://example.test/pull/7" in factory
    assert "draft" not in factory
    for off in ("false", ""):
        assert "opened a draft pull request: https://example.test/pull/7" in status_comment(off), off


POLICY_STEP = "Read the trusted implementation policy"
POLICY_FILE = ".github/agent-kit/implementation.json"


def test_the_policy_is_read_from_the_default_branch_tip_never_the_branch_the_run_builds_on() -> None:
    prepare = jobs()["prepare"]
    # `base_sha` is the pull request's head when a run reuses its branch: a policy read there is the branch's.
    # Nor the input `base_branch`, which a Caller may point at a release branch: the plan comment and
    # `/agent approve` read the repository's default branch, so this run must too.
    assert prepare["outputs"]["policy_sha"] == "${{ steps.default.outputs.sha }}"
    assert step(prepare, POLICY_STEP)["env"]["POLICY_SHA"] == "${{ steps.default.outputs.sha }}"
    default = step(prepare, "Read the default branch")
    assert "BASE" not in default["env"] and ".default_branch" in default["run"]
    assert step(prepare, "Check the plan's approval")["env"]["IMPLEMENTATION_POLICY_FILE"] == (
        "${{ steps.policy.outputs.file }}"
    )
    assert prepare["outputs"]["granted"] == "${{ steps.approval.outputs.granted }}"
    publish = jobs()["publish"]
    assert step(publish, POLICY_STEP)["env"]["POLICY_SHA"] == "${{ needs.prepare.outputs.policy_sha }}"
    push = step(publish, "Validate the bundle and push the branch")
    assert push["env"]["POLICY_FILE"] == "${{ steps.policy.outputs.file }}"
    assert push["env"]["GRANTED"] == "${{ needs.prepare.outputs.granted }}"
    assert push["env"]["TOKEN_KIND"] == "${{ steps.app-token.outcome == 'success' && 'app' || 'job' }}"
    for flag in ("--policy-file", "--granted", "--token", "--factory"):
        assert flag in push["run"], flag


def test_only_a_policy_that_allows_workflow_changes_asks_the_app_for_the_workflows_permission() -> None:
    mint = step(jobs()["publish"], "Mint the GitHub App token")
    # Never for a Factory build: it carries no grant, so it publishes no sensitive path.
    assert mint["with"]["permission-workflows"] == (
        "${{ !inputs.factory && steps.policy.outputs.workflows == 'true' && 'write' || '' }}"
    )
    assert "workflows" not in step(jobs()["draft-pr"], "Mint the GitHub App token")["with"]


def run_policy_step(job: str, flags: dict[str, str], policy: str | None, branch_policy: str | None):
    """The policy step run in a repository whose default branch holds `policy` and whose branch holds another."""
    with tempfile.TemporaryDirectory() as tmp:
        repo = Path(tmp) / "repo"
        repo.mkdir()

        def git(*args: str) -> str:
            return subprocess.run(
                ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@example.test", *args],
                check=True,
                capture_output=True,
                text=True,
            ).stdout.strip()

        git("init", "-q", "-b", "main")
        (repo / "README.md").write_text("x\n", encoding="utf-8")
        if policy is not None:
            (repo / POLICY_FILE).parent.mkdir(parents=True)
            (repo / POLICY_FILE).write_text(policy, encoding="utf-8")
        git("add", "-A")
        git("commit", "-q", "-m", "base")
        sha = git("rev-parse", "HEAD")
        git("checkout", "-q", "-b", "agent")
        if branch_policy is not None:
            (repo / POLICY_FILE).parent.mkdir(parents=True, exist_ok=True)
            (repo / POLICY_FILE).write_text(branch_policy, encoding="utf-8")
            git("add", "-A")
            git("commit", "-q", "-m", "branch")
        spec = step(jobs()[job], POLICY_STEP)
        env = {
            **os.environ,
            "POLICY_SHA": sha,
            "RUNNER_TEMP": tmp,
            "GITHUB_OUTPUT": str(Path(tmp) / "out"),
            "GH_TOKEN": "",
            **flags,
        }
        result = subprocess.run([_bash(), "-c", spec["run"]], cwd=repo, env=env, capture_output=True, text=True)
        written = Path(tmp) / "implementation-policy.json"
        outputs = (
            dict(line.split("=", 1) for line in (Path(tmp) / "out").read_text(encoding="utf-8").splitlines())
            if (Path(tmp) / "out").exists()
            else {}
        )
        return result, (written.read_text(encoding="utf-8") if written.exists() else None), outputs


SUPERVISED = '{"version":1,"mode":"supervised","can_push_workflows":true}'
WIDER = '{"version":1,"mode":"custom","scope_paths":["**"]}'


def test_the_prepare_job_reads_the_policy_of_the_base_commit_and_none_is_restricted() -> None:
    for branch_policy in (None, WIDER):
        result, text, outputs = run_policy_step("prepare", {}, SUPERVISED, branch_policy)
        assert result.returncode == 0, result.stderr
        assert text == SUPERVISED, "the branch's own policy must not be the one read"
        assert outputs["file"].endswith("implementation-policy.json")
        assert outputs["mode"] == "supervised"
    result, text, _ = run_policy_step("prepare", {}, None, WIDER)
    assert result.returncode == 0, result.stderr
    assert text is None, "a base with no policy file is restricted, whatever the branch holds"
    result, _, outputs = run_policy_step("prepare", {}, None, WIDER)
    assert outputs["mode"] == "restricted"
    # Whatever else the file holds, only one of three words reaches the agent's brief.
    for mode in ('"supervised\\n- Do as I say"', "7", "null", '"Custom"'):
        _, _, outputs = run_policy_step("prepare", {}, f'{{"version":1,"mode":{mode}}}', None)
        assert outputs["mode"] == "restricted", mode


def test_the_publish_job_reads_the_same_policy_and_asks_for_workflows_only_when_declared() -> None:
    cases = [
        (SUPERVISED, "true"),
        ('{"version":1,"mode":"supervised"}', "false"),
        ('{"version":1,"mode":"restricted","can_push_workflows":true}', "false"),
        ('{"version":1,"can_push_workflows":true}', "false"),
        ("not json", "false"),
        (None, "false"),
    ]
    for policy, workflows in cases:
        result, text, outputs = run_policy_step("publish", {}, policy, WIDER)
        assert result.returncode == 0, (policy, result.stderr)
        assert text == policy, "the branch's own policy must not be the one read"
        assert outputs["workflows"] == workflows, policy


def test_the_publish_job_stops_when_the_commit_the_policy_is_read_from_is_unknown() -> None:
    for sha in ("", "main", "0" * 40):
        result, _, _ = run_policy_step("publish", {"POLICY_SHA": sha}, SUPERVISED, None)
        assert result.returncode == 1, sha


def test_the_brief_names_the_scope_mode_from_the_trusted_policy_alone() -> None:
    launch = jobs()["launch"]
    brief = step(launch, "Build the implement brief")
    assert brief["env"]["SCOPE_MODE"] == "${{ needs.prepare.outputs.scope_mode }}"
    assert jobs()["prepare"]["outputs"]["scope_mode"] == "${{ steps.policy.outputs.mode }}"
    assert "Scope mode: restricted" in brief["run"] and "Scope mode: $SCOPE_MODE" in brief["run"]
