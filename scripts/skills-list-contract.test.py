"""Contract test: every Portable skill declares its scope, and every skill list follows the skill folders.

Each Portable skill's source, `skills/<name>/SKILL.md`, declares `metadata.agent-kit-scope` in its
frontmatter: `user` for a User-scope skill, `repo` for a Repo-scope skill (see
GLOSSARY.md and ADR 0002).

The skills-list gate takes the folders in `skills/` as the source of truth
(ADR 0049: Maintainer skills live in `.agents/skills/` and are never listed).
Adding or deleting a skill fails it until every list follows, and the
failure names each list that is missing a skill or lists an extra one. It never
rewrites docs. The lists:

- `kit-owned-paths.txt`: one `skills/<name>/ -> .agents/skills/<name>/` line per skill (ADR 0052);
- `docs/adopt.md`: one `` - `.agents/skills/<name>/` `` bullet per skill under
  "Copy Kit-owned paths from the same tag";
- `README.md`: the backticked names in the `` `.agents/skills/` `` row under "What ships";
- `docs/install-skills.md`: the first table with a header cell
  that is exactly `agent-kit-scope` (backticks optional). Each row's first cell
  is `` `<name>` `` or `` [`<name>`](link) ``, and its scope cell is `user` or
  `repo`, equal to the skill's own declaration;
- each skill's `metadata.agent-kit-scope`.

`kit-owned-paths-contract.test.py` also checks the first two lists, against the
manifest's other rules. The overlap is on purpose: this gate is the one place
whose failure names every list that is out of step after a skill is added or
deleted. Change the two together.
"""

import re
import shutil
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
SKILLS = Path("skills")
SCOPES = ("user", "repo")


def skill_names(root: Path) -> list[str]:
    return sorted(d.name for d in (root / SKILLS).iterdir() if d.is_dir())


INVALID_YAML = object()
NO_SKILL_MD = object()
NOT_UTF8 = object()


def frontmatter(skill_md: Path) -> dict:
    """The YAML between the opening `---` line and the next `---` line.

    Raises UnicodeDecodeError if the file is not UTF-8, and yaml.YAMLError if the YAML does not parse.
    """
    lines = skill_md.read_text(encoding="utf-8-sig").splitlines()
    delimiters = [n for n, line in enumerate(lines) if line.rstrip() == "---"]
    if len(delimiters) < 2 or delimiters[0] != 0:
        return {}
    data = yaml.safe_load("\n".join(lines[1 : delimiters[1]]))
    return data if isinstance(data, dict) else {}


def declared_scopes(root: Path, folders: list[str]) -> dict[str, object]:
    """Each skill's declared scope: a value, None when it declares none, NO_SKILL_MD, NOT_UTF8 or INVALID_YAML."""
    scopes: dict[str, object] = {}
    for name in folders:
        skill_md = root / SKILLS / name / "SKILL.md"
        if not skill_md.is_file():
            scopes[name] = NO_SKILL_MD
            continue
        try:
            metadata = frontmatter(skill_md).get("metadata")
        except UnicodeDecodeError:
            scopes[name] = NOT_UTF8
        except yaml.YAMLError:
            scopes[name] = INVALID_YAML
        else:
            scopes[name] = metadata.get("agent-kit-scope") if isinstance(metadata, dict) else None
    return scopes


KIT_OWNED_SKILL = re.compile(r"^skills/([^/ ]+)/ -> \.agents/skills/([^/ ]+)/$")


def kit_owned_skills(root: Path) -> list[str]:
    """The skills kit-owned-paths.txt maps, by Consumer name; an unmapped `.agents/skills/` line counts too."""
    names = []
    for line in (root / "kit-owned-paths.txt").read_text(encoding="utf-8").splitlines():
        m = KIT_OWNED_SKILL.match(line)
        if m:
            names.append(m.group(2))
        elif line.startswith(".agents/skills/") and line.endswith("/"):
            names.append(line[len(".agents/skills/") : -1])
    return names


ADOPT_SECTION = "## Copy Kit-owned paths from the same tag"
ADOPT_SKILL_BULLET = re.compile(r"^- `\.agents/skills/([^`/]+)/`", re.MULTILINE)
INSTALL_SKILLS = Path("docs") / "install-skills.md"
README_SECTION = "## What ships"
README_SKILLS_ROW = re.compile(r"^\| `\.agents/skills/` +\|(.*)\|\s*$", re.MULTILINE)


