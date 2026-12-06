"""Contract test: the skill tree's layout in this repository (ADR 0049).

- Each Portable skill's source is a real folder in `skills/<name>/`.
- Every entry in `.agents/skills/` is either a symlink `../../skills/<name>`
  to the Portable skill of the same name, or a real folder holding a
  Maintainer skill whose `SKILL.md` declares `metadata.internal: true`. No
  name is both, and every Portable skill has its link.
- `.claude/skills` is one symlink to `../.agents/skills`, for Claude Code; the
  other harnesses read `.agents/skills/` itself, which `.agents/skills.json`
  names.
- No workflow of this repository reads a skill through a symlink: `git
  cat-file blob` returns a link's target path, not the file, and the
  workflows' restore-from-base step skips any path through a link. The
  reusable workflows keep their `.claude/skills/...` defaults for Consumers,
  where those are real folders; this repository's Callers pass `skills/...`.
- `npx skills` lists exactly the Portable skills: no Maintainer skill, and no
  skill twice through the `.agents/skills/` links.

The layout is read from the git index, not the working tree, so a checkout
with `core.symlinks=false` (links written as small text files) checks the
same as one with real links.
"""

import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
LINK_MODE = "120000"
# Pinned like every other tool: a newer CLI may discover skills differently.
SKILLS_CLI = "skills@1.10.1"
SKILL_INPUTS = {
    "agent-review-reusable.yml": "skill_path",
    "security-audit-reusable.yml": "skill_dir",
    "agent-review-response-reusable.yml": "skill_path",
}


