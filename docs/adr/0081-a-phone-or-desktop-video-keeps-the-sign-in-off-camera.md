---
status: accepted
---

# A phone or desktop video keeps the sign-in off camera

A `mobile` or `desktop` scenario whose `Capture:` is `video` gets an annotated MP4, as a `web` one does. Its recording starts only after the sign-in, for every account, and the opening **Title card** says the person is already signed in. A scenario that signs in part way through, or is about signing in, gets no MP4: the row keeps its Storyboard, and its note says why. `web` keeps its own rule, which shows a role's sign-in ([ADR 0020](0020-a-qa-video-shows-the-sign-in.md)).

On `web`, the driver fills a sign-in field in one go and shows dots over any page style. Here the harness's own tool types on a real keyboard, which can highlight each key and briefly show the last character. The skill controls neither, so a recording could show a password, and a video cannot withhold a moment.

On a phone, `recorder.mjs` starts and stops the platform's own recorder, `xcrun simctl` or `adb`. On `desktop`, it takes in the recording the harness's tool saved, only when that tool also gives its start time. Before any recording, the run gives the recorder the screen's text, and a screen with a password field, even an empty one, is refused.

Recorded in [#1206](https://github.com/mnaimfaizy/agent-kit/issues/1206).

## Considered Options

- **Show a role's sign-in, as on `web`.** Rejected, for the keyboard above. That a role's values are fixtures is not enough: on a phone the screen shows them one key at a time, in the clear.
- **Record from the start, and cut the sign-in out of the MP4.** Rejected. The raw file would hold the password, and a cut placed a moment late would show it.
- **Pause the recording for a sign-in part way through.** Rejected. Neither platform's recorder can pause, and an MP4 with a gap in it looks complete.
- **Join several Android recordings, past the three minutes its recorder allows.** Left out. A recording that ended before the scenario did makes no MP4.

## Consequences

- **The check reads what the run gives it.** A sign-in the run neither records as a step nor declares, with `no-video --why sign-in`, is not seen.
- **An account's email can still be in the MP4,** where the app itself shows it. `report.mjs evidence` warns of that before an upload, and the person decides.
- **Each recording is held by a small process of its own,** since each recorder command ends at once. It stops the recording when asked, when the folder is removed, or after 30 minutes. When an Android recording ends unasked, that process also removes its file from the device, so a run that never comes back leaves nothing there.
- **The step file keeps the reason there is no video,** one of a fixed list, so `mp4.mjs` can say it and no value can reach a note through it.
