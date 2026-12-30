---
status: accepted
---

# Mobile and desktop steps are recorded, not driven

`manual-qa` ships `recorder.mjs` for the `mobile` and `desktop` **Surfaces**. The harness's own simulator, emulator or desktop tool drives the app, and after each step the run gives the recorder the screenshot, the caption, the Session and the screen's text. The recorder saves the still and adds a record in the step format `web.mjs` writes ([ADR 0008](0008-manual-qa-ships-a-playwright-driver-for-the-web-surface.md)), so `storyboard.mjs` builds the same Storyboard, Before beside After. When a tool can show a phone's screenshot but not save it, the recorder takes it with `xcrun simctl` or `adb`, between two readings of the screen's text.

A still is kept only when the recorder was given the screen's text, no sign-in value the run knows is in it, and no password field holds a value. When any of these is false or unknown, the still is withheld and its file removed, and the record says why.

Before, a `mobile` or `desktop` scenario had loose screenshots with no captions, order or pairing, because only `web.mjs` wrote the record a Storyboard is built from.

Recorded in [#1197](https://github.com/mnaimfaizy/agent-kit/issues/1197).

## Considered Options

- **A mobile driver like the web's, on Appium or Maestro.** Rejected. Playwright is one package that many web repositories already have. A phone driver needs a server, a build made for it and a setup for each platform, and few repositories have one, so most runs would still have no Storyboard. The harnesses that can drive a simulator already do it well.
- **The runner writes the step record by hand.** Rejected. The privacy checks would then be the runner's care and not the skill's, and a hand-written record drifts from the format.
- **Mask a sign-in value inside the still, as `web.mjs` does.** Rejected. `web.mjs` can pause the page and read exactly where each value is drawn. Here the picture and the text come from two calls of a tool the skill does not control, and the text may give no box, or one that has moved. A box painted in the wrong place looks safe and is not.
- **Keep an unchecked still and warn about it.** Rejected. A Storyboard is made to be passed on, and nothing later in the run reads its pixels.

## Consequences

- **The step record stays the one contract.** `{session, index, caption, still, subject, text, atMs, withheld, masked}` is the same for every surface. `web` stills are all 1280×720; the Storyboard reads any other still's size from its file, so the record gains no key.
- **The check is only as good as the tool's text.** A value drawn inside a picture, left out of the text, or split across elements is not caught. The skill says so, and the runner looks at each still.
- **More stills are withheld than on `web`.** A screen that shows the account's email has no still. The step can be recorded again once the screen no longer shows it.
- **`desktop` has no fallback.** Taking a screenshot of a person's own desktop could show their other windows, so a tool that cannot save one leaves the scenario with no screenshots, and the report says why.
- **There is no video on these surfaces.** A `Capture: video` scenario gets its Storyboard and a note. [ADR 0082](0082-a-phone-or-desktop-video-keeps-the-sign-in-off-camera.md) has since added one.
