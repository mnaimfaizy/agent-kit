# QA config and contracts

The repository's facts live in one file at its root, `qa.config.yml`; the skill body names no host. One file serves two skills: `manual-qa` reads `working_dir`, `run:` and `report:`, and `qa-plan` reads `working_dir`, `plan:`, `hazards` and `report:`. Each ignores the other's section: a problem in `plan:` never stops a run, and one in `run:` never stops a compose. Both read it through the same reader, `adapter.mjs`, which `qa-plan` owns and `manual-qa` carries a byte-identical copy of.

```yaml
working_dir: tmp/qa # gitignored; reports and their evidence are written here
run:
  target: stack
  surface: web
  stack:
    up: "docker compose up -d"
    migrate: "npm run migrate"
    seed: "npm run seed:qa"
    down: "docker compose down"
  accounts:
    print: "npm run seed:qa -- --print"
    restore: "npm run seed:qa -- --restore --account {id}"
    roles:
      - id: admin
        purpose: "manages members"
      - id: member
        purpose: "an ordinary member"
  version_endpoint: /version
  evidence: { upload: none }
```

## Lookup order and dialects

The first file present is the config: `qa.config.yml`, then `qa.config.yaml`, then `qa.config.json`. A key it does not carry takes its default, never another file's value.

**JSON** is read whole. **YAML** is read in a subset only: block mappings and sequences indented with spaces; plain, single- or double-quoted scalars; flow lists and mappings that open and close on one line; full-line and trailing `#` comments. Every scalar is a string. Tabs, anchors, aliases, multi-line scalars, flow collections spanning lines, escapes inside double quotes, a ` #` comment inside a flow collection (`{ name: api # note }`), a `: ` inside an unquoted value (`command: npm test: unit`, `[x: y]`: quote the value), duplicate keys, unknown keys at any level and values of the wrong shape are **problems**: `adapter.mjs` names each with its line (its key path in JSON) and exits 1, and the skill stops until it is fixed. A list item that is only a comment (`- # disabled`) is an item with no value, as in real YAML, so where a string or mapping is expected it is a value of the wrong shape. Write long entries in block style, as `roles` is written above: a formatter wraps a long flow mapping out of the subset.

## Keys

