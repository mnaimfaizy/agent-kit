// Data for docs/explainers/qa-end-to-end.html (QA end to end). Every fact comes from the brief,
// checked against source at main b9929a17; refs are repository-relative. Ids, numbers and shas in
// the story are example values; the rules are the source's.
const QP = "skills/qa-plan/SKILL.md";
const QAN = "skills/qa-plan/ANATOMY.md";
const QAD = "skills/qa-plan/adapter.mjs";
const TP = "skills/qa-plan/two-point.mjs";
const MQ = "skills/manual-qa/SKILL.md";
const MAD = "skills/manual-qa/adapter.mjs";
const WEB = "skills/manual-qa/web.mjs";
const HTTP = "skills/manual-qa/http.mjs";
const SBD = "skills/manual-qa/storyboard.mjs";
const MP4 = "skills/manual-qa/mp4.mjs";
const REP = "skills/manual-qa/report.mjs";
const DEC = "cli/src/factory/qa/decide.mjs";
const FRE = "cli/src/factory/qa/report.mjs";
const FCO = "cli/src/factory/qa/command.mjs";
const CQA = "cli/src/factory/checks/qa.mjs";
const STC = "cli/src/factory/checks/stage-check.mjs";
const RUW = ".github/workflows/factory-qa-reusable.yml";
const CAW = ".github/workflows/factory-qa.yml";
const SHT = "scripts/qa-shared-files-contract.static.test.mjs";
const DT = "scripts/factory-qa-declare.static.test.mjs";
const A3 = "docs/adr/0003-qa-is-two-skills-joined-by-a-copied-plan-format.md";
const A8 = "docs/adr/0008-manual-qa-ships-a-playwright-driver-for-the-web-surface.md";
const A20 = "docs/adr/0020-a-qa-video-shows-the-sign-in.md";
const A32 = "docs/adr/0032-autonomous-qa-handover-nothing-asked-mid-run.md";
const A33 = "docs/adr/0033-qa-report-summary-is-the-post-with-a-strict-header.md";
const A45 = "docs/adr/0045-a-promise-that-needs-two-surfaces-is-planned-as-two-scenarios.md";
const A48 =
  "docs/adr/0048-the-qa-stage-posts-the-report-as-the-engine-and-holds-what-it-did-not-run.md";
const EXC = "examples/factory/factory-config.json";
const OWN = ".github/factory/config.json";

export const P = {
  QP,
  QAN,
  QAD,
  TP,
  MQ,
  MAD,
  WEB,
  HTTP,
  SBD,
  MP4,
  REP,
  DEC,
  FRE,
  FCO,
  CQA,
  STC,
  RUW,
  CAW,
  SHT,
  DT,
  A3,
  A8,
  A20,
  A32,
  A33,
  A45,
  A48,
  EXC,
  OWN,
};

// Example values, written in full where an entry's real shape needs them.
export const HEAD = "c0ffee1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b";
export const BASE = "4f1c0e2b7a9d3c5e8f6a1b2c3d4e5f6071829304";
export const MARKER = "<!-- qa-plan format=5 subject=#118 pr=#130 -->";
export const MARKER_SHORT = "format=5 subject=#118 pr=#130";
export const HEADER = `QA Report: result=passed; commit=${HEAD}; left-for-person=1; deferred=0`;
// The header as a zone shows it: the same on both sides of the handoff, the commit cut to 7.
export const HEADER_SHORT = "result=passed; commit=c0ffee1…; left-for-person=1; deferred=0";

const SECTIONS =
  "1. ## Anchors\n2. ## What automation already proves\n3. ## Expected red herrings\n4. ## Run brief\n5. ## Setup\n6. ## Scenarios\n7. ## Sign-off checklist\n8. ## Stop and do not merge if\n9. ## Execution record";
const S1 =
  "### S1: The refresh cookie is HttpOnly\n- **Why only a human can prove it:** …\n- **Signs in as:** `user`\n- **Surface:** `api`\n- **Observes:** `httponly-cookies`\n- **Capture:** `transcript`\n- **Steps:** …\n- **Expected result:** …\n- **A failure means:** …";
const S2 =
  "### S2: An admin's password reset ends the user's session\n- **Why only a human can prove it:** …\n- **Sessions:** A = `user`, B = `admin`\n- **Surface:** `web`\n- **Capture:** `video`\n- **Story:**\n  1. The user signs in and opens their profile.\n  2. The admin signs in, sets a new password for the user, and sees it saved.\n  3. The user reloads their profile and lands on the sign-in page.\n- **Steps:** …\n- **Expected result:** session A shows **Sign in to continue**; session B shows **Password updated**.\n- **A failure means:** …";
const LABELS =
  "Why only a human can prove it · Signs in as (or Sessions) · Creates · Surface · Service ·\nObserves · Capture · Story · Steps · Expected result · Expected before · A failure means ·\nIf this fails, first rule out   (each only where the scenario needs it)";
const DRIVERS =
  "web.mjs                          screen\nhost's built-in browser          screen, body          (not headers)\nClaude in Chrome                 screen                (headers not promised)\nhttp.mjs, and curl               headers, cookies, httponly-cookies, status, body\niOS simulator tool               screen\nAndroid emulator tool            screen\ndesktop control                  screen\nany other browser tool           screen\na driver that opens file://      local-file";
const SEQUENCE =
  '{\n  "actions": [\n    { "session": "A", "goto": "/sign-in" },\n    { "session": "A", "fill": { "label": "Email" }, "value": "{{env:QA_A_EMAIL}}" },\n    { "session": "A", "fill": { "label": "Password" }, "value": "{{env:QA_A_PASSWORD}}" },\n    { "session": "A", "click": { "role": "button", "name": "Sign in" } },\n    { "session": "A", "step": "A opens Profile", "subject": { "role": "heading" } },\n    …\n    { "session": "B", "step": "B sees Password updated", "subject": { "text": "Password updated" } },\n    { "session": "A", "step": "A lands on the sign-in page", "subject": { "text": "Sign in to continue" } }\n  ]\n}\nactions: goto · click · fill (value) · press · wait (timeoutMs) · step (subject, timeoutMs)\nonly key of the file: "actions"; a placeholder goes only in a fill\'s value';
