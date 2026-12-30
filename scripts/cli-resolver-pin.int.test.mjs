// The resolver in ordinary pin mode, run as a maintainer runs it, on this
// tree and on copies of it: what it writes, the template each site's profile
// picks, what it checks, and each refusal that ordinary pin mode can reach,
// with every file left as it was.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import { TEMPLATES, render } from "./cli-resolver.mjs";
import {
  APPROVED,
  CHECKS,
  EXECUTION,
  INVENTORY,
  PINS,
  PLAN,
  RECORDS,
  ROOT,
  SITES,
  commit,
  copyTree,
  edit,
  expectRefusal,
  observe,
  python,
  read,
  regionText,
  resultLines,
  runPlanContract,
  runResolver,
  sameValue,
  scratch,
  write,
} from "./cli-resolver-fixtures.mjs";

const SKIP = process.platform === "win32" ? "the copies are POSIX repositories" : false;
const PY = python();

const fresh = (t) => copyTree(scratch(t, "cli-resolver-pin-"));
const version = (repo) => JSON.parse(read(repo, "cli/package.json")).version;
// The two lines of an operational records step, written by hand.
const recordLines = (v) =>
  [
    '          npm install --global --prefix "$RUNNER_TEMP/kit" --ignore-scripts --no-audit --no-fund \\',
    `            "@mnaimfaizy/agent-kit@${v}"`,
    "",
  ].join("\n");
// Today's three lines, written by hand.
const pinLines = (v) =>
  [
    '          cd "$RUNNER_TEMP"',
    '          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \\',
    `            "@mnaimfaizy/agent-kit@${v}"`,
    "",
  ].join("\n");
/** The two approved installs hold the text with the version, once; the four checks hold one text without. */
function approvedTexts(repo, v) {
  for (const name of APPROVED) {
    const text = regionText(repo, SITES[name].file, name);
    assert.ok(text === render(TEMPLATES.release, { mode: "pin", name: PACKAGE, version: v }), name);
    assert.equal(text.split(v).length, 2);
    assert.ok(text.startsWith(`          pinned="${PACKAGE}@${v}"\n`), name);
  }
  for (const [name, { file }] of Object.entries(CHECKS)) {
    const text = regionText(repo, file, name);
    assert.ok(text === render(TEMPLATES["release-check"], { mode: "pin" }), name);
    assert.doesNotMatch(text, /@mnaimfaizy|\d\.\d+\.\d/, name);
  }
}

const PACKAGE = "@mnaimfaizy/agent-kit";
const OPEN = "          # generated:cli-resolver:plan-cli\n";
const CLOSE = "          # /generated:cli-resolver:plan-cli\n";

function cliStep(text) {
  const parsed = parseYamlSubset(text);
  const index = parsed.jobs.plan.steps.findIndex((s) => s.id === "cli");
  return { parsed, index };
}

/** The parsed workflow with that step's run left out: what generate may not touch. */
function wrappers(text) {
  const { parsed, index } = cliStep(text);
  delete parsed.jobs.plan.steps[index].run;
  return parsed;
}

