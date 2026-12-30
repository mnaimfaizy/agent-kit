/**
 * Contract suite for a Shared API: a hosted test API a QA Stack's app calls and
 * the run neither starts nor changes. The config lists it as a candidate only, so
 * the run stays unready, and every scenario held, until the person types it.
 * See ADR 0084.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  main,
  parseConfig,
  sharedApiState,
  validatePlan,
} from "../../../skills/manual-qa/adapter.mjs";
import { checkedHost } from "../../../skills/manual-qa/sign-in-hosts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const GOOD_PLAN = readFileSync(join(HERE, "fixtures", "plans", "good.md"), "utf8");
const API = "https://api.staging.example.com/v1";
const HOST = "api.staging.example.com";
const scratch = [];
after(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const config = ({ stack = [], accounts = [], target = "stack" } = {}) =>
  [
    "run:",
    `  target: ${target}`,
    "  surface: web",
    "  stack:",
    '    up: "npm run qa:up"',
    '    down: "npm run qa:down"',
    ...stack.map((line) => `    ${line}`),
    "  accounts:",
    ...accounts.map((line) => `    ${line}`),
    "    roles:",
    "      - { id: admin, purpose: manages members }",
    "      - { id: member, purpose: an ordinary member }",
    "  version_endpoint: /version",
  ].join("\n");
const SHARED = config({ stack: [`shared_api: ${API}`] });

function check(text, ...flags) {
  const plan = /target: url/.test(text)
    ? GOOD_PLAN.replace("**Target:** `stack`", "**Target:** `url`")
    : GOOD_PLAN;
  const io = {
    read: (path) => (path === "qa.config.yml" ? text : null),
    readFile: (path) => (path === "plan.md" ? plan : null),
    tools: () => ({ chromium: true, ffmpeg: true }),
  };
  const { code, out } = main(["check", "--for", "run", "--plan", "plan.md", ...flags], io);
  return { code, out: code === 2 ? out : JSON.parse(out) };
}
const keys = (needs) => needs.map((need) => need.split(":")[0]);

test("with a Shared API, a stack needs only `up`, `down` and the typed host", () => {
  const { code, out } = check(SHARED);
  assert.equal(code, 0);
  assert.deepEqual(keys(out.readiness.needs), ["run.stack.shared_api"]);
  assert.ok(out.readiness.needs[0].includes(`\`${HOST}\``));
  const typed = check(SHARED, "--shared-api", HOST).out.readiness;
  assert.deepEqual(typed.needs, []);
  assert.equal(typed.ready, true);

  const bare = SHARED.replace(/^ {4}(up|down):.*\n/gm, "");
  assert.deepEqual(keys(check(bare, "--shared-api", HOST).out.readiness.needs), [
    "run.stack.up",
    "run.stack.down",
  ]);
});

test("without a Shared API, a stack still needs all four commands and `accounts.print`", () => {
  const { readiness } = check(config()).out;
  assert.deepEqual(keys(readiness.needs), [
    "run.stack.migrate",
    "run.stack.seed",
    "run.accounts.print",
  ]);
  for (const key of ["sharedApi", "held", "environments"]) assert.equal(readiness[key], undefined);
});

test("the config's Shared API is a candidate, and holds every scenario until it is typed", () => {
  const { sharedApi, held, ready } = check(SHARED).out.readiness;
  assert.equal(ready, false);
  assert.deepEqual([sharedApi.verdict, sharedApi.confirmed], ["confirm", false]);
  assert.deepEqual(
    held.map(({ id }) => id),
    ["S1", "S2"],
  );
  const typed = check(SHARED, "--shared-api", HOST).out.readiness;
  assert.deepEqual(typed.held, []);
  assert.deepEqual(
    [typed.sharedApi.url, typed.sharedApi.verdict, typed.sharedApi.confirmed],
    [API, "hosted", true],
  );
});

test("a host that looks like production stops, typed or not", () => {
  for (const host of ["api.example.com", "api.staging.prod.example.com"]) {
    const text = config({ stack: [`shared_api: https://${host}`] });
    for (const flags of [[], ["--shared-api", host], ["--shared-api", `https://${host}`]]) {
      const { readiness } = check(text, ...flags).out;
      assert.equal(readiness.sharedApi.verdict, "stop", host);
      assert.equal(readiness.ready, false);
      assert.match(readiness.needs[0], /refused.*looks like production/);
      assert.equal(readiness.held.length, 2);
      assert.deepEqual(readiness.environments, []);
    }
  }
});

test("a bare host confirms only the candidate; a whole address is the one the person typed", () => {
  const state = (typed) => {
    const { url, verdict } = sharedApiState(API, typed);
    return [url, verdict];
  };
  assert.deepEqual(state("other.staging.example.com"), [API, "stop"]);
  assert.deepEqual(state("https://other.qa.example.com/v2"), [
    "https://other.qa.example.com/v2",
    "hosted",
  ]);
  for (const typed of [`${HOST}:9999`, `${HOST}/v2`]) assert.deepEqual(state(typed), [API, "stop"]);
  for (const typed of [HOST.toUpperCase(), `${HOST}/`, ` ${HOST} `])
    assert.deepEqual(state(typed), [API, "hosted"]);
  assert.equal(sharedApiState(`https://${HOST}:8443`, `${HOST}:8443`).verdict, "hosted");
  // The same address without its path is the candidate, path and all.
  assert.deepEqual(state(`https://${HOST}`), [API, "hosted"]);
  assert.deepEqual(state(`https://${HOST}/v2`), [`https://${HOST}/v2`, "hosted"]);
  for (const local of ["http://localhost:4000", "http://api.test"])
    assert.deepEqual(state(local), [local, "stop"]);
});

test("a person can type a Shared API the config does not list, as a whole address", () => {
  const { readiness } = check(config(), "--shared-api", API).out;
  assert.deepEqual([readiness.ready, readiness.sharedApi.url], [true, API]);
  const bare = check(config(), "--shared-api", HOST);
  assert.equal(bare.out.readiness.ready, false);
  assert.equal(bare.out.readiness.sharedApi.verdict, "stop");
  assert.match(bare.out.readiness.needs[0], /type the whole address/);
  for (const flags of [["--shared-api"], ["--shared-api", "--host"]])
    assert.equal(check(SHARED, ...flags).code, 2);
});

test("the run says which configured commands it never runs, and asks the seeder question", () => {
  const text = config({
    stack: [`shared_api: ${API}`, "migrate: m", "seed: s"],
    accounts: ["print: p", 'restore: "r {id}"'],
  });
  const { notes, environments } = check(text, "--shared-api", HOST).out.readiness;
  const never = notes.find((note) => /never run/.test(note));
  for (const key of ["run.stack.migrate", "run.stack.seed", "run.accounts.restore"])
    assert.ok(never.includes(`\`${key}\``), key);
  assert.match(never, /account restored is left for a person/);
  assert.deepEqual(
    environments.map(({ host }) => host),
    [HOST],
  );
  assert.ok(notes.some((note) => /`run\.accounts\.print` only if so/.test(note)));
});

test("a malformed candidate is a problem with its line", () => {
  const problems = (value) =>
    parseConfig("qa.config.yml", config({ stack: [`shared_api: ${value}`] })).runProblems;
  assert.deepEqual(problems(API), []);
  for (const [value, why] of [
    [HOST, /a web address/],
    ["https://u:p@api.staging.example.com", /no sign-in values/],
    ["http://localhost:4000", /a hosted address/],
  ]) {
    const found = problems(value);
    assert.equal(found.length, 1, value);
    assert.match(found[0], /^line 7: `run\.stack\.shared_api`: /);
    assert.match(found[0], why);
  }
});

test("a `url` run ignores the Shared API, and says so", () => {
  const { readiness } = check(
    config({ target: "url", stack: [`shared_api: ${API}`] }),
    "--shared-api",
    HOST,
  ).out;
  assert.equal(readiness.sharedApi, undefined);
  assert.ok(readiness.notes.some((n) => /`run\.stack\.shared_api` is read only for/.test(n)));
});

test("an answers file can carry the candidate, and never confirms it", () => {
  const repo = mkdtempSync(join(tmpdir(), "shared-api-"));
  scratch.push(repo);
  mkdirSync(join(repo, "tmp", "qa"), { recursive: true });
  writeFileSync(join(repo, "qa.config.yml"), config());
  const file = "tmp/qa/qa-run.json";
  writeFileSync(
    join(repo, file),
    JSON.stringify({ run: { stack: { up: "u", down: "d", shared_api: API } } }),
  );
  const run = (...flags) =>
    JSON.parse(
      main(["check", "--for", "run", "--repo", repo, "--answers", file, ...flags], {
        tools: () => ({ chromium: true, ffmpeg: true }),
      }).out,
    ).readiness;
  assert.deepEqual(keys(run().needs), ["run.stack.shared_api"]);
  assert.equal(run("--shared-api", HOST).ready, true);
});

test("`qa-plan` is told to say the app uses a Shared API", () => {
  const notes = (text) =>
    JSON.parse(
      main(["check", "--for", "plan"], { read: (p) => (p === "qa.config.yml" ? text : null) }).out,
    ).readiness.notes;
  assert.ok(
    notes(SHARED).some((n) => /\*\*Target:\*\*.*Shared API.*never gives its address/.test(n)),
  );
  assert.ok(!notes(config()).some((n) => /Shared API/.test(n)));
});

test("a plan keeps `stack` as its target, and says in prose that the app uses a Shared API", () => {
  const said = GOOD_PLAN.replace(
    "- **Target:** `stack`",
    "- **Target:** `stack`; the app uses a Shared API",
  );
  assert.notEqual(said, GOOD_PLAN);
  const { plan, problems } = validatePlan(said);
  assert.deepEqual(problems, []);
  assert.equal(plan.brief.target, "stack");
});

test("`web.mjs` takes the confirmed Shared API as a host a sign-in may go to", () => {
  assert.deepEqual(checkedHost(API, "hosted"), { host: HOST });
});