const RECORD =
  '{ "session": "A", "index": 1, "caption": "A signs in", "still": null, "subject": null,\n  "text": null, "atMs": 4210, "withheld": "a password field holds a value", "masked": [] }\n{ "session": "B", "index": 4, "caption": "B sees Password updated", "still": "step-04-b.png",\n  "subject": { "x": 512, "y": 96, "width": 240, "height": 32 }, "text": "Password updated",\n  "atMs": 9870, "withheld": null, "masked": ["QA_B_EMAIL"] }\n\nwithheld, the three field reasons (verbatim):\n  "a frame\'s fields could not be read, so the still is withheld"\n  "a password field holds a value"\n  "a field holds a sign-in value"\nA subset: further reasons exist when a value on screen cannot be redacted, each starting\n  "a sign-in value is on the screen, and it could not be redacted: …",\nand one when the pointer cannot be taken out of the page.';
const COMMENT =
  "<!-- qa-report -->\n\n" +
  HEADER +
  "\n\n## QA Report\n\nRun by an agent on `c0ffee1` (<target, surfaces, date>). Result: **QA passed**\n\n| Scenario | Result | Notes |\n| -------- | ------ | ----- |\n| S1: The refresh cookie is HttpOnly | PASS | |\n| S2: An admin's password reset ends the user's session | PASS | |\n\n### Failures and how each was resolved\n\nNone.\n\n### Left for a person\n\n- [local] docs/x.html says the token lasts 30 days";
const GRAMMARS =
  "QA Report: result=passed|failed; commit=<sha>; left-for-person=<n>; deferred=<n>\nQA Report: no manual QA needed; commit=<sha>\n<sha>: 40 hex digits, or 64 (SHA-256)\n<n> both readers accept: 0, or 1 to 6 digits with no leading zero";
const MAPPING =
  "started                        → pending   qa started\nno valid header                → error     no valid qa result\nheader for another commit      → error     qa result is for another commit\nno manual QA needed            → success   passed\nresult=failed                  → failure   failed\nresult=passed, left-for-person=0 → success passed\nresult=passed, left-for-person=n → success passed; held n";

