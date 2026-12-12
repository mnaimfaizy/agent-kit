---
status: accepted
---

# Estimated cost is shown, never enforced, from a shipped Price list

The Factory still limits spend in raw tokens only. The **Daily cap** counts input, cache write, cache read and output tokens 1:1, and a running Stage still holds its full per-run cap ([ADR 0042](0042-the-daily-token-cap-is-a-reservation-summed-from-the-tracker.md), unchanged). A single total gave a maintainer no way to see where tokens went or what a run cost. So each run now also records its **Token split**, and the dashboard shows an **Estimated cost** worked out from it and a **Price list**. The estimate is display only: nothing starts, waits or stops because of money.

- **The split travels beside the total, never in place of it.** The trusted release step writes a second marker line into the same release comment: `<!-- factory:usage v=1 … -->`, carrying the four kinds, the model that answered and the credential kind (`api-key` or `subscription`, never the credential). The release marker is matched exactly, so adding fields to it would make every older reader charge the run its full cap. The new line is one older readers never read. The release marker's `tokens` stays the only figure the Daily cap sums. A split that does not add up to it is shown as unreliable and never corrects it. An edited comment is void, as before ([ADR 0038](0038-label-ownership-is-enforced-by-reconciling-against-evidence.md)).
- **An estimate is shown only where it means something.** It is shown for spent tokens of runs paid per token. A subscription run shows "not billed per token". A run with no credential kind, or a model with no price, shows no figure, never a guess. Tokens held by running Stages carry no estimate: they have no split yet, and pricing them all as output would mislead.
- **Agent-kit ships the Price list with each release.** It has a price per model and token kind, and each provider's entries carry the date they were last checked and the source link. It covers every current API model of the providers the model proxy fronts (Anthropic and OpenAI). A retired model stays, marked retired, so older runs keep a price. A Consumer's factory config may override single entries. The dashboard names the checked date, and marks estimates "prices may be out of date" after 45 days.
- **A monthly check keeps it current.** A scheduled agent reads each provider's official pricing and models pages on the 1st of the month and opens a pull request through `agent-kit pr open`, even when only the checked dates move, since a reviewed check is evidence and silence is not. It never merges. A Factory Stage cannot do this: the proxy reaches only the model API.
- **Typical use is shown beside every cap.** Typical use is the median total of the last 30 days' finished runs per Stage, and per Task size for builds. A run charged at its cap for an unknown total is counted apart, not in the median. With fewer than 3 runs it shows "too few runs". The dashboard and `doctor` warn, without failing, when one task's caps take most of a day.

## Considered Options

- **Weight the Daily cap by price, or leave cache reads out of it.** Deferred, not rejected: the token split shows first how much cache reads weigh, and changing what the cap counts then gets its own ADR.
- **A money cap.** Rejected again, as in ADR 0042: the figure is an estimate from a list, the subscription path has no per-token price, and a cap must hold on what was measured.
- **Fields added to the release marker, or a `v=2` marker.** Rejected: every reader not yet updated would charge the run its full cap.
- **The split kept in Run Records only.** Rejected: the dashboard and the sweep read the tracker alone, never the Sink ([ADR 0042](0042-the-daily-token-cap-is-a-reservation-summed-from-the-tracker.md)).
- **Prices in each Consumer's config only, or fetched live from the providers.** Rejected: hand-kept prices go stale one repository at a time, and a live fetch gives the dashboard a network dependency and an outside input to trust.
