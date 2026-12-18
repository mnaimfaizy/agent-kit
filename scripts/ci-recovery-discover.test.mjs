import { test } from "node:test";
import assert from "node:assert/strict";
import { discover, proposeConfiguration } from "../cli/src/ci-recovery/discover.mjs";
import { simulate } from "../cli/src/ci-recovery/discover-simulate.mjs";
import { parsePolicy } from "../cli/src/ci-recovery/policy.mjs";

const wf = (body, path = ".github/workflows/w.yml") => ({ path, text: body });
const one = (body, path) => discover([wf(body, path)]).workflows[0];
const job = (w, id) => w.jobs.find((j) => j.id === id);
const withRun = (run) =>
  `name: W\non: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ${run}\n`;

test("a plain CI workflow is recommended with every job recoverable", () => {
  const w = one(withRun("npm test"));
  assert.equal(w.status, "recommended");
  assert.deepEqual(w.reasons, []);
  assert.equal(job(w, "a").recover, true);
});

test("each spelling of a publishing command excludes its job", () => {
  const spellings = [
    "npm publish",
    "pnpm -r publish",
    "yarn  npm  publish",
    "npm run build && npm publish --access public",
    "twine upload dist/*",
    "docker push ghcr.io/x/y",
    "gh release create v1",
    "git push origin HEAD",
    "terraform apply -auto-approve",
    '"|"\n          npm publish',
  ];
  for (const run of spellings) {
    const body = run.startsWith('"|"')
      ? `name: W\non: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: |\n          npm run build\n          npm publish\n`
      : withRun(run);
    assert.equal(job(one(body), "a").recover, false, run);
  }
});

test("a command continued across lines with a backslash is still read as one", () => {
  const body = `name: W\non: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: |\n          docker \\\n            push img\n`;
  assert.equal(job(one(body), "a").recover, false);
});

test("a job that only builds and tests stays recoverable", () => {
  for (const run of ["npm run build", "npm test", "echo publish docs later", "git pull"]) {
    assert.equal(job(one(withRun(run)), "a").recover, true, run);
  }
});

test("publishing actions and image pushes exclude, an image build does not", () => {
  const step = (uses, extra = "") =>
    `name: W\non: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - uses: ${uses}\n${extra}`;
  assert.equal(job(one(step("softprops/action-gh-release@v2")), "a").recover, false);
  assert.equal(job(one(step("pypa/gh-action-pypi-publish@release/v1")), "a").recover, false);
  assert.equal(
    job(one(step("docker/build-push-action@v6", "        with:\n          push: true\n")), "a")
      .recover,
    false,
  );
  assert.equal(
    job(one(step("docker/build-push-action@v6", "        with:\n          push: false\n")), "a")
      .recover,
    true,
  );
});

test("a deployment environment and a called workflow exclude their job", () => {
  const body = `name: W\non: push\njobs:\n  d:\n    environment: production\n    runs-on: x\n    steps:\n      - run: echo\n  c:\n    uses: ./.github/workflows/other.yml\n`;
  const w = one(body);
  assert.equal(job(w, "d").reasons[0].code, "deploys");
  assert.equal(job(w, "c").reasons[0].code, "calls-workflow");
});

test("dependants of a publishing job are excluded, transitively, whatever the needs spelling", () => {
  const body = [
    "name: W",
    "on: push",
    "jobs:",
    "  publish:",
    "    runs-on: x",
    "    steps:",
    "      - run: npm publish",
    "  scalar:",
    "    needs: publish",
    "    runs-on: x",
    "  flow:",
    "    needs: [other, publish]",
    "    runs-on: x",
    "  list:",
    "    needs:",
    "      - publish",
    "    runs-on: x",
    "  later:",
    "    needs: scalar",
    "    runs-on: x",
    "  free:",
    "    runs-on: x",
    "",
  ].join("\n");
  const w = one(body);
  for (const id of ["publish", "scalar", "flow", "list", "later"]) {
    assert.equal(job(w, id).recover, false, id);
  }
  assert.equal(job(w, "free").recover, true);
  assert.equal(job(w, "later").reasons[0].code, "depends-on-side-effect");
});

