import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { main } from "../cli/src/cli.mjs";
import { MAX_RECORD_BYTES } from "../cli/src/factory/report/recovery-load.mjs";
import { NOW, records } from "./ci-recovery-report-fixtures.mjs";

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const dir = mkdtempSync(join(tmpdir(), "recovery-report-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function fakeRunner() {
  const calls = [];
  const runner = (cmd, args) => {
    calls.push([cmd, ...args]);
    const joined = args.join(" ");
    if (args[1] === "graphql") {
      return ok(
        JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [] } } }),
      );
    }
    if (/--jq \.default_branch/.test(joined)) return ok("main\n");
    if (joined.includes("contents/")) return { status: 1, stdout: "", stderr: "HTTP 404" };
    if (joined.includes("actions/variables/")) return ok("true\n");
    return ok("[]");
  };
  return { runner, calls };
}

async function run(args) {
  const { runner, calls } = fakeRunner();
  const out = [];
  const err = [];
  const code = await main(["factory", "report", "--repo", "o/r", ...args], {
    cwd: dir,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    clock: () => NOW,
    env: {},
    runner,
  });
  return { code, out: out.join("\n"), err: err.join("\n"), calls };
}

const { input } = records();
const bundle = {
  incidents: input.incidents,
  budget: input.budget,
  history: input.history,
  estimates: input.estimates,
  audits: input.audits,
  lastObservation: input.lastObservation,
  permissionProblems: input.permissionProblems,
};
const put = (name, value) => {
  const path = join(dir, name);
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  return path;
};

test("a bundle file supplies the stored records, and the text and JSON come from the same model", async () => {
  const file = put("bundle.json", bundle);
  const text = await run(["--recovery-records", file]);
  assert.equal(text.code, 0, text.err);
  assert.match(text.out, /Incidents: 3 in the window, 1 open/);
  assert.match(text.out, /Tokens, measured: 920000 over 2 of 3 runs/);
  assert.match(text.out, /Proposals accepted: unknown \(neither a proposal store nor/);
  const json = JSON.parse((await run(["--recovery-records", file, "--json"])).out);
  assert.equal(json.ci_recovery.records.schema, "ci-recovery-report/1");
  assert.equal(json.ci_recovery.records.incidents.total, 3);
  assert.equal(json.schema, "factory-report/1");
});

test("a folder of one file per record gives the same figures as the bundle", async () => {
  const folder = join(dir, "folder");
  mkdirSync(folder);
  for (const [key, value] of Object.entries(bundle)) put(join("folder", `${key}.json`), value);
  const a = JSON.parse((await run(["--recovery-records", folder, "--json"])).out);
  const b = JSON.parse((await run(["--recovery-records", join(dir, "bundle.json"), "--json"])).out);
  assert.deepEqual(a.ci_recovery.records, b.ci_recovery.records);
});

test("a record that is damaged, oversized or from a later version is unknown, and the rest is shown", async () => {
  const folder = join(dir, "bad");
  mkdirSync(folder);
  put("bad/incidents.json", "{not json");
  put("bad/budget.json", { version: 99, reservations: {} });
  put("bad/history.json", " ".repeat(MAX_RECORD_BYTES + 1));
  put("bad/estimates.json", bundle.estimates);
  const r = await run(["--recovery-records", folder]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Incidents: unknown \(the incident ledger is unreadable\)/);
  assert.match(
    r.out,
    /Recovery cost: unknown \(the budget ledger is written by a newer version \(99\)\)/,
  );
  assert.match(r.out, /Monitoring: unknown \(.*unreadable\)/);
  assert.match(r.out, /Factory report for o\/r/);
  assert.doesNotMatch(r.out, /\bNaN\b|undefined/);
});

test("a damaged bundle makes every record in it unknown, with its reason", async () => {
  const r = await run(["--recovery-records", put("broken.json", "[1,2")]);
  assert.equal(r.code, 0);
  assert.match(r.out, /Incidents: unknown \(the incident ledger is unreadable\)/);
  const big = await run(["--recovery-records", put("big.json", " ".repeat(MAX_RECORD_BYTES + 1))]);
  assert.match(big.out, /Incidents: unknown \(the incident ledger is oversized\)/);
});

test("a path that names nothing, or a link, is refused with a usage error", async () => {
  const missing = await run(["--recovery-records", join(dir, "nowhere")]);
  assert.equal(missing.code, 2);
  assert.match(missing.err, /--recovery-records: .*does not exist/);
  symlinkSync(join(dir, "bundle.json"), join(dir, "link.json"));
  const link = await run(["--recovery-records", join(dir, "link.json")]);
  assert.equal(link.code, 2);
  assert.match(link.err, /is a link/);
});

test("the private names are never printed, and nothing is written to GitHub", async () => {
  const r = await run(["--recovery-records", join(dir, "bundle.json"), "--json"]);
  assert.doesNotMatch(r.out, /release\/1|Tests|Lint|\bmain\b/);
  assert.ok(r.calls.every((c) => !c.includes("-X") && !c.includes("--input")));
  assert.ok(r.calls.every((c) => c[0] === "gh"));
});

test("without the flag the report is the one it was, and other commands refuse the flag", async () => {
  const plain = await run([]);
  assert.doesNotMatch(plain.out, /CI recovery/);
  const { runner } = fakeRunner();
  for (const sub of ["sweep", "setup", "stop", "run"]) {
    const r = [];
    const code = await main(["factory", sub, "--recovery-records", dir], {
      cwd: dir,
      stdout: () => {},
      stderr: (s) => r.push(s),
      env: {},
      runner,
    });
    assert.equal(code, 2, sub);
    assert.match(r.join(), /does not take --recovery-records/, sub);
  }
});

test("the usage text names the flags and what an unreadable record shows", async () => {
  const out = [];
  await main(["--help"], { cwd: dir, stdout: (s) => out.push(s), stderr: () => {}, env: {} });
  const help = out.join("\n");
  assert.match(help, /--recovery-records <path>/);
  assert.match(help, /never as zero/);
});

test("the dashboard takes the same flags and refuses a path that names nothing before it reads", async () => {
  const { runner, calls } = fakeRunner();
  const err = [];
  const code = await main(
    ["factory", "dashboard", "--repo", "o/r", "--once", "--recovery-records", join(dir, "nowhere")],
    { cwd: dir, stdout: () => {}, stderr: (s) => err.push(s), clock: () => NOW, env: {}, runner },
  );
  assert.equal(code, 2);
  assert.match(err.join(), /factory dashboard: --recovery-records: .*does not exist/);
  assert.equal(calls.filter((c) => c[1] === "api" && c[2] === "graphql").length, 0);
});
