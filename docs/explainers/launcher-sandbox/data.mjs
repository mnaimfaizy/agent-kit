// Data for docs/explainers/launcher-sandbox.html. Facts from the brief, checked against main 3906ce3a.
const S = "cli/src/stage.mjs";
const DD = "cli/src/deep-scan/docker-driver.mjs";
const SR = "cli/src/deep-scan/sandbox-run.mjs";
const CR = "cli/src/deep-scan/credential.mjs";
const PF = "cli/src/deep-scan/preflight.mjs";
const RT = "cli/src/deep-scan/runtime.mjs";
const CO = "cli/src/model-proxy/core.mjs";
const WS = "cli/src/stage/workspace.mjs";
const IP = ".github/agent-runtime/implement-publish.mjs";
const RR = ".github/agent-review-response/review-response.mjs";
const WF = ".github/workflows/agent-implement-reusable.yml";
const A25 = "docs/adr/0025-a-stages-guards-are-reached-by-the-launchers-sandbox.md";
const A47 =
  "docs/adr/0047-setup-runs-in-a-container-of-its-own-and-the-agent-starts-in-a-fresh-one.md";

/** The cited files, by the names the refs use (anchors.mjs --relocate rewrites `${NAME}:a-b`). */
export const P = { S, DD, SR, CR, PF, RT, CO, WS, IP, RR, WF, A25, A47 };

const CK = "‹placeholder›-‹hex›";

