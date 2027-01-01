// `check-all` over made-up folders `release-approvals/` in a temporary clone.

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  DARWIN,
  SKIP,
  VERSION,
  copyOf,
  expectPass,
  expectRefusal,
  git,
  makeClone,
  setOf,
  writeSet,
} from "./release-approval-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clone = SKIP ? null : makeClone();
const AT = `release-approvals/${VERSION}`;
const OTHER = "7.1.0-beta.2";
const WITHDRAWN = { approval: (a) => (a.state = "withdrawn") };
const NONE = ["release-approvals/: no published set"];

/** A clone with `sets` in its `release-approvals/`, by folder name. */
function published(sets) {
  const own = copyOf(clone);
  const top = join(own.repo, "release-approvals");
  mkdirSync(top);
  for (const [name, change] of Object.entries(sets)) {
    writeSet(own.root, setOf(own, change), join(top, name));
  }
  return { ...own, top };
}
const all = (own, how) => expectPass(own, ["check-all"], how);
const refusedAll = (own, line, how) => expectRefusal(own, line, ["check-all"], how);

/** What a set of `OTHER` holds, for a second release at the later commit. */
const second = (own) => ({
  identity: (e) => {
    const { later } = own.commits;
    e.repository.commit = later;
    e.repository.tree = git(own, "rev-parse", `${later}^{tree}`);
    e.product.version = OTHER;
    e.tag = `v${OTHER}`;
  },
  approval: (a) => {
    a.release_commit = own.commits.later;
    a.product.version = OTHER;
  },
});

test("no folder, or an empty one, is no published set", () => {
  assert.deepEqual(all(clone), NONE);
  assert.deepEqual(all(published({})), NONE);
});

test("each set gives one line with its state, a withdrawn one too", () => {
  const own = published({ [VERSION]: {}, [OTHER]: second(clone) });
  const more = [
    "not compared with a published set",
    "not proven: the archive's digests, the record's digest and approver",
  ];
  assert.deepEqual(all(own), [`${AT}: approved`, `release-approvals/${OTHER}: approved`, ...more]);
  assert.deepEqual(all(published({ [VERSION]: WITHDRAWN })), [`${AT}: withdrawn`, ...more]);
  assert.deepEqual(all(own, { cwd: "/" }).length, 4);
});

test("a damaged set is refused, also after it was withdrawn or behind a good one", () => {
  for (const state of [{}, WITHDRAWN]) {
    const own = published({ [VERSION]: state });
    appendFileSync(join(own.top, VERSION, "expected.json"), "\n");
    refusedAll(own, `digest: ${AT}: expected.json`);
    const extra = published({ [VERSION]: state });
    writeFileSync(join(extra.top, VERSION, "extra"), "");
    refusedAll(extra, `set-files: ${AT}: extra`);
  }
  const behind = published({ [VERSION]: {}, [OTHER]: second(clone) });
  rmSync(join(behind.top, OTHER, "approval.json"));
  refusedAll(behind, `set-files: release-approvals/${OTHER}: approval.json`);
});

test("a withdrawn set is judged on every other row", () => {
  const withdrawn = (change) =>
    published({
      [VERSION]: {
        ...change,
        approval: (a) => {
          a.state = "withdrawn";
          change.approval?.(a);
        },
      },
    });
  const { release, later } = clone.commits;
  const at = `${AT}: approval.json:`;
  refusedAll(
    withdrawn({ approval: (a) => (a.use = "test") }),
    `approval-invalid: ${at} signature, expires, use`,
  );
  refusedAll(
    withdrawn({ approval: (a) => (a.approver = "-") }),
    `approval-invalid: ${at} approver`,
  );
  refusedAll(
    withdrawn({ identity: (e) => (e.tag = "v1.0.0") }),
    `expected-identity: ${AT}: expected.json: tag`,
  );
  refusedAll(
    withdrawn({ approval: (a) => (a.verifier.commit = release) }),
    `verifier-commit: ${at} verifier.commit: the release's own commit`,
  );
  refusedAll(
    withdrawn({ approval: (a) => (a.verifier.commit = later) }),
    `verifier-commit: ${at} verifier.commit: no ancestor`,
  );
});

test("set-files: a folder under another name than its version, whatever its state", () => {
  refusedAll(
    published({ [OTHER]: {} }),
    `set-files: release-approvals/${OTHER}: the folder's name`,
  );
  refusedAll(
    published({ [OTHER]: WITHDRAWN }),
    `set-files: release-approvals/${OTHER}: the folder's name`,
  );
  for (const name of [`v${VERSION}`, "latest", ".git", "7.1.0-beta"]) {
    refusedAll(published({ [name]: {} }), `set-files: release-approvals/${name}`);
  }
});

test("set-files: a stray file or a link in place of a set", () => {
  for (const name of ["README.md", OTHER]) {
    const own = published({ [VERSION]: {} });
    writeFileSync(join(own.top, name), "");
    refusedAll(own, `set-files: release-approvals/${name}`);
  }
  const linked = published({ [VERSION]: {} });
  renameSync(join(linked.top, VERSION), join(linked.root, "elsewhere"));
  symlinkSync(join(linked.root, "elsewhere"), join(linked.top, VERSION));
  refusedAll(linked, `set-files: ${AT}`);
  const odd = published({});
  writeFileSync(Buffer.concat([Buffer.from(`${odd.top}/`), Buffer.from([0x37, 0xff])]), "");
  refusedAll(odd, "set-files: release-approvals/7\uFFFD");
});

test("set-files: a link or a file in place of the folder, also a link to nothing", () => {
  const linked = published({ [VERSION]: {} });
  renameSync(linked.top, join(linked.root, "elsewhere"));
  symlinkSync(join(linked.root, "elsewhere"), linked.top);
  refusedAll(linked, "set-files: release-approvals");
  const file = copyOf(clone);
  writeFileSync(join(file.repo, "release-approvals"), "");
  refusedAll(file, "set-files: release-approvals");
  const nothing = copyOf(clone);
  symlinkSync("absent", join(nothing.repo, "release-approvals"));
  refusedAll(nothing, "set-files: release-approvals");
});

test("a shallow clone with a set is refused, and so is another platform or no git", () => {
  const own = published({ [VERSION]: {} });
  refusedAll(own, "usage: platform", { nodeArgs: DARWIN });
  refusedAll(own, "usage: git", { path: join(own.root, "absent") });
  writeFileSync(join(own.repo, ".git/shallow"), `${own.commits.verifier}\n`);
  refusedAll(own, `history: ${AT}: shallow`);
});
