// The publisher as it ships: this revision's cli/ is packed by the Candidate
// manifest builder, installed by the verifier into an isolated prefix and
// checked. A changed installed file makes `check` refuse before any inert
// credential is given; then the installed `createPublisher` delivers the
// three subjects, and the installed command refuses `dormant` and
// `factory-credential`. The stand-in age opens the transfers. Integration:
// it starts git, npm and the installed CLI in a temporary folder.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { STOPPED, SUBJECT } from "./audit-delivery-fakes.mjs";
import { ROOT } from "./audit-payload-fixtures.mjs";
import { expectBuild, git, scratch } from "./candidate-manifest-fixtures.mjs";
import { fakeApi } from "./confidential-destination-fakes.mjs";
import {
  PREVIEW,
  START,
  TOKEN,
  argvOf,
  assertNothingPlanted,
  assertOneLine,
  capture,
  fetchOver,
  recordingEnv,
  workspace,
} from "./confidential-publisher-fakes.mjs";
import {
  SKIP,
  checkArgs,
  expectVerified,
  installArgs,
  prefixFolder,
  runVerifier,
} from "./verify-cli-package-fixtures.mjs";

const PACKAGE_ROOT = "lib/node_modules/@mnaimfaizy/agent-kit";
const RECEIPT_SCHEMA = JSON.parse(
  readFileSync(join(ROOT, "cli/delivery-receipt.schema.json"), "utf8"),
);
const CASES = {
  "a clean payload": SUBJECT["full-clean"],
  "an actionable payload": SUBJECT["full-medium"],
  "an incomplete-run subject": STOPPED,
};

// What the builder reads besides cli/: the Kit-owned paths and the files its
// inventory names. The builder refuses a dirty tree and a shallow clone, so
// the suite builds a one-commit copy rather than the checkout itself.
function kitOwned() {
  return readFileSync(join(ROOT, "kit-owned-paths.txt"), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#") && !l.startsWith("format-"))
    .map((l) => l.split(" -> ")[0].replace(/\/$/, ""));
}

function copyTree(root) {
  const repo = join(root, "repo");
  const listed = spawnSync(
    "git",
    [
      "ls-files",
      "-z",
      "--",
      "cli",
      "kit-owned-paths.txt",
      ".nvmrc",
      ".github/workflows",
      "docker/harness-images",
      "examples",
      ...kitOwned(),
    ],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 },
  );
  assert.equal(listed.status, 0, "git ls-files ran");
  for (const path of new Set(listed.stdout.split("\0").filter(Boolean))) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    copyFileSync(join(ROOT, path), join(repo, path));
  }
  const home = join(root, "home");
  git(repo, ["init", "-q"], { home });
  git(repo, ["add", "-A"], { home });
  git(repo, ["commit", "-q", "-m", "tree"], { home });
  return repo;
}

function folder(root, name) {
  const path = join(root, name);
  mkdirSync(path, { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}

// The manifest and the archive, each moved into a folder of its own, as a caller must.
function candidate(root, repo) {
  const { out } = expectBuild(root, repo, { out: folder(root, "out") });
  const name = readdirSync(out).find((n) => n.endsWith(".tgz"));
  const archive = join(folder(root, "archive"), name);
  const expected = join(folder(root, "expected"), "candidate-manifest.json");
  renameSync(join(out, name), archive);
  renameSync(join(out, "candidate-manifest.json"), expected);
  const digest = createHash("sha256").update(readFileSync(expected)).digest("hex");
  return { archive, expected, digest };
}

// The installed module, imported once `check` passed.
let installed = null;
const parse = (argv) =>
  parseArgs({
    args: argv,
    options: installed.PUBLISH_OPTIONS,
    allowPositionals: true,
    strict: true,
  });

describe("the packed, installed and checked publisher", { skip: SKIP }, () => {
  const order = [];
  let prefix;

  it("check refuses a changed installed file before any credential is given", async (t) => {
    const root = scratch(t, "confidential-publisher-package-");
    const built = candidate(root, copyTree(root));
    prefix = prefixFolder(root);
    expectVerified(runVerifier(installArgs(built, prefix), {}));
    const target = join(prefix, PACKAGE_ROOT, "src/security/publisher.mjs");
    const bytes = readFileSync(target);
    chmodSync(target, 0o644);
    writeFileSync(target, Buffer.concat([bytes, Buffer.from("\n")]));
    const changed = runVerifier(checkArgs(built, prefix), {});
    assert.equal(changed.status, 1);
    assert.match(changed.stderr, /^refused: /);
    order.push("refused");
    writeFileSync(target, bytes);
    expectVerified(runVerifier(checkArgs(built, prefix), {}));
    order.push("checked");
    installed = await import(pathToFileURL(target).href);
    assert.equal(typeof installed.createPublisher, "function");
    t.after(() => {
      installed = null;
    });

    for (const [name, subject] of Object.entries(CASES)) {
      await t.test(`the installed createPublisher delivers ${name}`, async (s) => {
        const ws = workspace(s, subject);
        order.push("credentials");
        const { env } = recordingEnv();
        const api = fakeApi();
        const { fetch } = fetchOver(api);
        const out = capture();
        const publisher = installed.createPublisher({
          stage: PREVIEW,
          fetch,
          env,
          now: () => START,
          seams: ws.age.seams(),
        });
        const first = await publisher.run(parse(argvOf(ws)), out);
        assert.equal(first.exit, 0);
        assertOneLine(out, "security publish: delivered");
        const receipt = JSON.parse(readFileSync(ws.receipt, "utf8"));
        assert.deepEqual(problems(RECEIPT_SCHEMA, receipt), []);
        const writes = api.writes().length;
        const again = join(ws.root, "receipt-2.json");
        const second = await publisher.run(parse(argvOf(ws, { receipt: again })), capture());
        assert.equal(second.exit, 0);
        assert.equal(api.writes().length, writes, "the repeat creates nothing");
        assert.ok(readFileSync(again).equals(readFileSync(ws.receipt)));
      });
    }

    await t.test(
      "the installed command refuses dormant, and factory-credential with GH_TOKEN",
      async (s) => {
        const ws = workspace(s, SUBJECT["full-clean"]);
        const bin = join(prefix, "bin", "agent-kit");
        const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
        const runBin = (env) =>
          spawnSync(bin, ["security", ...argvOf(ws)], {
            env: { PATH, AGENT_KIT_REPORTING_TOKEN: TOKEN, ...env },
            encoding: "utf8",
            cwd: ws.root,
          });
        const dormant = runBin({});
        assert.equal(dormant.status, 1, "exit 1");
        assert.equal(dormant.stdout, "security publish: refused dormant\n");
        assert.equal(dormant.stderr, "");
        const factory = runBin({ GH_TOKEN: "" });
        assert.equal(factory.status, 1, "exit 1");
        assert.equal(factory.stdout, "security publish: refused factory-credential\n");
        assert.equal(factory.stderr, "");
        assertNothingPlanted(`${dormant.stdout}${factory.stdout}`);
      },
    );

    assert.equal(order.indexOf("credentials"), 2, "no credential before the check passed");
  });
});
