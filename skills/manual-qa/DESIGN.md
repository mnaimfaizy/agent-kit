# Manual QA design

Why the skill is shaped the way it is. The skill carries this file so its rules keep their reasons in any repository it is copied into. Load it when changing the skill, or when a rule in [SKILL.md](SKILL.md), [ANATOMY.md](ANATOMY.md) or [ADAPTER.md](ADAPTER.md) needs its reason.

## Glossary

These are word for word the definitions in Agent-kit's root glossary, where a contract test keeps the two the same.

**QA Plan**: The Markdown file `qa-plan` writes for one pull request at one head, in the format its `ANATOMY.md` gives, carrying only the Residue and runnable from the plan alone.

**Residue**: The manual verification a passing CI run would not establish; the only thing a QA Plan's scenarios and its Review boxes cover.

**Review box**: A box in a QA Plan's Sign-off checklist for a promise only reading can check, such as a doc's copy or a static file the app does not serve, naming what to read and what it must say. Never a scenario and never a PASS: a person reads it and ticks it.

**QA Account**: A role's sign-in on a test system, with fixed public values derived from tracked source and a reserved-domain email (`*.test`), created by an idempotent seeder that refuses any non-local database. Never copied into a QA Plan.

**Scenario account**: An account a QA Plan's scenario creates during a run, with values the tester chooses then. Never seeded, and never copied into a QA Plan or QA Report.

**Fix scenario**: A QA Plan scenario whose plan gives an **Expected before:** line, the defect the merge-base should show. On a `stack` target it runs Before, at the merge-base, and After, at the head; any other scenario, and every scenario on a `url` target, runs After only.

**Session**: One signed-in identity in a QA Plan's scenario, with cookies and storage no other session shares; a scenario has one or more.

**Cut**: A step in a multi-session scenario whose Session is not the previous step's; the story moves to that Session there, and it shows that Session's own on-screen result before it moves on.

**Scene**: A run of consecutive steps in one Session, from the scenario's first step or a Cut up to the next Cut; a single-session scenario is one Scene.

**Title card**: The full-frame board, one centred sentence from the plan, that opens each Scene in a scenario's MP4 and heads its steps in the Storyboard.

**Story**: A QA Plan scenario's field giving one sentence per Scene, in order and in the product's own words; each sentence opens its Scene on a Title card in the MP4 and heads that Scene's steps in the Storyboard.

**Surface**: What a scenario drives (`web`, `desktop`, `mobile` or `api`). Each scenario drives exactly one. The Run brief gives the plan's default; a scenario may override it. A run may drive several, one per scenario, and a promise that needs two is planned as two scenarios.

**Driver**: The tool a run uses to drive a Surface. It can observe some things and not others.

**QA Stack**: A local copy of the application a tester starts and stops with the repository's `up`, `migrate`, `seed` and `down` commands, or with `up` and `down` alone when its app calls a **Shared API**; teardown touches only what `up` started.

**Shared API**: A hosted test API that a QA Stack's app calls and the run neither starts nor changes: it is never migrated, seeded or reset. A person types its host for each run.

**Hazard pack**: A repository-owned Markdown file naming one area where QA is easily fooled: `when:` globs, a _Rule out first_ list `qa-plan` copies into matching scenarios, and _Capture rules_ `manual-qa` obeys.

**Execution record**: A QA Plan's last section, empty after compose, where whoever runs the plan records each scenario's result.

**QA Artifact**: A capture from a QA run that stands alone: someone holding only the file can tell the scenario, what each side expected, what each side did, and the result. It is saved locally by default, and stays private until the person picks it for upload.

**Storyboard**: The QA Artifact for a scenario with a screen: a band naming the scenario, the result, each side's expected and observed text and the commits, above numbered steps with Before beside After.

**QA Report**: The self-contained Markdown file `manual-qa` writes for one run of one QA Plan: the build it checked, one row per scenario with one of five results (PASS, FAIL: regression, FAIL: pre-existing, Not proven, or left for a person), and the evidence. The pull request gets a short summary of it, with a strict header; the full file stays local.

**Place**: Where a person checks an item left for a person: `local`, `staging` and `production` by default, or the names a repository configures. A Place that holds a merge counts as left for a person in the posted summary; any other is deferred and never holds.