describe("the resolver in ordinary pin mode", { skip: SKIP }, () => {
  it("passes check at this tree as committed", () => {
    const run = spawnSync(process.execPath, ["scripts/cli-resolver.mjs", "check"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, resultLines("ok"));
  });

  it("finds each region at the site, job and profile the inventory gives it", () => {
    const found = {};
    for (const site of JSON.parse(read(ROOT, INVENTORY)).sites) {
      for (const form of site.forms) {
        if (form.resolver === undefined) continue;
        found[form.resolver] = { file: site.key.file, job: site.key.job, profile: site.profile };
        assert.equal(form.form === "approved-fetch", APPROVED.includes(form.resolver));
      }
    }
    assert.deepEqual(Object.keys(found).sort(), [...PINS].sort());
    for (const name of PINS) assert.deepEqual(found[name], SITES[name], name);
    assert.equal(EXECUTION.length, 11);
    assert.equal(RECORDS.length, 14);
    const checks = JSON.parse(read(ROOT, INVENTORY)).checks.map(({ key, resolver }) => [
      resolver,
      { file: key.file, job: key.job },
    ]);
    assert.deepEqual(Object.fromEntries(checks), CHECKS);
    assert.equal(checks.length, 4);
  });

  it("holds today's three lines between two markers, and nothing else changes", () => {
    const text = read(ROOT, PLAN);
    assert.ok(text.includes(`${OPEN}${pinLines(version(ROOT))}${CLOSE}`));
    const without = text.replace(OPEN, "").replace(CLOSE, "");
    assert.equal(without.split("\n").length, text.split("\n").length - 2);
  });

  it("writes nothing on a second generate", (t) => {
    const repo = fresh(t);
    const before = observe(repo);
    for (let i = 0; i < 2; i++) {
      const run = runResolver(repo, ["generate"]);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, resultLines("unchanged"));
      sameValue(observe(repo), before);
    }
  });

  it("passes check when cli/package.json and the pin move together, and fails when one moves", (t) => {
    const repo = fresh(t);
    const v = version(repo);
    const next = "9.8.7-beta.4";
    edit(repo, "cli/package.json", `"version": "${v}"`, `"version": "${next}"`);
    const every = `refused: region-drift: ${PINS.join(", ")}\n`;
    const drift = runResolver(repo, ["check"]);
    assert.equal(drift.status, 1);
    assert.equal(drift.stderr, every);
    for (const name of PINS) {
      const { file } = SITES[name];
      const body = regionText(repo, file, name);
      const open = `# generated:cli-resolver:${name}\n`;
      edit(repo, file, `${open}${body}`, `${open}${body.replace(`@${v}"`, `@${next}"`)}`);
    }
    const both = runResolver(repo, ["check"]);
    assert.equal(both.status, 0, both.stderr);
    edit(repo, "cli/package.json", `"version": "${next}"`, `"version": "${v}"`);
    assert.equal(runResolver(repo, ["check"]).stderr, every);
  });

  it("fails check on an edited region, and generate rewrites only that region", (t) => {
    const repo = fresh(t);
    const committed = read(repo, PLAN);
    edit(repo, PLAN, " --no-fund \\\n", " \\\n");
    const edited = read(repo, PLAN);
    const before = observe(repo);
    const check = runResolver(repo, ["check"]);
    assert.equal(check.stderr, "refused: region-drift: plan-cli\n");
    sameValue(observe(repo), before);
    const run = runResolver(repo, ["generate"]);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, resultLines("unchanged", undefined, { "plan-cli": "written" }));
    sameValue(read(repo, PLAN), committed);
    sameValue(wrappers(read(repo, PLAN)), wrappers(edited));
    assert.equal(runResolver(repo, ["check"]).status, 0);
  });

  it("keeps bytes added before, after and between regions", (t) => {
    const repo = fresh(t);
    const text = read(repo, PLAN);
    const added = `# added before\n${text
      .replace(OPEN, `${OPEN}          echo stale\n`)
      .replace(CLOSE, `${CLOSE}          # added after the region\n`)}# added at the end\n`;
    write(repo, PLAN, added);
    assert.equal(runResolver(repo, ["generate"]).status, 0);
    sameValue(read(repo, PLAN), added.replace(`${OPEN}          echo stale\n`, OPEN));
  });

  it("gives the step's other keys, the job and the workflow as they were", (t) => {
    const repo = fresh(t);
    const edited = read(repo, PLAN).replace(pinLines(version(repo)), "          echo stale\n");
    write(repo, PLAN, edited);
    assert.equal(runResolver(repo, ["generate"]).status, 0);
    const after = read(repo, PLAN);
    sameValue(wrappers(after), wrappers(edited));
    sameValue(wrappers(after), wrappers(read(ROOT, PLAN)));
    const { parsed, index } = cliStep(after);
    assert.ok(parsed.jobs.plan.steps[index].run.includes(pinLines(version(repo))));
  });

  it(
    "loses the bin= and --version lines when the closing marker moves down",
    { skip: PY ? false : "no Python with PyYAML for the plan workflow's suite" },
    (t) => {
      const repo = fresh(t);
      assert.equal(runPlanContract(PY, repo).status, 0, runPlanContract(PY, repo).stderr);
      const tail = '          "$prefix/bin/agent-kit" --version\n\n      # The Factory\'s limits';
      edit(repo, PLAN, CLOSE, "");
      edit(repo, PLAN, tail, tail.replace("--version\n", `--version\n${CLOSE}`));
      const run = runResolver(repo, ["generate"]);
      assert.equal(run.status, 0, run.stderr);
      const contract = runPlanContract(PY, repo);
      assert.notEqual(contract.status, 0);
      assert.match(contract.stderr, /AssertionError/);
    },
  );

  it("adds no step to a job with no checkout", (t) => {
    const repo = fresh(t);
    const path = ".github/workflows/fixture-free-reusable.yml";
    const text = [
      "on:",
      "  workflow_call:",
      "jobs:",
      "  free:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Install",
      "        id: cli",
      "        run: |",
      '          prefix="$RUNNER_TEMP/agent-kit-cli"',
      "          # generated:cli-resolver:free-cli",
      "          echo stale",
      "          # /generated:cli-resolver:free-cli",
      "",
    ].join("\n");
    write(repo, path, text);
    const inventory = JSON.parse(read(repo, INVENTORY));
    inventory.sites.push({
      key: { file: path, job: "free", step: "cli" },
      profile: "execution",
      forms: [{ form: "registry-pin", matches: 1, resolver: "free-cli" }],
    });
    write(repo, INVENTORY, `${JSON.stringify(inventory, null, 2)}\n`);
    commit(dirname(repo), repo, "a job with no checkout");
    const run = runResolver(repo, ["generate"]);
    assert.equal(run.status, 0, run.stderr);
    const after = parseYamlSubset(read(repo, path));
    const before = parseYamlSubset(text);
    assert.equal(after.jobs.free.steps.length, 1);
    delete after.jobs.free.steps[0].run;
    delete before.jobs.free.steps[0].run;
    sameValue(after, before);
    assert.ok(read(repo, path).includes(pinLines(version(repo))));
  });
});