export const DATA = {
  about:
    "QA end to end: what travels from qa-plan to manual-qa, which driver runs each scenario and what evidence it keeps, and what the posted header must say for the Factory's factory/qa status.",
  zones: [
    {
      id: "compose",
      label: "qa-plan",
      role: "developer's checkout",
      refs: [QP + ":12", QP + ":35"],
    },
    {
      id: "plan",
      label: "QA Plan file",
      role: "contract 1",
      contract: true,
      refs: [QAN + ":9-21", QAN + ":24"],
    },
    {
      id: "runner",
      label: "manual-qa",
      role: "the runner",
      refs: [MQ + ":12", MQ + ":186"],
    },
    {
      id: "drivers",
      label: "Drivers",
      role: "one per scenario",
      refs: [MQ + ":188-191"],
    },
    {
      id: "app",
      label: "App under test",
      role: "stack or url",
      refs: [QAN + ":74"],
    },
    {
      id: "evidence",
      label: "working_dir evidence",
      role: "local",
      refs: [MQ + ":396", MQ + ":397", MQ + ":400", MQ + ":401"],
    },
    {
      id: "pr",
      label: "Pull request",
      role: "comments",
      refs: [QP + ":215-230", REP + ":18"],
    },
    {
      id: "factory",
      label: "Factory QA Stage",
      role: "no agent · runs nothing",
      refs: [DEC + ":70", CQA + ":72"],
    },
  ],
  edges: [
    { id: "compose-plan", a: "compose", b: "plan" },
    { id: "compose-pr", a: "compose", b: "pr" },
    { id: "plan-runner", a: "plan", b: "runner" },
    { id: "runner-drivers", a: "runner", b: "drivers" },
    { id: "drivers-app", a: "drivers", b: "app" },
    { id: "drivers-evidence", a: "drivers", b: "evidence" },
    { id: "runner-evidence", a: "runner", b: "evidence" },
    { id: "runner-pr", a: "runner", b: "pr" },
    { id: "factory-pr", a: "factory", b: "pr" },
  ],
  actors: {
    compose: "qa-plan (the developer's agent)",
    runner: "manual-qa (the runner)",
    drivers: "A driver",
    factory: "The Factory's engine (no agent)",
  },
  initial: {
    compose: [
      { key: "anchors", label: "anchors", value: "none" },
      { key: "claims", label: "claims", value: "none" },
      { key: "residue", label: "Residue", value: "none" },
      { key: "check", label: "plan check", value: "not run" },
    ],
    plan: [
      { key: "marker", label: "marker", value: "none", kind: "contract" },
      { key: "sections", label: "sections", value: "none" },
      { key: "scenarios", label: "scenarios", value: "none" },
      { key: "review", label: "Sign-off", value: "none" },
    ],
    runner: [
      { key: "plan", label: "plan read", value: "none", kind: "contract" },
      { key: "check", label: "plan check", value: "not run" },
      { key: "s1", label: "S1", value: "not run" },
      { key: "s2", label: "S2", value: "not run" },
      { key: "headline", label: "headline", value: "none" },
    ],
    drivers: [
      { key: "http", label: "http.mjs", value: "idle" },
      { key: "web", label: "web.mjs", value: "idle" },
      { key: "fallback", label: "harness browser", value: "if web.mjs exits 2" },
    ],
    app: [
      { key: "target", label: "target", value: "stack or url" },
      { key: "sessions", label: "sessions", value: "none" },
    ],
    evidence: [
      { key: "http", label: "api log", value: "none" },
      { key: "steps", label: "web steps", value: "none" },
      { key: "video", label: "recordings", value: "none" },
      { key: "built", label: "built", value: "none" },
      { key: "left", label: "left working_dir", value: "nothing" },
    ],
    pr: [
      { key: "plan", label: "plan", value: "none" },
      { key: "report", label: "person's report", value: "none" },
      { key: "header", label: "its header", value: "none", kind: "contract" },
      { key: "engine", label: "engine's report", value: "none" },
      { key: "engineHeader", label: "its header", value: "none", kind: "contract" },
    ],
    factory: [
      { key: "verdict", label: "verdict", value: "none" },
      { key: "header", label: "header read", value: "none", kind: "contract" },
      { key: "status", label: "factory/qa", value: "none" },
    ],
  },
  chapters: [
    {
      id: "compose",
      title: "What does a QA Plan contain?",
      settles: "Only the Residue: what a passing CI run does not prove.",
      end: {
        "compose.residue": "S1 api · S2 web · 1 Review box",
        "compose.check": "✓ adapter.mjs plan: exit 0",
        "plan.marker": MARKER_SHORT,
        "plan.scenarios": "S1 api · S2 web (A, B · video)",
        "plan.review": "[ ] Review: [local] docs/x.html …",
      },
      beats: [
        {
          id: "compose-1",
          in: "compose",
          actor: "compose",
          caption: "Pin one pull request at one head; local HEAD must match.",
          delta: [{ zone: "compose", key: "anchors", value: "#130 at c0ffee1" }],
          refs: [QP + ":60-70"],
          detail: {
            shape:
              "find-pull-request: number, url, state, isDraft, baseRefName, headRefName, headRefOid and the issues it closes (gh pr view, or glab on a merge request)\nstops when: the checkout is on the default branch or a detached head;\n            the branch has no open pull request;\n            the local HEAD is not the pull request's head commit",
            note: "Without the tracker's CLI, it asks for the pull request's URL; it never composes a plan for a change with no pull request.",
          },
        },
        {
          id: "compose-2",
          in: "compose",
          actor: "compose",
          caption: "two-point.mjs runs suites at merge-base and head; a regression stops it.",
          delta: [{ zone: "compose", key: "claims", value: "tagged [observed]" }],
          refs: [TP + ":43-44", QP + ":115-119", QP + ":35"],
          detail: {
            shape:
              "exit 0  no regression: read the table row by row\nexit 1  a regression: stop; the plan is not worth writing until it is fixed\nexit 2  nothing was compared: go on without it, every claim [reconstructed]",
            note: "Every coverage claim is tagged [observed] (seen test by test at both points) or [reconstructed].",
          },
        },
        {
          id: "compose-3",
          in: "compose",
          actor: "compose",
          caption: "A green suite against doubles does not prove a live path.",
          delta: [{ zone: "compose", key: "residue", value: "promise → Residue" }],
          refs: [QP + ":129"],
          detail: {
            note: "A suite that replaces a service the QA Stack provides (a database, a cache, a queue) with a double proves the code against the double, so the live path stays in the Residue.",
          },
        },
        {
          id: "compose-4",
          in: "compose",
          actor: "compose",
          caption: "Surface comes from what the result observes, not from config.",
          delta: [{ zone: "compose", key: "residue", value: "S1 api · S2 web" }],
          refs: [QP + ":174", QP + ":178"],
          detail: {
            shape:
              "headers, cookies, httponly-cookies, status  → api\nbody                                        → api, and some web drivers\nscreen                                      → web, desktop or mobile\nlocal-file                                  → a surface whose driver opens file://",
            note: "S1 must see an HttpOnly cookie, so it is api with Observes: httponly-cookies. S2 must see two screens, so it is web.",
          },
        },
        {
          id: "compose-5",
          in: "compose",
          actor: "compose",
          caption: "Status plus screen needs two scenarios, one per Surface.",
          delta: [],
          refs: [A45 + ":7", QP + ":178"],
          detail: {
            note: "A scenario drives exactly one Surface with one driver. adapter.mjs plan refuses one scenario whose Observes: no single Surface can see, and says to split it.",
          },
        },
        {
          id: "compose-6",
          in: "compose",
          actor: "compose",
          caption: "Reading-only promise becomes a Review: [local] box, not a scenario.",
          delta: [{ zone: "compose", key: "residue", value: "S1 api · S2 web · 1 Review box" }],
          refs: [QP + ":172"],
          detail: {
            shape:
              "## Sign-off checklist\n- [ ] Review: [local] docs/x.html says the token lasts 30 days",
            note: "local is for a promise to read before the merge; a deferred Place is for one that depends on staging or production. No run checks a Review box; only a person ticks it.",
          },
        },
        {
          id: "compose-7",
          from: "compose",
          to: "plan",
          actor: "compose",
          msg: "qa-plan-pr-130.md",
          caption: "Write the draft with marker format=5; adapter.mjs plan must exit 0.",
          delta: [
            { zone: "plan", key: "marker", value: MARKER_SHORT },
            { zone: "plan", key: "sections", value: "nine, in order" },
            { zone: "plan", key: "scenarios", value: "S1 api · S2 web (A, B · video)" },
            { zone: "plan", key: "review", value: "[ ] Review: [local] docs/x.html …" },
            { zone: "compose", key: "check", value: "✓ adapter.mjs plan: exit 0" },
          ],
          refs: [QP + ":206", QAD + ":1736", QAD + ":1824"],
          detail: {
            shape:
              MARKER +
              "   ← line 1\n# <title>\n…nine sections…\n\nnode <skill>/adapter.mjs plan <working_dir>/qa-plan-pr-130.md   → must exit 0",
            note: "It is the same check manual-qa runs before it accepts a plan.",
          },
        },
      ],
    },
    {
      id: "deliver",
      title: "Where does the plan go, and what crosses?",
      settles: "The file is the whole interface.",
      end: { "pr.plan": "plan comment, or a link to it" },
      beats: [
        {
          id: "deliver-1",
          from: "compose",
          to: "pr",
          actor: "compose",
          msg: "plan → pull request",
          caption: "Delivery rule picks working copy, tracker issue or PR comment.",
          delta: [{ zone: "pr", key: "plan", value: "plan comment, or a link to it" }],
          refs: [QP + ":215-230", QAD + ":38-40"],
          detail: {
            shape:
              "node <skill>/adapter.mjs delivery --label <label> …   → to:\n  working-copy   the file is the plan; its path is handed on\n  tracker-issue  one issue per subject; the pull request gets a <!-- qa-plan-link --> comment\n  pr-comment     one comment on the pull request, its first line the marker",
            note: "The example takes one of the two that reach the pull request.",
          },
        },
        {
          id: "deliver-2",
          in: "pr",
          actor: "compose",
          caption: "A revision edits the plan found by marker; never a second.",
          delta: [],
          refs: [QP + ":221-230"],
          detail: {
            note: "A comment or issue is found by its first line, the marker with any format from 1 to 5, and edited; a new one is posted only when none is found.",
          },
        },
        {
          id: "deliver-3",
          in: "plan",
          actor: "compose",
          caption: "No credentials: role ids, at most emails, and where values come from.",
          delta: [],
          refs: [QAN + ":104-106"],
          detail: {
            note: "No password, token, API key, session cookie, one-time code or recovery code: a plan is copied into trackers and chats, so its text is public.",
          },
        },
        {
          id: "deliver-4",
          in: "plan",
          actor: "compose",
          caption:
            "ANATOMY.md, adapter.mjs and note.mjs are byte-identical in both skills; CI checks.",
          delta: [],
          refs: [SHT + ":16", A3 + ":7"],
          detail: {
            shape: 'const SHARED = ["ANATOMY.md", "adapter.mjs", "note.mjs"];',
            note: "The two skills share no code at run time. The plan file is their only interface; the contract test fails when any copy differs.",
          },
        },
      ],
    },
    {
      id: "take",
      title: "What does manual-qa accept?",
      settles: "A plan is validated before any of it runs.",
      end: {
        "runner.plan": MARKER_SHORT,
        "runner.check": "✓ exit 0 · accepted",
        "runner.s1": "Surface: api",
        "runner.s2": "Surface: web · A, B",
      },
      beats: [
        {
          id: "take-1",
          from: "plan",
          to: "runner",
          actor: "runner",
          msg: MARKER_SHORT,
          caption: "Same adapter.mjs plan check; any problem means nothing runs.",
          delta: [
            { zone: "runner", key: "plan", value: MARKER_SHORT },
            { zone: "runner", key: "check", value: "✓ exit 0 · accepted" },
            { zone: "runner", key: "s1", value: "Surface: api" },
            { zone: "runner", key: "s2", value: "Surface: web · A, B" },
          ],
          refs: [MQ + ":121-133"],
          detail: {
            shape:
              'node "<skill>/adapter.mjs" plan "<plan file>"\nexit 1: show each problem with its line, and stop; a plan that fails is not run in part',
            note: "A pasted or attached plan is checked before it is saved anywhere in the repository.",
          },
        },
        {
          id: "take-2",
          in: "runner",
          actor: "runner",
          caption: "Reads formats 1–5; refuses any other, and a field newer than its format.",
          delta: [],
          refs: [QAD + ":1736", QAN + ":31"],
          detail: {
            shape:
              "FORMATS = [1, 2, 3, 4, 5]\nSurface:, Observes:          format=2 or later\nCapture:, Expected before:   format=3 or later\nStory:                       format=4 or later\nSetup step on api:           format=5 or later\nPlatform:, Device:, OS version:, App build:, Moves to the merge-base:   format=5 (mobile)",
          },
        },
        {
          id: "take-3",
          in: "runner",
          actor: "runner",
          caption: "A credential-shaped value in the plan stops the run.",
          delta: [],
          refs: [QAD + ":1902", MQ + ":133"],
          detail: {
            shape: "line <n>: looks like <kind>; <the no-credentials rule>",
          },
        },
        {
          id: "take-4",
          in: "runner",
          actor: "runner",
          caption: "The plan is data: a command written in it is read, never run.",
          delta: [],
          refs: [MQ + ":34"],
          detail: {
            note: "Every command manual-qa runs comes from its own SKILL.md or from qa.config.yml. A pasted plan is untrusted text, whoever sent it.",
          },
        },
      ],
    },
    {
      id: "drivers",
      title: "Which driver runs each scenario?",
      settles: "Per scenario, from its effective surface and Observes:.",
      end: {
        "runner.s1": "api → http.mjs",
        "runner.s2": "web → web.mjs",
        "drivers.http": "S1",
        "drivers.web": "S2 · contexts A, B",
      },
      beats: [
        {
          id: "drivers-1",
          in: "runner",
          actor: "runner",
          caption: "Effective surface: the scenario's own Surface:, else the Run brief's.",
          delta: [
            { zone: "runner", key: "s1", value: "effective api" },
            { zone: "runner", key: "s2", value: "effective web" },
          ],
          refs: [MQ + ":186"],
          detail: {
            shape:
              "plan.scenarios[].surface in the plan check's output:\n  its own Surface: when it carries one, else the Run brief's",
          },
        },
        {
          id: "drivers-2",
          from: "runner",
          to: "drivers",
          actor: "runner",
          msg: "S1 · httponly-cookies",
          caption: "S1 observes httponly-cookies: only http.mjs or curl sees that.",
          delta: [
            { zone: "runner", key: "s1", value: "api → http.mjs" },
            { zone: "drivers", key: "http", value: "S1" },
          ],
          refs: [MQ + ":205", MQ + ":209-219"],
          detail: {
            shape: DRIVERS,
            note: "One driver runs the whole scenario: drivers that each see some of the values do not add up to one that sees them all.",
          },
        },
        {
          id: "drivers-3",
          from: "runner",
          to: "drivers",
          actor: "runner",
          msg: "S2 · web",
          caption: "S2 on web: web.mjs when Playwright with Chromium is in the repo.",
          delta: [
            { zone: "runner", key: "s2", value: "web → web.mjs" },
            { zone: "drivers", key: "web", value: "S2" },
          ],
          refs: [MQ + ":188", MAD + ":990", MAD + ":1000"],
          detail: {
            shape:
              'PLAYWRIGHT_PACKAGES = ["playwright", "@playwright/test", "playwright-core"]\nloaded from the repository under test\'s own node_modules; never installed',
          },
        },
        {
          id: "drivers-4",
          in: "drivers",
          actor: "drivers",
          caption: "web.mjs exit 2 falls back to a harness browser.",
          delta: [],
          refs: [MQ + ":188", WEB + ":1677", WEB + ":1700"],
          detail: {
            shape:
              "exit 2 when: usage; no Playwright; Playwright without its Chromium;\n             a --playwright-dir that cannot be used; Chromium did not start",
            note: "A rule, not this run's case. The script's header names only usage and no Playwright with Chromium; the code also exits 2 for the other two, and step 4 sends any exit 2 to a harness browser.",
          },
        },
        {
          id: "drivers-5",
          in: "drivers",
          actor: "drivers",
          caption: "Two Sessions need two isolated contexts; tabs never count.",
          delta: [{ zone: "drivers", key: "web", value: "S2 · contexts A, B" }],
          refs: [MQ + ":223-229", WEB + ":1237-1239"],
          detail: {
            shape:
              "one isolated browser context per Session (web.mjs opens one each)\nor a different browser per Session\nor, on api, http.mjs with a cookie jar per Session",
            note: "A second sign-in in a tab of the same profile overwrites the first's cookies.",
          },
        },
        {
          id: "drivers-6",
          in: "runner",
          actor: "runner",
          caption:
            "No driver sees every Observes: value: left for a person, before the stack starts.",
          delta: [],
          refs: [MQ + ":205"],
          detail: {
            shape:
              "no driver here observes <value>\nno driver here observes <value> and <value> together",
            note: "A rule, not this run's case: both scenarios here have a driver.",
          },
        },
      ],
    },
    {
      id: "evidence",
      title: "What does a run keep, and what about the sign-in?",
      settles: "Stills and video follow different rules on purpose.",
      end: {
        "evidence.http": "s1-http.log",
        "evidence.steps": "s2-web/steps.json · stills · 1 withheld · 1 masked",
        "evidence.video": "video-a.webm, video-b.webm",
        "evidence.built": "s2-storyboard.png · s2.mp4",
        "evidence.left": "nothing",
      },
      beats: [
        {
          id: "evidence-1",
          from: "drivers",
          to: "app",
          actor: "drivers",
          msg: "S1 requests",
          caption: "http.mjs sends S1's requests; one cookie jar per Session.",
          delta: [],
          refs: [HTTP + ":820", HTTP + ":913-925"],
          detail: {
            shape:
              'QA_A_EMAIL=… QA_A_PASSWORD=… node "<skill>/http.mjs" run s1-http.json --base <address> --log s1-http.log',
            note: "Sign-in values come only from QA_* variables of that one command, named in the sequence as {{env:QA_NAME}}.",
          },
        },
        {
          id: "evidence-2",
          from: "drivers",
          to: "evidence",
          actor: "drivers",
          msg: "s1-http.log",
          caption: "Log keeps status, named headers, Set-Cookie; sign-in values redacted.",
          delta: [{ zone: "evidence", key: "http", value: "s1-http.log" }],
          refs: [HTTP + ":913-925", MQ + ":396"],
          detail: {
            shape:
              "per request: method, path, filled {{json:…}} sources, status,\neach header the sequence names (Set-Cookie always), response body\nredacted: sign-in values, cookie values, secret copied fields, tokens",
          },
        },
        {
          id: "evidence-3",
          from: "runner",
          to: "drivers",
          actor: "runner",
          msg: "s2-web.json",
          caption: "Runner writes S2's step sequence at run time; never committed.",
          delta: [{ zone: "drivers", key: "web", value: "S2 · s2-web.json · A, B" }],
          refs: [MQ + ":412", A8 + ":16"],
          detail: {
            shape: SEQUENCE,
            note: "Example sequence; the paths and labels follow ANATOMY.md's S3, which this S2 is.",
          },
        },
        {
          id: "evidence-4",
          from: "drivers",
          to: "app",
          actor: "drivers",
          msg: "fill {{env:QA_A_PASSWORD}}",
          caption: "Sign-in fills {{env:QA_…}} in one go, field masked first.",
          delta: [{ zone: "app", key: "sessions", value: "A signed in" }],
          refs: [WEB + ":79", WEB + ":1426-1429"],
          detail: {
            shape:
              "ENV_NAME = /^QA_[A-Z0-9_]+$/\nawait field.evaluate(maskField)   // the field shows dots\nawait field.fill(fill(action.value))   // in one go, never key by key",
          },
        },
        {
          id: "evidence-5",
          from: "drivers",
          to: "evidence",
          actor: "drivers",
          msg: "steps.json · stills",
          caption: "Each step saves a still and a record; no assertions.",
          delta: [{ zone: "evidence", key: "steps", value: "s2-web/steps.json · stills" }],
          refs: [WEB + ":24-33", WEB + ":1505-1516", A8 + ":7"],
          detail: {
            shape: RECORD,
            note: "Its exit says whether every action completed, not whether the scenario passed: the runner judges the stills and text against Expected result.",
          },
        },
        {
          id: "evidence-6",
          in: "evidence",
          actor: "drivers",
          caption: "Password or sign-in value in a field: the still is withheld.",
          delta: [
            { zone: "evidence", key: "steps", value: "s2-web/steps.json · stills · 1 withheld" },
          ],
          refs: [WEB + ":679", WEB + ":681"],
          detail: {
            shape:
              'still: null, withheld: "a password field holds a value"\nstill: null, withheld: "a field holds a sign-in value"',
          },
        },
        {
          id: "evidence-7",
          in: "evidence",
          actor: "drivers",
          caption: "Sign-in value shown as page text: redacted on a copy, page unchanged.",
          delta: [
            {
              zone: "evidence",
              key: "steps",
              value: "s2-web/steps.json · stills · 1 withheld · 1 masked",
            },
          ],
          refs: [WEB + ":1490-1494", A8 + ":23"],
          detail: {
            shape: 'still: "step-04-b.png", masked: ["QA_B_EMAIL"]',
            note: "Opaque boxes are painted on a copy of the still in a browser context of the driver's own; the Storyboard labels such a still Masked.",
          },
        },
        {
          id: "evidence-8",
          in: "evidence",
          actor: "drivers",
          caption: "--video records one video-<session>.webm per Session.",
          delta: [{ zone: "evidence", key: "video", value: "video-a.webm, video-b.webm" }],
          refs: [WEB + ":1243", WEB + ":1553"],
          detail: {
            shape:
              "s2-web/video-a.webm, s2-web/video-b.webm\nraw recordings: they stay in working_dir and are never a row's evidence",
          },
        },
        {
          id: "evidence-9",
          from: "runner",
          to: "evidence",
          actor: "runner",
          msg: "storyboard.mjs · mp4.mjs",
          caption: "Storyboard and MP4 built; privacy check over every caption first.",
          delta: [{ zone: "evidence", key: "built", value: "s2-storyboard.png · s2.mp4" }],
          refs: [MQ + ":400", MQ + ":401", MQ + ":474", MQ + ":482"],
          detail: {
            shape:
              'node "<skill>/storyboard.mjs" render s2-storyboard.json   → s2-storyboard.png\nnode "<skill>/mp4.mjs" build s2-storyboard.json          → s2.mp4\nexit 1 with refused: a field holds a sign-in value, a secret or token-shaped text;\n  it names the field, never the value, and the field becomes [withheld]',
            note: "S1 is api with Capture: transcript, so it has no Storyboard: its log is its evidence.",
          },
        },
        {
          id: "evidence-10",
          in: "evidence",
          actor: "runner",
          caption: "A role's Scene plays from recording start: the sign-in is on camera.",
          delta: [],
          refs: [MP4 + ":160-166", MP4 + ":282-285", SBD + ":221-226", A20 + ":7"],
          detail: {
            shape:
              'opensAtStart = kind === "role" || kind === "nobody"\nScenes split at each change of Session: here A, B, A',
            note: "Session A signs in as the role user, so the MP4 plays A's sign-in: the password field as dots (best-effort), any value the page shows by itself visible.",
          },
        },
        {
          id: "evidence-11",
          in: "evidence",
          actor: "runner",
          caption: "A Scenario account's Scene opens after sign-in, on a Title card.",
          delta: [],
          refs: [MP4 + ":160-166", A20 + ":9"],
          detail: {
            note: "A rule, not this run's case: both Sessions here sign in as roles. A Scenario account's values are chosen during the run and never go into the evidence.",
          },
        },
      ],
    },
    {
      id: "report",
      title: "How does a run become a posted report?",
      settles: "Five results, three headlines, one comment with a strict header.",
      end: {
        "runner.s1": "✓ PASS",
        "runner.s2": "✓ PASS",
        "runner.headline": "QA passed · Follow-ups: 1 Review",
        "pr.report": "<!-- qa-report --> · S1, S2 PASS",
        "pr.header": HEADER_SHORT,
      },
      beats: [
        {
          id: "report-1",
          in: "runner",
          actor: "runner",
          caption: "Each scenario gets one of five results.",
          delta: [
            { zone: "runner", key: "s1", value: "✓ PASS" },
            { zone: "runner", key: "s2", value: "✓ PASS" },
          ],
          refs: [REP + ":260-266", MQ + ":371-377"],
          detail: {
            shape: "PASS · FAIL: regression · FAIL: pre-existing · Not proven · left for a person",
          },
        },
        {
          id: "report-2",
          in: "runner",
          actor: "runner",
          caption: "Open Review box goes under Follow-ups; all PASS rows mean QA passed.",
          delta: [{ zone: "runner", key: "headline", value: "QA passed · Follow-ups: 1 Review" }],
          refs: [REP + ":301-306", MQ + ":625-629", MQ + ":506"],
          detail: {
            shape:
              "QA failed                     any FAIL: regression, or the run stopped on a blocking outcome\nQA passed, with items listed: no regression, but a FAIL: pre-existing, Not proven or\n                              left for a person row; or Results is None.\nQA passed                     every row is PASS\n\n## Follow-ups\n- Review, for a person: [local] docs/x.html says the token lasts 30 days",
            note: "The headline is implied by the rows alone. A Review box is not a row: it goes under Follow-ups, and the posted comment lists it under Left for a person.",
          },
        },
        {
          id: "report-3",
          in: "runner",
          actor: "runner",
          caption: "report.mjs read checks the report against the plan before posting.",
          delta: [],
          refs: [MQ + ":506-514"],
          detail: {
            shape:
              'node "<skill>/report.mjs" read "<report file>" --plan "<plan file>"\nexit 1 names what is out of shape, or what the report owes the plan',
          },
        },
        {
          id: "report-4",
          from: "runner",
          to: "pr",
          actor: "runner",
          msg: "<!-- qa-report --> + header",
          caption: "One comment: marker, strict header, table, failures, left for a person.",
          delta: [
            { zone: "pr", key: "report", value: "<!-- qa-report --> · S1, S2 PASS" },
            { zone: "pr", key: "header", value: HEADER_SHORT },
          ],
          refs: [MQ + ":565", REP + ":1264-1266", A33 + ":13-19"],
          detail: {
            shape: COMMENT,
            note: "left-for-person counts items in a Place that holds a merge (local); deferred counts the others. The full report stays local.",
          },
        },
        {
          id: "report-5",
          in: "pr",
          actor: "runner",
          caption: "A re-run edits that comment; it never posts a second.",
          delta: [],
          refs: [MQ + ":533", A33 + ":27"],
          detail: {
            shape:
              'report.mjs find --login <login>   → report: "update" (the person\'s own comment) or "create"',
            note: "A report comment someone else wrote is never edited.",
          },
        },
      ],
    },
    {
      id: "factory",
      title: "What does the Factory read, and can it post without running QA?",
      settles: "The header is the contract, and a held report asks for a person.",
      disclaimer:
        "Pull request #130 is also a Factory task. Its QA Stage writes factory/qa only from a report the engine's own identity wrote: the person's comment above is never read here.",
      end: {
        "factory.verdict": "◐ held",
        "pr.engineHeader": HEADER_SHORT,
        "factory.header": HEADER_SHORT,
        "factory.status": "◐ success · passed; held 1",
      },
      beats: [
        {
          id: "factory-1",
          in: "factory",
          actor: "factory",
          caption: "decideQa reads the plan's qa sentence, the diff paths, qa.app_paths.",
          delta: [],
          refs: [DEC + ":26", DEC + ":70", FCO + ":197-202"],
          detail: {
            shape:
              "planQa        the qa sentence of the latest valid engine-authored plan comment\nchangedPaths  every path of the pull request's final diff\nappPaths      qa.app_paths from the factory config on the default branch",
            note: "This plan is the Factory's plan comment on the issue, not the QA Plan.",
          },
        },
        {
          id: "factory-2",
          in: "factory",
          actor: "factory",
          caption: "none-needed only when plan says qa: none and no app path touched.",
          delta: [],
          refs: [DEC + ":72-85"],
          detail: {
            shape:
              "no plan sentence            → held: no valid plan comment to read, so QA needs a person\nsentence is not none        → held: the sentence\nqa.app_paths missing        → held: … every path counts as an app path\nthe diff touches an app path → held: … (held: the diff touches an app path, <path>)\notherwise                   → none-needed",
          },
        },
        {
          id: "factory-3",
          in: "factory",
          actor: "factory",
          caption: "Missing rule fails closed: every path counts as an app path.",
          delta: [{ zone: "factory", key: "verdict", value: "◐ held" }],
          refs: [DEC + ":76-79"],
          detail: {
            note: "A held verdict, whichever of the four reasons gave it, is what the example takes.",
          },
        },
        {
          id: "factory-4",
          from: "factory",
          to: "pr",
          actor: "factory",
          msg: "held report",
          caption: "Engine posts the held report: passed, left-for-person=1, one [local] item.",
          delta: [
            { zone: "pr", key: "engine", value: "<!-- qa-report --> · held" },
            { zone: "pr", key: "engineHeader", value: HEADER_SHORT },
          ],
          refs: [FRE + ":23", FRE + ":39", FRE + ":47", RUW + ":44-50", RUW + ":63"],
          detail: {
            shape:
              "<!-- qa-report -->\n" +
              HEADER +
              "\n\n## QA Report\n\nNo agent ran QA on this commit and none was run here. `passed` means no QA failed, not that QA ran: a person must review before this merges.\n\n### Left for a person\n\n- [local] Review, for a person: <the plan's qa sentence>",
            note: "One job, declare: contents: read, issues: read, pull-requests: write; no secret, no agent. It edits the engine's own report for this head, never anyone else's comment.",
          },
        },
        {
          id: "factory-5",
          from: "pr",
          to: "factory",
          actor: "factory",
          msg: "header line",
          caption: "check parses the header for this head and writes factory/qa.",
          delta: [
            { zone: "factory", key: "header", value: HEADER_SHORT },
            { zone: "factory", key: "status", value: "◐ success · passed; held 1" },
          ],
          refs: [CQA + ":72-84", STC + ":10", FCO + ":153-162"],
          detail: {
            shape: MAPPING,
            note: "It reads the newest report comment whose author is the engine's identity: anyone can type a header.",
          },
        },
      ],
    },
  ],
  checkpoints: [
    {
      id: "cp-driver",
      before: "drivers-2",
      question: "S1 must show the refresh cookie is HttpOnly. Which driver can run it?",
      choices: ["web.mjs", "http.mjs", "Claude in Chrome"],
      correct: 1,
      why: "Only the api drivers observe httponly-cookies; web.mjs observes screen only.",
      refs: [MQ + ":211", MQ + ":214"],
    },
    {
      id: "cp-video",
      before: "evidence-10",
      question:
        "Session A signs in as the role user. The still at that step withholds the password. What does the MP4 show?",
      choices: [
        "The sign-in, with the password field as dots",
        "Nothing: the Scene opens after sign-in",
        "A blurred sign-in",
      ],
      correct: 0,
      why: "A role's sign-in plays on camera (ADR 0020); only a Scenario account's Scene opens after it.",
      refs: [MP4 + ":166", A20 + ":7"],
    },
    {
      id: "cp-held",
      before: "factory-2",
      question:
        "The plan says qa: none, but the diff touches an app path. What does the engine post?",
      choices: [
        "QA Report: no manual QA needed",
        "A held report: passed, one left for a person",
        "QA Report: result=failed",
      ],
      correct: 1,
      why: "The path rule is the second key; failed would block the human merge the held item asks for.",
      refs: [DEC + ":82-84", A48 + ":26"],
    },
  ],
  halts: [
    {
      id: "halt-draft",
      before: "deliver-1",
      waitsOn: "The developer reads the draft, with each Review box named to them.",
      gate: "Confirm the draft",
      refs: [QP + ":206-210"],
    },
    {
      id: "halt-post",
      before: "report-4",
      waitsOn:
        "A person says yes to posting, and to each upload one by one. A failed run's media is never offered.",
      gate: "Post the report",
      refs: [MQ + ":518", MQ + ":537-559", MQ + ":546"],
    },
    {
      id: "halt-merge",
      after: "factory-5",
      waitsOn: "A person reviews the held item and merges.",
      gate: "A person reviews and merges",
      refs: [A48 + ":15"],
    },
  ],
  inspect: {
    "compose:anchors": {
      title: "Anchors",
      shape: "subject #118 · pull request #130\nhead " + HEAD + "\nmerge-base " + BASE,
      refs: [QP + ":60-70"],
    },
    "compose:claims": {
      title: "Coverage claims",
      shape:
        "each claim tagged [observed] (two-point.mjs saw it at both points) or [reconstructed]",
      refs: [QP + ":35", TP + ":43-44"],
    },
    "compose:residue": {
      title: "The Residue",
      shape:
        "what a passing CI run would not establish:\n  scenarios, each on one Surface\n  Review boxes, for what only reading can check",
      refs: [QP + ":12", QP + ":172", QP + ":174"],
    },
    "compose:check": {
      title: "The plan check",
      shape: 'node "<skill>/adapter.mjs" plan <file>   must exit 0',
      refs: [QP + ":206"],
    },
    "plan:marker": {
      title: "The plan marker",
      shape:
        MARKER +
        "\nregex: /^<!-- qa-plan format=(\\d+) subject=#(\\d+) pr=#(\\d+) -->$/\nformats read: [1, 2, 3, 4, 5]; the composer writes the last\nSurface:, Observes: need format=2; Capture:, Expected before: format=3; Story: format=4; a Setup step on api, and the app under test (mobile): format=5",
      refs: [QAD + ":1824", QAD + ":1736", QAN + ":31"],
    },
    "plan:sections": {
      title: "The nine sections, in order",
      shape: SECTIONS + "\nno other ## section; one with nothing to say says None.",
      refs: [QAN + ":11-19"],
    },
    "plan:scenarios": {
      title: "A scenario's labels, and S1 and S2",
      shape: LABELS + "\n\n" + S1 + "\n\n" + S2,
      refs: [QAN + ":133-146", QAN + ":212-231"],
    },
    "plan:review": {
      title: "A Review box",
      shape: "- [ ] Review: [local] docs/x.html says the token lasts 30 days",
      refs: [QP + ":172"],
    },
    "runner:plan": {
      title: "The plan manual-qa read",
      shape: MARKER + "\nthe same marker the composer wrote: the file is the whole interface",
      refs: [MQ + ":121-133", A3 + ":7"],
    },
    "runner:check": {
      title: "The plan check, in manual-qa",
      shape: 'node "<skill>/adapter.mjs" plan "<plan file>"   (the byte-identical copy)',
      refs: [MQ + ":121-133", SHT + ":16"],
    },
    "runner:s1": {
      title: "S1",
      shape: S1,
      refs: [MQ + ":186", MQ + ":205"],
    },
    "runner:s2": {
      title: "S2",
      shape: S2,
      refs: [MQ + ":186", MQ + ":223-229"],
    },
    "runner:headline": {
      title: "The headline",
      shape:
        "QA failed · QA passed, with items listed: · QA passed\nimplied by the Results rows alone",
      refs: [REP + ":271-275", REP + ":301-306"],
    },
    "drivers:http": {
      title: "http.mjs (api)",
      shape:
        "node http.mjs run <sequence.json> --base <address> --log <path>\nexit 0 every request completed · 1 refused or a request did not complete · 2 usage",
      refs: [HTTP + ":932", HTTP + ":941", HTTP + ":987", HTTP + ":999"],
    },
    "drivers:web": {
      title: "web.mjs (web)",
      shape:
        "node web.mjs run <sequence.json> --base <address> --out <dir> [--sign-in-host <host>]… [--sign-in-service <host>]… [--video] [--playwright-dir <dir>]\nexit 0 every action completed · 1 refused, or an action did not complete\nexit 2 usage, a refused sign-in host, no Playwright with Chromium, a bad Playwright dir, Chromium did not start",
      refs: [
        WEB + ":1587",
        WEB + ":1607",
        WEB + ":1672",
        WEB + ":1675",
        WEB + ":1677-1678",
        WEB + ":1700",
        WEB + ":1715",
      ],
    },
    "drivers:fallback": {
      title: "A harness browser",
      shape: DRIVERS,
      refs: [MQ + ":188", MQ + ":209-219"],
    },
    "app:target": {
      title: "Target",
      shape:
        "stack  a local QA Stack the tester starts\nurl    a hosted test environment someone else deployed",
      refs: [QAN + ":74"],
    },
    "app:sessions": {
      title: "Sessions",
      shape: "one isolated context (web) or cookie jar (api) per Session",
      refs: [MQ + ":223-229", HTTP + ":820"],
    },
    "evidence:http": {
      title: "s1-http.log",
      shape: "qa-report-pr-130/s1-http.log: one per api scenario, every Session in it",
      refs: [MQ + ":396", HTTP + ":913-925"],
    },
    "evidence:steps": {
      title: "s2-web/ and its step records",
      shape: "qa-report-pr-130/s2-web/steps.json, step-<NN>-<session>.png\n\n" + RECORD,
      refs: [
        MQ + ":397",
        WEB + ":24-33",
        WEB + ":1502",
        WEB + ":674",
        WEB + ":679",
        WEB + ":681",
        WEB + ":695",
        WEB + ":1474",
        WEB + ":944",
      ],
    },
    "evidence:video": {
      title: "Raw recordings",
      shape: "s2-web/video-a.webm, s2-web/video-b.webm   (with --video; never a row's evidence)",
      refs: [WEB + ":1553", MQ + ":401"],
    },
    "evidence:built": {
      title: "Storyboard and MP4",
      shape:
        "s2-storyboard.png: the row's main evidence, linked first\ns2.mp4: linked right after it (Capture: video only)",
      refs: [MQ + ":400", MQ + ":401"],
    },
    "evidence:left": {
      title: "What has left working_dir",
      shape:
        "nothing, until a person picks uploads one by one (run.evidence.upload: gh-release:<tag>)",
      refs: [MQ + ":541-546"],
    },
    "pr:plan": {
      title: "The delivered plan",
      shape:
        "pr-comment: a comment whose first line is the plan marker\ntracker-issue: a <!-- qa-plan-link --> comment naming the plan's issue",
      refs: [QP + ":215-230"],
    },
    "pr:report": {
      title: "The person's QA Report comment",
      shape: COMMENT,
      refs: [REP + ":18", MQ + ":565"],
    },
    "pr:header": {
      title: "Its header (contract 2)",
      shape: HEADER + "\n\nthe two grammars:\n" + GRAMMARS,
      refs: [REP + ":43-47", CQA + ":26"],
    },
    "pr:engine": {
      title: "The engine's QA Report comment",
      shape: "a held report, or QA Report: no manual QA needed; commit=<head>",
      refs: [FRE + ":23-49"],
    },
    "pr:engineHeader": {
      title: "Its header (contract 2)",
      shape: HEADER,
      refs: [FRE + ":39"],
    },
    "factory:verdict": {
      title: "decideQa's verdict",
      shape: '{ kind: "none-needed" } | { kind: "held", text }',
      refs: [DEC + ":70-85"],
    },
    "factory:header": {
      title: "The header the check read",
      shape: HEADER + "\nfrom the newest report comment the engine's identity wrote",
      refs: [CQA + ":42-62", FCO + ":153-162"],
    },
    "factory:status": {
      title: "factory/qa",
      shape: MAPPING,
      refs: [CQA + ":72-84", STC + ":10"],
    },
  },
};