**Host candidate**: A hosted address that a QA config lists under `run.hosts`, or as a **Shared API** under `run.stack.shared_api`. No config key confirms a hosted address, so it counts as a host only once the human types it, per host and per run (in chat, or in an approved-QA run's Dispatch Plan), and `adapter.mjs host` gives `hosted`, or `production` in a **Production run**.

**Production run**: A `manual-qa` run on a `url` target that uses a production address: it only reads, and it goes ahead only when a person types the host for that run and says it is production, signs in themselves, and is there, never in an autonomous run. Its evidence stays on their machine.

**Sign-in service**: A hosted service an app signs in through, such as Firebase or Auth0, whose address carries no test-environment label. A `web` sign-in may go there only when a person types its host for that run and says it is a test project, in chat or in an approved-QA run's Dispatch Plan; it never covers the app's own API.

**Service**: A named hosted service of a `url` target, such as `billing`, that has an address of its own; a scenario picks it with **Service:**, and without one it uses the entry for its surface. Not a QA Stack service, which is what `plan.suites[].services` names (a `postgres` a suite runs against).

## Two skills, one format

Composing a plan and running one are different people's jobs: a developer composes against their own checkout, and a QA team somewhere else runs it. So they are two skills, joined only by the plan file. The plan format (`ANATOMY.md`) and the reader (`adapter.mjs`) are **byte-identical copies** in both, and a contract test fails when they differ. The reader holds the one plan validator both skills use, so the composer cannot write a plan the runner reads differently. A third shared folder would avoid the copy, but a Portable skill must carry everything it uses; a looser runner that accepted "something like a plan" would run plans the composer never meant.

## The runner never composes

Writing the plan is where the Residue is judged: what CI proves, what only a person can. A runner that composed a plan for itself, or re-judged the one it was given, would test what it guessed instead of what the developer promised. So with no plan it stops and names `qa-plan`, and a scenario it thinks automation should own is still run, with a follow-up note.

## A plan is data

A plan travels through trackers, chats and other teams' tools, and anyone along the way can edit it. So its text is never a source of commands: the steps are actions in the product, and every command the run executes comes from the skill or from the repository's own config. For the same reason, a URL found only in a plan is not where the run signs in: the host rule decides, and a hosted host needs a person (below).

## Five results, and one only a person gives

PASS and the two FAILs say what the build did. **Left for a person** says this run could not find out: no driver for the surface, a step the product does not match, a restore the config cannot do. Marking it passed would turn "not checked" into "checked", the one error a QA Report must never make, so only a person changes it.

A failure is split in two because a reader acts on them differently. **FAIL: regression** is the change's to fix before merging; **FAIL: pre-existing** is a failure the merge-base already had, which this change did not cause. Calling a failure pre-existing excuses it, so it needs merge-base evidence the run can name (the plan's **What automation already proves**, or the two-point run it cites), written in its note; without that, a failure is a regression. A fix scenario that fails is always a regression: its Before is the only merge-base evidence it has, and Before shows the defect, not the failure.

**Not proven** is the result the Before run exists for. A fix scenario whose merge-base already shows the fixed behaviour passes at the head whether or not the change did anything, so a PASS there would claim a fix the run never saw. It is listed for a person, not failed: the fix may be fine, and the scenario may simply not reach the defect.

The headline is worked out from the rows, never written freely, and `report.mjs read` refuses one that disagrees: _QA failed_ for any regression or a stopped run, _QA passed, with items listed_ for anything a person must still look at, _QA passed_ only when every row is a PASS. Uploads still key on `failed`, which any FAIL of either kind sets: a pre-existing failure's screen is as likely as any other failure's to show what it must not.

**Reports written before the five results are refused, not read as before.** An old report's `FAIL` could be either kind, and reading it as a regression would invent a judgement the runner never made, while reading it as before would let `tracker` and `comment` post a report with no headline. The refusal names the new words, so the person re-grades the rows (or re-runs the plan) and adds the headline. The cost is small: a QA Report is written and posted in one run, and an old one is already on the pull request or tracker it went to.

## Before and After on one stack

