// The security starts of the three routes over the GitHub stand-in: the
// Dispatcher's bundle, a sweep by hand and the Orchestrate engine's sweep.
// Without a confidential reporting policy they ask and write what they did
// before the policy was read, with the reads of the policy added.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { releaseClaimBody } from "../cli/src/factory/sweep/markers.mjs";
import {
  parseClaimBase,
  parseClaimHead,
  withClaimBase,
} from "../cli/src/factory/sweep/security-hold.mjs";
import { SECURITY_START_NOTICES as NOTICES } from "../cli/src/factory/sweep/security-starts.mjs";
import { RECORDED_CASES, securityClaim, sweepBy } from "./factory-sweep-routes.mjs";
import { HOST_WITHOUT_RECORDS } from "./factory-sweep-unchanged-cases.mjs";
import { policyText, PRIVATE_TEXT } from "./reporting-eligibility-fixtures.mjs";
import { BROKEN, fileAnswer, POLICY_AT } from "./trusted-reads-fixtures.mjs";

const RECORDED = JSON.parse(
  readFileSync(
    new URL("./fixtures/factory/security-starts-recorded.json", import.meta.url),
    "utf8",
  ),
);
const ONLY = "checking-with-a-live-qa-claim-starts-only-security.json";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const CONFIDENTIAL = policyText();

const ok = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });
const pull = { number: 9, state: "open", head: { sha: HEAD, repo: { full_name: "o/r" } } };

const isPolicyTarget = (target) =>
  /\/contents\/\.github\/agent-kit(?:\?|$)|\/git\/blobs\//.test(target);

/** The stand-in's answers about the default branch's policy and the pull request. */
const github =
  (policy, { broken = false, tried } = {}) =>
  (call) => {
    const target = call.target ?? call.path;
    if (/pulls\/9$/.test(target)) return ok({ ...pull, base: { sha: BASE } });
    if (broken && /contents\/\.github\/agent-kit(?:\?|$)/.test(target)) {
      tried?.push(target);
      return BROKEN;
    }
    // The factory config is the fixture's own.
    if (!isPolicyTarget(target)) return undefined;
    return fileAnswer({ main: policy ? { [POLICY_AT]: policy } : {} }, target);
  };

const short = (requests) =>
  requests.map((args) => args.map((a) => (/^<?query[=]?/.test(a) ? "query" : a)));