def section(text: str, heading: str) -> str | None:
    if f"\n{heading}\n" not in f"\n{text}":
        return None
    return f"\n{text}".split(f"\n{heading}\n", 1)[1].split("\n## ", 1)[0]


def adopt_skills(root: Path) -> list[str] | None:
    body = section((root / "docs" / "adopt.md").read_text(encoding="utf-8"), ADOPT_SECTION)
    return None if body is None else ADOPT_SKILL_BULLET.findall(body)


def readme_skills(root: Path) -> list[str] | None:
    body = section((root / "README.md").read_text(encoding="utf-8"), README_SECTION)
    row = README_SKILLS_ROW.search(body or "")
    if row is None:
        return None
    # Only the names in "**Portable skills**: `a`, `b`." count, not other code later in the cell.
    names = re.search(r"\*\*Portable skills\*\*:\s*((?:`[^`]+`(?:,\s*)?)+)", row.group(1))
    return [] if names is None else re.findall(r"`([^`]+)`", names.group(1))


def cells(line: str) -> list[str]:
    return [c.strip() for c in line.strip().strip("|").split("|")]


TABLE_SKILL_CELL = re.compile(r"\[?`([^`]+)`(?:\]\([^)]*\))?")


def install_scope_table(root: Path) -> list[tuple[str, str]] | None:
    """(skill, scope) rows of the table whose header has an `agent-kit-scope` column, or None if there is none."""
    lines = (root / INSTALL_SKILLS).read_text(encoding="utf-8").splitlines()
    for i, line in enumerate(lines):
        header = cells(line) if line.startswith("|") else []
        scope_column = next((n for n, cell in enumerate(header) if cell.strip("`") == "agent-kit-scope"), None)
        if scope_column is None:
            continue
        rows = []
        for row in lines[i + 2 :]:
            if not row.startswith("|"):
                break
            row_cells = cells(row)
            # A first cell that is not `name` or [`name`](link) is kept whole, so it shows up as an extra skill.
            skill = TABLE_SKILL_CELL.fullmatch(row_cells[0])
            scope = row_cells[scope_column].strip("`") if scope_column < len(row_cells) else ""
            rows.append((skill.group(1) if skill else row_cells[0], scope))
        return rows
    return None


def out_of_step(list_name: str, listed: list[str], folders: list[str]) -> list[str]:
    missing = sorted(set(folders) - set(listed))
    extra = sorted(set(listed) - set(folders))
    twice = sorted({name for name in listed if listed.count(name) > 1})
    problems = []
    if missing:
        problems.append(f"{list_name} is missing {', '.join(missing)}")
    if extra:
        problems.append(f"{list_name} lists {', '.join(extra)}, with no folder in skills/")
    if twice:
        problems.append(f"{list_name} lists {', '.join(twice)} twice")
    return problems


def skills_list_problems(root: Path) -> list[str]:
    """One message per list that does not name exactly the folders in `skills/`."""
    folders = skill_names(root)
    # (label, the skills it names or None when the list itself is not found, what to say when it is not found)
    lists = [
        ("kit-owned-paths.txt", kit_owned_skills(root), ""),
        ("docs/adopt.md copy list", adopt_skills(root), f"no '{ADOPT_SECTION}' section"),
        ("README.md What ships row", readme_skills(root), "no `.agents/skills/` row under What ships"),
    ]
    # A renamed or deleted page fails here as "not found": the gate never skips it.
    table = install_scope_table(root) if (root / INSTALL_SKILLS).is_file() else None
    names = None if table is None else [skill for skill, _ in table]
    lists.append(
        (
            "docs/install-skills.md scope table",
            names,
            "no docs/install-skills.md, or no table with an agent-kit-scope column",
        )
    )
    problems = []
    for label, listed, why_not_found in lists:
        if listed is None:
            problems.append(f"{label} not found ({why_not_found})")
        else:
            problems += out_of_step(label, listed, folders)
    scopes = declared_scopes(root, folders)
    for skill, scope in table or []:
        declared = scopes.get(skill)
        if declared in SCOPES and scope != declared:
            problems.append(
                f"docs/install-skills.md scope table says {skill} is {scope}, but its SKILL.md declares {declared}"
            )
    for name, scope in scopes.items():
        if scope is NO_SKILL_MD:
            problems.append(f"SKILL.md is missing from {name}")
        elif scope is NOT_UTF8:
            problems.append(f"SKILL.md is not valid UTF-8 in {name}")
        elif scope is INVALID_YAML:
            problems.append(f"SKILL.md frontmatter is not valid YAML in {name}")
        elif scope is None:
            problems.append(f"metadata.agent-kit-scope is missing from {name}")
        elif scope not in SCOPES:
            problems.append(f"metadata.agent-kit-scope is not user or repo in {name} ({scope!r})")
    return problems