A fix scenario proves a fix only when the defect is seen without the change and gone with it. So on a `stack` target each fix scenario also runs at the plan's merge-base, from a detached `git worktree` under `working_dir`, which leaves the developer's checkout where it is. The plan names the merge-base, but a plan is data: an edited **Merge-base:** would pick the code the Before stack runs. So the run checks it first against `git merge-base` of the pull request's base branch and its verified head, and runs no Before on any other commit, or without the tracker's CLI (`gh`, or `glab` on GitLab) to name the base.

The Before stack and the head stack are the same QA Stack, brought up from the worktree, torn down, then brought up again from the checkout, never two at once. Two stacks side by side would fight over the ports `up` binds and the database it migrates, and a repository's `up` is rarely written to run twice. Running Before first means the database is only ever migrated forward: a schema migrated to the head's shape never has to go back, which many migration tools cannot do. Teardown still touches only what each pass recorded, in its own pid file, so a process from one pass is never mistaken for the other's, and the worktree is removed whether Before finished or not.

The two passes also share what is in the database, since a repository's `down` often keeps it. Setup carried out blindly at the head would create its data a second time and change the very list under test. Resetting the data between passes would avoid that, but the skill has no command for it, and `down` with its volumes removed could take a developer's own data. Skipping Setup at the head would be wrong for a `down` that does clear the database. So each pass looks before it creates: the plan says what the product shows when a step is already done, which holds whichever kind of `down` the repository has. When the run cannot tell, it leaves the scenario for a person, because a result on doubled data looks like a finding about the change. The report names the reused steps, so a reader knows the head ran on data the merge-base's code wrote.

Before never stops the run. A Before stack that fails to start, or a step the merge-base's product does not match, makes that scenario's Before _not observed_ and says why; the head run is what the report is about, and losing it to a Before problem would trade the result for its context. A `url` target runs no Before at all: someone else deployed it, and this run cannot put it back at the merge-base. A scenario without **Expected before:** runs at the head only: a feature has no defect to see at the merge-base.

## An installed app is not the stack

A browser loads the page the stack serves, so checking the stack's address checks what the scenarios drive. A mobile or desktop app is a second thing under test: it holds the code it loaded at launch, its own API address and its own session, and none of them change when the stack does. An app left open across the switch from Before to the head shows the merge-base's code under the head's name. An app whose local API override is missing can sign in to a hosted system, and change it. So each pass relaunches the app, and reads the API address from the running app's traffic rather than from the source, which gives only what the address should be.

One native build can serve both passes only while its code comes from the pass's own development server. A native change, or a build with its code inside, puts the code under test in the build, so each pass needs its own; without the merge-base's, Before is _not observed_ rather than a guess. A session that survived from before the pass is signed out even when it is the right role, because its token may belong to another stack or commit; the API address is checked first, since signing out is a request too. The app's data is erased to get there only when the person says so: it may be the developer's. A desktop app makes that likelier, since the person may use the same app every day, so a separate profile comes first and their own copy is never quit or signed out unasked.

## A Shared API is an option on the stack

A repository that holds only an app has no database, and its app calls a hosted test API from another repository. The app is still this repository's: the run can start it at the merge-base and at the head, which a `url` run cannot. So this is a `stack` run with one part it does not own, not a third target (ADR 0084). With a third target, every rule about worktrees, ports, teardown and Before would exist twice.

The run owns nothing on that API. Other people test on it at the same time, so a migration, a seed or a reset there would break their work, and the config may hold those commands for another kind of run. So they are never run, whatever the config says. Without them there is no way to restore an account, and such a scenario goes to a person.

The host rule is the one for a hosted target: the danger is the same, fixture passwords sent to a host nobody confirmed. A confirmed host is still not proof that the app calls it, since `up` may ignore `QA_API_URL`. The page may also call its own `localhost` server, which passes the request on, and the driver's block cannot see past that. So the run looks at the traffic on each pass, with values that belong to no account, before a real one is typed.

Two things stay out of the run's control, and the report says so. The API may change between the passes, so a difference between Before and After is not always this change's. And it may lack an API change the pull request needs. Then the failure says nothing about the app, so it is left for a person, but only on evidence: without that, every failure on a Shared API could be explained away.

## The best build check available

