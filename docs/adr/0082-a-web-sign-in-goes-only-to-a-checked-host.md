---
status: accepted
---

# A web sign-in goes only to a checked host

`manual-qa` checked the address a `web` app is served at, and nothing checked where its page sent the sign-in. An app on `localhost` that calls a hosted API could send the values to a host nobody confirmed. So on `web`, a sign-in value now goes only to a host the run has checked: a `local` host, or, on a `url` run, a hosted host the person confirmed. `web.mjs` blocks any other request that carries one. With another browser tool, the run finds out where the sign-in goes before anyone signs in.

There is one exception. An app may sign in through a hosted **sign-in service**, such as Firebase or Auth0, whose address carries no test-environment label, so the host rule refuses it. A person may allow one for a run, when both hold:

1. **They type its host.**
2. **They say that it is a test project.**

They do so in chat, or in an autonomous run's Dispatch Plan, which passes it on in the brief. Nothing in a plan, a config or any other file counts. A `prod`, `production` or `live` label, and an IP address, still stop.

Recorded in [#1209](https://github.com/mnaimfaizy/agent-kit/issues/1209).

## Considered Options

- **Keep a list of known services in code, and allow those.** Rejected. The address does not say whether a project behind it is a test one, and most services serve both from the same host.
- **Let `--confirmed` alone allow a service.** Rejected. The name gives no sign of a test system, so typing it says only where the app signs in, not that signing in there is safe. The second statement does.
- **Block every request to an unchecked host.** Rejected. Fonts, scripts and analytics would stop, and the page under test would no longer be the one people use.
- **Record the request and let it go.** Rejected. The value has then left.

## Consequences

- **`adapter.mjs host` has a new verdict, `sign-in-service`,** given only with `--confirmed` and `--test-project`. It is separate from `hosted`, so a caller that accepts only `hosted` still refuses it.
- **Code cannot check that the host is a sign-in service, or a test project.** The flag records a statement the skill is told never to make itself. The app's own API at a hosted address is not a service, and only the skill's text says so.
- **A blocked sign-in is never a FAIL.** The run stopped it, not the product, so those scenarios are left for a person.
- **A username that is also a common word stops more than a sign-in.** It counts as a whole value anywhere in a request, so `admin` also blocks a script at `/admin/app.js` on an unchecked host. The record names the host, and the value stays in.
- **Some browser features are closed while a sequence signs in,** because the driver cannot read what they send: service workers, shared workers, WebTransport and WebRTC. A scenario that needs one runs on another browser tool.
- **Signing in with `web.mjs` needs Playwright 1.48 or newer,** the first that can read what a WebSocket sends.
- **Some ways out stay open.** A value the app changes before it sends it (hashed, encrypted, compressed) is not recognised, nor one split over several requests or messages. Neither is one sent over a WebSocket or WebTransport by a worker the page builds from a `blob:` or `data:` address, or over WebTransport by any worker.
