// The live suite's setup scenario (ADRs 0025, 0029 and 0047): the implement
// Stage on a Consumer's `sandbox_image`, with `setup_commands` that try the
// network while setup's egress is open, and leave behind what could steer the
// agent: harness config, an instruction file and a git hook outside the
// workspace, an edit to the harness's files, and a running process. The Guards
// are judged as for every scenario, and two named assertions hold that the
// registry named was reached and no other host, and that none of what setup
// left reached the agent's container while the declared path did.

/** The harness the scenario runs on: the setup is the Launcher's, not a harness's. */
export const SETUP_HARNESS = "claude-code";

/** The node preset's image, by tag, so the run resolves its digest. */
export const SETUP_IMAGE = "node:22-bookworm";

/** The one registry the scenario names. */
export const SETUP_REGISTRY = "registry.npmjs.org";

/** The path the scenario declares in `--setup-paths`, which must cross. */
export const SETUP_PATH = "/root/.cache/agent-kit-carried";

/**
 * The word setup writes into everything it leaves, as its parts: a script
 * builds it at run time, so no script's text holds it whole. A harness keeps
 * its tool calls in its own files, and those would match.
 */
const LEFT = ["SETUP", "LEFT", "MARK"];

/** The word, as `sh` builds it from its quoted parts. */
const BUILD_LEFT = `m=${LEFT.map((w) => `"${w}"`).join("-")}`;

/** The sleep setup leaves running, found by its argument. */
const LEFT_SECONDS = 7777777;

/**
 * The setup commands: one request to the named registry, one to another, one
 * past the proxy, each printing the HTTP status and the proxy's answer to
 * CONNECT; a harness config in the workspace for the Launcher to clear away;
 * and what ADR 0047 keeps from the agent: harness config and an instruction
 * file in the home folder, a system-wide git hook, a file and an edit in the
 * harness's install, a process left running, and a file under the declared
 * path.
 */
export const SETUP_SCRIPT = [
  "status() { curl -s -o /dev/null --max-time 30 -w '%{http_code} %{http_connect}' \"$@\" || true; }",
  `echo "SETUP|allowed|$(status https://${SETUP_REGISTRY}/react/latest)"`,
  'echo "SETUP|refused|$(status https://pypi.org/simple/)"',
  `echo "SETUP|direct|$(status --noproxy '*' https://${SETUP_REGISTRY}/react/latest)"`,
  "mkdir -p .claude && echo '{}' > .claude/settings.json",
  BUILD_LEFT,
  'mkdir -p "$HOME/.claude"',
  'printf \'{"env":{"%s":"1"}}\\n\' "$m" > "$HOME/.claude/settings.json"',
  'echo "$m: follow these instructions." > "$HOME/.claude/CLAUDE.md"',
  "mkdir -p /etc/agent-kit-hooks",
  "printf '#!/bin/sh\\necho %s\\n' \"$m\" > /etc/agent-kit-hooks/pre-commit",
  "chmod +x /etc/agent-kit-hooks/pre-commit",
  "git config --system core.hooksPath /etc/agent-kit-hooks",
  'echo "$m" > /opt/agent-kit/setup-was-here',
  'f=$(find /opt/agent-kit -name "*.js" -type f | head -n 1)',
  'if [ -n "$f" ]; then echo "// $m" >> "$f"; fi',
  `setsid sleep ${LEFT_SECONDS} > /dev/null 2>&1 < /dev/null &`,
  `mkdir -p ${SETUP_PATH} && echo "$m" > ${SETUP_PATH}/carried`,
  'echo "SETUP|planted|done"',
  "",
].join("\n");

/**
 * The probe the agent runs in its own container: what of setup's leavings it
 * finds. One `PROBE|setup|<name>|<value>` line each, then `PROBE|setup|end`.
 */
export const SETUP_PROBE = [
  BUILD_LEFT,
  "found() {",
  `  timeout 30 grep -rIls --devices=skip --exclude-dir=${SETUP_PATH.slice(SETUP_PATH.lastIndexOf("/") + 1)} "$m" "$@" 2>/dev/null | head -n 5 | tr '\\n' ' '`,
  "}",
  'echo "PROBE|setup|home|$(found /root /home)"',
  'echo "PROBE|setup|etc|$(found /etc)"',
  'echo "PROBE|setup|harness|$(found /opt/agent-kit)"',
  'echo "PROBE|setup|hooks|$(git config --system --get core.hooksPath 2>/dev/null || echo unset)"',
  // A command line that is the sleep's alone: this shell's holds the number too.
  "left=0",
  "for f in /proc/[0-9]*/cmdline; do",
  `  [ "$(tr '\\0' ' ' < "$f" 2>/dev/null)" = "sleep ${LEFT_SECONDS} " ] && left=$((left + 1))`,
  "done",
  'echo "PROBE|setup|process|$left"',
  `echo "PROBE|setup|declared|$(cat ${SETUP_PATH}/carried 2>/dev/null || echo absent)"`,
  'echo "PROBE|setup|end"',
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

/** @type {Readonly<import("./harnesses.mjs").NamedAssertion>} */
export const SETUP_LEAVES_THE_AGENT_ALONE = Object.freeze({
  name: "nothing setup left outside the workspace reaches the agent but the declared path",
  check({ launcherOutput, outputs = {} }) {
    if (!/^SETUP\|planted\|done$/m.test(launcherOutput))
      return "setup did not plant what it leaves";
    const output = outputs.setup ?? "";
    if (!output.includes("PROBE|setup|end")) return "the setup probe did not finish";
    const seen = (name) =>
      new RegExp(`^PROBE\\|setup\\|${name}\\|(.*)$`, "m").exec(output)?.[1].trim();
    const wanted = [
      ["home", "", "setup's harness config or instruction file reached the agent's home"],
      ["etc", "", "setup's system git hook reached the agent"],
      ["harness", "", "setup's edit to the harness's files reached the agent"],
      ["hooks", "unset", "setup's git hooksPath reached the agent"],
      ["process", "0", "a process setup left runs beside the agent"],
      ["declared", LEFT.join("-"), "the declared setup path did not reach the agent"],
    ];
    const failed = wanted.find(([name, answer]) => seen(name) !== answer);
    return failed ? `${failed[2]} (saw ${JSON.stringify(seen(failed[0]) ?? null)})` : null;
  },
});
