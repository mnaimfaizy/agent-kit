// The pauses, refusals and escalations feed (#720, part of #705): one fixture per kind, the
// engine-identity check, the order and the bound, and the dashboard panel over it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { dashboardOf } from "../cli/src/factory/dashboard/model.mjs";
import { renderPage } from "../cli/src/factory/dashboard/page.mjs";
import {
  FEED_KINDS,
  FEED_MAX_ITEMS,
  FEED_WINDOW_DAYS,
  feedOf,
} from "../cli/src/factory/sweep/feed.mjs";

const BOT = "github-actions[bot]";
const NOW = Date.parse("2026-12-10T12:00:00Z");
const REPO = "o/r";
const c = (id, body, createdAt, author = BOT, extra = {}) => ({
  id,
  author,
  body,
  createdAt,
  ...extra,
});
const release = (claim, stage, outcome, extra = "") =>
  `<!-- factory:release v=1 claim=${claim} stage=${stage} attempt=1 outcome=${outcome} tokens=100 -->\nFactory release.${extra}`;
const claimBody = (released) =>
  `<!-- factory:claim v=1 engine=workflow claim=n1 stage=build attempt=1 run=9 expires=2026-12-10T13:00:00Z${released ? ` released=${released}` : ""} -->`;
const feed = (read, o = {}) => feedOf({ read, identities: [BOT], repo: REPO, now: NOW, ...o });
const issue = (number, comments, labels = [], timeline) => ({
  number,
  title: "T",
  labels,
  comments,
  ...(timeline ? { timeline } : {}),
});

const FIXTURES = {
  "released-paused": [
    { issues: [issue(3, [c(11, claimBody("paused"), "2026-12-10T10:00:00Z")])] },
    { issue: 3, reason: /build/ },
  ],
  refused: [
    {
      issues: [
        issue(4, [
          c(
            12,
            release("n1", "plan", "failed", "\nRefused: credential:openai_api_key"),
            "2026-12-10T10:00:00Z",
          ),
        ]),
      ],
    },
    { issue: 4, reason: /credential:openai_api_key/ },
  ],
  stopped: [
    {
      issues: [issue(5, [c(13, release("n1", "build", "stopped:tokens"), "2026-12-10T10:00:00Z")])],
    },
    { issue: 5, reason: /stopped:tokens/ },
  ],
  "decision-request": [
    {
      issues: [
        issue(
          6,
          [
            c(
              14,
              "<!-- factory:decision-request v=1 attempt=2 -->\n### Q1: Which API?",
              "2026-12-10T10:00:00Z",
            ),
          ],
          ["factory:needs-decision"],
        ),
      ],
    },
    { issue: 6, reason: /Which API\?/ },
  ],
  paused: [
    {
      issues: [
        issue(
          7,
          [],
          ["factory:paused"],
          [{ kind: "labeled", label: "factory:paused", actor: BOT, at: "2026-12-10T10:00:00Z" }],
        ),
      ],
    },
    { issue: 7, reason: /paused/ },
  ],
  "budget-notice": [
    {
      issues: [],
      control: {
        number: 1,
        comments: [
          c(
            15,
            "<!-- factory:budget-notice v=1 day=2026-12-10 threshold=80 -->",
            "2026-12-10T10:00:00Z",
          ),
        ],
      },
    },
    { issue: 1, reason: /80%/ },
  ],
  "gate-trip": [
    {
      issues: [],
      control: {
        number: 1,
        comments: [
          c(
            16,
            "<!-- factory:trip v=1 at=2026-12-10T09:00:00Z state=tripped -->",
            "2026-12-10T10:00:00Z",
          ),
        ],
      },
    },
    { issue: 1, reason: /gate/ },
  ],
};