describe(
  "ordinary pin mode picks each region's template by its site's profile",
  { skip: SKIP },
  () => {
    const marked = (t) => ({ repo: fresh(t) });
    const ALL_OK = resultLines("ok");

    it("finds each site's own lines already in place: two for a record, three for execution", (t) => {
      const { repo } = marked(t);
      const v = version(repo);
      const before = observe(repo);
      const run = runResolver(repo, ["generate"]);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, ALL_OK.replaceAll(": ok", ": unchanged"));
      sameValue(observe(repo), before);
      assert.equal(runResolver(repo, ["check"]).stdout, ALL_OK);
      for (const name of RECORDS) {
        assert.equal(regionText(repo, SITES[name].file, name), recordLines(v), name);
      }
      for (const name of EXECUTION) {
        assert.equal(regionText(repo, SITES[name].file, name), pinLines(v), name);
      }
      approvedTexts(repo, v);
    });

    it("refuses the execution text in a record region, and the reverse, naming that region alone", (t) => {
      const { repo } = marked(t);
      const v = version(repo);
      const record = SITES["record-build"].file;
      edit(repo, record, recordLines(v), pinLines(v).replace('"$prefix"', '"$RUNNER_TEMP/kit"'));
      assert.equal(runResolver(repo, ["check"]).stderr, "refused: region-drift: record-build\n");
      const run = runResolver(repo, ["generate"]);
      assert.equal(run.stdout, resultLines("unchanged", undefined, { "record-build": "written" }));
      assert.equal(regionText(repo, record, "record-build"), recordLines(v));

      const implement = SITES["implement-launch-cli"].file;
      const text = read(repo, implement);
      const open = "# generated:cli-resolver:implement-launch-cli\n";
      const at = text.indexOf(open) + open.length;
      write(
        repo,
        implement,
        text.slice(0, at) + text.slice(at).replace(pinLines(v), recordLines(v)),
      );
      assert.equal(
        runResolver(repo, ["check"]).stderr,
        "refused: region-drift: implement-launch-cli\n",
      );
    });

    it(
      "moves cli/package.json and all 27 pins with release.py's bump_pins, and names one left behind",
      { skip: PY ? false : "no Python for release.py" },
      (t) => {
        const { repo } = marked(t);
        const v = version(repo);
        const next = "9.8.7-beta.4";
        const code = [
          "import json, sys",
          "sys.path.insert(0, sys.argv[1])",
          "import release",
          "changed, kept = release.bump_pins('v' + sys.argv[2], 'v' + sys.argv[3])",
          "print(json.dumps(changed))",
        ].join("\n");
        const bump = spawnSync(PY, ["-c", code, join(ROOT, "scripts"), v, next], {
          cwd: repo,
          encoding: "utf8",
        });
        assert.equal(bump.status, 0, bump.stderr);
        assert.ok(JSON.parse(bump.stdout).includes("cli/package.json (1)"), bump.stdout);
        assert.equal(version(repo), next);
        for (const name of RECORDS) {
          assert.equal(regionText(repo, SITES[name].file, name), recordLines(next), name);
        }
        for (const name of EXECUTION) {
          assert.equal(regionText(repo, SITES[name].file, name), pinLines(next), name);
        }
        approvedTexts(repo, next);
        const check = runResolver(repo, ["check"]);
        assert.equal(check.status, 0, check.stderr);
        assert.equal(check.stdout, ALL_OK);
        const behind = SITES["review-cli"].file;
        const open = "# generated:cli-resolver:review-cli\n";
        const text = read(repo, behind);
        const at = text.indexOf(open) + open.length;
        write(
          repo,
          behind,
          text.slice(0, at) + text.slice(at).replace(pinLines(next), pinLines(v)),
        );
        const drift = runResolver(repo, ["check"]);
        assert.equal(drift.status, 1);
        assert.equal(drift.stderr, "refused: region-drift: review-cli\n");
      },
    );

    it("moves every region with cli/package.json, and names the one left behind", (t) => {
      const { repo } = marked(t);
      const v = version(repo);
      const next = "9.8.7-beta.4";
      edit(repo, "cli/package.json", `"version": "${v}"`, `"version": "${next}"`);
      assert.equal(
        runResolver(repo, ["check"]).stderr,
        `refused: region-drift: ${PINS.join(", ")}\n`,
      );
      assert.equal(runResolver(repo, ["generate"]).status, 0);
      assert.equal(runResolver(repo, ["check"]).stdout, ALL_OK);
      assert.equal(regionText(repo, SITES["record-build"].file, "record-build"), recordLines(next));
      const record = SITES["example-record-build"].file;
      edit(repo, record, recordLines(next), recordLines(v));
      assert.equal(
        runResolver(repo, ["check"]).stderr,
        "refused: region-drift: example-record-build\n",
      );
    });
  },
);