# A scratch repository tree whose lists all name the same skills.
def make_repo(root: Path, scopes: dict[str, str]) -> Path:
    for name, scope in scopes.items():
        write_skill(root, name, scope)
    (root / "kit-owned-paths.txt").write_text(
        "# comment\n\nformat-3: x\n"
        + "".join(f"skills/{n}/ -> .agents/skills/{n}/\n" for n in scopes)
        + ".github/agent-runtime/\n",
        encoding="utf-8",
    )
    (root / "docs").mkdir()
    bullets = "".join(f"- `.agents/skills/{n}/` — note\n" for n in scopes)
    (root / "docs" / "adopt.md").write_text(
        f"# Adopt\n\n## Copy Kit-owned paths from the same tag\n\nIntro.\n\n{bullets}"
        "- `.github/agent-runtime/`\n\n## Next\n\n- `.agents/skills/not-this-section/`\n",
        encoding="utf-8",
    )
    names = ", ".join(f"`{n}`" for n in scopes)
    (root / "README.md").write_text(
        "# Kit\n\n## What ships\n\n| Path | Purpose |\n| --- | --- |\n"
        "| `.github/agent-runtime/` | Hook `x`. Copy. |\n"
        f"| `.agents/skills/` | **Portable skills**: {names}. Each ships a `SKILL.md`. Copy. |\n",
        encoding="utf-8",
    )
    write_install_table(root, {n: str(s) for n, s in scopes.items()})
    return root


def write_skill(root: Path, name: str, scope: str | None) -> None:
    folder = root / SKILLS / name
    folder.mkdir(parents=True)
    meta = f"metadata:\n  agent-kit-scope: {scope}\n" if scope else ""
    (folder / "SKILL.md").write_text(f"---\nname: {name}\ndescription: d\n{meta}---\n\nbody\n", encoding="utf-8")


