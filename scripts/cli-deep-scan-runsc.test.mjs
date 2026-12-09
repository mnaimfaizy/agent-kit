// Contract for `agent-kit deep-scan` (cli/): a gVisor (runsc) older than the
// minimum, or whose version cannot be read, is refused before any relay or
// container starts (#435). Fixtures and fakes: scripts/cli-deep-scan-fixtures.mjs.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MIN_RUNSC, MIN_RUNSC_TEXT, runscProblem } from "../cli/src/deep-scan/runtime.mjs";
import {
  ACCEPTED_LIST,
  assertNothingStarted,
  CI_PATH,
  docker,
  FC,
  KATA,
  makeHost,
  NO_OVERRIDE,
  ok,
  RUNC,
  RUNSC,
  recipeRepo,
  RUNTIME_DOCS,
  run,
  sbxAnswers,
  VALID,
  without,
} from "./cli-deep-scan-fixtures.mjs";

const gvisorOnly = (runsc, dockerOpts = {}) =>
  makeHost("linux", {
    ...without("sbx", "kata-runtime", "firecracker", "runsc", "docker"),
    docker: docker({ runtimes: { ...RUNC, ...RUNSC }, ...dockerOpts }),
    runsc,
  });

describe("runscProblem reads the release from `runsc --version`", () => {
  it("accepts the minimum, its point releases and newer releases", () => {
    assert.equal(MIN_RUNSC_TEXT, "release-20261102");
    for (const text of [
      "runsc version release-20261102.0\n",
      "runsc version release-20261102.7\nspec: 1.1.0-rc.1\n",
      "runsc version release-20261103.0\n",
      "runsc version release-20270101.0\n",
      "runsc version 0.0~20261102\n",
      "runsc version 0.0~20270101\n",
    ]) {
      assert.equal(runscProblem(text), null, text);
    }
  });

  it("refuses an older release, in either form, naming it and the minimum", () => {
    for (const [text, found] of [
      ["runsc version release-20261101.9\n", "release-20261101.9"],
      ["runsc version release-20251110.0\n", "release-20251110.0"],
      ["runsc version 0.0~20240729\n", "release-20240729"],
    ]) {
      const [first, install] = runscProblem(text);
      assert.match(first, new RegExp(`gVisor \\(runsc\\) ${found.replace(".", "\\.")} is older`));
      assert.match(first, /older than release-20261102, the oldest deep-scan runs on/);
      assert.match(first, /cannot run with network enabled in root network namespace/);
      assert.match(
        install,
        /gVisor's own apt repository \(https:\/\/gvisor\.dev\/docs\/user_guide\/install\/\)/,
      );
      assert.match(install, /not your distribution's `runsc` package/);
    }
  });

  it("refuses a version it cannot read, quoting the first line as JSON", () => {
    for (const text of ["runsc version VERSION_MISSING\n", "", "\n", "runsc version 20261102\n"]) {
      const [first, install] = runscProblem(text);
      assert.match(first, /^Could not read the gVisor version from `runsc --version` \(/);
      assert.match(first, /deep-scan runs gVisor only on release-20261102 or later/);
      assert.match(install, /apt repository/);
    }
    assert.match(
      runscProblem("runsc version VERSION_MISSING\nrelease-20270101.0")[0],
      /VERSION_MISSING"/,
    );
  });

  it("reads the first line only, and a date of other than eight digits is not a release", () => {
    assert.match(runscProblem("runsc version 0.0~20240729\nrelease-20270101.0\n")[0], /older than/);
    assert.ok(runscProblem("runsc version release-2026110.0\n"));
    assert.ok(runscProblem("runsc version release-202611021.0\n"));
  });

  it("has a minimum that is a date, frozen", () => {
    assert.equal(MIN_RUNSC.release, 20261102);
    assert.ok(Object.isFrozen(MIN_RUNSC));
  });

  it("takes linear time on a long line", () => {
    const start = Date.now();
    runscProblem(`runsc version ${"release-".repeat(50_000)}\n`);
    runscProblem(`runsc version ${"~".repeat(200_000)}\n`);
    assert.ok(Date.now() - start < 1000);
  });
});

describe("deep-scan refuses an old gVisor before anything starts (#435)", () => {
  for (const [name, stdout, found] of [
    [
      "Ubuntu's package",
      "runsc version 0.0~20240729\n",
      /gVisor \(runsc\) release-20240729 is older/,
    ],
    [
      "a dated release",
      "runsc version release-20240729.0\n",
      /gVisor \(runsc\) release-20240729\.0 is older/,
    ],
    [
      "the day before the minimum",
      "runsc version release-20261101.0\n",
      /release-20261101\.0 is older/,
    ],
  ]) {
    it(`refuses ${name}, naming the version, the minimum and how to install a current one`, async () => {
      const res = await run(recipeRepo(VALID), [], { host: gvisorOnly(ok(stdout)) });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, found);
      assert.match(res.err, /older than release-20261102, the oldest deep-scan runs on/);
      assert.match(res.err, /gvisor\.dev\/docs\/user_guide\/install/);
      assert.match(res.err, /apt repository/);
      assert.match(res.err, ACCEPTED_LIST);
      assert.match(res.err, CI_PATH);
      assert.match(res.err, NO_OVERRIDE);
      assert.match(res.err, RUNTIME_DOCS);
      assertNothingStarted(res);
      assert.ok(
        res.shims.every(([cli]) => cli === "docker" || cli === "runsc" || cli === "sbx"),
        JSON.stringify(res.shims),
      );
    });
  }

  for (const stdout of ["runsc version VERSION_MISSING\n", ""]) {
    it(`refuses a version it cannot read (${JSON.stringify(stdout)})`, async () => {
      const res = await run(recipeRepo(VALID), [], { host: gvisorOnly(ok(stdout)) });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, /REFUSED {2}Could not read the gVisor version from `runsc --version`/);
      assert.match(res.err, /release-20261102 or later/);
      assert.match(res.err, ACCEPTED_LIST);
      assertNothingStarted(res);
    });
  }

  it("never starts a relay, network or sandbox: no docker command but the probes", async () => {
    const res = await run(recipeRepo(VALID), [], {
      host: gvisorOnly(ok("runsc version 0.0~20240729\n")),
    });
    assert.equal(res.code, 1, res.text);
    assert.deepEqual(
      res.shims.filter(([cli]) => cli === "docker").map(([, ...args]) => args[0]),
      ["info"],
    );
  });

  for (const stdout of [
    "runsc version release-20261102.0\n",
    "runsc version release-20261102.3\nspec: 1.1.0\n",
    "runsc version release-20270105.0\n",
  ]) {
    it(`runs on gVisor ${JSON.stringify(stdout.split("\n")[0])}`, async () => {
      const res = await run(recipeRepo(VALID), [], { host: gvisorOnly(ok(stdout)) });
      assert.equal(res.code, 0, res.text);
      assert.match(res.out, /Sandbox runtime: gVisor \(runsc\), as the Docker runtime "runsc"/);
    });
  }

  it("does not block a host where Kata or Firecracker is chosen first", async () => {
    for (const [label, clis, runtimes] of [
      ["Kata", { "kata-runtime": ok("kata-runtime  : 3.10.1\n") }, KATA],
      ["Firecracker", { firecracker: ok("Firecracker v1.10.1\n") }, FC],
    ]) {
      const host = makeHost("linux", {
        ...clis,
        docker: docker({ runtimes: { ...RUNC, ...runtimes, ...RUNSC } }),
        runsc: ok("runsc version 0.0~20240729\n"),
      });
      const res = await run(recipeRepo(VALID), [], { host });
      assert.equal(res.code, 0, `${label}: ${res.text}`);
      assert.match(res.out, new RegExp(`Sandbox runtime: ${label}`));
      assert.ok(!res.shims.some(([cli]) => cli === "runsc"), "runsc was not probed");
    }
  });

  it("does not block Docker Sandboxes", async () => {
    const host = makeHost("linux", {
      sbx: sbxAnswers(),
      docker: docker({ runtimes: { ...RUNC, ...RUNSC } }),
      runsc: ok("runsc version 0.0~20240729\n"),
    });
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /Sandbox runtime: Docker Sandboxes/);
  });

  it("gives both reasons when Docker Engine is too old as well", async () => {
    const host = gvisorOnly(ok("runsc version 0.0~20240729\n"), { version: "27.5.1" });
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /gVisor \(runsc\) release-20240729 is older than release-20261102/);
    assert.match(res.err, /Docker Engine 27\.5\.1 is older than 28\.0/);
    assert.match(res.err, /Upgrade Docker Engine to 28\.0 or later/);
    assert.match(res.err, /apt repository/);
    assertNothingStarted(res);
  });

  it("gives an old sbx note and the gVisor note together", async () => {
    const host = makeHost("linux", {
      sbx: sbxAnswers({ version: { status: 0, stdout: "sbx version v0.54.0 abc\n" } }),
      docker: docker({ runtimes: { ...RUNC, ...RUNSC } }),
      runsc: ok("runsc version 0.0~20240729\n"),
    });
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /Docker Sandboxes \(sbx\) 0\.54\.0 is older than 0\.55\.0/);
    assert.match(res.err, /gVisor \(runsc\) release-20240729 is older than release-20261102/);
    assertNothingStarted(res);
  });
});
