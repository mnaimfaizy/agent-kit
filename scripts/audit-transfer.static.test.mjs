/**
 * Static tests: the sealed transfer stays dormant and its runner stays its
 * own. Reads tracked source as text: a text search shows that no file names
 * the module or the runner, not that no route to them exists at run time.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";

import { ROOT } from "./audit-payload-fixtures.mjs";

const SKIP = new Set(["node_modules", ".git", "tmp", ".venv"]);
const CODE = /\.(mjs|cjs|js|ts|mts)$/;

function codeFiles(dir = ROOT, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) codeFiles(path, out);
    else if (CODE.test(e.name)) out.push(relative(ROOT, path).replaceAll("\\", "/"));
  }
  return out;
}

const FILES = codeFiles();
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const OWN_SUITES =
  /^scripts\/audit-transfer(-[a-z]+)?(\.static|\.int)?\.test\.mjs$|^scripts\/audit-transfer-fakes\.mjs$/;
// The dormant publisher and its suites, by name: any other importer still fails.
const PUBLISHER =
  /^cli\/src\/security\/publisher\.mjs$|^scripts\/confidential-publisher[^/]*\.test\.mjs$/;
// The Launcher, its sealed run and that run's suites, by name: this build's stage never lets it seal.
// The engine's hand-over takes the check of the binary alone, which a test below holds.
const LAUNCHER = [
  "cli/src/factory/run/confidential-handover.mjs",
  "cli/src/security/sealed-run.mjs",
  "cli/src/stage.mjs",
  "scripts/audit-sealed-age.int.test.mjs",
  "scripts/audit-sealed-endings.int.test.mjs",
];

describe("the sealed transfer is dormant", () => {
  it("finds the code it searches", () => {
    assert.ok(FILES.includes("cli/src/security/audit-transfer.mjs"));
    assert.ok(FILES.includes("cli/src/exec.mjs"));
    assert.ok(FILES.length > 200, `${FILES.length} files`);
  });

  it("nothing but its own suites imports cli/src/security/audit-transfer.mjs", () => {
    const naming = FILES.filter((f) => f !== "cli/src/security/audit-transfer.mjs").filter((f) =>
      /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["'`][^"'`]*audit-transfer\.mjs["'`]/.test(
        read(f),
      ),
    );
    assert.deepEqual(
      naming.filter((f) => !OWN_SUITES.test(f) && !PUBLISHER.test(f) && !LAUNCHER.includes(f)),
      [],
    );
    assert.ok(naming.includes("scripts/audit-transfer-fakes.mjs"));
  });

  it("the engine's hand-over takes the check of the binary from it, and nothing else", () => {
    const text = read("cli/src/factory/run/confidential-handover.mjs");
    assert.deepEqual(
      [...text.matchAll(/^import .*audit-transfer\.mjs";$/gm)].map(([line]) => line),
      ['import { qualifyTransferTool } from "../../security/audit-transfer.mjs";'],
    );
    assert.equal(text.split("audit-transfer.mjs").length, 2);
  });

  it("nothing but it and its suites names transferRunner, or takes all of exec.mjs's exports", () => {
    const naming = FILES.filter((f) => /\btransferRunner\b/.test(read(f)));
    assert.deepEqual(naming.filter((f) => !OWN_SUITES.test(f)).toSorted(), [
      "cli/src/exec.mjs",
      "cli/src/security/audit-transfer.mjs",
    ]);
    // JSDoc names exec.mjs's types with import("…"); comments are not code.
    const code = (f) =>
      read(f)
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
    // A dynamic import is allowed only into named bindings, which the name search covers.
    const count = (text, re) => text.match(re)?.length ?? 0;
    const whole = FILES.filter((f) => {
      const text = code(f);
      return (
        /import\s*\*\s*as\s+\w+\s+from\s*["'][^"']*exec\.mjs["']/.test(text) ||
        count(text, /import\(\s*["'`][^"'`]*exec\.mjs/g) >
          count(text, /\}\s*=\s*await\s+import\(\s*["'`][^"'`]*exec\.mjs/g)
      );
    });
    assert.deepEqual(whole, []);
  });

  it("it imports Node built-ins, the transfer runner, the schema check, the key set module and the payload's own modules only", () => {
    const specs = [
      ...read("cli/src/security/audit-transfer.mjs").matchAll(/\bfrom\s+"([^"]+)"/g),
    ].map((m) => m[1]);
    for (const spec of specs) {
      assert.ok(
        spec.startsWith("node:") ||
          [
            "../exec.mjs",
            "../harness/custom/schema.mjs",
            "./audit-payload.mjs",
            "./audit-report.mjs",
            "./transfer-key-set.mjs",
          ].includes(spec),
        spec,
      );
    }
    assert.match(
      read("cli/src/security/audit-transfer.mjs"),
      /import \{ transferRunner \} from "\.\.\/exec\.mjs";/,
    );
    assert.doesNotMatch(read("cli/src/security/audit-transfer.mjs"), /node:child_process/);
  });

  it("its two schemas ship in the package", () => {
    const files = JSON.parse(read("cli/package.json")).files;
    for (const schema of ["delivery-transfer.schema.json", "transfer-key-set.schema.json"]) {
      assert.ok(files.includes(schema), schema);
      assert.ok(
        read("scripts/release-snapshot-manifest.txt").split("\n").includes(`cli/${schema}`),
        schema,
      );
    }
  });
});

describe("the transfer runner's record", () => {
  it("exec.mjs's header comment lists it", () => {
    const header = read("cli/src/exec.mjs").split("\nimport ")[0];
    assert.match(header, /The `transfer` runner runs only the one file it is given/);
  });

  it("ADR 0019 stays proposed and carries the amendment word for word", () => {
    const adr = read("docs/adr/0019-the-npm-cli-runs-deep-scans.md");
    assert.match(adr, /^---\nstatus: proposed\n---\n/);
    assert.ok(
      adr.includes(
        "- **Amended for sealed transfers (#1161):** one further runner, `transfer`, built only by `cli/src/security/audit-transfer.mjs`. It runs exactly one file: an age binary at an absolute path whose SHA-256 that module pins and checks right before each run, never a name looked up on `PATH`. It takes only `-e -r <recipient>` and `-d -i - <ciphertext path>`, and gives the child a fixed environment. No other runner can run it. It is still the one runner module, with no bypass, and no npm runtime dependency is added.",
      ),
    );
  });

  it("the design page gives the Sigsum command and the comparison", () => {
    const page = read("docs/design/audit-transfer.md");
    assert.ok(
      page.includes(
        "sigsum-verify -k age-sigsum-key.pub -P sigsum-generic-2025-1 <archive>.proof < <archive>",
      ),
    );
    for (const tool of ["rage", "GnuPG", "OpenSSL `cms`", "Node's `crypto`"])
      assert.ok(page.includes(tool), tool);
  });
});
