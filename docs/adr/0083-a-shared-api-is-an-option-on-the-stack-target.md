---
status: accepted
---

# A Shared API is an option on the stack target

A repository can hold only a web, mobile or desktop app, and call a hosted test API from another repository. Neither target of `manual-qa` fitted it. `stack` needed `migrate` and `seed`, which such a repository does not have. `url` starts nothing, so it has no Before pass, and a fix could not be compared with the merge-base's app.

So a `stack` target may have a **Shared API**: a hosted test API that the QA Stack's app calls and the run neither starts nor changes. The run starts and stops this repository's app with `up` and `down`, at the merge-base and then at the head, and both passes use the same Shared API.

1. **Nothing there is ever migrated, seeded or reset.** `migrate`, `seed` and `accounts.restore` are not run, even when the config has them.
2. **The person types its host for each run,** and it passes the host rule as a hosted target does ([ADR 0032](0032-autonomous-qa-handover-nothing-asked-mid-run.md)). `run.stack.shared_api` in the config is only a candidate.
3. **`up` gets the address as `QA_API_URL`.** Before any sign-in, on each pass, the run checks which API the app really calls.
4. **A scenario that fails because the API lacks a change the pull request needs is left for a person,** and only with evidence.

This amends [ADR 0082](0082-a-web-sign-in-goes-only-to-a-checked-host.md): on a `stack` run, a `web` sign-in value may also go to the confirmed Shared API.

Recorded in [#1204](https://github.com/mnaimfaizy/agent-kit/issues/1204).

## Considered Options

- **A third target, beside `stack` and `url`.** Rejected. Worktrees, ports, teardown, the Before pass and the app's own checks would all be the same as `stack`, and each rule would then have two copies. A plan would also need a new format for a value that changes nothing in its scenarios.
- **A Before pass on a `url` target.** Rejected. Someone else deployed that app, and the run cannot put it back at the merge-base.
- **Run `migrate` and `seed` when the config has them.** Rejected. The commands are written for a local database. Pointed at an API that other people use, they could change its schema or put accounts with public passwords there. The seeder is meant to refuse a database that is not local, but the kit cannot check that it does.
- **Reset the data after the run.** Rejected. Other people test there at the same time, and the run cannot tell its data from theirs once a scenario has changed both.
- **Trust `QA_API_URL`, and skip the check on the app.** Rejected. An `up` that ignores the variable leaves the app on its own default, which may be another hosted API.
- **Grade a missing API change as a FAIL.** Rejected. It says nothing about the app under test. Without the need for evidence, though, any failure could be explained this way.

## Consequences

- **A config without a Shared API behaves as before,** and still needs all four commands and `accounts.print`.
- **Production cannot be a Shared API.** The host rule stops it, and [a production run](0081-a-production-run-only-reads-and-the-person-signs-in.md) stays on `url`.
- **An autonomous run signs in only when the API's owner ran this repository's own seeder there.** It never collects role values, so otherwise its signed-in scenarios are left for a person. The API is in another repository, so this is the usual case.
- **The run does not control the API's version.** A change to it between the two passes can look like the pull request's, and the QA Report says so.
- **What a run creates stays there.** Each run and pass uses names of its own, and the report lists each Scenario account so that the API's owner can remove it.
- **Code cannot check which API an app calls through its own server.** `web.mjs` sees a request to `localhost` and lets it go, so the skill asks for that server's log, and nobody signs in without it.