A plan is about one head. A run against a newer build passes or fails scenarios the plan never described. The tracker's CLI (`gh`, or `glab` on GitLab) gives the pull request's current head, the strongest check; a version endpoint gives what the build says it is; with neither, the run goes on but the report says so first, so no reader takes it for a verified run.

## Stop only what you started

A developer's machine runs other things: their own database, another project's containers. A teardown that stopped whatever looked related would break work the run knew nothing about. So `down` is the repository's own contract (it stops what `up` started), and the skill also records the processes it launched, and stops only those.

## A hosted host needs a person

A QA team often tests an environment someone else deployed, so `manual-qa` may sign in beyond the local machine. Fixture accounts with public passwords must still never be tried against production, so the host rule is code the skill runs before any sign-in, not a sentence it is asked to remember. A hostname can only say so much: a test-environment label in its subdomain (`qa.example.com`) is a claim, and a TLD such as `.dev` is not even that, since anyone can register `example.dev` for a live site. So a labelled host passes only once the QA person, who knows which environment they were given, names or confirms it in chat. No config key confirms a hosted address: `run.hosts` may list candidates so the person does not retype URLs, but it only offers them, and the person still types each host, per host, per run. The plan cannot do that for them: it travels through other people's tools, and a URL in it is text anyone along the way could have changed. Anything that looks like production (no label, a `prod` label, an IP address) stops the run, confirmed or not: a person can confirm the wrong tab, and the cost of that mistake is real accounts.

The one way past that stop is a **Production run**, which takes away what made the mistake costly (ADR 0081). A person who confirms the wrong tab types a host; they do not also say it is production, so that is a second statement with its own flag and its own verdict. No sign-in value reaches the skill, so no fixture password can be tried there and no production one can leak from a conversation, a file or a log. Nothing is changed, and when that is unclear, a person does the scenario. An autonomous run has nobody to make the statement or sign in, so it always refuses. The evidence of such a run can show real people's data, so `report.mjs` refuses to upload or link it, from the `(production)` mark on the report's **Run:** line; `report.mjs read` asks for that mark when the report names a host the host rule would otherwise stop. It cannot tell for a host with a test-environment label, which is production only because the person said so: there, the mark is the runner's to write.

An app on an emulator or a device often cannot use `localhost` for the machine it was started from. So a `stack` run has one exception, the device address: the emulator's `10.0.2.2`, or a LAN address this machine's own interfaces hold. The code can tell that much, but not whether the person meant it, and a LAN address in a plan would be a way to send sign-in values to whatever answers there; so a person types it for each run, as for a hosted host. It covers the app's API only: the stack itself still serves a local address.

The other exception is a **Sign-in service** (ADR 0082). The host rule refuses Firebase or Auth0 because nothing in the address tells a test project from a live one, so the person says it: they type the host, and state that it is a test project. The verdict has its own name, because `hosted` would let the app's own API through the same door.

A target may name several addresses (one per surface, plus named services), so the check runs per entry: each entry is checked on its own before any sign-in there, and one that stops, or that the person did not confirm, leaves only the scenarios that use it for a person, while the rest run. A scenario picks its entry by its **Service:**, else by its surface, and one the run has no entry for is left for a person: nothing adds a host mid-run. The seeder question is per environment, since one environment's seeder says nothing of another's.

The role values follow the same line. A hosted environment its owner seeded with the repository's own seeder holds the fixtures `accounts.print` prints; otherwise only the QA person knows them. Never an env file: one on a QA machine is as likely to hold production values as test ones.

## Accounts are fixtures, and still stay out

QA Accounts have public values derived from tracked source, and a seeder that refuses any non-local database with no override: that refusal is what keeps fixture passwords away from production. The skill holds the other half: it signs in only at a host the host rule lets through, only as a role the config declares. A plan that carries a credential is refused even when the value is a public fixture, because a plan that carries values teaches people to paste values, and the next ones may not be fixtures. The credential scan is a heuristic, so it names the line and the kind of value, never the value itself.

## A driver for the api surface