def index_entries(*paths: str) -> dict[str, str]:
    """Tracked path -> git mode, for every file under `paths` in the index."""
    out = subprocess.run(
        ["git", "-C", str(ROOT), "ls-files", "-s", "-z", "--", *paths],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    entries = {}
    for record in filter(None, out.split("\0")):
        meta, path = record.split("\t", 1)
        entries[path] = meta.split()[0]
    return entries


def link_target(path: str) -> str:
    return subprocess.run(
        ["git", "-C", str(ROOT), "cat-file", "blob", f":{path}"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout


def frontmatter(text: str) -> dict:
    lines = text.lstrip("﻿").splitlines()
    ends = [n for n, line in enumerate(lines) if line.rstrip() == "---"]
    if len(ends) < 2 or ends[0] != 0:
        return {}
    data = yaml.safe_load("\n".join(lines[1 : ends[1]]))
    return data if isinstance(data, dict) else {}


def is_internal(skill_md_text: str) -> bool:
    metadata = frontmatter(skill_md_text).get("metadata")
    return isinstance(metadata, dict) and metadata.get("internal") is True


def portable_skills() -> set[str]:
    tracked = index_entries("skills")
    return {path.split("/")[1] for path in tracked if path.count("/") >= 2}


def agents_skills() -> tuple[dict[str, str], dict[str, set[str]]]:
    """(name -> link target) for links, and (name -> files) for real folders, in `.agents/skills/`."""
    links: dict[str, str] = {}
    folders: dict[str, set[str]] = {}
    for path, mode in index_entries(".agents/skills").items():
        rest = path.removeprefix(".agents/skills/")
        name, _, inner = rest.partition("/")
        if mode == LINK_MODE and not inner:
            links[name] = link_target(path)
        else:
            assert inner, f"{path}: .agents/skills/ holds only skill folders and links, not files"
            folders.setdefault(name, set()).add(inner)
    return links, folders


def test_portable_skills_are_real_folders_in_skills() -> None:
    tracked = index_entries("skills")
    assert tracked, "skills/ holds no Portable skill"
    for path, mode in tracked.items():
        assert mode != LINK_MODE, f"{path} is a symlink; a Portable skill's source is real files"
        assert path.count("/") >= 2, f"{path}: skills/ holds only skill folders"
    for name in portable_skills():
        assert f"skills/{name}/SKILL.md" in tracked, f"skills/{name}/ has no SKILL.md"
        text = (ROOT / "skills" / name / "SKILL.md").read_text(encoding="utf-8")
        assert not is_internal(text), f"skills/{name}/SKILL.md declares metadata.internal: a Portable skill ships"


def test_every_agents_skills_entry_is_a_portable_link_or_a_maintainer_skill() -> None:
    portable = portable_skills()
    links, folders = agents_skills()
    for name, target in links.items():
        assert target == f"../../skills/{name}", (
            f".agents/skills/{name} links to {target!r}; a link must be ../../skills/{name}"
        )
        assert name in portable, f".agents/skills/{name} links to a skill that is not in skills/"
    for name, files in folders.items():
        assert name not in portable, f"{name} is both a Portable skill in skills/ and a real folder in .agents/skills/"
        assert "SKILL.md" in files, f".agents/skills/{name}/ has no SKILL.md"
        text = (ROOT / ".agents" / "skills" / name / "SKILL.md").read_text(encoding="utf-8")
        assert is_internal(text), (
            f".agents/skills/{name}/SKILL.md must declare metadata.internal: true: "
            "a Maintainer skill is never offered by a Skill installer"
        )
    missing = sorted(portable - set(links))
    assert not missing, f"Portable skills with no .agents/skills/ link: {missing}"


def test_claude_skills_is_one_link_to_agents_skills() -> None:
    tracked = index_entries(".claude/skills")
    assert tracked == {".claude/skills": LINK_MODE}, (
        f".claude/skills must be a single symlink, and nothing tracked under it: {sorted(tracked)}"
    )
    assert link_target(".claude/skills") == "../.agents/skills"


def test_skills_json_points_at_agents_skills() -> None:
    data = json.loads((ROOT / ".agents" / "skills.json").read_text(encoding="utf-8"))
    assert [e.get("path") for e in data.get("entries", [])] == [".agents/skills"]


def callers() -> list[Path]:
    return sorted(p for p in WORKFLOWS.glob("*.yml") if not p.name.endswith("-reusable.yml"))


def test_no_workflow_of_this_repository_reads_a_skill_through_a_link() -> None:
    for path in callers():
        text = path.read_text(encoding="utf-8")
        assert ".claude/skills/" not in text and ".agents/skills/" not in text, (
            f"{path.name} names a skill through a symlink; name its source in skills/"
        )
    # A reusable workflow reads a skill from git objects only through a Caller's input.
    for path in WORKFLOWS.glob("*-reusable.yml"):
        for line in path.read_text(encoding="utf-8").splitlines():
            if "cat-file" in line:
                assert ".claude/skills/" not in line, f"{path.name} reads a fixed .claude/skills/ path: {line.strip()}"


def test_callers_of_skill_reading_workflows_pass_the_skills_source() -> None:
    uses = re.compile(r"^    uses: \./\.github/workflows/([\w.-]+)$")
    found = 0
    for path in callers():
        jobs = yaml.safe_load(path.read_text(encoding="utf-8")).get("jobs", {})
        for job_id, job in jobs.items():
            match = uses.match(f"    uses: {job.get('uses', '')}")
            if not match or match.group(1) not in SKILL_INPUTS:
                continue
            found += 1
            key = SKILL_INPUTS[match.group(1)]
            value = (job.get("with") or {}).get(key, "")
            assert str(value).startswith("skills/"), (
                f"{path.name} job {job_id}: pass {key}: skills/... (the default .claude/skills/ is a symlink here)"
            )
    assert found, "no Caller of a skill-reading reusable workflow found"


def skills_cli_names(source: Path) -> list[str]:
    npx = shutil.which("npx")
    if npx is None:
        pytest.skip("npx is not installed")
    env = {**os.environ, "CI": "1", "DISABLE_TELEMETRY": "1", "DO_NOT_TRACK": "1", "NO_COLOR": "1"}
    res = subprocess.run(
        [npx, "--yes", SKILLS_CLI, "add", str(source), "--list"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        timeout=300,
        cwd=source,
    )
    out = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", res.stdout + res.stderr)
    assert res.returncode == 0, out
    found = re.search(r"Found (\d+) skills?", out)
    assert found, f"no 'Found N skills' in the {SKILLS_CLI} listing:\n{out}"
    # Each skill is a line `│    <name>`, its description indented further.
    names = re.findall(r"^│ {4}([A-Za-z0-9._-]+)\s*$", out, re.MULTILINE)
    assert len(names) == int(found.group(1)), f"listed {names}, but the CLI says {found.group(0)}:\n{out}"
    return names


def test_npx_skills_lists_exactly_the_portable_skills() -> None:
    names = skills_cli_names(ROOT)
    assert len(names) == len(set(names)), f"npx skills lists a skill twice: {sorted(names)}"
    assert sorted(names) == sorted(portable_skills()), (
        f"npx skills lists {sorted(names)}, but skills/ holds {sorted(portable_skills())}"
    )


def test_review_and_audit_restore_only_linked_skill_sources() -> None:
    """The review and audit restore each skills/<name> a base .agents/skills link points at.

    Never the root skills/ whole: in a Consumer that is their own folder.
    """
    for name in ("agent-review-reusable.yml", "security-audit-reusable.yml"):
        text = (WORKFLOWS / name).read_text(encoding="utf-8")
        assert not re.search(r"^\s*skills \\$", text, re.M), f"{name} restores the whole root skills/"
        assert 'git ls-tree --full-tree -z "$RUNTIME_SHA" -- .agents/skills/' in text, name
        assert 'restore_from_base "${target#../../}"' in text, name


def test_npx_skills_hides_a_maintainer_skill(tmp_path: Path) -> None:
    # The same layout in miniature, with a Maintainer skill: the CLI must offer
    # the Portable skill once and never the one marked internal.
    (tmp_path / "skills" / "alpha").mkdir(parents=True)
    (tmp_path / "skills" / "alpha" / "SKILL.md").write_text(
        "---\nname: alpha\ndescription: A Portable skill.\n---\n\nbody\n", encoding="utf-8"
    )
    maint = tmp_path / ".agents" / "skills" / "maint"
    maint.mkdir(parents=True)
    (maint / "SKILL.md").write_text(
        "---\nname: maint\ndescription: A Maintainer skill.\nmetadata:\n  internal: true\n---\n\nbody\n",
        encoding="utf-8",
    )
    try:
        (tmp_path / ".agents" / "skills" / "alpha").symlink_to("../../skills/alpha", target_is_directory=True)
    except OSError:
        pytest.skip("this system cannot create symlinks")
    assert skills_cli_names(tmp_path) == ["alpha"]


if __name__ == "__main__":
    test_portable_skills_are_real_folders_in_skills()
    test_every_agents_skills_entry_is_a_portable_link_or_a_maintainer_skill()
    test_claude_skills_is_one_link_to_agents_skills()
    test_skills_json_points_at_agents_skills()
    test_no_workflow_of_this_repository_reads_a_skill_through_a_link()
    test_callers_of_skill_reading_workflows_pass_the_skills_source()
    test_npx_skills_lists_exactly_the_portable_skills()
    test_review_and_audit_restore_only_linked_skill_sources()
    with tempfile.TemporaryDirectory() as tmp:
        try:
            test_npx_skills_hides_a_maintainer_skill(Path(tmp))
        except pytest.skip.Exception as skipped:
            print(f"skipped the Maintainer-skill probe: {skipped}")
    print("skills layout contract: ok")