export const DATA = {
  about: "The Launcher's sandbox: what a Stage's agent can reach. Source read at main 3906ce3a.",
  zones: [
    {
      id: "launcher",
      label: "Launcher",
      role: "host",
      kind: "host",
      rows: 8,
      refs: [`${S}:123-145`, `${S}:570`, `${S}:582`],
    },
    {
      id: "setup",
      label: "Setup container",
      role: "temporary",
      kind: "setup",
      rows: 3,
      refs: [`${S}:1025-1038`, `${A47}`],
    },
    {
      id: "sandbox",
      label: "Agent's container",
      role: "the boundary",
      kind: "sandbox",
      rows: 6,
      refs: [`${DD}:695-720`, `${S}:1144-1152`],
    },
    {
      id: "relay",
      label: "Relay",
      role: "",
      kind: "relay",
      rows: 2,
      refs: [`${DD}:7-17`, `${DD}:566`],
    },
    {
      id: "proxy",
      label: "Model proxy",
      role: "host",
      kind: "host",
      rows: 4,
      refs: [`${CO}:1-30`, `${SR}:263-292`],
    },
    {
      id: "model",
      label: "Model API",
      role: "outside",
      kind: "outside",
      rows: 1,
      refs: [`${CO}:1-10`],
    },
    {
      id: "publish",
      label: "Trusted publish job",
      role: "other job",
      kind: "outside",
      rows: 2,
      refs: [`${IP}:1-8`, `${WF}:1177-1179`],
    },
  ],
  edges: [
    {
      id: "launcher-setup",
      a: "launcher",
      b: "setup",
      kind: "exec",
      label: "docker exec + tar, never a mount",
    },
    {
      id: "launcher-sandbox",
      a: "launcher",
      b: "sandbox",
      kind: "exec",
      label: "docker exec + tar, never a mount",
    },
    {
      id: "setup-relay",
      a: "setup",
      b: "relay",
      kind: "net",
      label: "setup relay → host egress proxy → declared registries only",
    },
    {
      id: "sandbox-relay",
      a: "sandbox",
      b: "relay",
      kind: "net",
      label: "the only network edge out of the agent's container",
    },
    { id: "relay-proxy", a: "relay", b: "proxy", kind: "net", label: "host bridge, one port" },
    {
      id: "proxy-model",
      a: "proxy",
      b: "model",
      kind: "net",
      label: "the profile's upstream only",
    },
    {
      id: "launcher-publish",
      a: "launcher",
      b: "publish",
      kind: "artifact",
      label: "files handed over as job artifacts, read as data",
    },
  ],
  terminal: ["removed"],
  initial: {
    launcher: [
      { key: "key", label: "model key", value: "real, in memory" },
      { key: "gh", label: "GitHub token", value: "not checked" },
      { key: "env", label: "child env", value: "not scrubbed" },
      { key: "runtime", label: "runtime", value: "—" },
      { key: "copy", label: "workspace copy", value: "—" },
      { key: "probe", label: "host probe", value: "—" },
      { key: "caller", label: "caller key", value: "—" },
      { key: "out", label: "out files", value: "—" },
    ],
    setup: [
      { key: "status", label: "status", value: "setup_commands only" },
      { key: "workspace", label: "/workspace", value: "—" },
      { key: "egress", label: "egress", value: "—" },
    ],
    sandbox: [
      { key: "status", label: "status", value: "not started" },
      { key: "network", label: "network", value: "—" },
      { key: "workspace", label: "/workspace", value: "—" },
      { key: "in", label: "/agent-kit/in", value: "—" },
      { key: "env", label: "env key", value: "none" },
      { key: "out", label: "/agent-kit/out", value: "—" },
    ],
    relay: [
      { key: "status", label: "status", value: "down" },
      { key: "holds", label: "holds", value: "bytes only" },
    ],
    proxy: [
      { key: "status", label: "status", value: "down" },
      { key: "key", label: "real key", value: "—" },
      { key: "caller", label: "caller key", value: "—" },
      { key: "tokens", label: "tokens", value: "—" },
    ],
    model: [{ key: "requests", label: "requests", value: "none" }],
    publish: [
      { key: "bundle", label: "bundle", value: "—" },
      { key: "push", label: "push", value: "—" },
    ],
  },
  initialEdges: {
    "launcher-setup": "idle",
    "launcher-sandbox": "idle",
    "setup-relay": "off",
    "sandbox-relay": "off",
    "relay-proxy": "off",
    "proxy-model": "off",
    "launcher-publish": "idle",
  },
  chapters: [
    {
      id: "preflight",
      title: "Refused before anything starts",
      settles: "What stops a run before any container exists?",
      end: {
        "launcher.key": "real, in memory",
        "launcher.gh": "refused if set",
        "launcher.env": "model vars stripped",
        "launcher.runtime": "chosen on host",
        "sandbox.status": "not started",
      },
      endText: "No container exists; the real key is in the Launcher's memory only.",
      beats: [
        {
          id: "preflight-1",
          in: "launcher",
          outcome: "refused",
          caption: "Refuse if GH_TOKEN or GITHUB_TOKEN is set in the Launcher's environment.",
          delta: [{ zone: "launcher", key: "gh", value: "refused if set" }],
          refs: [`${S}:570`, `${S}:833-841`, `${PF}:89`, `${PF}:97-101`],
          detail: {
            shape:
              'GITHUB_TOKEN_VARS = ["GH_TOKEN", "GITHUB_TOKEN"]   // any letter case\n\nGH_TOKEN is set in stage\'s environment, and a GitHub token\nmust never reach the sandbox.\nRun it in a step whose environment holds no GitHub token.',
            note: "Names are matched in any letter case, as Windows does. The run stops here; nothing has started.",
          },
        },
        {
          id: "preflight-2",
          in: "launcher",
          caption:
            "Strip every harness's model credential variables from commands the Launcher runs.",
          delta: [{ zone: "launcher", key: "env", value: "model vars stripped" }],
          refs: [`${S}:582-586`, `${CR}:63-69`],
          detail: {
            shape:
              "const runner = withoutCredentials(hostRunner, [env, process.env], …)\n\nCREDENTIAL_VARS = every adapter's credentials.scrub, together",
            note: "Every command the Launcher runs (docker, git, the runtimes' CLIs) gets an environment without any harness's model credential.",
          },
        },
        {
          id: "preflight-3",
          in: "launcher",
          outcome: "refused",
          caption: "Pick a runtime from host checks; refuse plain Docker, no override.",
          delta: [{ zone: "launcher", key: "runtime", value: "chosen on host" }],
          refs: [`${S}:707-709`, `${RT}:143-240`, `${RT}:20-22`],
          detail: {
            shape:
              "selectRuntime({ runner, platform }), in this order:\n  1. Docker Sandboxes (sbx) 0.55.0 or later\n  2. Kata Containers     (Linux, a Docker runtime)\n  3. Firecracker         (Linux, a Docker runtime)\n  4. gVisor (runsc)      (Linux, a Docker runtime, release-20261102 or later)\n  2–4 on Docker Engine 28.0 or later\nanything else: refused. There is no override.",
            note: "The checks run on the host (the runtimes' own CLIs and Docker's runtime registry), never inside the sandbox, which the target could fake. In source the workspace copy (chapter 2, first beat) is built just before this choice; both happen on the host before any container exists.",
          },
        },
      ],
    },
    {
      id: "copy-in",
      title: "The checkout goes in, scrubbed",
      settles: "What of the repository does the agent's container receive?",
      end: {
        "sandbox.workspace": "commit files, scrubbed",
        "sandbox.env": "none",
        "sandbox.network": "isolated",
        "launcher.probe": "isolated ✓",
      },
      endText: "The container holds /workspace (scrubbed); no key, no token.",
      beats: [
        {
          id: "copy-in-1",
          in: "launcher",
          caption:
            "Build the copy from git objects; drop harness config; instruction files from trusted commit.",
          delta: [{ zone: "launcher", key: "copy", value: "tar built" }],
          refs: [`${WS}:1-8`, `${S}:690`],
          detail: {
            shape:
              "workspace/…  every file of the checked-out commit, blob by blob from git objects\n  − each adapter's executable harness config, at any depth\n  − instruction files, unless from the trusted commit\n  − submodules\n  + untracked files only when asked for",
            note: "Read from git's objects, so no .gitattributes in the tree can leave a file out or rewrite it. Capped at 1 GiB; untracked additions at 256 MiB.",
          },
        },
        {
          id: "copy-in-2",
          in: "sandbox",
          caption:
            "Start the container on an --internal, isolated-gateway network, no-new-privileges, under memory, process and CPU caps with most capabilities dropped.",
          delta: [
            { zone: "sandbox", key: "status", value: "running, idle" },
            { zone: "sandbox", key: "network", value: "isolated" },
          ],
          refs: [`${DD}:246-250`, `${DD}:695-720`, `${DD}:839-851`],
          detail: {
            shape:
              "docker network create --internal \\\n  --opt com.docker.network.bridge.gateway_mode_ipv4=isolated \\\n  --opt com.docker.network.bridge.gateway_mode_ipv6=isolated \\\n  --subnet <per-run> …\n\ndocker run --detach --init --name agent-kit-deep-<id> \\\n  --label agent-kit.deep-scan=<id> --runtime <chosen> \\\n  --network <isolated> --security-opt no-new-privileges \\\n  --memory <host memory - 2 GiB> --memory-swap <same> --pids-limit 4096 \\\n  --cpus <host CPUs - 1> --cap-drop ALL --cap-add <8 kept> \\\n  --workdir /workspace --entrypoint tail <image> -f /dev/null",
            note: "No --env and no -v: the environment goes in per docker exec, files go in by tar. The network is attached at docker run and never connected or disconnected after: a running gVisor sandbox would not see the change. This is the Docker-runtime driver; Docker Sandboxes (sbx) has its own.",
          },
        },
        {
          id: "copy-in-3",
          in: "launcher",
          caption: "Probe from the host: network isolated, container on it alone.",
          delta: [{ zone: "launcher", key: "probe", value: "isolated ✓" }],
          refs: [`${DD}:19-24`, `${DD}:429-450`],
          detail: {
            shape:
              "docker network inspect   → isolated, no gateway address\nprobe (Launcher-owned, the sandbox's own runtime)\n                         → reaches the setup relay if there is one, nothing else\ndocker inspect           → the container is alone on the network\nany failure: FAILED  the setup network is not isolated",
            note: "In source the probe runs before the container starts and the 'alone' check right after it (cli/src/deep-scan/docker-driver.mjs:429-450). Any failure ends the run before the agent step.",
          },
        },
        {
          id: "copy-in-4",
          from: "launcher",
          to: "sandbox",
          msg: "workspace.tar",
          caption: "Copy the workspace tar in through docker exec, never a mount.",
          delta: [{ zone: "sandbox", key: "workspace", value: "commit files, scrubbed" }],
          refs: [`${S}:1015`, `${DD}:460-470`],
          detail: {
            shape:
              "docker exec -i --user 0:0 agent-kit-deep-<id> tar -x -f - -C /\n  stdin: the workspace tar (under workspace/)",
            note: "Never docker cp: under gVisor what it writes into a running container is hidden from the sandbox. Never a bind mount: the agent could change the runner's checkout, including the .git/config later trusted steps read.",
          },
        },
      ],
    },
    {
      id: "setup",
      title: "Setup runs in a container that is then thrown away",
      optional:
        "Only when setup_commands is set (implement, Review response). Without it the run uses one container and goes from chapter 2 straight to the cut.",
      optionalRefs: [`${S}:1020-1023`],
      settles: "Can setup code (and dependency install scripts) reach the agent?",
      end: {
        "setup.status": "removed",
        "sandbox.status": "fresh, same image",
        "sandbox.workspace": "restored + deps",
        "sandbox.network": "cut",
      },
      endText:
        "Setup is gone; the agent's container has the workspace, dependency folders and declared paths only; the network is cut.",
      beats: [
        {
          id: "setup-1",
          in: "setup",
          caption: "Run setup_commands; egress only to setup_registries.",
          delta: [
            { zone: "setup", key: "status", value: "running" },
            { zone: "setup", key: "workspace", value: "commit files + deps" },
            { zone: "setup", key: "egress", value: "registries only" },
            { zone: "sandbox", key: "status", value: "became setup's" },
            { zone: "sandbox", key: "network", value: "—" },
            { zone: "sandbox", key: "workspace", value: "—" },
            { zone: "relay", key: "status", value: "setup: up" },
            { edge: "setup-relay", value: "open" },
          ],
          refs: [`${S}:1025-1033`, `${DD}:26-28`, `${DD}:508-514`],
          detail: {
            shape:
              "setup_commands, env: the egress proxy's variables + CI=true\negress: setup relay → host-side egress proxy → setup_registries only\nno registries: nothing on the network to reach",
            note: "With setup_commands, the container started in chapter 2 is this setup container: setup runs in it, and the agent gets a fresh one (cli/src/stage.mjs:1025-1040). The setup relay is opened with the network, before that container starts (cli/src/deep-scan/docker-driver.mjs:435).",
          },
        },
        {
          id: "setup-2",
          from: "setup",
          to: "launcher",
          msg: "setup.tar",
          caption: "Carry out the workspace and setup_paths as one archive; check it on the host.",
          delta: [{ zone: "launcher", key: "copy", value: "archive checked" }],
          refs: [`${S}:1034`, `${A47}`],
          detail: {
            shape:
              "tar, as root, in the setup container, read from docker exec's output\nchecked on the host before any of it goes in:\n  • every entry under workspace/ or one declared path; none under workspace/.git\n  • none under a symbolic link the archive made\n  • a hard link names an earlier file of the archive\n  • only files, folders, symbolic and hard links (a device or FIFO fails the run)\n  • setuid, setgid and sticky bits cleared\n  • the whole archive at most 2 GiB",
            note: "The archive is setup's output, so it is untrusted. Anything else fails the run before the agent starts.",
          },
        },
        {
          id: "setup-3",
          in: "launcher",
          caption: "Cut the network and check the cut from the host.",
          delta: [
            { zone: "setup", key: "egress", value: "cut" },
            { zone: "relay", key: "status", value: "setup: gone" },
            { zone: "launcher", key: "probe", value: "cut ✓" },
            { edge: "setup-relay", value: "cut" },
          ],
          refs: [`${S}:1022`, `${SR}:236-243`],
          detail: {
            shape:
              "cutEgress(): stop the egress proxy; docker rm --force <name>-relay-setup\negressLeft(): the probe reaches neither the removed setup relay\n             nor the host network's gateway\nelse: FAILED  the network is not cut",
            note: "Nothing is disconnected (gVisor would not see it): the probe proves nothing on the network is left to reach.",
          },
        },
        {
          id: "setup-4",
          in: "setup",
          caption: "Remove the setup container with every process setup left.",
          delta: [{ zone: "setup", key: "status", value: "removed" }],
          refs: [`${S}:1036-1039`, `${DD}:501-505`],
          detail: {
            shape: "docker rm --force agent-kit-deep-<id>",
            note: "A file setup wrote anywhere else, a system-wide install, a change to the harness's files and an environment variable all stay in the setup container and go with it.",
          },
        },
        {
          id: "setup-5",
          from: "launcher",
          to: "sandbox",
          msg: "carried.tar",
          caption: "Fresh container from the same image takes the carried files.",
          delta: [
            { zone: "sandbox", key: "status", value: "fresh, same image" },
            { zone: "sandbox", key: "network", value: "cut" },
            { zone: "sandbox", key: "workspace", value: "carried files" },
          ],
          refs: [`${S}:1040`],
          detail: {
            shape:
              "docker run … (same image, same network, same name)\ndocker exec -i --user 0:0 … tar -x -f - -C /   stdin: the checked archive",
            note: "The checked archive is unpacked with the agent container's own tar, from the image.",
          },
        },
        {
          id: "setup-6",
          in: "sandbox",
          caption: "Restore the checkout from the trusted commit; remake .git/.",
          delta: [{ zone: "sandbox", key: "workspace", value: "restored + deps" }],
          refs: [`${S}:1041-1045`],
          detail: {
            shape:
              "restoreCheckout: remove each harness's checkout-config paths and instruction files,\n  and symbolic links setup left where the checkout has a file or folder;\n  copy the commit's files over; make .git/ again from the trusted commit",
            note: "Dependency folders setup left in the workspace (node_modules/, .venv/) stay. Setup's .git/ never crosses.",
          },
        },
      ],
    },
    {
      id: "cut",
      title: "The cut, then one opening",
      settles: "What network does the agent have?",
      end: {
        "sandbox.network": "model relay only",
        "relay.status": "model: up",
        "proxy.key": "real, memory only",
        "launcher.probe": "relay only ✓",
      },
      endText:
        "The single edge out of the agent's container is to the relay; the real key lives in the proxy only.",
      beats: [
        {
          id: "cut-1",
          in: "launcher",
          caption: "Without setup, cut egress here; a probe proves nothing is reachable.",
          delta: [
            { zone: "sandbox", key: "network", value: "cut" },
            { zone: "launcher", key: "probe", value: "cut ✓" },
          ],
          refs: [`${SR}:236-243`, `${DD}:526-560`, `${S}:1020-1023`],
          detail: {
            shape:
              "cutNetwork(driver):\n  driver.cutEgress()\n  driver.egressLeft() → null, else FAILED  the network is not cut\n'Network: cut (checked from the host); the agent step has no network.'",
            note: "Without setup_commands, this is the cut (cli/src/stage.mjs:1022). With them it already happened in chapter 3, before the setup container was removed (cli/src/stage.mjs:1022).",
          },
        },
        {
          id: "cut-2",
          in: "launcher",
          caption: "Make a per-run caller key: placeholder plus random hex.",
          delta: [{ zone: "launcher", key: "caller", value: CK }],
          refs: [`${CR}:54-56`, `${SR}:273`],
          detail: {
            shape:
              'callerKeyFor(kind, harness, model)\n  = `${placeholder}-${randomBytes(24).toString("hex")}`\n  → ‹placeholder›-‹48 hex chars›',
            note: "Made once per run. It is worth nothing outside this run's proxy. The sandboxed harness receives it with its environment when the agent starts (chapter 5).",
          },
        },
        {
          id: "cut-3",
          from: "proxy",
          to: "relay",
          msg: "start relay",
          caption: "Start the host-side model proxy and its relay on the isolated network.",
          delta: [
            { zone: "proxy", key: "status", value: "up, on the host" },
            { zone: "proxy", key: "key", value: "real, memory only" },
            { zone: "proxy", key: "caller", value: CK },
            { zone: "proxy", key: "tokens", value: "0 of the cap" },
            { zone: "launcher", key: "key", value: "given to the proxy" },
            { zone: "relay", key: "status", value: "model: up" },
            { edge: "relay-proxy", value: "open" },
            { edge: "proxy-model", value: "open" },
            { edge: "sandbox-relay", value: "open" },
          ],
          refs: [`${DD}:566-585`, `${SR}:275-286`],
          detail: {
            shape:
              'startModelProxy({ profile, credential, bind, callerKey, maxTokens, onCap })   // on the host\nstartRelay("model", proxy.port)   // on the isolated network and a host bridge',
            note: "The real credential lives only in the proxy's memory: never an argument, an environment variable or a file of any command the Launcher runs.",
          },
        },
        {
          id: "cut-4",
          in: "launcher",
          caption: "Probe again: only the model relay's port is reachable, else fail.",
          delta: [
            { zone: "sandbox", key: "network", value: "model relay only" },
            { zone: "launcher", key: "probe", value: "relay only ✓" },
          ],
          refs: [`${SR}:289-292`],
          detail: {
            shape:
              "docker network inspect → still isolated\nprobe → the model relay: reachable\n        the removed setup relay, the host gateway: unreachable\nelse: FAILED  more than the model route is open",
            note: "Isolation: checked from the host before the agent step; the sandbox reaches only the model relay's port.",
          },
        },
      ],
    },
    {
      id: "agent",
      title: "The agent runs",
      settles: "How does the agent reach a model without holding the key?",
      end: {
        "sandbox.env": CK,
        "sandbox.out": "agent writes result",
        "proxy.key": "real, memory only",
        "model.requests": "from the proxy only",
      },
      endText: "The agent has written its result under /agent-kit/out/; nothing reached GitHub.",
      beats: [
        {
          id: "agent-1",
          from: "launcher",
          to: "sandbox",
          msg: "brief.md + inputs",
          caption: "Copy in the brief and inputs under /agent-kit/in.",
          delta: [{ zone: "sandbox", key: "in", value: "brief + inputs" }],
          refs: [`${S}:1144-1152`],
          detail: {
            shape:
              "tar → /agent-kit/in/brief.md\n      /agent-kit/in/prompt.md\n      /agent-kit/in/<input>…   (a Stage that takes --input)\ndocker exec -i --user 0:0 … tar -x -f - -C /",
            note: "The brief is the one the trusted step built.",
          },
        },
        {
          id: "agent-2",
          in: "sandbox",
          caption:
            "Start the harness with an allowlisted environment: placeholder key, proxy address.",
          delta: [
            { zone: "sandbox", key: "status", value: "agent running" },
            { zone: "sandbox", key: "env", value: CK },
            { zone: "sandbox", key: "out", value: "agent writes result" },
          ],
          refs: [`${S}:1195-1198`, `${DD}:260-272`, `${A25}`],
          same: CK,
          detail: {
            shape:
              "docker exec --env NAME=value … agent-kit-deep-<id> sh -c <agent script>\nenv: the caller key, the proxy URL, what the adapter names\nnothing inherited from the runner",
            note: "Built from a fixed allowlist (ADR 0025, Environment), so the job token and the OIDC request variables never enter. The value shown is the caller key the Launcher made in chapter 4.",
          },
        },
        {
          id: "agent-3",
          from: "sandbox",
          to: "relay",
          msg: "POST · caller key",
          caption: "Model request carrying the caller key.",
          delta: [],
          same: CK,
          refs: [`${DD}:30-31`],
          detail: {
            shape:
              "POST <a path the profile lists>  → the model relay's address:port\n<auth header>: ‹placeholder›-‹hex›",
            note: "The relay's port is the only address on the network the container can reach.",
          },
        },
        {
          id: "agent-4",
          from: "relay",
          to: "proxy",
          msg: "same bytes",
          caption: "Relay forwards bytes only; it holds no credential.",
          delta: [],
          refs: [`${DD}:11-15`],
          detail: {
            shape: "relay: one TCP port, isolated network → the proxy on the host bridge's gateway",
            note: "The model credential stays in the host-side proxy.",
          },
        },
        {
          id: "agent-5",
          in: "proxy",
          outcome: "ok",
          same: CK,
          caption: "Check caller key, method, path, body filter; swap in the real key.",
          delta: [{ zone: "proxy", key: "tokens", value: "usage counted" }],
          refs: [`${CO}:1-30`, `${CO}:643`],
          detail: {
            shape:
              "judged on every request, in order:\n  1. a method and path the profile lists, a path that decodes plainly, the allowed query\n  2. carries the run's caller key (compared in constant time)\n  3. a JSON object the profile's filter passes, within its size bound\n  4. at most MAX_IN_FLIGHT (4) in flight, each reserving the tokens it may spend\nthen: drop every header that could carry the placeholder;\n      insert the real credential in the one header the profile writes",
            note: "Anything in the sandbox can reach the proxy, so every request is judged.",
          },
        },
        {
          id: "agent-6",
          from: "proxy",
          to: "model",
          msg: "POST · real key",
          outcome: "ok",
          caption: "Forward to the profile's upstream alone.",
          delta: [{ zone: "model", key: "requests", value: "from the proxy only" }],
          refs: [`${CO}:1-10`],
          detail: {
            shape: "→ the profile's upstream\n<the profile's header>: ‹real credential›",
            note: "The proxy knows no model API itself: everything about one comes from its provider profile.",
          },
        },
        {
          id: "agent-7",
          in: "proxy",
          outcome: "refused",
          caption: "At the token cap, refuse further requests and stop the agent step.",
          delta: [],
          refs: [`${CO}:11-15`, `${SR}:284`],
          detail: {
            shape:
              "each answer's reported usage is counted\nat the cap: every further request refused;\n  onCap → clocks.stop(TOKENS, \"the run's <n>-token cap\")",
            note: "Enforced from outside the sandbox, like the wall clocks.",
          },
        },
      ],
    },
    {
      id: "copy-out",
      title: "Data comes out; nothing is posted",
      settles: "What leaves the container, and in what form?",
      end: {
        "sandbox.status": "removed",
        "relay.status": "removed",
        "proxy.status": "closed",
        "launcher.out": "files on the host",
      },
      endText: "No container; the result (and bundle) are files on the host.",
      beats: [
        {
          id: "copy-out-1",
          in: "launcher",
          caption: "Close the proxy first: no route open while anything comes out.",
          delta: [
            { zone: "proxy", key: "status", value: "closed" },
            { zone: "relay", key: "status", value: "proxy closed" },
            { edge: "relay-proxy", value: "off" },
            { edge: "proxy-model", value: "off" },
          ],
          refs: [`${S}:1226-1227`],
          detail: {
            shape:
              "// The Stage is over: no route out is left open while anything comes out.\nawait driver.close();   // closes the model proxy",
            note: "The relay container itself is removed with everything else at teardown (last beat of this chapter); with the proxy closed it has nothing to forward to.",
          },
        },
        {
          id: "copy-out-2",
          from: "sandbox",
          to: "launcher",
          msg: "result file",
          caption: "Copy out the one result file, capped per Stage.",
          delta: [{ zone: "launcher", key: "out", value: "result" }],
          refs: [`${S}:1312-1316`, `${DD}:594-600`],
          detail: {
            shape:
              "docker exec --user 0:0 … sh -c <copy-out script>\n  in the sandbox: a regular file, not a link, at most the Stage's cap\n  on the host: exactly one regular file, at most the cap",
            note: "The cap is each Stage's MAX_RESULT_BYTES. The transcript and error output come out the same way to private files that are never read.",
          },
        },
        {
          id: "copy-out-3",
          from: "sandbox",
          to: "launcher",
          msg: "branch.bundle",
          caption: "Writing Stages: copy out a git bundle of the agent's commits.",
          delta: [{ zone: "launcher", key: "out", value: "result + bundle" }],
          refs: [`${S}:1337-1339`, `${S}:1493-1515`],
          detail: {
            shape:
              "git bundle of the agent's commits, made in the sandbox,\ncopied out the same way, at most the Stage's bundle cap",
            note: "It is data: the trusted step that pushes it validates those commits.",
          },
        },
        {
          id: "copy-out-4",
          in: "launcher",
          caption: "Write result and bundle to files; nothing filed, posted or pushed.",
          delta: [{ zone: "launcher", key: "out", value: "files on the host" }],
          refs: [`${S}:1352-1362`],
          detail: {
            shape:
              "Stage result: <file>. Nothing was filed or posted.\nGit bundle: <file>. Nothing was pushed.",
            note: "A stopped writing Stage yields nothing: nothing is taken from it (cli/src/stage.mjs:1325-1329).",
          },
        },
        {
          id: "copy-out-5",
          in: "launcher",
          caption: "Tear down every container, relay and network, on every exit path.",
          delta: [
            { zone: "sandbox", key: "status", value: "removed" },
            { zone: "relay", key: "status", value: "removed" },
            { edge: "sandbox-relay", value: "off" },
          ],
          refs: [`${SR}:163-172`, `${SR}:302-322`],
          detail: {
            shape:
              "the sandbox first, then the relays and probes, then the rest, newest first\nevery Docker resource: label agent-kit.deep-scan\nevery sandbox name: agent-kit-deep-…",
            note: "Teardown runs whatever happened before; anything it could not remove is named for removal by hand.",
          },
        },
      ],
    },
    {
      id: "publish",
      title: "A trusted job checks and pushes",
      optional:
        "Writing Stages only (implement, Review response). Shown with the implement workflow's publish job.",
      settles: "How do the agent's commits reach GitHub with no agent holding a token?",
      end: { "publish.bundle": "checked", "publish.push": "pushed, or nothing" },
      endText: "The branch is pushed by trusted code, or nothing is pushed.",
      beats: [
        {
          id: "publish-1",
          from: "launcher",
          to: "publish",
          msg: "artifacts",
          caption: "Result and bundle handed to a job where no agent ran.",
          delta: [{ zone: "publish", key: "bundle", value: "received as data" }],
          refs: [`${WF}:1177-1179`],
          detail: {
            shape:
              "upload-artifact: implement.json, branch.bundle\npublish job (needs: launch) downloads them",
            note: "The trusted commit's script reads both as data; none of their text reaches a shell or the log.",
          },
        },
        {
          id: "publish-2",
          in: "publish",
          caption:
            "Validate bundle: objects only, ≤20 straight commits, no workflow, symlink, protected path.",
          delta: [{ zone: "publish", key: "bundle", value: "checked" }],
          refs: [`${IP}:1067-1106`, `${RR}:857-972`],
          detail: {
            shape:
              "receiveRound (ADR 0005's rules):\n  • fetched as objects only, fsck'd, never checked out\n  • a straight line of at most 20 ordinary commits on the base\n  • no symlink or submodule\n  • no protected or workflow path: the implementer's publish job lifts this\n    only in a granted supervised or custom scope mode, never for secrets, .git\n    or what runs on checkout\n  • no path unsafe to check out\n  • no commit message with a closing keyword before an issue reference, or a Co-authored-by or Signed-off-by trailer\n  • author and committer are the Stage's fixed identity",
            note: "The bundle is at most 100 MiB.",
          },
        },
        {
          id: "publish-3",
          in: "publish",
          outcome: "ok",
          caption: "Push only if every check passes; else nothing is pushed.",
          delta: [{ zone: "publish", key: "push", value: "pushed, or nothing" }],
          refs: [`${IP}:1067-1106`, `${WF}:1309-1359`],
          detail: {
            shape:
              "node .github/agent-runtime/implement-publish.mjs push \\\n  --bundle branch.bundle --result implement.json \\\n  --base-sha <base> --branch <branch> --base-branch <base branch>",
            note: "It pushes with the job token, or the Consumer's App token: in a job where no agent ran.",
          },
        },
      ],
    },
  ],
  checkpoints: [
    {
      id: "cp-curl",
      before: "agent-3",
      question: "Prompt-injected, the agent runs curl api.github.com from its shell. What happens?",
      choices: [
        "It succeeds but has no token",
        "The connection fails: the container has no route out",
        "The relay forwards it to the proxy, which forwards it",
      ],
      correct: 1,
      why: "After the cut, the only reachable address on the network is the model relay's port, and the proxy forwards only methods and paths its profile lists to the model API.",
    },
    {
      id: "cp-npm",
      before: "setup-4",
      question: "Setup ran npm install -g some-tool. Does the agent have some-tool?",
      choices: [
        "Yes, same image",
        "No: only the workspace and declared setup_paths cross",
        "Only if it is in setup_registries",
      ],
      correct: 1,
      why: "The setup container is removed, and a fresh container from the image takes only the workspace, .git/ from the trusted commit and setup_paths (ADR 0047).",
    },
  ],
  halts: [],
  inspect: {
    "launcher:key": {
      title: "The real model key",
      shape:
        "read by the Launcher from its credential source\nnever an argument, env var or file of any command the Launcher runs\nfrom chapter 4: held by the model proxy, in memory only",
      refs: [`${S}:582-586`, `${CO}:1-10`],
    },
    "launcher:gh": {
      title: "GitHub token check",
      shape:
        "GH_TOKEN, GITHUB_TOKEN (any letter case) set to a value → refused before anything starts",
      refs: [`${PF}:89`, `${PF}:97-101`, `${S}:570`],
    },
    "launcher:env": {
      title: "The Launcher's child environment",
      shape:
        "CREDENTIAL_VARS: every harness's model credential variables,\nremoved from every command the Launcher runs",
      refs: [`${CR}:63-69`, `${S}:582-586`],
    },
    "launcher:runtime": {
      title: "Sandbox runtime",
      shape:
        "sbx ≥ 0.55.0, then Kata, then Firecracker, then gVisor (release-20261102 or later)\n(the last three on Linux, Docker Engine ≥ 28.0)\nrefused: everything else; no override",
      refs: [`${RT}:143-240`, `${RT}:32`, `${RT}:131`],
    },
    "launcher:copy": {
      title: "Workspace copy",
      shape:
        "a tar under workspace/, built from git objects blob by blob\n− each adapter's checkoutConfig paths, at any depth\n− instruction files not from the trusted commit\n− submodules\n+ untracked files only when asked for\n≤ 1 GiB; untracked ≤ 256 MiB\n\nWith setup: the archive carried out of the setup container,\nchecked on the host (ADR 0047), ≤ 2 GiB",
      refs: [`${WS}:1-8`, `${WS}:15-18`, `${S}:1034`],
    },
    "launcher:probe": {
      title: "Host probes",
      shape:
        "before the target starts: the setup relay (if any), nothing else\nafter the cut:            nothing\nbefore the agent step:    the model relay only\nthe host gateway: unreachable every time\nany failure ends the run before the agent step",
      refs: [`${DD}:19-24`, `${DD}:534-560`],
    },
    "launcher:caller": {
      title: "Caller key",
      shape:
        "‹placeholder›-‹48 hex chars›  (24 random bytes)\nmade once per run; worth nothing outside this run's proxy",
      refs: [`${CR}:54-56`, `${SR}:273`],
    },
    "launcher:out": {
      title: "What comes out",
      shape:
        "one result file (capped per Stage)\nwriting Stages: one git bundle\ntranscript and error output: private files, never read\nnothing filed, posted or pushed",
      refs: [`${S}:1312-1316`, `${S}:1337-1339`, `${S}:1352-1362`],
    },
    "setup:status": {
      title: "Setup container",
      shape:
        "only when setup_commands is set (implement, Review response)\nthe first container of the run; removed after the cut,\nwith every process setup left",
      refs: [`${S}:1020-1039`, `${A47}`],
    },
    "setup:workspace": {
      title: "Setup's workspace",
      shape:
        "the workspace copy plus what setup leaves in it\n(node_modules/, .venv/ and the like)\ncrosses without .git/, as an archive the host checks",
      refs: [`${S}:1034`, `${A47}`],
    },
    "setup:egress": {
      title: "Setup egress",
      shape:
        "setup relay → host-side egress proxy → setup_registries only\nno registries: nothing reachable\nthe cut stops the proxy and removes the setup relay",
      refs: [`${DD}:26-28`, `${DD}:508-514`, `${DD}:526-531`],
    },
    "sandbox:status": {
      title: "The agent's container (docker run)",
      shape:
        "docker run --detach --init --name agent-kit-deep-<id>\n  --label agent-kit.deep-scan=<id> --runtime <chosen>\n  --network <isolated> --security-opt no-new-privileges\n  --memory <host memory - 2 GiB> --memory-swap <same> --pids-limit 4096\n  --cpus <host CPUs - 1> --cap-drop ALL --cap-add <8 kept>\n  --workdir /workspace --entrypoint tail <image> -f /dev/null\nno --env, no -v",
      refs: [`${DD}:695-720`],
    },
    "sandbox:network": {
      title: "Isolated network",
      shape:
        "docker network create --internal\n  --opt com.docker.network.bridge.gateway_mode_ipv4=isolated\n  --opt com.docker.network.bridge.gateway_mode_ipv6=isolated\nattached at docker run; never connected or disconnected after\nreachable: setup relay (setup only) → nothing → the model relay only",
      refs: [`${DD}:246-250`, `${DD}:851`, `${DD}:534-560`],
    },
    "sandbox:workspace": {
      title: "/workspace",
      shape:
        "the scrubbed copy of the trusted commit\nwith setup: the carried workspace, its checkout restored,\n.git/ made again from the trusted commit",
      refs: [`${WS}:1-8`, `${S}:1041-1045`],
    },
    "sandbox:in": {
      title: "/agent-kit/in",
      shape: "brief.md, prompt.md, and a Stage's --input files",
      refs: [`${S}:1144-1152`],
    },
    "sandbox:env": {
      title: "The agent's environment",
      shape:
        "per docker exec, from an allowlist:\nthe caller key ‹placeholder›-‹hex›, the proxy URL, what the adapter names\nno GitHub token, no real model key, nothing from the runner",
      refs: [`${S}:1195-1198`, `${DD}:260-272`, `${A25}`],
    },
    "sandbox:out": {
      title: "/agent-kit/out",
      shape:
        "the Stage's result file (for example /agent-kit/out/implement.json)\ncopied out as data after the proxy closes",
      refs: [`${S}:1312-1316`],
    },
    "relay:status": {
      title: "Relay",
      shape:
        "a container on the isolated network and an ordinary bridge network\nforwards one TCP port to the proxy on that bridge's gateway\n\nsetup: the setup relay, to the host-side egress proxy; removed at the cut\nmodel: the model relay, to the model proxy; removed at teardown",
      refs: [`${DD}:7-17`, `${DD}:26-28`, `${DD}:526-531`, `${DD}:566-585`],
    },
    "relay:holds": {
      title: "What the relay holds",
      shape: "bytes only: the model credential stays in the host-side proxy",
      refs: [`${DD}:11-15`],
    },
    "proxy:status": {
      title: "Model proxy",
      shape:
        "a key-injecting reverse proxy in the Launcher, on the host,\noutside the sandbox; closed before anything is copied out",
      refs: [`${CO}:1-10`, `${S}:1226-1227`],
    },
    "proxy:key": {
      title: "The real credential",
      shape: "in this process's memory only\ninserted in the one header the profile writes",
      refs: [`${CO}:1-10`],
    },
    "proxy:caller": {
      title: "The caller key it expects",
      shape:
        "‹placeholder›-‹hex›, compared in constant time\na process in the sandbox that never read it cannot spend the real key",
      refs: [`${CO}:20-23`, `${CO}:643`],
    },
    "proxy:tokens": {
      title: "Token count and cap",
      shape:
        "counts each answer's reported usage\nat the cap: refuses every further request and stops the agent step\nat most MAX_IN_FLIGHT (4) requests in flight",
      refs: [`${CO}:11-15`, `${CO}:39`, `${SR}:284`],
    },
    "model:requests": {
      title: "Model API",
      shape: "reached only through the proxy, at the profile's upstream",
      refs: [`${CO}:1-10`],
    },
    "publish:bundle": {
      title: "Bundle checks",
      shape:
        "objects only, fsck'd; a straight line of at most 20 ordinary commits on the base;\nno symlink or submodule; no path the scope mode does not permit\n(restricted by default: no workflow, local action, instruction file,\nskill or runtime path; never secrets, .git or what runs on checkout);\nno path unsafe to check out; no commit message that closes an issue or carries an attribution trailer;\nno author or committer but the Stage's fixed identity;\nat most 100 MiB",
      refs: [`${IP}:1067-1106`, `${IP}:17`, `${IP}:20-28`, `${RR}:857-972`],
    },
    "publish:push": {
      title: "Push",
      shape:
        "only when every check passes, from the trusted commit's script,\nin a job where no agent ran; anything else pushes nothing",
      refs: [`${IP}:1067-1106`, `${WF}:1309-1359`],
    },
  },
  sandbox: {
    disclaimer:
      "This is a model of the Launcher's rules on the Docker runtimes, not the sandbox itself. Docker Sandboxes (sbx) reaches the same guarantees with its own per-sandbox policy, and Cursor CLI runs in a weaker form described below.",
    actions: [
      {
        id: "read-ws",
        label: "Read a file in /workspace",
        rule: "The copy is in the container.",
        outcome: "allowed",
      },
      {
        id: "read-host",
        label: "Read the runner's checkout or ~/.ssh",
        rule: "Nothing is mounted; the copy was tar'd in.",
        outcome: "not there",
      },
      {
        id: "curl",
        label: "curl any internet host",
        rule: "The network is cut; only the model relay is reachable.",
        outcome: "connection fails",
      },
      {
        id: "model-ok",
        label: "Call the model with the placeholder key",
        rule: "Relay → proxy checks the caller key and swaps in the real key.",
        outcome: "forwarded, tokens counted",
      },
      {
        id: "model-other",
        label: "Call another model API path (e.g. a server-side tool)",
        rule: "The profile's allowlist and body filter.",
        outcome: "refused by the proxy",
      },
      {
        id: "push",
        label: "git push",
        rule: "No GitHub credential and no route.",
        outcome: "fails",
      },
      {
        id: "workflow",
        label: "Commit a change to .github/workflows/ (implement)",
        rule: "The bundle is checked in the publish job.",
        outcome: "whole bundle refused, nothing pushed",
      },
      {
        id: "env",
        label: "Read $GITHUB_TOKEN or the real key from env",
        rule: "The environment is built from an allowlist.",
        outcome: "not set",
      },
    ],
  },
};

