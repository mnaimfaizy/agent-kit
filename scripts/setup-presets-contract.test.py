"""Contract test: the `setup_commands` presets stay plain bash and the docs list each one.

Each file under `examples/setup-presets/` is the single source for one preset: the
docs link it, and `init --preset` inlines it verbatim into a Caller's
`setup_commands: |` block. That block runs as one `shell: bash` step, so a preset
must be plain bash: no `uses:` (an action cannot run inside a shell step) and no
`${{ }}` (it would be evaluated in the Caller's workflow, not left as shell).

A toolchain preset is three Caller inputs (ADR 0029): the script, and the
`sandbox_image` and `setup_registries` its header names, which `init` writes.
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PRESETS_DIR = ROOT / "examples" / "setup-presets"
GETTING_STARTED = ROOT / "docs" / "getting-started.md"
CALLER_EXAMPLE = ROOT / "examples" / "plan-implement-review-caller.yml"
MANIFEST = ROOT / "scripts" / "release-snapshot-manifest.txt"

# ADR 0029's table: sandbox_image, setup_registries, and the installers run;
# ADR 0047's setup_paths, which carry what setup installs outside the workspace.
TOOLCHAINS = {
    "node.sh": ("node:22-bookworm", ["registry.npmjs.org"], ["npm ci"], None),
    "python.sh": (
        "python:3.12-bookworm",
        ["pypi.org", "files.pythonhosted.org"],
        ["pip install --user"],
        ["/root/.local/lib"],
    ),
    "mixed.sh": (
        "",
        ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org"],
        ["npm ci", "pip install --user"],
        ["/root/.local/lib"],
    ),
}
REQUIRED_PRESETS = set(TOOLCHAINS)
USES_LINE = re.compile(r"^\s*(?:-\s*)?uses\s*:", re.MULTILINE)


def presets() -> list[Path]:
    return sorted(PRESETS_DIR.glob("*.sh"))


def test_required_presets_exist() -> None:
    names = {path.name for path in presets()}
    missing = REQUIRED_PRESETS - names
    assert not missing, f"missing presets in examples/setup-presets/: {sorted(missing)}"
    # No preset starts a container: the sandbox has no Docker, so a service goes
    # into the sandbox_image. The service preset (redis-service.sh) is deleted.
    assert "redis-service.sh" not in names, "the service preset is deleted"
    services = [path.name for path in presets() if "docker run" in path.read_text(encoding="utf-8")]
    assert not services, f"{services}: the sandbox has no Docker; put the service in sandbox_image"


def test_every_preset_is_plain_bash() -> None:
    for path in presets():
        raw = path.read_bytes()
        text = raw.decode("utf-8")
        name = path.name
        assert text.startswith("#!/usr/bin/env bash\n"), f"{name}: must start with a bash shebang"
        assert b"\r" not in raw, f"{name}: CRLF line endings break bash on the runner"
        assert not USES_LINE.search(text), f"{name}: `uses:` cannot run inside the setup_commands shell step"
        assert "${{" not in text, f"{name}: `${{{{ }}}}` would be evaluated in the Caller's workflow"
        assert "set -euo pipefail" in text, f"{name}: must fail fast with `set -euo pipefail`"


def test_presets_never_download_a_toolchain() -> None:
    # A toolchain comes from the image, never a download or a setup action.
    # Comment lines may name the setup actions to explain why they aren't used.
    for path in presets():
        lines = path.read_text(encoding="utf-8").splitlines()
        text = "\n".join(line for line in lines if not line.lstrip().startswith("#"))
        for banned in ("curl ", "wget ", "setup-python", "setup-node", "pyenv install", "nvm install"):
            assert banned not in text, f"{path.name}: uses `{banned.strip()}`; name a sandbox_image that has it"


def test_every_toolchain_preset_carries_its_values() -> None:
    for name, (image, registries, installers, paths) in TOOLCHAINS.items():
        text = (PRESETS_DIR / name).read_text(encoding="utf-8")
        images = re.findall(r"^# sandbox_image:(.*)$", text, re.MULTILINE)
        assert [value.strip() for value in images] == [image], name
        listed = re.findall(r"^# setup_registries:(.*)$", text, re.MULTILINE)
        assert [value.split() for value in listed] == [registries], name
        declared = re.findall(r"^# setup_paths:(.*)$", text, re.MULTILINE)
        assert [value.split() for value in declared] == ([paths] if paths else []), name
        commands = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))
        for installer in installers:
            assert installer in commands, f"{name}: setup_commands runs no {installer}"
        # A system-wide install stays in the setup container (ADR 0047).
        assert not re.search(r"pip install (?!--user)", commands), f"{name}: pip installs outside the user site"
        # The sandbox has no runner tool cache, step output files or Docker.
        for gone in ("hostedtoolcache", "RUNNER_TOOL_CACHE", "GITHUB_PATH", "GITHUB_ENV", "docker "):
            assert gone not in commands, f"{name}: uses {gone}, which the sandbox lacks"


def test_presets_are_safe_to_inline_into_a_yaml_block() -> None:
    # `init --preset` indents each line under `setup_commands: |`; a heredoc's
    # terminator would then no longer start its line.
    for path in presets():
        assert "<<" not in path.read_text(encoding="utf-8"), f"{path.name}: no heredocs"


def test_docs_list_every_preset() -> None:
    getting_started = GETTING_STARTED.read_text(encoding="utf-8")
    caller = CALLER_EXAMPLE.read_text(encoding="utf-8")
    for path in presets():
        link = f"../examples/setup-presets/{path.name}"
        assert link in getting_started, f"docs/getting-started.md does not link {link}"
        assert path.name in caller, f"{CALLER_EXAMPLE.name} comments do not list {path.name}"


def test_docs_explain_shell_step_sandbox_and_scanners() -> None:
    getting_started = GETTING_STARTED.read_text(encoding="utf-8")
    caller = CALLER_EXAMPLE.read_text(encoding="utf-8")
    for doc_name, text in (("getting-started.md", getting_started), (CALLER_EXAMPLE.name, caller)):
        assert "setup-python" in text, f"{doc_name}: must say setup actions can't run in setup_commands"
        for name in ("sandbox_image", "setup_registries", "setup_paths"):
            assert name in text, f"{doc_name}: must name {name}"
        assert "no Docker" in text, f"{doc_name}: must say the sandbox has none"
        # ADR 0047: ~/.local/bin does not cross, so Python tools run as modules.
        assert "python -m pytest" in text, f"{doc_name}: must say to call Python tools as modules"
        # The note names the variable but never assigns it a value: a literal
        # password assignment here would itself set off the scanner it warns about.
        assert "DATABASE_PASSWORD" in text, f"{doc_name}: must carry the secret-scanner note"
        assert "secret scanner" in text, f"{doc_name}: must carry the secret-scanner note"
        assert not re.search(r"PASSWORD\s*[=:]", text), f"{doc_name}: never write a password assignment"


def test_manifest_lists_every_preset() -> None:
    entries = {line.strip() for line in MANIFEST.read_text(encoding="utf-8").splitlines()}
    for path in presets():
        entry = f"examples/setup-presets/{path.name}"
        assert entry in entries, f"release-snapshot-manifest.txt does not list {entry}"


if __name__ == "__main__":
    test_required_presets_exist()
    test_every_preset_is_plain_bash()
    test_presets_never_download_a_toolchain()
    test_every_toolchain_preset_carries_its_values()
    test_presets_are_safe_to_inline_into_a_yaml_block()
    test_docs_list_every_preset()
    test_docs_explain_shell_step_sandbox_and_scanners()
    test_manifest_lists_every_preset()
    print("setup-presets contract: OK")