The pilot's `api` runs had no driver of their own: the runner hand-wrote a `curl` script for each scenario, with a cookie jar, header capture and sign-in values built into it. On Windows, a carriage return from another tool's output ended up inside a hand-built `Cookie` header, the server answered an empty 400, and the scenario had to run again. So `http.mjs` is a script the skill carries, on Node's built-in `fetch`: a request is data, not a shell line, and nothing a shell or a line ending does can change it.

Its shape follows the rules above. The runner writes the sequence from the plan's steps, as it would click through a screen, so the plan is still never run. Every path is relative to the one address the host rule checked, and a redirect is recorded rather than followed, so no request can leave it. Each Session has its own cookie jar, so two signed-in people stay apart as two browser contexts would. Sign-in values come only from `QA_*` variables of the one command, so they are never in the sequence file, which sits beside the evidence, and never in a command-line argument; a sequence that writes one in is refused before anything is sent, because a file that carries values teaches people to paste values. The `QA_` prefix keeps every other variable in the shell (a cloud token, a deploy key) out of reach of a sequence written from untrusted text. A later request may also carry a field from an earlier JSON response body via `{{json:<n>:<path>}}` (to echo a CSRF token or pass a created id into the next path): the sequence file still holds only the reference (data, not code), and if the referenced field is missing or unreadable the driver stops before sending that request rather than retrying or guessing.

The log is the scenario's evidence, so it is redacted as it is written, not afterwards: every sign-in value the sequence used, every cookie value in its `Set-Cookie` line, a session-like cookie's value (secret by name, `HttpOnly` or long) wherever it appears, any `{{json:…}}`-copied field whose source key or value would be redacted in its source body, and anything named or shaped like a token. A flag-like cookie's value (`logged_in=true`, `theme=light`), and a non-secret `{{json:…}}` value such as a created id, are not searched for elsewhere, since the same text in a body or path is often the evidence. A cookie's attributes stay, since `HttpOnly` or `Secure` is often what the scenario is about. The exit status says only whether every request got a response. Whether the scenario passed is the runner's judgement against **Expected result:**, as it is on every other surface; a driver with assertions would be a test framework, and the Residue is what the test suites did not cover.

## A driver for the web surface

A `web` scenario was driven by whatever browser the harness offered, so its evidence depended on the harness: one browser saved `s<n>.png` files, another only showed screenshots, another recorded GIFs, and none recorded which element a step was about or when it happened. Some harnesses drive their browser poorly. So `web.mjs` is a second driver the skill carries, built as `http.mjs` is, on the repository's own Playwright and its Chromium. It runs as `node` from the shell, so it works on any harness that has one.

It keeps the same lines. The runner writes the step sequence from the plan's steps at run time, into `working_dir`, and it is never committed: a committed sequence would be a second end-to-end suite, kept up by nobody, and the plan would stop being prose a person can run by hand. Every navigation stays on the one address the host rule checked. Each Session is its own browser context, so two signed-in people stay apart. Sign-in values come only from `QA_*` variables, and a sequence that writes one in is refused before a browser starts.

At each step it saves a still, the element the step is about, that element's visible text, the Session and the time, so a later reader of the records can show what the runner saw without the runner's say-so. It asserts nothing: the runner judges those records against **Expected result:**, as on every other surface, since a driver with assertions would be a test framework. Its exit status says only whether every action completed.

