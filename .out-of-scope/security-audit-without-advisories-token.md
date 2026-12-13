# Running the Factory security audit without an advisories token

On the Workflow engine, the Factory's security Stage does not run its audit when `AGENT_KIT_ADVISORIES_TOKEN` is unset. It holds before the agent starts, and `factory/security` says "held for a maintainer". A request to "scan anyway and need the token only if there is a finding to file" was declined.

## Why this is out of scope

The audit's only place for a finding is a **private draft security advisory**. Nothing public carries a finding, a count or a severity: no comment, no job log, and no status beyond `passed`, `held for a maintainer`, `fixed on next head` or a fixed refusal description such as `needs advisories token` ([docs/factory/security.md](../docs/factory/security.md#what-may-appear-in-public)). The reusable checks that it can write an advisory _before_ the agent starts (an empty POST that a token with the permission answers with 422), so that:

- **No finding is left with nowhere to go.** If the scan ran first and then found something, there would be no private place to file it. The Stage would hold, the finding would exist only in a transcript, and the reason for the hold could not say what was found without leaking it.
- **No model spend is wasted.** An audit whose result cannot be filed is spent tokens with nothing to show for them, and the outcome is the same hold.
- **"Clean" means one thing.** A `clean` result means the full path, scan plus a filing path that works, was available. Allowing `clean` only when nothing was found would make the same status mean something different depending on whether a secret happens to be set.

The fix for the experience that prompted the request (a Consumer only learning about the token when the Stage holds) is to ask for and check the token **before** the first run: in `factory setup`, the live-run wizard and doctor ([#681](https://github.com/mnaimfaizy/agent-kit/issues/681)). Retries on a hold that cannot clear are [#687](https://github.com/mnaimfaizy/agent-kit/issues/687).

The Orchestrate engine files the advisory with its own `AGENT_KIT_GITHUB_TOKEN` and probes it the same way before the Launcher starts. The same reasoning applies there.

## Prior requests

- #680: "Security audit refuses to scan without `AGENT_KIT_ADVISORIES_TOKEN`" (a comment on the issue, 2026-12-05)
