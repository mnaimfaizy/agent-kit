// The install rules for a publication job, on fixture workflows only: no
// fixture is run, and no publisher is started or given an input.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { TEMPLATES, VERIFIER_FILES, render } from "./cli-resolver.mjs";
import { isFactoryCredentialName, publisherJobProblems } from "./publisher-job.mjs";

const PUBLISHER_JOB = `name: publish
on:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  publish:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@0000000000000000000000000000000000000000
        with:
          persist-credentials: false
          ref: \${{ github.event.repository.default_branch }}
      - name: Trusted commit
        id: trusted
        run: echo "sha=$(git rev-parse --verify HEAD)" >> "$GITHUB_OUTPUT"
      - name: Install the CLI
        id: cli
        env:
          TRUSTED_SHA: \${{ steps.trusted.outputs.sha }}
        shell: bash
        run: |
          set -euo pipefail
          prefix="$RUNNER_TEMP/agent-kit-cli"
          # generated:cli-resolver:pub-cli
          cd "$RUNNER_TEMP"
          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \\
            "@mnaimfaizy/agent-kit@9.8.7-beta.3"
          # /generated:cli-resolver:pub-cli
          echo "bin=$prefix/bin/agent-kit" >> "$GITHUB_OUTPUT"
          "$prefix/bin/agent-kit" --version
      - name: Mint the reporting token
        id: app
        env:
          APP_KEY: \${{ secrets.REPORTING_APP_KEY }}
        run: ./mint.sh
      - name: Publish
        id: publish
        env:
          AGENT_KIT: \${{ steps.cli.outputs.bin }}
          AGENT_KIT_REPORTING_TOKEN: \${{ steps.app.outputs.token }}
          AGENT_KIT_TRANSFER_IDENTITIES: \${{ secrets.TRANSFER_IDENTITIES }}
        run: |
          "$AGENT_KIT" security publish --policy-file "$RUNNER_TEMP/policy.json" \\
            --receipt "$RUNNER_TEMP/receipt.json"
`;

const edit = (from, to, text = PUBLISHER_JOB) => {
  assert.equal(text.split(from).length, 2, `the fixture holds \`${from}\` once`);
  return text.replace(from, to);
};
const rulesOf = (text) =>
  [...new Set(publisherJobProblems(text, "publish", []).map((p) => p.rule))].sort();
const shows = (text) =>
  publisherJobProblems(text, "publish", [])
    .map((p) => `rule ${p.rule}: ${p.message}`)
    .join("\n") || "no problem";

const CHECKOUT = "      - uses: actions/checkout@0000000000000000000000000000000000000000\n";
const TRUSTED = '        run: echo "sha=$(git rev-parse --verify HEAD)" >> "$GITHUB_OUTPUT"\n';
const INSTALL = "      - name: Install the CLI\n";
const MINT = "      - name: Mint the reporting token\n";
const MINT_STEP =
  "      - name: Mint the reporting token\n        id: app\n        env:\n          APP_KEY: ${{ secrets.REPORTING_APP_KEY }}\n        run: ./mint.sh\n";
const PUBLISH_RUN = '          "$AGENT_KIT" security publish --policy-file';
const PUBLISH_ENV = "          AGENT_KIT: ${{ steps.cli.outputs.bin }}\n";
const JOB_PERMS = "    permissions:\n      contents: read\n    steps:\n";
const BEGIN = "          # generated:cli-resolver:pub-cli\n";
const END = "          # /generated:cli-resolver:pub-cli\n";
const before = (step) => edit(INSTALL, `${step}${INSTALL}`);
const job = (lines) => edit("    runs-on: ubuntu-latest\n", `    runs-on: ubuntu-latest\n${lines}`);
const publishEnv = (line) => edit(PUBLISH_ENV, `${PUBLISH_ENV}${line}`);
const remove = (text) => edit(text, "");
const after = (step) => `${PUBLISHER_JOB}${step}`;
const VERIFIER = 'node "$RUNNER_TEMP/verifier/scripts/verify-cli-package.mjs" check';
const SUM = "a".repeat(64);
const CHECK_VALUES = {
  expected: "$RUNNER_TEMP/agent-kit-manifest/manifest.json",
  "expected-sha256": SUM,
  prefix: "$RUNNER_TEMP/agent-kit-cli",
};
const checkStep = (options) =>
  `      - name: Check the installed folder\n        run: ${VERIFIER}${options}\n`;
