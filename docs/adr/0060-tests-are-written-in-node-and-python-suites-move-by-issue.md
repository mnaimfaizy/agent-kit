---
status: proposed
---

# Tests are written in Node, and Python suites move by issue

Agent-kit's tests ran on two runners: `node --test` for the CLI and the skills, which are Node, and `uv run pytest` for the workflow and doc Contract tests, which read workflow YAML with PyYAML. That cost a second toolchain, a second YAML parser that disagrees with the one the product ships (PyYAML even reads the bare `on:` key as `True`), and two places to look for any rule. So new tests are written in Node, and the Python suites stop growing.

- **New tests are Node.** Every new test file is a `*.test.mjs` run by `node --test` with `node:assert`. A Python suite gains no new file.
- **A Python suite moves by its own issue.** Each `*.test.py` file moves to Node in a pull request opened for that move alone, which changes no behaviour, so a reviewer never has to tell a changed contract from a rewritten one. Feature work does not move a suite on the way.
- **Workflow YAML is read with the product's parser.** A test reads a workflow or Caller with `cli/src/yaml-subset.mjs`, the reader the CLI uses, so a workflow the product cannot read fails a test. When a workflow needs YAML the reader lacks, the reader is extended.
- **Every test has a Test layer, named by its file.** `*.test.mjs` is unit, `*.static.test.mjs` is static, `*.int.test.mjs` is integration, and the live layer stays in its own workflows. Unit runs while editing, static in pre-commit, integration before a push and in CI. The layer says what a test touches, not whether it is a Contract test: `cli-doctor-contract.int.test.mjs` is both a Contract test and integration. A test that writes outside the repository, even only to a temporary directory, is integration, so a static run leaves nothing behind. A file takes the heaviest layer of any test in it. All existing suites take their suffix in one rename-only pull request, so a layer run is complete from the start; files that mix layers are split later, each by its own issue.
- **ADR 0031's tiers map onto the layers.** Its Tier A is the static and integration layers of the adapter suites; its Tier B is the live layer. [ADR 0031](0031-adapters-are-proven-against-a-stub-model-in-the-real-sandbox.md) itself is unchanged.
- **Ubuntu in one pinned test image is the reference.** `docker/test.Dockerfile` pins bash, git, jq, Node and uv; CI runs the suites inside it and `npm run test:container` runs them locally, so a local run and CI see the same tools. A test that fails only under another shell is not an allowed failure. **Amended 2026-12-25:** CI runs the suites in groups, each in its own job, and pulls the image, which `test-image.yml` publishes from `main` alone, so that no pull request writes what other runs pull; a run whose image is not published builds it.
- **The CLI's integration layer also runs on Windows and macOS**, on pull requests that touch `cli/`, because the CLI is the one piece Consumers run on their own machines, and its path, shell and process handling is where those platforms differ. **Amended 2026-12-25:** they run on every push to `main` and not on pull requests. They were the longest wait on a pull request, and of 315 pull request runs only two failed where Linux passed. A release is what reaches Consumers, so the cut and the npm publish both require them green on the released commit.
- **Shipped shell runs in a test.** A script a Consumer copies, such as a Pattern guide's runner, has an integration test that runs it against a temporary repository with fake `gh` and `git`; shellcheck alone only proves it parses.

## Considered options

- **Split by subject, written down:** Node for code, Python for workflow and doc contracts. Rejected: it keeps both toolchains and both YAML parsers for good, and every rule that spans code and workflows still has two homes.
- **Move every Python suite now:** about 17,600 lines in one change, reviewed as a block, for no change in behaviour. Moving by issue gets there without a freeze.
- **Read YAML with the `yaml` npm package:** full YAML, but the tests would again read workflows with a parser the product does not use.
- **Make the step scripts pass under macOS bash 3.2:** those scripts only run on GitHub's Ubuntu runners, so it protects no Consumer, and the next tool difference would bring the allowed failures back.
- **A devcontainer with CI left on bare `ubuntu-latest`:** local and CI drift again whenever GitHub updates the runner image.