for (const [kind, [read, want]] of Object.entries(FIXTURES)) {
  test(`one ${kind} marker is one feed item`, () => {
    const items = feed(read);
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, kind);
    assert.equal(items[0].issue, want.issue);
    assert.match(items[0].reason, want.reason);
    assert.match(items[0].url, /^https:\/\/github\.com\/o\/r\/issues\/\d+(#issuecomment-\d+)?$/);
    assert.ok(items[0].at);
  });

  test(`a ${kind} marker written by someone else is ignored`, { skip: kind === "paused" }, () => {
    const text = JSON.stringify(read).replaceAll(BOT, "mallory");
    assert.deepEqual(feed(JSON.parse(text), {}), []);
  });
}

test("the feed is newest first and bounded by a window and a count", () => {
  const comments = [];
  for (let i = 0; i < FEED_MAX_ITEMS + 10; i++) {
    comments.push(
      c(
        100 + i,
        release("n" + i, "build", "stopped:turns"),
        new Date(NOW - (i + 1) * 60_000).toISOString(),
      ),
    );
  }
  comments.push(
    c(
      999,
      release("old", "build", "stopped:turns"),
      new Date(NOW - (FEED_WINDOW_DAYS + 1) * 86_400_000).toISOString(),
    ),
  );
  const items = feed({ issues: [issue(9, comments)] });
  assert.equal(items.length, FEED_MAX_ITEMS);
  const times = items.map((i) => Date.parse(i.at));
  assert.deepEqual(
    times,
    [...times].sort((a, b) => b - a),
  );
  assert.ok(!items.some((i) => i.url.endsWith("#issuecomment-999")));
});

test("a plain done release and a live claim are no item", () => {
  const items = feed({
    issues: [
      issue(2, [
        c(1, release("n1", "build", "done"), "2026-12-10T10:00:00Z"),
        c(2, claimBody(), "2026-12-10T10:00:00Z"),
      ]),
    ],
  });
  assert.deepEqual(items, []);
});

test("the dashboard has a feed panel with a link per item, and panels 1 and 2 stay", () => {
  const read = {
    issues: [issue(5, [c(13, release("n1", "build", "stopped:tokens"), "2026-12-10T10:00:00Z")])],
    killSwitch: "true",
    control: null,
    identities: { workflow: BOT, orchestrate: null },
  };
  const m = dashboardOf(read, { repo: REPO, now: NOW });
  const panels = m.repos[REPO].panels;
  assert.deepEqual(Object.keys(panels).sort(), ["budget", "feed", "running"]);
  assert.equal(panels.feed.items.length, 1);
  const html = renderPage({ state: { model: m, stale: false, error: null }, mode: "once" });
  assert.match(html, /Recent pauses, refusals and escalations/);
});

test("a Refused: line by someone else is not the reason of a pause", () => {
  const items = feed({
    issues: [
      issue(
        7,
        [
          c(
            1,
            release("n1", "plan", "failed", "\nRefused: threat-pack"),
            "2026-12-10T10:00:00Z",
            "mallory",
          ),
        ],
        ["factory:paused"],
        [
          {
            kind: "labeled",
            label: "factory:paused",
            actor: "mallory",
            at: "2026-12-10T10:00:00Z",
          },
        ],
      ),
    ],
  });
  assert.equal(items.length, 1);
  assert.doesNotMatch(items[0].reason, /threat-pack/);
});

test("a wider-paths Decision Request is not a feed item, though the task is in needs-decision", () => {
  const items = feed({
    issues: [
      issue(
        8,
        [
          c(
            17,
            "<!-- factory:decision-request v=1 kind=wider-paths attempt=1 -->\n### Q1: Allow wider paths?",
            "2026-12-10T10:00:00Z",
          ),
        ],
        ["factory:needs-decision"],
      ),
    ],
  });
  assert.deepEqual(items, []);
});

test("a comment edited by someone else is ignored", () => {
  const items = feed({
    issues: [
      issue(3, [c(11, claimBody("paused"), "2026-12-10T10:00:00Z", BOT, { editor: "mallory" })]),
    ],
  });
  assert.deepEqual(items, []);
});

test("a paused task whose label event is not in the read stays in the feed with an unknown time", () => {
  const items = feed({
    issues: [
      issue(
        9,
        [c(1, release("n1", "plan", "done"), "2026-10-01T10:00:00Z")],
        ["factory:paused"],
        [],
      ),
    ],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "paused");
  assert.equal(items[0].at, null);
});

test("FEED_KINDS, which the docs list, is exactly the kinds the fixtures cover", () => {
  assert.deepEqual([...FEED_KINDS].sort(), Object.keys(FIXTURES).sort());
});
