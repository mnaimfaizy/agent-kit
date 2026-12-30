// Where the confidential audit workflow checks its installed CLI, read from
// the workflow's text: a check right before the audit and right before the
// first secret of the delivery, and one as the last step of each job. Each
// rule is also run over texts with one thing broken. Two more tests hold what
// is said of the two jobs that check nothing.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import { WORKFLOW, checkRun, parseWorkflow, readFile } from "./security-confidential-fixtures.mjs";
import {
  UNREADABLE,
  credentialsIn,
  isWriteCapable,
  jobCredentials,
  stepCredentials,
} from "./workflow-credentials.mjs";

const TEXT = readFile(WORKFLOW);
const WF = parseWorkflow();
const ALWAYS = "${{ always() }}";
const TRUSTED = { TRUSTED_SHA: "${{ github.sha }}" };

// The step right after the first check of each job.
const NEXT = { audit: "Mark the audit as launching", publish: "Mint the reporting token" };
// The secrets a step may hold before the first check, by the step. In `audit`
// the install is itself the check that comes before the start key.
const EARLIER = {
  audit: { "Unlock the identity token": ["AGENT_KIT_START_KEY"] },
  publish: {},
};

const regionOf = (job, end) => `security-confidential-${job}-${end}`;
const holds = (step, region) =>
  String(step.run ?? "").includes(`# generated:cli-resolver:${region}\n`);

/** What is wrong with the checks of a workflow's text, each as one line. */
function problemsOf(text) {
  const out = [];
  const wf = parseYamlSubset(text);
  for (const [job, next] of Object.entries(NEXT)) {
    const { steps } = wf.jobs[job];
    const places = Object.fromEntries(
      ["cli", "before", "after"].map((end) => {
        const found = steps.flatMap((s, i) => (holds(s, regionOf(job, end)) ? [i] : []));
        if (found.length !== 1) out.push(`${job}: ${found.length} steps hold ${end}`);
        return [end, found[0] ?? -1];
      }),
    );
    if (!(places.cli < places.before && places.before < places.after)) out.push(`${job}: order`);
    if (steps[places.before + 1]?.name !== next) out.push(`${job}: before ${next}`);
    if (places.after !== steps.length - 1) out.push(`${job}: last`);
    for (const end of ["before", "after"]) {
      const step = steps[places[end]] ?? {};
      const keys = ["name", "id", ...(end === "after" ? ["if"] : []), "env", "shell", "run"];
      if (Object.keys(step).join() !== keys.join()) out.push(`${job}: keys of ${end}`);
      if (step.id !== end || step.shell !== "bash") out.push(`${job}: id or shell of ${end}`);
      if (step.if !== (end === "after" ? ALWAYS : undefined)) out.push(`${job}: if of ${end}`);
      if (JSON.stringify(step.env) !== JSON.stringify(TRUSTED)) out.push(`${job}: env of ${end}`);
      if (String(step.run).trim() !== checkRun(regionOf(job, end))) out.push(`${job}: ${end}`);
    }
    if (isWriteCapable(wf, wf.jobs[job])) out.push(`${job}: a token that can write`);
    if (jobCredentials(wf, wf.jobs[job]).length) out.push(`${job}: a credential of the job`);
    steps.slice(0, places.before + 1).forEach((step, i) => {
      const given = stepCredentials(step).filter(
        (c) => c.secret !== undefined || c.credential === UNREADABLE,
      );
      const names = i > places.cli ? (EARLIER[job][step.name] ?? []) : [];
      // Not joined: a secret with no single name is null, which joins to no text.
      const same = given.length === names.length && given.every((c, n) => c.secret === names[n]);
      if (!same) out.push(`${job}: ${step.name}`);
    });
  }
  const elsewhere = Object.entries(wf.jobs).flatMap(([id, { steps }]) =>
    steps.filter((s) => /generated:cli-resolver:/.test(JSON.stringify(s))).map(() => id),
  );
  if (elsewhere.join() !== "audit,audit,audit,publish,publish,publish") out.push("other regions");
  return out;
}

