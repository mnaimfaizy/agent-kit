// What GitHub, the run's folder and the Run Record show of a confidential audit
// of the Orchestrate engine: the same for every end of an admitted one, and
// nothing of its report or of an error. The sweep starts the Stage, and the real
// steps, release, teardown and next sweeps follow it. Integration: a real child
// and git, over stand-ins for every runtime, GitHub and the Sink.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";

import { startConfidentialChild } from "../cli/src/exec.mjs";
import { parseReleaseComment } from "../cli/src/factory/claims/release.mjs";
import { createLocalEngine } from "../cli/src/factory/engine/local-engine.mjs";
import { confidentialAudit } from "../cli/src/factory/run/confidential-audit.mjs";
import { settingsLine } from "../cli/src/factory/run/confidential-handover.mjs";
import { createPipelines } from "../cli/src/factory/run/pipelines.mjs";
import { createTeardown } from "../cli/src/factory/run/teardown.mjs";
import { renderClaimComment } from "../cli/src/factory/sweep/markers.mjs";
import { runFromEnvironment } from "../cli/src/factory/sweep/run.mjs";
import { createGithubTracker } from "../cli/src/factory/tracker/github.mjs";
import { deliveryIdentity } from "../cli/src/security/delivery-identity.mjs";
import { fixture, marker, plant } from "./audit-payload-fixtures.mjs";
import {
  assertHidden,
  BASE,
  CHILD,
  accountsOf,
  confidentialOf,
  makeWorld,
  requestOf,
  withHost,
  putReceived,
} from "./confidential-audit-fixtures.mjs";
import { evidenceHostOf } from "../cli/src/factory/run/command.mjs";
import { HOST_SETTING } from "../cli/src/factory/run/confidential-handover.mjs";
import { createStandIn } from "./factory-github-stand-in.mjs";
import { NAME, SOURCE } from "./reporting-eligibility-fixtures.mjs";
import { parseClaimBase } from "../cli/src/factory/sweep/security-hold.mjs";
import { parseClaim } from "../cli/src/factory/sweep/markers.mjs";
import { policyText } from "./reporting-eligibility-fixtures.mjs";
import { fileAnswer, POLICY_AT } from "./trusted-reads-fixtures.mjs";

const DEV = "dev-user";
const ISSUE = 7;
const PULL = 12;
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

