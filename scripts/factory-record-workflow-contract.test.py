"""Contract for the Factory's record job in the five Stage Callers (#517):

- each Caller has a separate `record` job, `if: always()`, that shares no job with
  the agent: it calls no reusable, checks no code out, uploads no artifact, holds
  `statuses: read` and nothing else, and runs after the Stage and its Stage check;
- the job reads only data: the Launcher's `stage_code` and `stage_usage`, the head
  the trusted `target` job found, the Caller's inputs and the job's own token, and
  no value an author of a pull request can shape;
- the Sink secret `AGENT_KIT_RECORDS_TOKEN` is read by that job alone, and by its
  last step alone (the step before it runs the package manager);
- with no secret the job says in its summary that no record was kept, and never
  fails the run;
- no transcript reaches an artifact or a log, and the security Stage's transcript
  never goes to a raw-folder Sink, from the record job or from the record code.

Seam: each Caller parsed as YAML (the dogfood copy and the example Consumers copy),
and the record code's source.
"""

import json
import re
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from resolver_markers import without_markers  # noqa: E402 - needs the sys.path entry above

WORKFLOWS = ROOT / ".github" / "workflows"
EXAMPLES = ROOT / "examples" / "factory"
RECORDS = ROOT / "cli" / "src" / "factory" / "records"
SECRET = "AGENT_KIT_RECORDS_TOKEN"
PIN = f"@mnaimfaizy/agent-kit@{json.loads((ROOT / 'cli' / 'package.json').read_text(encoding='utf-8'))['version']}"
STAGES = ["plan", "build", "review", "qa", "security"]
LAUNCH_JOB = {"plan": "plan", "build": "build", "review": "review", "security": "security", "qa": None}
CALLERS = [(stage, base / f"factory-{stage}.yml") for stage in STAGES for base in (WORKFLOWS, EXAMPLES)]

# The only expressions the record job may hold: nothing a pull request's author can shape.
ALLOWED = [
    r"^github\.token$",
    r"^github\.sha$",
    r"^inputs\.(issue|attempt)$",
    r"^vars\.(AGENT_KIT_FACTORY_ENABLED|AGENT_KIT_RECORDS_SINK)$",
    rf"^secrets\.{SECRET}$",
    r"^needs\.[a-z]+\.outputs\.(stage_code|stage_usage|head_sha)$",
    r"^always\(\) && vars\.AGENT_KIT_FACTORY_ENABLED == 'true'$",
]


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def triggers(doc: dict) -> dict:
    return doc.get("on", doc.get(True))


def record_job(path: Path) -> dict:
    return load(path)["jobs"]["record"]


def expressions(value) -> list[str]:
    text = json.dumps(value)
    return [e.strip() for e in re.findall(r"\$\{\{(.*?)\}\}", text)]


def code_of(source: Path) -> str:
    """A module's lines without its comments, which may name what the code never does."""
    lines = source.read_text(encoding="utf-8").splitlines()
    return "\n".join(line for line in lines if not line.lstrip().startswith("//"))


def names(path: Path) -> str:
    return f"{path.parent.name}/{path.name}"


def test_every_caller_has_a_separate_record_job_that_always_runs() -> None:
    for stage, path in CALLERS:
        doc = load(path)
        job = doc["jobs"]["record"]
        assert "always()" in job["if"], names(path)
        assert "vars.AGENT_KIT_FACTORY_ENABLED == 'true'" in job["if"], names(path)
        assert "uses" not in job, f"{names(path)}: the record job shares no job with the agent"
        needs = job["needs"]
        launch = LAUNCH_JOB[stage]
        if launch:
            assert launch in needs, names(path)
        if stage in ("review", "qa", "security"):
            assert "check" in needs, f"{names(path)}: the record waits for the Stage check"
        for other, body in doc["jobs"].items():
            if other == "record":
                continue
            assert "record" not in (body.get("needs") or []), names(path)


def test_the_record_job_runs_no_pull_request_code_and_holds_one_read() -> None:
    for _, path in CALLERS:
        job = record_job(path)
        assert job["permissions"] == {"statuses": "read"}, names(path)
        for step in job["steps"]:
            uses = step.get("uses", "")
            assert "checkout" not in uses, (names(path), uses)
            assert "download-artifact" not in uses, names(path)
        assert "container" not in job and "services" not in job, names(path)
        doc = load(path)
        assert set(triggers(doc)) == {"workflow_dispatch"}, f"{names(path)}: no pull request trigger"