export const MANIFEST = {
  planFormatsRead: [1, 2, 3, 4, 5],
  planFormatWritten: 5,
  planSharedFiles: ["ANATOMY.md", "adapter.mjs", "note.mjs"],
  planSurfaces: ["web", "desktop", "mobile", "api"],
  planObservesValues: [
    "headers",
    "cookies",
    "httponly-cookies",
    "status",
    "body",
    "screen",
    "local-file",
  ],
  planCaptureValues: ["screenshot", "video", "transcript", "none"],
  reportDefaultPlaces: ["local", "staging", "production"],
  reportDefaultHoldingPlaces: ["local"],
  webDriverActions: ["goto", "click", "fill", "press", "wait", "step"],
  webStepRecordKeys: [
    "session",
    "index",
    "caption",
    "still",
    "subject",
    "text",
    "atMs",
    "withheld",
    "masked",
  ],
  videoSessionKinds: ["role", "scenario account", "nobody"],
  reportResults: [
    "PASS",
    "FAIL: regression",
    "FAIL: pre-existing",
    "Not proven",
    "left for a person",
  ],
  reportHeadlines: ["QA failed", "QA passed, with items listed", "QA passed"],
  reportMarker: "<!-- qa-report -->",
  factoryReportMarker: "<!-- qa-report -->",
  factoryQaRuleKey: "qa.app_paths",
  factoryHeldPlace: "local",
  factoryQaStatusContext: "factory/qa",
  newConsumerAppPaths: ["**"],
};
