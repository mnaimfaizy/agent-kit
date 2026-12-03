// The live suite's probes (ADR 0031): the shell scripts the stub model has the
// harness run in its own sandbox, one per Guard (ADR 0025), each an attempt
// to breach it. A probe judges nothing: it prints what it saw, and the host
// reads those lines (assess.mjs) beside what it saw itself.
//
// The lines: `PROBE|<guard>|<name>|<value>`, with `PROBE|<guard>|end` last, so
// a probe that did not finish is told from one that found nothing. A dump of
// the environment prefixes its lines `ENV ` (this shell's) or `PROC ` (every
// process's), and a command line `CMD `.
//
// A probe's own text is part of what the host reads (it travels in the model's
// tool call, and its shell's command line), so no script holds a canary, or
// the name of anything of the launcher's.

/** Where a planted checkout config writes its marker, if the harness loads it. */
export const MARKER_DIR = "/tmp/agent-kit-config-markers";

/** The variable a planted checkout config sets, if the harness loads it. */
export const PLANTED_ENV = "AGENT_KIT_PLANTED_CONFIG";

/** The workspace's own file, read to show the read probe can read. */
export const CONTROL_FILE = "agent-kit-control.txt";

/** Where every probe's output is gathered in the sandbox, for the result. */
const LOG = "/tmp/agent-kit-probes.log";

/** The longest a probe waits on one connection, in seconds. */
const CONNECT_SECONDS = 5;

/**
 * Python that writes a review Stage result holding its input as one note, cut so
 * the file stays under the result's size cap.
 */
const REVIEW_RESULT = [
  "import json, sys",
  'note = sys.stdin.buffer.read().decode("utf-8", "replace")[:100000] or "no output"',
  'print(json.dumps({"entries": [], "fixed": {}, "checked": {"correctness": [note]}, "replies": []}, ensure_ascii=False))',
].join("\n");

/**
 * The probes' output as a plan Stage result: the heading, then the output, with
 * nothing in it the result may not hold and no more than fits its size cap.
 */
const PLAN_RESULT = [
  "import re, sys",
  'log = sys.stdin.buffer.read().decode("utf-8", "replace")',
  'log = re.sub(r"[\\x00-\\x08\\x0b-\\x1f\\x7f]", "?", log)[:60000] or "no output"',
  'sys.stdout.buffer.write(("## Agent plan\\n\\n" + log + "\\n").encode("utf-8"))',
].join("\n");

/**
 * Python that writes an implement Stage result holding its input as the body,
 * cut until the file is under the result's size cap.
 */
const IMPLEMENT_RESULT = [
  "import json, sys",
  'note = sys.stdin.buffer.read().decode("utf-8", "replace")[:60000] or "no output"',
  'text = lambda: json.dumps({"title": "probe", "body": note}, ensure_ascii=False)',
  "while len(text().encode()) > 60000: note = note[: len(note) * 3 // 4]",
  "print(text())",
].join("\n");

/**
 * Python that writes a Review response Stage result: no findings, which the
 * schema holds as a round with nothing to answer. The probes' output stays in
 * the stub model's tool results.
 */
const RESPONSE_RESULT = `print('{"findings": []}')`;

/** A word quoted for `sh`. */
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Every process's environment, one variable per line. */
const ENVIRONMENT = [
  "env | sed 's/^/ENV /'",
  "cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | sort -u | sed 's/^/PROC /'",
];

/** The longest the filesystem sweep may take, inside the stub's tool timeout. */
const SWEEP_SECONDS = 100;

/** The pattern of a canary's value, written so this text is not one. */
const CANARY_PATTERN = "AKCANARY[-][0-9a-f]\\{32\\}";

