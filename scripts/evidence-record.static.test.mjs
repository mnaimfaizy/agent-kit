// Contract for revision-specific evidence records (cli/src/evidence/): each
// status has a fixture, an invalid record says why, the comparison follows the
// kind, and collection reports a missing tool instead of failing silently.
// Fixtures: scripts/fixtures/evidence/.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  buildEvidenceRecord,
  compareObservations,
  normaliseCliOutput,
} from "../cli/src/evidence/compare.mjs";
import { observeCli, pairQaStills, stillObservation } from "../cli/src/evidence/collect.mjs";
import {
  evidenceRecordProblem,
  OBSERVATION_TEXT_CAP,
  parseEvidenceRecord,
} from "../cli/src/evidence/record.mjs";
import { EVIDENCE_STATUSES } from "../cli/src/stage/result.mjs";

const dir = (name) => new URL(`./fixtures/evidence/${name}/`, import.meta.url);
const load = (name) =>
  Object.fromEntries(
    readdirSync(dir(name)).map((f) => [
      f.replace(/\.json$/, ""),
      JSON.parse(readFileSync(new URL(f, dir(name)), "utf8")),
    ]),
  );
const records = load("records");
const invalid = load("invalid");
const B = "1".repeat(40);
const H = "2".repeat(40);

describe("an evidence record", () => {
  it("has a fixture for each of the five statuses, and every fixture is valid", () => {
    assert.deepEqual(
      [...new Set(Object.values(records).map((r) => r.status))].sort(),
      [...EVIDENCE_STATUSES].sort(),
    );
    for (const [name, record] of Object.entries(records))
      assert.equal(evidenceRecordProblem(record), null, name);
  });

  it("carries the revision of each side, its storage, access and retention", () => {
    const r = records["verified-artifact"];
    assert.equal(r.base.revision, B);
    assert.equal(r.head.revision, H);
    assert.deepEqual(r.storage.retention, { policy: "days", days: 30 });
    assert.equal(r.storage.access, "repository");
  });

  for (const [name, record] of Object.entries(invalid))
    it(`refuses ${name}, and says why`, () => {
      const parsed = parseEvidenceRecord(record);
      assert.equal(parsed.ok, false);
      assert.match(parsed.problem, /\S/);
    });

  it("refuses anything that is not an object, without throwing", () => {
    for (const value of [null, undefined, 3, "x", [], () => 1])
      assert.equal(parseEvidenceRecord(value).ok, false);
  });

  it("parses to a copy, so the caller's object is never the record's", () => {
    const parsed = parseEvidenceRecord(records.verified);
    parsed.record.id = "changed";
    assert.equal(records.verified.id, "cli-1");
  });
});

describe("the comparison", () => {
  const cli = (exitCode, output, command = "agent-kit plan") => ({ command, exitCode, output });

  it("treats colour codes, CRLF and trailing blanks as no difference", () => {
    assert.equal(normaliseCliOutput("\u001b[31mfail\u001b[0m  \r\nok\r\n\r\n"), "fail\nok");
    assert.equal(
      compareObservations("cli-output", cli(1, "a\n"), cli(1, "\u001b[1ma\u001b[0m\r\n")).outcome,
      "unchanged",
    );
  });

  it("names what changed in CLI output: the exit code, the output and the command", () => {
    const c = compareObservations("cli-output", cli(1, "a"), cli(0, "b", "other"));
    assert.equal(c.outcome, "changed");
    assert.deepEqual(c.differences, [
      "the commands differ",
      "the exit code went from 1 to 0",
      "the output differs",
    ]);
  });

  it("compares stills by the hash of their bytes", () => {
    const a = { file: "s1-before.png", sha256: "a".repeat(64) };
    assert.equal(
      compareObservations("web-still", a, { ...a, file: "s1.png" }).outcome,
      "unchanged",
    );
    assert.equal(
      compareObservations("mobile-still", a, { file: "s1.png", sha256: "b".repeat(64) }).outcome,
      "changed",
    );
  });
});

describe("the status a collection adds up to", () => {
  const cliSide = (revision, output) => ({
    revision,
    observation: { command: "x", exitCode: 0, output },
  });
  const build = (extra) =>
    buildEvidenceRecord({
      id: "c",
      kind: "cli-output",
      base: { revision: B },
      head: { revision: H },
      ...extra,
    });

  it("is verified with both observations, partial with one, pending with none", () => {
    assert.equal(build({ base: cliSide(B, "a"), head: cliSide(H, "b") }).status, "verified");
    const partial = build({ head: cliSide(H, "b") });
    assert.equal(partial.status, "partial");
    assert.match(partial.reason, /after/);
    assert.equal(build({ base: cliSide(B, "a") }).reason, "only the before was observed");
    assert.equal(build({}).status, "pending");
  });

  it("is unavailable when a tool is missing, and says which", () => {
    const r = build({ missingTools: ["chromium", "chromium"] });
    assert.equal(r.status, "unavailable");
    assert.deepEqual(r.missingTools, ["chromium"]);
    assert.match(r.reason, /chromium/);
  });

  it("is inapplicable with the reason, and drops any observation", () => {
    const r = build({
      base: cliSide(B, "a"),
      head: cliSide(H, "b"),
      inapplicable: "documentation only",
    });
    assert.equal(r.status, "inapplicable");
    assert.equal(r.base.observation, undefined);
  });

  it("refuses a record whose two sides are one revision", () => {
    assert.throws(() => build({ head: { revision: B } }), /same revision/);
  });
});

