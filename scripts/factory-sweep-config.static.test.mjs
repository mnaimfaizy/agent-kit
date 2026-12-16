// The factory config's `max_running`, `max_attempts` and `limits.<stage>.minutes` reach the
// sweep (review finding F1 of spec #500): read from the file, laid over the defaults, and a
// key that is wrong keeps its default and says so. The fixtures in scripts/fixtures/factory/sweep/
// hold the core's behaviour; this suite holds the wiring from the file to the core.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  DEFAULT_STAGE_LIMITS,
  LIMIT_STAGES,
  TASK_SIZES,
  limitKeyOf,
} from "../cli/src/factory/limits/limits.mjs";
import { sweepKnobsFromConfig } from "../cli/src/factory/sweep/knobs.mjs";
import { runFromEnvironment } from "../cli/src/factory/sweep/run.mjs";
import { DEFAULT_CONFIG, STAGE_OF_STATE } from "../cli/src/factory/sweep/states.mjs";
import { effectiveConfig, sweep } from "../cli/src/factory/sweep/sweep-core.mjs";

const BOT = "github-actions[bot]";
const NOW = Date.parse("2026-12-02T10:00:00Z");

test("a config value overrides each default, and a missing key keeps it", () => {
  const empty = effectiveConfig({});
  assert.equal(empty.max_running, 3);
  assert.equal(empty.max_attempts, 3);
  assert.deepEqual(empty.limits, DEFAULT_CONFIG.limits);

  const read = sweepKnobsFromConfig(
    JSON.stringify({
      max_running: 5,
      max_attempts: 2,
      limits: { plan: { turns: 1, minutes: 10, tokens: 1 }, build: { m: { minutes: 30 } } },
    }),
  );
  assert.deepEqual(read.problems, []);
  const cfg = effectiveConfig(read.value);
  assert.equal(cfg.max_running, 5);
  assert.equal(cfg.max_attempts, 2);
  assert.equal(cfg.limits.plan.minutes, 10);
  assert.equal(cfg.limits.review.minutes, 45, "a Stage the config leaves out keeps its default");
  assert.equal(cfg.limits.build.m.minutes, 30);
  assert.equal(
    cfg.limits.build.s.minutes,
    60,
    "a Task size the config leaves out keeps its default",
  );
  assert.equal(cfg.limits.build.l.minutes, 120);
});

test("every Stage has a minutes row, so a Claim for QA or security has an expiry and cannot throw", () => {
  const cfg = effectiveConfig({});
  assert.deepEqual(Object.keys(DEFAULT_STAGE_LIMITS).sort(), [...LIMIT_STAGES].sort());
  assert.deepEqual(Object.keys(cfg.limits).sort(), [...LIMIT_STAGES].sort());
  for (const stage of LIMIT_STAGES) {
    if (stage === "build") {
      for (const size of TASK_SIZES) assert.ok(cfg.limits.build[size].minutes > 0, size);
    } else {
      assert.ok(cfg.limits[stage].minutes > 0, stage);
    }
  }
  // The minutes are the spec's: the same rows as the example config and the Launcher's limits.
  for (const stage of ["plan", "review", "review_respond", "qa", "security"]) {
    assert.equal(cfg.limits[stage].minutes, DEFAULT_STAGE_LIMITS[stage].minutes, stage);
  }
  for (const size of TASK_SIZES) {
    assert.equal(cfg.limits.build[size].minutes, DEFAULT_STAGE_LIMITS.build[size].minutes, size);
  }
  assert.ok(
    Object.keys(STAGE_OF_STATE).every((state) => cfg.limits[limitKeyOf(STAGE_OF_STATE[state])]),
    "every Stage a running state names has a row",
  );
});

test("a key that is present but wrong keeps its default and is named", () => {
  const read = sweepKnobsFromConfig(
    JSON.stringify({
      max_running: 0,
      max_attempts: "3",
      limits: {
        plan: { minutes: -1 },
        build: { s: { minutes: 1.5 }, m: { minutes: 20 } },
        review: 7,
      },
    }),
  );
  assert.equal(read.problems.length, 4);
  assert.match(read.problems[0], /max_running is 0/);
  assert.match(read.problems[1], /max_attempts is "3"/);
  assert.match(read.problems.join("\n"), /limits\.plan\.minutes/);
  assert.match(read.problems.join("\n"), /limits\.build\.s\.minutes/);
  assert.deepEqual(read.value, { limits: { build: { m: { minutes: 20 } } } });
  assert.deepEqual(sweepKnobsFromConfig(JSON.stringify({ limits: [] })).problems, [
    "limits is not an object",
  ]);
});