The baseline capture rules are the driver's own, not the runner's care: a still is withheld while a password field holds a value, or while a sign-in value is in a field, and its record says so. A sign-in value the page shows as text is redacted from the still instead of withholding it (#568): with the page paused by the debugger (its timers and events are held and then run, none dropped), the driver reads where the value is drawn in an isolated world, takes the still into memory, reads again, and paints opaque boxes on a copy in a context of its own, so the page is never changed and the video is never touched. Anything it cannot cover safely is still withheld: a mutation, a running animation, moved geometry, a frame it cannot read, an ink-overflow style such as `text-shadow`, fonts still loading. Masking in the page was rejected because it changes what the page shows and races with the page's own scripts. A field filled from a sign-in value shows dots; in a video the masking is best-effort. A video cannot withhold a moment, so a value the page itself shows stays in it, and the video stays local like every QA Artifact.

Playwright is optional. Agent-kit takes no runtime dependency, so the driver loads Playwright from the repository under test and never installs it, and readiness says, as a note, whether Chromium and `ffmpeg` are there and what the run loses without each: without Chromium, the Storyboards and so the MP4s; without `ffmpeg` (with `ffprobe`), the MP4s. Without Chromium the run falls back to the harness's browsers, exactly as before, so a repository that has not installed Playwright loses nothing it had.

## A sign-in value goes only to a checked host

The host rule checked where the page is served, and a page can send its sign-in anywhere: an app on `localhost` with a missing override may call a hosted API. So `web.mjs` reads each request on its way out, and blocks one that takes a sign-in value to a host the run has not checked. It asks what a request carries, not only where it goes, since blocking every other host would stop fonts, scripts and analytics, and the page would not be the one under test.

Redirects decide where this is read. Playwright's own routes see only a request's first address, and a `307` sends the body again, so the driver reads each hop through Chromium's Fetch interception, as it already did for a page that leaves. What that cannot see is covered another way or closed: Playwright hands over a page's WebSocket messages, a policy added to a worker's script closes that worker's sockets, and the rest is taken away while a sign-in value is in play. A closed feature can change what the page does, so a sequence that fills no sign-in value runs untouched, and a scenario that needs the feature goes to a browser tool.

Another browser tool cannot block anything, so there the question is answered before the first real value is typed: made-up values go first, and the traffic shows where they went. A block is the run's doing, not the product's, so a sign-in it stopped is left for a person and never a FAIL.

## A recorder for the mobile and desktop surfaces

A `mobile` or `desktop` scenario used to leave loose screenshots: 22 for three scenarios in one run, some showing a result without the filter that caused it. The Storyboard needs a record of each step, and only `web.mjs` wrote one. A driver of the same kind for phones would need a server, a special build and a setup for each platform, which few repositories have, while the harnesses that offer a simulator tool already drive it well. So `recorder.mjs` drives nothing. The run hands it what the tool saw after each step, and it writes the same step record, which stays the one contract the Storyboard reads.

The capture rules are the recorder's, as they are the web driver's. It cannot read the screen itself, so it asks for the screen's text and keeps a still only when that text passes: an unknown counts as a failure, because a Storyboard is made to be passed on and nothing later reads its pixels. It withholds and never masks. `web.mjs` can pause the page and read where a value is drawn; here the picture and the text come from two separate calls, so a box could be painted in the wrong place and look safe. When the recorder takes a phone's screenshot itself, the screen may change around it, so it checks a reading from before and one from after. It takes none on `desktop`, where a screenshot could show the person's other windows.

The check reads text, so it is only as good as the tool's text: a value inside a picture, or left out of the text, is in the still. SKILL.md says so, and the runner looks at each still.

A phone's still is shown whole, since a list's order is read from all of it; a wider one is cropped around its subject as the web's is.

## One file that stands alone

A QA Artifact used to be a bare capture: `s3.png` or a step's still says nothing on its own about which scenario it is, what was expected, or what the result was, so it was evidence only beside the report row that explained it, and a file passed on alone lost its meaning. A Storyboard carries its own explanation: a band with the scenario, the result, each side's expected and observed text and the commits, above the numbered steps, Before beside After, so someone holding only the PNG can check the claim. The crop and the outline put the eye on the element the step was about without hiding it, so the outline sits outside the subject.

It is built from the records `web.mjs` or `recorder.mjs` saved, never by running anything again: the runner's judgment is written into the scenario file, and the same files build the same layout at any time. It renders in the repository's own Chromium, as the driver does, in a palette the skill carries, since a repository's design tokens would make one repository's Storyboard look unlike another's and give the repository something to configure. Without Chromium, the plain stills are still there, so the run loses the Storyboard and nothing else.

A Storyboard gathers text in one file meant to be passed on, so it gets its own check before it is written: every sign-in value the run knew, every value marked secret, and anything shaped like a token. A match stops the file, and the refusal names the field, never the value, since a refusal is printed where the value would leak too. The check is a pure function so the next file of the same kind, the annotated video, reuses it. A still the driver withheld stays withheld: the Storyboard shows its empty frame and caption, and does not reach around the driver's capture rules.

## A video that shows the timing

A Storyboard shows what each step looked like, not how the steps followed one another: a redirect that came late, or a session that stayed signed in a moment too long, shows only in time. For a scenario whose `Capture:` is `video`, the MP4 shows it, and stands alone the same way: the Storyboard's band across the top, and each step's caption under each side, so someone holding only the video can tell the scenario, what was expected, and the result.

A multi-session scenario's story crosses Sessions: an admin ends a user's session, and the user's reload lands on the sign-in page. One camera on one Session drops half of that story, whichever Session it picks. So the MP4 plays the steps in their order across Sessions, one Scene after another, and at each Cut it cuts to the Session that acts next. Before and After cut together, because their steps pair by index and Session, so each side's Scene is on screen beside the other's. `proves` only sets the highlight and never picks the Session. A single-session scenario is simply the case with no Cuts.

Each Scene plays only its own window of its Session's recording: a later Scene from the previous step's time, and nothing of a Session before its first Scene. Otherwise the video would replay one Session idling while another acted, or show a Session out of story order. A Session signed in as a role plays its first Scene from the start of its recording, so its sign-in is on camera. Without it the story starts mid-flow and no longer reads as a person using the product. This is a trade-off against stills, which are withheld while a sign-in value is on screen, since a video cannot withhold a moment. It is accepted because a role's values are public fixtures on a test system, the MP4 stays local until the person picks it, and picking it draws a warning naming the roles it signs in as, without ever blocking the upload (Agent-kit records the decision as ADR 0020, _A QA video shows the sign-in_). A Scenario account is the exception: its values are the tester's and never go into the evidence, so its first Scene opens on its first step, and the warning never names it. A Session whose scenario file does not say how it signs in is treated the same way, since that is the safe default.

Cuts between people leave a reviewer asking who is acting and why the screen changed. So each Scene opens on a Title card with the plan's Story sentence for it, and the Storyboard heads each Scene's steps with the same sentence, so the picture and the video tell the story in the same words. A card is drawn by the Storyboard's renderer like every other text, so the privacy check reads each sentence. A video from a plan with no Story still opens each Scene on a card naming the Scene and its Session, so every MP4 has the same shape.

With `--video`, the driver acts like a person: a literal value is typed key by key, and a pointer moves to each click, since a screen that jumps between states hides what was done. A value from a `{{env:QA_…}}` placeholder is still masked and filled in one go, so no secret shows a key at a time, and the pointer is taken out for every still, so a still is the same with `--video` as without. A run without `--video` does neither and stays fast.

Raw recordings run at the app's speed and spend most of their length on loading. So each side holds on each step's frame and plays the stretch between steps slowed, at two fixed constants rather than settings, and the side that got there sooner waits, so Before's step and After's step are on screen together. A timing line under each caption gives the wall-clock time with its zone, the time since the side started, and After's difference from Before, since "it got slower" is the claim such a video exists to check.

On `mobile` and `desktop`, no sign-in is ever recorded, a role's included (Agent-kit records the decision as ADR 0083, _A phone or desktop video keeps the sign-in off camera_). The harness's tool types on a real keyboard, which can highlight each key and briefly show the last character, and the skill cannot mask it as `web.mjs` masks a field. So the recording starts once the screen's text shows no password field, the Title card says the person is already signed in, and a scenario that signs in part way through has no MP4 rather than one with a gap. A phone records a frame only when its screen changes, so its recording is given a frame at every tick before it is cut, or a step on a still screen would have no picture to hold.

It is built from the saved records and recordings, never by running anything again, and its text is drawn by the Storyboard's renderer, so the same privacy check covers every word it shows and ffmpeg draws none. ffmpeg is optional like Chromium: without it the Storyboard stays, so the run loses the MP4 and nothing else. The raw recordings stay local and are never a row's evidence: they carry no band, no captions and no result.

## Posting is a second step

The report is a self-contained Markdown file in a gitignored folder, ready to post anywhere, and it is always written: a team on another tracker, or a person with no `gh` or `glab` access, still has the whole result. Posting it to the pull request's tracker is outward-facing, so it waits until the person has seen the results and said yes. It goes where the plan went, so the people who read the plan find its results beside it. On a pull request it is one comment found by its `<!-- qa-report -->` marker and edited on each re-run: a second comment would leave readers to work out which run is current. On GitLab the same comment is a merge request note, and three facts of that tracker shape the steps: a note whose line starts with `/` runs as a quick action and loses that line, so `note.mjs` refuses the text before it is sent; a Maintainer can edit another person's note, so the run edits only its own, as it does on GitHub; and uploads are not supported, so the evidence stays local and the run says so.

## The post is a short summary, and the report stays local

The QA Report file is complete: run facts, evidence paths, run deviations, an Execution record. Posted whole, it ran past 11,000 characters for nine passing scenarios, and reviewers skipped it. So the pull request gets a summary (ADR 0033): a strict header a program reads, a three-column table, the failures, and what is left for a person, each item under its Place. Everything else stays in the local file, and the one thing that crosses is a deviation that limits how far one result can be trusted, in a few words in its row's Notes cell. The header is read by a pure parser, so orchestrate can check a QA claim against its commit and counts; a comment that does not read is no report. The Places come from the config, because "local, staging, production" is one team's vocabulary: a repository renames them, adds its own, or turns them off, and the parser reads the same list the renderer wrote with.

## Capture is the default

A written result says what the tester saw; a screenshot lets the person who reads the report see it too. The pilot run that left capture to the runner's judgement ("only where a written result is not enough") produced a report with no evidence at all, even for two-session scenarios whose result was the hardest to take on trust. So a scenario that runs is captured at its expected result, and a row with no file must say why (`none: <reason>`), which `report.mjs read` checks. Capture writes only into the gitignored `working_dir`, on the tester's own machine, so it needs no question: what to guard against is a file leaving the machine, which the next section covers. The baseline capture rules (no filled password field, no one-time code, no sign-in value) bind every capture, since a local file can still be picked for upload later; a Run brief's `Capture rules: None.` adds nothing to them and takes nothing away.

## Evidence stays local unless picked

The risk this section guards is upload, not capture. A QA Artifact can show more than the scenario needed: another account's row, a notification, a stack trace. So nothing is uploaded by default, and with a release configured only the files the person picks, one at a time, go; "upload all" would carry the one nobody looked at. A failed run's media is never uploaded, Storyboards and MP4s included: a failure is when the screen most often shows what it must not, and the written result says what went wrong. From a passed run only finished media goes, a Storyboard or MP4, or a row's plain stills when it has no Storyboard: they stand alone, and the Storyboard and MP4 passed the caption privacy check. A lone Before still, a still a Storyboard was built from, and a raw recording do not: each says less than the file built from it, and a recording at the app's speed can hold a moment nobody looked at. Uploads go to a prerelease, never a full release that people download as the software, and a public repository gets a warning first, since anyone can download what is uploaded there.

## Run needs up front

An orchestrate run can have several QA sessions, and each one that read `check --for run` asked the same run needs: the target, the surface, the roles and the stack commands. A session asking mid-run is a wait nobody is there to answer. So `--answers` takes them in at the start, by the rules of `qa-plan`'s `--answers`, and the report carries `Run answers reused from …`, so a reader sees which answers the run used. The answers are never applied where they were not meant: a file holds for the base branch it was given for. `run.stack.address` is the one answer a command cannot give: a stack whose `up` prints no address would otherwise stop the run to ask for it. It is checked by `host` like any address, so an answer can name only a local one.

## A run from a brief

The skill stays invoked by a person: making it model-invocable would drop its person-gates (post only on a yes, upload only a picked file) for every user, not only in a run. In a `go autonomous` orchestrate run, a brief may stand in for the invocation, and the section "Run from an autonomous brief" says what replaces each wait. A `stack` target and a `url` target both run that way. A hosted host still needs a person (above), but the person is the human at the Dispatch Plan: they type each host (or confirm each `run.hosts` candidate by typing it), the Chief of Staff checks it with `host`, and the brief relays it with a provenance line, so the session signs in only where a person confirmed the address. Role values for a hosted environment are never collected, so a run that needs a restored role holds those scenarios. Uploads stay off unless the human approved the one opt-in in the Dispatch Plan; with it, the session uploads what `report.mjs evidence` accepts, with no question per file, since the one approval stands for each pick. Posting the report goes ahead only as a routine write the human approved at the start.