test("job ids that are object property names are read as plain names", () => {
  const body = [
    "name: W",
    "on: push",
    "jobs:",
    "  constructor:",
    "    runs-on: x",
    "    steps:",
    "      - run: npm publish",
    "  toString:",
    "    needs: constructor",
    "    runs-on: x",
    "  hasOwnProperty:",
    "    needs: constructor",
    "    runs-on: x",
    "",
  ].join("\n");
  const w = one(body);
  assert.deepEqual(
    w.jobs.map((j) => [j.id, j.recover]),
    [
      ["constructor", false],
      ["toString", false],
      ["hasOwnProperty", false],
    ],
  );
});

test("untrusted settings exclude the workflow", () => {
  const code = (body) => one(body).reasons.map((r) => r.code);
  assert.ok(
    code("name: W\non: pull_request_target\njobs:\n  a:\n    runs-on: x\n").includes(
      "untrusted-setting",
    ),
  );
  assert.ok(
    code("name: W\non: [push, workflow_run]\njobs:\n  a:\n    runs-on: x\n").includes(
      "untrusted-setting",
    ),
  );
  assert.equal(
    job(one("name: W\non: push\njobs:\n  a:\n    runs-on: [self-hosted, linux]\n"), "a").recover,
    false,
  );
  assert.ok(
    code("name: W\non: push\npermissions: write-all\njobs:\n  a:\n    runs-on: x\n").includes(
      "untrusted-setting",
    ),
  );
});

test("the on key is read as a mapping, a name or a list", () => {
  for (const on of [
    "push",
    "[push]",
    "[pull_request, schedule]",
    "pull_request:\n    branches: [main]",
  ]) {
    const text = `name: W\non:${on.includes("\n") ? "\n    " : " "}${on}\njobs:\n  a:\n    runs-on: x\n`;
    assert.equal(one(text).status, "recommended", on);
  }
  assert.equal(
    one("name: W\non: schedule\njobs:\n  a:\n    runs-on: x\n").reasons[0].code,
    "no-ci-trigger",
  );
});

test("recovery's own workflow is never recommended", () => {
  const w = one(withRun("echo"), ".github/workflows/ci-recovery-monitor.yml");
  assert.equal(w.reasons[0].code, "recovery-own");
});

test("two files sharing a name exclude both, naming the other", () => {
  const found = discover([
    wf(withRun("npm test"), ".github/workflows/a.yml"),
    wf(withRun("npm test"), ".github/workflows/b.yml"),
  ]);
  assert.deepEqual(found.recommended, []);
  assert.match(found.workflows[0].reasons.at(-1).detail, /b\.yml/);
  assert.match(found.workflows[1].reasons.at(-1).detail, /a\.yml/);
});

test("an unnamed workflow is named by its path; an expression or backslash name is refused", () => {
  assert.equal(one("on: push\njobs:\n  a:\n    runs-on: x\n").name, ".github/workflows/w.yml");
  assert.equal(
    one("name: ${{ github.x }}\non: push\njobs:\n  a:\n    runs-on: x\n").status,
    "excluded",
  );
  assert.equal(one('name: "a\\\\b"\non: push\njobs:\n  a:\n    runs-on: x\n').status, "excluded");
});

test("an unreadable file is excluded, not fatal", () => {
  assert.equal(one("").reasons[0].code, "unreadable");
  assert.equal(one("- just\n- a list\n").reasons[0].code, "unreadable");
});

test("a workflow whose every job is excluded is not recommended", () => {
  assert.equal(one(withRun("npm publish")).reasons[0].code, "no-recoverable-job");
});

