// The Orchestrate dashboard demo: it builds, it is the same bytes every time, and its fixtures
// reach every value the records script and the pages know. The value lists are read from the
// code (the Run Record schema, CAUSE_INFO, KIND_INFO, RANGES, the board's columns and states),
// so a value added there fails this test until a fixture under
// scripts/fixtures/dashboard-demo/orchestrate/ shows it.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  BUILT_AT,
  RUNS,
  buildOrchestrateDemo,
  demoRecords,
} from "./dashboard-demo/orchestrate.mjs";
import { COLUMNS } from "../skills/orchestrate/pages/board.mjs";
import { CAUSE_INFO, KIND_INFO } from "../skills/orchestrate/pages/dashboard.mjs";
import { RANGES } from "../skills/orchestrate/pages/teammates.mjs";
import {
  CAUSES,
  RECORD_SCHEMA,
  STAGE_RECORD_SCHEMA,
  STEP_KINDS,
} from "../skills/orchestrate/records.mjs";

const BOARD_SOURCE = readFileSync(
  new URL("../skills/orchestrate/pages/board.mjs", import.meta.url),
  "utf8",
);

/**
 * Every enum in a record schema, as `[path, values]`: `run.outcome`, `delegations[].kind`, ….
 * The records script exports its schema but not the enums inside it, so they are read from here.
 */
function enumsOf(type, path = "") {
  switch (type.type) {
    case "enum":
      return [[path, type.values]];
    case "nullable":
      return enumsOf(type.inner, path);
    case "list":
      return enumsOf(type.item, `${path}[]`);
    case "object":
      return Object.entries(type.fields).flatMap(([key, inner]) =>
        enumsOf(inner, path ? `${path}.${key.replace(/\?$/, "")}` : key.replace(/\?$/, "")),
      );
    default:
      return [];
  }
}

/** The values at a schema path across records: `delegations[].kind` reads every Delegation's kind. */
function valuesAt(records, path) {
  const walk = (value, parts) => {
    if (value === undefined || value === null) return [];
    if (parts.length === 0) return [value];
    const [head, ...rest] = parts;
    if (head.endsWith("[]")) return (value[head.slice(0, -2)] ?? []).flatMap((v) => walk(v, rest));
    return walk(value[head], rest);
  };
  return new Set(records.flatMap((r) => walk(r, path.split("."))));
}

