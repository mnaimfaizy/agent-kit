// Contract for doctor's checks of the versioned contracts: plan version, implementation policy and
// scope mode, risk rules, pull request config and evidence policy. Each case drives
// `contractFileChecks` over injected reads, and each check has a passing case, a failing or
// defaulting case, and a recovery step.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONTRACT_FILE_CHECKS,
  contractFileChecks,
  NOT_A_FILE,
} from "../cli/src/factory/doctor/contracts.mjs";
import { STATUSES } from "../cli/src/checks/result.mjs";

const reads = (files) => ({ read: (path) => files[path] ?? null });
const run = (files = {}, opts = {}) =>
  Object.fromEntries(contractFileChecks({ ...reads(files), ...opts }).map((r) => [r.id, r]));
const POLICY = ".github/agent-kit/implementation.json";
const RULES = ".github/factory/risk-rules.json";
const PR = ".github/agent-kit/pull-request.yml";

describe("the contract checks", () => {
  it("are the listed ids, in order, each with a known status and the listed title", () => {
    const results = contractFileChecks(reads({}));
    assert.deepEqual(
      results.map((r) => [r.id, r.title]),
      CONTRACT_FILE_CHECKS.map(([id, title]) => [id, title]),
    );
    for (const r of results) assert.ok(STATUSES.includes(r.status), r.id);
  });

  it("pass on a checkout that sets nothing, and say what each default means", () => {
    const r = run();
    for (const c of Object.values(r)) assert.equal(c.status, "pass", c.id);
    assert.match(r["contract-implementation-policy"].summary, /restricted/);
    assert.match(r["contract-risk-rules"].summary, /left unassessed/);
    assert.match(r["contract-evidence-policy"].summary, /local-only/);
  });
});

describe("contract-plan-version", () => {
  it("names the version this tag reads and the fallback for a plan without one", () => {
    const c = run()["contract-plan-version"];
    assert.equal(c.status, "pass");
    assert.match(
      c.summary,
      /plan_version 1; a plan with no plan_version is read as legacy version 1/,
    );
    assert.match(c.details.join("\n"), /replanned/);
  });
});

describe("contract-implementation-policy", () => {
  const check = (text) => run({ [POLICY]: text })["contract-implementation-policy"];

  it("passes each scope mode and names it", () => {
    assert.match(check('{"version":1,"mode":"restricted"}').summary, /mode restricted/);
    assert.match(check('{"version":1,"mode":"supervised"}').summary, /mode supervised/);
    const custom = check('{"version":1,"mode":"custom","scope_paths":["src/**"]}');
    assert.equal(custom.status, "pass");
    assert.match(custom.summary, /mode custom; scope src\/\*\*/);
  });

  it("says a workflow-pushing policy needs the App's Workflows permission", () => {
    const c = check('{"version":1,"mode":"supervised","can_push_workflows":true}');
    assert.match(c.summary, /can push workflows/);
    assert.match(c.details.join("\n"), /Workflows permission/);
  });

  it("fails a file that is not JSON, an unknown key, a bad version, a bad mode and a custom mode with no scope", () => {
    for (const text of [
      "{",
      "[]",
      '{"version":1,"surprise":true}',
      '{"version":2}',
      '{"version":1,"mode":"everything"}',
      '{"version":1,"mode":"custom"}',
      '{"version":1,"mode":"restricted","scope_paths":["src/**"]}',
    ]) {
      const c = check(text);
      assert.equal(c.status, "fail", text);
      assert.match(c.details.join("\n"), /every automated change is refused/, text);
      assert.match(c.details.join("\n"), /delete it to return to the restricted mode/, text);
    }
  });

  it("fails an empty file rather than reading it as the default", () => {
    assert.equal(check("").status, "fail");
  });
});

describe("contract-risk-rules", () => {
  it("passes with the rules counted, and with no file when the checkout has no Factory", () => {
    const ok = run({
      [RULES]: '{"rules":[{"id":"docs","tier":"low","when":{"paths":["docs/**"]}}]}',
    });
    assert.match(ok["contract-risk-rules"].summary, /1 rule: pull requests are assessed/);
    const none = run()["contract-risk-rules"];
    assert.equal(none.status, "pass");
    assert.match(none.details.join("\n"), /copy examples\/factory\/risk-rules.json/);
  });

  it("leaves a Factory's rules to factory-risk-rules, so the file is not reported twice", () => {
    const c = run({}, { factory: true })["contract-risk-rules"];
    assert.equal(c.status, "skip");
    assert.match(c.summary, /factory-risk-rules/);
  });

  it("fails rules with a byte-order mark, which the platform's parser refuses", () => {
    const c = run({ [RULES]: '\ufeff{"rules":[]}' })["contract-risk-rules"];
    assert.equal(c.status, "fail");
  });

  it("fails a path that is no regular file", () => {
    for (const [path, id] of [
      [POLICY, "contract-implementation-policy"],
      [RULES, "contract-risk-rules"],
      [PR, "contract-pull-request-config"],
    ]) {
      const c = run({ [path]: NOT_A_FILE })[id];
      assert.equal(c.status, "fail", id);
      assert.match(c.summary, /is not a regular file/);
    }
  });

  it("counts zero rules, and fails an empty file", () => {
    assert.match(run({ [RULES]: '{"rules":[]}' })["contract-risk-rules"].summary, /0 rules/);
    assert.equal(run({ [RULES]: "" })["contract-risk-rules"].status, "fail");
  });

  it("fails rules that do not parse, and says how to recover", () => {
    for (const text of [
      "{",
      "[]",
      '{"rules":[{"id":"x","tier":"urgent","when":{"paths":["a"]}}]}',
    ]) {
      const c = run({ [RULES]: text })["contract-risk-rules"];
      assert.equal(c.status, "fail", text);
      assert.match(c.details.join("\n"), /restore the file from the pinned tag/);
    }
  });
});

describe("contract-pull-request-config", () => {
  it("passes a valid file and a missing one", () => {
    const ok = run({ [PR]: "labels:\n  - agent\nirreversible:\n  - Drops a column\n" });
    assert.match(ok["contract-pull-request-config"].summary, /1 label\(s\), 1 irreversible/);
    assert.match(run()["contract-pull-request-config"].summary, /no label is allowed/);
  });

  it("fails a flow-style list, and an empty file passes as no config", () => {
    assert.equal(run({ [PR]: "labels:\n  - 1\n" })["contract-pull-request-config"].status, "pass");
    assert.equal(run({ [PR]: "labels: [1]\n" })["contract-pull-request-config"].status, "fail");
    assert.equal(run({ [PR]: "" })["contract-pull-request-config"].status, "pass");
  });

  it("fails an unknown key and a value that is not a list, naming the file", () => {
    for (const text of ["surprise: 1\n", "labels: agent\n"]) {
      const c = run({ [PR]: text })["contract-pull-request-config"];
      assert.equal(c.status, "fail", text);
      assert.match(c.summary, /pull-request\.yml is not valid/);
      assert.match(c.details.join("\n"), /keys are labels and irreversible/);
    }
  });
});

describe("contract-evidence-policy", () => {
  it("reports the built-in default and that nothing leaves the machine", () => {
    const c = run()["contract-evidence-policy"];
    assert.match(c.summary, /cli: cli-output; web: web-still; mobile: mobile-still/);
    assert.match(c.details.join("\n"), /nothing leaves the machine/);
    assert.match(c.details.join("\n"), /never decides a merge/);
  });
});