test("the proposal is valid policy text that is neither enabled nor written", () => {
  const found = discover([
    wf(
      "name: CI\non: push\njobs:\n  t:\n    runs-on: x\n  p:\n    steps:\n      - run: npm publish\n",
    ),
  ]);
  const proposal = proposeConfiguration(found, { preset: "supervised" });
  assert.equal(proposal.enabled, false);
  assert.equal(proposal.written, false);
  const parsed = parsePolicy(proposal.text);
  assert.equal(parsed.status, "valid");
  assert.deepEqual(parsed.policy.workflows, ["CI"]);
  assert.deepEqual(parsed.policy.jobs, [{ name: "p", retry: false, recover: false }]);
  assert.deepEqual(
    proposal.variables.map((v) => v.current),
    ["unset", "unset"],
  );
  assert.ok(proposal.permissions.includes("contents: write"));
  assert.ok(proposal.credentials.some((c) => /AGENT_KIT_APP_PRIVATE_KEY/.test(c)));
});

test("requirements follow the mode: monitor needs no model credential or write to code", () => {
  const found = discover([wf(withRun("npm test"))]);
  const monitor = proposeConfiguration(found, { preset: "monitor" });
  assert.deepEqual(monitor.credentials, []);
  assert.ok(!monitor.permissions.includes("contents: write"));
  assert.ok(monitor.permissions.includes("issues: write"));
  assert.throws(() => proposeConfiguration(found, { preset: "nope" }), /preset/);
});

test("nothing recommended proposes no file", () => {
  const proposal = proposeConfiguration(discover([wf(withRun("npm publish"))]));
  assert.equal(proposal.text, null);
  assert.equal(proposal.written, false);
});

const RECORDING = () => {
  const calls = [];
  const record =
    (name) =>
    (...args) =>
      calls.push([name, args]);
  return {
    calls,
    effects: {
      openIssue: record("openIssue"),
      createBranch: record("createBranch"),
      callModel: record("callModel"),
      requestApproval: record("requestApproval"),
    },
  };
};

const SIM = () => {
  const found = discover([
    wf(
      "name: CI\non: push\njobs:\n  t:\n    runs-on: x\n  p:\n    steps:\n      - run: npm publish\n  d:\n    needs: p\n",
    ),
  ]);
  const proposal = proposeConfiguration(found, { preset: "supervised" });
  return { found, proposal };
};

test("the default simulation opens no issue, creates no branch, calls no model, requests no approval", () => {
  const { found, proposal } = SIM();
  const fake = RECORDING();
  const out = simulate(
    {
      policy: proposal.text,
      repo: { defaultBranch: "main", branches: ["main"] },
      discovery: found,
      runs: [
        {
          id: "1",
          workflow: "CI",
          event: "pull_request",
          conclusion: "failure",
          checks: [{ job: "t", conclusion: "failure" }],
        },
        {
          id: "2",
          workflow: "CI",
          event: "push",
          branch: "main",
          conclusion: "failure",
          checks: [{ job: "p", conclusion: "failure" }],
        },
      ],
    },
    { effects: fake.effects },
  );
  assert.deepEqual(fake.calls, []);
  assert.deepEqual(out.changes, { issues: [], branches: [], modelCalls: 0, approvalRequests: [] });
  assert.equal(out.runs[0].checks[0].verdicts.suggest.allowed, true);
});

test("a simulated publishing job is refused every action and says why", () => {
  const { found, proposal } = SIM();
  const out = simulate({
    policy: proposal.text,
    repo: { defaultBranch: "main", branches: ["main"] },
    discovery: found,
    runs: [
      {
        id: "2",
        workflow: "CI",
        event: "push",
        branch: "main",
        conclusion: "failure",
        checks: [{ job: "p", conclusion: "failure" }],
      },
    ],
  });
  const verdicts = out.runs[0].checks[0].verdicts;
  for (const action of Object.keys(verdicts)) {
    assert.equal(verdicts[action].allowed, false, action);
    assert.ok(
      verdicts[action].reasons.some((r) => /publishes/.test(r)),
      action,
    );
  }
});

test("a passing run needs no recovery; a fork pull request is refused", () => {
  const { found, proposal } = SIM();
  const out = simulate({
    policy: proposal.text,
    repo: { defaultBranch: "main", branches: ["main"] },
    discovery: found,
    runs: [
      { id: "1", workflow: "CI", event: "push", branch: "main", conclusion: "success", checks: [] },
      {
        id: "2",
        workflow: "CI",
        event: "pull_request",
        fork: true,
        conclusion: "failure",
        checks: [{ job: "t", conclusion: "failure" }],
      },
    ],
  });
  assert.deepEqual(out.runs[0].checks, []);
  assert.deepEqual(out.runs[1].checks[0].verdicts.suggest.reasons, ["fork recovery is off"]);
});