describe("ordinary pin mode refuses", { skip: SKIP }, () => {
  const refused = (t, change, args, reason) => {
    const repo = fresh(t);
    change(repo);
    return expectRefusal(repo, args, reason);
  };
  const none = () => {};

  describe("usage", () => {
    const cases = {
      "no command": [],
      "an unknown command": ["write"],
      "an unknown option": ["check", "--force"],
      "an option given twice": ["check", "--candidate", "a", "--candidate", "a"],
      "an option with no value": ["check", "--candidate"],
      "an empty value": ["check", "--candidate="],
      "--admission without --candidate": ["check", "--admission", "a", "--admission-sha256", "b"],
      "--admission-sha256 alone": ["check", "--admission-sha256", "b"],
      "--admission without --admission-sha256": ["check", "--candidate", "a", "--admission", "a"],
      "--admission-sha256 without --admission": [
        "check",
        "--candidate",
        "a",
        "--admission-sha256",
        "b",
      ],
      "an absolute folder": ["check", "--candidate", "/tmp/x"],
      "a .. part": ["check", "--candidate", "a/../b"],
      "a leading ..": ["check", "--candidate", "../a"],
      "a space": ["check", "--candidate", "a b"],
      "an empty part": ["check", "--candidate", "a//b"],
      "a trailing slash": ["check", "--candidate", "a/"],
    };
    for (const [name, args] of Object.entries(cases)) {
      it(name, (t) => refused(t, none, args, "usage"));
    }
  });

  describe("pin-source", () => {
    const pkg = (text) => (repo) => write(repo, "cli/package.json", text);
    const cases = {
      "a missing cli/package.json": (repo) => rmSync(join(repo, "cli/package.json")),
      "a list": pkg("[]\n"),
      "text that is not JSON": pkg("{\n"),
      "another name": pkg('{ "name": "agent-kit", "version": "1.0.0" }\n'),
      "the version latest": pkg('{ "name": "@mnaimfaizy/agent-kit", "version": "latest" }\n'),
      "a range": pkg('{ "name": "@mnaimfaizy/agent-kit", "version": "^1.0.0" }\n'),
      "no version": pkg('{ "name": "@mnaimfaizy/agent-kit" }\n'),
    };
    for (const [name, change] of Object.entries(cases)) {
      it(name, (t) => refused(t, change, ["generate"], "pin-source"));
    }
  });

  describe("region-markers", () => {
    const other = ".github/workflows/agent-review-reusable.yml";
    it("a region name used in a second file", (t) =>
      refused(
        t,
        (repo) =>
          write(
            repo,
            other,
            `${read(repo, other)}# generated:cli-resolver:plan-cli\n# /generated:cli-resolver:plan-cli\n`,
          ),
        ["generate"],
        "region-markers",
      ));
    it("a region opened inside another", (t) =>
      refused(
        t,
        (repo) => edit(repo, PLAN, OPEN, `${OPEN}          # generated:cli-resolver:inner\n`),
        ["generate"],
        "region-markers",
      ));
    it("a mistyped marker in another workflow", (t) =>
      refused(
        t,
        (repo) => write(repo, other, `${read(repo, other)}# generated:cli_resolver:x\n`),
        ["check"],
        "region-markers",
      ));
    it("a CR in the file that holds the markers", (t) =>
      refused(
        t,
        (repo) => edit(repo, PLAN, "name: agent-plan-reusable\n", "name: agent-plan-reusable\r\n"),
        ["generate"],
        "region-markers",
      ));
    it("before the inventory is read", (t) =>
      refused(
        t,
        (repo) => {
          edit(repo, PLAN, CLOSE, "");
          write(repo, INVENTORY, "not json\n");
        },
        ["generate"],
        "region-markers",
      ));
  });

  describe("region-inventory", () => {
    it("a form on the resolver with no region", (t) =>
      refused(
        t,
        (repo) => {
          edit(repo, PLAN, OPEN, "");
          edit(repo, PLAN, CLOSE, "");
        },
        ["generate"],
        "region-inventory",
      ));
    it("a region the inventory does not name", (t) =>
      refused(
        t,
        (repo) => edit(repo, INVENTORY, '"resolver": "plan-cli"', '"resolver": "plan-cli-other"'),
        ["check"],
        "region-inventory",
      ));
    it("a resolver name on two forms", (t) =>
      refused(
        t,
        (repo) => {
          const inventory = JSON.parse(read(repo, INVENTORY));
          inventory.sites[0].forms[0].resolver = "plan-cli";
          write(repo, INVENTORY, JSON.stringify(inventory));
        },
        ["generate"],
        "region-inventory",
      ));
    const checks = (change) => (repo) => {
      const inventory = JSON.parse(read(repo, INVENTORY));
      change(inventory);
      write(repo, INVENTORY, JSON.stringify(inventory));
    };
    const name = "security-confidential-audit-before";
    for (const [what, change] of Object.entries({
      "a check on no list": (i) => delete i.checks,
      "checks that are no list": (i) => (i.checks = { ...i.checks }),
      "a check that is no object": (i) => i.checks.push(null),
      "a check with no key": (i) => delete i.checks[0].key,
      "a check whose region is not there": (i) => (i.checks[0].resolver = "other-check"),
      "a check left out": (i) => i.checks.shift(),
      "a check named twice": (i) => i.checks.push(i.checks[0]),
      "a region that is a site's and a check's": (i) =>
        i.sites[0].forms.push({ form: "registry-pin", matches: 1, resolver: name }),
      "a check that names a site's region": (i) => (i.checks[0].resolver = "plan-cli"),
    })) {
      for (const command of ["generate", "check"]) {
        it(`${what}, in ${command}`, (t) =>
          refused(t, checks(change), [command], "region-inventory"));
      }
    }
    it("an inventory that is not JSON", (t) =>
      refused(t, (repo) => write(repo, INVENTORY, "{"), ["generate"], "region-inventory"));
  });

  describe("region-misplaced", () => {
    const key = (step) => (repo) => {
      const inventory = JSON.parse(read(repo, INVENTORY));
      const site = inventory.sites.find((s) => s.key.file === PLAN && s.key.step === "cli");
      Object.assign(site.key, step);
      write(repo, INVENTORY, JSON.stringify(inventory));
    };
    it("markers in another step than the inventory's key names", (t) =>
      refused(t, key({ step: "path" }), ["generate"], "region-misplaced"));
    it("an inventory key in another job", (t) =>
      refused(t, key({ job: "publish" }), ["generate"], "region-misplaced"));
    it("an inventory key in another file", (t) =>
      refused(
        t,
        key({ file: ".github/workflows/agent-review-reusable.yml" }),
        ["generate"],
        "region-misplaced",
      ));
    it("markers outside the run script", (t) =>
      refused(
        t,
        (repo) => {
          edit(repo, PLAN, OPEN, "");
          edit(
            repo,
            PLAN,
            "        id: cli\n",
            `        id: cli\n${OPEN.replace("          ", "        ")}`,
          );
        },
        ["generate"],
        "region-misplaced",
      ));
    it("a marker below or above the script's indentation", (t) =>
      refused(
        t,
        (repo) => edit(repo, PLAN, CLOSE, `  ${CLOSE}`),
        ["generate"],
        "region-misplaced",
      ));
    it("markers in a run key under the step's env", (t) =>
      refused(
        t,
        (repo) => {
          edit(repo, PLAN, OPEN, "");
          edit(repo, PLAN, CLOSE, "");
          const pin = pinLines(version(repo));
          edit(
            repo,
            PLAN,
            "        env:\n          KIT_REPOSITORY: ${{ github.repository == 'mnaimfaizy/agent-kit' }}\n          # The default branch's commit the checkout holds.\n          TRUSTED_SHA: ${{ steps.path.outputs.trusted_sha }}\n        shell: bash\n",
            `        env:\n         run: |\n${OPEN}${pin}${CLOSE}         KIT_REPOSITORY: \${{ github.repository == 'mnaimfaizy/agent-kit' }}\n         TRUSTED_SHA: \${{ steps.path.outputs.trusted_sha }}\n        shell: bash\n`,
          );
          const step = parseYamlSubset(read(repo, PLAN)).jobs.plan.steps.find(
            (s) => s.id === "cli",
          );
          assert.ok(step.env.run.includes("generated:cli-resolver:plan-cli"));
          assert.ok(!step.run.includes("generated:cli-resolver"));
          assert.ok(step.run.includes(pin.split("\n")[2].trim()));
        },
        ["check"],
        "region-misplaced",
      ));
    it("markers that span two steps", (t) =>
      refused(
        t,
        (repo) => {
          edit(repo, PLAN, CLOSE, "");
          edit(
            repo,
            PLAN,
            "          node .github/agent-factory/sweep.mjs stage-limits",
            `${CLOSE}          node .github/agent-factory/sweep.mjs stage-limits`,
          );
        },
        ["generate"],
        "region-misplaced",
      ));
  });

  describe("region-profile", () => {
    const profile = (value) => (repo) => {
      const inventory = JSON.parse(read(repo, INVENTORY));
      const site = inventory.sites.find((s) => s.key.file === PLAN && s.key.step === "cli");
      if (value === undefined) delete site.profile;
      else site.profile = value;
      write(repo, INVENTORY, JSON.stringify(inventory));
    };
    for (const [name, value] of [
      ["a site with no profile", undefined],
      ["an unknown profile", "executions"],
      ["a profile in another case", "Execution"],
      ["a profile that is not text", 1],
      ["a list that holds a known profile", ["execution"]],
      ["the publisher profile, which has no template", "publisher"],
      ["the internal profile, which has no template", "internal"],
      ["a name of the object's prototype", "toString"],
    ]) {
      it(name, (t) => {
        const run = refused(t, profile(value), ["generate"], "region-profile");
        assert.equal(run.stderr, "refused: region-profile: plan-cli\n");
      });
      it(`${name}, in check`, (t) => refused(t, profile(value), ["check"], "region-profile"));
    }

    const site = (change) => (repo) => {
      const inventory = JSON.parse(read(repo, INVENTORY));
      const at = (resolver) =>
        inventory.sites.findIndex((s) => s.forms.some((f) => f.resolver === resolver));
      change(inventory, at);
      write(repo, INVENTORY, JSON.stringify(inventory));
    };
    for (const [name, change, region] of [
      [
        "a check beside an ordinary pin",
        (i, at) => (i.sites[at(APPROVED[0])].forms[0].form = "registry-pin"),
        "security-confidential-audit-before",
      ],
      [
        "a check beside a site with no profile",
        (i, at) => delete i.sites[at(APPROVED[1])].profile,
        APPROVED[1],
      ],
      [
        "the form of an approved install at a record site",
        (i, at) => (i.sites[at("record-build")].forms[0].form = "approved-fetch"),
        "record-build",
      ],
    ]) {
      it(name, (t) => {
        const run = refused(t, site(change), ["generate"], "region-profile");
        assert.equal(run.stderr, `refused: region-profile: ${region}\n`);
      });
    }

    it("a check in a job with two install sites on the resolver", (t) => {
      const { file } = CHECKS["security-confidential-audit-before"];
      const next = "      - name: Check the CLI before the audit\n";
      const step = [
        "      - name: Another install",
        "        id: other",
        "        shell: bash",
        "        run: |",
        '          prefix="$RUNNER_TEMP/other"',
        "          # generated:cli-resolver:other-cli",
        "          # /generated:cli-resolver:other-cli",
        "",
        next,
      ].join("\n");
      const run = refused(
        t,
        (repo) => {
          edit(repo, file, next, step);
          site((i, at) => {
            const other = structuredClone(i.sites[at("plan-cli")]);
            other.key = { file, job: "audit", step: "other" };
            other.forms = [{ form: "registry-pin", matches: 1, resolver: "other-cli" }];
            i.sites.push(other);
          })(repo);
        },
        ["generate"],
        "region-profile",
      );
      assert.equal(run.stderr, "refused: region-profile: security-confidential-audit-before\n");
    });

    it("a check in a job with no install site on the resolver", (t) =>
      refused(
        t,
        (repo) => {
          const file = CHECKS["security-confidential-audit-before"].file;
          const text = read(repo, file);
          const from = text.indexOf(`          # generated:cli-resolver:${APPROVED[0]}\n`);
          const close = `          # /generated:cli-resolver:${APPROVED[0]}\n`;
          write(repo, file, text.slice(0, from) + text.slice(text.indexOf(close) + close.length));
          site((i, at) => i.sites.splice(at(APPROVED[0]), 1))(repo);
        },
        ["check"],
        "region-profile",
      ));
  });

  describe("template-invalid, with a hostile template in the copy's resolver", () => {
    const FIRST = 'text: String.raw`          cd "$RUNNER_TEMP"\n';
    const HOSTILE = {
      "a line below the marker's indentation": "permissions: write-all",
      "a tab": "          \techo x",
      "an expression": '          echo "\\${{ github.token }}"',
      "a secrets reference": "          echo secrets.anthropic_api_key",
      GITHUB_ENV: '          echo "A=1" >> "$GITHUB_ENV"',
      GITHUB_PATH: '          echo "/x" >> "$GITHUB_PATH"',
      GITHUB_OUTPUT: '          echo "bin=/x" >> "$GITHUB_OUTPUT"',
      GITHUB_STATE: '          echo "a=1" >> "$GITHUB_STATE"',
      "a workflow command": "          ::add-mask::x",
      "an echoed workflow command": '          echo "::stop-commands::x"',
      "a marker": "          # generated:cli-resolver:other",
      "a placeholder too many": '          echo "{{version}}"',
    };
    for (const [name, line] of Object.entries(HOSTILE)) {
      it(name, (t) =>
        refused(
          t,
          (repo) => {
            edit(repo, PLAN, " --no-fund \\\n", " \\\n");
            edit(repo, "scripts/cli-resolver.mjs", FIRST, `${FIRST}${line}\n`);
          },
          ["generate"],
          "template-invalid",
        ),
      );
    }
    it("a placeholder too few", (t) =>
      refused(
        t,
        (repo) =>
          edit(
            repo,
            "scripts/cli-resolver.mjs",
            '--prefix "$prefix" --ignore-scripts --no-audit --no-fund \\\n            "{{name}}@{{version}}"',
            '--prefix "$prefix" --ignore-scripts --no-audit --no-fund \\\n            "@mnaimfaizy/agent-kit@{{version}}"',
          ),
        ["generate"],
        "template-invalid",
      ));
  });

  describe("in the order of the table", () => {
    it("usage before pin-source", (t) =>
      refused(t, (repo) => write(repo, "cli/package.json", "[]"), ["generate", "--x"], "usage"));
    it("pin-source before region-markers", (t) =>
      refused(
        t,
        (repo) => {
          write(repo, "cli/package.json", "[]");
          edit(repo, PLAN, CLOSE, "");
        },
        ["generate"],
        "pin-source",
      ));
    it("region-misplaced before region-profile", (t) =>
      refused(
        t,
        (repo) => {
          edit(repo, PLAN, CLOSE, `  ${CLOSE}`);
          const inventory = JSON.parse(read(repo, INVENTORY));
          delete inventory.sites.find((s) => s.key.file === PLAN && s.key.step === "cli").profile;
          write(repo, INVENTORY, JSON.stringify(inventory));
        },
        ["generate"],
        "region-misplaced",
      ));
    it("region-profile before template-invalid", (t) =>
      refused(
        t,
        (repo) => {
          const inventory = JSON.parse(read(repo, INVENTORY));
          inventory.sites.find((s) => s.key.file === PLAN && s.key.step === "cli").profile = "x";
          write(repo, INVENTORY, JSON.stringify(inventory));
          edit(
            repo,
            "scripts/cli-resolver.mjs",
            'text: String.raw`          cd "$RUNNER_TEMP"',
            'text: String.raw`\tcd "$RUNNER_TEMP"',
          );
        },
        ["generate"],
        "region-profile",
      ));
    it("region-inventory before region-misplaced", (t) =>
      refused(
        t,
        (repo) => {
          edit(repo, PLAN, CLOSE, `  ${CLOSE}`);
          write(repo, INVENTORY, "{");
        },
        ["generate"],
        "region-inventory",
      ));
  });
});