def test_gate_names_every_list_missing_a_skill_when_a_folder_is_added(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": "repo"})
    write_skill(root, "gamma", "user")
    assert skills_list_problems(root) == [
        "kit-owned-paths.txt is missing gamma",
        "docs/adopt.md copy list is missing gamma",
        "README.md What ships row is missing gamma",
        "docs/install-skills.md scope table is missing gamma",
    ]


def test_gate_names_every_list_with_an_extra_skill_when_a_folder_is_deleted(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": "repo"})
    shutil.rmtree(root / SKILLS / "beta")
    assert skills_list_problems(root) == [
        "kit-owned-paths.txt lists beta, with no folder in skills/",
        "docs/adopt.md copy list lists beta, with no folder in skills/",
        "README.md What ships row lists beta, with no folder in skills/",
        "docs/install-skills.md scope table lists beta, with no folder in skills/",
    ]


def test_gate_names_skills_without_a_valid_scope(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": None, "gamma": "global"})
    assert skills_list_problems(root) == [
        "metadata.agent-kit-scope is missing from beta",
        "metadata.agent-kit-scope is not user or repo in gamma ('global')",
    ]


def test_gate_names_a_skill_whose_frontmatter_is_not_valid_yaml(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": "repo"})
    (root / SKILLS / "beta" / "SKILL.md").write_text("---\nname: beta\ndescription: Foo: bar\n---\n", encoding="utf-8")
    assert skills_list_problems(root) == ["SKILL.md frontmatter is not valid YAML in beta"]


def test_gate_reads_frontmatter_closed_at_the_end_of_the_file(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": "repo"})
    (root / SKILLS / "beta" / "SKILL.md").write_text(
        "---\nname: beta\ndescription: d\nmetadata:\n  agent-kit-scope: repo\n---", encoding="utf-8"
    )
    assert skills_list_problems(root) == []


def test_gate_names_a_skill_md_that_is_not_utf8(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": "repo"})
    (root / SKILLS / "beta" / "SKILL.md").write_bytes(b"---\nname: beta\ndescription: caf\xe9\n---\n")
    assert skills_list_problems(root) == ["SKILL.md is not valid UTF-8 in beta"]


def test_gate_names_a_skill_folder_with_no_skill_md(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": "repo"})
    (root / SKILLS / "beta" / "SKILL.md").rename(root / SKILLS / "beta" / "skill.txt")
    assert skills_list_problems(root) == ["SKILL.md is missing from beta"]


def test_gate_reads_frontmatter_delimiters_with_trailing_whitespace(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": "repo"})
    (root / SKILLS / "beta" / "SKILL.md").write_text(
        "--- \nname: beta\ndescription: d\nmetadata:\n  agent-kit-scope: repo\n---  \n\nbody\n", encoding="utf-8"
    )
    assert skills_list_problems(root) == []


def test_gate_names_a_skill_listed_twice(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": "repo"})
    with (root / "kit-owned-paths.txt").open("a", encoding="utf-8") as f:
        f.write("skills/alpha/ -> .agents/skills/alpha/\n")
    assert skills_list_problems(root) == ["kit-owned-paths.txt lists alpha twice"]


def test_gate_reads_linked_table_cells_and_bom_frontmatter(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": "repo"})
    skill_md = root / SKILLS / "beta" / "SKILL.md"
    skill_md.write_text("﻿" + skill_md.read_text(encoding="utf-8"), encoding="utf-8")
    write_install_table(root, {"[`alpha`](../skills/alpha/SKILL.md)": "user", "`beta`": "repo"})
    assert skills_list_problems(root) == []


def write_install_table(root: Path, rows: dict[str, str]) -> None:
    # A key already in Markdown (`name` or a [`name`](link)) is written as given.
    body = "".join(f"| {n if n[0] in '[`' else f'`{n}`'} | `{s}` | note |\n" for n, s in rows.items())
    (root / "docs" / "install-skills.md").write_text(
        "# Install individual skills\n\n| Skill | `agent-kit-scope` | Notes |\n| --- | --- | --- |\n"
        f"{body}\n| Command | What |\n| --- | --- |\n| `npx` | `other` |\n",
        encoding="utf-8",
    )


def test_gate_names_a_missing_install_skills_page(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": "repo"})
    (root / "docs" / "install-skills.md").unlink()
    assert skills_list_problems(root) == [
        "docs/install-skills.md scope table not found (no docs/install-skills.md, or no table with an "
        "agent-kit-scope column)"
    ]


def test_gate_checks_the_install_skills_scope_table(tmp_path: Path) -> None:
    root = make_repo(tmp_path, {"alpha": "user", "beta": "repo", "gamma": "user"})
    write_install_table(root, {"alpha": "user", "beta": "user", "delta": "repo"})
    assert skills_list_problems(root) == [
        "docs/install-skills.md scope table is missing gamma",
        "docs/install-skills.md scope table lists delta, with no folder in skills/",
        "docs/install-skills.md scope table says beta is user, but its SKILL.md declares repo",
    ]


INSTALL = re.compile(r"^npx skills add (\S+)((?: [^\n]*)?)$", re.MULTILINE)
PINNED_SOURCE = "mnaimfaizy/agent-kit#<tag>"


def install_commands(root: Path) -> list[tuple[str, list[str]]]:
    """(source, flags) of every `npx skills add` line on docs/install-skills.md."""
    text = (root / INSTALL_SKILLS).read_text(encoding="utf-8")
    return [(source, flags.split()) for source, flags in INSTALL.findall(text)]


GLOBAL_FLAGS = {"-g", "--global"}


def skills_installed(flags: list[str]) -> list[str]:
    """The `--skill` values of one command, in order: the first is the skill the command is for."""
    return [flags[i + 1] for i, flag in enumerate(flags[:-1]) if flag == "--skill"]


def commands_by_skill(root: Path) -> dict[str, list[str]]:
    """Each command's flags, keyed by the skill it installs first."""
    commands = install_commands(root)
    for source, _flags in commands:
        # An install without a tag follows main, which no release promises anything about.
        assert source == PINNED_SOURCE, f"install from {PINNED_SOURCE}, not {source}"
    primary = [skills_installed(flags)[0] for _, flags in commands]
    assert len(primary) == len(set(primary)), f"one command per skill, not {primary}"
    return {skills_installed(flags)[0]: flags for _, flags in commands}


def test_install_skills_page_pins_one_command_per_skill_to_a_tag() -> None:
    commands = commands_by_skill(ROOT)
    assert sorted(commands) == skill_names(ROOT), f"one command per skill: {sorted(commands)}"
    scopes = declared_scopes(ROOT, skill_names(ROOT))
    for skill, flags in commands.items():
        is_global = bool(GLOBAL_FLAGS & set(flags))
        if scopes[skill] == "repo":
            # A Repo-scope skill only works inside the repository that holds its supporting files.
            assert not is_global, f"{skill} is Repo-scope: install it without -g"
        else:
            assert is_global, f"{skill} is User-scope: install it with -g"


def test_install_skills_page_installs_security_response_with_its_triage_skill() -> None:
    flags = commands_by_skill(ROOT)["security-response"]
    assert "security-finding-triage" in skills_installed(flags), "security-response needs triage installed too"


def test_every_skill_list_in_this_repository_follows_the_skill_folders() -> None:
    problems = skills_list_problems(ROOT)
    assert not problems, "Skill lists out of step with skills/:\n- " + "\n- ".join(problems)


def test_adopt_puts_no_count_on_the_shipped_skill_folders() -> None:
    # A count in prose goes stale whenever a skill is added; the gate cannot check it.
    text = (ROOT / "docs" / "adopt.md").read_text(encoding="utf-8")
    counted = re.findall(r"\b(\w+) shipped skill folders", text)
    assert counted and all(word == "the" for word in counted), f"docs/adopt.md counts the skill folders: {counted}"


def test_every_portable_skill_declares_a_valid_scope() -> None:
    for name, scope in declared_scopes(ROOT, skill_names(ROOT)).items():
        assert scope is not NO_SKILL_MD, f"skills/{name}/ has no SKILL.md"
        assert scope is not NOT_UTF8, f"skills/{name}/SKILL.md is not valid UTF-8"
        assert scope is not INVALID_YAML, f"skills/{name}/SKILL.md: frontmatter is not valid YAML"
        assert scope in SCOPES, (
            f"skills/{name}/SKILL.md: metadata.agent-kit-scope is {scope!r}, expected one of {SCOPES}"
        )


if __name__ == "__main__":
    import tempfile

    test_gate_names_every_list_missing_a_skill_when_a_folder_is_added(Path(tempfile.mkdtemp()))
    test_gate_names_every_list_with_an_extra_skill_when_a_folder_is_deleted(Path(tempfile.mkdtemp()))
    test_gate_names_skills_without_a_valid_scope(Path(tempfile.mkdtemp()))
    test_gate_names_a_skill_whose_frontmatter_is_not_valid_yaml(Path(tempfile.mkdtemp()))
    test_gate_reads_frontmatter_closed_at_the_end_of_the_file(Path(tempfile.mkdtemp()))
    test_gate_names_a_skill_md_that_is_not_utf8(Path(tempfile.mkdtemp()))
    test_gate_names_a_skill_folder_with_no_skill_md(Path(tempfile.mkdtemp()))
    test_gate_reads_frontmatter_delimiters_with_trailing_whitespace(Path(tempfile.mkdtemp()))
    test_gate_names_a_skill_listed_twice(Path(tempfile.mkdtemp()))
    test_gate_reads_linked_table_cells_and_bom_frontmatter(Path(tempfile.mkdtemp()))
    test_gate_names_a_missing_install_skills_page(Path(tempfile.mkdtemp()))
    test_gate_checks_the_install_skills_scope_table(Path(tempfile.mkdtemp()))
    test_install_skills_page_pins_one_command_per_skill_to_a_tag()
    test_install_skills_page_installs_security_response_with_its_triage_skill()
    test_every_skill_list_in_this_repository_follows_the_skill_folders()
    test_adopt_puts_no_count_on_the_shipped_skill_folders()
    test_every_portable_skill_declares_a_valid_scope()
    print("skills-list contract: ok")