test("a repair is refused when its diff is unknown or touches a protected path", () => {
  const { found, proposal } = SIM();
  const run = (change) =>
    simulate({
      policy: proposal.text,
      repo: { defaultBranch: "main", branches: ["main"] },
      discovery: found,
      runs: [
        {
          id: "1",
          workflow: "CI",
          event: "pull_request",
          conclusion: "failure",
          checks: [{ job: "t", conclusion: "failure", change }],
        },
      ],
    }).runs[0].checks[0].verdicts["repair-code"];
  assert.equal(run(undefined).allowed, false);
  assert.equal(
    run({ paths: [".github/workflows/ci.yml"], files: 1, lines: 1, created: 0, deleted: 0 })
      .allowed,
    false,
  );
  assert.equal(
    run({ paths: ["src/a.mjs"], files: 1, lines: 1, created: 0, deleted: 0 }).allowed,
    true,
  );
});

test("an invalid proposal is reported, not simulated as allowed", () => {
  const out = simulate({
    policy: "version: 1\nbogus: true\nworkflows:\n  - CI\n",
    repo: { defaultBranch: "main", branches: ["main"] },
    runs: [
      {
        id: "1",
        workflow: "CI",
        event: "push",
        branch: "main",
        conclusion: "failure",
        checks: [{ job: "t", conclusion: "failure" }],
      },
    ],
  });
  assert.equal(out.policyStatus, "invalid");
  assert.equal(out.runs[0].checks[0].verdicts.suggest.allowed, false);
});

test("a job id that hides itself from the reader excludes the whole workflow", () => {
  const body =
    "name: W\non: push\njobs:\n  __proto__:\n    runs-on: x\n    steps:\n      - run: npm publish\n  c:\n    runs-on: x\n";
  const w = one(body);
  assert.equal(w.status, "excluded");
  assert.equal(w.reasons[0].code, "unreadable");
});

test("an image push is excluded unless push is a literal false, an expression included", () => {
  const body = (withBlock) =>
    `name: W\non: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - uses: docker/build-push-action@v6\n${withBlock}`;
  const push = (v) => `        with:\n          push: ${v}\n`;
  const recover = (b) => job(one(b), "a").recover;
  assert.equal(recover(body(push("true"))), false);
  assert.equal(recover(body(push("${{ github.event_name != 'pull_request' }}"))), false);
  assert.equal(recover(body(push("false"))), true);
  assert.equal(recover(body("")), true);
});

test("an excluded job whose runtime name varies excludes the workflow", () => {
  const head = "name: W\non: push\njobs:\n";
  const cases = {
    matrix: `${head}  publish:\n    strategy:\n      matrix:\n        pkg: [a, b]\n    runs-on: x\n    steps:\n      - run: npm publish\n`,
    expression: `${head}  publish:\n    name: Publish \${{ matrix.pkg }}\n    runs-on: x\n    steps:\n      - run: npm publish\n`,
    called: `${head}  publish:\n    uses: ./.github/workflows/p.yml\n`,
    dependant: `${head}  publish:\n    runs-on: x\n    steps:\n      - run: npm publish\n  after:\n    needs: publish\n    strategy:\n      matrix:\n        n: [1]\n    runs-on: x\n`,
  };
  for (const [what, text] of Object.entries(cases)) {
    const w = one(`${text}  ok:\n    runs-on: x\n`);
    assert.equal(w.status, "excluded", what);
    assert.ok(
      w.reasons.some((r) => r.code === "unmatchable-job-name"),
      what,
    );
  }
  const fine = one(
    `${head}  test:\n    strategy:\n      matrix:\n        n: [1]\n    runs-on: x\n  publish:\n    runs-on: x\n    steps:\n      - run: npm publish\n`,
  );
  assert.equal(fine.status, "recommended");
});
