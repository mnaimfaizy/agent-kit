// A runner for the steps of the confidential audit workflow that install and
// check the CLI: a real repository whose trusted commit holds a made-up
// approval set, the real verifier, and an `npm` that serves a made-up archive
// for `npm pack` and hands `npm install` to the real npm, which works offline.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { makeClone, setOf } from "./release-approval-fixtures.mjs";
import {
  WORKFLOW,
  kept,
  parseWorkflow,
  readFile,
  repository,
  runStep,
  runner,
  standIn,
} from "./security-confidential-fixtures.mjs";
import { runJob } from "./security-confidential-run.mjs";
import {
  SKIP as VERIFIER_SKIP,
  craftedRelease,
  dummyCredential,
  realTool,
} from "./verify-cli-package-fixtures.mjs";

export const SKIP = VERIFIER_SKIP;
export const SET = ".github/agent-kit/approved-release";
export const JOBS = ["audit", "publish"];
/** The name and the version that the workflow pins. */
export const [, NAME, PIN] = /^ *pinned="(@[^@"]+)@([^"]+)"$/m.exec(readFile(WORKFLOW));

// The made-up package's one command.
const COMMAND = "bin/agent-kit.mjs";
/** The files of the package that npm may make executable. */
export const BINS = [`package/${COMMAND}`];

/** A made-up package of the pinned name and version, whose command prints its version. */
export const packageFiles = (version = PIN) => ({
  "package/package.json": {
    text: JSON.stringify({
      name: NAME,
      version,
      type: "module",
      bin: { "agent-kit": COMMAND },
      engines: { node: ">=22" },
    }),
  },
  [BINS[0]]: {
    text: `#!/usr/bin/env node\nconsole.log(${JSON.stringify(version)});\n`,
    mode: 0o755,
  },
  "package/src/one.mjs": { text: "export const one = 1;\n" },
});

/** A clone with a made-up release in it, whose approval set `setWith` gives. */
export function madeUpRelease() {
  const clone = makeClone();
  const made = craftedRelease(clone.root, packageFiles(), { bins: BINS });
  /** The set's files, changed as `setOf` does. */
  const setWith = ({ identity, approval, files } = {}) =>
    setOf(clone, {
      identity: (value) => {
        const { product, archive, archive_expected, archive_transformations } = structuredClone(
          made.release,
        );
        Object.assign(value, { product, archive, archive_expected, archive_transformations });
        value.tag = `v${PIN}`;
        identity?.(value);
      },
      approval: (value) => {
        value.product.version = PIN;
        approval?.(value);
      },
      files,
    });
  return { clone, archive: made.archive, setWith };
}

/** The files of a set, by their paths in the repository. */
export const inSet = (files) =>
  Object.fromEntries(Object.entries(files).map(([path, bytes]) => [`${SET}/${path}`, bytes]));

/**
 * A runner whose trusted commit holds `files` below the approval set's folder,
 * or the files of `tree`. `pack` is the script of `npm pack`, with the folder
 * it writes to as `$5`; `npmAfter` runs after each `npm install`, whose prefix
 * is `$4`. `arrange` changes the checkout before its commit.
 */
export function place(files, { archive, pack, npmAfter = "true", arrange, tree } = {}) {
  const at = runner();
  const repo = repository(at);
  repo.commit({ "README.md": "made up\n" });
  const all = tree ?? inSet(files);
  for (const [path, bytes] of Object.entries(all)) {
    if (bytes === null || bytes === undefined) delete all[path];
  }
  if (arrange) {
    repo.commit(all);
    arrange(join(at.work, SET));
  }
  const sha = repo.commit(arrange ? {} : all);
  // The verifier takes for npm only a program below npm's own package.json.
  writeFileSync(join(at.root, "package.json"), '{"name":"npm","version":"0.0.0-made-up"}');
  const calls = join(at.root, "calls");
  standIn(
    at,
    "npm",
    [
      `printf '%s|%s\\n' "$PWD" "$*" >> '${calls}'`,
      'if [ "$1" = pack ]; then',
      pack ?? `cp '${archive}' "$5/made-up.tgz"`,
      "else",
      `'${realTool("npm")}' "$@" || exit 1`,
      npmAfter,
      "fi",
    ].join("\n"),
  );
  return {
    at,
    sha,
    ...repo,
    prefix: join(at.temp, "agent-kit-cli"),
    calls: () => (kept(calls) ?? "").split("\n").filter(Boolean),
    packs: () => (kept(calls) ?? "").split("\n").filter((line) => line.includes("|pack ")),
  };
}

// The steps that use the CLI and hold a secret, which a stand-in replaces.
const USES = {
  audit: ["Mark the audit as launching", "Run the sealed security audit (agent-kit stage audit)"],
  publish: ["Mint the reporting token", "Deliver the report"],
};
const OWN = ["cli", "before", "after"];

/**
 * Runs the install, the checks and the steps between them, as the job `job` of
 * `workflow` orders and conditions them. In the place of the steps that hold a
 * secret, a stand-in reads a dummy one. `between` changes something before the
 * step with an id, or before the secret for `use`.
 */
export function runChecked(where, job, { workflow = parseWorkflow(), between = {} } = {}) {
  const { at, sha } = where;
  const secret = dummyCredential();
  const read = join(at.root, "secret-read");
  const steps = workflow.jobs[job].steps
    .filter((step) => OWN.includes(step.id) || USES[job].includes(step.name))
    .map((step) =>
      OWN.includes(step.id)
        ? step
        : { name: step.name, env: { AGENT_KIT: "${{ steps.cli.outputs.bin }}" } },
    );
  assert.deepEqual(
    steps.map((step) => step.id ?? "use"),
    ["cli", "before", "use", "use", "after"],
  );
  const given = [];
  const ran = {};
  const act = (step, { env }) => {
    const id = step.id ?? "use";
    if (id === "use") {
      given.push(env.AGENT_KIT);
      if (given.length === 1) between.use?.(where);
      const use = { shell: "bash", run: `printf '%s' "$SECRET" > '${read}'` };
      assert.equal(runStep(at, use, { SECRET: secret }).code, 0);
      return {};
    }
    between[id]?.(where);
    assert.deepEqual(env, { TRUSTED_SHA: sha });
    const run = runStep(at, step, env);
    ran[id] = run;
    return { outcome: run.code === 0 ? "success" : "failure", outputs: run.outputs, log: run.log };
  };
  const { result } = runJob({ jobs: { [job]: { steps, outputs: {} } } }, job, {
    context: { needs: {}, github: { sha } },
    outputsOf: { cli: ["bin"], before: [], after: ["checked"] },
    act,
  });
  const got = kept(read);
  assert.ok(got === null || got === secret);
  return { result, ...ran, secretRead: got !== null, given };
}

/** What a run says when the approval set is refused, or null. */
export const refusalOf = (run) =>
  /^refused: approved-release: (.*)$/m.exec(run?.log ?? "")?.[1] ?? null;

/** Checks that a job stopped at its install, before any secret and any use. */
export function expectStopped(ran) {
  assert.equal(ran.result, "failure");
  assert.notEqual(ran.cli.code, 0);
  assert.deepEqual(ran.cli.outputs, {}, "no later step gets a path");
  assert.equal(ran.before, undefined);
  assert.equal(ran.secretRead, false);
  assert.deepEqual(ran.given, []);
  assert.notEqual(ran.after.code, 0);
  assert.deepEqual(ran.after.outputs, {});
}

/** Checks that a job went to its end, with both checks passed. */
export function expectPassed(ran, { prefix }) {
  for (const id of OWN) assert.equal(ran[id].code, 0, `${id}: ${ran[id].log}`);
  assert.equal(ran.result, "success");
  assert.equal(ran.secretRead, true);
  const bin = `${prefix}/bin/agent-kit`;
  assert.deepEqual(ran.given, [bin, bin]);
  assert.deepEqual(ran.cli.outputs, { bin });
  assert.deepEqual(ran.before.outputs, {});
  assert.deepEqual(ran.after.outputs, { checked: "true" });
}
