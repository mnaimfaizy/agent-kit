---
status: accepted
---

# A production run only reads, and the person signs in

`manual-qa` refused every address that looks like production, even when a person confirmed it. That kept the public fixture passwords of **QA Accounts** away from real accounts, and it also meant that nobody could use the skill to look at production. That refusal is reversed for a **Production run**, on a `url` target, when all four conditions hold:

1. **The person types the production host in chat for that run, and says that it is production.** Typing the host alone is not enough. Nothing in a plan, a config or any other file counts.
2. **The person signs in themselves, in a driver they can reach.** The skill never asks for, receives, types or stores a production sign-in value, and never tries a fixture account there.
3. **Only scenarios that change no data run, Setup included.** Setup may only reuse a record that already exists exactly as its step describes. When it is unclear whether a scenario changes data, it is left for a person.
4. **The run is not autonomous.** An autonomous run always refuses production.

The evidence of a production run stays on the person's machine and is never offered for upload, since it can show real people's data. The QA Report says that the target was production.

Recorded in [#1203](https://github.com/mnaimfaizy/agent-kit/issues/1203).

## Considered Options

- **Keep refusing production.** Rejected. A person then checks production by hand with no plan, no record and none of these limits.
- **Let the existing `--confirmed` open a production host.** Rejected. Typing a host is what a person does for a test environment, so a mistaken address would pass the same way. The second statement is what tells a mistake from an intention.
- **Take production sign-in values in chat, as for a hosted test environment.** Rejected. They would then be in a conversation, and one slip from a file or a log.
- **Allow it in an autonomous run, with the host typed in the Dispatch Plan.** Rejected. Nobody is there to sign in, or to judge a step that turns out to change data.
- **Create Setup data and clean it up after.** Rejected. A run that stops half-way leaves it behind, and other people see it meanwhile.

## Consequences

- **`adapter.mjs host` has a new verdict, `production`,** given only with `--confirmed` and `--production`. It is separate from `hosted`, so a caller that accepts only `hosted` still refuses it. Without the flag, every verdict is what it was. An IP address, or an address that carries sign-in values, still stops.
- **Code cannot check that the person said it, or that a scenario only reads.** The flag records a statement the skill is told never to make itself, and the read-only rule is the runner's judgement, so both fail towards leaving the scenario for a person.
- **Code does hold the evidence rule.** `report.mjs` reads the `(production)` mark on the report's **Run:** line, and refuses to upload or link that run's evidence. It also refuses a report without the mark that names a host only a production run may use. For a host with a test-environment label, which is production only by the person's word, it cannot tell, and the skill's text alone asks for the mark.
- **Few signed-in scenarios can use the skill's own drivers.** A person cannot sign in to `web.mjs` or `http.mjs`, so on production these run only scenarios that sign in as `nobody`.
- **The rules for an installed app still apply** ([ADR 0079](0079-a-device-address-needs-a-person-on-a-stack-run.md)): the API address it is seen to call passes the same check.
