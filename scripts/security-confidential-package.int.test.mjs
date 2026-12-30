// The install and the two checks of each job of the confidential audit
// workflow, run as written with a right approval set: what is fetched and
// from where, what the verifier refuses, that nothing of a set runs before its
// digest was compared, and that a changed install is found before the next use.

import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { sha256 } from "./release-approval-fixtures.mjs";
import { kept, runStep, parseWorkflow } from "./security-confidential-fixtures.mjs";
import {
  JOBS,
  NAME,
  PIN,
  SKIP,
  expectPassed,
  expectStopped,
  madeUpRelease,
  packageFiles,
  place,
  refusalOf,
  runChecked,
} from "./security-confidential-package-fixtures.mjs";
import { craftedRelease } from "./verify-cli-package-fixtures.mjs";

const { clone, archive, setWith } = SKIP ? {} : madeUpRelease();
const VERIFIER = "verifier/scripts/verify-cli-package.mjs";
const marking = (mark) =>
  `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(mark)}, "ran");\n`;

describe("the fetch and the install", { skip: SKIP }, () => {
  it("take the pinned release alone, from outside the checkout", () => {
    for (const job of JOBS) {
      const where = place(setWith(), { archive });
      writeFileSync(join(where.at.work, ".npmrc"), "registry=https://example.invalid/\n");
      expectPassed(runChecked(where, job), where);
      const { temp } = where.at;
      const [pack, install, ...more] = where.calls();
      assert.equal(
        pack,
        `${temp}|pack --ignore-scripts --silent --pack-destination ${temp}/package-archive ${NAME}@${PIN}`,
      );
      assert.ok(install.includes(`|install --global --prefix ${where.prefix} `));
      assert.ok(install.includes(" --ignore-scripts"));
      assert.deepEqual(more, []);
      if (job === "publish") assert.equal(kept(join(temp, "kit-version")), `${PIN}\n`);
    }
  });

  for (const [name, pack] of Object.entries({
    "`npm pack` fails": "exit 1",
    "`npm pack` fails after it wrote a file": `cp '${archive}' "$5/made-up.tgz"; exit 1`,
    "no file came": "true",
    "two files came": `cp '${archive}' "$5/a.tgz"; cp '${archive}' "$5/b.tgz"`,
    "a hidden file came with it": `cp '${archive}' "$5/a.tgz"; touch "$5/.b"`,
    "a folder came": `mkdir "$5/a.tgz"`,
  })) {
    it(`are refused when ${name}`, () => {
      for (const job of JOBS) {
        const where = place(setWith(), { archive, pack });
        const ran = runChecked(where, job);
        expectStopped(ran);
        assert.equal(ran.cli.log, "refused: approved-release: fetch\n");
        assert.equal(where.calls().length, 1);
        assert.ok(!existsSync(join(where.prefix, "bin")));
      }
    });
  }

  it("refuse another archive, whatever the registry and the package say of it", () => {
    const files = packageFiles();
    files["package/src/one.mjs"].text = "export const one = 2;\n";
    const other = craftedRelease(clone.root, files, { bins: ["package/bin/agent-kit.mjs"] });
    files["package/expected.json"] = { text: other.bytes.toString("base64").slice(0, 9) };
    files["package/approval.json"] = { text: setWith()["approval.json"].toString() };
    const claiming = craftedRelease(clone.root, files, { bins: ["package/bin/agent-kit.mjs"] });
    for (const [i, made] of [other, claiming].entries()) {
      const { sha512 } = made.release.archive;
      const where = place(setWith(), {
        pack: `cp '${made.archive}' "$5/made-up.tgz"; printf '[{"integrity":"${sha512}","shasum":"${made.release.archive.sha256}"}]\\n'`,
      });
      const ran = runChecked(where, JOBS[i]);
      expectStopped(ran);
      assert.match(ran.cli.log, /^refused: archive/);
      assert.equal(where.calls().length, 1, "npm installs nothing");
    }
  });

  it("give no path when the verifier refuses what npm wrote", () => {
    for (const job of JOBS) {
      const where = place(setWith(), { archive, npmAfter: `echo more > "$4/lib/more"` });
      const ran = runChecked(where, job);
      expectStopped(ran);
      assert.match(ran.cli.log, /^refused: installed/);
      assert.ok(existsSync(join(where.prefix, "bin/agent-kit")), "npm wrote its files");
      assert.equal(refusalOf(ran.after), null);
      assert.match(ran.after.log, /^refused: installed/);
    }
  });

  it("find a folder that is there already, and take nothing from it", () => {
    for (const [i, name] of ["agent-kit-cli", "package-check", "package-archive"].entries()) {
      const where = place(setWith(), { archive });
      mkdirSync(join(where.at.temp, name));
      const ran = runChecked(where, JOBS[i % 2]);
      expectStopped(ran);
      assert.deepEqual(where.calls(), []);
    }
  });
});