test("a file that is absent, unreadable or not an object has no keys and says nothing here", () => {
  for (const text of [null, undefined, Symbol("x"), "not json", "[]", "7"]) {
    assert.deepEqual(sweepKnobsFromConfig(text), { value: {}, problems: [] });
  }
});

// ---- from the file to the core ----

const FIXTURE = new URL(
  "./fixtures/factory/sweep/planned-with-a-valid-plan-claims-the-build.json",
  import.meta.url,
);
// The fixture's task, planned at Task size `size`.
const planned = (size) => {
  const { read } = JSON.parse(readFileSync(FIXTURE, "utf8"));
  const [issue] = read.issues;
  issue.comments[1].body = issue.comments[1].body.replace('"size": "s"', `"size": "${size}"`);
  return issue;
};

test("the build Claim lasts the minutes of the task's size, plus the grace", () => {
  // Sizes: the example's 60 / 90 / 120, then a config that changes `m`.
  const expiry = (size, config) => {
    const actions = sweep({
      read: { issues: [planned(size)] },
      config,
      killSwitch: "true",
      now: "2026-12-02T10:00:00Z",
      ctx: { engine: { name: "workflow", identity: BOT }, run: "1", nonce: () => "n" },
    });
    return actions.find((a) => a.type === "claim")?.claim.expires;
  };
  assert.equal(expiry("s", {}), "2026-12-02T11:15:00Z");
  assert.equal(expiry("m", {}), "2026-12-02T11:45:00Z");
  assert.equal(expiry("l", {}), "2026-12-02T12:15:00Z");
  assert.equal(
    expiry(
      "m",
      sweepKnobsFromConfig(JSON.stringify({ limits: { build: { m: { minutes: 30 } } } })).value,
    ),
    "2026-12-02T10:45:00Z",
  );
});

function runWith(configText) {
  const claims = [];
  const lines = [];
  const issues = [1, 2, 3, 4].map((n) => ({
    number: n,
    title: `Issue ${n}`,
    labels: ["factory:queued", "ready-for-agent"],
    comments: [],
  }));
  const tracker = {
    defaultBranch: () => "main",
    readFile: () => configText,
    readState: () => ({ issues: structuredClone(issues), truncated: [] }),
    readControl: () => null,
    claim: (issue, body) => {
      claims.push({ issue, body });
      return claims.length;
    },
    readClaim: (issue) =>
      claims
        .filter((c) => c.issue === issue)
        .map((c, i) => ({
          id: i + 1,
          author: BOT,
          body: c.body,
          createdAt: "2026-12-02T10:00:00Z",
        })),
    setState() {},
    release() {},
    comment() {},
    postComment: () => ({ id: 1 }),
  };
  runFromEnvironment({
    gh: () => ({ status: 1, stdout: "", stderr: "" }),
    env: {
      GITHUB_REPOSITORY: "o/r",
      AGENT_KIT_FACTORY_ENABLED: "true",
      AGENT_KIT_FACTORY_DAILY_TOKENS: "",
    },
    clock: () => NOW,
    nonce: (i, a) => `n${i}a${a}`,
    tracker,
    engine: { name: "workflow", identity: BOT, startStage() {}, cancelStage() {} },
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
  });
  return { claimed: claims.map((c) => c.issue), lines, claims };
}

test("the sweep reads max_running from the file it was given", () => {
  assert.equal(runWith(JSON.stringify({ max_running: 1 })).claimed.length, 1);
  assert.equal(runWith(JSON.stringify({ max_running: 2 })).claimed.length, 2);
  assert.equal(runWith(JSON.stringify({})).claimed.length, 3, "the default is 3");
});

test("a malformed max_running is a notice, and the default stands", () => {
  const { claimed, lines } = runWith(JSON.stringify({ max_running: "lots" }));
  assert.equal(claimed.length, 3);
  assert.ok(lines.some((l) => /^notice: max_running is "lots".*the default stands/.test(l)));
});