| Key                    | Default                          | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `working_dir`          | `tmp/qa`                         | Where the report and its evidence are written, relative to the repository root. Keep it gitignored.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `run.target`           | the plan's                       | `stack`: a local QA Stack this run starts. `url`: a hosted test environment someone else deployed; the person types each host in chat, and no file confirms one (`run.hosts` lists candidates only).                                                                                                                                                                                                                                                                                                                                                      |
| `run.surface`          | the plan's                       | What this run may drive: one of `web`, `desktop`, `mobile` or `api`, or a non-empty list of distinct values from them (not a matrix: each scenario still drives one Surface). The skill finds a tool for each Surface the scenarios drive.                                                                                                                                                                                                                                                                                                                |
| `run.stack`            | none: asked                      | `up`, `migrate`, `seed`, `down`: the QA Stack contract below. All four are needed for `target: stack`, or only `up` and `down` with `run.stack.shared_api`.                                                                                                                                                                                                                                                                                                                                                                                               |
| `run.stack.address`    | none                             | The local address the app serves on, such as `http://localhost:3000`, for a stack whose `up` prints none. Optional, and also a run answer. Used only when `up` prints no address; it must be one `adapter.mjs host` calls `local` ([the host rule](#the-host-rule)), or it is a problem. Without either, the run asks for it.                                                                                                                                                                                                                             |
| `run.stack.shared_api` | none                             | The [Shared API](#an-app-that-calls-a-shared-api) the stack's app calls, such as `https://api.staging.example.com`: a candidate only, so the person still types its host for each run. An `http` or `https` address that is hosted, with no sign-in values in it. Read only for `stack`.                                                                                                                                                                                                                                                                  |
| `run.hosts`            | none                             | For `target: url`: candidates, a list of `{ name, url, surface }`. `name` is letters, digits, `_` and `-`, and what a scenario's **Service:** names; `url` is an `http` or `https` address with no sign-in values in it; `surface` is optional, and one entry at most holds each surface (a scenario with no **Service:** uses its surface's entry; an entry with none is reached only by **Service:**). A candidate is never a confirmation: the person still types each host, per host, per run ([the host rule](#the-host-rule)). Read only for `url`. |
| `run.accounts.print`   | none: asked                      | The command that prints each role's sign-in values. Needed for `target: stack`; for `url`, and with a Shared API, used only when the environment's owner ran the same seeder there.                                                                                                                                                                                                                                                                                                                                                                       |
| `run.accounts.restore` | none                             | The command that puts one role's account back as seeded, with `{id}` where the role id goes. Without it, on every `url` run (it acts on the local database) and with a Shared API, a scenario that needs a restore is left for a person.                                                                                                                                                                                                                                                                                                                  |
| `run.accounts.roles`   | none: asked                      | Each role, as `{ id, purpose }`. An id is letters, digits, `_` and `-`, since it goes into `restore`. Every role a plan signs in as, by **Signs in as:** or in any session, must be declared here; a Scenario account, which a scenario creates during the run, is not.                                                                                                                                                                                                                                                                                   |
| `run.playwright`       | repository root                  | Repository-relative folder holding the `package.json` whose `node_modules` has Playwright (for example `react-frontend`). Optional, and also a run answer. Refuses an absolute path, `..`, or a folder with no `package.json`. Without it, Playwright is resolved from the repository root.                                                                                                                                                                                                                                                               |
| `run.version_endpoint` | none                             | A path on the build's own host (`/version`) that names the commit it was built from. Checks the build when `gh` (or `glab` on GitLab) cannot.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `run.evidence.upload`  | `none`                           | `none`, or `gh-release:<tag>`, the prerelease the QA Artifacts a person picks are uploaded to. With `plan.tracker: gitlab`, `gh-release:<tag>` is a problem: only `none`. See [QA Artifacts and posting](#qa-artifacts-and-posting).                                                                                                                                                                                                                                                                                                                      |
| `report.places`        | `local`, `staging`, `production` | The Places an item left for a person is tagged with: one lowercase word each (letters, digits and `-`), or `none` to turn Places off (items are then untagged, `- <text>`, and all hold a merge). A Place a `Review:` box names that is not listed is refused.                                                                                                                                                                                                                                                                                            |
| `report.holds`         | `local`                          | The Places that hold a merge, counted as `left-for-person` in the posted header; the others are `deferred`. With `report.places` given, it must be given too, and be a non-empty subset of it; with only `holds`, it picks among the default Places. With `places: none`, any `holds` is a problem.                                                                                                                                                                                                                                                       |

## Readiness check

`node "<skill>/adapter.mjs" check --for run --plan <file>` prints the config path, the problems `manual-qa` stops on, the effective values, and `readiness`: what the run still **needs** (asked for) and **notes** (said, and the run goes on). The plan's Run brief fills a target or surface the config leaves out; when the config lists several surfaces and the Run brief's is in the list, the Run brief's stands with no question; when the two disagree (the Run brief's surface is outside what the config allows) and a scenario would move, the person is asked which one surface this run uses (`readiness.run.surface` holds the one effective default Surface, with `readiness.run.surfaces` listing the configured ones when there are several). It needs a target, a surface and the roles, every role the plan signs in as declared, and, for `target: stack`, the four stack commands and `accounts.print`.

With a Shared API, a `stack` target needs only `up`, `down` and the typed host. `check --for run --shared-api <host or address as typed>` confirms it: a bare host must be the candidate's, and a whole address is the one the person chose for this run, with or without a candidate. Until then, `readiness.needs` lists the host. `readiness` also carries `sharedApi` (its `url`, `host`, `verdict`, `why` and `confirmed`), `held` (every scenario, until it is confirmed) and `environments` (the seeder `question`), and a note names the configured commands the run never runs. A bare host with no candidate stops, since it does not say which address to call.

When a Surface disagreement would move scenarios, `readiness.surfaceQuestion` carries `question`, `choices`, `moving` and `unaffected` IDs; `ready` stays false and other needs remain independent. With no moving scenarios the disagreement is a note, not a need.

For `target: url` it needs neither the stack commands nor `accounts.print`, and notes instead that the address is typed in chat and where the role values come from. No key confirms a hosted address, and the skill never saves one: a URL in a file is not confirmation ([the host rule](#the-host-rule)).

With `run.hosts`, `readiness` also carries, for a `url` target: `hosts`, each candidate with its `verdict` from `host` (`confirm` until typed) and `confirmed`; `held`, each scenario left for a person with its `why`; `scenarioHosts`, the entry each other scenario uses; and `environments`, one per host, each with the seeder `question`. `check --for run --host <name>=<host as typed>` (once per entry) confirms an entry: the typed host must be that entry's host, as with `host --confirmed`, or the entry stops. `--production <name>`, beside that entry's `--host`, says the person also said it is production: its verdict is then `production`, and it is in no `environments` question. A name `run.hosts` lacks exits 2. An entry whose verdict is `stop` holds only its own scenarios; so does an entry not confirmed. A scenario whose **Service:** has no entry, or whose surface has none, is held too: with `run.hosts` set, no host is added mid-run. With no `run.hosts`, one typed URL serves every surface and a **Service:** scenario is held.

When a scenario drives `web` (or when no plan is given and `web` is in `run.surface`), two more notes say whether the [web driver](#the-web-driver)'s optional tools are here, and what this run loses without each. They never block the run:

- `` `web`: Playwright with Chromium is installed in this repository, so `web.mjs` drives the `web` scenarios ``, or `` `web`: no Playwright with Chromium in this repository, so no `web.mjs`: the `web` scenarios run on the harness's browsers, with no Storyboards (and so no MP4s) ``. When `run.playwright` is unset and the root has no Playwright with Chromium, each first-level folder that holds a `package.json` and Playwright with Chromium is named instead (`` `web`: no Playwright with Chromium at the repository root; `react-frontend` has it: set `run.playwright: react-frontend` ``), never picked on its own.
- `` `web`: `ffmpeg` with `ffprobe` is on `PATH`, so `mp4.mjs` builds an MP4 for each `Capture: video` scenario ``, or `` `web`: no `ffmpeg` with `ffprobe` on `PATH`, so no MP4s: each `Capture: video` scenario keeps its Storyboard ``.

When a scenario drives `mobile` or `desktop` (or, with no plan, one of them is in `run.surface`), one more note per surface says when Chromium is missing, since the Storyboard is rendered in it: `` `mobile`: no Playwright with Chromium in this repository, so no Storyboards: the `mobile` scenarios keep their plain stills ``, or the first-level folder that has it, as for `web`. With Chromium here, there is no note.

Answers can also come in up front as a file, which is how an orchestrate run hands each QA session the run needs it asked once: `check --for run [--plan <file>] --answers <file>` reads the same JSON object `render` takes (`run` key by key, so give a whole `stack` or `accounts` mapping), from inside the effective `working_dir` after the merge, merged over the config the lookup found or over none, and prints the readiness of the merged config, so `readiness.needs` lists only what the file does not answer. It is `qa-plan`'s rule for `check --for plan --answers`: the file is copied into `working_dir` by whoever gives it, writes no config, and a missing, non-JSON or non-object file or one outside `working_dir` exits 2; answers whose merged `run:` has problems exit 1, each as `the answers: <problem>`. The answers hold only for the base branch they were given for: with `--answers-base <branch>` and `--base <branch>` that name different branches (`origin/main` and `main` are one), the file is not used, `answers.used` is `false` with a `why`, and the readiness is the config's alone. When it is used, `answers.reused` is the line the report carries, `Run answers reused from <file>: <values>`, each answer as `key=value`, one level down for `run`. The save offer is left out, since whoever gave the file was offered it.

The skill asks for what is missing, runs on the answers given in chat, and saves them only when the person says yes. `adapter.mjs render < answers.json` prints the new body of the config the lookup found, in its own dialect, or of a new `qa.config.yml` when there is none, with the answers merged in (`run` key by key, so give a whole `stack` or `accounts` mapping) and every other key kept. YAML comments are not kept. It refuses over a problem in `run:`, a YAML syntax problem, or one in the keys both skills read; a problem in `qa-plan`'s `plan:` is carried over as it is, for `qa-plan` to report. `render --write` writes it. Over a YAML config that has comments, `--write` writes nothing and exits 3, naming the comment lines; `--write --drop-comments` writes it anyway, once the person agrees to lose them. Nothing is assumed.

## The QA Stack contract

The repository provides four commands, run from its root (only `up` and `down` when its app calls [a Shared API](#an-app-that-calls-a-shared-api)):

- **`up`** starts the application and everything it needs, locally. It may return at once (containers started in the background) or keep running; the skill records the processes it starts. Start the QA Stack with sign-in rate limits off or raised (for example via an environment setting in `up`), so scenarios that each sign in on fresh sessions do not hit a sign-in rate limit unless a scenario tests the limit itself; on a `url` target, where no one here controls the limit, only the rate-limit handling rules in `SKILL.md` apply. For a `mobile` or `desktop` app, `up` also starts the app's development server, if it has one, with the app's API address set to the stack's own, and logs the requests it serves, so the run can see which API the app calls. Prefer `localhost`, which an Android device reaches through `adb reverse`: the [host rule](#the-host-rule) lets the Android emulator's `10.0.2.2` or this machine's LAN address through only when a person types it for the run. When a native change needs a build for each commit, `up` makes it from its working folder.
- **`migrate`** brings the database schema up to date.
- **`seed`** creates the QA Accounts (below).
- **`down`** stops what `up` started, and nothing else: no volume, container or process the developer had running before.

On a run with a fix scenario, the four run twice, one stack after the other: first with a detached worktree of the merge-base as the working folder (the Before stack), then from the repository root (SKILL.md step 5). So each command works from any checkout of the repository, not only the developer's own folder, and `down` leaves nothing that would keep the second `up` from starting: no port still bound, no container of the same name. The commands are always this checkout's, from its config; the worktree only supplies the code they run. The worktree sits under `working_dir`, inside the repository, so a tool that looks up the directory tree for an untracked file the worktree lacks finds the head checkout's untracked files instead: its `node_modules` (Node's module resolution, and the `.bin` folders `npm run` puts on `PATH`), or a `.env` or config a loader searches upward for. The merge-base's code then runs on the head's installed dependencies, and a fix that is a dependency change can show the fixed behaviour at Before, graded **Not proven**. So when Before should run on the merge-base's own dependencies, make `up` install them in its working folder (`npm ci`, say). An untracked file nothing searches for upward is simply missing from the worktree; when `up` needs it, that Before stack does not start, each fix scenario's Before is _not observed_, and the head run goes ahead.

### An app that calls a Shared API

A repository that holds only a web, mobile or desktop app has no database to migrate or seed. Its app calls a **Shared API**, a hosted test API from another repository. It provides only `up` and `down`:

```yaml
run:
  target: stack
  surface: web
  stack:
    up: "node scripts/qa-app.mjs up"
    down: "node scripts/qa-app.mjs down"
    address: http://localhost:5173
    shared_api: https://api.staging.example.com
  accounts:
    roles:
      - id: member
        purpose: "an ordinary member"
```

- **`up` reads the variable `QA_API_URL`,** the address the person confirmed, in both passes, and points the app at it: `VITE_API_URL="$QA_API_URL" npm run dev`, a mobile bundler's own variable, a build argument. When it is not set, `up` should fail rather than fall back to an address of its own. The merge-base's code must take it too, or Before is _not observed_.
- **`up` logs the requests the app's own server passes on,** when it has a proxy, with the host of each. The run checks which API the app really calls before anyone signs in, and a request to `localhost` does not show it.
- **`migrate`, `seed` and `accounts.restore` are never run,** even when the config has them for another kind of run.
- **`accounts.print`** is used only when the person says that the API's owner ran this repository's own seeder there. An API in another repository has its own seeder, so most often the person types each role's test values in chat. An autonomous run collects no values, so its signed-in scenarios are then left for a person.

### A worked example: an API and a separate development server

An app whose API and web development server are two processes needs an `up` that starts both and returns, and a `down` that finds them again. This script does both for an npm workspace with a Postgres in Docker; replace the ports, the commands and `myapp-qa` with your own.

```yaml
run:
  stack:
    up: "node scripts/qa-stack.mjs up"
    migrate: "npm run migrate --workspace api"
    seed: "npm run seed:qa --workspace api"
    down: "node scripts/qa-stack.mjs down"
    address: http://localhost:5173
```

```js
// scripts/qa-stack.mjs
import { execSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";

const servers = [
  { name: "api", port: 4000, command: "npm run start --workspace api", env: { PORT: "4000" } },
  {
    name: "web",
    port: 5173,
    // --strictPort: without it, Vite moves to another port when this one is taken.
    command: "npm run dev --workspace web -- --port 5173 --strictPort",
    env: { VITE_API_URL: "http://localhost:4000" },
  },
];
// Its own project name, so `down` never removes the containers you develop with.
const compose = "docker compose -p myapp-qa";
// Under the folder it runs in (gitignored), so each checkout stops its own processes.
const dir = "tmp/qa-stack";
const pidFile = `${dir}/pids.json`;

const sh = (command) => execSync(command, { stdio: "inherit" });
const answers = (host, port) =>
  new Promise((done) => {
    const socket = connect({ port, host });
    socket.once("connect", () => (socket.destroy(), done(true)));
    socket.once("error", () => done(false));
  });
// Both by number: a server on `localhost` may hold only one, and the name may give the other.
const inUse = async (port) =>
  (await Promise.all(["127.0.0.1", "::1"].map((host) => answers(host, port)))).includes(true);
async function wait(port, wanted, seconds) {
  for (let n = 0; n < seconds * 4; n += 1) {
    if ((await inUse(port)) === wanted) return;
    await new Promise((next) => setTimeout(next, 250));
  }
  throw new Error(`port ${port} is ${wanted ? "not up: see " + dir : "still in use"}`);
}

async function up() {
  for (const { port } of servers)
    if (await inUse(port)) throw new Error(`port ${port} is already in use: not started`);
  // The Before worktree has no node_modules; your own checkout keeps the ones it has.
  if (!existsSync("node_modules")) sh("npm ci");
  sh(`${compose} up -d --wait db`);
  mkdirSync(dir, { recursive: true });
  const pids = [];
  for (const { name, command, env } of servers) {
    const log = openSync(`${dir}/${name}.log`, "w");
    const child = spawn(command, {
      shell: true,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", log, log],
      env: { ...process.env, ...env },
    });
    child.unref();
    pids.push(child.pid);
    writeFileSync(pidFile, JSON.stringify(pids));
  }
  for (const { port } of servers) await wait(port, true, 60);
  console.log("QA Stack up: http://localhost:5173");
}

async function down() {
  if (existsSync(pidFile)) {
    // The whole process tree: `npm run` starts the server as a child of its own.
    for (const pid of JSON.parse(readFileSync(pidFile, "utf8")))
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"]);
      else
        try {
          process.kill(-pid, "SIGTERM");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
    for (const { port } of servers) await wait(port, false, 10);
    rmSync(pidFile);
  }
  sh(`${compose} down`);
}

const steps = { up, down };
await steps[process.argv[2]]().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
```

`docker compose down` without `-v` keeps the database's volume, so the head stack finds what the Before pass created. If your development database publishes the same port as the QA one, give the QA one another. At Before the script runs from the worktree, so the merge-base needs it too: until it is on the base branch, Before does not start and each fix scenario's Before is _not observed_.

## The QA Account contract

A **QA Account** is a role's sign-in on a test system. The repository's seeder meets these requirements; the kit cannot inspect a seeder, so they are a documented contract, and the host rule below is the half the skill enforces.

- **Fixed public values, from tracked source.** Each role's email and password are derived from code in the repository, the same on every machine: fixtures, not secrets. Even so, they never go into a QA Plan or a QA Report.
- **Reserved-domain emails**, `*.test` (`admin@example.test`), so no message can reach a real mailbox.
- **`seed` is idempotent**: run twice, it leaves the same accounts.
- **`seed` refuses any non-local database, with no override.** It checks the database host before writing and exits non-zero for anything but a local one. No flag or variable turns that off: an override is how fixture accounts with public passwords reach production.
- **`print`** prints each role's id, email and sign-in values, for the skill to read. It derives them from tracked source, as above. A `print` that prints a git-ignored file, such as `.env.local`, does not meet this contract: the file can differ on each machine, and the Before worktree does not have it.
- **`restore --account <id>`** puts one role's account back as seeded (a changed password, a deleted profile), touching no other account.
- **Named roles**, each with a purpose, matching `run.accounts.roles`.

## The host rule

`node "<skill>/adapter.mjs" host <address> [--target stack|url] [--confirmed <host> [--production | --test-project]]` decides, before any sign-in, whether a run may sign in at an address. It prints a `verdict` and its `why`:

| Verdict           | Exit | When                                                                                                                                          |
| ----------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `local`           | 0    | A local development host: `localhost`, `127.0.0.1`, `[::1]`, `*.localhost` or `*.test`. Either target.                                        |
| `confirm`         | 3    | An address below that the QA person has not typed yet: a hosted test host on `url`, or a device address on `stack`.                           |
| `hosted`          | 0    | `--target url`, and a hosted hostname with a test-environment label in its subdomain, with `--confirmed` naming it as the QA person typed it. |
| `device`          | 0    | `--target stack`, and a device address, with `--confirmed` naming it as the QA person typed it.                                               |
| `production`      | 0    | `--target url` and `--production`, and a hostname, with `--confirmed` naming it as the QA person typed it.                                    |
| `sign-in-service` | 0    | `--test-project`, and a hostname, with `--confirmed` naming it as the QA person typed it. Either target.                                      |
| `stop`            | 1    | Anything else.                                                                                                                                |

- **A test-environment label** is a whole hostname label, `staging`, `dev`, `test`, `qa`, `sandbox`, `preview` or `uat`, left of the site's own name: `qa.example.com` and `api.staging.example.com` carry one. A TLD does not count (`example.dev`), nor does the site's own name (`dev.to`, and under a multi-part suffix `qa.co.uk` or `staging.vercel.app`), nor part of a label (`mystaging.example.com`). The site's name is the label left of the suffix, with the suffix: the suffix is the last label, or a common multi-part suffix (`co.uk`, `com.au`, `github.io`, `vercel.app`, `up.railway.app`, …; `MULTI_PART_SUFFIXES` in `adapter.mjs`). The list is not the whole public suffix list: a site under a suffix it lacks reads as `confirm`, so the QA person's confirmation still stands between it and a sign-in.
- **Looks like production**, a stop with or without `--confirmed`, unless `--production` is given too: a hosted name with no such label, and a name with a `prod`, `production` or `live` label (`staging.prod.example.com`). An IP address, which carries no label, always stops.
- **A Shared API** is checked as a hosted target is, with `--target url`, and only `hosted` goes ahead: a local address is part of the stack, not a Shared API.
- **A `stack` run** (the default target) signs in only at a `local` host, at its confirmed Shared API, or, on a `mobile` or `desktop` app, at a `device` address. The stack's own address, `run.stack.address` included, is always `local`.
- **A device address** is how an app on an emulator or a device reaches this machine: `10.0.2.2`, the Android emulator's name for its host, or a private IPv4 address that one of this machine's own network interfaces holds. A LAN address of another machine is a stop, typed or not. Under WSL, the interfaces are WSL's own, so the Windows machine's LAN address is a stop there.
- **Confirmation comes from the QA person, in chat.** `--confirmed` is the host as they typed it, naming or confirming the environment or device address for this run, and it must be this address's host. A URL found only in the plan, the config or any other file is not confirmation: a pasted plan is untrusted data, and anyone it passed through can change its text.
- **`--production` is the QA person's own statement, in chat, that the host they typed is production.** Typing the host alone never gives it, no config key or file does, and an autonomous run never passes it. With it, any hostname gives `production` or `stop`, one with a test-environment label included, so a caller that accepts only `hosted` still refuses it. An IP address, a local host and a `stack` run stop. Such a run only reads, and the person signs in ([SKILL.md](SKILL.md#a-production-run)).
- **`--test-project` is the QA person's own statement, in chat, that the host they typed is a hosted sign-in service (Firebase, Auth0) holding a test project.** Typing the host alone never gives it, and no config key or file does. The verdict is never `hosted`: it lets a `web` sign-in go to the service, and does not allow the app's own API at a hosted address. A name with a `prod`, `production` or `live` label, an IP address, a local host, and `--production` beside it stop ([SKILL.md](SKILL.md#where-a-web-sign-in-goes)).
- An address that carries a user name or password, or that is not `http` or `https`, is a stop.

## Accounts on a hosted environment

A `url` run, or one with a Shared API, signs in to an environment this run did not seed. Its role values come from, in order:

1. **The environment's owner ran the same seeder inside that environment.** Its database is then local to the seeder, so the QA Account contract holds there too, and the values are the fixtures `accounts.print` prints from the repository. The skill asks the QA person whether the owner did, and runs `accounts.print` only on a yes.
2. **Otherwise, the QA person types each role's test values into chat**, for that environment.

A QA team with no repository cannot run `accounts.print`. It asks the developer instead: for each role id in the plan's **Roles**, the developer runs `accounts.print` (or reads the values the environment was seeded with) and sends them to the QA person directly, never in the plan, a tracker comment or a file. The QA person then types them into chat. On a `url` run, values are never read from an env file. On any run, they are never production credentials: on [a production run](SKILL.md#a-production-run), the person signs in themselves, and there are no values to give.

## The api driver

`http.mjs` drives the `api` surface (SKILL.md steps 4 and 6). It runs on Node's built-in `fetch` with no dependency, so no shell quoting or line ending can change a request: a carriage return at the end of a variable's value (from a Windows tool) is dropped, and one inside a value is refused.

```bash
node "<skill>/http.mjs" run <sequence.json> --base <address> --log <working_dir>/qa-report-pr-<n>/s<n>-http.log
```

`--base` is the address the host rule let through, with no path: each request's `path` carries its own. It takes no other option: no sign-in value is ever given on the command line.

### The sequence

The runner writes one sequence per scenario, from the scenario's steps, as a JSON file in `working_dir`. A plan is never run as code.

```json
{
  "requests": [
    {
      "session": "A",
      "method": "POST",
      "path": "/api/sign-in",
      "json": { "email": "{{env:QA_A_EMAIL}}", "password": "{{env:QA_A_PASSWORD}}" },
      "capture": ["Location"]
    },
    { "session": "A", "method": "GET", "path": "/api/me" },
    {
      "session": "A",
      "method": "POST",
      "path": "/api/users/7/password",
      "headers": { "X-CSRF-Token": "{{cookie:csrftoken}}" },
      "form": { "password": "{{env:QA_NEW_PASSWORD}}" }
    }
  ]
}
```

The file holds one key, `requests`, a list of 1 to 200 requests run in order. Each request has:

| Key       | Meaning                                                                                                                                             |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session` | The Session it runs in: one capital letter, default `A`. Each Session has its own cookie jar.                                                       |
| `method`  | `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` or `OPTIONS`.                                                                                       |
| `path`    | Starts with one `/`, and is sent to `--base`: never a URL, so every request goes to the checked address. A query string may follow.                 |
| `headers` | Optional: header names to string values. Never `Cookie` (the Session's jar sends cookies), `Host` or `Content-Length`.                              |
| `json`    | Optional: a JSON body, sent with `Content-Type: application/json` unless `headers` sets one.                                                        |
| `form`    | Optional: names to string values, sent form-encoded.                                                                                                |
| `body`    | Optional: a raw string body. At most one of `json`, `form` and `body`, and none on `GET` or `HEAD`.                                                 |
| `capture` | Optional: the response headers to record in the log, by name. `Set-Cookie` is always recorded. Any other key in a request or the file is a problem. |

Three placeholders may appear in `path`, a header value and any string of a body:

- `{{env:QA_<NAME>}}`: the value of that environment variable. Only `QA_` variables can be read, so no other variable in the shell (a cloud token) can be sent. Sign-in values come from here, and only from here.
- `{{cookie:<name>}}`: the value of that cookie the Session's jar would send to the request's path, for an API that wants it echoed in a header (a CSRF token).
- `{{json:<n>:<path>}}`: the string or number value at `<path>` in request `<n>`'s JSON response body (`<n>` is the 1-based request number of an earlier request in the same sequence; `<path>` is a dotted path into its JSON body, using digits for array items, such as `data.csrf_token` or `items.0.id`). A reference may read from any earlier request in the sequence, including another Session's; cookie jars stay per Session.

A redirect is recorded, with its `Location` when `capture` names it, and not followed: the next request in the sequence goes where the step says. A request with no response after 30 seconds did not complete. There are no retries or assertions: a later request may carry a field of an earlier JSON body by `{{json:<n>:<path>}}` reference only, and the runner judges the log.

**A sequence that carries a secret inline is refused**, and nothing is sent. `http.mjs` names the request and the field, never the value. It refuses:

- a `Cookie` header;
- a header that names a credential (`Authorization`, `Proxy-Authorization`, or a name with `token`, `secret`, `api-key`, `password`, `auth` or `session` in it) holding anything but a placeholder, after a scheme word (`Bearer`, `Basic`, `Token`, `Bot`) at most;
- a body field or query parameter whose name names a secret (`password`, `passwd`, `secret`, `token`, `api_key`, `credential`, `otp`, `pin`, `session`, `sid` and the like) holding anything but placeholders, `null` or `true`/`false`;
- a value shaped like a secret anywhere: a JWT, a literal `Bearer` or `Basic` credential, a GitHub, OpenAI-style, AWS or Slack token;
- the text of any `QA_*` variable's value, of four characters or more, written into the file in place of its placeholder, in any of the forms the redaction rule below looks for;
- a `{{env:…}}` placeholder naming a variable outside `QA_`, or one that is not set;
- a `{{json:<n>:<path>}}` placeholder naming request `0`, a request not earlier than the current one, or a malformed path.

### The log and the redaction rule

The log, `s<n>-http.log`, is the scenario's evidence file. For each request in order, it records `## <n>. <session> <method> <path>`, any filled `{{json:…}}` source (`<field> from request <n>, session <S>: <value>`), then `status: <code>`, each `Set-Cookie` line, each header `capture` names, and the response body (cut at 65,536 characters), exactly as the server sent it. A JSON body is written out again, indented, only when one of its fields is redacted. A request that got no response, or whose `{{json:<n>:<path>}}` referenced a non-JSON body, a missing field, or a field that is not a string or number, is not sent (`did not complete: request <k> not sent: ...` for an unreadable reference), and the log ends there.

Everything written to the log and to stdout is redacted first:

| What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Replaced with                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| The value of each `QA_*` variable the sequence used, raw, URL-encoded, form-encoded, JSON-escaped or HTML-escaped                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `[redacted:<VARIABLE>]`, anywhere: path, headers, body                                                                      |
| A value copied by `{{json:<n>:<path>}}` when the existing body rules would redact it in its source body (a key along `<path>` names a secret, or the value is token-shaped)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `[redacted:request <n> <path>]`; non-secret values (such as an id in a path) stay readable                                  |
| A cookie's value in its `Set-Cookie` line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `[redacted:cookie <name>]`; the cookie's name and attributes (`HttpOnly`, `Path`, `SameSite`, `Secure`, `Max-Age`) are kept |
| The value of a cookie that is a secret by its name, is `HttpOnly`, or holds 16 characters or more, wherever it appears (a flag-like cookie such as `logged_in=true` or `theme=light`, and a placeholder (empty, or one word of letters under 16 characters) on a line that removes its cookie, such as `PHPSESSID=deleted; Max-Age=0`, are redacted in their `Set-Cookie` line only; any other value on a removing line, such as a long opaque token, follows the rules above; a line removes its cookie with a `Max-Age` of 0 or less, or with no `Max-Age` an `Expires` earlier than the response's `Date` (more than a day past, without a `Date`), attribute names in any case; a value another, non-removing line in the run made searched stays searched) | `[redacted:cookie <name>]`                                                                                                  |
| A recorded header that names a credential (not a challenge: `WWW-Authenticate`, `Proxy-Authenticate` and `Authentication-Info` go through the text rules only), a query parameter whose name names a secret, and the whole value (a list or object included) of a JSON body field whose name names a secret                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `[redacted]`                                                                                                                |
| A JWT, a GitHub, OpenAI-style, AWS or Slack token, the credential after `Bearer` or `Basic`, and the value in `password=…` or `"token": "…"` text, quoted values whole; `true`, `false` and `null` are kept                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `[redacted]`                                                                                                                |

Stdout is a JSON summary: the log's path, `completed`, and each request's session, method, redacted path and status; or, for a refused sequence, `problems`.

| Exit | Meaning                                                                                                          |
| ---- | ---------------------------------------------------------------------------------------------------------------- |
| 0    | Every request completed: each got a response, whatever its status. Not that the scenario passed.                 |
| 1    | The sequence was refused (`problems`; nothing sent, no log), or a request did not complete (`completed: false`). |
| 2    | Usage.                                                                                                           |

## The web driver

`web.mjs` drives the `web` surface (SKILL.md steps 4 and 6; its reasons are in DESIGN.md, "A driver for the web surface"). It carries out a step sequence in Playwright's Chromium and records what each step showed. It makes no assertions: the runner compares the stills and text with **Expected result:**, as on every other surface.

```bash
node "<skill>/web.mjs" run <sequence.json> --base <address> --out <dir> [--video] [--playwright-dir <dir>] [--sign-in-host <host>]… [--sign-in-service <host>]…
```

`--base` is the address the host rule let through, with no path. `--out` is the scenario's evidence folder, `<working_dir>/qa-report-pr-<n>/s<n>-web/`; a run first removes the files an earlier run wrote there (`steps.json`, `step-*.png`, `video-*.webm`) and nothing else. `--video` keeps a video per Session, and makes the run look like a person working ([The step file](#the-step-file)). `--playwright-dir` overrides `run.playwright` when it was given as a run answer rather than saved in the config. `--sign-in-host` and `--sign-in-service`, each given once per host, name the other hosts a sign-in value may go to ([below](#where-a-sign-in-value-may-go)). It takes no other option: no sign-in value is ever given on the command line.

**Playwright is the repository's own.** The driver loads `playwright` (or `@playwright/test`, or `playwright-core`) from the `node_modules` of `run.playwright` (or `--playwright-dir`, when given), else from the repository root it runs in, while keeping every driver path (`working_dir`, `--out`, the sequence file) relative to the repository root; it never installs Playwright, and Agent-kit adds no dependency. Without it, or without its Chromium, the driver runs nothing and exits 2, naming what to install: `npm install --save-dev playwright` and `npx playwright install chromium`. The run then drives `web` with the harness's browsers (SKILL.md step 4).

### The step sequence

The runner writes one sequence per scenario, from the scenario's steps, as a JSON file in `working_dir` (`s<n>-web.json` beside the evidence folder). It is never committed: the plan stays prose a person can run by hand.

```json
{
  "actions": [
    { "session": "A", "goto": "/sign-in" },
    { "session": "A", "fill": { "label": "Email" }, "value": "{{env:QA_A_EMAIL}}" },
    { "session": "A", "fill": { "label": "Password" }, "value": "{{env:QA_A_PASSWORD}}" },
    { "session": "A", "click": { "role": "button", "name": "Sign in" } },
    { "session": "A", "goto": "/settings/profile" },
    { "session": "A", "fill": { "label": "Display name" }, "value": "Ada" },
    { "session": "A", "click": { "role": "button", "name": "Save" } },
    {
      "session": "A",
      "step": "The saved toast",
      "subject": { "role": "status" },
      "timeoutMs": 5000
    },
    { "session": "B", "goto": "/members" },
    { "session": "B", "step": "B sees the new name", "subject": { "text": "Ada" } }
  ]
}
```

The file holds one key, `actions`, a list of 1 to 200 actions carried out in order. Each action names its `session` (one capital letter: `A`, `B`, …) and holds exactly one of:

| Action  | With                   | What it does                                                                                                                                                  |
| ------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goto`  |                        | Goes to a path, which starts with one `/` and is relative to `--base`: never a URL.                                                                           |
| `click` |                        | Clicks an element.                                                                                                                                            |
| `fill`  | `value`                | Fills a field with text, or with `{{env:QA_<NAME>}}` placeholders.                                                                                            |
| `press` |                        | Presses one key, such as `Enter`, `Tab` or `Control+A`.                                                                                                       |
| `wait`  | `timeoutMs`            | Waits until an element is visible: 5,000 ms by default, at most 15,000.                                                                                       |
| `step`  | `subject`, `timeoutMs` | Takes a **step**: its value is the caption. With a `subject`, it first waits for that element to be visible, by the same bound, and records its box and text. |

An element is found as a tester finds it: `{"role": "button", "name": "Save"}` (an ARIA role, and optionally its accessible name), `{"label": "Email"}` (a field's label) or `{"text": "Saved"}` (visible text), each with an optional `"exact": true`. One that matches more than one element does not complete. Any other key, in an action, an element or the file, is a problem.

Each Session gets its own browser context, with its own cookies and storage, opened at its first action. A page that tries to leave the checked address (a link, a script, or a redirect at any hop) is stopped before the request is sent, so a `307` after a sign-in form never resends it elsewhere, and that action does not complete. A tab or window a click opens is closed, not followed, and its first request is never sent; the run stops there, its error naming the last action that ran ("a tab or window was opened during or after action N"), so the runner knows to drive that step with a browser tool. When the page makes a request to a loopback host (`localhost`, `127.0.0.1`, `[::1]`) other than the page's own spelling, `web.mjs` still lets the request go and records one note for the run in `steps.json` (for example `the page at 127.0.0.1:3000 called localhost:8000; a SameSite cookie set by one is not sent from the other`). After each click or key press, the driver lets the page run what that input queued (up to one second) before it moves on, so a tab the input opens is named by that action and no later step is taken. After the last action, the driver waits half a second for a late one. A click or fill waits up to 10 seconds for its element, and a page up to 30 seconds to load.

**A sequence that carries a sign-in value inline is refused**, and nothing runs: no browser starts and nothing is written. `web.mjs` names the action and the field, never the value. It refuses:

- a `QA_*` value of four characters or more written anywhere in the file, in any case, raw or encoded: a value the sequence fills, or any variable's whose name has a whole `_`-separated word saying it holds a sign-in value or a secret (`PASSWORD`, `TOKEN`, `SECRET`, `API_KEY`, `OTP`, `PIN`, `EMAIL` and the like; `QA_SHIPPING_CITY` is not one). A variable whose name has `USER`, `USERNAME` or `LOGIN` as such a word, and no secret or email word (`QA_A_LOGIN_PASSWORD` stays a secret), is looked for only as written, as a whole string or a whole query value, whether or not a fill names it, so a username such as `admin` never refuses a label like "Admin" or a caption like "the admin page"; known limits: a username written in with only its case changed, or inside a longer string, is not caught, and a username variable is matched only in exact case even when its value is an email address, so name an email-valued sign-in variable with `EMAIL` to get the any-case check. Any other variable is not looked for;
- a `fill` whose element names a secret (a label or name with `password`, `passcode`, `secret`, `token`, `API key`, `credential`, `OTP`, `one-time`, `PIN`, `recovery`, `MFA`, `2FA` or `verification`) holding anything but placeholders;
- a placeholder anywhere but a fill's `value`, one naming a variable outside `QA_`, or one that is not set;
- a value shaped like a secret anywhere: a JWT, a `Bearer` or `Basic` credential, a GitHub, OpenAI-style, AWS or Slack token;
- a `goto` with a query parameter whose name names a secret;
- a `goto` that is a URL, or a path to another host (`//host`).

At run time, a literal value filled into a password field does not complete either.

### Where a sign-in value may go

A request that carries a sign-in value leaves only for a host this run may sign in at. Any other is blocked before it is sent, at each hop of a redirect too, and recorded in `blocked`. The page sees a failed request, and the run goes on.

- **The hosts:** any `local` host; `--base`, when the host rule lets a run sign in there; each `--sign-in-host`, a hosted host the QA person confirmed on a `url` run, or as a `stack` run's Shared API; and each `--sign-in-service`, a service they allowed ([The host rule](#the-host-rule)). The driver runs the host rule on each flag again, and exits 2 on one it refuses. A port is not compared.
- **The values:** each one the sequence fills, and that of any other `QA_*` variable whose name says it is a secret or an email, from four characters. They are looked for in the address, the headers and the body, in any case, as written and as URL-encoded, form-encoded, JSON-escaped or HTML-escaped, and in a `Basic` credential. A username, and a value under four characters, count only as a whole value, so `admin` does not stop a request that says `administrator`; it does stop one whose path has the segment `/admin/`.
- **A body the browser does not hand over,** such as a stream, is blocked on its way to an unchecked host.
- **A page's WebSocket** to an unchecked host is read (its address, its subprotocols, then each message) and closed at what carries a value. A Playwright that does not say the subprotocols (no `protocols()` on its `WebSocketRoute`) opens none to an unchecked host. A worker's is closed from the start, since only a page's can be read.
- **Closed while the sequence fills a sign-in value:** service workers, shared workers, WebTransport and WebRTC in the page. The driver cannot read what they send, so the page finds them missing, as in a browser without them. Drive a scenario that needs one with a browser tool.
- **Not covered:** a value the app changes before it sends it (hashed, encrypted, compressed, or in an encoding not named above); a value split over several requests or messages; a WebSocket opened by a worker the page builds from a `blob:` or `data:` address; and WebTransport in any worker.

A sequence that fills no sign-in value runs with none of this. Playwright older than 1.48 cannot read a WebSocket, so there the first action of a sequence that fills one does not complete, and nobody signs in.

### The step file

`<out>/steps.json` holds `steps`, one record per step in order, `sessions`, each Session's `startedAtMs` and `video`, `notes`, any driver notes for the run (such as a differently spelled loopback host), `rateLimits`, any `429` or `503` with `Retry-After` response recorded in a Session (`session`, `step`, `method`, `host`, `path`, `status`, `retryAfter`, never the body; no other status is recorded, including a `503` without `Retry-After`; `host` lets the runner distinguish the app and its API from third-party hosts), `blocked`, each request held back because it carried a sign-in value to an unchecked host (`session`, `step`, the number of the action that ran as it was sent, `host`, and `variables`, the names of the variables whose values it carried, `[]` when a part of it could not be read; never a value), and `error`: `null`, or the action that did not complete and why, as in the summary. It is written when the run starts and again after every step, so when an action does not complete, it holds every step up to it. `web.mjs` never retries.

| Key        | Meaning                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `session`  | The Session the step ran in.                                                                                                                |
| `index`    | The step's number in the scenario, from 1.                                                                                                  |
| `caption`  | The step's caption, from the sequence.                                                                                                      |
| `still`    | The still's file name in `<out>`, `step-<NN>-<session>.png` (`step-03-b.png`), or `null` when it was withheld.                              |
| `subject`  | The subject's box in the still, `{x, y, width, height}` in CSS pixels of the 1280×720 viewport, or `null` with no subject.                  |
| `text`     | The subject's visible text, cut at 2,000 characters, or `null` with no subject.                                                             |
| `atMs`     | When the still was taken, in milliseconds since the run started; it rises from step to step. A Session's video starts at its `startedAtMs`. |
| `withheld` | Why the still was not taken, or `null`.                                                                                                     |
| `masked`   | The names of the variables whose values the still redacts, `[]` when none (never a value); an older record has no `masked`.                 |

**The capture rules bind every still.** No still is taken while a password field on the page holds a value, or while any field holds a sign-in value the sequence filled. A sign-in value the page shows as text is not a reason to withhold the still: the driver **redacts** it, and withholds the still only when it cannot do so safely. A filled username (`USER`, `USERNAME` or `LOGIN` in its variable's name, and no secret or email word) is looked for only as written, so a page that shows "Admin" does not touch a still for the username `admin`; any other value is looked for in any case, since `text-transform` changes what the page shows. A subject's text is redacted in any case too. A still is the full 1280×720 viewport: its framing is the page's, and only the baseline rules are the driver's own, so a Run brief's added **Capture rules** are the runner's to keep (SKILL.md step 6). The value of a filled sign-in field never appears in the step file, the summary or a caption: a subject's text or an error that would show it gets `[redacted:<VARIABLE>]` in its place.

**How a still is redacted.** The page is checked first: the rendered text, the text of every open shadow root, and every field, in every frame. With no sign-in value shown, the still is taken into memory, the page is checked again, and the file is written only if both checks agree. With a value shown, the driver pauses the page with the debugger (a `debugger` statement run in an isolated world of the main frame, then `Debugger.resume`), which holds the page's timers, events, messages and fetch callbacks and runs them, none dropped, when the page resumes, and, in an isolated world the page cannot see (`Page.createIsolatedWorld`, one per frame), arms a `MutationObserver` on the document and every open shadow root, records the running animations, the font status, the scroll offsets and the viewport size, and finds every occurrence of each value in the concatenated text nodes of each root (so a value split across elements counts) with `Range.getClientRects()`, offset by each frame's box. It takes the still **into memory** (the browser's own capture, `Page.captureScreenshot`), reads all of that again, and resumes the page; the observer is disconnected and one isolated world per frame is kept for the next still. It then paints an opaque box, padded by 3 px, over every occurrence on a copy of the image, in a browser context of its own that the app never sees, and writes the PNG. Nothing is written before the redaction, the page is never modified (no element, style or attribute is added, so there is nothing to restore), and the page's timers only run late: each fires, once, when the page resumes. The step records `masked`: the names of the variables whose values were covered, never the values, and the Storyboard labels the still "Masked".

**A still is withheld, with a reason in `withheld` and no file, when** a password field holds a value or a field holds a sign-in value (read again inside the paused bracket); a frame cannot be paused and read (a frame in a process of its own, or one that fails to answer); an animation or a transition is running before or after the still; the page changed (any mutation), moved (the rectangles, scroll offsets or viewport differ between the two reads) or still has fonts loading; the occurrences of a value that are on the screen and those the search places are not the same number, in either direction (a copy it does not place: a username whose source text differs in case but that a style shows exactly as written, a value in a native `<select>`, one split by hidden text; or a placed copy that is not shown, such as `visibility: hidden` text with a box, which is not counted as placed); or **a text that holds a value, or any ancestor, or the frame that holds it, has an ink-overflow style**: `text-shadow`, `filter`, `-webkit-box-reflect`, or `-webkit-text-stroke-width` wider than 3 px (a transform on the frame also withholds), since these paint glyphs outside the text's own box. A failure at any step withholds the still and leaves no file; a page whose scripts cannot be resumed stops the run.

**What stays undetected.** The driver reads text, so it does not see a value drawn in a canvas or an image, inside a closed shadow root, or as generated content (`::before`, `::after`, `attr()`), nor one a style not on the list above paints outside its box. A value shown that way is in the still. With `--video`, the recording is not touched: the pause lasts a fraction of a second, the boxes are painted on a copy in another context, and the pointer marker is taken out of the page for the still as before.

With `--video`, each Session's video is `<out>/video-<session>.webm`, Playwright's own recording of that Session's context from its first action. Without it, there is none. A field filled from a `{{env:QA_…}}` placeholder shows dots, as a password field does, over any page style, and is masked again after every action if the page replaced it. Stills are covered either way; in a video the masking is best-effort, since a field the page replaces mid-action shows its text until the action ends. A video cannot withhold a moment, though: a sign-in value the page itself shows (an account's email in a header) is in it. It stays in `working_dir` with every other QA Artifact.

**With `--video`, the run looks like a person working.** A `fill` with a literal value, into a text-like input, a textarea or an editable element, is typed key by key over the field's old text, about 60 ms a key, shorter for a long value so its pauses add up to at most 3 seconds; a value with a line break (which would press Enter) or a character off the keyboard, and a field of any other kind (a date, a select, one that is read-only or disabled), is filled in one go, as without `--video`. A fill from a `{{env:QA_…}}` placeholder is never typed key by key: it is masked first and filled in one go, with `--video` or without, so no secret shows mid-typing. A pointer marker, a ring drawn into each Session's page, moves to each `click` target before the click; a target not on the page yet is left to the click, which waits and fails as without `--video`. It is taken out of the page for every still, from the check before the still to the check after it, and drawn again once the step is done, so a still and its crop are the same as without `--video`; a still whose pointer could not be taken out is withheld. Without `--video`, a fill is one fill and there is no pointer.

Stdout is a JSON summary: `out`, the step file's path, `completed`, how many actions completed, how many stills were taken and withheld, the `videos` kept, `rateLimits` when any `429` or `503` with `Retry-After` was recorded, `blocked` when any request was, and for an action that did not complete, `error` with its number, Session, action and why; or, for a refused sequence, `problems`.

| Exit | Meaning                                                                                                                                                                                                                                                                                                           |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Every action completed. Not that the scenario passed.                                                                                                                                                                                                                                                             |
| 1    | The sequence was refused (`problems`; nothing run, nothing written), or an action did not complete (`completed: false`; the step file holds every step up to it).                                                                                                                                                 |
| 2    | Usage; a `--sign-in-host` or `--sign-in-service` the host rule refuses, named in the output; a `run.playwright` or `--playwright-dir` that does not resolve; no Playwright with Chromium in this repository; or Chromium did not start. SKILL.md step 4 falls back to a harness browser on any of the last three. |

## The recorder

`recorder.mjs` records the steps of a `mobile` or `desktop` scenario (SKILL.md step 6; its reasons are in DESIGN.md, "A recorder for the mobile and desktop surfaces"). The harness's own simulator, emulator or desktop tool drives the app; after each step the run gives the recorder the screenshot, the caption, the Session and the screen's text, and it saves the still and adds a record to `steps.json`. It drives nothing, judges nothing and installs nothing. It has been tried on an iOS simulator and an Android emulator.

```bash
node "<skill>/recorder.mjs" start --out <dir>
node "<skill>/recorder.mjs" step --out <dir> --session <A> --caption <text> --still <file.png> <checks> [<box>]
node "<skill>/recorder.mjs" shoot --out <dir> --session <A> --caption <text> (--ios <udid> | --android <serial>) <checks> [<box>]
node "<skill>/recorder.mjs" after --out <dir> <checks>
node "<skill>/recorder.mjs" record --out <dir> --session <A> [--ios <udid> | --android <serial>] <checks>
node "<skill>/recorder.mjs" stop --out <dir> [--session <A> --video <file> --started-at <time>]
node "<skill>/recorder.mjs" no-video --out <dir> --why <sign-in|capture-rules|no-tool>
```

- **`start`** begins a pass: it creates the folder and removes what an earlier run recorded there (`steps.json`, `step-*.png`, `unchecked.png`, `video-*`, `recording-*`), and nothing else; a recording that run left going is stopped first. `<dir>` is `s<n>-mobile`, `s<n>-desktop`, `s<n>-before-mobile` or `s<n>-before-desktop`; any other name is refused.
- **`step`** records one step from a PNG the tool saved. The recorder **moves** that file in: it is removed from where the tool saved it, whether the still is kept or withheld.
- **`shoot`** is for a tool that can show a screenshot but not save one, on `mobile` only. The recorder takes the screenshot itself, from the one device named: `xcrun simctl io <udid> screenshot` for an iOS simulator, `adb -s <serial> exec-out screencap -p` for Android. The text it is given is the screen just before; when that fails its check, no screenshot is taken, the step is recorded as withheld, and there is no `after` to run. The command it runs is not given the `QA_*` variables.
- **`after`** gives the text of the screen just after `shoot`, and the still is kept only when both readings pass. Until then the step's record is withheld (_the screen's text was not read again after the screenshot_), and the unchecked screenshot is removed by the next `start`, `step` or `shoot`, or when the Storyboard is built. `after` must be given every variable `shoot` looked for. When it is refused, the screenshot is removed and its step dropped, so `shoot` that step again. On `desktop` there is no such fallback.
- **`record`**, **`stop`** and **`no-video`** are for a scenario whose `Capture:` is `video` ([below](#the-recorders-video)).

**The checks**, on `step`, `shoot`, `after` and `record`:

| Given                  | Meaning                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| standard input         | The screen's text, as the tool gave it: an accessibility tree, or plain text. Never in a file, since it may hold a sign-in value.          |
| `--variables <names>`  | Required: the `QA_*` variables the run used, separated by commas, or `none`. Each must be given as this command's own.                     |
| `--password-field <s>` | What the screen shows: `none`, `empty` or `filled` (a password field with a value), or `unknown`, which is also what leaving it out means. |

**A still is withheld, and not left on disk, when** no screen text was given; the text is a screen reader's own message (`uiautomator`'s `ERROR: could not get idle state.`, say, which it prints while the screen is still moving); a sign-in value is in the text (in either reading, for `shoot`); or a password field holds a value, or its state is unknown. Text that itself shows dots in a password field counts as filled, whatever `--password-field` says. The sign-in values are the ones the Storyboard's privacy check looks for ([below](#the-caption-privacy-check)), token-shaped text included; a value shorter than four characters is looked for as a whole word. The text is also read with its XML and JSON escapes decoded, and a value of eight characters or more is looked for across line breaks; when only such a reading holds the value, the record's text is `[withheld]`. A withheld step keeps its record, with the reason in `withheld`. Nothing is masked: `masked` is always `[]`.

**What stays undetected.** The recorder reads the text it is given, not the picture. It knows the messages of `uiautomator` and `adb` only, so check that another tool's reading worked before you pass it on. A value drawn inside a picture, one the tool's text leaves out, one split across elements (a one-time code with a box for each digit) and one the app shows in another form (a phone number with spaces) are in the still. `--password-field` is the run's word, except where the text shows otherwise.

**The box.** `--box <x,y,width,height>` is the element the step is about, in the tool's own coordinates. `--box-space <width>x<height>` is the size of the tool's screen in those coordinates (`393x852`), or `pixels` when they are the screenshot's own. The recorder converts the box to the still's pixels, and leaves it out, saying why in its output, when no space was given or the tool's screen and the still are not the same shape. The step is kept without it.

**The record** is the web driver's ([The step file](#the-step-file)), with these differences: `subject` is in the still's own pixels; `text` is the whole screen's, cut at 20,000 characters, each sign-in value replaced by `[redacted:<VARIABLE>]`; and `atMs` counts from `start`. `steps.json` also holds `startedAt`; `noVideo`, the reason the pass has no video, as one of a fixed list of codes; and, while a recording runs, `recordings`.

Stdout is a JSON summary: the `step`'s number, its `still` or why it was `withheld`, why a `box` was left out, and `next: "after"` when `shoot` waits for the second reading.

| Exit | Meaning                                                                                                                                                                                                                                                                                              |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | The step was recorded, its still kept or withheld.                                                                                                                                                                                                                                                   |
| 1    | Refused (`problem`), and nothing recorded: a caption that holds a sign-in value (naming the variable, never the value), a variable not given, a file that is not a PNG, a flag out of shape. A refused `step` leaves the tool's screenshot where it was, for a retry: delete it if you do not retry. |
| 2    | Usage, or `simctl` or `adb` did not take the screenshot, or did not start the recording (`problem`): nothing recorded.                                                                                                                                                                               |

### The recorder's video

A `mobile` or `desktop` recording never holds a sign-in (Agent-kit's ADR 0083): a phone's keyboard can highlight each key and briefly show the last character.

- **`record`** comes after the sign-in and before the first `step`, once for each Session. It is given the screen's text and `--password-field`, as the other checks are, and refuses, recording nothing, a screen with a password field (an empty one too), one whose text is missing or could not be read, and one that shows a value marked secret or token-shaped text. An account's email does not stop it.
  - **On a phone,** it starts the platform's own recorder on the one device named, `xcrun simctl io <udid> recordVideo` or `adb -s <serial> shell screenrecord`, and answers once that has really begun: when `simctl` says `Recording started`, or when Android's recorder has written to its file, which it does from its first frame. That time is the Session's `startedAtMs`. The command it runs is not given the `QA_*` variables. A phone recording is stopped after 30 minutes if nothing stops it before.
  - **On `desktop`,** give no device: it checks the screen, and then the harness's tool starts its own recording, before the first step.
- **`stop`** ends the pass, on success and on failure alike. On a phone it takes `--out` alone: it stops every recording of the pass, brings an Android file here and removes it from the device, and names anything it could not remove in `leftOnDevice`. On `desktop`, give it each Session's `--video`, the `.mp4`, `.mov` or `.webm` file the tool saved, and `--started-at`, when the tool says that recording began, ISO 8601 with its zone and milliseconds. The file is **moved** in. When the tool saves no file or gives no start time, run `stop` with `--out` alone, and delete any recording yourself.
- **`no-video`** says why there is none, when only the run can know: `sign-in` (the scenario signs in part way through, or is about signing in), `capture-rules` (the Run brief's **Capture rules** add anything beyond the baseline) or `no-tool`.

**The video is dropped, its recording stopped and its file removed, when** a later `step`, `shoot` or `after` shows a password field, says its state is `unknown`, gives a text that is missing or is a reader's own message (read the screen again before you pass one on), or shows a value marked secret or token-shaped text; `record` comes after the first step, or a step after `stop`; a screenshot cannot be taken; the recording ended before `stop` (Android's stops by itself after three minutes); on `desktop`, `mp4.mjs` can only see that the file is shorter than the scenario, which a tool that saves no frame while the screen is still can also cause; it could not be saved; or, on `desktop`, it began before `record` checked the screen or after the first step. The steps go on without it. The command's output gives the reason in `noVideo`, and `mp4.mjs` gives it again. A refused `step` does not drop it: fix the call and run it again.

The recording is `video-<session>.mov` from iOS, `video-<session>.mp4` from Android, and keeps the tool's extension on `desktop`.

## The Storyboard

`storyboard.mjs` builds a scenario's **Storyboard**, `s<n>-storyboard.png`: one PNG that stands alone, linked first in its row's Evidence cell (SKILL.md step 6; its reasons are in DESIGN.md, "One file that stands alone"). It is made for every PASS or FAIL (of either kind) whose steps `web.mjs` or `recorder.mjs` recorded, when its `Capture:` is `screenshot` or `video`. It is built from saved files alone, the scenario file and the step files, so the same command builds it again at any time without running the scenario:

```bash
node "<skill>/storyboard.mjs" render <s<n>-storyboard.json> [--out <file.png>] [--playwright-dir <dir>]
```

Give it the same `QA_*` variables the drivers were given, as that one command's own: the privacy check looks for their values. Without `--out`, it writes `s<n>-storyboard.png` beside the scenario file.

**Playwright is the repository's own,** loaded as `web.mjs` loads it (from `run.playwright` or `--playwright-dir`, else the repository root), and never installed. Without Playwright and its Chromium, no Storyboard is made: the command exits 2 with a `reason` (`no Storyboard: no Playwright with Chromium in this repository; …`), the row keeps its plain stills, and its note carries that reason. Nothing fails.

### The scenario file

The runner writes `<working_dir>/qa-report-pr-<n>/s<n>-storyboard.json` once the scenario is graded. Paths are relative to it, and each step file is in `web.mjs`'s or the recorder's folder beside it: `s<n>-<surface>/steps.json`, or `s<n>-before-<surface>/steps.json`, with `<surface>` one of `web`, `mobile` and `desktop`.

```json
{
  "scenario": "S1",
  "title": "Saving a profile lists the new name once",
  "result": "PASS",
  "after": {
    "steps": "s1-web/steps.json",
    "expected": "The members list shows Ada once",
    "observed": "The members list showed Ada once",
    "judged": "expected"
  },
  "before": {
    "steps": "s1-before-web/steps.json",
    "state": "matched",
    "expected": "The members list shows Ada twice",
    "observed": "The members list showed Ada twice",
    "judged": "expected"
  },
  "commits": { "base": "<merge-base sha>", "head": "<head sha>" },
  "context": {
    "accounts": ["admin"],
    "sessions": [{ "session": "A", "account": "admin", "kind": "role" }]
  },
  "proves": { "session": "A", "index": 2 },
  "story": ["Ada, signed in as the admin, saves her new name."],
  "variables": ["QA_A_EMAIL", "QA_A_PASSWORD"]
}
```

| Key         | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scenario`  | The scenario's id, `S<n>`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `title`     | Its title, as the plan gives it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `result`    | `PASS`, `FAIL: regression` or `FAIL: pre-existing`. Any other result gets no Storyboard.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `after`     | The head run: its step file, **Expected result:**, what appeared, and how it was judged: `expected`, `not expected` or `not judged`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `before`    | A fix scenario's Before: its step file, its Before cell's state (`matched`, `did not match`, `showed the expected result`, `not observed` or `not run`), **Expected before:**, what appeared, or for `not observed` and `not run` why, and how it was judged; an optional short `note`. `null` for a feature scenario.                                                                                                                                                                                                                                                                                                                            |
| `commits`   | The merge-base and head shas; the band shows each in short form.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `context`   | The role or Scenario account ids signed in as, and each Session: its id (`A`, `B`; a single-session scenario's one Session is `A`), the account it signs in as, and its `kind`: `role`, `scenario account` or `nobody` (signed out). Ids only, never a sign-in value. The MP4 reads `kind` for each Session's recording window; a Session with none is played as a Scenario account's.                                                                                                                                                                                                                                                            |
| `proves`    | The After step that proves the result, by Session and index; the last After step when missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `story`     | The scenario's **Story:** sentences, copied word for word from the plan, one per Scene in order: the Storyboard heads each Scene's steps with its sentence, and the MP4 opens each Scene on a Title card saying it. Optional: `[]`, or no key, when the plan has none (a `format=3` or older plan, or a scenario file written before it), and then the Storyboard has no Scene headings and each Title card names its Scene and Session instead (`Scene 2 of 3, Session B`). The check refuses one that is not a list of sentences, or that has fewer sentences than After's steps make Scenes; more is a run that stopped before its last Scene. |
| `variables` | Required: the names of the `QA_*` variables the run used, `[]` for none. Each must be given to the command, so the privacy check knows every value the run knew.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### What it shows

- **The band**, across the top: the scenario's id and title; the result; for each side, its expected and observed text, marked ✓ (as expected), ✗ (not as expected) or – (not judged); the merge-base and head commits, short; and the run context, ids only.
- **Numbered steps** below, Before's still beside After's, paired by step index and Session. A step one side has and the other lacks keeps its row, the other side an empty frame saying so.
- **One column** when Before was not run or not observed, or when Before's expected text equals After's and both sides showed it. Each row then carries a short Before note: why Before was not run or not observed, that Before showed the same, or, for a feature scenario, that it runs After only.
- **Each still** is cropped around its step's subject, with padding, at the still's own proportions (16:9 for `web`) and at least 480 pixels of the still wide. An outline is drawn just outside the subject, never over it; for a subject at the still's edge, the crop reaches past the still by the outline's width, so all four sides show. A step with no subject, or a subject wholly off screen, shows the full frame, unoutlined. A recorded still can be any size, and Before's and After's may differ: each keeps its own proportions, in a frame at most 800 pixels tall, its padding and least width scaled from the 1280-pixel viewport's to its own. One taller than it is wide, such as a phone's, is shown whole. A frame with no still takes the shape of the scenario's others.
- **A withheld still** is a labelled empty frame (`Still withheld: <why>`) above its caption. `web.mjs` withholds a still whenever a sign-in value is on the screen and cannot be redacted from it (an animation running, an ink-overflow style, a frame it cannot read), so such a row shows the caption and the empty frame, and the band still carries the result. A still the driver redacted (its record's `masked` names variables) is drawn as taken, with a **Masked** label above its caption, naming no variable; an older record has no `masked` and shows no label.
- **The step that proves the result** is highlighted.
- **Scene headings:** with a `story`, each Scene's sentence is a heading row above that Scene's steps, in order, naming the Scene and its Session: the same words the MP4's Title cards say. Each step stays its own numbered row, so the actor's confirming step and the affected person's landing step each have one, and a withheld still keeps its row, caption and labelled frame under its Scene's heading. A Before step with no After step keeps its row after the others, under no heading.

It is HTML rendered to PNG in Chromium with JavaScript off and every request refused, in a fixed, neutral palette the skill carries: the repository configures nothing.

### The caption privacy check

Before any Storyboard is written, `privacyCheck(fields, knownSecrets)` reads everything it would show: the title, each Story sentence, each side's expected and observed text and note, every caption, every withheld label, and the run context. Before's captions are read even when one column leaves them out, since the same records can build a two-column Storyboard later. It looks for:

- every sign-in value the run knew, as `web.mjs` counts them: each variable `variables` names (the ones the run's sequences filled), and any `QA_*` variable given whose name says secret, email or username; any other, such as `QA_SHIPPING_CITY`, is not one. Each is looked for in any case and in its URL, JSON and HTML forms; a username (`USER`, `USERNAME` or `LOGIN` in its variable's name, and no secret or email word) as written, as a whole word;
- every value marked secret: a variable whose name says so (`PASSWORD`, `SECRET`, `TOKEN`, `API_KEY`, `OTP`, `PIN` and the like);
- token-shaped text: a JWT, a bearer or basic credential, a GitHub token, an API key.

On any match, no Storyboard is written (an earlier one at that path is removed), the command exits 1, and `refused` names each field and why, never the value: `{"field": "After step 2 (A): caption", "why": "holds a sign-in value (QA_A_EMAIL)"}`. That field's text is kept as `[withheld]` in the file it came from, the step file or the scenario file, so a later run builds the Storyboard without it. A value shorter than four characters is not looked for. A still's pixels are not read: `web.mjs`'s capture rules and the recorder's checks cover them.

Stdout is a JSON summary: `written`, and the `storyboard` path, its `columns` and `rows`; or `refused`, `problems` or `reason`.

| Exit | Meaning                                                                                                                                                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0    | The Storyboard was written.                                                                                                                                                                                                                            |
| 1    | Refused: the privacy check (`refused`; each refused field is now `[withheld]` in its file), or a problem in the scenario or step files, a variable in `variables` not given, or a result that is not PASS or FAIL (`problems`). No Storyboard written. |
| 2    | Usage, or no Playwright with Chromium in this repository, or Chromium did not render it (`reason`). Nothing written; the row keeps its plain stills.                                                                                                   |

## The MP4

`mp4.mjs` builds a scenario's annotated **MP4**, `s<n>.mp4`, next to its Storyboard: a video that stands alone, linked right after the Storyboard in its row's Evidence cell (SKILL.md step 6). It is made for every PASS or FAIL (of either kind) whose `Capture:` is `video` and whose recordings `web.mjs --video` or the recorder kept. It is built from saved files alone, the Storyboard's scenario file, the step files and the recordings, so the same command builds it again at any time without running the scenario:

```bash
node "<skill>/mp4.mjs" build <s<n>-storyboard.json> [--out <file.mp4>] [--playwright-dir <dir>]
```

Give it the same `QA_*` variables the drivers were given, as that one command's own: the privacy check looks for their values. Without `--out`, it writes `s<n>.mp4` beside the scenario file.

**ffmpeg and ffprobe are found on `PATH`,** and Playwright is the repository's own, loaded as `storyboard.mjs` loads it; nothing is installed, and Agent-kit takes no dependency on either. Without ffmpeg or ffprobe, without Playwright and its Chromium, or without After's recording of a Session shown, no MP4 is made: the command exits 2 with a `reason` (`no MP4: no ffmpeg with ffprobe on PATH; the row keeps its Storyboard`), the row keeps its Storyboard, and its note carries that reason. Nothing fails. On `mobile` and `desktop`, a pass whose video was dropped, on either side that ran, exits 2 the same way, naming the side and the reason ([The recorder's video](#the-recorders-video)): `no MP4: After: the recording ended before the scenario did; the row keeps its Storyboard`.

### What it reads

The scenario file is the Storyboard's ([above](#the-scenario-file)), with one more key on each side that plays:

| Key                                   | Meaning                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `after.startedAt`, `before.startedAt` | The time the runner started that side's `web.mjs` run, ISO 8601 with its zone (`2026-11-16T10:04:12.000+11:00`, or `Z`). A step's wall-clock time is this plus its `atMs`. Required for each side that plays, on `web`; on `mobile` and `desktop` the recorder's own `startedAt`, in its step file, is used when this is left out. |

From each step file it reads the steps, and `sessions`: for each Session, its `startedAtMs`, when its recording began, and `video`, its recording's name (`video-a.webm`, `video-b.webm`; the recorder's may end in `.mov` or `.mp4`) in the step file's folder. From the scenario file's `context.sessions` it reads each Session's `kind`, for its recording window; on `mobile` and `desktop` it is required, since the Title card says who is signed in.

### What it shows

- **Scenes and Cuts:** the steps play in order across Sessions, as After ran them. A **Cut**, a step whose Session is not the previous step's, starts a new **Scene**, and the full frame cuts to that Session. Each side shows the Scene's Session, its steps paired by index and Session, so Before and After Cut together. A single-session scenario is one Scene, with no Cuts. `proves` only sets the highlight: its step's caption is highlighted on each side, as on the Storyboard, and it never chooses which Session plays.
- **Title cards:** each Scene opens on its **Title card**, held for `TITLE_SECONDS`, 2 s: one centred bold sentence, that Scene's `story` sentence, full frame across both sides, under the band, the same on both. A single-session scenario opens on one card. A scenario file with no `story` still opens each Scene on a card, naming the Scene and its Session (`Scene 2 of 3, Session B`), so an older scenario file builds again. Like the band and captions, the card is HTML rendered to PNG by the Storyboard's renderer; ffmpeg draws no text.
- **Recording windows:** a Session whose `kind` is `role` (or `nobody`) has its first Scene play from the start of its recording, so its sign-in is on camera (ADR 0020). A Scenario account's Session, or one whose `kind` is not given, opens its first Scene on its first step's hold, and none of its sign-in plays. A later Scene plays from the previous step's wall-clock time, so the Session's idle time while another Session acted is not replayed. Nothing of a Session plays before its first Scene.
- **On `mobile` and `desktop`** no recording holds a sign-in, so every kind of Session opens its first Scene at its recording's start, or, when another Session acted first, at the previous step's time. That Scene's Title card adds `The person is already signed in: the sign-in is not recorded`, except for a `nobody` Session.
- **Before beside After** when Before ran and has a recording of at least one Session shown. A Scene whose Session Before has no recording of (none named in its step file, or the file gone) shows the Storyboard's empty frame on Before's side, `Before: no recording of Session B`, and that Scene's band carries the same note. After plays alone for a feature scenario, a Before not run or not observed, or a Before with no recording of any Session shown, and the band says why.
- **The pacing:** each side holds on each step's frame for `HOLD_SECONDS`, 2 s, and plays the stretch from one step to the next at `BETWEEN_SPEED`, 0.5 (half speed). Where one side's stretch is shorter, it waits on its step's frame until the other arrives, so both sides reach each step together. A Scene's first stretch is its window's: from its recording's start, or from the previous step's time. So the length is each Scene's Title card, the steps' holds, plus each stretch, the longer side's, at that speed; a stretch of no length, such as a Scenario account's opening, is left out. A step a side lacks takes it no time: it waits where it was, and its caption says so. A step's time in its recording is its `atMs` less its Session's `startedAtMs`.
- **The overlays:** the Storyboard's band across the top, and under each side the step's caption, with a timing line beneath it: the wall-clock time in the zone of `startedAt`, the time since the side started (`atMs`), and on After its difference from Before's same step (`10:04:14 UTC+11:00 · 2.5 s since After started · After -0.3 s`). Between two steps, the line says the side is playing at half speed, and from when to when. The wall clock is given in whole seconds: `startedAt` is the runner's note of when it started `web.mjs`, and `web.mjs` counts `atMs` from its own start a moment later, so the wall clock is as close as that start-up. The time since the side started and the difference from Before come from `atMs` alone, and are exact to the tenth of a second shown.

The band, captions and Title cards are HTML rendered to PNG by the Storyboard's renderer, in its palette, with JavaScript off and every request refused. ffmpeg only scales each recording to 960×540 (on `mobile` and `desktop`, fits it with its own proportions in that size, or in 540×960 when the screen is taller than wide), pads, stacks and joins them with those images; it draws no text. ffmpeg and ffprobe are looked for first: without them the command exits 2 with that reason before it reads anything else. The MP4 is H.264 (MPEG-4 Part 2 when the local ffmpeg has no `libx264`), 25 frames a second, with no audio. It is written beside its place and moved in only when complete.

**The raw recordings stay in `working_dir`,** in `s<n>-<surface>/` and `s<n>-before-<surface>/`, and are never the row's evidence: `report.mjs read` refuses a row that links one.

### Its privacy check

Before any MP4 is written, the [caption privacy check](#the-caption-privacy-check) reads everything the Storyboard shows, each Story sentence among it, and every text the MP4 adds: each Title card's sentence (`MP4 Title card, Scene 2`), each overlay's heading and timing line, and the band's note on Before, for the MP4 or for each Scene. On any match, no MP4 is written (an earlier one at that path is removed), the command exits 1, and `refused` names each field and why, never the value. A field the Storyboard shows is kept as `[withheld]` in the file it came from, as for the Storyboard: a refused Story sentence is refused as `story[1]` and as its card, kept as `[withheld]` in the scenario file, and its card then says `[withheld]`. A heading or timing line is built from ids, step numbers, times and `startedAt`, so a refusal there means one of those holds the value: fix `startedAt` in the scenario file, or the step file's record, by hand; nothing is rewritten for it.

Stdout is a JSON summary: `written`, and the `mp4` path, its `session` (the list of Sessions shown, `["A", "B"]`), `sides`, `steps`, planned length in `seconds` (every Title card included) and any `note` on Before; or `refused`, `problems` or `reason`.

| Exit | Meaning                                                                                                                                                                                                                             |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | The MP4 was written.                                                                                                                                                                                                                |
| 1    | Refused: the privacy check (`refused`), or a problem in the scenario or step files, a missing or zoneless `startedAt`, or a variable in `variables` not given (`problems`). No MP4 written.                                         |
| 2    | Usage, or no ffmpeg with ffprobe on `PATH`, no Playwright with Chromium, no After recording of a Session shown, a video the recorder dropped, or ffmpeg did not build it (`reason`). Nothing written; the row keeps its Storyboard. |

Its tests that build an MP4 skip without ffmpeg and ffprobe, and fail instead when `AGENT_KIT_REQUIRE_FFMPEG=1` says they must be there; the one that also renders in Chromium is forced by `AGENT_KIT_REQUIRE_CHROMIUM=1`.

## QA Artifacts and posting

The QA Report file in `working_dir` is always written, and is the whole result until the person says to post it. Posting needs `gh` access (on GitLab, `glab`) and the person's yes, after they have seen the results. It goes where the plan went, by `plan.publish` (`adapter.mjs delivery`, the rules `qa-plan` delivered with):

- **`working-copy`:** nothing is posted; the person hands on the file.
- **`pr-comment`:** one comment on the pull request, whose first line is exactly `<!-- qa-report -->`, written by the person posting. A re-run edits it; a second is never posted. A marker comment anyone else wrote is never edited: they could change it after the run.

  The comment is a short summary, not the report (ADR 0033), in this shape:

  ```md
  <!-- qa-report -->

  QA Report: result=passed; commit=<40-hex sha>; left-for-person=<holding n>; deferred=<other places n>

  ## QA Report

  Run by an agent on `<short sha>` (<target>, <surfaces>, <date>). Result: **QA passed**

  | Scenario | Result | Notes |
  | -------- | ------ | ----- |

  ### Failures and how each was resolved

  ### Left for a person

  - [<place>] <what a person must check> (checked under R<n>)
  ```

  The header is read strictly by `report.mjs`'s pure `parseHeader` and `parseSummary` (`report.mjs summary <comment>` on the command line): one of two fixed forms, `QA Report: result=passed|failed; commit=<sha>; left-for-person=<n>; deferred=<n>` or `QA Report: no manual QA needed; commit=<sha>`, with the full lowercase SHA and each `<n>` `0` or one to six digits with no leading zero, the same counts `factory/qa` reads, equal to the listed items per Place. A short SHA, an extra field, a count of seven digits or more, counts that differ from the items, or a top-level list item in any other form makes the comment unreadable. `<surfaces>` in the run line lists every Surface the run drove, in **Run:** line order (such as `` `web` `` or `` `api` and `web` ``). Each item is `- [<place>] <text>`, its Place one of the config's `report.places` (`local` holds a merge; `staging` and `production` are deferred; the Keys table gives the rules), or `- <text>` with Places turned off, all of them holding. A Review box a Ruling checked ends `(checked under R<n>)`. A scenario left for a person is also an item, in the first Place that holds.

  Only a few things leave the local report: a deviation that limits how far a result can be trusted goes, in a few words (`Limits trust:` in the row's note), into that scenario's Notes cell, `ran twice` goes there for a scenario retried once after a short `Retry-After` rate limit, and each uploaded file is linked there. Run facts, evidence paths, the **Run deviations:** line, the Execution record and side notes stay local. A row that did not pass keeps its first sentence in Notes, and a FAIL is listed under **Failures** as unresolved at that head. A scenario left for a person with `not run: the app's rate limit` is listed under **Left for a person** and counts in `left-for-person=`.

  When a scoped QA Delegation (`d<issue>-qa<k>`) runs scenarios that were previously `left for a person` on the same head, `node "<skill>/report.mjs" merge <base-report> --with <scoped-report> --delegation <id> [--scenarios <S1,S2>] [--plan <plan>]` merges the scoped report into the base report: only the listed `left for a person` rows are replaced (other rows stay untouched), the `- **Scoped runs:**` provenance line is added (and preserved in the posted summary), the headline and `left-for-person=` count are recomputed, and `report.mjs comment` edits the existing `<!-- qa-report -->` comment in place.

- **`tracker-issue`:** the plan's issue, found by the pull request's `<!-- qa-plan-link -->` comment. Each scenario's Sign-off box is ticked when it passed and cleared otherwise, and its Execution record becomes the report's, with links to the uploaded evidence.

Capture is the default and needs no question: every scenario that runs (any of the five results but _left for a person_) gets a screenshot at its expected result in `<working_dir>/qa-report-pr-<n>/`, by the file names in SKILL.md step 6, and a fix scenario's Before gets its own, named `s<n>-before…`, beside them. A row that ran with no file says why in its Evidence cell, as `none: <reason>`, and `report.mjs read` refuses one that does not; a row left for a person may say a bare `none`. Only upload asks.

**`run.evidence.upload`** decides whether any QA Artifact leaves `working_dir`:

- **`none`** (the default): none does.
- **`gh-release:<tag>`**: the files the person picks, one by one, go to the prerelease `<tag>`, created when missing, as `pr-<n>-<file>`, any character other than letters, digits, `.`, `_` and `-` made `-`. An existing release with that tag that is not a prerelease takes nothing. Only a file the report lists as evidence can be picked, and only media or plain text (`.log`, `.txt`, `.har`, `.json` and the like): an archive, a PDF or a trace can carry screenshots and sign-in values no check can see, so it stays local. Media (screenshots, recordings, audio) from a failed run, one with a FAIL of either kind (`FAIL: regression` or `FAIL: pre-existing`) or stopped on a blocking outcome, is never uploaded, Storyboards and MP4s included: describe the failure in the report, and keep the file local. From a passed run, only finished media goes: a row's Storyboard (`s<n>-storyboard.png`) and MP4 (`s<n>.mp4`), and the plain stills of a row that has no Storyboard. A Before still (`s<n>-before…`, a file or a file in `s<n>-before-web/`) is never uploaded alone; nor is any other still in a row with a Storyboard (the step stills it was built from, or a still beside them), since that row's Storyboard is its main evidence; nor is a raw recording (`video-<session>.webm`, anything the recorder kept, a GIF, or any video but the row's MP4). `report.mjs evidence` refuses each, naming the rule. Plain text, such as an `api` scenario's `s<n>-http.log`, goes as before, after its sign-in scan. On a public repository, or one whose visibility is not known, the person is warned first that anyone can download a release asset, so only files showing QA Account data on a test system may go.

**An MP4 that plays a sign-in** draws its own warning, given beside that one and never instead of it. The first Scene of every Session signed in as a role plays from its recording's start, so its sign-in is on camera (ADR 0020, _A QA video shows the sign-in_). For each MP4 it accepts, `report.mjs evidence` reads the scenario file beside it, `s<n>-storyboard.json`, and warns, in `warnings`, naming each role id whose Session's `kind` is `role`: `` `qa-report-pr-57/s1.mp4` plays the sign-in of roles `user` and `admin` on camera (ADR 0020): masking is best-effort, and any value the page itself shows, such as an email in a header, is visible; whether it goes is still your call ``. A Scenario account's Session, a signed-out one (`nobody`) and one with no `kind` open on their first step, so their ids are never named, and an MP4 with no role signed in draws no warning. Only ids are printed, never a sign-in value: a role Session whose `account` is not a plain id (letters, digits, `_` and `-`), or has none, is counted (`and of 1 more role whose id is not shown`) but its id is not printed. A scenario file it cannot read draws the warning too, naming no role. It never refuses an upload for this: whether the MP4 goes is the person's call. An MP4 of a `mobile` or `desktop` app holds no sign-in, so it draws this instead, whoever is signed in: `` `qa-report-pr-57/s1.mp4` is a recording of a `mobile` app: its sign-in is not on camera (ADR 0083), but any account detail the app itself shows, such as an email, is visible; whether it goes is still your call ``. A Storyboard, a still or a plain-text file draws no such warning.

`report.mjs` builds what is posted and checks what is uploaded, and refuses any text that looks like it carries a sign-in value: a posted body, or a picked text file such as a log or HAR. In the posted summary, each uploaded file is a link in its scenario's Notes cell (`Storyboard`, `MP4`, or the file's name), and a scenario with nothing uploaded gets none.

## Capture rules

A QA Plan's Run brief inlines the _Capture rules_ of every Hazard pack that matched the change (`qa-plan` copies them in). `manual-qa` obeys them while it captures evidence, without opening the packs: the plan alone is enough. They add to the baseline rules that bind every capture: never a password field with a value in it, a one-time code, or any sign-in value. A Run brief whose **Capture rules** are `None.` means those baseline rules only, not that nothing is captured.

For run-only readiness Places, pass `--answers <file>` to `adapter.mjs plan` and `report.mjs comment`, `summary`, and `evidence`. Pass the same file as `--readiness-answers <file>` to `adapter.mjs check --for run --plan`, separately from its run-needs `--answers` file. Each readiness file is validated and must be inside the merged `working_dir`. `evidence` also uses the merged `working_dir` and `run.evidence.upload` when locating and checking picks. Without it, the config supplies the Places.
