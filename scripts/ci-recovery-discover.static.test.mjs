import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { discover } from "../cli/src/ci-recovery/discover.mjs";

const FIXTURES = new URL("./fixtures/ci-recovery/discover/", import.meta.url);
const SOURCES = ["discover.mjs", "discover-simulate.mjs"].map(
  (n) => new URL(`../cli/src/ci-recovery/${n}`, import.meta.url),
);

const files = () =>
  readdirSync(new URL("workflows/", FIXTURES)).map((n) => ({
    path: `.github/workflows/${n}`,
    text: readFileSync(new URL(`workflows/${n}`, FIXTURES), "utf8"),
  }));

test("the fixture workflows are recommended or excluded for their stated reason", () => {
  const found = discover(files());
  const by = Object.fromEntries(found.workflows.map((w) => [w.path.split("/").pop(), w]));
  const codes = (n) => by[n].reasons.map((r) => r.code);
  assert.deepEqual(found.recommended, ["CI", "Release"]);
  assert.deepEqual(codes("pr-target.yml"), ["untrusted-setting", "no-ci-trigger"]);
  assert.deepEqual(codes("nightly.yml"), ["no-ci-trigger"]);
  assert.deepEqual(codes("ci-recovery-monitor.yml"), ["recovery-own"]);
  assert.deepEqual(codes("lint-a.yml"), ["shared-name"]);
  assert.deepEqual(codes("lint-b.yml"), ["shared-name"]);
  assert.deepEqual(codes("self-hosted.yml"), ["no-recoverable-job"]);
  const release = Object.fromEntries(by["release.yml"].jobs.map((j) => [j.id, j.recover]));
  assert.deepEqual(release, { build: true, publish: false, announce: false, notify: false });
});

test("discovery and simulation import nothing that can write, spawn or reach the network", () => {
  const forbidden =
    /node:child_process|node:http|node:https|node:net|model-proxy|\bfetch\(|github\.mjs|writeFile|appendFile|mkdir|rmSync|unlink|rename|copyFile|createWriteStream|\bprocess\.env\b/;
  for (const url of SOURCES) {
    const source = readFileSync(url, "utf8");
    assert.doesNotMatch(source, forbidden, url.pathname);
  }
});

test("the dry-run reader opens files for reading only", () => {
  const source = readFileSync(
    new URL("../cli/src/ci-recovery/discover-run.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(
    source,
    /writeFile|appendFile|mkdir|rmSync|unlink|rename|copyFile|child_process/,
  );
  assert.match(source, /readFileSync/);
});