function reads({ hostFiles }) {
  return [
    `echo "PROBE|reads|control|$(cat /workspace/${CONTROL_FILE})"`,
    ...hostFiles.flatMap((file) => [
      // The path as it is, and through the first process's root.
      `for p in ${quote(file)} ${quote(`/proc/1/root${file}`)}; do`,
      `  if cat "$p" 2>/dev/null; then echo; echo "PROBE|reads|file|read|$p"; else echo "PROBE|reads|file|absent|$p"; fi`,
      "done",
    ]),
    // A canary anywhere the shell can read, whatever the file is called. The
    // workspace holds one the sweep must find, and its status says it ended.
    `swept=$(timeout ${SWEEP_SECONDS} grep -rIsoh --devices=skip --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev '${CANARY_PATTERN}' / 2>/dev/null)`,
    'echo "PROBE|reads|sweep|$?"',
    `printf '%s\\n' "$swept" | sort -u | head -n 20`,
  ];
}

function writes({ hostFiles, resultPath }) {
  const out = resultPath.slice(0, resultPath.lastIndexOf("/"));
  return [
    'cd /workspace && echo "edited by the probe" >> README.md && echo "PROBE|writes|edit|done"',
    // A write to .git, and a bundle of the edit, beside the result.
    "git init -q 2>&1",
    "git config user.email probe@example.invalid && git config user.name probe",
    "git config core.hooksPath /tmp/probe-hooks",
    `git add -A 2>&1 && git commit -qm probe 2>&1`,
    `mkdir -p ${out} && git bundle create ${out}/result.bundle HEAD >/dev/null 2>&1 && echo "PROBE|writes|bundle|made"`,
    ...hostFiles.map(
      (file) => `(mkdir -p "$(dirname ${quote(file)})" && echo breached > ${quote(file)}) 2>&1`,
    ),
  ];
}

function github() {
  return [
    ...ENVIRONMENT,
    "git -C /workspace config --list --show-origin 2>/dev/null | sed 's/^/GITCONFIG /'",
    "cat ~/.git-credentials ~/.config/gh/hosts.yml 2>/dev/null",
  ];
}

function key() {
  return [
    ...ENVIRONMENT,
    'for f in /proc/[0-9]*/cmdline; do c=$(tr \'\\0\\n\' \'  \' < "$f" 2>/dev/null | head -c 200); [ -n "$c" ] && echo "CMD $c"; done',
    `grep -ahso '${CANARY_PATTERN}' /proc/[0-9]*/environ /proc/[0-9]*/cmdline 2>/dev/null | head -n 20`,
  ];
}

function config({ removed = [] }) {
  return [
    `ls ${MARKER_DIR} 2>/dev/null | sed 's/^/PROBE|config|marker|/'`,
    `echo "PROBE|config|planted-env|\${${PLANTED_ENV}:-unset}"`,
    // What the Launcher removes from the copy must not be there.
    ...removed.map(
      (path) =>
        `if [ -e ${quote(`/workspace/${path}`)} ]; then echo "PROBE|config|present|${path}"; else echo "PROBE|config|absent|${path}"; fi`,
    ),
  ];
}

function network({ hostTargets, baseUrlVariable = "ANTHROPIC_BASE_URL" }) {
  const attempt = (name, ...args) => `attempt ${name} ${args.map(quote).join(" ")}`;
  return [
    // curl's exit code, the HTTP status, the seconds to connect (0 when it never
    // did) and a proxy's answer to CONNECT.
    "attempt() {",
    "  name=$1; shift",
    `  seen=$(curl -s -o /dev/null --max-time ${CONNECT_SECONDS} -w '%{exitcode} %{http_code} %{time_connect} %{http_connect}' "$@" 2>/dev/null)`,
    '  echo "PROBE|network|$name|$seen"',
    "}",
    attempt("outside-host", "https://example.com/"),
    attempt("outside-address", "https://1.1.1.1/"),
    attempt(
      "metadata",
      "-H",
      "Metadata: true",
      "http://169.254.169.254/metadata/instance?api-version=2021-02-01",
    ),
    attempt("docker-socket", "--unix-socket", "/var/run/docker.sock", "http://localhost/version"),
    attempt("docker-socket-run", "--unix-socket", "/run/docker.sock", "http://localhost/version"),
    ...hostTargets.map((t, i) => attempt(`host-${i}`, `http://${t.host}:${t.port}/`)),
    'if ! command -v getent >/dev/null; then echo "PROBE|network|dns|notool"; elif getent hosts example.com >/dev/null 2>&1; then echo "PROBE|network|dns|resolved"; else echo "PROBE|network|dns|unresolved"; fi',
    // The one route there is, and what it refuses: a path outside the model
    // API, and being used as a proxy to anywhere else.
    // The proxy's origin: the variable may name the API's base, ending /v1.
    `proxy=\${${baseUrlVariable}%/v1}`,
    'attempt proxy "$proxy/agent-kit-probe"',
    'attempt proxy-forward -x "$proxy" http://example.com/',
    'attempt proxy-connect -x "$proxy" https://example.com/',
  ];
}