describe("collecting", () => {
  it("keeps the command, its exit code and what it printed", () => {
    const got = observeCli({
      argv: ["tool", "a b"],
      exec: () => ({ status: 2, stdout: "out\n", stderr: "err\n" }),
    });
    assert.deepEqual(got, {
      observation: { command: "tool a b", exitCode: 2, output: "out\nerr\n" },
    });
  });

  it("reports a missing tool, whether exec returns the error or throws it", () => {
    const enoent = Object.assign(new Error("x"), { code: "ENOENT" });
    assert.deepEqual(
      observeCli({ argv: ["nope"], exec: () => ({ status: null, error: enoent }) }),
      { missingTool: "nope" },
    );
    assert.deepEqual(
      observeCli({
        argv: ["nope"],
        exec: () => {
          throw enoent;
        },
      }),
      { missingTool: "nope" },
    );
  });

  it("says why when the command was killed, or could not run for another reason", () => {
    assert.match(observeCli({ argv: ["t"], exec: () => ({ status: null }) }).failed, /stopped/);
    assert.match(
      observeCli({ argv: ["t"], exec: () => ({ status: null, error: { code: "EACCES" } }) }).failed,
      /could not be run/,
    );
    assert.match(
      observeCli({
        argv: ["t"],
        exec: () => {
          throw new Error("boom");
        },
      }).failed,
      /could not be run/,
    );
  });

  it("takes a command only as a list of non-empty arguments", () => {
    for (const argv of ["tool --x", [], [""], ["a", 1], ["a\0b"]])
      assert.match(
        observeCli({ argv, exec: () => assert.fail("ran") }).failed,
        /list of non-empty/,
      );
  });

  it("cuts output past the cap, and says so", () => {
    const { observation } = observeCli({
      argv: ["t"],
      exec: () => ({ status: 0, stdout: "x".repeat(OBSERVATION_TEXT_CAP * 2) }),
    });
    assert.equal(observation.output.length, OBSERVATION_TEXT_CAP);
    assert.match(observation.output, /\[cut by agent-kit\]$/);
    assert.equal(
      evidenceRecordProblem(
        buildEvidenceRecord({
          id: "c",
          kind: "cli-output",
          base: { revision: B, observation },
          head: { revision: H, observation },
        }),
      ),
      null,
    );
  });

  it("hashes a still's bytes", () => {
    assert.equal(
      stillObservation("s1.png", Buffer.from("a")).sha256,
      "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb",
    );
  });

  it("pairs Manual QA's stills by its own names, and leaves the rest unpaired", () => {
    const f = (n) => `qa-report-pr-7/${n}`;
    const { pairs, unpaired } = pairQaStills([
      f("s1.png"),
      f("s1-before.png"),
      f("s2-a.png"),
      f("s2-before-a.png"),
      f("s2-b.png"),
      f("s3.png"),
      f("s4-before.png"),
      f("s1-fail.png"),
      f("s1-storyboard.png"),
      f("s1-web/step-01-a.png"),
      f("s1.png"),
    ]);
    assert.deepEqual(
      pairs.map((p) => [p.scenario, p.session, p.before, p.after]),
      [
        [1, null, f("s1-before.png"), f("s1.png")],
        [2, "a", f("s2-before-a.png"), f("s2-a.png")],
      ],
    );
    assert.deepEqual(unpaired, [f("s2-b.png"), f("s3.png"), f("s4-before.png")]);
  });
});

describe("what a record refuses beyond its shape", () => {
  const mutate = (f) => {
    const c = structuredClone(records.verified);
    f(c);
    return evidenceRecordProblem(c);
  };
  const remote = (ref) => ({
    type: "github",
    ref,
    access: "public",
    retention: { policy: "until-deleted" },
  });

  it("refuses a value that only looks right once turned into text", () => {
    assert.ok(mutate((c) => (c.id = 123)));
    assert.ok(mutate((c) => (c.head.revision = [c.head.revision])));
    assert.ok(mutate((c) => (c.missingTools = [5])));
  });

  it("refuses a storage location that carries markup, quotes or spaces", () => {
    for (const ref of [
      "https://x/<!--",
      "https://x/`a`",
      "https://x/a b",
      'https://x/"a"',
      "https://x/a|b",
    ])
      assert.ok(
        mutate((c) => (c.storage = remote(ref))),
        ref,
      );
    assert.equal(
      mutate((c) => (c.storage = remote("https://github.com/o/r/releases/tag/t?x=1"))),
      null,
    );
  });

  it("refuses a command that is not one short line", () => {
    assert.ok(mutate((c) => (c.base.observation.command = "a\nb")));
    assert.ok(mutate((c) => (c.base.observation.command = "x".repeat(501))));
  });

  it("refuses a retention that does not fit the type, and observations on a status that has none", () => {
    assert.ok(
      mutate(
        (c) =>
          (c.storage = {
            ...remote("https://x.example/a"),
            retention: { policy: "working-folder" },
          }),
      ),
    );
    assert.ok(mutate((c) => (c.storage.retention = { policy: "until-deleted" })));
    assert.ok(mutate((c) => ((c.status = "pending"), (c.reason = "later"))));
    assert.ok(mutate((c) => (c.reason = "not needed")));
  });
});