// One text for each step, with the comment above it.
const PIECES = TEXT.split(/^(?=(?: {6}#[^\n]*\n)* {6}- )/m);
const SPLIT = PIECES.reduce((all, piece) => {
  // The pattern also matches inside a comment of several lines.
  if (all.length && /^(?: {6}#[^\n]*\n)+$/.test(all.at(-1))) all[all.length - 1] += piece;
  else all.push(piece);
  return all;
}, []);

const CHECKS = Object.keys(NEXT).flatMap((job) => ["before", "after"].map((end) => [job, end]));
const indexOf = (job, end) =>
  SPLIT.findIndex((p) => p.includes(`# generated:cli-resolver:${regionOf(job, end)}\n`));
/** The workflow's text with its steps changed. */
const steps = (change) => {
  assert.equal(SPLIT.join(""), TEXT);
  const all = [...SPLIT];
  change(all);
  const text = all.join("");
  assert.notEqual(text, TEXT);
  return text;
};
// A step at a job's end carries the start of the next job, which stays.
const parts = (piece) => {
  const at = /^ {2}\S/m.exec(piece)?.index ?? piece.length;
  return [piece.slice(0, at), piece.slice(at)];
};
const swap = (all, i, j) => {
  const [[a, tailA], [b, tailB]] = [parts(all[i]), parts(all[j])];
  const line = (s) => `${s.trimEnd()}\n\n`;
  all[i] = line(b) + tailA;
  all[j] = line(a) + tailB;
};

describe("the checks of the installed CLI", () => {
  it("stand where they must, each with one text", () => {
    assert.deepEqual(problemsOf(TEXT), []);
    const texts = CHECKS.map(
      ([job, end]) =>
        checkRun(regionOf(job, end)).replaceAll(regionOf(job, end), "region").split("# /")[0],
    );
    assert.equal(new Set(texts).size, 1);
  });

  it("read the prefix that the install step of their job makes", () => {
    for (const job of Object.keys(NEXT)) {
      const { run } = WF.jobs[job].steps.find((s) => holds(s, regionOf(job, "cli")));
      const [, prefix] = /^ *prefix="([^"]+)"$/m.exec(run);
      for (const end of ["before", "after"]) {
        const step = WF.jobs[job].steps.find((s) => holds(s, regionOf(job, end)));
        assert.equal(/--prefix "([^"]+)"/.exec(step.run)[1], prefix);
        assert.equal(step.run.split("agent-kit-cli").length, 2);
      }
    }
  });

  it("both installs hold one text", () => {
    const [a, b] = Object.keys(NEXT).map((job) => {
      const { run } = WF.jobs[job].steps.find((s) => holds(s, regionOf(job, "cli")));
      return run.replaceAll(regionOf(job, "cli"), "region").split("# /")[0];
    });
    assert.ok(a === b);
  });

  it("read nothing from outside but the trusted commit and the runner's folder", () => {
    for (const job of Object.keys(NEXT)) {
      for (const end of ["cli", "before", "after"]) {
        const region = regionOf(job, end);
        const { env, run } = WF.jobs[job].steps.find((s) => holds(s, region));
        assert.deepEqual(env, TRUSTED);
        assert.ok(!run.includes("${{"));
        const text = run.split(`cli-resolver:${region}\n`)[1];
        const read = new Set(text.match(/\$\{?[A-Z][A-Z0-9_]*/g));
        assert.deepEqual([...read].sort(), ["$RUNNER_TEMP", "$TRUSTED_SHA"]);
      }
    }
  });

  for (const [job, end] of CHECKS) {
    const i = indexOf(job, end);
    const broken = (name, change) =>
      it(`${job}, ${end}: ${name}`, () => {
        const problems = problemsOf(steps(change));
        assert.ok(
          problems.some((p) => p.startsWith(`${job}: `)),
          problems.join(),
        );
      });
    const inStep = (name, from, to) =>
      broken(name, (all) => {
        assert.equal(all[i].split(from).length, 2, from);
        all[i] = all[i].replace(from, () => to);
      });
    const region = `          # generated:cli-resolver:${regionOf(job, end)}\n`;
    const close = `          # /generated:cli-resolver:${regionOf(job, end)}\n`;

    broken("one step earlier", (all) => swap(all, i - 1, i));
    if (end === "before") broken("one step later", (all) => swap(all, i, i + 1));
    broken("removed", (all) => (all[i] = parts(all[i])[1]));
    broken("given twice", (all) => all.splice(i, 0, parts(all[i])[0]));
    inStep("another condition", "        env:\n", "        if: ${{ success() }}\n        env:\n");
    if (end === "after") {
      inStep("no condition", `        if: ${ALWAYS}\n`, "");
      inStep(
        "a narrower condition",
        `if: ${ALWAYS}\n        env:`,
        "if: ${{ always() && steps.cli.outputs.bin != '' }}\n        env:",
      );
      inStep(
        "its output before the region",
        region,
        `          echo "checked=true" >> "$GITHUB_OUTPUT"\n${region}`,
      );
      inStep("no output", '          echo "checked=true" >> "$GITHUB_OUTPUT"\n', "");
    }
    inStep("may fail", "        env:\n", "        continue-on-error: true\n        env:\n");
    inStep(
      "`|| true`",
      '--prefix "$RUNNER_TEMP/agent-kit-cli"\n',
      '--prefix "$RUNNER_TEMP/agent-kit-cli" || true\n',
    );
    inStep("`set +e`", region, `          set +e\n${region}`);
    inStep("a weaker `set`", "set -euo pipefail\n", "set -uo pipefail\n");
    inStep("a line after the region", close, `${close}          true\n`);
    inStep("another commit", TRUSTED.TRUSTED_SHA, "${{ needs.start.outputs.head }}");
    inStep(
      "a secret",
      "        env:\n",
      "        env:\n          KEY: ${{ secrets.anthropic_api_key }}\n",
    );
    inStep("another shell", "        shell: bash\n", "        shell: sh\n");
  }

  it("come before every secret but the start key, and before every token that can write", () => {
    // The last one is a form that the reader cannot read.
    const FORMS = [
      "${{ secrets.openai_api_key }}",
      "${{ toJSON(secrets) }}",
      "${{ secrets[inputs.x] }}",
      "${{ secrets.x",
    ];
    const PLACES = [
      ["audit", "Set up Node"],
      ["audit", "Check out the head"],
      ["audit", "Install age (pinned, checksum-verified)"],
      ["publish", "Set up Node"],
      ["publish", "Upload the Execution facts"],
    ];
    for (const [job, name] of PLACES) {
      const first = SPLIT.findIndex((p) => p.includes(`\n  ${job}:\n`));
      for (const value of FORMS) {
        const text = steps((all) => {
          const at = all.findIndex((p, i) => i > first && p.includes(`      - name: ${name}\n`));
          all[at] = all[at].replace(
            `${name}\n`,
            () => `${name}\n        env:\n          KEY: "${value}"\n`,
          );
        });
        assert.deepEqual(problemsOf(text), [`${job}: ${name}`], value);
      }
    }
    for (const job of Object.keys(NEXT)) {
      const from = TEXT.indexOf(`\n  ${job}:\n`);
      const text =
        TEXT.slice(0, from) + TEXT.slice(from).replace("contents: read", "contents: write");
      assert.deepEqual(problemsOf(text), [`${job}: a token that can write`]);
    }
  });
});

describe("the two jobs that check nothing", () => {
  const KIT = /\b(?:npm|npx|node)\b|agent-kit(?!-start:v1:)|\$AGENT_KIT\b/;
  const runsKit = (job) => job.steps.filter((s) => s.uses !== undefined || KIT.test(s.run));

  it("`start` asks for the identity token, and installs and runs no Kit package", () => {
    const { start } = WF.jobs;
    assert.deepEqual(start.permissions, { "id-token": "write" });
    const others = Object.entries(WF.jobs).filter(([, job]) => job.permissions["id-token"]);
    assert.deepEqual(
      others.map(([id]) => id),
      ["start"],
    );
    assert.deepEqual(runsKit(start), []);
    assert.equal(runsKit(WF.jobs.publish).length > 0, true);
  });

  it("`result` holds no secret, and installs and runs no Kit package", () => {
    const { result } = WF.jobs;
    assert.deepEqual(credentialsIn(result, "result"), []);
    assert.equal(String(result.permissions).trim(), "{}");
    assert.deepEqual(runsKit(result), []);
  });

  it("each way to run one is seen", () => {
    for (const run of ["npm ci", "npx x", "node a.mjs", '"$AGENT_KIT" doctor', "x/bin/agent-kit"]) {
      assert.equal(runsKit({ steps: [{ run }] }).length, 1, run);
    }
    assert.equal(runsKit({ steps: [{ uses: "a/b@c" }] }).length, 1);
  });
});
