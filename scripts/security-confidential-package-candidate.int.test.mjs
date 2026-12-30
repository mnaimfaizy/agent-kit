// A candidate at all six regions of the confidential audit workflow, as the
// resolver writes them for one admission, run as the jobs run them: the
// install, the two checks, a changed install, and a snapshot that differs.

import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import { scratchFolder } from "./release-approval-fixtures.mjs";
import { WORKFLOW, kept, readFile } from "./security-confidential-fixtures.mjs";
import {
  JOBS,
  NAME,
  SKIP,
  expectPassed,
  expectStopped,
  place,
  runChecked,
} from "./security-confidential-package-fixtures.mjs";
import { TEMPLATES, VERIFIER_FILES, regionsOf, render } from "./cli-resolver.mjs";
import { buildCandidate } from "./verify-cli-package-fixtures.mjs";
import { git } from "./candidate-manifest-fixtures.mjs";

const FOLDER = "candidates/one";
const ROOT = new URL("..", import.meta.url);

function madeUpCandidate() {
  const root = scratchFolder();
  const made = buildCandidate(root, {
    pkg: { name: NAME, bin: { "agent-kit": "bin/x.mjs" } },
    files: { "cli/src/one.mjs": "export const one = 1;\n" },
  });
  const tree = {
    [`${FOLDER}/manifest.json`]: readFileSync(made.expected),
    [`${FOLDER}/cli.tgz`]: readFileSync(made.archive),
  };
  const blobs = {};
  for (const path of VERIFIER_FILES) {
    tree[`${FOLDER}/verifier/${path}`] = readFileSync(new URL(path, ROOT));
    blobs[path] = git(made.repo, ["hash-object", "--stdin"], {
      input: tree[`${FOLDER}/verifier/${path}`],
    }).trim();
  }
  const identity = {
    mode: "candidate",
    candidate: FOLDER,
    manifest_sha256: made.digest,
    verifier_blobs: blobs,
  };
  let text = readFile(WORKFLOW);
  let count = 0;
  for (const { name } of regionsOf(WORKFLOW, text)) {
    const [open, close] = ["", "/"].map((c) => `          # ${c}generated:cli-resolver:${name}\n`);
    const template = TEMPLATES[name.endsWith("-cli") ? "candidate" : "candidate-check"];
    const from = text.indexOf(open) + open.length;
    text = text.slice(0, from) + render(template, identity) + text.slice(text.indexOf(close));
    count += 1;
  }
  assert.equal(count, 6);
  return { tree, workflow: parseYamlSubset(text) };
}

const { tree, workflow } = SKIP ? {} : madeUpCandidate();
const placed = (change = {}) => place(null, { tree: { ...tree, ...change } });

describe("a candidate at the six regions", { skip: SKIP }, () => {
  it("is installed and checked twice in each job, and nothing is fetched", () => {
    for (const job of JOBS) {
      const where = placed();
      expectPassed(runChecked(where, job, { workflow }), where);
      assert.deepEqual(where.packs(), []);
      assert.equal(where.calls().length, 1);
    }
  });

  it("is found changed at each of the four checks", () => {
    for (const job of JOBS) {
      for (const id of ["before", "after"]) {
        const where = placed();
        const change = () =>
          appendFileSync(join(where.prefix, `lib/node_modules/${NAME}/src/one.mjs`), "\n");
        const ran = runChecked(where, job, { workflow, between: { [id]: change } });
        assert.equal(ran.result, "failure");
        assert.equal(ran.secretRead, id === "after");
        assert.deepEqual(ran.after.outputs, {});
        assert.match(ran[id].log, /^refused: /);
      }
    }
  });

  it("is refused at the install and at the check when its snapshot differs", () => {
    const paths = [
      `${FOLDER}/manifest.json`,
      ...VERIFIER_FILES.map((p) => `${FOLDER}/verifier/${p}`),
    ];
    paths.forEach((path, i) => {
      for (const bytes of [null, Buffer.concat([tree[path], Buffer.from("\n")])]) {
        expectStopped(runChecked(placed({ [path]: bytes }), JOBS[i % 2], { workflow }));
      }
    });
  });

  it("is checked with the snapshot's verifier, not with an earlier copy", () => {
    for (const job of JOBS) {
      const where = placed();
      const mark = join(where.at.root, "mark");
      const spoil = ({ at }) => {
        for (const folder of ["package-verifier", "package-check/verifier"]) {
          try {
            writeFileSync(
              join(at.temp, folder, "scripts/verify-cli-package.mjs"),
              `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(mark)}, "");\n`,
            );
          } catch (e) {
            // Before the first check, only the install's copy is there.
            assert.equal(e.code, "ENOENT");
          }
        }
      };
      const more = join(where.at.temp, "package-check/more");
      const after = (place) => {
        spoil(place);
        writeFileSync(more, "");
      };
      const between = { before: spoil, after };
      expectPassed(runChecked(where, job, { workflow, between }), where);
      assert.equal(kept(mark), null);
      assert.equal(kept(more), null);
    }
  });
});