/** A made-up GitHub with one task whose head is built, verified and through QA. */
function github({ head }) {
  const now = Date.now();
  const built = {
    engine: "orchestrate",
    claim: "build7",
    stage: "build",
    attempt: 1,
    run: "900",
    expires: iso(now - 3_600_000),
    released: "done",
  };
  const pull = {
    number: PULL,
    state: "OPEN",
    branch: `factory/${ISSUE}/attempt-1`,
    head,
    base: BASE,
    ci: "SUCCESS",
  };
  const status = (id, context, state, over = {}) => ({
    id,
    context,
    state,
    creator: DEV,
    createdAt: iso(now),
    ...over,
  });
  const statuses = { [head]: [status(1, "factory/qa", "success")] };
  const standIn = createStandIn({
    repo: NAME,
    id: SOURCE,
    issues: [
      {
        number: ISSUE,
        labels: ["factory:checking"],
        comments: [
          { id: 1, author: DEV, body: renderClaimComment(built), createdAt: iso(now - 7_200_000) },
        ],
        pulls: [pull],
      },
    ],
    statuses,
    nowIso: iso(now),
    onCall({ method, path, target, fields }) {
      // The default branch's reporting policy, which the sweep reads by the API.
      if (/\/contents\/\.github\/agent-kit(?:\?|$)|\/git\/blobs\//.test(target))
        return fileAnswer({ main: { [POLICY_AT]: policyText("orchestrate") } }, target);
      if (method === "GET" && path === `repos/${NAME}/pulls/${PULL}`) {
        const of = (sha) => ({ sha, repo: { full_name: NAME } });
        return ok(JSON.stringify({ number: PULL, state: "open", head: of(head), base: of(BASE) }));
      }
      if (method === "GET" && path === `repos/${NAME}/pulls`) {
        const of = (ref, sha) => ({ ref, sha, repo: { full_name: NAME } });
        const { number, branch } = pull;
        return ok(
          JSON.stringify([
            [{ number, state: "open", head: of(branch, head), base: of("main", BASE) }],
          ]),
        );
      }
      if (method === "POST" && path === `repos/${NAME}/statuses/${head}`) {
        const { context, state, description, target_url: targetUrl } = fields;
        const list = statuses[head];
        list.unshift(status(list.length + 1, context, state, { description, targetUrl }));
      }
      if (path === `repos/${NAME}/issues/${ISSUE}/assignees`) return ok("{}");
      return undefined;
    },
  });
  const asked = [];
  const gh = (args, input) => {
    asked.push([args.join(" "), input ?? null]);
    const answer = standIn.gh(args, input);
    // The stand-in writes as the Workflow engine.
    for (const comment of standIn.commentsOf(ISSUE)) comment.author = DEV;
    return answer;
  };
  return { gh, asked, standIn, statuses: () => statuses[head] };
}

/** A made-up Sink: a private repository that takes each file once. */
function sinkOf(files) {
  return async (url, { method = "GET", body } = {}) => {
    const { pathname } = new URL(url);
    if (pathname === "/repos/o/sink") return Response.json({ private: true });
    if (method === "GET") return new Response("{}", { status: 404 });
    files.push([pathname, Buffer.from(JSON.parse(body).content, "base64").toString("utf8")]);
    return Response.json({}, { status: 201 });
  };
}

/** Sweeps until the security Stage has run, and then twice more. */
async function whole(world, adjust = () => {}) {
  const { run, claim } = world;
  const { gh, asked, standIn, statuses } = github(run);
  const lines = [];
  const starts = [];
  const records = [];
  const log = (line) => lines.push(line);
  const runsDir = world.at("runs");
  const confidential = confidentialOf(world, { log });
  adjust(confidential);
  const git = (args) => {
    if (args[0] === "rev-parse") return ok(`${run.head}\n`);
    return ok(args.includes("--name-only") ? "src/app.js\n" : "diff --git a/x b/x\n+x\n");
  };
  const tracker = createGithubTracker({ gh, repo: NAME });
  const { security } = createPipelines();
  const other = (stage) => [stage, async () => assert.fail(`a ${stage} Stage`)];
  const engine = createLocalEngine({
    identity: DEV,
    log,
    pipelines: {
      ...Object.fromEntries(["plan", "build", "review", "qa", "resolve"].map(other)),
      security,
    },
    context: () => ({
      repo: NAME,
      identity: DEV,
      gh,
      git,
      tracker,
      confidential,
      env: { AGENT_KIT_HARNESS: "claude-code", ANTHROPIC_API_KEY: run.stageEnv.ANTHROPIC_API_KEY },
      checkout: () => ({ path: run.options.cwd, git, remove() {} }),
      trustedCommit: () => run.head,
      repositoryId: () => SOURCE,
      readTrusted: (path) => `FILE(${path})`,
      runDir: (name) => join(runsDir, name),
      writeFile: (path, text) => fs.writeFileSync(path, text),
      log,
      launch: ({ signal, cwd, confidential: given, ...rest }) =>
        confidentialAudit({
          options: { ...rest, ...given.options, cwd },
          head: given.head,
          check: given.check,
          stateDir: run.stateDir,
          stageEnv: run.stageEnv,
          env: run.env,
          signal,
          log,
          startChild: (env) => startConfidentialChild(env, CHILD),
        }),
    }),
    onTeardown: createTeardown({
      fs,
      runsDir,
      slug: NAME,
      identity: DEV,
      sink: { repo: "o/sink", token: randomBytes(8).toString("hex") },
      s3: null,
      uploadRaw: true,
      fetch: sinkOf(records),
      now: Date.now,
      log,
    }).teardown,
  });
  const { startStage } = engine;
  engine.startStage = (given) => {
    starts.push([given.stage, given.attempt]);
    startStage(given);
  };
  const errors = [];
  // The sweeps read this computer's own evidence, as `factory run` wires it.
  const host = evidenceHostOf({
    engine,
    stateDir: run.stateDir,
    env: { [HOST_SETTING]: world.at("host.json") },
    accounts: accountsOf(world.at()),
  });
  const sweepAt = (clock) =>
    runFromEnvironment({
      host,
      ...(clock ? { clock } : {}),
      gh,
      env: { AGENT_KIT_FACTORY_ENABLED: "true", AGENT_KIT_FACTORY_DAILY_TOKENS: "" },
      repo: NAME,
      tracker,
      engine,
      nonce: () => (starts.length === 0 ? claim : `later-${starts.length}`),
      out: log,
      err: (line) => errors.push(line),
    });
  for (let i = 0; i < 3; i += 1) {
    sweepAt();
    await engine.idle();
  }
  assert.deepEqual([errors, standIn.unknown], [[], []]);
  const files = fs
    .readdirSync(runsDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(runsDir.length + 1))
    .sort();
  const [issue] = standIn.issues;
  const got = {
    asked,
    lines,
    starts: [...starts],
    records,
    files,
    statuses: [...statuses()],
    labels: [...issue.labels],
    comments: issue.comments.map(({ body }) => body),
  };
  /** One more sweep, three hours on: past the end of the wait for a receipt. */
  const past = async () => {
    sweepAt(() => Date.now() + 3 * 3600_000);
    await engine.idle();
    assert.deepEqual([errors, standIn.unknown], [[], []]);
    return {
      lines,
      starts: [...starts],
      statuses: [...statuses()],
      labels: issue.labels,
      comments: issue.comments.map(({ body }) => body),
    };
  };
  // Neither is one of the fields that the ends are compared by.
  return Object.defineProperties(got, {
    past: { value: past },
    standIn: { value: standIn },
  });
}

const TEXT = `text-${randomBytes(6).toString("hex")}`;
const TITLE = `TITLE-${randomBytes(6).toString("hex")}`;
const ERROR = `ERROR-${randomBytes(6).toString("hex")}`;
const FINDINGS = plant(fixture("pr-introduced"), TEXT).replace(/^(### F\S* .*)$/m, `$1 ${TITLE}`);
const CANARIES = [marker(TEXT), TITLE, ERROR];
const ENDS = {
  clean: { report: fixture("pr-clean") },
  findings: { report: FINDINGS },
  failed: { report: FINDINGS, scenario: { crash: "seal", canary: ERROR } },
  "no report": { report: null },
  undelivered: { report: FINDINGS, broken: true },
};

const NO_RECEIPT = "security evidence: issue #7: no-receipt";
const NOT_JUDGED = "notice #7: the security evidence could not be judged: the task waits";

describe("an admitted audit, from the sweep that starts it to the sweeps after it", () => {
  const ran = {};
  const endOf = async ({ broken, ...given }) => {
    const world = withHost(makeWorld(given));
    const got = await whole(world, (confidential) => {
      if (!broken) return;
      const { finish } = confidential;
      // The spool goes once the audit has run, as on a host that loses its mount.
      confidential.finish = (claim) => {
        fs.rmSync(world.at("spool"), { recursive: true });
        return finish(claim);
      };
    });
    return { world, got };
  };
  before(async () => {
    for (const [name, end] of Object.entries(ENDS)) ran[name] = await endOf(end);
  });

  /** What it shows, with the run's own names replaced, and the tokens and times of the run. */
  const shown = ({ world, got }) => {
    const plain = (text) =>
      text
        .replaceAll(world.at(), "WORLD")
        .replaceAll(world.claim, "CLAIM")
        .replaceAll(world.run.head, "HEAD")
        .replaceAll(world.run.head.slice(0, 7), "HEAD")
        .replace(/local-\d+/g, "local-N")
        .replace(/tokens=\d+/g, "tokens=N")
        .replace(/\b\d+ tokens/g, "N tokens")
        .replace(/"tokens": \d+/g, '"tokens": N')
        .replace(/20\d\d-\d\d-\d\dT[\d:]+Z/g, "TIME");
    const of = (value) => {
      if (typeof value === "string") return plain(value);
      if (value === null || typeof value !== "object") return value;
      if (Array.isArray(value)) return value.map(of);
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, of(item)]));
    };
    return of(got);
  };

  it("looks the same outside for every end, but for the numbers", () => {
    const clean = shown(ran.clean);
    for (const [name, end] of Object.entries(ran)) {
      const { lines, ...rest } = shown(end);
      const { lines: cleanLines, ...cleanRest } = clean;
      assert.deepEqual(rest, cleanRest, name);
      // Only a host that is not in order is named, and by its setting alone.
      const own = name === "undelivered" ? [settingsLine("spool")] : [];
      assert.deepEqual(
        lines.filter((line) => line === settingsLine("spool")),
        own,
        name,
      );
      // That host's evidence cannot be read at all, which says nothing of the audit.
      const expected =
        name === "undelivered"
          ? cleanLines.map((line) => (line === NO_RECEIPT ? NOT_JUDGED : line))
          : cleanLines;
      assert.deepEqual(
        lines.filter((line) => line !== settingsLine("spool")),
        expected,
        name,
      );
    }
  });

  it("says the same for a broken spool whatever the audit found", async () => {
    const clean = await endOf({ ...ENDS.clean, broken: true });
    assert.deepEqual(shown(clean), shown(ran.undelivered));
  });

  it("is held by a check without a result, with no Attempt used and nothing started again", async () => {
    const { statuses, starts, labels, comments, asked, past } = ran.clean.got;
    const [check] = statuses;
    assert.deepEqual(
      [check.context, check.state, check.description],
      ["factory/security", "failure", "no audit result"],
    );
    // The audit has no receipt yet, so it is waited for.
    assert.deepEqual(starts, [["security", 1]]);
    assert.deepEqual(labels, ["factory:checking"]);
    assert.equal(comments.length, 3);
    assert.equal(parseClaim(comments[1]).released, undefined);
    assert.equal(comments.map(parseClaimBase).filter(Boolean).join(), BASE);

    const held = await past();
    assert.deepEqual(held.statuses, statuses);
    assert.deepEqual(held.starts, [["security", 1]]);
    assert.deepEqual(held.labels, ["factory:checking", "factory:paused"]);
    assert.equal(held.comments.length, 5);
    assert.equal(parseClaim(held.comments[1]).released, "done");
    assert.equal(held.comments[2], comments[2]);
    for (const [at, kind] of ["delivery", "unattributed"].entries()) {
      assert.match(
        held.comments[3 + at],
        new RegExp(`kind=${kind} .*\\n.* No Attempt was used, and nothing was retried`),
      );
    }
    // The label goes on after the two records.
    const writtenAt = (text) => asked.findIndex((call) => call.join(" ").includes(text));
    const label = writtenAt("labels[]=factory:paused");
    for (const kind of ["delivery", "unattributed"]) {
      const at = writtenAt(`kind=${kind}`);
      assert.ok(at >= 0 && at < label, kind);
    }
    assert.ok(!asked.some(([call]) => call.includes("security-advisories")));
  });

  it("looks the same past the end of the wait, whatever the audit found", async () => {
    const heldOf = async (name) => {
      const { world, got } = await endOf(ENDS[name]);
      return shown({ world, got: await got.past() });
    };
    const clean = await heldOf("clean");
    for (const name of ["findings", "failed", "no report"]) {
      assert.deepEqual(await heldOf(name), clean, name);
    }
  });

  it("ends a Delivery hold on the receipt that arrives later, and that hold alone", async () => {
    const { world, got } = await endOf(ENDS.clean);
    const held = await got.past();
    assert.deepEqual(held.labels, ["factory:checking", "factory:paused"]);
    const starts = [...held.starts];

    // The publisher's account writes the receipt of the request, as it would have at once.
    const [name] = fs.readdirSync(world.at("spool")).filter((n) => n !== "policy.json");
    const facts = JSON.parse(fs.readFileSync(join(world.at("spool"), name, "facts.json")));
    const { execution, destination } = facts;
    const delivery = deliveryIdentity(execution, destination);
    const confirmed = Date.now();
    putReceived(world, name, { version: 1, delivery, execution, destination, confirmed });
    // A person takes the label off.
    const [issue] = got.standIn.issues;
    issue.labels = issue.labels.filter((label) => label !== "factory:paused");

    const after = await got.past();
    const records = after.comments.filter((body) => body.startsWith("<!-- factory:hold "));
    assert.deepEqual(
      records.map((body) => [/kind=(\w+)/.exec(body)[1], body.split("\n")[0].includes(" ended=1")]),
      [
        ["delivery", true],
        ["unattributed", false],
      ],
    );
    assert.deepEqual(after.labels, ["factory:checking", "factory:paused"]);
    assert.deepEqual(after.starts, starts);
    assert.deepEqual(after.statuses, held.statuses);
    assert.equal(after.comments.length, held.comments.length);
  });

  it("gives the release and the Run Record the hand-over's usage", () => {
    for (const [name, { world, got }] of Object.entries(ran)) {
      const { usage } = JSON.parse(fs.readFileSync(join(world.folder, "handover.json"), "utf8"));
      assert.ok(Number.isSafeInteger(usage.tokens), name);
      const released = got.comments.map(parseReleaseComment).filter(Boolean);
      assert.deepEqual(
        released.map(({ tokens, outcome }) => [tokens, outcome]),
        [[usage.tokens, "failed"]],
        name,
      );
      assert.equal(got.records.length, 1);
      assert.equal(JSON.parse(got.records[0][1]).run.tokens, usage.tokens, name);
    }
  });

  it("shows no text of a finding, no title and no error, in any file or word", () => {
    const words = Object.fromEntries(
      Object.entries(ran).map(([name, { world }]) => [name, world.record().word]),
    );
    assert.deepEqual(words, {
      clean: "clean",
      findings: "held",
      failed: "incomplete",
      "no report": "incomplete",
      undelivered: "held",
    });
    for (const text of [marker(TEXT), TITLE]) assert.ok(FINDINGS.includes(text));
    for (const [name, { world, got }] of Object.entries(ran)) {
      assertHidden(world, CANARIES, got);
      const isThere = fs.existsSync(world.at("spool", requestOf(world.claim), "transfer.age"));
      // A failed run hands over the fact that it is incomplete, sealed like a report.
      assert.equal(isThere, name !== "undelivered", name);
    }
  });
});