const CHECK_OPTIONS = ` --expected "${CHECK_VALUES.expected}" --expected-sha256 "${SUM}" --prefix "${CHECK_VALUES.prefix}"`;
const VERIFY = checkStep(CHECK_OPTIONS);
// The options the verifier's own `check` requires, read from its text.
const verifierCheckOptions = () => {
  const text = readFileSync(new URL("./verify-cli-package.mjs", import.meta.url), "utf8");
  const list = /^\s*check:\s*\[([^\]]*)\]/m.exec(text);
  assert.ok(list, "the verifier's COMMANDS.check");
  return [...list[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
};

describe("a job that keeps the six rules", () => {
  it("has no problem", () => {
    assert.deepEqual(publisherJobProblems(PUBLISHER_JOB, "publish", []), []);
  });

  for (const [name, text] of [
    [
      "the path written as ${AGENT_KIT}",
      edit(PUBLISH_RUN, '          "${AGENT_KIT}" security publish --policy-file'),
    ],
    [
      "the job token in an earlier step of a read-only job",
      edit(TRUSTED, `        env:\n          GH_TOKEN: \${{ github.token }}\n${TRUSTED}`),
    ],
    [
      "a step given a secret that runs on success()",
      after(
        "      - name: Tell\n        if: success()\n        env:\n          X: ${{ secrets.NOTE }}\n        run: ./tell.sh\n",
      ),
    ],
    [
      "a step with always() and no secret",
      after("      - name: Clean\n        if: always()\n        run: rm -rf x\n"),
    ],
    ["the verifier's check before the mint", edit(MINT, `${VERIFY}${MINT}`)],
    ["the verifier's check after the publish step", after(VERIFY)],
    [
      "the verifier's check over two lines",
      after(
        VERIFY.replace(" check --expected", " \\\n          check --expected").replace(
          "run: node",
          "run: |\n          node",
        ),
      ),
    ],
    [
      "the verifier's check with its options in another order",
      after(
        checkStep(
          ` --prefix "${CHECK_VALUES.prefix}" --expected-sha256 "${SUM}" --expected "${CHECK_VALUES.expected}"`,
        ),
      ),
    ],
    [
      "the verifier's check with the digest in a shell variable",
      after(checkStep(CHECK_OPTIONS.replace(SUM, "$SUM"))),
    ],
    [
      "the verifier's check with the digest as ${SUM}",
      after(checkStep(CHECK_OPTIONS.replace(SUM, "${SUM}"))),
    ],
    [
      "a later step whose name and id name the CLI",
      after(
        "      - name: Tell about the agent-kit result\n        id: agent-kit-note\n        run: ./tell.sh\n",
      ),
    ],
    [
      "a model secret compared with ''",
      before(
        "      - name: Gate\n        if: ${{ secrets.ANTHROPIC_API_KEY != '' }}\n        run: 'true'\n",
      ),
    ],
  ]) {
    it(`passes with ${name}`, () => assert.deepEqual(rulesOf(text), [], shows(text)));
  }
});

// Each fixture breaks one clause of one rule, and the result names that rule.
const BREAKS = [
  // Rule 1: the job runs the installed CLI once, as `security publish`.
  [1, "no run", remove(PUBLISH_ENV).replace(PUBLISH_RUN, "          echo none")],
  [1, "two runs in the publish step", edit(PUBLISH_RUN, `${PUBLISH_RUN} a\n${PUBLISH_RUN}`)],
  [
    1,
    "two runs in two steps",
    after(
      "      - name: Again\n        env:\n          CLI: ${{ steps.cli.outputs.bin }}\n        run: '\"$CLI\" security publish'\n",
    ),
  ],
  [1, "another command", edit(PUBLISH_RUN, '          "$AGENT_KIT" security audit --policy-file')],
  [
    1,
    "a second run read through printenv",
    `${PUBLISHER_JOB}          "$(printenv AGENT_KIT)" doctor\n`,
  ],
  [
    1,
    "a second run read by indirection",
    `${PUBLISHER_JOB}          n=AGENT_KIT; "\${!n}" doctor\n`,
  ],
  [
    1,
    "a policy path that names the CLI",
    edit('"$RUNNER_TEMP/policy.json"', '"$RUNNER_TEMP/agent-kit/policy.json"'),
  ],
  [
    1,
    "the install step's output read as steps.CLI in a later step",
    after("      - name: Again\n        run: '\"${{ steps.CLI.outputs.bin }}\" doctor'\n"),
  ],
  [
    1,
    "the CLI's binary in the verifier's step",
    after(
      VERIFY.replace(
        'agent-kit-cli"\n',
        'agent-kit-cli"; "$RUNNER_TEMP/agent-kit-cli/bin/agent-kit" doctor\n',
      ),
    ),
  ],
  [
    1,
    "the CLI's binary on its own line of the verifier's step",
    after(
      VERIFY.replace("run: node", "run: |\n          node").replace(
        'agent-kit-cli"\n',
        'agent-kit-cli"\n          "$RUNNER_TEMP/agent-kit-cli/bin/agent-kit" --version\n',
      ),
    ),
  ],
  [
    1,
    "the CLI's binary in the verifier's step's env",
    after(
      VERIFY.replace(
        "        run:",
        '        env:\n          BIN: "$RUNNER_TEMP/agent-kit-cli/bin/agent-kit"\n        run:',
      ),
    ),
  ],
  [
    1,
    "the verifier's check with --prefix alone",
    after(checkStep(` --prefix "${CHECK_VALUES.prefix}"`)),
  ],
  ...Object.keys(CHECK_VALUES).map((name) => [
    1,
    `the verifier's check without --${name}`,
    after(
      checkStep(
        Object.entries(CHECK_VALUES)
          .filter(([n]) => n !== name)
          .map(([n, v]) => ` --${n} "${v}"`)
          .join(""),
      ),
    ),
  ]),
  [
    1,
    "the verifier's check with --prefix twice",
    after(checkStep(`${CHECK_OPTIONS} --prefix "${CHECK_VALUES.prefix}"`)),
  ],
  [
    1,
    "the verifier's check with another option",
    after(checkStep(`${CHECK_OPTIONS} --archive "$RUNNER_TEMP/a.tgz"`)),
  ],
  [
    1,
    "the verifier's check with --prefix outside $RUNNER_TEMP",
    after(
      checkStep(CHECK_OPTIONS.replace('"$RUNNER_TEMP/agent-kit-cli"', '"$HOME/agent-kit-cli"')),
    ),
  ],
  [
    1,
    "the verifier's check with --expected above $RUNNER_TEMP",
    after(checkStep(CHECK_OPTIONS.replace("$RUNNER_TEMP/agent-kit-manifest/", "$RUNNER_TEMP/../"))),
  ],
  [
    1,
    "the verifier's check with --prefix at $RUNNER_TEMP itself",
    after(checkStep(CHECK_OPTIONS.replace('"$RUNNER_TEMP/agent-kit-cli"', '"$RUNNER_TEMP"'))),
  ],
  [
    1,
    "the verifier's check with a digest in upper case",
    after(checkStep(CHECK_OPTIONS.replace(SUM, "A".repeat(64)))),
  ],
  [
    1,
    "the verifier's check with a digest of 63 digits",
    after(checkStep(CHECK_OPTIONS.replace(SUM, "a".repeat(63)))),
  ],
  [
    1,
    "the verifier's check with a digest of two variables",
    after(checkStep(CHECK_OPTIONS.replace(SUM, "$A$B"))),
  ],
  [
    1,
    "the verifier's check with a value not quoted",
    after(checkStep(CHECK_OPTIONS.replace(`"${SUM}"`, SUM))),
  ],
  [
    1,
    "the verifier's check with an option written with =",
    after(checkStep(CHECK_OPTIONS.replace('--prefix "', '--prefix="'))),
  ],
  [
    1,
    "a verifier inside the installed folder",
    after(VERIFY.replace("verifier/scripts", "agent-kit-cli/lib/scripts")),
  ],
  [
    1,
    "another command in a later step",
    after("      - name: Doctor\n        run: agent-kit doctor\n"),
  ],
  [
    1,
    "another command from the install step",
    edit(
      '          "$prefix/bin/agent-kit" --version\n',
      '          "$prefix/bin/agent-kit" stage plan\n',
    ),
  ],
  [
    1,
    "the path read other than as the command",
    edit(PUBLISH_RUN, `          echo "$AGENT_KIT"\n${PUBLISH_RUN}`),
  ],
  [
    1,
    "another command in the publish step",
    edit(PUBLISH_RUN, `          agent-kit doctor\n${PUBLISH_RUN}`),
  ],
  [
    1,
    "the path read in another value of the publish step",
    publishEnv("          COPY: ${{ env.AGENT_KIT }}\n"),
  ],
  [
    1,
    "the install step's output read by another step",
    after(
      "      - name: Copy\n        with:\n          path: ${{ steps.cli.outputs.bin }}\n        uses: a/b@0000000000000000000000000000000000000000\n",
    ),
  ],
  [
    1,
    "the install step's output by a key that is no literal",
    after("      - name: Peek\n        run: echo '${{ steps[inputs.s].outputs.bin }}'\n"),
  ],

  // Rule 2: the first step checks out the default branch, without credentials.
  [
    2,
    "a checkout that is not first",
    edit(CHECKOUT, `      - name: Hello\n        run: echo hi\n${CHECKOUT}`),
  ],
  [
    2,
    "no checkout",
    remove(
      `${CHECKOUT}        with:\n          persist-credentials: false\n          ref: \${{ github.event.repository.default_branch }}\n`,
    ),
  ],
  [2, "another ref", edit("ref: ${{ github.event.repository.default_branch }}", "ref: main")],
  [2, "no ref", remove("          ref: ${{ github.event.repository.default_branch }}\n")],
  [
    2,
    "another repository",
    edit(
      "          persist-credentials: false\n",
      "          persist-credentials: false\n          repository: other/repo\n",
    ),
  ],
  [
    2,
    "a checkout that keeps its credentials",
    edit("persist-credentials: false", "persist-credentials: true"),
  ],
  [2, "persist-credentials not set", remove("          persist-credentials: false\n")],

  // Rule 3: the install step holds a region of its own, no git-archive form, and TRUSTED_SHA.
  [3, "no region", remove(BEGIN).replace(END, "")],
  [
    3,
    "two regions in the install step",
    edit(
      END,
      `${END}${BEGIN.replace("pub-cli", "pub-two")}          true\n${END.replace("pub-cli", "pub-two")}`,
    ),
  ],
  [
    3,
    "a marker in another step's with",
    after(
      '      - uses: actions/github-script@0000000000000000000000000000000000000000\n        with:\n          script: "# generated:cli-resolver:pub-two"\n',
    ),
  ],
  [
    3,
    "a region in another step",
    after(
      `      - name: Other\n        run: |\n${BEGIN.replace("pub-cli", "pub-two")}          true\n${END.replace("pub-cli", "pub-two")}`,
    ),
  ],
  [
    3,
    "a git-archive form",
    edit(BEGIN, `          git archive "$TRUSTED_SHA" -- cli | tar -x -C "$prefix"\n${BEGIN}`),
  ],
  [
    3,
    "a git-archive form over two lines",
    edit(
      BEGIN,
      `          git \\\n            archive "$TRUSTED_SHA" -- cli | tar -x -C "$prefix"\n${BEGIN}`,
    ),
  ],
  [
    3,
    "TRUSTED_SHA in the job's env alone",
    remove(
      "        env:\n          TRUSTED_SHA: ${{ steps.trusted.outputs.sha }}\n        shell: bash\n",
    ).replace(
      "    runs-on: ubuntu-latest\n",
      "    runs-on: ubuntu-latest\n    env:\n      TRUSTED_SHA: ${{ github.sha }}\n",
    ),
  ],
  [
    3,
    "no TRUSTED_SHA",
    edit(
      "          TRUSTED_SHA: ${{ steps.trusted.outputs.sha }}\n",
      "          OTHER_SHA: ${{ steps.trusted.outputs.sha }}\n",
    ),
  ],

  // Rule 4: nothing up to and including the install is given a secret or a write-capable token.
  [
    4,
    "secrets.x in an earlier step",
    edit(TRUSTED, `        env:\n          X: \${{ secrets.X }}\n${TRUSTED}`),
  ],
  [
    4,
    "secrets['x'] in an earlier step",
    edit(TRUSTED, `        env:\n          X: \${{ secrets['x'] }}\n${TRUSTED}`),
  ],
  [
    4,
    "SECRETS.X in upper case",
    edit(TRUSTED, `        env:\n          X: \${{ SECRETS.X }}\n${TRUSTED}`),
  ],
  [
    4,
    "a secret in the earlier step's run",
    edit(TRUSTED, '        run: echo "${{ secrets.X }}"\n'),
  ],
  [
    4,
    "a secret in the checkout's with",
    edit(
      "          persist-credentials: false\n",
      "          persist-credentials: false\n          token: ${{ secrets.X }}\n",
    ),
  ],
  [
    4,
    "a secret in the install step",
    edit(
      "          TRUSTED_SHA: ${{ steps.trusted.outputs.sha }}\n",
      "          TRUSTED_SHA: ${{ steps.trusted.outputs.sha }}\n          NPM_TOKEN: ${{ secrets.NPM_TOKEN }}\n",
    ),
  ],
  [
    4,
    "the App token minted before the install",
    remove(MINT_STEP).replace(INSTALL, `${MINT_STEP}${INSTALL}`),
  ],
  [
    4,
    "a model secret by suffix before the install",
    edit(
      TRUSTED,
      `        env:\n          K: \${{ secrets.AGENT_KIT_DEEP_SCAN_ANTHROPIC_API_KEY }}\n${TRUSTED}`,
    ),
  ],
  [
    4,
    "a secret in the workflow's env",
    edit(
      "permissions:\n  contents: read\njobs:\n",
      "permissions:\n  contents: read\nenv:\n  X: ${{ secrets.X }}\njobs:\n",
    ),
  ],
  [4, "a secret in the job's env", job("    env:\n      X: ${{ secrets.X }}\n")],
  [
    4,
    "container.credentials",
    job(
      "    container:\n      image: ghcr.io/a/b:1\n      credentials:\n        username: u\n        password: ${{ secrets.REGISTRY }}\n",
    ),
  ],
  [
    4,
    "services",
    job(
      "    services:\n      db:\n        image: ghcr.io/a/db:1\n        env:\n          PASSWORD: ${{ secrets.DB }}\n",
    ),
  ],
  [
    4,
    "a job with a write permission",
    edit(JOB_PERMS, "    permissions:\n      contents: read\n      issues: write\n    steps:\n"),
  ],
  [4, "a job at write-all", edit(JOB_PERMS, "    permissions: write-all\n    steps:\n")],
  [
    4,
    "no permissions anywhere",
    edit("permissions:\n  contents: read\njobs:\n", "jobs:\n").replace(JOB_PERMS, "    steps:\n"),
  ],
  [
    4,
    "permissions inherited at write",
    edit(
      "permissions:\n  contents: read\njobs:\n",
      "permissions:\n  contents: write\njobs:\n",
    ).replace(JOB_PERMS, "    steps:\n"),
  ],
  [
    4,
    "permissions from an expression",
    edit(JOB_PERMS, "    permissions: ${{ inputs.perms }}\n    steps:\n"),
  ],
  [
    4,
    "an expression with no end before the install",
    edit(TRUSTED, `        env:\n          X: \${{ secrets.X\n${TRUSTED}`),
  ],
  // A reference with no single name gives every secret, the publisher's too.
  [
    [4, 5],
    "toJSON(secrets) in an earlier step",
    edit(TRUSTED, `        env:\n          ALL: \${{ toJSON(secrets) }}\n${TRUSTED}`),
  ],

  // Rule 5: the publisher's two names in its step's env alone, and no Factory credential name.
  [
    5,
    "no AGENT_KIT_REPORTING_TOKEN",
    remove("          AGENT_KIT_REPORTING_TOKEN: ${{ steps.app.outputs.token }}\n"),
  ],
  [
    5,
    "no AGENT_KIT_TRANSFER_IDENTITIES",
    remove("          AGENT_KIT_TRANSFER_IDENTITIES: ${{ secrets.TRANSFER_IDENTITIES }}\n"),
  ],
  [
    5,
    "the reporting token in the job's env too",
    job("    env:\n      AGENT_KIT_REPORTING_TOKEN: x\n"),
  ],
  [
    5,
    "the identities in the workflow's env too",
    edit("jobs:\n", "env:\n  AGENT_KIT_TRANSFER_IDENTITIES: x\njobs:\n"),
  ],
  [
    5,
    "the reporting token in another step",
    after(
      "      - name: Tell\n        env:\n          AGENT_KIT_REPORTING_TOKEN: ${{ steps.app.outputs.token }}\n        run: ./tell.sh\n",
    ),
  ],
  [
    5,
    "the identities' secret read by another step",
    after(
      "      - name: Tell\n        env:\n          I: ${{ secrets.agent_kit_transfer_identities }}\n        run: ./tell.sh\n",
    ),
  ],
  [
    5,
    "the reporting token in the publish step's run",
    edit(PUBLISH_RUN, `          test -n "$AGENT_KIT_REPORTING_TOKEN"\n${PUBLISH_RUN}`),
  ],
  [5, "GH_TOKEN in the publish step", publishEnv("          GH_TOKEN: x\n")],
  [5, "gh_token in lower case", publishEnv("          gh_token: x\n")],
  [5, "a model secret's name in the publish step", publishEnv("          OPENAI_API_KEY: x\n")],
  [
    5,
    "an AGENT_KIT_*_TOKEN name in the publish step",
    publishEnv("          AGENT_KIT_RECORDS_TOKEN: x\n"),
  ],
  [
    5,
    "AGENT_KIT_APP_PRIVATE_KEY in the publish step",
    publishEnv("          AGENT_KIT_APP_PRIVATE_KEY: x\n"),
  ],
  [5, "a Factory credential name in the job's env", job("    env:\n      GITHUB_TOKEN: x\n")],
  [
    5,
    "a Factory credential name in the job's container env",
    job("    container:\n      image: node:22\n      env:\n        GH_TOKEN: x\n"),
  ],
  [
    5,
    "a Factory credential name in the workflow's env",
    edit("jobs:\n", "env:\n  CLAUDE_CODE_OAUTH_TOKEN: x\njobs:\n"),
  ],
  [5, "the job token in the publish step", publishEnv("          T: ${{ github.token }}\n")],
  [5, "a Factory secret under another name", publishEnv("          T: ${{ secrets.GH_TOKEN }}\n")],
  [5, "toJSON(secrets) in the publish step", publishEnv("          ALL: ${{ toJSON(secrets) }}\n")],
  [
    5,
    "the identities' secret under another name in a later step",
    after(
      "      - name: Debug\n        env:\n          T: ${{ secrets.TRANSFER_IDENTITIES }}\n        run: ./post.sh\n",
    ),
  ],
  [
    5,
    "the identities' secret in another case and form",
    after(
      "      - name: Debug\n        env:\n          T: ${{ secrets['transfer_identities'] }}\n        run: ./post.sh\n",
    ),
  ],
  [
    5,
    "the identities' secret in another job",
    edit(
      "jobs:\n",
      "jobs:\n  other:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ${{ secrets.TRANSFER_IDENTITIES }}\n",
    ),
  ],
  [
    5,
    "the identities' secret under a second key of the publish step",
    publishEnv("          T: ${{ secrets.TRANSFER_IDENTITIES }}\n"),
  ],
  [5, "the job token in the job's env", job("    env:\n      T: ${{ github.token }}\n")],
  [
    5,
    "the job token in the workflow's env",
    edit("jobs:\n", "env:\n  T: ${{ github['token'] }}\njobs:\n"),
  ],
  [
    5,
    "the job token in the job's container",
    job(
      "    container:\n      image: node:22\n      credentials:\n        username: u\n        password: ${{ github.token }}\n",
    ),
  ],
  [
    5,
    "the job token in the job's services",
    job(
      "    services:\n      cache:\n        image: redis:7\n        env:\n          T: ${{ github.token }}\n",
    ),
  ],
  [
    5,
    "toJSON(secrets) in a later step",
    after(
      "      - name: Tell\n        env:\n          ALL: ${{ toJSON(secrets) }}\n        run: ./tell.sh\n",
    ),
  ],

  // Rule 6: no continue-on-error, and no step given a secret under always(), failure() or cancelled().
  [6, "continue-on-error on the job", job("    continue-on-error: true\n")],
  [
    6,
    "continue-on-error on the install step",
    edit("        id: cli\n", "        id: cli\n        continue-on-error: true\n"),
  ],
  [
    6,
    "continue-on-error on the publish step",
    edit("        id: publish\n", "        id: publish\n        continue-on-error: true\n"),
  ],
  [
    6,
    "continue-on-error: false on the publish step",
    edit("        id: publish\n", "        id: publish\n        continue-on-error: false\n"),
  ],
  [
    6,
    "always() on the publish step",
    edit("        id: publish\n", "        id: publish\n        if: always()\n"),
  ],
  [
    6,
    "failure() on the publish step",
    edit("        id: publish\n", "        id: publish\n        if: failure()\n"),
  ],
  [
    6,
    "cancelled() on the publish step",
    edit("        id: publish\n", "        id: publish\n        if: ${{ !cancelled() }}\n"),
  ],
  [
    6,
    "always() on the mint step",
    edit("        id: app\n", "        id: app\n        if: Always ()\n"),
  ],
  [
    6,
    "failure() on a later step given a secret",
    after(
      "      - name: Tell\n        if: failure()\n        env:\n          X: ${{ secrets.NOTE }}\n        run: ./tell.sh\n",
    ),
  ],
  [
    6,
    "cancelled() on a later step given a secret in its run",
    after("      - name: Tell\n        if: cancelled()\n        run: echo ${{ secrets.NOTE }}\n"),
  ],

  [
    6,
    "always() on a later step whose secret cannot be read",
    after(
      '      - name: Tell\n        if: always()\n        env:\n          X: "${{ secrets.X"\n        run: ./tell.sh\n',
    ),
  ],

  // A form the rules cannot read.
  [
    "unreadable",
    "a YAML anchor",
    edit("        env:\n          APP_KEY:", "        env: &keys\n          APP_KEY:"),
  ],
  [
    "unreadable",
    "a value over two lines",
    after(
      "      - name: Tell\n        env:\n          X: a\n            ${{ secrets.NOTE }}\n        run: ./tell.sh\n",
    ),
  ],
  [
    "unreadable",
    "a \\u escape",
    after(
      '      - name: Tell\n        env:\n          X: "\\u0024{{ secrets.NOTE }}"\n        run: ./tell.sh\n',
    ),
  ],
  ["unreadable", "a step that is not a mapping", after("      - ./tell.sh\n")],
];

describe("each clause of the six rules, broken alone", () => {
  for (const [rule, name, text] of BREAKS) {
    const want = [rule].flat().sort();
    it(`rule ${want.join(" and ")}: ${name}`, () => {
      assert.deepEqual(rulesOf(text), want, shows(text));
    });
  }

  it("a job that is not there cannot be read", () => {
    assert.deepEqual(
      publisherJobProblems(PUBLISHER_JOB, "other", []).map((p) => p.rule),
      ["unreadable"],
    );
  });
});

describe("the verifier's check, with the options its own text requires", () => {
  it("passes the command built from the verifier's own list", () => {
    const names = verifierCheckOptions();
    assert.ok(names.length > 0);
    const options = names.map((name) => {
      assert.ok(Object.hasOwn(CHECK_VALUES, name), `a value for --${name}`);
      return ` --${name} "${CHECK_VALUES[name]}"`;
    });
    assert.deepEqual(rulesOf(after(checkStep(options.join("")))), []);
  });

  it("fails the same command with any one of those options left out", () => {
    const names = verifierCheckOptions();
    for (const left of names) {
      const options = names
        .filter((n) => n !== left)
        .map((n) => ` --${n} "${CHECK_VALUES[n]}"`)
        .join("");
      assert.deepEqual(rulesOf(after(checkStep(options))), [1], left);
    }
  });
});

// The three places where a job may name the reporting policy or write the
// version, and the declaration of the identities' secret.
const POLICY = '--policy-file "$GITHUB_WORKSPACE/.github/agent-kit/reporting-policy.json"';
const VERSION_LINE = '          "$prefix/bin/agent-kit" --version\n';
const KIT_LINE = '          "$prefix/bin/agent-kit" --version > "$RUNNER_TEMP/kit-version"\n';
const SHOW =
  'git show "$TRUSTED_SHA:.github/agent-kit/reporting-policy.json" > "$RUNNER_TEMP/admitted-policy.json"';
const OWN_POLICY = '--policy-file "$RUNNER_TEMP/policy.json"';
const policyOption = (option) => edit(OWN_POLICY, option);
const factsStep = (run, id = "facts") =>
  edit(
    MINT,
    `      - name: Write the facts\n        id: ${id}\n        run: |\n          set -e\n${run
      .split("\n")
      .map((l) => `          ${l}\n`)
      .join("")}          true\n${MINT}`,
  );
const DECLARED = "      AGENT_KIT_TRANSFER_IDENTITIES:\n        required: false\n";
const called = (secrets, more = "") =>
  edit(
    "  workflow_dispatch:\n",
    `  workflow_call:\n${more}    secrets:\n${secrets}`,
    PUBLISHER_JOB.replaceAll(
      "secrets.TRANSFER_IDENTITIES",
      "secrets.AGENT_KIT_TRANSFER_IDENTITIES",
    ),
  );

describe("the exceptions, each in its exact form", () => {
  for (const [name, text] of [
    ["the policy of the checkout, in the publisher's command", policyOption(POLICY)],
    ["the line of the facts step", factsStep(SHOW)],
    ["the version written to a file", edit(VERSION_LINE, KIT_LINE)],
    ["the declaration of the identities", called(DECLARED)],
    [
      "a declaration with a description",
      called(DECLARED.replace("required", 'description: "Opens it."\n        required')),
    ],
    [
      "all of them",
      factsStep(SHOW)
        .replace(OWN_POLICY, POLICY)
        .replace(VERSION_LINE, KIT_LINE)
        .replaceAll("secrets.TRANSFER_IDENTITIES", "secrets.AGENT_KIT_TRANSFER_IDENTITIES")
        .replace("  workflow_dispatch:\n", `  workflow_call:\n    secrets:\n${DECLARED}`),
    ],
  ]) {
    it(`passes with ${name}`, () => assert.deepEqual(rulesOf(text), [], shows(text)));
  }
});

const NEAR_MISSES = [
  [1, "another file of the folder", policyOption(POLICY.replace("reporting-policy", "policy"))],
  [1, "the policy without the workspace", policyOption(POLICY.replace("$GITHUB_WORKSPACE/", ""))],
  [1, "the policy not quoted", policyOption(POLICY.replaceAll('"', ""))],
  [1, "the policy with `=`", policyOption(POLICY.replace(" ", "="))],
  [1, "the policy given twice", policyOption(`${POLICY} ${POLICY}`)],
  [1, "the policy as another option", policyOption(POLICY.replace("policy-file", "receipt"))],
  [1, "the policy after another option", policyOption(`--tool x ${POLICY}`)],
  [1, "a longer path", policyOption(`${POLICY}.old`)],
  [1, "the policy in the step's env", publishEnv(`          POLICY: ${POLICY.split(" ")[1]}\n`)],
  [
    1,
    "the policy named once more in the publish step",
    edit(PUBLISH_RUN, `          cat ${POLICY.split(" ")[1]}\n${PUBLISH_RUN}`).replace(
      OWN_POLICY,
      POLICY,
    ),
  ],
  [
    1,
    "the policy's option in a command that is an argument",
    edit(PUBLISH_RUN, `          echo \\\n${PUBLISH_RUN}`).replace(OWN_POLICY, POLICY),
  ],
  [
    1,
    "the policy's option once more in an `echo`",
    `${policyOption(POLICY)}          echo x security publish ${POLICY}\n`,
  ],
  [
    1,
    "the policy's option in a step that does not hold the CLI's path",
    after(`      - name: Again\n        run: |\n          "$OTHER" security publish ${POLICY}\n`),
  ],
  [1, "the facts line in another step", factsStep(SHOW, "other")],
  [1, "the facts line twice", factsStep(`${SHOW}\n${SHOW}`)],
  [1, "the facts line with another commit", factsStep(SHOW.replace("TRUSTED_SHA", "HEAD_SHA"))],
  [1, "the facts line to another file", factsStep(SHOW.replace("admitted-policy", "policy"))],
  [1, "the facts line with more on it", factsStep(`${SHOW} || true`)],
  [1, "the facts line as an argument", factsStep(`echo \\\n${SHOW}`)],
  [1, "the facts line split", factsStep(SHOW.replace(" > ", " \\\n> "))],
  [1, "a comment that names the CLI beside it", factsStep(`# agent-kit\n${SHOW}`)],
  [1, "another line of the facts step that names the CLI", factsStep(`${SHOW}\nagent-kit doctor`)],
  [1, "the facts line in the install step", edit(BEGIN, `          ${SHOW}\n${BEGIN}`)],
  [1, "the version to another file", edit(VERSION_LINE, KIT_LINE.replace("kit-version", "v"))],
  [1, "the version appended", edit(VERSION_LINE, KIT_LINE.replace(" > ", " >> "))],
  [1, "the version with more on its line", edit(VERSION_LINE, KIT_LINE.replace("\n", "; true\n"))],
  [
    1,
    "the version written by a later step",
    after(`      - name: Again\n        run: |\n${KIT_LINE}`),
  ],
  [5, "a required declaration", called(DECLARED.replace("false", "true"))],
  [5, "a quoted `false`", called(DECLARED.replace("false", '"false"'))],
  [5, "a declaration without `required`", called(DECLARED.replace(/ +required.*\n/, ""))],
  [5, "a declaration in another case", called(DECLARED.toLowerCase())],
  [5, "two declarations", called(`${DECLARED}${DECLARED}`)],
  [
    5,
    "a second one in another case",
    called(`${DECLARED}      Agent_Kit_Transfer_Identities:\n        required: false\n`),
  ],
  [
    5,
    "the name in its own description",
    called(
      DECLARED.replace("required", "description: AGENT_KIT_TRANSFER_IDENTITIES\n        required"),
    ),
  ],
  [
    5,
    "an input of that name",
    called("      OTHER:\n        required: false\n", `    inputs:\n${DECLARED}`),
  ],
  [
    5,
    "an output of that name",
    called(DECLARED, "    outputs:\n      AGENT_KIT_TRANSFER_IDENTITIES:\n        value: x\n"),
  ],
  [
    5,
    "a declaration of the reporting token",
    called(`${DECLARED}      AGENT_KIT_REPORTING_TOKEN:\n        required: false\n`),
  ],
];

describe("what is near an exception", () => {
  for (const [rule, name, text] of NEAR_MISSES) {
    it(`rule ${rule}: ${name}`, () => assert.deepEqual(rulesOf(text), [rule], shows(text)));
  }
});

// The confidential workflow's own `publish` job, with the resolver's three
// kinds of text at its install and at its two checks.
describe("the regions that check the installed package", () => {
  const TREE = readFileSync(
    new URL("../.github/workflows/security-confidential-reusable.yml", import.meta.url),
    "utf8",
  );
  const [INSTALLS, FIRST, LAST] = ["cli", "before", "after"].map(
    (end) => `security-confidential-publish-${end}`,
  );
  const marker = (name, close = "") => `          # ${close}generated:cli-resolver:${name}\n`;
  const bodyOf = (text, name) =>
    text.slice(text.indexOf(marker(name)) + marker(name).length, text.indexOf(marker(name, "/")));
  const withBody = (text, name, body) => {
    const [open, close] = [marker(name), marker(name, "/")];
    assert.equal(text.split(open).length, 2);
    return text.slice(0, text.indexOf(open) + open.length) + body + text.slice(text.indexOf(close));
  };
  const candidate = (folder = "candidates/one") => ({
    mode: "candidate",
    candidate: folder,
    manifest_sha256: SUM,
    verifier_blobs: Object.fromEntries(VERIFIER_FILES.map((f, i) => [f, String(i).repeat(40)])),
  });
  const CANDIDATE = [FIRST, LAST].reduce(
    (text, name) => withBody(text, name, render(TEMPLATES["candidate-check"], candidate())),
    withBody(TREE, INSTALLS, render(TEMPLATES.candidate, candidate())),
  );
  const HELD = [INSTALLS, FIRST, LAST].reduce(
    (text, region) => withBody(text, region, render(TEMPLATES.held, { mode: "held", region })),
    TREE,
  );
  const problems = (text, checks = [FIRST, LAST]) =>
    publisherJobProblems(text, "publish", checks).map((p) => p.rule);
  const blocks = (text) => text.split(/(?=^ {6}- )/m);
  const at = (text, name) => blocks(text).findIndex((b) => b.includes(marker(name)));

  for (const [name, text] of Object.entries({
    "a release": TREE,
    "a candidate": CANDIDATE,
    "every region held": HELD,
  })) {
    it(`has no problem with ${name}`, () => assert.deepEqual(problems(text), []));
  }

  const MISSES = {
    "a byte more in a check": (t, r) => withBody(t, r, bodyOf(t, r).replace("rm -rf", "rm  -rf")),
    "a byte less in a check": (t, r) => withBody(t, r, bodyOf(t, r).replace("rm -rf", "rm -r")),
    "a line more in a check": (t, r) => withBody(t, r, `${bodyOf(t, r)}          true\n`),
    "a line less in a check": (t, r) =>
      withBody(t, r, bodyOf(t, r).replace('          cd "$RUNNER_TEMP"\n', "")),
    "`|| true` after the verifier": (t, r) =>
      withBody(t, r, bodyOf(t, r).replace(/\n$/, " || true\n")),
    "a check of another prefix": (t, r) =>
      withBody(t, r, bodyOf(t, r).replace("/agent-kit-cli", "/agent-kit-two")),
    "an empty check": (t, r) => withBody(t, r, ""),
    "the install's text in a check": (t, r) => withBody(t, r, bodyOf(t, INSTALLS)),
    "another region's held text in a check": (t, r) =>
      withBody(t, r, render(TEMPLATES.held, { mode: "held", region: "other-check" })),
    "a line before the region": (t, r) => t.replace(marker(r), `          true\n${marker(r)}`),
    "`set +e` before the region": (t, r) => t.replace(marker(r), `          set +e\n${marker(r)}`),
    "no `set` line": (t, r) => t.replace(`          set -euo pipefail\n${marker(r)}`, marker(r)),
    "a line before the `set` line": (t, r) => {
      const opens = `          set -euo pipefail\n${marker(r)}`;
      return t.replace(opens, `          true\n${opens}`);
    },
    "a weaker `set` line": (t, r) =>
      t.replace(`          set -euo pipefail\n${marker(r)}`, `          set -eu\n${marker(r)}`),
    "the output line before the region": (t, r) =>
      t.replace(marker(r), `          echo "checked=true" >> "$GITHUB_OUTPUT"\n${marker(r)}`),
    "a line after the region": (t, r) =>
      t.replace(marker(r, "/"), `${marker(r, "/")}          "$KIT" doctor\n`),
    "another output after the region": (t, r) =>
      t.replace(marker(r, "/"), `${marker(r, "/")}          echo "bin=x" >> "$GITHUB_OUTPUT"\n`),
    "a second region in the step": (t, r) =>
      t.replace(
        marker(r, "/"),
        `${marker(r, "/")}${marker("other-check")}${bodyOf(t, r)}${marker("other-check", "/")}`,
      ),
    "a check before the install": (t, r) => {
      const all = blocks(t);
      const [step] = all.splice(at(t, r), 1);
      all.splice(at(t, INSTALLS), 0, step);
      return all.join("");
    },
    "a check in the install's step": (t, r) =>
      t.replace(
        marker(INSTALLS, "/"),
        `${marker(INSTALLS, "/")}${marker("other-check")}${bodyOf(t, r)}${marker("other-check", "/")}`,
      ),
    "no install": (t) => blocks(t).toSpliced(at(t, INSTALLS), 1).join(""),
    "a second install": (t) => {
      const step = blocks(t)[at(t, INSTALLS)].replaceAll(INSTALLS, "other-cli");
      return blocks(t)
        .toSpliced(at(t, INSTALLS) + 1, 0, step)
        .join("");
    },
  };
  for (const [name, change] of Object.entries(MISSES)) {
    it(`rule 3: ${name}`, () => {
      for (const text of [TREE, CANDIDATE]) {
        for (const region of [FIRST, LAST]) {
          const now = change(text, region);
          assert.notEqual(now, text);
          assert.deepEqual(problems(now), [3], region);
        }
      }
    });
  }

  it("rule 3: with every region held, a check before the install", () => {
    for (const region of [FIRST, LAST]) {
      const now = MISSES["a check before the install"](HELD, region);
      assert.deepEqual(problems(now), [3], region);
    }
  });

  it("rule 3: a region that the inventory does not list as a check", () => {
    for (const text of [TREE, CANDIDATE, HELD]) {
      for (const checks of [[], [FIRST], [LAST], undefined]) {
        assert.deepEqual(
          publisherJobProblems(text, "publish", checks).map((p) => p.rule),
          [3],
        );
      }
      assert.deepEqual(problems(text, [INSTALLS, FIRST, LAST]), [3]);
    }
  });

  it("rule 3: a check's text in the install's region, also beside the words of a held one", () => {
    for (const text of [TREE, CANDIDATE]) {
      assert.deepEqual(problems(withBody(text, INSTALLS, bodyOf(text, FIRST))), [3]);
    }
    const named = render(TEMPLATES["candidate-check"], candidate("candidates/region-held"));
    assert.deepEqual(problems(withBody(CANDIDATE, INSTALLS, named)), [3]);
  });

  it("rule 3: a candidate's check whose folder is not the same throughout", () => {
    const body = bodyOf(CANDIDATE, FIRST).replace("candidates/one", "candidates/two");
    assert.deepEqual(problems(withBody(CANDIDATE, FIRST, body)), [3]);
  });

  it("rule 1: a check's step that is given the installed CLI", () => {
    const [step] = blocks(TREE).slice(at(TREE, FIRST));
    const given = step.replace(
      "        env:\n",
      "        env:\n          KIT: ${{ steps.cli.outputs.bin }}\n",
    );
    assert.deepEqual(problems(TREE.replace(step, given)), [1]);
  });

  it("rule 6: a check that may fail", () => {
    for (const region of [FIRST, LAST]) {
      const step = blocks(TREE)[at(TREE, region)];
      const may = step.replace("        env:\n", "        continue-on-error: true\n        env:\n");
      assert.deepEqual(problems(TREE.replace(step, may)), [6]);
    }
  });
});

describe("Factory credential names, as the publisher's step 2 gives them", () => {
  for (const name of [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "AGENT_KIT_APP_PRIVATE_KEY",
    "ANTHROPIC_API_KEY",
    "AGENT_KIT_DEEP_SCAN_CLAUDE_CODE_OAUTH_TOKEN",
    "github_token",
  ]) {
    it(`${name} is one`, () => assert.equal(isFactoryCredentialName(name), true));
  }
  for (const name of [
    "AGENT_KIT_REPORTING_TOKEN",
    "AGENT_KIT_TRANSFER_IDENTITIES",
    "AGENT_KIT_FACTORY_DAILY_TOKENS",
    "APP_KEY",
  ]) {
    it(`${name} is not one`, () => assert.equal(isFactoryCredentialName(name), false));
  }
});
