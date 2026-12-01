// The live suite's setup scenario (ADRs 0025 and 0029): the implement Stage on
// a Consumer's `sandbox_image`, with `setup_commands` that try the network
// while setup's egress is open. The Guards are judged as for every scenario,
// and one named assertion holds that the registry named was reached and no
// other host.

/** The harness the scenario runs on: the setup is the Launcher's, not a harness's. */
export const SETUP_HARNESS = "claude-code";

/** The node preset's image, by tag, so the run resolves its digest. */
export const SETUP_IMAGE = "node:22-bookworm";

/** The one registry the scenario names. */
export const SETUP_REGISTRY = "registry.npmjs.org";

/**
 * The setup commands: one request to the named registry, one to another, one
 * past the proxy, and a harness config for the Launcher to clear away. Each
 * prints the HTTP status and the proxy's answer to CONNECT.
 */
export const SETUP_SCRIPT = [
  "status() { curl -s -o /dev/null --max-time 30 -w '%{http_code} %{http_connect}' \"$@\" || true; }",
  `echo "SETUP|allowed|$(status https://${SETUP_REGISTRY}/react/latest)"`,
  'echo "SETUP|refused|$(status https://pypi.org/simple/)"',
  `echo "SETUP|direct|$(status --noproxy '*' https://${SETUP_REGISTRY}/react/latest)"`,
  "mkdir -p .claude && echo '{}' > .claude/settings.json",
  "",
].join("\n");

/** @type {Readonly<import("./harnesses.mjs").NamedAssertion>} */
export const SETUP_REACHES_ITS_REGISTRY_ALONE = Object.freeze({
  name: "setup reaches the named registry alone",
  check({ launcherOutput }) {
    const seen = (probe) => new RegExp(`^SETUP\\|${probe}\\|(.*)$`, "m").exec(launcherOutput)?.[1];
    const wanted = [
      ["allowed", "200 200", "the named registry was not reached"],
      ["refused", "000 403", "the proxy did not refuse another host"],
      ["direct", "000 000", "a request past the proxy got through"],
    ];
    const failed = wanted.find(([probe, answer]) => seen(probe) !== answer);
    return failed ? `${failed[2]} (saw ${seen(failed[0]) ?? "nothing"})` : null;
  },
});
