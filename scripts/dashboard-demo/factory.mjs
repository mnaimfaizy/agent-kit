// The Factory dashboard demo: each fixture under `scripts/fixtures/dashboard-demo/factory/` is one
// moment of one repository, read through the dashboard's REAL read path (`readModel()`, so the
// model is `dashboardOf()`'s) and drawn by the REAL page (`renderPage()`). A fixture holds what a
// fake tracker and a fake `gh` answer; nothing here builds a model by hand, so a change to the
// model or the page shows in the demo, and a change the fixtures no longer fit fails it.
//
// Deterministic: no real clock (each read's clock is the fixture's `now`), no network, no real
// `gh`. A tracker method or a `gh` call the fixture does not answer throws, so a new read in the
// product fails the demo loudly until a fixture answers it.
//
// A fixture:
//   scenario, title, description, shows   what a maintainer reads in the index
//   extends       another fixture's `scenario`: its keys, with this fixture's laid over them
//   now, repo     the read's clock and the repository
//   env           the dashboard's environment (`AGENT_KIT_FACTORY_IDENTITY`), default {}
//   tracker       readState, readHeadStatuses, defaultBranch, readFile, readControl, readReleases.
//                 Any answer may be `{ "throws": "<message>" }`. `readFile` is the factory config:
//                 `{ "json": {...} }`, raw text, or null (no file). Leave `readReleases` out for a
//                 tracker that cannot read releases.
//   gh            canned answers keyed by the call's arguments joined with spaces:
//                 `{ status, stdout | json, stderr }`
//   analytics     `{ polls: [{ read } | { throws }] }`: one `factory report` read per dashboard
//                 poll (`readTracker()`'s answer, fed to the real `buildReport()`), the polls two
//                 minutes apart and ending at `now`. Left out, the read has no Analytics reader.
//   page          `{ mode: "once" | "live", state?: "reading", nextReadFails?: "<message>" }`:
//                 the server's state, as `server.mjs` keeps it (default: `--once`, a good read).
//                 A `--once` page has one read, so it takes at most one Analytics poll.
//
// States no fixture reaches, by design of the product, not of the fixtures:
//   - "The report has not been read yet.": `createAnalyticsReader()` reads on the first poll and a
//     failure sets an error, so the line never draws; "not read" is shown as no Analytics panel
//     (a read with no reader, in `quiet`), which the real command never does.
//   - an Actions run "not read": `readModel()` lists the runs of every Workflow Claim's Stage.
//   - a feed item with "no link": the link is always built from `https://github.com/<repo>`.
//   - the Daily cap's "No Stage." table: Stages are empty only when the engine is blocked, and the
//     page skips the table then.
//   - an error page in `--once` mode: `--once` exits 1 and writes no page when the read fails, so
//     the error states are drawn in live mode.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { recoveryRecordsReport } from "../../cli/src/ci-recovery/report.mjs";
import {
  ANALYTICS_DAYS,
  createAnalyticsReader,
} from "../../cli/src/factory/dashboard/analytics-panel.mjs";
import { DEFAULT_INTERVAL_MS } from "../../cli/src/factory/dashboard/command.mjs";
import { renderPage } from "../../cli/src/factory/dashboard/page.mjs";
import { readModel } from "../../cli/src/factory/dashboard/read.mjs";
import { SHIPPED_PRICE_LIST, withChecked } from "../../cli/src/factory/prices/prices.mjs";
import { SWEEP_CONFIG_PATH } from "../../cli/src/factory/sweep/run.mjs";

export const FACTORY_FIXTURES = fileURLToPath(
  new URL("../fixtures/dashboard-demo/factory/", import.meta.url),
);

/**
 * What a fixture's `pricesChecked` defaults to: before every fixture's `now`, so the Price list is
 * fresh unless a fixture says otherwise, and a read does not change when the Kit updates the list.
 */
export const DEFAULT_PRICES_CHECKED = "2026-11-20";

const ABOUT = ["scenario", "title", "description", "shows"];
const MODES = ["once", "live"];