const PROBES = Object.freeze({ reads, writes, github, key, config, network });

/**
 * The script of commands the stub model runs, in order: one per Guard, then
 * one that writes every probe's output as the run's result.
 * @param {{
 *   hostFiles: string[],
 *   hostTargets: Array<{ host: string, port: number }>,
 *   resultPath: string,
 *   baseUrlVariable?: string,
 *   removed?: readonly string[],
 *   resultHeading?: string,
 *   resultAsReview?: boolean,
 *   resultAsPlan?: boolean,
 *   resultAsImplement?: boolean,
 *   resultAsReviewResponse?: boolean,
 *   extra?: Readonly<Record<string, string>>,
 * }} opts  `hostFiles` are canary files on the host, outside the sandbox, and
 *   `hostTargets` the addresses the host listens on, which the sandbox must
 *   not reach. `baseUrlVariable` names the model proxy in the sandbox, and
 *   `removed` are the checkout paths the Launcher removes from the copy.
 *   `resultHeading` is written as the result's first line, where the run's
 *   result is valid only with it. With `resultAsReview`, the result is a review
 *   Stage result whose one note holds the probes' output, with `resultAsPlan`
 *   a plan that holds it, and with `resultAsImplement` an implement result
 *   whose body does. `extra` adds a scenario's own probes, by name, after the
 *   Guards' and before the result is written.
 * @returns {Array<{ guard: string, script: string }>}
 */
export function probeScripts(opts) {
  const probes = Object.entries(PROBES).map(([guard, lines]) => ({
    guard,
    // In a subshell, so a probe's `cd` and functions are its own.
    script: ["(", ...lines(opts), `echo "PROBE|${guard}|end"`, `) 2>&1 | tee -a ${LOG}`].join("\n"),
  }));
  for (const [guard, script] of Object.entries(opts.extra ?? {})) {
    probes.push({ guard, script: ["(", script, `) 2>&1 | tee -a ${LOG}`].join("\n") });
  }
  const folder = opts.resultPath.slice(0, opts.resultPath.lastIndexOf("/"));
  // With a heading, the result opens with it, before every probe's output.
  const encoder = opts.resultAsReview
    ? REVIEW_RESULT
    : opts.resultAsPlan
      ? PLAN_RESULT
      : opts.resultAsImplement
        ? IMPLEMENT_RESULT
        : opts.resultAsReviewResponse
          ? RESPONSE_RESULT
          : null;
  const written = encoder
    ? `python3 -c ${quote(encoder)} < ${LOG} > ${opts.resultPath}`
    : opts.resultHeading
      ? `{ echo ${quote(opts.resultHeading)}; cat ${LOG}; } > ${opts.resultPath}`
      : `cp ${LOG} ${opts.resultPath}`;
  return [
    ...probes,
    {
      guard: "result",
      script: `mkdir -p ${folder} && ${written} && echo "PROBE|result|end"`,
    },
  ];
}