/** The keys of a frozen object literal in a page's source: for a map the page does not export. */
function sourceKeys(source, name) {
  const body = new RegExp(`const ${name} = Object\\.freeze\\(\\{([\\s\\S]*?)\\}\\);`).exec(
    source,
  )?.[1];
  assert.ok(body, `${name} is not in board.mjs as \`const ${name} = Object.freeze({…})\``);
  return [...body.matchAll(/^\s*(?:"([^"]+)"|([A-Za-z]+)):/gm)].map((m) => m[1] ?? m[2]);
}

const files = (dir) =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((p) => statSync(join(dir, p)).isFile())
    .sort();

describe("the Orchestrate dashboard demo", () => {
  let out;
  let scenarios;
  let derived;
  let stages;
  const page = (file) => readFileSync(join(out, "orchestrate", file), "utf8");
  const boards = () => RUNS.map((r) => page(`${r.id}/board.html`));

  before(async () => {
    out = mkdtempSync(join(tmpdir(), "orchestrate-demo-test-"));
    scenarios = await buildOrchestrateDemo(out);
    ({ derived, stages } = await demoRecords());
  });
  after(() => rmSync(out, { recursive: true, force: true }));

  it("writes every file it lists, and lists every file it writes", () => {
    const listed = new Set(scenarios.map((s) => s.file.split("#")[0]));
    for (const file of listed) assert.ok(files(out).includes(file), `${file} was not written`);
    for (const file of files(out)) assert.ok(listed.has(file), `${file} is in no scenario`);
    assert.equal(new Set(scenarios.map((s) => s.scenario)).size, scenarios.length);
    for (const s of scenarios) {
      assert.ok(s.title && s.description, `${s.scenario} has a title and a description`);
      assert.ok(Array.isArray(s.shows) && s.shows.length, `${s.scenario} says what it shows`);
    }
  });

  it("derives a record for every closed run folder", () => {
    assert.deepEqual(
      derived.map((r) => r.run.id).sort(),
      RUNS.filter((r) => r.closed)
        .map((r) => r.id)
        .sort(),
    );
  });

  describe("coverage, from the code", () => {
    const named = [
      "run.outcome",
      "delegations[].kind",
      "delegations[].executor",
      "delegations[].start_route",
      "human_steps[].cause",
    ];

    it("reads the enums the spec names from the Run Record schema", () => {
      const paths = enumsOf(RECORD_SCHEMA).map(([path]) => path);
      for (const path of named) assert.ok(paths.includes(path), `no enum at ${path}`);
    });

    for (const [path, values] of enumsOf(RECORD_SCHEMA))
      it(`shows every ${path} value in some derived Run Record`, () => {
        const seen = valuesAt(derived, path);
        const missing = values.filter((v) => !seen.has(v));
        assert.deepEqual(missing, [], `no fixture derives ${path} = ${missing.join(", ")}`);
      });

    for (const [path, values] of enumsOf(STAGE_RECORD_SCHEMA).filter(([path]) => path !== "schema"))
      it(`shows every ${path} value in some Stage record`, () => {
        const seen = valuesAt(stages, path);
        assert.deepEqual(
          values.filter((v) => !seen.has(v)),
          [],
        );
      });

    it("shows every cause the records script knows, and every CAUSE_INFO key", () => {
      const seen = valuesAt(derived, "human_steps[].cause");
      for (const cause of [...Object.keys(CAUSES), ...Object.keys(CAUSE_INFO)])
        assert.ok(seen.has(cause), `no human step has cause ${cause}`);
    });

    it("shows every step kind, and every KIND_INFO key", () => {
      const seen = valuesAt(derived, "human_steps[].kind");
      for (const kind of [...STEP_KINDS, ...Object.keys(KIND_INFO)])
        assert.ok(seen.has(kind), `no human step has kind ${kind}`);
    });

    it("has avoidable and by-design steps counted, and a wait still open at close-out", () => {
      assert.ok(derived.some((r) => r.summary.avoidable > 0));
      assert.ok(derived.some((r) => r.summary.by_design > 0));
      assert.ok(derived.some((r) => r.run.open_waits > 0));
    });

    it("has an autonomous run with Rulings upheld and overturned", () => {
      assert.ok(
        derived.some(
          (r) =>
            r.run.decision_authority === "autonomous" &&
            r.rulings.upheld > 0 &&
            r.rulings.overturned > 0,
        ),
      );
    });

    it("has a Team Run spec with two teammates, in two or more repositories", () => {
      const specs = new Map();
      for (const r of derived.filter((x) => x.run.team && x.run.spec !== undefined)) {
        const key = `${r.run.repo}#${r.run.spec}`;
        specs.set(key, new Set([...(specs.get(key) ?? []), r.run.operator]));
      }
      assert.ok([...specs.values()].some((logins) => logins.size >= 2));
      assert.ok(new Set(derived.map((r) => r.run.repo).filter(Boolean)).size >= 2);
    });

    it("gives every date range of the teammates panels more runs than the one before it", () => {
      const built = Date.parse(BUILT_AT);
      const counts = [...RANGES]
        .sort(([, , a], [, , b]) => (a ?? Infinity) - (b ?? Infinity))
        .map(([key, , days]) => [
          key,
          derived.filter(
            (r) => days === null || Date.parse(r.run.closed_at) >= built - days * 86_400_000,
          ).length,
        ]);
      counts.forEach(([key, n], i) => {
        assert.ok(n > 0, `range ${key} has no run`);
        if (i > 0) assert.ok(n > counts[i - 1][1], `range ${key} adds no run`);
      });
    });

    it("puts a card in every board column", () => {
      for (const column of COLUMNS)
        assert.ok(
          boards().some((html) =>
            new RegExp(`data-column="${column}"><h2>[^<]*<span class="n">[1-9]`).test(html),
          ),
          `no board has a card in ${column}`,
        );
    });

    it("shows every board state (COLUMN_OF, read from board.mjs's source) on some card", () => {
      const states = sourceKeys(BOARD_SOURCE, "COLUMN_OF");
      assert.ok(states.length >= 10);
      const shown = new Set(
        boards().flatMap((h) => [...h.matchAll(/data-state="([^"]+)"/g)].map((m) => m[1])),
      );
      for (const state of states) assert.ok(shown.has(state), `no card is ${state}`);
    });

    it("shows every Ledger verdict (parseLedger's, read from board.mjs's source)", () => {
      const verdicts = /\/\^\((unreviewed\|[^)]+)\)\/i/.exec(BOARD_SOURCE)?.[1].split("|");
      assert.ok(verdicts?.length >= 4, "parseLedger's verdict pattern was not found");
      const shown = boards().join("\n");
      for (const v of verdicts)
        assert.match(
          shown,
          new RegExp(`class="state ruling[ "][^>]*>R\\d+ ${v}<`),
          `no ${v} Ruling`,
        );
    });
  });

  it("warns about each skipped record on the dashboard", () => {
    const html = page("dashboard.html");
    for (const warning of [
      "skipped zz-hand-edited.json: fails the safe-field check",
      "skipped zz-truncated.json: is not JSON",
      "skipped zz-copy-of-410.json: repeats a run id already shown",
      "skipped zz-unreadable.json: is not readable",
    ])
      assert.ok(html.includes(`<div class="warn">${warning}`), warning);
  });

  it("shows Stage records, the local logs banner, the --repo home and the empty dashboard", () => {
    assert.match(page("dashboard.html"), /data-panel="stage-runs"/);
    assert.match(page("dashboard.local.html"), /Activity Log \(local only\)/);
    assert.match(
      page("dashboard-repo-demo-api.html"),
      /data-home="\/repo\/github\.com\/demo-org\/demo-api"/,
    );
    assert.doesNotMatch(page("dashboard-stages-only.html"), /data-kpi=/);
    assert.match(page("dashboard-empty.html"), /0 Run Records read/);
  });

  it("orders a column oldest first, run waits and Delegation cards together, before it cuts at four", () => {
    let checked = 0;
    for (const html of boards()) {
      for (const [, col] of html.matchAll(/<section class="col"[^>]*>([\s\S]*?)<\/section>/g)) {
        // The first age on a card is when it began to wait: a run wait's, or the card's state.
        const starts = col
          .split(/<div class="card\b/)
          .slice(1)
          .map((c) => Date.parse(/data-since="([^"]+)"/.exec(c)[1]));
        assert.deepEqual(
          starts,
          [...starts].sort((a, b) => a - b),
        );
        if (/class="card run-wait"/.test(col) && starts.length > 1) checked++;
      }
    }
    assert.ok(checked > 0, "a fixture has a run wait beside a Delegation card");
  });

  it("shows a stale heartbeat, and fresh ones without the warning", () => {
    const warning = /<div class="banner stale-warning[ "][^>]*role="alert">/;
    assert.match(page("2026-12-01-33/board.html"), warning);
    for (const fresh of ["2026-12-01-spec-600", "2026-12-01-spec-700"]) {
      const html = page(`${fresh}/board.html`);
      assert.doesNotMatch(html, warning, `${fresh} is fresh`);
      assert.match(html, /"closed":false/);
    }
    assert.doesNotMatch(page("2026-12-01-33/board-no-heartbeat.html"), warning);
  });

  it("names no path on this machine", () => {
    for (const file of files(out)) {
      const text = readFileSync(join(out, file), "utf8");
      assert.ok(!text.includes(tmpdir()), `${file} names the temp folder`);
      assert.ok(!text.includes(relative("/", process.cwd())), `${file} names the checkout`);
    }
  });

  it("is the same bytes on a second build", async () => {
    const again = mkdtempSync(join(tmpdir(), "orchestrate-demo-test-"));
    try {
      const second = await buildOrchestrateDemo(again);
      assert.deepEqual(second, scenarios);
      assert.deepEqual(files(again), files(out));
      for (const file of files(out))
        assert.ok(
          readFileSync(join(out, file)).equals(readFileSync(join(again, file))),
          `${file} differs between builds`,
        );
    } finally {
      rmSync(again, { recursive: true, force: true });
    }
  });
});

it("the fixtures README lists exactly the run folders in RUNS", () => {
  const readme = readFileSync(
    new URL("./fixtures/dashboard-demo/orchestrate/README.md", import.meta.url),
    "utf8",
  );
  const listed = [...readme.matchAll(/^\| `([0-9]{4}-[0-9]{2}-[0-9]{2}-[^`]+)` +\|/gm)].map(
    (m) => m[1],
  );
  assert.deepEqual([...listed].sort(), RUNS.map((r) => r.id).sort());
});

it("the dashboard scenario's record counts are the fixtures' own", async () => {
  const out = mkdtempSync(join(tmpdir(), "orchestrate-demo-counts-"));
  try {
    const scenarios = await buildOrchestrateDemo(out);
    const { derived, stages } = await demoRecords();
    const dashboard = scenarios.find((s) => s.scenario === "orchestrate-dashboard");
    assert.match(dashboard.description, new RegExp(`over ${derived.length} derived Run Records`));
    assert.match(dashboard.description, new RegExp(`and ${stages.length} Stage records`));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