describe("the verifier files of the set", { skip: SKIP }, () => {
  it("leave no mark before their digest was compared, and one after", () => {
    for (const [i, path] of [VERIFIER, "verifier/cli/src/harness/custom/schema.mjs"].entries()) {
      const mark = join(clone.root, `mark-${i}`);
      const text = Buffer.concat([
        Buffer.from(
          marking(mark)
            .replaceAll("writeFileSync", "put")
            .replace("{ put }", "{ writeFileSync as put }"),
        ),
        Buffer.from(
          setWith()
            [path].toString()
            .replace(/^#!.*\n/, ""),
        ),
      ]);
      for (const job of JOBS) {
        const ran = runChecked(place(setWith({ files: { [path]: text } }), { archive }), job);
        expectStopped(ran);
        for (const id of ["cli", "after"]) assert.equal(refusalOf(ran[id]), `digest: ${path}`);
        assert.equal(kept(mark), null);
      }
      const approval = (a) => {
        a.verifier.files.find((f) => `verifier/${f.path}` === path).sha256 = sha256(text);
      };
      const where = place(setWith({ approval, files: { [path]: text } }), { archive });
      expectPassed(runChecked(where, "audit"), where);
      assert.equal(kept(mark), "ran");
    }
  });

  it("come from the trusted commit at each check, not from an earlier copy", () => {
    for (const job of JOBS) {
      const where = place(setWith(), { archive });
      const mark = join(where.at.root, "mark");
      const spoil = ({ at }) => {
        const top = join(at.temp, "package-check");
        assert.ok(existsSync(join(top, VERIFIER)));
        writeFileSync(join(top, VERIFIER), marking(mark));
        writeFileSync(join(top, "expected.json"), "{}");
        writeFileSync(join(top, "approval.json"), "{}");
        writeFileSync(join(top, "more"), "");
      };
      const between = { before: spoil, after: spoil };
      expectPassed(runChecked(where, job, { between }), where);
      assert.equal(kept(mark), null);
      assert.ok(!existsSync(join(where.at.temp, "package-check/more")));
    }
  });
});

const PACKAGE = `lib/node_modules/${NAME}`;
const CHANGES = {
  "one byte of a file": (p) => appendFileSync(join(p, PACKAGE, "src/one.mjs"), "\n"),
  "a file added to the package": (p) => writeFileSync(join(p, PACKAGE, "src/two.mjs"), ""),
  "a file added to the prefix": (p) => writeFileSync(join(p, "more"), ""),
  "a file removed": (p) => rmSync(join(p, PACKAGE, "src/one.mjs")),
  "a file with its execute bit": (p) => chmodSync(join(p, PACKAGE, "src/one.mjs"), 0o755),
  "a command added": (p) => symlinkSync("agent-kit", join(p, "bin/more")),
  "the command in another place": (p) => {
    rmSync(join(p, "bin/agent-kit"));
    symlinkSync("../more", join(p, "bin/agent-kit"));
  },
  "the whole install removed": (p) => rmSync(p, { recursive: true }),
};

describe("an install changed after it", { skip: SKIP }, () => {
  for (const job of JOBS) {
    for (const [name, change] of Object.entries(CHANGES)) {
      it(`${job}, ${name}: no later use, and no word that it was checked`, () => {
        const early = place(setWith(), { archive });
        const first = runChecked(early, job, { between: { before: () => change(early.prefix) } });
        assert.equal(first.cli.code, 0);
        assert.equal(first.before.code, 1);
        assert.equal(refusalOf(first.before), null);
        assert.match(first.before.log, /^refused: /);
        assert.deepEqual([first.secretRead, first.given], [false, []]);
        assert.deepEqual(first.after.outputs, {});
        assert.equal(first.result, "failure");

        const late = place(setWith(), { archive });
        const last = runChecked(late, job, { between: { after: () => change(late.prefix) } });
        assert.equal(last.before.code, 0);
        assert.equal(last.secretRead, true);
        assert.equal(last.after.code, 1);
        assert.match(last.after.log, /^refused: /);
        assert.deepEqual(last.after.outputs, {});
        assert.equal(last.result, "failure");
      });
    }
  }
});

describe("a check by itself", { skip: SKIP }, () => {
  it("makes no prefix and fetches nothing", () => {
    const where = place(setWith(), { archive });
    for (const job of JOBS) {
      for (const id of ["before", "after"]) {
        const step = parseWorkflow().jobs[job].steps.find((s) => s.id === id);
        const run = runStep(where.at, step, { TRUSTED_SHA: where.sha });
        assert.equal(run.code, 1);
        assert.equal(refusalOf(run), null);
        assert.deepEqual(run.outputs, {});
      }
    }
    assert.deepEqual(readdirSync(where.at.temp), ["package-check"]);
    assert.deepEqual(where.calls(), []);
    assert.equal(
      readFileSync(join(where.at.temp, "package-check/approval.json"), "utf8"),
      setWith()["approval.json"].toString(),
    );
  });
});