def test_the_record_job_reads_only_data_nobody_can_shape() -> None:
    for _, path in CALLERS:
        for expression in expressions(record_job(path)):
            assert any(re.match(pattern, expression) for pattern in ALLOWED), (names(path), expression)


def test_the_sink_secret_is_visible_to_the_record_job_and_its_last_step_only() -> None:
    for _, path in CALLERS:
        doc = load(path)
        for name, body in doc["jobs"].items():
            if name != "record":
                assert SECRET not in json.dumps(body), f"{names(path)}: {name} sees the Sink secret"
        assert SECRET not in json.dumps({k: v for k, v in doc.items() if k != "jobs"}), names(path)
        steps = doc["jobs"]["record"]["steps"]
        for step in steps[:-1]:
            assert SECRET not in json.dumps(step), f"{names(path)}: only the last step holds it"
        assert steps[-1]["env"][SECRET] == f"${{{{ secrets.{SECRET} }}}}", names(path)
        assert "run" in steps[-1], names(path)
        # The step before it is the package manager's, at the exact pin the Launcher uses.
        assert "npm install" in steps[0]["run"] and f'"{PIN}"' in steps[0]["run"], names(path)
        assert "--ignore-scripts" in steps[0]["run"], names(path)


def test_the_job_says_when_no_record_was_kept_and_never_fails_the_run() -> None:
    for _, path in CALLERS:
        steps = record_job(path)["steps"]
        assert steps[0].get("continue-on-error") is True, names(path)
        assert "no Run Record was kept" in steps[-1]["run"], names(path)
        assert "$GITHUB_STEP_SUMMARY" in steps[-1]["run"], names(path)
        assert "|| echo" in steps[-1]["run"], f"{names(path)}: a missing command ends in a summary line"
    main = (RECORDS / "main.mjs").read_text(encoding="utf-8")
    assert "no Run Record was kept" in main
    assert "AGENT_KIT_RECORDS_TOKEN" in main


# Every stage whose Caller has a record job, held by hand: STAGES feeds the
# other tests, which do not cover ci-repair and resolve.
RECORD_STAGES = ["build", "ci-repair", "plan", "qa", "resolve", "review", "security"]


def test_the_example_and_the_dogfood_callers_hold_the_same_record_job() -> None:
    for stage in RECORD_STAGES:
        dogfood = record_job(WORKFLOWS / f"factory-{stage}.yml")
        example = record_job(EXAMPLES / f"factory-{stage}.yml")
        assert without_markers(dogfood) == without_markers(example), stage


def test_without_markers_leaves_out_the_marker_lines_alone() -> None:
    region = "record-plan"
    script = (
        f"          set -e\n          # generated:cli-resolver:{region}\n          npm i x\n"
        f"          # /generated:cli-resolver:{region}\n          # ours\n"
    )
    assert without_markers({"run": [script]}) == {"run": ["          set -e\n          npm i x\n          # ours\n"]}
    for kept in (
        f"          # generated:cli-resolver:{region} and more\n",
        f"\t# generated:cli-resolver:{region}\n",
        "          # generated:cli-resolver:Record\n",
        f"          # generated:cli-resolver:{region}  \n",
    ):
        assert without_markers(kept) == kept


def test_no_transcript_reaches_an_artifact_or_a_log() -> None:
    for _, path in CALLERS:
        job = json.dumps(record_job(path)).lower()
        assert "transcript" not in job and "execution_file" not in job, names(path)
    for source in RECORDS.glob("*.mjs"):
        code = code_of(source)
        for needle in ("upload-artifact", "transcript", "execution_file", "readdirSync"):
            assert needle not in code, (source.name, needle)


def test_a_security_transcript_never_goes_to_the_raw_folder_sink() -> None:
    for source in RECORDS.glob("*.mjs"):
        code = code_of(source)
        for needle in ("raw/", "upload-raw", "records.raw", "AGENT_KIT_RAW", "s3"):
            assert needle not in code, (source.name, needle)
    for _, path in CALLERS:
        job = json.dumps(record_job(path))
        for needle in ("raw", "s3", "S3"):
            assert needle not in job.replace("--prefix", ""), (names(path), needle)


def test_the_record_path_is_the_namespaced_gha_path() -> None:
    record = (RECORDS / "record.mjs").read_text(encoding="utf-8")
    assert "`records/${repo.toLowerCase()}/${ENGINE_LOGIN}/gha-${runId}-${runAttempt}.json`" in record
    assert 'ENGINE_LOGIN = "github-actions"' in record