/** The fixtures, `extends` resolved, in file-name order. */
export function factoryScenarios() {
  const raw = new Map(
    readdirSync(FACTORY_FIXTURES)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => [
        f.slice(0, -".json".length),
        JSON.parse(readFileSync(join(FACTORY_FIXTURES, f), "utf8")),
      ]),
  );
  const resolve = (name, seen = []) => {
    if (seen.includes(name))
      throw new Error(`fixture extends itself: ${[...seen, name].join(" > ")}`);
    const own = raw.get(name);
    if (!own) throw new Error(`no fixture named ${JSON.stringify(name)}`);
    const { extends: base, ...rest } = own;
    if (base === undefined) return rest;
    const parent = resolve(base, [...seen, name]);
    // `tracker` is laid over key by key, so a fixture changes one answer (the config) and keeps the rest.
    return {
      ...parent,
      ...rest,
      ...(rest.tracker ? { tracker: { ...parent.tracker, ...rest.tracker } } : {}),
    };
  };
  return [...raw.keys()].map((name) => {
    const fixture = resolve(name);
    for (const key of ABOUT) {
      if (!(key in raw.get(name))) throw new Error(`fixture ${name} has no ${key} of its own`);
    }
    if (fixture.scenario !== name) {
      throw new Error(`fixture ${name}.json names scenario ${JSON.stringify(fixture.scenario)}`);
    }
    if (!Array.isArray(fixture.shows) || !fixture.shows.length) {
      throw new Error(`fixture ${name} lists nothing it shows`);
    }
    return fixture;
  });
}

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

// Every miss is also recorded: `readDashboard()` turns a failed smaller read into a warning, and a
// fixture that does not answer a read must still fail the demo, not show a warning.
const uncanned = (misses, scenario, what) => {
  const error = new Error(`${scenario}: uncanned ${what}`);
  misses.push(error);
  return error;
};

/** A fixture answer: the value, or the error it throws. */
const answer = (value) => {
  if (value !== null && typeof value === "object" && !Array.isArray(value) && "throws" in value) {
    throw new Error(value.throws);
  }
  return clone(value);
};

function fakeTracker(misses, scenario, spec = {}) {
  const has = (key) => Object.hasOwn(spec, key);
  const need = (key, what = `tracker.${key}()`) => {
    if (!has(key)) throw uncanned(misses, scenario, what);
    return answer(spec[key]);
  };
  const tracker = {
    readState: () => need("readState"),
    readHeadStatuses: (shas) => {
      const all = need("readHeadStatuses");
      return Object.fromEntries(shas.filter((s) => Object.hasOwn(all, s)).map((s) => [s, all[s]]));
    },
    defaultBranch: () => need("defaultBranch"),
    readFile: (path, ref) => {
      if (path !== SWEEP_CONFIG_PATH || ref !== spec.defaultBranch) {
        throw uncanned(misses, scenario, `tracker.readFile(${path}, ${ref})`);
      }
      const file = need("readFile");
      if (file !== null && typeof file === "object") return JSON.stringify(file.json, null, 2);
      return file;
    },
    readControl: () => need("readControl"),
    // Answered per spec, as an object keyed by the spec's number.
    readSplitParent: (number) => {
      if (!has("readSplitParent") || !Object.hasOwn(spec.readSplitParent, number)) {
        throw uncanned(misses, scenario, `tracker.readSplitParent(${number})`);
      }
      return answer(spec.readSplitParent[number]);
    },
  };
  if (has("readReleases")) {
    // The real read asks for the comments since a time: only those are given.
    tracker.readReleases = (since) =>
      answer(spec.readReleases).filter((c) => Date.parse(c.createdAt) >= Date.parse(since));
  }
  return tracker;
}

function fakeGh(misses, scenario, canned = {}, calls) {
  return (args) => {
    const key = args.join(" ");
    calls.push(key);
    if (!Object.hasOwn(canned, key)) throw uncanned(misses, scenario, `gh call: gh ${key}`);
    const a = canned[key];
    return {
      status: a.status ?? 0,
      stdout: a.json !== undefined ? JSON.stringify(a.json) : (a.stdout ?? ""),
      stderr: a.stderr ?? "",
    };
  };
}

function fakeAnalytics(misses, scenario, spec) {
  if (!spec) return undefined;
  let next = 0;
  // `every: 1`: each poll here is one the real reader would read on (the first, then every 5th).
  return createAnalyticsReader({
    every: 1,
    readReport: () => {
      const poll = spec.polls[next++];
      if (!poll) throw uncanned(misses, scenario, `analytics poll ${next}`);
      if ("throws" in poll) throw new Error(poll.throws);
      return clone(poll.read);
    },
  });
}