const isPolicyRead = (args) =>
  args.some((a) => /\/contents\/\.github\/agent-kit(?:\?|$)|\/git\/blobs\//.test(a));
const isStart = (args) => args.some((a) => a.endsWith("factory-security.yml/dispatches"));
const isPullRead = (args) => args.some((a) => /\/pulls\/9$/.test(a));
const claimBodies = (got) =>
  got.requests
    .flat()
    .filter((a) => a.startsWith("body=<!-- factory:claim ") && a.includes("stage=security"))
    .map((a) => a.slice("body=".length));
const times = (text, part) => text.split(part).length - 1;

describe("without a confidential reporting policy", () => {
  // The reads of the policy that a route makes: none, or one and two over the API.
  const reads = { dispatcher: [0, 0], hand: [1, 2], engine: [1, 2] };
  for (const [label, { name, routes = Object.keys(reads), ...given }] of Object.entries(
    RECORDED_CASES,
  )) {
    for (const route of routes) {
      it(`${route} asks, writes, prints, starts and exits as before with ${label}`, () => {
        const recorded = RECORDED[label][route];
        for (const [at, policy] of [undefined, PRIVATE_TEXT].entries()) {
          const got = sweepBy(route, name, {
            ...given,
            policy,
            onCall: route === "dispatcher" ? undefined : github(policy),
          });
          assert.deepEqual(got.unknown, []);
          assert.deepEqual(
            {
              requests: short(got.requests.filter((r) => !isPolicyRead(r))),
              stages: got.stages,
              out: got.out,
              exit: got.exit ?? null,
            },
            recorded,
          );
          // With the Kill switch off nothing is read. Otherwise the reads stand together,
          // right before the query.
          const count = label === "a drain" ? 0 : reads[route][at];
          const places = got.requests.flatMap((r, i) => (isPolicyRead(r) ? [i] : []));
          assert.equal(places.length, count);
          const query = got.requests.findIndex((r) => r.includes("graphql"));
          assert.deepEqual(
            places,
            Array.from({ length: count }, (_, i) => query - count + i),
          );
        }
      });
    }
  }
});

describe("a queued security Claim", () => {
  const RESUMED = "queued-with-a-live-claim-resumes-it.json";
  // The query names every label, so it is no move.
  const moves = (got) =>
    got.requests.flat().filter((a) => !a.startsWith("query=") && a.includes("factory:planning"))
      .length;
  const started = (got) => got.requests.filter(isStart).length + got.stages.length;

  for (const route of ["dispatcher", "hand", "engine"]) {
    for (const [kind, policy] of [
      ["no policy", undefined],
      ["a private policy", PRIVATE_TEXT],
    ]) {
      const sweep = (base) =>
        sweepBy(route, RESUMED, {
          policy,
          onCall: route === "dispatcher" ? undefined : github(policy),
          edit: securityClaim({ head: HEAD, base: base ? BASE : undefined }),
        });

      it(`is not resumed on the ${route} route under ${kind} when its comment has a base`, () => {
        const got = sweep(true);
        assert.deepEqual(got.unknown, []);
        assert.deepEqual([started(got), moves(got)], [0, 0]);
        assert.equal(times(got.out, NOTICES["claim-base"]), 1, got.out);
      });

      it(`is resumed as before on the ${route} route under ${kind} without a third line`, () => {
        const got = sweep(false);
        assert.equal(started(got), 1);
        assert.ok(moves(got) > 0);
        assert.ok(!got.out.includes(NOTICES["claim-base"]));
      });
    }
  }
});

describe("a security Claim that is not resumed", () => {
  const RESUMED = "queued-with-a-live-claim-resumes-it.json";
  const onRoute = (route, policy, given) =>
    sweepBy(route, RESUMED, {
      policy,
      onCall: route === "dispatcher" ? undefined : github(policy),
      ...given,
    });
  const fields = (got, start) =>
    got.requests.flat().filter((a) => a.startsWith(start) && !a.startsWith("query="));
  // The engine's list holds its cancels too, and an expired Claim's run is cancelled.
  const started = (got) =>
    got.requests.filter(isStart).length + got.stages.filter(([what]) => what === "start").length;

  for (const route of ["dispatcher", "hand", "engine"]) {
    for (const [kind, policy] of [
      ["no policy", undefined],
      ["a private policy", PRIVATE_TEXT],
    ]) {
      it(`is held after its expiry on the ${route} route under ${kind}, and nothing starts`, () => {
        const edit = securityClaim({ head: HEAD, base: BASE, expires: "2026-12-02T09:30:00Z" });
        // The Orchestrate engine reads its computer, which holds no record of this Claim.
        const host = route === "engine" ? HOST_WITHOUT_RECORDS : undefined;
        const got = onRoute(route, policy, { edit, host });
        assert.deepEqual(got.unknown, []);
        assert.equal(started(got), 0);
        assert.deepEqual(fields(got, "labels[]="), ["labels[]=factory:paused"]);
        const records = fields(got, "body=<!-- factory:hold ");
        assert.deepEqual(
          records.map((body) => / kind=(\w+) /.exec(body)?.[1]),
          // The third line puts the Claim in force, and nothing shows how its run ended.
          ["delivery", "unattributed", "usage"],
        );
      });
    }
  }

  for (const route of ["hand", "engine"]) {
    it(`is left alone by a dry run on the ${route} route, which says why`, () => {
      const edit = securityClaim({ head: HEAD, base: BASE });
      const got = onRoute(route, undefined, { edit, dryRun: true });
      assert.equal(started(got), 0);
      assert.deepEqual(fields(got, "labels[]="), []);
      assert.equal(times(got.out, NOTICES["claim-base"]), 1, got.out);
    });
  }
});

describe("a policy that cannot be read, in a repository that has none", () => {
  const BOTH = "checking-with-no-checks-starts-qa-and-security.json";
  const dispatched = (got) =>
    got.requests
      .flat()
      .filter((a) => a.endsWith("/dispatches"))
      .concat(got.stages.map(([, given]) => given.stage));

  for (const route of ["hand", "engine"]) {
    it(`leaves out the security Stage alone on the ${route} route`, () => {
      const before = sweepBy(route, BOTH, { onCall: github(undefined) });
      const tried = [];
      const got = sweepBy(route, BOTH, {
        onCall: github(undefined, { broken: true, tried }),
      });
      assert.equal(tried.length, 3);
      assert.equal(times(got.out, NOTICES["branch-policy"]), 1, got.out);
      assert.deepEqual(claimBodies(got), []);
      assert.ok(claimBodies(before).length > 0);
      const others = (all) => dispatched(all).filter((d) => !d.includes("security"));
      assert.ok(others(before).length > 0);
      assert.deepEqual(others(got), others(before));
      assert.equal(got.exit, before.exit);
    });
  }
});

describe("a sweep by hand", () => {
  for (const [kind, onCall, notice] of [
    ["a confidential policy", github(CONFIDENTIAL), "by-hand"],
    ["a policy that cannot be read", github(CONFIDENTIAL, { broken: true }), "branch-policy"],
    ["a policy that is not in form", github("{"), "branch-policy"],
  ]) {
    it(`starts no security Stage under ${kind}, and says so once`, () => {
      const got = sweepBy("hand", ONLY, { onCall });
      assert.deepEqual(claimBodies(got), []);
      assert.equal(got.requests.filter(isStart).length, 0);
      assert.equal(times(got.out, NOTICES[notice]), 1, got.out);
    });
  }
});

describe("the Orchestrate engine's sweep", () => {
  it("writes the base on line 3 and starts on what it checked, under a confidential policy", () => {
    const got = sweepBy("engine", ONLY, { onCall: github(CONFIDENTIAL) });
    const [body, ...others] = claimBodies(got);
    assert.deepEqual(others, []);
    assert.equal(parseClaimHead(body), HEAD);
    assert.equal(parseClaimBase(body), BASE);
    assert.match(body.split("\n")[3], /^Factory claim: security stage/);
    assert.equal(got.requests.filter(isPullRead).length, 1);
    const [[what, started]] = got.stages;
    assert.deepEqual(
      [what, started.stage, started.head, started.base],
      ["start", "security", HEAD, BASE],
    );
    for (const notice of ["no-run", "unwritten", "record-job"])
      assert.ok(!got.out.includes(NOTICES[notice]), notice);
  });

  it("starts none when the policy cannot be read", () => {
    const got = sweepBy("engine", ONLY, { onCall: github(CONFIDENTIAL, { broken: true }) });
    assert.deepEqual([claimBodies(got), got.stages], [[], []]);
    assert.equal(times(got.out, NOTICES["branch-policy"]), 1, got.out);
  });

  it("writes no Claim for a pull request that moved", () => {
    const moved = (call) =>
      /pulls\/9$/.test(call.target ?? call.path)
        ? ok({ ...pull, head: { ...pull.head, sha: BASE }, base: { sha: BASE } })
        : github(CONFIDENTIAL)(call);
    const got = sweepBy("engine", ONLY, { onCall: moved });
    assert.deepEqual([claimBodies(got), got.stages], [[], []]);
    assert.equal(times(got.out, NOTICES.pull), 1, got.out);
  });

  it("writes and starts as before under a private policy", () => {
    const got = sweepBy("engine", ONLY, { policy: PRIVATE_TEXT, onCall: github(PRIVATE_TEXT) });
    const [body] = claimBodies(got);
    assert.equal(parseClaimBase(body), undefined);
    assert.equal(got.stages[0][1].base, undefined);
    assert.equal(got.requests.filter(isPullRead).length, 0);
  });
});

describe("the Claim's third line", () => {
  const two = `<!-- factory:claim v=1 engine=workflow claim=c stage=security attempt=1 run=1 expires=2026-12-02T11:00:00Z -->\n<!-- factory:claim-head v=1 head=${HEAD} -->`;
  const body = withClaimBase(`${two}\nFor a person.`, BASE);

  it("stands under the head line, and a release keeps it", () => {
    assert.deepEqual(body.split("\n").slice(3), ["For a person."]);
    assert.equal(parseClaimBase(body), BASE);
    assert.equal(parseClaimBase(releaseClaimBody(body, "done")), BASE);
  });

  it("counts on line 3 alone, in its exact form", () => {
    const line = body.split("\n")[2];
    for (const other of [
      `${two}\nFor a person.\n${line}`,
      body.replace(line, ` ${line}`),
      body.replace(line, `${line} `),
      body.replace(BASE, BASE.slice(1)),
      body.replace(BASE, "B".repeat(40)),
      body.replace("confidential", "private"),
    ])
      assert.equal(parseClaimBase(other), undefined, other);
  });

  it("takes a full commit alone", () => {
    assert.throws(() => withClaimBase(body, "main"), /not a full sha/);
  });
});
