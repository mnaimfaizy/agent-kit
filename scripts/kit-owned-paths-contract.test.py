"""Contract test: `kit-owned-paths.txt` is the one list of Kit-owned paths, and the docs follow it.

A Kit-owned path is copied verbatim from one tag and replaced whole on upgrade.
`kit-owned-paths.txt` at the repository root lists them; `docs/adopt.md`, the
README quickstart, the getting-started copy step, and the CLI all read it. A
Portable skill's entry maps its source in `skills/<name>/` to the Consumer's
canonical `.agents/skills/<name>/` (format 3, ADR 0052); every other entry is
copied from the same path. The quickstart must delete each path before copying it, or files the kit
later removes linger after an upgrade, and it must never touch a Consumer's
own skills next to the kit's in `.agents/skills/` or `.claude/skills/`.
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KIT_OWNED = ROOT / "kit-owned-paths.txt"
SNAPSHOT_MANIFEST = ROOT / "scripts" / "release-snapshot-manifest.txt"
ADOPT = ROOT / "docs" / "adopt.md"
README = ROOT / "README.md"
GETTING_STARTED = ROOT / "docs" / "getting-started.md"

ENTRY = re.compile(r"^[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*/$")
# Consumers run `rm -rf` on every entry, so only these shapes may appear: one
# Portable skill folder, or one of the four runtime folders. Anything else
# (`.github/workflows/`, `docs/`, a parent folder) would delete Consumer files.
ALLOWED_SHAPE = re.compile(
    r"^(?:\.(?:claude|agents)/skills/[A-Za-z0-9._-]+/|\.github/(?:agent-runtime|agent-pipeline|security-audit|agent-review-response|agent-factory)/)$"
)
# A mapped entry: a Portable skill's source in skills/ and its Consumer folder, same name.
MAPPED = re.compile(r"^skills/([A-Za-z0-9._-]+)/ -> \.agents/skills/([A-Za-z0-9._-]+)/$")
FORMAT_LINE = "format-3: "
ADOPT_SECTION = "## Copy Kit-owned paths from the same tag"
ADOPT_BULLET = re.compile(r"^- `([^`]+/)`", re.MULTILINE)


def manifest_lines() -> list[str]:
    lines = KIT_OWNED.read_text(encoding="utf-8").splitlines()
    return [line for line in lines if line and not line.startswith("#")]


def manifest_pairs() -> list[tuple[str, str]]:
    """Every entry as (source in this repository, Consumer destination)."""
    pairs = []
    for line in manifest_lines()[1:]:
        m = MAPPED.match(line)
        pairs.append((f"skills/{m.group(1)}/", f".agents/skills/{m.group(2)}/") if m else (line, line))
    return pairs


def manifest_entries() -> list[str]:
    """The Consumer destinations: what a Consumer deletes and copies fresh."""
    return [dest for _, dest in manifest_pairs()]


def adopt_copy_list() -> list[str]:
    text = ADOPT.read_text(encoding="utf-8")
    assert ADOPT_SECTION in text, f"docs/adopt.md has no '{ADOPT_SECTION}' section"
    section = text.split(ADOPT_SECTION, 1)[1].split("\n## ", 1)[0]
    return ADOPT_BULLET.findall(section)


def copy_block(text: str, doc: str) -> str:
    blocks = [b for b in re.findall(r"```bash\n(.*?)```", text, re.DOTALL) if "git clone" in b and "agent-kit" in b]
    assert len(blocks) == 1, f"{doc}: expected one bash block that clones agent-kit, found {len(blocks)}"
    return blocks[0]


def test_manifest_format_is_trivially_parseable() -> None:
    raw = KIT_OWNED.read_bytes()
    assert b"\r" not in raw, "kit-owned-paths.txt must use LF line endings"
    lines = manifest_lines()
    # Every CLI up to v1.0.0-beta.18 refuses any line that is not a path and
    # quotes it: the format line comes first, so it is the line they quote.
    assert lines and lines[0].startswith(FORMAT_LINE), f"kit-owned-paths.txt must start with '{FORMAT_LINE}...'"
    assert "Update the agent-kit CLI first" in lines[0], "the format line must tell an older CLI's user what to do"
    for line in lines[1:]:
        m = MAPPED.match(line)
        if m:
            assert m.group(1) == m.group(2), f"kit-owned-paths.txt: {line!r} maps a skill to another name"
        else:
            assert " " not in line, f"kit-owned-paths.txt: {line!r} is neither a path nor a skills/ mapping"
    entries = manifest_entries()
    assert entries, "kit-owned-paths.txt lists no paths"
    for entry in entries:
        assert ENTRY.match(entry), f"kit-owned-paths.txt: {entry!r} is not a plain relative folder path ending in /"
        assert ".." not in entry.split("/"), f"kit-owned-paths.txt: {entry!r} leaves the repository"
        assert ALLOWED_SHAPE.match(entry), (
            f"kit-owned-paths.txt: {entry!r} is not a permitted Kit-owned path shape "
            "(.agents/skills/<name>/ or a .github/ runtime folder)"
        )
    assert len(entries) == len(set(entries)), "kit-owned-paths.txt lists a path twice"


def test_manifest_lists_the_expected_folders() -> None:
    entries = set(manifest_entries())
    for runtime in (
        ".github/agent-runtime/",
        ".github/agent-pipeline/",
        ".github/security-audit/",
        ".github/agent-review-response/",
    ):
        assert runtime in entries, f"kit-owned-paths.txt is missing {runtime}"
    skills = {e for e in entries if e.startswith(".agents/skills/")}
    # Every Portable skill shipped in this repository is Kit-owned, so a new
    # skill folder cannot ship without a manifest line. skills-list-contract.test.py
    # checks this too, and names every other skill list that is out of step.
    shipped = {f".agents/skills/{d.name}/" for d in (ROOT / "skills").iterdir() if d.is_dir()}
    assert skills == shipped, f"kit-owned-paths.txt skills {sorted(skills)} != skills/ folders {sorted(shipped)}"
    # Each one is copied from its source in skills/, never through the
    # .agents/skills/ links, which a tag's tree holds as links, not files.
    for source, dest in manifest_pairs():
        if dest.startswith(".agents/skills/"):
            assert source == dest.removeprefix(".agents/"), f"{dest} must be copied from skills/, not {source}"
    # Folder granularity, one skill per line: never the whole skills folder,
    # which would delete a Consumer's own skills on upgrade.
    assert ".agents/skills/" not in entries
    assert ".agents/" not in entries
    assert not any(e.startswith(".claude/") for e in entries), "Claude Code gets links, not copies (ADR 0052)"
    assert ".github/" not in entries


def test_every_entry_is_an_existing_directory() -> None:
    for source, _ in manifest_pairs():
        path = ROOT / source
        assert path.is_dir() and not path.is_symlink(), f"kit-owned-paths.txt: {source} is not a directory here"
        assert any(path.iterdir()), f"kit-owned-paths.txt: {source} is empty"


def test_every_entry_ships_in_the_release_snapshot() -> None:
    lines = SNAPSHOT_MANIFEST.read_text(encoding="utf-8").splitlines()
    snapshot = {line.strip() for line in lines if line.strip() and not line.startswith("#")}
    assert "kit-owned-paths.txt" in snapshot, "release-snapshot-manifest.txt must list kit-owned-paths.txt"
    for source, _ in manifest_pairs():
        assert source in snapshot, f"{source} is Kit-owned but not in release-snapshot-manifest.txt"


def test_adopt_copy_list_matches_the_manifest() -> None:
    listed = adopt_copy_list()
    assert len(listed) == len(set(listed)), f"docs/adopt.md lists a path twice: {listed}"
    assert sorted(listed) == sorted(manifest_entries()), (
        f"docs/adopt.md copy list {sorted(listed)} != kit-owned-paths.txt {sorted(manifest_entries())}"
    )
    assert "kit-owned-paths.txt" in ADOPT.read_text(encoding="utf-8"), "docs/adopt.md must name the manifest"


def test_adopt_never_calls_a_kit_owned_path_optional() -> None:
    # `doctor` fails when any Kit-owned path is missing, so the copy list must
    # not tell a Consumer they may leave one out.
    text = ADOPT.read_text(encoding="utf-8")
    section = text.split(ADOPT_SECTION, 1)[1].split("\n## ", 1)[0]
    for line in section.splitlines():
        if ADOPT_BULLET.match(line):
            assert "optional" not in line.lower(), f"docs/adopt.md calls a Kit-owned path optional: {line}"


def test_copy_steps_read_the_manifest_and_delete_before_copying() -> None:
    for doc, path in (("README.md", README), ("docs/getting-started.md", GETTING_STARTED)):
        block = copy_block(path.read_text(encoding="utf-8"), doc)
        assert "kit-owned-paths.txt" in block, f"{doc}: the copy step must read kit-owned-paths.txt"
        assert re.search(r"while read -r \w+", block), f"{doc}: the copy step must loop over the manifest"
        # BSD cp copies a source's contents when it ends in /; strip it first.
        assert '"${src%/}"' in block and '"${dest%/}"' in block, f"{doc}: strip the trailing / before cp"
        # The format line is no path, and a mapped entry is `<source> -> <destination>`.
        assert "-e '^format-'" in block, f"{doc}: skip the manifest's format line"
        assert "while read -r src _ dest" in block, f"{doc}: read each entry's source and destination"
        assert '"${path:-$src}"' in block, f"{doc}: an unmapped entry's destination is its source"
        rm = block.find('rm -rf "./$path"')
        cp = block.find('cp -R "/tmp/agent-kit/$src" "./$path"')
        assert rm != -1, f"{doc}: the copy step must delete each path first"
        assert cp != -1, f"{doc}: the copy step must copy each path from the tag clone"
        assert rm < cp, f"{doc}: the copy step must delete each path before copying it"
        # A stale clone from an earlier run would make `git clone` fail and the
        # loop read the wrong tag: clear it first, and only loop if the clone worked.
        clear = block.find("rm -rf /tmp/agent-kit\n")
        clone = block.find("git clone")
        assert clear != -1 and clear < clone, f"{doc}: remove /tmp/agent-kit before cloning"
        assert re.search(r"git clone [^\n]*/tmp/agent-kit &&\n", block), f"{doc}: chain the loop on git clone &&"
        assert re.search(r"cp -R [^\n]*\|\| \{", block), f"{doc}: stop the loop if a copy fails"
        # Copying the whole skills folder would overwrite or keep stale files
        # next to a Consumer's own skills.
        assert ".agents/skills/." not in block, f"{doc}: never copy the whole .agents/skills/ folder"
        assert "rm -rf .claude" not in block and "rm -rf .agents" not in block, (
            f"{doc}: never delete a whole folder that holds Consumer files"
        )


if __name__ == "__main__":
    test_manifest_format_is_trivially_parseable()
    test_manifest_lists_the_expected_folders()
    test_every_entry_is_an_existing_directory()
    test_every_entry_ships_in_the_release_snapshot()
    test_adopt_copy_list_matches_the_manifest()
    test_adopt_never_calls_a_kit_owned_path_optional()
    test_copy_steps_read_the_manifest_and_delete_before_copying()
    print("kit-owned-paths contract: ok")