test("the plan Claim lasts limits.plan.minutes of the file, plus the grace", () => {
  const { claims } = runWith(JSON.stringify({ limits: { plan: { minutes: 5 } } }));
  assert.match(claims[0].body, /expires=2026-12-02T10:20:00Z/);
});

test("minutes past the ceiling, and a flat limits.build, keep the default and are named", () => {
  const read = sweepKnobsFromConfig(
    JSON.stringify({ limits: { plan: { minutes: 10 ** 9 }, build: { minutes: 30 } } }),
  );
  assert.equal(read.problems.length, 2);
  assert.match(read.problems[0], /limits\.plan\.minutes/);
  assert.match(read.problems[1], /limits\.build has no row keyed s, m or l/);
  assert.deepEqual(read.value, {});
});

test("the `qa` path rule of the config is read by the QA Stage alone: the sweep's knobs ignore it without a notice", () => {
  const read = sweepKnobsFromConfig(
    JSON.stringify({ max_running: 2, qa: { app_paths: ["src/**"] } }),
  );
  assert.deepEqual(read, { value: { max_running: 2 }, problems: [] });
});

test("max_resolutions is read from the config, defaults to 3, and a wrong value says why (#829)", () => {
  assert.equal(effectiveConfig({}).max_resolutions, 3);
  const read = sweepKnobsFromConfig(JSON.stringify({ max_resolutions: 1 }));
  assert.deepEqual(read, { value: { max_resolutions: 1 }, problems: [] });
  for (const wrong of [0, -1, 1.5, "2", null]) {
    const bad = sweepKnobsFromConfig(JSON.stringify({ max_resolutions: wrong }));
    assert.equal(effectiveConfig(bad.value).max_resolutions, 3);
    assert.deepEqual(bad.problems, [
      `max_resolutions is ${JSON.stringify(wrong)}, not a whole number of 1 or more`,
    ]);
  }
});

test("limits.review_respond sets the round's minutes, and a wrong value keeps the default and says why", () => {
  assert.ok(LIMIT_STAGES.includes("review_respond"));
  assert.equal(effectiveConfig({}).limits.review_respond.minutes, 120);
  const read = sweepKnobsFromConfig(
    JSON.stringify({ limits: { review_respond: { minutes: 20 } } }),
  );
  assert.deepEqual(read, { value: { limits: { review_respond: { minutes: 20 } } }, problems: [] });
  assert.equal(effectiveConfig(read.value).limits.review_respond.minutes, 20);
  const bad = sweepKnobsFromConfig(JSON.stringify({ limits: { review_respond: { minutes: 0 } } }));
  assert.match(bad.problems.join("\n"), /limits\.review_respond\.minutes is 0/);
  assert.equal(effectiveConfig(bad.value).limits.review_respond.minutes, 120);
});

test("review_respond.findings is blocking when missing, all when set, and an unknown value is blocking and says why", () => {
  assert.equal(effectiveConfig({}).review_respond.findings, "blocking");
  assert.deepEqual(sweepKnobsFromConfig(JSON.stringify({ max_running: 2 })), {
    value: { max_running: 2 },
    problems: [],
  });
  const all = sweepKnobsFromConfig(JSON.stringify({ review_respond: { findings: "all" } }));
  assert.deepEqual(all, { value: { review_respond: { findings: "all" } }, problems: [] });
  assert.equal(effectiveConfig(all.value).review_respond.findings, "all");
  for (const wrong of ["everything", "", 1, null]) {
    const bad = sweepKnobsFromConfig(JSON.stringify({ review_respond: { findings: wrong } }));
    assert.equal(effectiveConfig(bad.value).review_respond.findings, "blocking");
    assert.deepEqual(bad.problems, [
      `review_respond.findings is ${JSON.stringify(wrong)}, not blocking or all`,
    ]);
  }
  assert.deepEqual(sweepKnobsFromConfig(JSON.stringify({ review_respond: [] })).problems, [
    "review_respond is not an object",
  ]);
});

test("limitKeyOf turns every hyphen of a Stage name into an underscore", () => {
  assert.equal(limitKeyOf("review-respond"), "review_respond");
  assert.equal(limitKeyOf("a-b-c"), "a_b_c");
  assert.equal(limitKeyOf("plan"), "plan");
});