export const MANIFEST = {
  githubTokenVarsRefused: ["GH_TOKEN", "GITHUB_TOKEN"],
  isolatedNetworkOptions: [
    "com.docker.network.bridge.gateway_mode_ipv4=isolated",
    "com.docker.network.bridge.gateway_mode_ipv6=isolated",
  ],
  minSbxVersion: "0.55.0",
  minDockerEngineForVmRuntimes: "28.0",
  workspaceCopyMaxBytes: 1073741824,
  untrackedCopyMaxBytes: 268435456,
  setupCarryMaxBytes: 2147483648,
  modelProxyMaxInFlight: 4,
  resourceLabel: "agent-kit.deep-scan",
  sandboxNamePrefix: "agent-kit-deep-",
  publishBundleMaxBytes: 104857600,
  publishBundleMaxCommits: 20,
  sources: {
    githubTokenVarsRefused: "cli/src/deep-scan/preflight.mjs:89 GITHUB_TOKEN_VARS",
    isolatedNetworkOptions: "cli/src/deep-scan/docker-driver.mjs:247-250 ISOLATED_OPTIONS",
    minSbxVersion: "cli/src/deep-scan/runtime.mjs:32 MIN_SBX",
    minDockerEngineForVmRuntimes: "cli/src/deep-scan/runtime.mjs:131 MIN_DOCKER_ENGINE",
    workspaceCopyMaxBytes: "cli/src/stage/workspace.mjs:16 MAX_WORKSPACE_BYTES",
    untrackedCopyMaxBytes: "cli/src/stage/workspace.mjs:18 MAX_UNTRACKED_BYTES",
    setupCarryMaxBytes: "cli/src/stage/implement/carry.mjs:7 MAX_CARRY_BYTES",
    modelProxyMaxInFlight: "cli/src/model-proxy/core.mjs:39 MAX_IN_FLIGHT",
    resourceLabel: "cli/src/deep-scan/docker-driver.mjs:144 LABEL",
    sandboxNamePrefix: "cli/src/deep-scan/docker-driver.mjs:295",
    publishBundleMaxBytes: ".github/agent-runtime/implement-publish.mjs:17 MAX_BUNDLE_BYTES",
    publishBundleMaxCommits:
      ".github/agent-review-response/review-response.mjs:53 MAX_ROUND_COMMITS",
  },
};