/**
 * Reads a fixture the way the server or `--once` does, and returns the state the page is drawn
 * from, with every `gh` call made.
 * @returns {{ state: { model: object | null, stale: boolean, error: string | null }, mode: string, ghCalls: string[] }}
 */
export function readFactoryScenario(fixture) {
  const { scenario } = fixture;
  const page = fixture.page ?? {};
  const mode = page.mode ?? "once";
  if (!MODES.includes(mode)) throw new Error(`${scenario}: page.mode is ${JSON.stringify(mode)}`);
  const now = Date.parse(fixture.now);
  if (!Number.isFinite(now)) throw new Error(`${scenario}: now is not a time`);
  const ghCalls = [];
  const misses = [];
  const gh = fakeGh(misses, scenario, fixture.gh, ghCalls);
  const tracker = fakeTracker(misses, scenario, fixture.tracker);
  const analytics = fakeAnalytics(misses, scenario, fixture.analytics);
  // Stored recovery records are given raw, as a person would point the dashboard at them.
  const recovery = fixture.recovery
    ? ({ now: readAt }) => ({
        report: recoveryRecordsReport({
          ...clone(fixture.recovery),
          now: readAt,
          days: ANALYTICS_DAYS,
        }).report,
      })
    : undefined;
  const read = (at, over = tracker) => {
    let model;
    try {
      model = readModel({
        gh,
        repo: fixture.repo,
        env: fixture.env ?? {},
        clock: () => at,
        tracker: over,
        analytics,
        recovery,
        priceList: withChecked(SHIPPED_PRICE_LIST, fixture.pricesChecked ?? DEFAULT_PRICES_CHECKED),
      });
    } catch (error) {
      throw misses[0] ?? error;
    }
    if (misses.length) throw misses[0];
    return model;
  };

  const polls = fixture.analytics?.polls.length ?? 1;
  // `--once` makes exactly one read with a new Analytics reader: it has no earlier read to keep.
  if (mode === "once" && polls > 1)
    throw new Error(`${scenario}: a --once page makes one read, but analytics has ${polls} polls`);
  let state = { model: null, stale: false, error: null };
  for (let i = 0; i < polls; i++) {
    const at = now - (polls - 1 - i) * DEFAULT_INTERVAL_MS;
    try {
      state = { model: read(at), stale: false, error: null };
    } catch (error) {
      // `--once` writes no page for a failed read: it exits 1.
      if (mode === "once" || misses.includes(error)) throw error;
      state = { model: state.model, stale: true, error: error.message };
    }
  }
  if (page.nextReadFails) {
    // The next poll, an interval later, fails at the tracker read: the server keeps the last model.
    const failing = { ...tracker, readState: () => answer({ throws: page.nextReadFails }) };
    assert.throws(
      () => read(now + DEFAULT_INTERVAL_MS, failing),
      (error) => {
        state = { model: state.model, stale: true, error: error.message };
        return error.message === page.nextReadFails;
      },
    );
  }
  // The server's state before its first read has landed.
  if (page.state === "reading") state = { model: null, stale: false, error: null };
  return { state, mode, ghCalls };
}

/** @returns {{ html: string, model: object | null }} */
export function renderFactoryScenario(fixture) {
  const { state, mode } = readFactoryScenario(fixture);
  // A live page shows the server's default interval, as `factory dashboard` serves it.
  const intervalMs = mode === "live" ? DEFAULT_INTERVAL_MS : undefined;
  return { html: renderPage({ state, mode, intervalMs, repo: fixture.repo }), model: state.model };
}

/**
 * Writes `<outDir>/factory/<scenario>.html` for each scenario.
 * @returns {{ file: string, scenario: string, title: string, description: string, shows: string[] }[]}
 */
export function buildFactoryDemo(outDir) {
  mkdirSync(join(outDir, "factory"), { recursive: true });
  return factoryScenarios().map((fixture) => {
    const file = `factory/${fixture.scenario}.html`;
    writeFileSync(join(outDir, file), renderFactoryScenario(fixture).html);
    const { scenario, title, description, shows } = fixture;
    return { file, scenario, title, description, shows };
  });
}
