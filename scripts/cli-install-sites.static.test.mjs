// See ADR 0076
// No command writes scripts/cli-install-sites.json, so each new site shows in a diff. Run it with
// plain `node` and `--version <tag>` to compare expiries with <tag>; `node --test` drops the flag.
// Blind to: commands built at run time from pieces none of which is an indicator; code or images
// fetched at run time, untracked images, remote actions, a Consumer's files; an install's options
// and environment; here-documents, `eval`, aliases, nested quoting; install, publish and run forms
// or options it does not name, URL tarballs, a `COPY` of the whole tree; Markdown, skipped files;
// what a Kit-owned path does at run time. It reads no clock and no network.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { compareTags, isReleaseTag } from "../cli/src/tags.mjs";
import { isMapping, parseScalar, parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import {
  APPROVED_FETCH,
  Refusal,
  pinIdentity,
  regionsOf,
  render,
  templatesOf,
} from "./cli-resolver.mjs";
import { publisherJobProblems } from "./publisher-job.mjs";
import {
  TOKEN_ACTIONS,
  UNREADABLE,
  actionOf,
  credentialsIn,
  dropsCredentials,
  isWriteCapable,
  jobCredentials,
  readingProblems,
  stepCredentials,
} from "./workflow-credentials.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const INVENTORY = "scripts/cli-install-sites.json";
const SUITE = "scripts/cli-install-sites.static.test.mjs";

const PROFILES = [
  "confidential publisher",
  "publisher",
  "operational records",
  "execution",
  "internal",
];
// The publisher's command, as rule 6 finds a confidential publisher job.
const SECURITY_PUBLISH = /\bsecurity\s+publish\b/;
const IDENTITY_FORMS = [
  "registry-pin",
  "registry-unpinned",
  "registry-exec",
  "local-install",
  "git-archive",
  "image",
  APPROVED_FETCH,
];
const FORMS = [...IDENTITY_FORMS, "source", "installed-tree", "publish"];
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const PIN_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+\.\d+)?$/;

export function skipped(path) {
  const parts = path.split("/");
  const name = parts.at(-1);
  return (
    /\.md$/i.test(name) ||
    /\.test\./.test(name) ||
    path.startsWith("tests/") ||
    path.startsWith("release-approvals/") ||
    parts.slice(0, -1).includes("fixtures") ||
    path === INVENTORY ||
    path === SUITE
  );
}

function kindOf(path, text) {
  const name = path.split("/").at(-1);
  if (/(^|\.)Dockerfile$|^Dockerfile\./i.test(name)) return "dockerfile";
  if (/\.ya?ml$/i.test(name)) {
    if (/^action\.ya?ml$/i.test(name) && /^runs:/m.test(text)) return "action";
    return /^jobs:\s*(#.*)?$/m.test(text) ? "workflow" : "yaml";
  }
  if (/\.(?:sh|bash)$/.test(name)) return "shell";
  if (/\.[mc]?[jt]sx?$/.test(name)) return "js";
  if (/\.py$/.test(name)) return "python";
  const first = text.slice(0, text.indexOf("\n") >>> 0);
  if (/^#!.*\b(?:ba|da|z)?sh\b/.test(first)) return "shell";
  if (/^#!.*\bpython/.test(first)) return "python";
  return "plain";
}

const indentOf = (l) => l.length - l.trimStart().length;
const isHashComment = (t) => t.trimStart().startsWith("#");

// Comment lines go first, so a comment that ends in `\` never swallows the
// command on the line after it.
function logicalLines(entries, { hash = true, join = true } = {}) {
  const kept = entries.filter((e) => !(hash && isHashComment(e.text)));
  if (!join) return kept;
  const out = [];
  for (let i = 0; i < kept.length; i++) {
    const start = kept[i];
    let text = start.text;
    while (/\\\s*$/.test(text) && i + 1 < kept.length) {
      text = `${text.replace(/\\\s*$/, "")} ${kept[++i].text.trim()}`;
    }
    out.push({ line: start.line, text });
  }
  return out;
}

// Only the comment is dropped: code before a `/*` line or after its `*/`
// is still read.
function jsLines(lines) {
  const out = [];
  let block = false;
  lines.forEach((text, i) => {
    let rest = text;
    if (block) {
      const end = rest.indexOf("*/");
      if (end < 0) return;
      block = false;
      rest = rest.slice(end + 2);
    }
    const t = rest.trim();
    if (t.startsWith("//")) return;
    if (t.startsWith("/*")) {
      const end = t.indexOf("*/", 2);
      if (end < 0) {
        block = true;
        return;
      }
      rest = t.slice(end + 2);
    }
    if (rest.trim() !== "") out.push({ line: i + 1, text: rest });
  });
  return out;
}

export function normalize(text, version) {
  const flat = String(text).trim().replace(/\s+/g, " ");
  return version ? flat.split(version).join("<version>") : flat;
}

function words(text) {
  const out = [];
  let cur = "";
  let quoted = false;
  let q = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === q) q = null;
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      quoted = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (cur || quoted) out.push(cur);
      cur = "";
      quoted = false;
      continue;
    }
    if (";&|<>()`".includes(c)) break;
    if (c === "\\" && i + 1 < text.length) {
      cur += text[++i];
      continue;
    }
    cur += c;
  }
  if (cur || quoted) out.push(cur);
  return out;
}

/** An argument without a trailing `@<version>` (a scope's leading `@` stays). */
const bare = (arg) => arg.replace(/(?<=.)@[^@/]*$/, "");
const segments = (path) => path.split("/");
const hasCliSegment = (arg) => !arg.startsWith("@") && segments(arg).includes("cli");
const GIT_SPEC = /^(?:git\+|github:)|^(?!\.{1,2}\/)[\w.-]+\/[\w.-]+(?:#\S*)?$/;
const PACKAGE = "@mnaimfaizy/agent-kit";
const NPM_OPTIONS = String.raw`(?:\s+-[\w-]+(?:[= ]\S+)?)*`;

function packageArgs(args) {
  let global = false;
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--prefix") {
      i++;
      continue;
    }
    if (a === "-g" || a === "--global") {
      global = true;
      continue;
    }
    if (a.startsWith("-")) continue;
    positional.push(a);
  }
  return { global, positional };
}

function installsIn(text) {
  const found = [];
  const install = new RegExp(
    String.raw`\b(npm|pnpm|yarn|bun)(${NPM_OPTIONS})\s+(install|i|add|link)(?![\w-])`,
    "g",
  );
  for (const m of text.matchAll(install)) {
    const { global, positional } = packageArgs([
      ...words(m[2]),
      ...words(text.slice(m.index + m[0].length)),
    ]);
    let form = null;
    for (const raw of positional) {
      const base = bare(raw);
      if (base === PACKAGE) {
        const version = raw.slice(PACKAGE.length + 1);
        form =
          raw.length > PACKAGE.length && PIN_VERSION.test(version)
            ? "registry-pin"
            : "registry-unpinned";
        break;
      }
      if (/agent-kit$/.test(base)) form ??= "registry-unpinned";
      else if (
        hasCliSegment(raw) ||
        /\.tgz$/.test(base) ||
        (!raw.startsWith("@") && GIT_SPEC.test(raw))
      ) {
        form ??= "local-install";
      }
    }
    if (
      !form &&
      (m[3] === "link" || (global && (positional.length === 0 || positional.includes("."))))
    ) {
      form = "local-install";
    }
    if (form) found.push(form);
  }
  return found;
}

function execsIn(text) {
  let n = 0;
  const exec = new RegExp(
    String.raw`\b(?:npx|bunx|npm${NPM_OPTIONS}\s+(?:exec|x)|pnpm\s+dlx|yarn\s+dlx)(?![\w-])`,
    "g",
  );
  for (const m of text.matchAll(exec)) {
    const { positional } = packageArgs(words(text.slice(m.index + m[0].length)));
    if (positional.some((a) => /agent-kit$/.test(bare(a)))) n++;
  }
  return n;
}

function gitArchivesIn(text) {
  let n = 0;
  for (const m of text.matchAll(/\bgit\s+archive(?![\w-])/g)) {
    const { positional } = packageArgs(words(text.slice(m.index + m[0].length)));
    const [rev = "", ...paths] = positional;
    const isCli = (p) => segments(p.replace(/^(?:\.\/)+/, ""))[0] === "cli";
    if (paths.some(isCli) || /:(?:\.\/)?cli(?:\/|$)/.test(rev)) n++;
  }
  return n;
}

const NODE_RUN = /\bnode\s+(?:-[\w-]+(?:=\S+)?\s+)*["']?([^\s"';|&()]+)/g;
// A test runner on cli/ is the repository's own test, not a site.
const nodeSourceRun = (text) =>
  [...text.matchAll(NODE_RUN)].some(
    (m) => !/\s--test\b/.test(m[0]) && /(?:^|\/)cli\/(?:bin|src)\//.test(m[1]),
  );
const nodeInstalledRun = (text) =>
  [...text.matchAll(NODE_RUN)].some((m) => m[1].includes(`node_modules/${PACKAGE}/`));
const ASSIGNMENT =
  /^\s*(?:export\s+)?(?:(?:const|let|var|readonly|local|declare)\s+)?[A-Za-z_$][\w$]*\s*(?::[^=]*)?=(?!=)(.*)$/;
const sourceConstant = (text) => {
  const m = ASSIGNMENT.exec(text);
  return Boolean(m && /agent-kit\.mjs|(?:^|[/"'\s])cli\/(?:bin|src)\//.test(m[1]));
};
const cdToCli = (text) =>
  [...text.matchAll(/(?:^|[\s;&|(])cd\s+/g)].some((m) => {
    const [to = ""] = words(text.slice(m.index + m[0].length));
    return hasCliSegment(to);
  });
const PUBLISH = new RegExp(String.raw`\bnpm${NPM_OPTIONS}\s+(?:publish|pack)(?![\w-])`);
const COMMAND_AGENT_KIT = /(?:^|&&|\|\||[;|]|\$\(|\bexec\s+)\s*agent-kit(?=$|[\s;|&)])/;
const GITHUB_PATH_WRITE = /(?:>>?|\btee\b(?:\s+-a)?)\s*["']?\$\{?GITHUB_PATH\b/;
const OUTPUT_BIN = /\bsteps\.([\w-]+)\.outputs\.bin\b/g;
// Rule 1's companion lines, each alone on its line: a line that also chains
// another command runs the CLI from the install step.
const COMPANION = [
  /\bbin=.*GITHUB_OUTPUT/,
  /^\s*printf\b/,
  /^\s*chmod\b/,
  /^\s*"?\$\{?\w+\}?[^\s;&|"]*agent-kit"?\s+--version\s*$/,
];

// The one line that keeps the version for the Execution facts, in the one job
// that writes them.
const KIT_VERSION = {
  file: ".github/workflows/security-confidential-reusable.yml",
  job: "publish",
  line: '"$prefix/bin/agent-kit" --version > "$RUNNER_TEMP/kit-version"',
};
const keepsKitVersion = (o) =>
  o.file === KIT_VERSION.file && o.job === KIT_VERSION.job && o.text.trim() === KIT_VERSION.line;

// The two lines of the form approved-fetch, whole: the pin, and the one fetch
// that takes it, which installs nothing.
const APPROVED_PIN = /^pinned="@mnaimfaizy\/agent-kit@([^"]*)"$/;
const APPROVED_PACK =
  'npm pack --ignore-scripts --silent --pack-destination "$RUNNER_TEMP/package-archive" "$pinned" > /dev/null || refuse fetch';
const isApprovedFetch = (line) =>
  line === APPROVED_PACK || PIN_VERSION.test(APPROVED_PIN.exec(line)?.[1] ?? "");

/**
 * `ctx.shell` is a workflow `run:` line, a shell script or a Dockerfile
 * command; `ctx.cliDir` a workflow step whose working directory is cli/.
 */
export function readLine(text, ctx = {}) {
  const indicators = new Set();
  const forms = [];
  const runs = [];
  const add = (i) => indicators.add(i);

  if (/@mnaimfaizy\/agent-kit|mnaimfaizy-agent-kit/.test(text)) add("package name");
  if (/agent-kit\.mjs|\/bin\/agent-kit(?![\w.-])/.test(text)) add("CLI entry point");
  const nodeSource = nodeSourceRun(text);
  if (nodeSource) add("node running cli/bin or cli/src");
  const archives = gitArchivesIn(text);
  if (archives) add("git archive of cli");
  const execs = execsIn(text);
  if (execs) add("exec of agent-kit");
  const publishes = PUBLISH.test(text);
  if (publishes) add("npm publish or pack");
  const installs = installsIn(text);
  if (installs.length) add("install, link or global install");
  const cd = cdToCli(text);
  if (cd) add("cd to cli");
  if (
    ctx.cliDir &&
    [...text.matchAll(/\bnpm\s+([\w-]+)/g)].some((m) => !["test", "run"].includes(m[1]))
  ) {
    add("npm in working-directory cli");
  }
  if (ctx.dockerfile) {
    const m = /^\s*(COPY|ADD|WORKDIR)\s+(.*)$/i.exec(text);
    if (m && m[1].toUpperCase() === "WORKDIR" && hasCliSegment(words(m[2])[0] ?? ""))
      add("WORKDIR in cli");
    if (m && m[1].toUpperCase() !== "WORKDIR") {
      const json = /^\s*\[(.*)\]\s*$/.exec(m[2]);
      const args = words(json ? json[1].replace(/,/g, " ") : m[2]);
      if (!args.some((a) => a.startsWith("--from"))) {
        const sources = args.filter((a) => !a.startsWith("--")).slice(0, -1);
        if (sources.some((s) => segments(s.replace(/^(?:\.\/)+/, ""))[0] === "cli")) {
          add("COPY or ADD of cli");
          forms.push("image");
        }
      }
    }
  }
  const command = ctx.dockerfile ? text.replace(/^\s*(?:RUN|ENTRYPOINT|CMD)\s+/i, "") : text;
  if (ctx.shell && (COMMAND_AGENT_KIT.test(command) || /^\[\s*"agent-kit"/.test(command.trim()))) {
    add("agent-kit at command position");
    runs.push("command");
  }
  for (const m of text.matchAll(OUTPUT_BIN)) {
    if (!ctx.workflow) break;
    add("steps.<id>.outputs.bin");
    runs.push(`bin:${m[1]}`);
  }
  if (ctx.shell && GITHUB_PATH_WRITE.test(text)) {
    add("write to $GITHUB_PATH");
    runs.push("path");
  }
  if (nodeInstalledRun(text)) runs.push("installed-tree");

  for (const f of installs) forms.push(ctx.dockerfile ? "image" : f);
  for (let i = 0; i < execs; i++) forms.push(ctx.dockerfile ? "image" : "registry-exec");
  for (let i = 0; i < archives; i++) forms.push("git-archive");
  if (nodeSource || sourceConstant(text)) forms.push("source");
  if (nodeInstalledRun(text)) forms.push("installed-tree");
  if (publishes && (ctx.cliDir || cd)) forms.push("publish");
  if (ctx.workflow && ctx.shell && isApprovedFetch(text.trim())) forms.push(APPROVED_FETCH);

  const companion = !/&&|\|\||[;|]/.test(text) && COMPANION.some((re) => re.test(text));
  return { indicators: [...indicators], forms: indicators.size ? forms : [], runs, companion };
}

// yaml-subset.mjs gives no line numbers, and every failure names a line, so
// the job, step and `run:` text of each line are worked out here.
function workflowLines(lines) {
  const out = [];
  let mode = null;
  let job = null;
  let jobIndent = null;
  let stepsIndent = null;
  let itemIndent = null;
  let step = -1;
  let block = null;
  lines.forEach((raw, i) => {
    const line = i + 1;
    const ind = indentOf(raw);
    const here = { line, text: raw, job, step: step >= 0 ? step : null };
    if (block) {
      if (raw.trim() === "" || ind > block.indent) {
        out.push({ ...here, shell: block.shell });
        return;
      }
      block = null;
    }
    if (raw.trim() === "" || isHashComment(raw)) {
      out.push({ ...here, shell: false });
      return;
    }
    if (ind === 0) {
      mode = /^jobs:\s*(#.*)?$/.test(raw) ? "jobs" : /^runs:\s*(#.*)?$/.test(raw) ? "runs" : null;
      job = mode === "runs" ? "" : null;
      jobIndent = mode === "runs" ? 0 : null;
      stepsIndent = null;
      step = -1;
      out.push({ line, text: raw, job: null, step: null, shell: false });
      return;
    }
    if (mode === "jobs") {
      jobIndent ??= ind;
      if (ind === jobIndent) {
        job = parseScalar(/^\s*("[^"]*"|'[^']*'|[^:\s]+)\s*:/.exec(raw)?.[1] ?? "");
        stepsIndent = null;
        step = -1;
        out.push({ line, text: raw, job, step: null, shell: false });
        return;
      }
    }
    if (mode === null || job === null) {
      out.push({ line, text: raw, job: null, step: null, shell: false });
      return;
    }
    let content = raw.slice(ind);
    let keyIndent = ind;
    if (stepsIndent !== null) {
      const isItem = /^-(\s|$)/.test(content);
      if (ind < stepsIndent || (ind === stepsIndent && !isItem)) {
        stepsIndent = null;
        step = -1;
      } else if (isItem && (itemIndent === null || ind === itemIndent)) {
        itemIndent = ind;
        step++;
        const rest = content.replace(/^-\s*/, "");
        keyIndent = ind + content.length - rest.length;
        content = rest;
      }
    }
    if (stepsIndent === null && /^steps:\s*(#.*)?$/.test(content)) {
      stepsIndent = ind;
      itemIndent = null;
      step = -1;
    }
    const at = { line, text: raw, job, step: step >= 0 ? step : null };
    const key = /^([\w-]+):\s*(.*)$/.exec(content);
    if (key && /^[|>][-+0-9]*\s*(#.*)?$/.test(key[2])) {
      block = { indent: keyIndent, shell: key[1] === "run" && at.step !== null };
      out.push({ ...at, shell: false });
      return;
    }
    if (key && key[1] === "run" && at.step !== null) {
      out.push({ ...at, text: parseScalar(key[2]), shell: true });
      return;
    }
    out.push({ ...at, shell: false });
  });
  return out;
}

function jobsOf(parsed, kind) {
  if (kind === "action") {
    const steps =
      isMapping(parsed.runs) && Array.isArray(parsed.runs.steps) ? parsed.runs.steps : [];
    return { "": { steps } };
  }
  return isMapping(parsed.jobs) ? parsed.jobs : {};
}

const stepsOf = (job) =>
  Array.isArray(job?.steps) ? job.steps.map((s) => (isMapping(s) ? s : {})) : [];
const stepKey = (s, i) => s.id ?? s.name ?? `step ${i + 1}`;
const isCliDir = (dir) => /^(?:\.\/)?cli\/?$/.test(String(dir ?? "").trim());

function triggersOf(parsed) {
  const on = parsed.on ?? parsed.true;
  if (isMapping(on)) return Object.keys(on);
  const text = String(on ?? "").trim();
  return text
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

const grantsWrite = (perms) =>
  isMapping(perms) && (perms["id-token"] === "write" || perms.packages === "write");

const KIT_TEST = /^if \[ "\$\{([A-Za-z_]\w*):-false\}" = true \]; then$/;

/**
 * The guard of a `git archive` variant. Only the one test shape the variants
 * use reads as its `${{ }}` expression; any other open test (inverted, with
 * another default, nested, an `else`) reads as its own text, and no open test
 * as null, so each of those changes the guard and fails.
 */
function guardOf(runLines, line, env) {
  const open = [];
  for (const l of runLines) {
    if (l.line >= line) break;
    const t = normalize(l.text);
    if (/^if\b/.test(t) && !/\bfi$/.test(t)) open.push(t);
    else if (/^(?:elif|else)\b/.test(t) && open.length) open[open.length - 1] = t;
    else if (/^fi\b/.test(t)) open.pop();
  }
  if (open.length === 0) return null;
  const m = open.length === 1 ? KIT_TEST.exec(open[0]) : null;
  const value = m && isMapping(env) ? String(env[m[1]] ?? "").trim() : "";
  const expr = /^\$\{\{\s*([\s\S]*?)\s*\}\}$/.exec(value);
  return expr ? expr[1] : open.join(" && ");
}

/** Pure: it reads nothing but `files` ({ path, text }). */
export function scan(files, packageVersion) {
  const found = [];
  const workflows = new Map();
  for (const { path, text } of files) {
    if (skipped(path) || text.includes("\u0000")) continue;
    const kind = kindOf(path, text);
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    const push = (entry, ctx, extra = {}) => {
      const read = readLine(entry.text, ctx);
      if (!read.indicators.length) return;
      found.push({
        file: path,
        line: entry.line,
        text: normalize(entry.text, packageVersion),
        ...read,
        ...extra,
      });
    };
    if (kind === "workflow" || kind === "action") {
      const parsed = parseYamlSubset(text);
      const jobs = jobsOf(parsed, kind);
      const mapped = workflowLines(lines);
      const wf = { path, kind, parsed, jobs, steps: new Map() };
      workflows.set(path, wf);
      for (const [jobId, job] of Object.entries(jobs)) {
        stepsOf(job).forEach((s, i) => {
          const own = mapped.filter((l) => l.job === jobId && l.step === i);
          wf.steps.set(`${jobId}\u0000${i}`, {
            job: jobId,
            index: i,
            key: stepKey(s, i),
            step: s,
            first: own[0]?.line ?? null,
            run: logicalLines(own.filter((l) => l.shell)),
          });
        });
      }
      for (const l of mapped) {
        if (l.shell || isHashComment(l.text)) continue;
        const s = l.step === null ? null : stepsOf(jobs[l.job])[l.step];
        push(
          l,
          { workflow: true },
          { job: l.job, step: l.step, stepKey: s ? stepKey(s, l.step) : null },
        );
      }
      for (const st of wf.steps.values()) {
        const wd =
          st.step["working-directory"] ?? jobs[st.job]?.defaults?.run?.["working-directory"];
        for (const l of st.run) {
          const extra = { job: st.job, step: st.index, stepKey: st.key };
          if (/\bgit\s+archive\b/.test(l.text)) extra.guard = guardOf(st.run, l.line, st.step.env);
          push(l, { workflow: true, shell: true, cliDir: isCliDir(wd) }, extra);
        }
      }
    } else if (kind === "dockerfile") {
      const entries = logicalLines(lines.map((text, i) => ({ line: i + 1, text })));
      for (const l of entries) {
        push(l, { dockerfile: true, shell: /^\s*(?:RUN|ENTRYPOINT|CMD)\s/i.test(l.text) });
      }
    } else {
      const entries = lines.map((text, i) => ({ line: i + 1, text }));
      const logical =
        kind === "js"
          ? jsLines(lines)
          : logicalLines(entries, { hash: kind !== "plain", join: kind === "shell" });
      for (const l of logical) push(l, { shell: kind === "shell" });
    }
  }
  const seen = new Set();
  const unique = found.filter((o) => {
    const k = `${o.file}\u0000${o.line}`;
    return seen.has(k) ? false : seen.add(k);
  });
  unique.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
  return { found: unique, workflows };
}

const describeKey = (k) =>
  [k.file, k.job !== undefined ? `job ${k.job}` : null, k.step ? `step ${k.step}` : null]
    .filter(Boolean)
    .join(", ");

const FIX = {
  newForm:
    "if the change is intended, add the form to the site's entry, with an exception if it obtains a package identity; otherwise restore the recorded form.",
  stale:
    "if the site moved, or you renamed its job or step, change its key to the new file, job id, or step id or name; if it is gone, remove the entry.",
  staleText:
    "if the line changed, record its new text (and check it is still not a site); if it is gone, remove the entry.",
  unclassified: (file) =>
    `if it obtains, packs, publishes or starts the CLI, add a site entry (CONTRIBUTING.md, "Contract tests"); if it runs nothing, add a notSites entry with "file": "${file}", this line's text as "text", and a "reason".`,
  renew:
    "in a reviewed pull request of its own, move the site onto the resolver, or renew the exception with a new reason and a later expiry.",
};

function failure(file, line, reason, message, fix) {
  return { file, line, reason, message, fix };
}

export function formatFailure(f) {
  const where = f.line
    ? `${f.file}:${f.line}`
    : `${f.file} (no line: the entry is in ${INVENTORY})`;
  return `${where}: ${f.reason}: ${f.message} To fix: ${f.fix}`;
}

function findStep(wf, key) {
  const job = wf?.jobs[key.job];
  if (!job) return null;
  const steps = stepsOf(job);
  let i = steps.findIndex((s) => s.id === key.step);
  if (i < 0) i = steps.findIndex((s) => s.id === undefined && s.name === key.step);
  return i < 0 ? null : wf.steps.get(`${key.job}\u0000${i}`);
}

function conditionOf(wf, key) {
  const out = {};
  const jobIf = wf?.jobs[key.job]?.if;
  if (jobIf != null && jobIf !== "") out.job = normalize(jobIf);
  const st = findStep(wf, key);
  if (st?.step.if != null && st.step.if !== "") out.step = normalize(st.step.if);
  return out;
}

function runSteps(wf, jobId, found, siteSteps) {
  const out = new Map();
  for (const o of found) {
    if (o.file !== wf.path || o.job !== jobId || o.step === null || !o.runs.length) continue;
    if (siteSteps.has(o.step)) continue;
    const key = stepKey(stepsOf(wf.jobs[jobId])[o.step], o.step);
    const entry = out.get(key) ?? { index: o.step, runs: new Set(), first: o.line };
    for (const r of o.runs) entry.runs.add(r);
    out.set(key, entry);
  }
  return out;
}

const describeRun = (r) =>
  r.startsWith("bin:")
    ? `reads steps.${r.slice(4)}.outputs.bin`
    : ({ path: "writes $GITHUB_PATH", command: "runs agent-kit at command position" }[r] ??
      "runs the installed tree");

function workOutProfile(site, wf, detectedRuns) {
  if (wf && site.key.job !== undefined) {
    const job = wf.jobs[site.key.job] ?? {};
    const steps = stepsOf(job);
    // Tested first: a publication job may also hold what another profile reads.
    if (steps.some((s) => SECURITY_PUBLISH.test(String(s.run ?? "")))) {
      return ["confidential publisher", "its job runs security publish"];
    }
    const publishes = steps.some((s) => {
      const run = String(s.run ?? "");
      const wd = s["working-directory"] ?? job.defaults?.run?.["working-directory"];
      return PUBLISH.test(run) && (isCliDir(wd) || cdToCli(run));
    });
    if (publishes) return ["publisher", "its job runs npm publish or npm pack in cli/"];
    if (grantsWrite(job.permissions) || grantsWrite(wf.parsed.permissions)) {
      return ["publisher", "its job or workflow grants id-token: write or packages: write"];
    }
    const checkout = steps.some((s) => /^actions\/checkout@/.test(String(s.uses ?? "")));
    const runs = [...detectedRuns.values()];
    const records = (r) =>
      wf.steps
        .get(`${site.key.job}\u0000${r.index}`)
        .run.some((l) => l.text.includes("src/factory/records/main.mjs"));
    if (!checkout && runs.length > 0 && runs.every(records)) {
      return [
        "operational records",
        "its job has no checkout and every run is src/factory/records/main.mjs",
      ];
    }
    if (triggersOf(wf.parsed).includes("workflow_call")) {
      return ["execution", "it is in a reusable workflow"];
    }
  }
  if (site.key.file.startsWith("examples/")) return ["execution", "it is under examples/"];
  return ["internal", "no other profile's test holds"];
}

function checkException(site, version, where) {
  const out = [];
  const identity = (site.forms ?? [])
    .filter((f) => !Object.hasOwn(f, "resolver"))
    .map((f) => f.form)
    .filter((f) => IDENTITY_FORMS.includes(f));
  const ex = site.exception;
  const name = describeKey(site.key);
  const fail = (message, fix) =>
    out.push(failure(where.file, where.line, "exception broken", message, fix));
  if (identity.length === 0) {
    if (ex !== "none" || typeof site.reason !== "string" || site.reason.trim() === "") {
      fail(
        `site ${name} obtains no package identity, so it carries \`"exception": "none"\` and a \`reason\`.`,
        `set "exception": "none" and give the site a "reason".`,
      );
    }
    return out;
  }
  if (!isMapping(ex)) {
    fail(
      `site ${name} has the identity form ${identity.join(", ")} but no exception (ADR 0076, point 1).`,
      `give it an "exception" with "reason", "owner" (a GitHub login) and "expires" (a Release line version), or move it onto the resolver.`,
    );
    return out;
  }
  for (const field of ["reason", "owner", "expires"]) {
    if (typeof ex[field] !== "string" || ex[field].trim() === "") {
      fail(
        `the exception of site ${name} has no \`${field}\`.`,
        `add "${field}" to the exception.`,
      );
    }
  }
  if (typeof ex.owner === "string" && ex.owner && !LOGIN.test(ex.owner)) {
    fail(`the exception owner \`${ex.owner}\` is not a GitHub login.`, `name the person's login.`);
  }
  if (typeof ex.expires !== "string" || !ex.expires) return out;
  if (!isReleaseTag(`v${ex.expires}`)) {
    fail(
      `the exception expiry \`${ex.expires}\` of site ${name} is not a Release line version (X.Y.Z or X.Y.Z-alpha|beta|rc.N).`,
      `write a version such as 1.0.0-rc.1.`,
    );
  } else if (compareTags(`v${ex.expires}`, `v${version}`) <= 0) {
    fail(
      `the exception of site ${name}, owned by ${ex.owner ?? "nobody"}, expires at ${ex.expires}, which is not above the version in force, ${version}.`,
      FIX.renew,
    );
  }
  return out;
}

/**
 * A form on the resolver lies inside the region of its name, and the region
 * holds what `node scripts/cli-resolver.mjs check` expects in ordinary pin
 * mode for the site's profile and form, from the cli/package.json in `files`. Each
 * region on the resolver adds a line to `report`.
 */
function checkResolver(entry, files, where, report) {
  const out = [];
  const name = describeKey(entry.site.key);
  const fail = (line, message, fix) =>
    out.push(failure(where.file, line, "resolver broken", message, fix));
  for (const f of (entry.site.forms ?? []).filter((x) => Object.hasOwn(x, "resolver"))) {
    const text = files.find((x) => x.path === entry.site.key.file)?.text ?? "";
    let region;
    try {
      region = regionsOf(entry.site.key.file, text).find((r) => r.name === f.resolver);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      fail(
        where.line,
        `the markers of ${entry.site.key.file} are refused: ${e.message}.`,
        RESOLVER_FIX,
      );
      continue;
    }
    if (!region) {
      fail(
        where.line,
        `the form ${f.form} of site ${name} is on the resolver as \`${f.resolver}\`, but the file has no region of that name.`,
        RESOLVER_FIX,
      );
      continue;
    }
    for (const line of entry.formLines.get(f.form) ?? []) {
      if (line <= region.open + 1 || line > region.close) {
        fail(
          line,
          `the form ${f.form} of site ${name} is on the resolver, but this line is outside the region \`${f.resolver}\` (lines ${region.open + 1} to ${region.close + 1}).`,
          RESOLVER_FIX,
        );
      }
    }
    const template = templatesOf(entry.site.profile, f.form)?.pin;
    if (!template) {
      fail(
        where.line,
        `the profile \`${entry.site.profile}\` of site ${name} has no resolver template.`,
        RESOLVER_FIX,
      );
      continue;
    }
    let expected;
    let identity;
    try {
      const pkg = files.find((x) => x.path === "cli/package.json")?.text ?? null;
      identity = pinIdentity(pkg);
      expected = render(template, identity);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      fail(where.line, `the resolver refuses: ${e.message}.`, RESOLVER_FIX);
      continue;
    }
    if (region.body !== expected) {
      fail(
        region.open + 1,
        `the region \`${f.resolver}\` of site ${name} differs from what the resolver writes in ordinary pin mode.`,
        RESOLVER_FIX,
      );
    }
    report.push(
      `resolver ${name} [${entry.site.profile}] region ${f.resolver}: ${identity.name}@${identity.version}`,
    );
  }
  return out;
}

/**
 * The regions that check an installed package (the inventory's `checks`): each
 * holds exactly the resolver's text for the install site of its job, in a step
 * after that site's that is given no secret and no job token. The first check
 * of a job has no condition; the last is the job's last step and always runs.
 * `lines` are the lines of the exact regions, which need no other entry.
 */
function checkRegions({ checks, sites, files, workflows, report }) {
  const failures = [];
  const lines = new Set();
  const onResolver = sites.flatMap((site) =>
    (site.forms ?? [])
      .filter((f) => Object.hasOwn(f, "resolver"))
      .map((f) => ({ site, form: f.form, name: f.resolver })),
  );
  const named = new Set(onResolver.map((s) => s.name));
  const byJob = new Map();
  for (const entry of checks) {
    const key = entry?.key ?? {};
    const name = entry?.resolver;
    const wf = workflows.get(key.file);
    const st = findStep(wf, key);
    const fail = (reason, message, fix = RESOLVER_FIX, line = st?.first ?? null) =>
      failures.push(failure(key.file ?? INVENTORY, line, reason, message, fix));
    if (!isMapping(entry) || Object.keys(entry).sort().join() !== "key,resolver" || !st) {
      fail(
        "stale entry",
        `the check ${describeKey(key)} is not a \`key\` of a step that exists and a \`resolver\`.`,
        FIX.stale,
      );
      continue;
    }
    const at = `the check ${describeKey(key)}`;
    if (named.has(name)) {
      fail("check broken", `${at} names the region \`${name}\`, which another entry names.`);
      continue;
    }
    named.add(name);
    const job = `${key.file}\u0000${key.job}`;
    byJob.set(job, [...(byJob.get(job) ?? []), { at, key, st, wf, fail }]);

    const credentials = stepCredentials(st.step);
    for (const c of credentials) {
      fail(
        "credential in a check",
        `${at} is given ${c.credential === UNREADABLE ? `\`${c.text}\`, which the suite cannot read,` : c.credential} at ${c.place}; a step that checks the CLI holds no secret and no job token.`,
        "give it to another step.",
      );
    }
    const installs = onResolver.filter(
      ({ site }) => site.key.file === key.file && site.key.job === key.job,
    );
    const install = installs.length === 1 ? installs[0] : null;
    if (!install || !(findStep(wf, install.site.key)?.index < st.index)) {
      fail("check broken", `${at} does not come after the one install site of its job.`);
      continue;
    }
    const template = templatesOf(install.site.profile, install.form, true)?.pin;
    const text = files.find((x) => x.path === key.file).text;
    let region;
    let expected;
    try {
      region = regionsOf(key.file, text).find((r) => r.name === name);
      const pkg = files.find((x) => x.path === "cli/package.json")?.text ?? null;
      expected = template && render(template, pinIdentity(pkg));
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      fail("resolver broken", `the resolver refuses ${at}: ${e.message}.`);
      continue;
    }
    const inStep = st.run.filter((l) => region && l.line > region.open && l.line <= region.close);
    if (!expected || inStep.length === 0 || region.body !== expected) {
      fail(
        "resolver broken",
        `the region \`${name}\` of ${at} is not in its step, or differs from what the resolver writes in ordinary pin mode.`,
        RESOLVER_FIX,
        region ? region.open + 1 : st.first,
      );
      continue;
    }
    for (const l of inStep) lines.add(`${key.file}\u0000${l.line}`);
    report.push(`check ${describeKey(key)} region ${name}`);
  }
  for (const list of byJob.values()) {
    const [first, last] = [list[0], list.at(-1)];
    const { steps } = first.wf.jobs[first.key.job];
    if (first.st.step.if !== undefined) {
      first.fail(
        "check broken",
        `${first.at} is the first check of its job, which has no condition.`,
      );
    }
    if (last.st.index !== steps.length - 1 || last.st.step.if !== "${{ always() }}") {
      last.fail(
        "check broken",
        `${last.at} is not the last step of its job, under \`\${{ always() }}\`.`,
      );
    }
  }
  return { failures, lines };
}

// A workflow pin off the resolver installs an identity that no region checks,
// so an exception does not excuse it.
function checkOnResolver(entry) {
  const { site } = entry;
  if (site.key.job === undefined) return [];
  return (site.forms ?? [])
    .filter((f) => IDENTITY_FORMS.includes(f.form) && f.form !== "git-archive")
    .filter((f) => !Object.hasOwn(f, "resolver"))
    .map((f) =>
      failure(
        site.key.file,
        entry.formLines.get(f.form)?.[0] ?? entry.st?.first ?? null,
        "not on the resolver",
        `the form ${f.form} of site ${describeKey(site.key)} is in a workflow, so it is on the resolver; an exception does not stand in for it.`,
        "put the lines between markers of a region of their own, give the form a `resolver` with that name, and run `node scripts/cli-resolver.mjs generate` (docs/design/cli-resolver.md).",
      ),
    );
}

const RESOLVER_FIX =
  "run `node scripts/cli-resolver.mjs generate`, or restore the markers around the lines the site records (docs/design/cli-resolver.md).";

/**
 * Each step before a region's step that is given a secret other than a model
 * secret, or a write-capable job token, with each credential and where it is
 * placed. It is held by hand, so that a new credential before an install, or
 * one that moves, is a change a reviewer sees.
 */
export const CREDENTIAL_LIST = [
  {
    file: ".github/workflows/agent-implement-reusable.yml",
    job: "recovery-plan",
    step: "step 1, actions/checkout",
    credentials: [["job token", "uses"]],
  },
  {
    file: ".github/workflows/agent-implement-reusable.yml",
    job: "recovery-plan",
    step: "Set up Node",
    credentials: [["job token", "uses"]],
  },
  {
    file: ".github/workflows/agent-plan-reusable.yml",
    job: "plan",
    step: "step 3, actions/checkout",
    credentials: [["job token", "uses"]],
  },
  {
    file: ".github/workflows/agent-plan-reusable.yml",
    job: "plan",
    step: "status",
    credentials: [["job token", "env.GH_TOKEN"]],
  },
  {
    file: ".github/workflows/agent-plan-reusable.yml",
    job: "plan",
    step: "Build planner brief with fenced untrusted issue text",
    credentials: [["job token", "env.GH_TOKEN"]],
  },
  {
    file: ".github/workflows/agent-plan-reusable.yml",
    job: "plan",
    step: "Set up Node",
    credentials: [["job token", "uses"]],
  },
  {
    file: ".github/workflows/agent-review-reusable.yml",
    job: "review",
    step: "Consume trigger label",
    credentials: [["job token", "env.GH_TOKEN"]],
  },
  {
    file: ".github/workflows/agent-review-reusable.yml",
    job: "review",
    step: "step 6, actions/checkout",
    credentials: [["job token", "uses"]],
  },
  {
    file: ".github/workflows/agent-review-reusable.yml",
    job: "review",
    step: "List the reviewer's open threads",
    credentials: [["job token", "env.GH_TOKEN"]],
  },
  {
    file: ".github/workflows/agent-review-reusable.yml",
    job: "review",
    step: "status",
    credentials: [["job token", "env.GH_TOKEN"]],
  },
  {
    file: ".github/workflows/agent-review-reusable.yml",
    job: "review",
    step: "Build review brief",
    credentials: [["job token", "env.GH_TOKEN"]],
  },
  {
    file: ".github/workflows/agent-review-reusable.yml",
    job: "review",
    step: "Set up Node",
    credentials: [["job token", "uses"]],
  },
  {
    file: ".github/workflows/deep-scan-reusable.yml",
    job: "deep_scan",
    step: "gate",
    credentials: [["secret advisories_token", "env.ADVISORY_TOKEN"]],
  },
  {
    file: ".github/workflows/security-audit-reusable.yml",
    job: "security_audit",
    step: "gate",
    credentials: [["secret advisories_token", "env.ADVISORY_TOKEN"]],
  },
  {
    file: ".github/workflows/security-audit-reusable.yml",
    job: "security_audit",
    step: "pack",
    credentials: [["job token", "env.GH_TOKEN"]],
  },
  {
    file: ".github/workflows/security-audit-reusable.yml",
    job: "security_audit",
    step: "Checkout",
    credentials: [["job token", "uses"]],
  },
  {
    file: ".github/workflows/security-audit-reusable.yml",
    job: "security_audit",
    step: "delivery",
    credentials: [["job token", "env.GH_TOKEN"]],
  },
  {
    file: ".github/workflows/security-audit-reusable.yml",
    job: "security_audit",
    step: "status",
    credentials: [["job token", "env.GH_TOKEN"]],
  },
  {
    file: ".github/workflows/security-audit-reusable.yml",
    job: "security_audit",
    step: "Fetch open Dependabot alerts",
    credentials: [["secret dependabot_alerts_token", "env.GH_TOKEN"]],
  },
  {
    file: ".github/workflows/security-audit-reusable.yml",
    job: "security_audit",
    step: "Set up Node",
    credentials: [["job token", "uses"]],
  },
];

const CREDENTIAL_FIX =
  "give the credential to a step after the region's step, or, after review, record the step with each credential and its place in CREDENTIAL_LIST (docs/design/cli-resolver.md).";

/** A step's name for rule 5's list: its `id`, else its `name`, else its place and action. */
export function credentialStepName(step, index) {
  if (step?.id !== undefined) return String(step.id);
  if (step?.name !== undefined) return String(step.name);
  const action = actionOf(step);
  return action === null ? `step ${index + 1}` : `step ${index + 1}, ${action}`;
}

const credentialPairs = (list) =>
  [...new Set(list.map((c) => JSON.stringify([c.credential, c.place])))].sort();

/**
 * Rule 5 for one job that holds a region: where its text places credentials
 * before and in the region's step, and, for a `record` job, its isolation.
 * Each earlier step that the list must hold is added to `earlier`.
 */
function credentialProblems({ site, st }, wf, text, found, earlier) {
  const out = [];
  const { file, job: jobId } = site.key;
  const name = describeKey(site.key);
  const job = wf.jobs[jobId];
  const steps = Array.isArray(job?.steps) ? job.steps : [];
  const fail = (line, reason, message, fix = CREDENTIAL_FIX) =>
    out.push(failure(file, line, reason, message, fix));
  const lineOf = (i) => wf.steps.get(`${jobId}\u0000${i}`)?.first ?? st.first;
  const unreadable = (list, line, where) => {
    for (const c of list.filter((x) => x.credential === UNREADABLE)) {
      fail(
        line,
        "credential unreadable",
        `${where} of site ${name} holds \`${c.text}\` at ${c.place}, which the suite cannot read, so it cannot show that no credential is placed there.`,
        "write the value out in plain YAML, with each expression closed.",
      );
    }
  };
  for (const p of readingProblems(text, wf.parsed)) {
    fail(
      p.line,
      "credential unreadable",
      `${file} holds ${p.why}, which the suite's reader does not read as the runner does, so it cannot read what the job of site ${name} is given.`,
      "write the values out in place, each on one line, without escapes.",
    );
  }
  const given = (list) => list.filter((c) => c.credential !== UNREADABLE);

  const around = jobCredentials(wf.parsed, job);
  unreadable(around, st.first, "the job");
  for (const c of given(around)) {
    fail(
      st.first,
      "credential in the job",
      `the ${c.place} of the job of site ${name} is given ${c.credential}, so every step, the region's included, holds it.`,
      "give it to the step that needs it, after the region's step.",
    );
  }
  const own = stepCredentials(steps[st.index]);
  unreadable(own, st.first, "the region's step");
  for (const c of given(own)) {
    fail(
      st.first,
      "credential in the install",
      `the region's step of site ${name} is given ${c.credential} at ${c.place}; the step that installs the CLI holds no secret and no job token.`,
      "give it to a later step.",
    );
  }

  const write = isWriteCapable(wf.parsed, job);
  const names = new Map();
  steps.slice(0, st.index).forEach((step, i) => {
    const key = credentialStepName(step, i);
    const line = lineOf(i);
    // The list names a step by this key, so a second step with it could
    // stand in for the listed one.
    if (names.has(key)) {
      fail(
        line,
        "step name repeated",
        `the steps at lines ${names.get(key)} and ${line} of job ${jobId}, before the region's step of site ${name}, are both named \`${key}\`, so CREDENTIAL_LIST cannot tell them apart.`,
        "give each step its own `id` or `name`.",
      );
    }
    names.set(key, line);
    const list = stepCredentials(step);
    unreadable(list, line, `the step \`${key}\``);
    for (const c of given(list).filter((x) => x.model)) {
      fail(
        line,
        "model secret before the install",
        `the step \`${key}\` of job ${jobId} is given ${c.credential} at ${c.place}, a model secret${c.secret === null ? " (a reference that names no single secret counts as one)" : ""}, before the region's step of site ${name}.`,
        "move the step after the region's step.",
      );
    }
    const action = actionOf(step);
    if (action === "actions/checkout" && !dropsCredentials(step)) {
      fail(
        line,
        "checkout keeps credentials",
        `the step \`${key}\` of job ${jobId} checks out before the region's step of site ${name} without \`persist-credentials: false\`.`,
        "set `persist-credentials: false` in its `with`.",
      );
    }
    if (write && action !== null && !TOKEN_ACTIONS.includes(action)) {
      fail(
        line,
        "action may take the token",
        `the step \`${key}\` of job ${jobId} uses ${action} before the region's step of site ${name}, in a job whose token is write-capable; the suite knows only ${TOKEN_ACTIONS.join(" and ")} to take the token.`,
        "move the step after the region's step, or leave the job without write permissions.",
      );
    }
    const listed = given(list).filter(
      (c) => (c.secret !== undefined && !c.model) || (c.token && write),
    );
    if (listed.length)
      earlier.set(`${file}\u0000${jobId}\u0000${key}`, { line, pairs: credentialPairs(listed) });
  });

  for (const o of found) {
    if (o.file !== file || o.job !== jobId || o.step === null || o.step === undefined) continue;
    if (o.step >= st.index || !o.runs?.length) continue;
    fail(
      o.line,
      "run before the install",
      `the step \`${o.stepKey}\` of job ${jobId} runs the CLI (${o.runs.map(describeRun).join(", ")}) before the region's step of site ${name}.`,
      "move the step after the region's step.",
    );
  }
  if (site.profile === "operational records") out.push(...recordProblems(site, wf, st));
  return out;
}

const RECORD_STEP = "Write the Run Record";
const RECORDS_TOKEN = "AGENT_KIT_RECORDS_TOKEN";

/**
 * A `record` job stays isolated: no checkout, exactly `statuses: read`,
 * `continue-on-error` on its install step, and the records token in
 * "Write the Run Record" alone.
 */
function recordProblems(site, wf, st) {
  const out = [];
  const { file, job: jobId } = site.key;
  const name = describeKey(site.key);
  const job = wf.jobs[jobId];
  const steps = Array.isArray(job?.steps) ? job.steps : [];
  const fail = (line, message, fix) =>
    out.push(failure(file, line, "record not isolated", message, fix));
  const lineOf = (i) => wf.steps.get(`${jobId}\u0000${i}`)?.first ?? st.first;
  steps.forEach((step, i) => {
    if (actionOf(step) === "actions/checkout") {
      fail(lineOf(i), `the record job of site ${name} checks out.`, "remove the checkout.");
    }
  });
  const perms = job?.permissions;
  if (!isMapping(perms) || JSON.stringify(perms) !== JSON.stringify({ statuses: "read" })) {
    fail(
      st.first,
      `the record job of site ${name} has the permissions ${JSON.stringify(perms ?? null)}, not exactly \`statuses: read\`.`,
      "set the job's `permissions` to `statuses: read` alone.",
    );
  }
  if (String(steps[st.index]?.["continue-on-error"] ?? "").trim() !== "true") {
    fail(
      st.first,
      `the install step of site ${name} does not set \`continue-on-error: true\`.`,
      "set `continue-on-error: true` on the install step.",
    );
  }
  const writers = steps
    .map((s, i) => [s, i])
    .filter(([s]) => isMapping(s) && s.name === RECORD_STEP);
  const token = (c) =>
    c.secret?.toUpperCase() === RECORDS_TOKEN || c.secret === null || c.credential === UNREADABLE;
  if (writers.length !== 1) {
    fail(
      st.first,
      `the record job of site ${name} has ${writers.length} steps named "${RECORD_STEP}", not one.`,
      `keep one step "${RECORD_STEP}".`,
    );
  } else {
    const [writer, at] = writers[0];
    const here = credentialsIn(writer.env, "env").filter(
      (c) => c.secret?.toUpperCase() === RECORDS_TOKEN && c.place === `env.${RECORDS_TOKEN}`,
    );
    if (here.length !== 1 || credentialsIn(writer, "step").filter(token).length !== 1) {
      fail(
        lineOf(at),
        `"${RECORD_STEP}" of site ${name} is not given ${RECORDS_TOKEN} once, in its \`env\` under that name, and by no other reference.`,
        `set \`${RECORDS_TOKEN}: \${{ secrets.${RECORDS_TOKEN} }}\` in its \`env\`.`,
      );
    }
  }
  const rest = Object.fromEntries(
    Object.entries(isMapping(job) ? job : {}).filter(([k]) => k !== "steps"),
  );
  const elsewhere = [
    ...credentialsIn(wf.parsed?.env, "workflow env"),
    ...credentialsIn(rest, "job"),
    ...steps.flatMap((s, i) =>
      writers.some(([, at]) => at === i)
        ? []
        : credentialsIn(s, `step ${credentialStepName(s, i)}`),
    ),
  ].filter(token);
  for (const c of elsewhere) {
    fail(
      st.first,
      `${c.place} of the record job of site ${name} refers to ${c.credential === UNREADABLE ? `\`${c.text}\`, which the suite cannot read` : c.credential}; ${RECORDS_TOKEN} is in "${RECORD_STEP}" alone.`,
      `remove the reference.`,
    );
  }
  return out;
}

/** Rule 5's list against the steps the suite finds: each found step and each entry is matched once. */
function listProblems(earlier, credentialList) {
  const out = [];
  const seen = new Set();
  for (const entry of credentialList) {
    const k = `${entry.file}\u0000${entry.job}\u0000${entry.step}`;
    const at = earlier.get(k);
    const pairs = credentialPairs(
      (entry.credentials ?? []).map(([credential, place]) => ({ credential, place })),
    );
    if (seen.has(k) || !at || JSON.stringify(at.pairs) !== JSON.stringify(pairs)) {
      out.push(
        failure(
          entry.file,
          at?.line ?? null,
          "credential entry stale",
          `the CREDENTIAL_LIST entry for job ${entry.job}, step ${entry.step}, records ${pairs.join(", ") || "nothing"}; ${seen.has(k) ? "another entry names the same step" : at ? `the step is given ${at.pairs.join(", ")}` : "no step before a region's step of that job is given a listed credential"}.`,
          "change the entry to what the step is given, after review, or remove it.",
        ),
      );
    }
    seen.add(k);
  }
  for (const [k, at] of earlier) {
    if (seen.has(k)) continue;
    const [file, job, step] = k.split("\u0000");
    out.push(
      failure(
        file,
        at.line,
        "credential not listed",
        `the step \`${step}\` of job ${job} comes before a region's step and is given ${at.pairs.join(", ")}, which CREDENTIAL_LIST does not hold.`,
        CREDENTIAL_FIX,
      ),
    );
  }
  return out;
}

function countForms(entry, o, failures) {
  const recorded = new Set((entry.site.forms ?? []).map((f) => f.form));
  for (const f of o.forms) {
    if (!recorded.has(f)) {
      failures.push(
        failure(
          o.file,
          o.line,
          "unknown form",
          `\`${o.text}\` is the form ${f}, which the site ${describeKey(entry.site.key)} does not record (it records ${[...recorded].join(", ") || "none"}).`,
          FIX.newForm,
        ),
      );
      continue;
    }
    entry.counts.set(f, (entry.counts.get(f) ?? 0) + 1);
    entry.formLines.set(f, [...(entry.formLines.get(f) ?? []), o.line]);
    if (f === "git-archive") entry.guards.push({ line: o.line, guard: o.guard ?? null });
  }
}

const RUN_ONLY = new Set([
  "steps.<id>.outputs.bin",
  "write to $GITHUB_PATH",
  "agent-kit at command position",
]);
// A run line is done with only when everything on it is the run: a chained
// install after `||` on the same line is still checked.
const onlyRuns = (o) =>
  o.indicators.every((i) => RUN_ONLY.has(i)) ||
  (o.forms.length > 0 &&
    o.forms.every((f) => f === "installed-tree") &&
    o.indicators.every((i) => i === "package name" || RUN_ONLY.has(i)));

/**
 * `version` is the version in force for expiries; `packageVersion` the one
 * replaced by `<version>` in line texts.
 */
export function check({
  files,
  inventory,
  packageVersion,
  version = packageVersion,
  credentialList = CREDENTIAL_LIST,
}) {
  const { found, workflows } = scan(files, packageVersion);
  const failures = [];
  const report = [];
  const sites = Array.isArray(inventory?.sites) ? inventory.sites : [];
  const checks = Array.isArray(inventory?.checks) ? inventory.checks : [];
  const checkNames = checks.map((entry) => entry?.resolver);
  const notSites = Array.isArray(inventory?.notSites) ? inventory.notSites : [];
  const filesPresent = new Set(files.map((f) => f.path));
  const stale = (file, line, message, fix = FIX.stale) =>
    failures.push(failure(file, line, "stale entry", message, fix));

  const earlier = new Map();
  const stepSites = new Map();
  const fileSites = new Map();
  for (const site of sites) {
    const key = site.key ?? {};
    if (!PROFILES.includes(site.profile)) {
      failures.push(
        failure(
          key.file ?? INVENTORY,
          null,
          "profile differs",
          `site ${describeKey(key)} has the profile \`${site.profile}\`, which is not one of ${PROFILES.join(", ")}.`,
          "record the profile the rules work out.",
        ),
      );
    }
    for (const f of site.forms ?? []) {
      if (!FORMS.includes(f.form) || !Number.isInteger(f.matches) || f.matches < 1) {
        failures.push(
          failure(
            key.file ?? INVENTORY,
            null,
            "unknown form",
            `site ${describeKey(key)} records \`${JSON.stringify(f)}\`, which is not a form from the closed list with a positive \`matches\`.`,
            `use one of ${FORMS.join(", ")}.`,
          ),
        );
      }
    }
    const entry = { site, counts: new Map(), formLines: new Map(), guards: [], lines: [] };
    if (key.job !== undefined) {
      const wf = workflows.get(key.file);
      const st = findStep(wf, key);
      if (!st) {
        const gone = !filesPresent.has(key.file) ? "file" : wf?.jobs[key.job] ? "step" : "job";
        stale(
          key.file,
          null,
          `the site ${describeKey(key)} names a ${gone} that no longer exists.`,
        );
        continue;
      }
      stepSites.set(`${key.file}\u0000${key.job}\u0000${st.index}`, { ...entry, st });
    } else if (!filesPresent.has(key.file)) {
      stale(key.file, null, `the file site ${key.file} no longer exists.`);
    } else {
      fileSites.set(key.file, entry);
    }
  }

  const pool = new Map();
  notSites.forEach((n, i) => {
    const k = `${n.file}\u0000${normalize(n.text)}`;
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(i);
  });
  const used = new Set();
  const notSiteLines = new Map();
  const takeNotSite = (o) => {
    const k = `${o.file}\u0000${o.text}`;
    const list = pool.get(k);
    if (!list?.length) return false;
    used.add(list.shift());
    notSiteLines.set(k, [...(notSiteLines.get(k) ?? []), o.line]);
    return true;
  };

  const jobRuns = new Map();
  for (const { site, st } of stepSites.values()) {
    const k = `${site.key.file}\u0000${site.key.job}`;
    if (!jobRuns.has(k)) jobRuns.set(k, new Set());
    jobRuns.get(k).add(st.index);
  }
  for (const [k, steps] of jobRuns) {
    const [file, job] = k.split("\u0000");
    jobRuns.set(k, runSteps(workflows.get(file), job, found, steps));
  }

  const checked = checkRegions({ checks, sites, files, workflows, report });
  failures.push(...checked.failures);

  for (const o of found) {
    if (checked.lines.has(`${o.file}\u0000${o.line}`)) continue;
    const inStep = o.step !== null && o.step !== undefined;
    const ss = inStep ? stepSites.get(`${o.file}\u0000${o.job}\u0000${o.step}`) : null;
    if (ss) {
      ss.lines.push(o.line);
      if (o.forms.length) countForms(ss, o, failures);
      else if (!o.companion && !keepsKitVersion(o)) {
        failures.push(
          failure(
            o.file,
            o.line,
            "unknown form",
            `\`${o.text}\` sits in the site ${describeKey(ss.site.key)} and shows ${o.indicators.join(", ")}, but matches none of the forms or companion lines (a bin= output, a printf shim, its chmod, a --version run, each alone on its line).`,
            `move the line out of the install step, or change it to a recorded form.`,
          ),
        );
      }
      continue;
    }
    const runsHere = jobRuns.get(`${o.file}\u0000${o.job}`);
    const runKinds = o.runs.filter((r) => r !== "path" || runsHere);
    if (inStep && runKinds.length && (runsHere || runKinds.some((r) => r !== "command"))) {
      const key = o.stepKey;
      const owners = [...stepSites.values()]
        .map((s) => s.site)
        .filter((s) => s.key.file === o.file && s.key.job === o.job && s.runs?.includes(key));
      const bins = runKinds.filter((r) => r.startsWith("bin:")).map((r) => r.slice(4));
      const bound = owners.length > 0 && bins.every((id) => owners.some((s) => s.key.step === id));
      if (!bound) {
        failures.push(
          failure(
            o.file,
            o.line,
            "run unbound",
            `step ${key} of job ${o.job} runs what a site installed (${runKinds.map(describeRun).join(", ")}), but no site in job ${o.job} lists it in \`runs\`${bins.length ? ` under step ${bins.join(", ")}` : ""}.`,
            `add "${key}" to the \`runs\` of the site whose output it reads, or, if it obtains the CLI itself, list it as a site.`,
          ),
        );
      }
      if (onlyRuns(o)) continue;
    }
    const fs = inStep ? null : fileSites.get(o.file);
    if (takeNotSite(o)) continue;
    if (fs) {
      fs.lines.push(o.line);
      if (o.forms.length) countForms(fs, o, failures);
      else {
        failures.push(
          failure(
            o.file,
            o.line,
            "unknown form",
            `\`${o.text}\` is in the file site ${o.file} and shows ${o.indicators.join(", ")}, but matches no form, and no notSites entry holds its text.`,
            `if it runs nothing, add a notSites entry with this file, this text and the reason; if it obtains or runs the CLI, record its form on the site.`,
          ),
        );
      }
      continue;
    }
    failures.push(
      failure(
        o.file,
        o.line,
        "indicator unclassified",
        `\`${o.text}\` shows ${o.indicators.join(", ")}, and no entry in ${INVENTORY} accounts for it.`,
        FIX.unclassified(o.file),
      ),
    );
  }

  for (const entry of [...stepSites.values(), ...fileSites.values()]) {
    const { site } = entry;
    const name = describeKey(site.key);
    const wf = workflows.get(site.key.file);
    const where = { file: site.key.file, line: entry.st?.first ?? null };
    const forms = site.forms ?? [];
    if (forms.length && forms.every((f) => !entry.counts.get(f.form))) {
      stale(
        where.file,
        where.line,
        `the site ${name} holds none of its recorded forms (${forms.map((f) => f.form).join(", ")}).`,
      );
    } else {
      for (const f of forms) {
        const n = entry.counts.get(f.form) ?? 0;
        if (n !== f.matches) {
          failures.push(
            failure(
              where.file,
              where.line,
              "count differs",
              `the site ${name} records ${f.matches} match${f.matches === 1 ? "" : "es"} of the form ${f.form}; the tree has ${n}.`,
              `if the change is intended, set "matches" to ${n} in the entry; otherwise restore the line.`,
            ),
          );
        }
      }
    }
    for (const f of forms.filter((x) => x.form === "git-archive")) {
      for (const g of entry.guards) {
        if (g.guard !== (f.guard ?? null)) {
          failures.push(
            failure(
              where.file,
              g.line,
              "guard changed",
              `the git archive variant of ${name} runs under \`${g.guard}\`; the entry records \`${f.guard}\`.`,
              `restore the guard, or, after review, record the new one in the entry's "guard".`,
            ),
          );
        }
      }
    }
    const detected = jobRuns.get(`${site.key.file}\u0000${site.key.job}`) ?? new Map();
    let runsBroken = false;
    if (site.key.job !== undefined) {
      const recorded = JSON.stringify(sortKeys(site.condition ?? {}));
      const condition = JSON.stringify(sortKeys(conditionOf(wf, site.key)));
      if (recorded !== condition) {
        failures.push(
          failure(
            where.file,
            where.line,
            "guard changed",
            `the site ${name} runs under the condition ${condition}; the entry records ${recorded}.`,
            `restore the condition, or, after review, record the new one in the entry's "condition".`,
          ),
        );
      }
      for (const r of site.runs ?? []) {
        const d = detected.get(r);
        if (d && [...d.runs].some((k) => !k.startsWith("bin:") || k === `bin:${site.key.step}`)) {
          continue;
        }
        runsBroken = true;
        failures.push(
          failure(
            where.file,
            d?.first ?? where.line,
            "run unbound",
            `the site ${name} lists the run \`${r}\`, but that step ${d ? "no longer reads this site's output" : "no longer exists or no longer reads steps.<id>.outputs.bin, writes $GITHUB_PATH, runs agent-kit or runs the installed tree"}.`,
            `remove "${r}" from the site's runs, or restore the step; if you renamed the step, change the run to its new id or name.`,
          ),
        );
      }
    }
    // A run that does not bind changes what the profile rules see, so the
    // profile is compared only once the runs are right.
    const ownRuns = new Map([...detected].filter(([k]) => (site.runs ?? []).includes(k)));
    const [profile, why] = workOutProfile(site, wf, ownRuns);
    if (!runsBroken && PROFILES.includes(site.profile) && profile !== site.profile) {
      failures.push(
        failure(
          where.file,
          where.line,
          "profile differs",
          `the site ${name} records the profile ${site.profile}, but the rules work out ${profile}: ${why}.`,
          `record "profile": "${profile}", or change the site so the recorded profile holds.`,
        ),
      );
    }
    failures.push(...checkException(site, version, where));
    failures.push(...checkOnResolver(entry));
    failures.push(...checkResolver(entry, files, where, report));
    if (entry.st && (site.forms ?? []).some((f) => Object.hasOwn(f, "resolver"))) {
      const text = files.find((x) => x.path === site.key.file)?.text ?? "";
      failures.push(...credentialProblems(entry, wf, text, found, earlier));
    }
    if (entry.st && site.profile === "confidential publisher") {
      const text = files.find((x) => x.path === site.key.file)?.text ?? "";
      for (const p of publisherJobProblems(text, site.key.job, checkNames)) {
        failures.push(
          failure(
            where.file,
            where.line,
            `publisher job rule ${p.rule}`,
            `the job of site ${name} breaks rule ${p.rule} of a confidential publisher job: ${p.message}.`,
            "change the job so it keeps the six rules (docs/design/cli-resolver.md).",
          ),
        );
      }
    }
    const lines = [...new Set(entry.lines)].sort((a, b) => a - b);
    report.push(`site ${name} [${site.profile}] lines ${lines.join(", ") || "none"}`);
  }

  failures.push(...listProblems(earlier, credentialList));
  notSites.forEach((n, i) => {
    if (typeof n.reason !== "string" || n.reason.trim() === "") {
      stale(
        n.file ?? INVENTORY,
        null,
        `the notSites entry \`${n.text}\` in ${n.file} has no reason.`,
        `give it a "reason".`,
      );
    }
    if (!used.has(i)) {
      stale(
        n.file ?? INVENTORY,
        null,
        `${n.file} no longer holds a line \`${n.text}\` with an indicator, which a notSites entry records.`,
        FIX.staleText,
      );
    }
  });
  for (const [k, lines] of notSiteLines) {
    const [file, text] = k.split("\u0000");
    report.push(`not a site ${file} lines ${lines.join(", ")}: ${text}`);
  }
  const counts = PROFILES.map((p) => `${p} ${sites.filter((s) => s.profile === p).length}`);
  report.push(
    `totals: ${sites.length} sites in ${new Set(sites.map((s) => s.key?.file)).size} files (${counts.join(", ")}); ${sites.filter((s) => isMapping(s.exception)).length} exceptions; ${notSites.length} not-site entries; ${found.length} indicator lines`,
  );
  return { failures, report, found };
}

function sortKeys(o) {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * The tag of `--version <tag>` or `--version=<tag>`, or null. Any other
 * argument throws: a mistyped flag must not pass as an ordinary run, and
 * `node --test` passes the file none.
 */
export function versionArg(argv) {
  let tag = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--version") tag = argv[++i] ?? "";
    else if (a.startsWith("--version=")) tag = a.slice("--version=".length);
    else {
      throw new Error(`\`${a}\` is not understood: write --version <tag> or --version=<tag>.`);
    }
  }
  if (tag !== null && !isReleaseTag(tag.startsWith("v") ? tag : `v${tag}`)) {
    throw new Error(`--version takes a Release line tag such as v1.0.0-rc.1, not \`${tag}\`.`);
  }
  return tag;
}

function trackedFiles() {
  return execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((p) => p && !skipped(p))
    .map((path) => {
      try {
        return { path, text: readFileSync(join(ROOT, path), "utf8") };
      } catch {
        return { path, text: "" };
      }
    });
}

describe("the CLI install sites at this tree", () => {
  it("match the inventory", (t) => {
    const tag = versionArg(process.argv.slice(2));
    const inventory = JSON.parse(readFileSync(join(ROOT, INVENTORY), "utf8"));
    const packageVersion = JSON.parse(readFileSync(join(ROOT, "cli/package.json"), "utf8")).version;
    const version = tag ? tag.replace(/^v/, "") : packageVersion;
    t.diagnostic(
      `exception expiries compared with ${version} (${tag ? "from --version" : "the version in cli/package.json"})`,
    );
    const { failures, report } = check({
      files: trackedFiles(),
      inventory,
      packageVersion,
      version,
    });
    for (const line of report) t.diagnostic(line);
    assert.deepEqual(failures.map(formatFailure), []);
  });

  it("hold 11 exceptions, and report 27 forms on the resolver with profile, region and identity", () => {
    const inventory = JSON.parse(readFileSync(join(ROOT, INVENTORY), "utf8"));
    const packageVersion = JSON.parse(readFileSync(join(ROOT, "cli/package.json"), "utf8")).version;
    const reasons = {};
    for (const site of inventory.sites) {
      if (site.exception === "none") continue;
      const why = site.exception.reason;
      reasons[why] = (reasons[why] ?? 0) + 1;
    }
    assert.deepEqual(reasons, {
      "the git-archive form is not on the resolver yet": 10,
      "a maintainer's wizard no workflow starts; its version is the tag it tests": 1,
    });
    const onResolver = inventory.sites.filter((s) => s.forms.some((f) => f.resolver));
    const none = onResolver.filter((s) => s.exception === "none");
    assert.equal(onResolver.length, 27);
    assert.deepEqual(
      none.map((s) => `${s.profile}: ${s.reason}`).sort(),
      [
        ...["confidential publisher", "execution"].map(
          (p) =>
            `${p}: its one identity form, the fetch of an approved release, is on the resolver`,
        ),
        "execution: its one identity form, the pin, is on the resolver",
        ...Array(14).fill(
          "operational records: its one identity form, the pin, is on the resolver",
        ),
      ].sort(),
    );
    assert.deepEqual(
      none.filter((s) => s.profile === "execution").map((s) => s.key.file),
      [
        ".github/workflows/deep-scan-reusable.yml",
        ".github/workflows/security-confidential-reusable.yml",
      ],
    );
    const { report } = check({ files: trackedFiles(), inventory, packageVersion });
    const lines = report.filter((l) => l.startsWith("resolver "));
    assert.equal(lines.length, 27);
    for (const line of lines) {
      assert.match(
        line,
        new RegExp(
          `^resolver \\S+, job \\S+, step .+ \\[(confidential publisher|execution|operational records)\\] region [a-z-]+: @mnaimfaizy/agent-kit@${packageVersion.replaceAll(".", "\\.")}$`,
        ),
      );
    }
  });
});

const V = "9.8.7-beta.3";
const EX = { reason: "not on the resolver yet", owner: "example-owner", expires: "9.8.7-rc.1" };

const REUSABLE = `name: run
on:
  workflow_call:
    inputs:
      hosts:
        description: "Hosts; listing one that takes npm publish accepts the risk."
        type: string
jobs:
  launch:
    if: \${{ !inputs.kill_switch }}
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@0000000000000000000000000000000000000000
        with:
          persist-credentials: false
      - name: Install the CLI
        id: cli
        env:
          KIT_REPOSITORY: \${{ github.repository == 'example/kit' }}
          TRUSTED_SHA: \${{ github.sha }}
        run: |
          set -euo pipefail
          prefix="$RUNNER_TEMP/kit"
          if [ "\${KIT_REPOSITORY:-false}" = true ]; then
            # The trusted commit's cli/, never the working tree.
            git archive "$TRUSTED_SHA" -- cli | tar -x -C "$prefix/src"
            printf '#!/usr/bin/env bash\\nexec node %q "$@"\\n' "$prefix/src/cli/bin/agent-kit.mjs" > "$prefix/bin/agent-kit"
            chmod 755 "$prefix/bin/agent-kit"
            echo "bin=$prefix/bin/agent-kit" >> "$GITHUB_OUTPUT"
            exit 0
          fi
          # generated:cli-resolver:run-cli
          cd "$RUNNER_TEMP"
          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \\
            "@mnaimfaizy/agent-kit@${V}"
          # /generated:cli-resolver:run-cli
          echo "bin=$prefix/bin/agent-kit" >> "$GITHUB_OUTPUT"
          "$prefix/bin/agent-kit" --version
      - name: Run it
        id: launch
        env:
          AGENT_KIT: \${{ steps.cli.outputs.bin }}
        run: |
          "$AGENT_KIT" stage implement
`;

const RECORD = `name: rec
on:
  workflow_dispatch:
jobs:
  record:
    if: \${{ always() }}
    runs-on: ubuntu-latest
    permissions:
      statuses: read
    steps:
      - name: Install the pinned CLI
        continue-on-error: true
        run: |
          # generated:cli-resolver:rec-record
          npm install --global --prefix "$RUNNER_TEMP/kit" --ignore-scripts --no-audit --no-fund \\
            "@mnaimfaizy/agent-kit@${V}"
          # /generated:cli-resolver:rec-record
      - name: Write the Run Record
        env:
          AGENT_KIT_RECORDS_TOKEN: \${{ secrets.AGENT_KIT_RECORDS_TOKEN }}
        run: |
          node "$RUNNER_TEMP/kit/lib/node_modules/@mnaimfaizy/agent-kit/src/factory/records/main.mjs"
`;

const BASE = {
  "cli/package.json": `{\n  "name": "@mnaimfaizy/agent-kit",\n  "version": "${V}"\n}\n`,
  ".github/workflows/run-reusable.yml": REUSABLE,
  ".github/workflows/rec.yml": RECORD,
  "scripts/tool.py": `CLI = ROOT / "cli" / "bin" / "agent-kit.mjs"\nprint("run node cli/bin/agent-kit.mjs pr open")\n`,
  "cli/src/hint.mjs": `// npx @mnaimfaizy/agent-kit in a comment is skipped\nexport const hint = "run npx @mnaimfaizy/agent-kit doctor";\n`,
};

const baseInventory = () =>
  structuredClone({
    sites: [
      {
        key: { file: ".github/workflows/rec.yml", job: "record", step: "Install the pinned CLI" },
        profile: "operational records",
        condition: { job: "${{ always() }}" },
        forms: [{ form: "registry-pin", matches: 1, resolver: "rec-record" }],
        runs: ["Write the Run Record"],
        exception: "none",
        reason: "its one identity form is on the resolver",
      },
      {
        key: { file: ".github/workflows/run-reusable.yml", job: "launch", step: "cli" },
        profile: "execution",
        condition: { job: "${{ !inputs.kill_switch }}" },
        forms: [
          { form: "git-archive", matches: 1, guard: "github.repository == 'example/kit'" },
          { form: "registry-pin", matches: 1, resolver: "run-cli" },
        ],
        runs: ["launch"],
        exception: { ...EX, reason: "the git-archive form is not on the resolver yet" },
      },
      {
        key: { file: "scripts/tool.py" },
        profile: "internal",
        forms: [{ form: "source", matches: 1 }],
        exception: "none",
        reason: "runs the CLI's source from a checkout",
      },
    ],
    notSites: [
      {
        file: ".github/workflows/run-reusable.yml",
        text: 'description: "Hosts; listing one that takes npm publish accepts the risk."',
        reason: "an input description",
      },
      {
        file: "cli/package.json",
        text: '"name": "@mnaimfaizy/agent-kit",',
        reason: "package metadata",
      },
      {
        file: "cli/src/hint.mjs",
        text: 'export const hint = "run npx @mnaimfaizy/agent-kit doctor";',
        reason: "guidance the CLI prints",
      },
      {
        file: "scripts/tool.py",
        text: 'print("run node cli/bin/agent-kit.mjs pr open")',
        reason: "guidance the script prints",
      },
    ],
  });

function tree(changes = {}) {
  return Object.entries({ ...BASE, ...changes })
    .filter(([, text]) => text !== null)
    .map(([path, text]) => ({ path, text }));
}

function verify(
  files,
  inventory = baseInventory(),
  { packageVersion = V, version = packageVersion, credentialList = [] } = {},
) {
  return check({ files, inventory, packageVersion, version, credentialList });
}

const edit = (path, from, to) => {
  assert.ok(BASE[path].includes(from), `the fixture ${path} holds \`${from}\``);
  return { [path]: BASE[path].replace(from, to) };
};
const addStep = (step) =>
  edit(
    ".github/workflows/run-reusable.yml",
    "      - name: Run it\n",
    `${step}      - name: Run it\n`,
  );

function assertFails(result, reason, where) {
  const hits = result.failures.filter((f) => f.reason === reason && (!where || f.file === where));
  assert.ok(
    hits.length > 0,
    `expected "${reason}"${where ? ` in ${where}` : ""}, got:\n${result.failures.map(formatFailure).join("\n") || "no failure"}`,
  );
  return hits;
}

describe("the detector, on fixtures", () => {
  it("passes the fixture tree", () => {
    assert.deepEqual(verify(tree()).failures.map(formatFailure), []);
  });

  it("still passes after lines move", () => {
    const moved = {
      ".github/workflows/run-reusable.yml": REUSABLE.replace(
        "jobs:\n",
        "\n# A note.\n\njobs:\n",
      ).replace(
        "      - uses: actions/checkout",
        "      - name: Say hello\n        run: echo hello\n      - uses: actions/checkout",
      ),
      "cli/src/hint.mjs": `\n\n${BASE["cli/src/hint.mjs"]}`,
      "scripts/tool.py": `import os\n\n${BASE["scripts/tool.py"]}`,
    };
    assert.deepEqual(verify(tree(moved)).failures.map(formatFailure), []);
  });

  it("still passes after a release pin bump", () => {
    const next = "9.8.7-beta.4";
    const bumped = Object.fromEntries(
      Object.entries(BASE).map(([p, t]) => [p, t.split(V).join(next)]),
    );
    assert.deepEqual(
      verify(tree(bumped), baseInventory(), { packageVersion: next }).failures.map(formatFailure),
      [],
    );
  });

  it("names the file, the line, the reason and what to do", () => {
    const result = verify(
      tree({ "scripts/new.sh": "#!/usr/bin/env bash\nnpx @mnaimfaizy/agent-kit doctor\n" }),
    );
    const [f] = assertFails(result, "indicator unclassified", "scripts/new.sh");
    assert.match(
      formatFailure(f),
      /^scripts\/new\.sh:2: indicator unclassified: .*npx @mnaimfaizy\/agent-kit doctor.* To fix: .*notSites entry/,
    );
  });

  describe("an unclassified indicator", () => {
    const cases = {
      "in a new workflow step": {
        ".github/workflows/other.yml":
          "on: push\njobs:\n  go:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm install --global @mnaimfaizy/agent-kit@1.2.3\n",
      },
      "in a new script": {
        "scripts/new.sh": "#!/usr/bin/env bash\nnpx @mnaimfaizy/agent-kit doctor\n",
      },
      "in a new Dockerfile": { "docker/kit.Dockerfile": "FROM scratch\nCOPY cli /kit/cli\n" },
      "a path install of cli": { "scripts/a.sh": 'npm install "$GITHUB_WORKSPACE/cli"\n' },
      "a github: spec": { "scripts/a.sh": "npm i github:example/kit\n" },
      "a .tgz install": { "scripts/a.sh": "npm install ./pkg/kit-1.2.3.tgz\n" },
      "cd cli && npm install -g .": { "scripts/a.sh": "cd cli && npm install -g .\n" },
      "an install of ./cli split over two lines": {
        "scripts/a.sh": "npm install --no-audit \\\n  ./cli\n",
      },
      "an install after a comment that ends in \\": {
        "scripts/a.sh": "# a note \\\nnpm install ./cli\n",
      },
      "an install in a case arm that starts with *": {
        "scripts/a.sh": 'case "$x" in\n  *) npm install ./cli ;;\nesac\n',
      },
    };
    for (const [name, files] of Object.entries(cases)) {
      it(name, () => {
        const [path] = Object.keys(files);
        assertFails(verify(tree(files)), "indicator unclassified", path);
      });
    }

    it("joins a split line and reports it at its first line", () => {
      const [f] = assertFails(
        verify(tree({ "scripts/a.sh": "echo hi\nnpm install --no-audit \\\n  ./cli\n" })),
        "indicator unclassified",
      );
      assert.equal(f.line, 2);
      assert.match(f.message, /npm install --no-audit \.\/cli/);
    });

    it("a guidance line replaced by an install, though the file's matches stay the same", () => {
      const files = edit(
        "cli/src/hint.mjs",
        'export const hint = "run npx @mnaimfaizy/agent-kit doctor";',
        'execSync("npm install --global @mnaimfaizy/agent-kit@latest");',
      );
      const result = verify(tree(files));
      assert.equal(result.found.filter((o) => o.file === "cli/src/hint.mjs").length, 1);
      assertFails(result, "indicator unclassified", "cli/src/hint.mjs");
    });

    it("an indicator moved to an unlisted file, though the total stays the same", () => {
      const line = 'export const hint = "run npx @mnaimfaizy/agent-kit doctor";\n';
      const result = verify(
        tree({ "cli/src/hint.mjs": "export const hint = null;\n", "cli/src/other.mjs": line }),
      );
      assert.equal(result.found.length, verify(tree()).found.length);
      assertFails(result, "indicator unclassified", "cli/src/other.mjs");
      assertFails(result, "stale entry", "cli/src/hint.mjs");
    });
  });

  it("a bare agent-kit run after a $GITHUB_PATH write, in a step that is not a listed run", () => {
    const files = addStep(
      '      - name: Put it on the path\n        run: |\n          echo "$RUNNER_TEMP/kit/bin" >> "$GITHUB_PATH"\n          agent-kit doctor\n',
    );
    assertFails(verify(tree(files)), "run unbound");
  });

  it("a listed registry-pin changed to @latest", () => {
    const files = edit(
      ".github/workflows/run-reusable.yml",
      `"@mnaimfaizy/agent-kit@${V}"`,
      '"@mnaimfaizy/agent-kit@latest"',
    );
    const hits = assertFails(verify(tree(files)), "unknown form");
    assert.match(hits[0].message, /registry-unpinned/);
  });

  it("an unknown form", () => {
    const files = edit(
      ".github/workflows/run-reusable.yml",
      '          "$prefix/bin/agent-kit" --version\n',
      '          "$prefix/bin/agent-kit" --version\n          npx @mnaimfaizy/agent-kit doctor\n',
    );
    assertFails(verify(tree(files)), "unknown form");
  });

  it("an indicator in a site step that is no companion line", () => {
    const files = edit(
      ".github/workflows/run-reusable.yml",
      "          exit 0\n",
      '          echo "installed @mnaimfaizy/agent-kit"\n          exit 0\n',
    );
    assertFails(verify(tree(files)), "unknown form");
  });

  it("a count one higher", () => {
    const files = edit(
      ".github/workflows/run-reusable.yml",
      "            exit 0\n",
      '            git archive "$TRUSTED_SHA" -- cli | tar -x -C "$prefix/again"\n            exit 0\n',
    );
    const hits = assertFails(verify(tree(files)), "count differs");
    assert.match(hits[0].message, /git-archive; the tree has 2/);
  });

  it("a count one lower", () => {
    const inventory = baseInventory();
    inventory.sites[1].forms[1].matches = 2;
    const hits = assertFails(verify(tree(), inventory), "count differs");
    assert.match(hits[0].message, /records 2 matches of the form registry-pin; the tree has 1/);
  });

  it("a stale entry", () => {
    assertFails(
      verify(tree({ "cli/src/hint.mjs": "export const hint = null;\n" })),
      "stale entry",
      "cli/src/hint.mjs",
    );
    assertFails(verify(tree({ "scripts/tool.py": null })), "stale entry", "scripts/tool.py");
    const inventory = baseInventory();
    inventory.sites[2].forms = [{ form: "registry-exec", matches: 1 }];
    inventory.sites[2].exception = EX;
    assertFails(verify(tree(), inventory), "stale entry", "scripts/tool.py");
  });

  it("a moved step fails as stale and as unclassified", () => {
    const step = /      - name: Install the CLI\n[\s\S]*?(?=      - name: Run it\n)/.exec(
      REUSABLE,
    )[0];
    const files = {
      ".github/workflows/run-reusable.yml": REUSABLE.replace(step, ""),
      ".github/workflows/other.yml": `on: push\njobs:\n  go:\n    runs-on: ubuntu-latest\n    steps:\n${step}`,
    };
    const result = verify(tree(files));
    assertFails(result, "stale entry", ".github/workflows/run-reusable.yml");
    assertFails(result, "indicator unclassified", ".github/workflows/other.yml");
  });

  it("a changed guard", () => {
    const files = edit(
      ".github/workflows/run-reusable.yml",
      "github.repository == 'example/kit'",
      "github.repository_owner == 'example'",
    );
    const hits = assertFails(verify(tree(files)), "guard changed");
    assert.match(hits[0].message, /github\.repository_owner == 'example'/);
  });

  it("a changed condition", () => {
    const files = edit(".github/workflows/rec.yml", "if: ${{ always() }}", "if: ${{ success() }}");
    assertFails(verify(tree(files)), "guard changed", ".github/workflows/rec.yml");
  });

  it("an unbound run", () => {
    const files = addStep(
      "      - name: Again\n        env:\n          AGENT_KIT: ${{ steps.cli.outputs.bin }}\n        run: '\"$AGENT_KIT\" doctor'\n",
    );
    const hits = assertFails(verify(tree(files)), "run unbound");
    assert.match(hits[0].message, /step Again of job launch/);
  });

  it("a listed run that no longer runs the site's install", () => {
    const files = edit(
      ".github/workflows/rec.yml",
      'node "$RUNNER_TEMP/kit/lib/node_modules/@mnaimfaizy/agent-kit/src/factory/records/main.mjs"',
      "echo no record",
    );
    assertFails(verify(tree(files)), "run unbound", ".github/workflows/rec.yml");
  });

  it("a wrong profile", () => {
    const inventory = baseInventory();
    inventory.sites[0].profile = "execution";
    assertFails(verify(tree(), inventory), "profile differs", ".github/workflows/rec.yml");
    const files = edit(
      ".github/workflows/rec.yml",
      "    steps:\n",
      "    steps:\n      - uses: actions/checkout@0000000000000000000000000000000000000000\n",
    );
    const hits = assertFails(verify(tree(files)), "profile differs", ".github/workflows/rec.yml");
    assert.match(hits[0].message, /work out internal/);
    const publisher = edit(
      ".github/workflows/rec.yml",
      "      statuses: read\n",
      "      statuses: read\n      id-token: write\n",
    );
    assert.match(
      assertFails(verify(tree(publisher)), "profile differs")[0].message,
      /work out publisher/,
    );
  });

  it("a registry exec chained after the installed-tree run on the same line", () => {
    const files = edit(
      ".github/workflows/rec.yml",
      'src/factory/records/main.mjs"\n',
      'src/factory/records/main.mjs" \\\n            || npx --yes "@mnaimfaizy/agent-kit@latest" records\n',
    );
    assertFails(verify(tree(files)), "indicator unclassified", ".github/workflows/rec.yml");
  });

  it("a guard test inverted, or given another default, or closed before the archive", () => {
    const test = 'if [ "\${KIT_REPOSITORY:-false}" = true ]; then';
    for (const to of [
      'if [ "\${KIT_REPOSITORY:-false}" != true ]; then',
      'if [ "\${KIT_REPOSITORY:-true}" = true ]; then',
      'if [ "\${KIT_REPOSITORY:-false}" = true ] || true; then',
    ]) {
      const files = edit(".github/workflows/run-reusable.yml", test, to);
      assertFails(verify(tree(files)), "guard changed", ".github/workflows/run-reusable.yml");
    }
    for (const after of ["          if true; then\n", ""]) {
      const moved = edit(
        ".github/workflows/run-reusable.yml",
        `${test}\n`,
        `${test}\n            echo trusted\n          fi\n${after}`,
      );
      assertFails(verify(tree(moved)), "guard changed", ".github/workflows/run-reusable.yml");
    }
  });

  it("an install with an option before its verb, and a JSON-form COPY of cli", () => {
    for (const line of ["npm -g install ./cli", "npm --global install ./cli"]) {
      assertFails(verify(tree({ "scripts/a.sh": `${line}\n` })), "indicator unclassified");
    }
    assertFails(
      verify(tree({ "docker/kit.Dockerfile": 'FROM scratch\nCOPY ["cli", "/app/cli"]\n' })),
      "indicator unclassified",
      "docker/kit.Dockerfile",
    );
  });

  it("a --version line that also runs the CLI is no companion", () => {
    const files = edit(
      ".github/workflows/run-reusable.yml",
      '          "$prefix/bin/agent-kit" --version\n',
      '          "$prefix/bin/agent-kit" --version && "$prefix/bin/agent-kit" stage implement\n',
    );
    assertFails(verify(tree(files)), "unknown form", ".github/workflows/run-reusable.yml");
  });

  it("the version kept in a file is a companion in the one job that writes the facts", () => {
    const real = trackedFiles();
    const inventory = JSON.parse(readFileSync(join(ROOT, INVENTORY), "utf8"));
    const packageVersion = JSON.parse(readFileSync(join(ROOT, "cli/package.json"), "utf8")).version;
    const { file, line } = KIT_VERSION;
    const plain = '"$prefix/bin/agent-kit" --version\n';
    const text = real.find((f) => f.path === file).text;
    assert.equal(text.split(`${line}\n`).length, 2);
    assert.equal(text.split(plain).length, 2, "the audit job's own");
    const reasons = (changed, path = file) => {
      const files = real.map((f) => (f.path === path ? { ...f, text: changed } : f));
      const { failures } = check({ files, inventory, packageVersion });
      return [...new Set(failures.map((f) => f.reason))].filter((r) => r === "unknown form");
    };
    assert.deepEqual(reasons(text), []);
    for (const [label, changed] of [
      ["in the audit job", text.replace(plain, `${line}\n`)],
      ["to another file", text.replace(line, line.replace("kit-version", "version"))],
      ["appended", text.replace(line, line.replace(" > ", " >> "))],
      ["with more on its line", text.replace(line, `${line}; true`)],
      ["with stderr", text.replace(line, `${line} 2>&1`)],
    ]) {
      assert.notEqual(changed, text, label);
      assert.deepEqual(reasons(changed), ["unknown form"], label);
    }
    const plan = ".github/workflows/agent-plan-reusable.yml";
    const other = real.find((f) => f.path === plan).text;
    assert.deepEqual(reasons(other.replace(plain, `${line}\n`), plan), ["unknown form"]);
  });

  it("code beside a one-line JavaScript comment is still read", () => {
    for (const text of [
      '/* go */ execSync("npx @mnaimfaizy/agent-kit doctor");\n',
      '/*\n a note\n*/ execSync("npx @mnaimfaizy/agent-kit doctor");\n',
    ]) {
      assertFails(
        verify(tree({ "cli/src/c.mjs": text })),
        "indicator unclassified",
        "cli/src/c.mjs",
      );
    }
  });

  it("a renamed run step fails as unbound, with no profile hint to follow", () => {
    const files = edit(".github/workflows/rec.yml", "name: Write the Run Record", "name: Write it");
    const result = verify(tree(files));
    const hits = assertFails(result, "run unbound", ".github/workflows/rec.yml");
    assert.ok(hits.some((h) => /renamed the step/.test(h.fix)));
    assert.deepEqual(
      result.failures.filter((f) => f.reason === "profile differs"),
      [],
    );
  });

  it("a renamed site step names the rename in its fix", () => {
    const files = edit(
      ".github/workflows/rec.yml",
      "name: Install the pinned CLI",
      "name: Install it",
    );
    const [hit] = assertFails(verify(tree(files)), "stale entry", ".github/workflows/rec.yml");
    assert.match(hit.fix, /renamed its job or step/);
  });

  describe("exceptions", () => {
    const broken = (change) => {
      const inventory = baseInventory();
      change(inventory.sites[1]);
      return verify(tree(), inventory);
    };
    for (const field of ["reason", "owner", "expires"]) {
      it(`a missing ${field} fails`, () => {
        const hits = assertFails(
          broken((s) => delete s.exception[field]),
          "exception broken",
        );
        assert.match(hits[0].message, new RegExp(`no \`${field}\``));
      });
    }
    it("an expiry that does not parse fails", () => {
      assertFails(
        broken((s) => (s.exception.expires = "soon")),
        "exception broken",
      );
    });
    it("an expiry equal to the version in force fails, naming the owner", () => {
      const hits = assertFails(
        broken((s) => (s.exception.expires = V)),
        "exception broken",
      );
      assert.match(hits[0].message, /owned by example-owner, expires at 9\.8\.7-beta\.3/);
    });
    it("an expiry one prerelease above passes", () => {
      assert.deepEqual(
        broken((s) => (s.exception.expires = "9.8.7-beta.4")).failures.map(formatFailure),
        [],
      );
    });
    it("an identity site with exception none fails", () => {
      assertFails(
        broken((s) => (s.exception = "none")),
        "exception broken",
      );
    });
    it("a source site with exception none passes, and fails once it gains a registry-pin form", () => {
      const pin = {
        "scripts/tool.py": `${BASE["scripts/tool.py"]}CMD = "npm install --global @mnaimfaizy/agent-kit@1.2.3"\n`,
      };
      assertFails(verify(tree(pin)), "unknown form", "scripts/tool.py");
      const inventory = baseInventory();
      inventory.sites[2].forms.push({ form: "registry-pin", matches: 1 });
      assertFails(verify(tree(pin), inventory), "exception broken", "scripts/tool.py");
    });
    it("--version compares each expiry with the tag instead, naming each entry and its owner", () => {
      assert.deepEqual(
        verify(tree(), baseInventory(), { version: "9.8.7-beta.9" }).failures.map(formatFailure),
        [],
      );
      const hits = assertFails(
        verify(tree(), baseInventory(), { version: "9.8.7-rc.1" }),
        "exception broken",
      );
      assert.equal(hits.length, 1);
      for (const h of hits)
        assert.match(h.message, /owned by example-owner, expires at 9\.8\.7-rc\.1/);
    });
    it("--version is read in both spellings, and any other spelling is refused", () => {
      assert.equal(versionArg([]), null);
      assert.equal(versionArg(["--version", "v1.0.0-rc.1"]), "v1.0.0-rc.1");
      assert.equal(versionArg(["--version=v1.0.0-rc.1"]), "v1.0.0-rc.1");
      for (const argv of [
        ["-version", "v1.0.0-rc.1"],
        ["--versions", "v1.0.0-rc.1"],
        ["-v", "v1.0.0-rc.1"],
        ["--versoin", "v1.0.0-rc.1"],
        ["v1.0.0-rc.1"],
        ["--version"],
        ["--version", "soon"],
      ]) {
        assert.throws(() => versionArg(argv), /not understood|Release line tag/, argv.join(" "));
      }
    });
    it("the suite reads no clock and no network", () => {
      const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
      for (const bad of [
        "Date" + ".now",
        "new " + "Date",
        "performance" + ".now",
        "fetch" + "(",
        "node:" + "http",
        "node:" + "net",
      ]) {
        assert.ok(!source.includes(bad), `the suite holds ${bad}`);
      }
    });
  });

  describe("what is not a site", () => {
    const quiet = {
      "a Caller's uses": [
        ".github/workflows/caller.yml",
        "on: push\njobs:\n  plan:\n    uses: example/kit/.github/workflows/agent-plan-reusable.yml@v1.2.3\n",
      ],
      "a run of a Kit-owned path": [
        ".github/workflows/sweep.yml",
        "on: push\njobs:\n  s:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node .github/agent-factory/sweep.mjs stage-limits\n      - run: node .github/agent-runtime/thing.mjs\n",
      ],
      "the repository's own dependencies and test runners": [
        "scripts/ci.sh",
        "npm ci --ignore-scripts\nnpx prettier --check .\nnode --test scripts/*.test.mjs\nnpm test\nnpm run test:container\n",
      ],
      "a Harness CLI in a Harness image": [
        "docker/harness.Dockerfile",
        'FROM node\nRUN npm install --global --prefix /opt/agent-kit/cli --no-audit "@example/harness-cli@1.0.0"\nCOPY --from=harness /opt/agent-kit /opt/agent-kit\n',
      ],
      "a Custom harness's install": [
        "cli/src/harness/layer.mjs",
        "const install = `npm install --global --prefix ${CUSTOM_PREFIX} --no-audit ${options}'${npm}'`;\n",
      ],
      "comment lines of each kind": ["scripts/c.sh", "# npm install ./cli\n"],
      "a JavaScript block comment": [
        "cli/src/c.mjs",
        "/**\n * npx @mnaimfaizy/agent-kit doctor\n */\nexport {};\n",
      ],
      "a Markdown page": ["docs/a.md", "npm install ./cli\n"],
      "a test runner on cli/": ["scripts/t.sh", "node --test cli/src/x.test.mjs\n"],
      "an install of a sibling folder": ["scripts/d.sh", "npm install ./tools\n"],
      "a tests/ file": ["tests/a.sh", "npm install ./cli\n"],
      "a fixtures folder": ["scripts/fixtures/a.sh", "npm install ./cli\n"],
      "a test suite": ["scripts/a.test.mjs", "npm install ./cli\n"],
    };
    for (const [name, [path, text]] of Object.entries(quiet)) {
      it(`${name} shows no indicator`, () => {
        const result = verify(tree({ [path]: text }));
        assert.deepEqual(
          result.found.filter((o) => o.file === path),
          [],
        );
        assert.deepEqual(result.failures.map(formatFailure), []);
      });
    }
    it("a YAML comment and a Python comment show no indicator", () => {
      const result = verify(
        tree({
          ".github/workflows/x.yml":
            "on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      # npm install ./cli\n      - run: |\n          # npm install ./cli\n          echo ok\n",
          "scripts/x.py": "# npx @mnaimfaizy/agent-kit\n",
        }),
      );
      assert.deepEqual(result.failures.map(formatFailure), []);
    });
    it("a published approval set is skipped, and the folders beside it are not", () => {
      const path = "7.1.0-beta.1/verifier/scripts/verify-cli-package.mjs";
      const text = "npm install ./cli\n";
      assert.deepEqual(
        verify(tree({ [`release-approvals/${path}`]: text })).failures.map(formatFailure),
        [],
      );
      for (const folder of ["x/release-approvals", "release-approvals-old"]) {
        assertFails(verify(tree({ [`${folder}/${path}`]: text })), "indicator unclassified");
      }
    });
    it("no other prefix is skipped", () => {
      assertFails(
        verify(tree({ "cli/src/c.mjs": " * npx @mnaimfaizy/agent-kit doctor\n" })),
        "indicator unclassified",
      );
      assertFails(
        verify(tree({ "scripts/c.sh": "; npm install ./cli\n" })),
        "indicator unclassified",
      );
    });
    it("text that runs nothing is an indicator a notSites entry accounts for, never a site", () => {
      const result = verify(tree());
      assert.ok(result.found.some((o) => o.file === "cli/package.json"));
      const without = baseInventory();
      without.notSites = without.notSites.filter((n) => n.file !== "cli/package.json");
      assertFails(verify(tree(), without), "indicator unclassified", "cli/package.json");
    });
  });
});

// Written by hand, not taken from the resolver's template, so a change to the
// template shows here as a failure.
const RESOLVED = `name: resolved
on:
  workflow_call:
jobs:
  launch:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@0000000000000000000000000000000000000000
        with:
          persist-credentials: false
      - name: Install the CLI
        id: cli
        env:
          KIT_REPOSITORY: \${{ github.repository == 'example/kit' }}
          TRUSTED_SHA: \${{ github.sha }}
        run: |
          set -euo pipefail
          prefix="$RUNNER_TEMP/kit"
          if [ "\${KIT_REPOSITORY:-false}" = true ]; then
            git archive "$TRUSTED_SHA" -- cli | tar -x -C "$prefix/src"
            exit 0
          fi
          # generated:cli-resolver:fixture-cli
          cd "$RUNNER_TEMP"
          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \\
            "@mnaimfaizy/agent-kit@${V}"
          # /generated:cli-resolver:fixture-cli
          echo "bin=$prefix/bin/agent-kit" >> "$GITHUB_OUTPUT"
      - name: Run it
        id: launch
        env:
          AGENT_KIT: \${{ steps.cli.outputs.bin }}
        run: |
          "$AGENT_KIT" stage plan
`;
const RESOLVED_PATH = ".github/workflows/resolved-reusable.yml";

function resolvedInventory() {
  const inventory = baseInventory();
  inventory.sites.push({
    key: { file: RESOLVED_PATH, job: "launch", step: "cli" },
    profile: "execution",
    condition: {},
    forms: [
      { form: "git-archive", matches: 1, guard: "github.repository == 'example/kit'" },
      { form: "registry-pin", matches: 1, resolver: "fixture-cli" },
    ],
    runs: ["launch"],
    exception: { ...EX, reason: "the git-archive form is not on the resolver yet" },
  });
  return inventory;
}

const resolved = (text = RESOLVED, changes = {}) => tree({ [RESOLVED_PATH]: text, ...changes });
const editResolved = (from, to) => {
  assert.ok(RESOLVED.includes(from), `the fixture holds \`${from}\``);
  return RESOLVED.replace(from, to);
};

describe("a form on the resolver", () => {
  it("passes inside a region that holds the resolver's ordinary pin text", () => {
    assert.deepEqual(verify(resolved(), resolvedInventory()).failures.map(formatFailure), []);
  });

  it("still passes after a release bump moves cli/package.json and the pin together", () => {
    const next = "9.8.7-beta.4";
    const files = resolved(RESOLVED.split(V).join(next), {
      "cli/package.json": BASE["cli/package.json"].split(V).join(next),
      ".github/workflows/run-reusable.yml": REUSABLE.split(V).join(next),
      ".github/workflows/rec.yml": RECORD.split(V).join(next),
    });
    const result = verify(files, resolvedInventory(), { packageVersion: next });
    assert.deepEqual(result.failures.map(formatFailure), []);
  });

  it("fails when only the region's pin moves, or only cli/package.json", () => {
    const pin = verify(
      resolved(editResolved(`agent-kit@${V}"`, `agent-kit@9.8.7-beta.4"`)),
      resolvedInventory(),
    );
    const [hit] = assertFails(pin, "resolver broken", RESOLVED_PATH);
    assert.match(hit.message, /region `fixture-cli` .* differs/);
    const pkg = verify(
      resolved(RESOLVED, {
        "cli/package.json": BASE["cli/package.json"].replace(V, "9.8.7-beta.4"),
      }),
      resolvedInventory(),
    );
    assertFails(pkg, "resolver broken", RESOLVED_PATH);
  });

  it("fails when an edited line inside the region drifts", () => {
    assertFails(
      verify(resolved(editResolved(" --no-fund \\", " \\")), resolvedInventory()),
      "resolver broken",
      RESOLVED_PATH,
    );
  });

  it("fails when the form's line lies outside its region", () => {
    const moved = editResolved(
      `          # generated:cli-resolver:fixture-cli\n          cd "$RUNNER_TEMP"\n          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \\\n`,
      `          cd "$RUNNER_TEMP"\n          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \\\n          # generated:cli-resolver:fixture-cli\n`,
    );
    const hits = assertFails(verify(resolved(moved), resolvedInventory()), "resolver broken");
    assert.ok(
      hits.some((h) => /outside the region/.test(h.message)),
      hits.map(formatFailure).join("\n"),
    );
  });

  it("fails when the region is missing, or its markers are refused", () => {
    const none = RESOLVED.replace(/^ *# \/?generated:cli-resolver:fixture-cli\n/gm, "");
    assert.match(
      assertFails(verify(resolved(none), resolvedInventory()), "resolver broken")[0].message,
      /no region of that name/,
    );
    const typo = editResolved(
      "# /generated:cli-resolver:fixture-cli",
      "# /generated:cli-resolver:fixture_cli",
    );
    assert.match(
      assertFails(verify(resolved(typo), resolvedInventory()), "resolver broken")[0].message,
      /refused: region-markers/,
    );
  });

  it("fails when the region holds approved snapshot text", () => {
    const snapshot = editResolved(
      `          cd "$RUNNER_TEMP"\n          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \\\n            "@mnaimfaizy/agent-kit@${V}"\n`,
      `          cd "$RUNNER_TEMP"\n          node "$verifier/scripts/verify-cli-package.mjs" install --expected "$manifest/manifest.json"\n`,
    );
    assertFails(verify(resolved(snapshot), resolvedInventory()), "resolver broken", RESOLVED_PATH);
  });

  it("needs no exception for a form on the resolver, and still needs one for a form that is not", () => {
    const inventory = resolvedInventory();
    delete inventory.sites.at(-1).exception;
    assert.match(
      assertFails(verify(resolved(), inventory), "exception broken")[0].message,
      /has the identity form git-archive but no exception/,
    );
    const both = resolvedInventory();
    const site = both.sites.at(-1);
    site.forms[0].resolver = "fixture-archive";
    site.exception = "none";
    site.reason = "both forms on the resolver";
    const result = verify(resolved(), both);
    assert.deepEqual(
      result.failures.filter((f) => f.reason === "exception broken"),
      [],
    );
    assert.match(assertFails(result, "resolver broken")[0].message, /no region of that name/);
  });
});

describe("each workflow pin on the resolver, by its site's profile", () => {
  const EXEC_PIN = `          cd "$RUNNER_TEMP"\n          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \\\n            "@mnaimfaizy/agent-kit@${V}"\n`;
  const RECORD_PIN = `          npm install --global --prefix "$RUNNER_TEMP/kit" --ignore-scripts --no-audit --no-fund \\\n            "@mnaimfaizy/agent-kit@${V}"\n`;
  const edit = (path, from, to) => {
    assert.equal(BASE[path].split(from).length, 2, `the fixture holds \`${from}\` once`);
    return tree({ [path]: BASE[path].replace(from, to) });
  };

  it("passes the fixture tree, and reports each region with its profile and identity", () => {
    const result = verify(tree());
    assert.deepEqual(result.failures.map(formatFailure), []);
    assert.deepEqual(
      result.report.filter((l) => l.startsWith("resolver ")),
      [
        `resolver .github/workflows/rec.yml, job record, step Install the pinned CLI [operational records] region rec-record: @mnaimfaizy/agent-kit@${V}`,
        `resolver .github/workflows/run-reusable.yml, job launch, step cli [execution] region run-cli: @mnaimfaizy/agent-kit@${V}`,
      ],
    );
  });

  it("the execution text in a record region fails", () => {
    const hits = assertFails(
      verify(
        edit(
          ".github/workflows/rec.yml",
          RECORD_PIN,
          EXEC_PIN.replace('"$prefix"', '"$RUNNER_TEMP/kit"'),
        ),
      ),
      "resolver broken",
      ".github/workflows/rec.yml",
    );
    assert.match(hits[0].message, /region `rec-record`/);
  });

  it("the record text in an execution region fails", () => {
    const hits = assertFails(
      verify(edit(".github/workflows/run-reusable.yml", EXEC_PIN, RECORD_PIN)),
      "resolver broken",
      ".github/workflows/run-reusable.yml",
    );
    assert.match(hits[0].message, /region `run-cli`/);
  });

  it("a stale pin in one region fails, naming that region alone", () => {
    const result = verify(
      edit(".github/workflows/rec.yml", `agent-kit@${V}"`, `agent-kit@9.8.7-beta.2"`),
    );
    const hits = result.failures.filter((f) => f.reason === "resolver broken");
    assert.equal(hits.length, 1);
    assert.match(hits[0].message, /region `rec-record`/);
  });

  it("a site whose profile has no template fails", () => {
    const inventory = baseInventory();
    inventory.sites[0].profile = "internal";
    assert.match(
      assertFails(verify(tree(), inventory), "resolver broken", ".github/workflows/rec.yml")[0]
        .message,
      /profile `internal` of site .* has no resolver template/,
    );
  });

  for (const [what, exception] of [
    ["with an exception", EX],
    ["with no exception", undefined],
  ]) {
    it(`a new workflow pin ${what} and no resolver fails with "not on the resolver"`, () => {
      const files = tree({
        ".github/workflows/rec.yml": BASE[".github/workflows/rec.yml"]
          .split("\n")
          .filter((l) => !l.includes("generated:cli-resolver"))
          .join("\n"),
      });
      const inventory = baseInventory();
      const site = inventory.sites[0];
      delete site.forms[0].resolver;
      delete site.reason;
      if (exception === undefined) delete site.exception;
      else site.exception = exception;
      const hits = assertFails(
        verify(files, inventory),
        "not on the resolver",
        ".github/workflows/rec.yml",
      );
      assert.equal(hits.length, 1);
      assert.match(hits[0].message, /registry-pin of site .*rec\.yml/);
    });
  }

  it("a git-archive form with no resolver is not refused as off the resolver", () => {
    const result = verify(tree());
    assert.deepEqual(
      result.failures.filter((f) => f.reason === "not on the resolver"),
      [],
    );
  });

  it("a pin outside a workflow is not held to the resolver", () => {
    const inventory = baseInventory();
    inventory.sites.push({
      key: { file: "scripts/wizard.sh" },
      profile: "internal",
      forms: [{ form: "registry-exec", matches: 1 }],
      exception: EX,
    });
    const files = tree({ "scripts/wizard.sh": `npx -y "@mnaimfaizy/agent-kit@${V}" doctor\n` });
    assert.deepEqual(
      verify(files, inventory).failures.filter((f) => f.reason === "not on the resolver"),
      [],
    );
  });
});

const CRED_PATH = ".github/workflows/cred-reusable.yml";
const CRED = `name: cred
on:
  workflow_call:
permissions:
  contents: read
jobs:
  work:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      issues: write
    steps:
      - uses: actions/checkout@0000000000000000000000000000000000000000
        with:
          persist-credentials: false
      - name: Post the status
        id: status
        env:
          GH_TOKEN: \${{ github.token }}
        run: gh issue comment 1 --body started
      - name: Gate
        env:
          GATE_TOKEN: \${{ secrets.GATE_TOKEN }}
          HAS_KEY: \${{ secrets.ANTHROPIC_API_KEY != '' }}
        run: test -n "$GATE_TOKEN"
      - uses: actions/setup-node@0000000000000000000000000000000000000000
      - name: Install the CLI
        id: cli
        run: |
          set -euo pipefail
          prefix="$RUNNER_TEMP/kit"
          # generated:cli-resolver:cred-cli
          cd "$RUNNER_TEMP"
          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \\
            "@mnaimfaizy/agent-kit@${V}"
          # /generated:cli-resolver:cred-cli
          echo "bin=$prefix/bin/agent-kit" >> "$GITHUB_OUTPUT"
      - name: Run it
        id: launch
        env:
          AGENT_KIT: \${{ steps.cli.outputs.bin }}
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
        run: |
          "$AGENT_KIT" stage plan
`;

const credEntry = (step, credentials) => ({ file: CRED_PATH, job: "work", step, credentials });
const CRED_LIST = [
  credEntry("step 1, actions/checkout", [["job token", "uses"]]),
  credEntry("status", [["job token", "env.GH_TOKEN"]]),
  credEntry("Gate", [["secret GATE_TOKEN", "env.GATE_TOKEN"]]),
  credEntry("step 4, actions/setup-node", [["job token", "uses"]]),
];

function credInventory() {
  const inventory = baseInventory();
  inventory.sites.push({
    key: { file: CRED_PATH, job: "work", step: "cli" },
    profile: "execution",
    condition: {},
    forms: [{ form: "registry-pin", matches: 1, resolver: "cred-cli" }],
    runs: ["launch"],
    exception: "none",
    reason: "its one identity form is on the resolver",
  });
  return inventory;
}

/** The rule 5 failures of the fixture tree with `changes`, against `list`. */
function credFailures(changes = {}, list = CRED_LIST) {
  const files = tree({ [CRED_PATH]: CRED, ...changes });
  return verify(files, credInventory(), { credentialList: list }).failures;
}
const credEdit = (from, to) => {
  assert.equal(CRED.split(from).length, 2, `the fixture holds \`${from}\` once`);
  return { [CRED_PATH]: CRED.replace(from, to) };
};
const recEdit = (from, to) => edit(".github/workflows/rec.yml", from, to);
const beforeInstall = (step) =>
  credEdit("      - name: Install the CLI\n", `${step}      - name: Install the CLI\n`);

/** Fails with exactly the reasons given, each at least once, and no other. */
function failsWith(failures, ...reasons) {
  assert.deepEqual(
    [...new Set(failures.map((f) => f.reason))].sort(),
    [...reasons].sort(),
    failures.map(formatFailure).join("\n") || "no failure",
  );
  return failures;
}
const passes = (failures) => assert.deepEqual(failures.map(formatFailure), []);

describe("rule 5: where the text places credentials, in each job that holds a region", () => {
  it("passes the fixture tree, its job token and secrets each listed by step and place", () => {
    passes(credFailures());
  });

  describe("the region's step, and the job around it", () => {
    for (const [name, changes, place] of [
      [
        "a secret in the region's step",
        credEdit(
          "        id: cli\n",
          "        id: cli\n        env:\n          X: ${{ secrets.X }}\n",
        ),
        "credential in the install",
      ],
      [
        "the job token in the region's step's run",
        credEdit(
          '          echo "bin=$prefix',
          '          echo "${{ github.token }}"\n          echo "bin=$prefix',
        ),
        "credential in the install",
      ],
      [
        "a secret in the job's env",
        credEdit(
          "    runs-on: ubuntu-latest\n",
          "    runs-on: ubuntu-latest\n    env:\n      X: ${{ secrets.X }}\n",
        ),
        "credential in the job",
      ],
      [
        "a read-only job token in the job's env",
        credEdit(
          "    runs-on: ubuntu-latest\n",
          "    runs-on: ubuntu-latest\n    env:\n      T: ${{ github.token }}\n",
        ),
        "credential in the job",
      ],
      [
        "a secret in the workflow's env",
        credEdit(
          "permissions:\n  contents: read\njobs:",
          "env:\n  X: ${{ secrets.X }}\npermissions:\n  contents: read\njobs:",
        ),
        "credential in the job",
      ],
      [
        "a secret in container.credentials",
        credEdit(
          "    runs-on: ubuntu-latest\n",
          "    runs-on: ubuntu-latest\n    container:\n      image: node:22\n      credentials:\n        username: x\n        password: ${{ secrets.REGISTRY }}\n",
        ),
        "credential in the job",
      ],
      [
        "a secret in services",
        credEdit(
          "    runs-on: ubuntu-latest\n",
          "    runs-on: ubuntu-latest\n    services:\n      db:\n        image: postgres\n        env:\n          PASSWORD: ${{ secrets.DB }}\n",
        ),
        "credential in the job",
      ],
    ]) {
      it(`${name} fails`, () => {
        const hits = failsWith(credFailures(changes), place);
        assert.ok(hits.every((f) => f.file === CRED_PATH));
      });
    }
  });

  describe("the forms of a secret, read in a new earlier step", () => {
    const step = (env) => `      - name: New\n        env:\n          ${env}\n        run: true\n`;
    for (const [name, env, reason] of [
      ["by dot", "X: ${{ secrets.OTHER }}", "credential not listed"],
      ["by bracket", "X: ${{ secrets['OTHER'] }}", "credential not listed"],
      ["in upper case context", "X: ${{ SECRETS.OTHER }}", "credential not listed"],
      [
        "compared with something other than ''",
        "X: ${{ secrets.OTHER == 'x' }}",
        "credential not listed",
      ],
      [
        "compared with '' and then passed",
        "X: ${{ secrets.OTHER != '' && secrets.OTHER }}",
        "credential not listed",
      ],
      [
        "by toJSON, a reference that names no single secret",
        "X: ${{ toJSON(secrets) }}",
        "model secret before the install",
      ],
      [
        "by a key that is no literal",
        "X: ${{ secrets[inputs.name] }}",
        "model secret before the install",
      ],
      ["a model secret", "X: ${{ secrets.OPENAI_API_KEY }}", "model secret before the install"],
      [
        "a model secret in lower case",
        "X: ${{ secrets.anthropic_api_key }}",
        "model secret before the install",
      ],
      [
        "a model secret by bracket",
        "X: ${{ secrets['Gemini_Api_Key'] }}",
        "model secret before the install",
      ],
      [
        "a model secret by suffix",
        "X: ${{ secrets.AGENT_KIT_DEEP_SCAN_ANTHROPIC_API_KEY }}",
        "model secret before the install",
      ],
      ["an expression with no end", "X: ${{ secrets.OTHER", "credential unreadable"],
    ]) {
      it(`${name} fails`, () => {
        const hits = failsWith(credFailures(beforeInstall(step(env))), reason);
        assert.ok(
          hits.some((f) => /New/.test(f.message)),
          hits.map(formatFailure).join("\n"),
        );
      });
    }

    it("a comparison with '' alone, on either side, is not a secret given", () => {
      passes(credFailures(beforeInstall(step("X: ${{ secrets.OTHER != '' }}"))));
      passes(credFailures(beforeInstall(step("X: ${{ '' == secrets['OTHER'] }}"))));
    });

    it("a name ending in a model secret's name without `_` is not a model secret", () => {
      const failures = failsWith(
        credFailures(beforeInstall(step("X: ${{ secrets.NOTOPENAI_API_KEY }}"))),
        "credential not listed",
      );
      assert.match(failures[0].message, /secret NOTOPENAI_API_KEY/);
    });

    it("a property named secrets or github of another context is no reference", () => {
      passes(
        credFailures(
          beforeInstall(step("X: ${{ inputs.secrets }}-${{ steps.github.outputs.token }}")),
        ),
      );
    });

    for (const [name, body] of [
      ["in `with`", "        with:\n          key: ${{ secrets.OTHER }}\n"],
      ["in `run`", '        run: echo "${{ secrets.OTHER }}"\n'],
    ]) {
      it(`a secret ${name} of a run step or action is read`, () => {
        const text =
          name === "in `run`"
            ? `      - name: New\n${body}`
            : `      - name: New\n        uses: actions/setup-node@0000000000000000000000000000000000000000\n${body}`;
        const failures = failsWith(credFailures(beforeInstall(text)), "credential not listed");
        assert.match(failures[0].message, /secret OTHER/);
      });
    }

    it("a model secret after the install passes, and one moved above it fails", () => {
      passes(credFailures());
      const moved = beforeInstall(
        "      - name: Early\n        env:\n          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}\n        run: true\n",
      );
      failsWith(credFailures(moved), "model secret before the install");
    });
  });

  describe("the forms of the job token", () => {
    const step = (env) => `      - name: New\n        env:\n          ${env}\n        run: true\n`;
    for (const [name, env] of [
      ["github.token", "T: ${{ github.token }}"],
      ["github['token']", "T: ${{ github['token'] }}"],
      ["GITHUB.TOKEN", "T: ${{ GITHUB.TOKEN }}"],
      ["the whole github context", "T: ${{ toJSON(github) }}"],
      ["github with a key that is no literal", "T: ${{ github[inputs.key] }}"],
    ]) {
      it(`${name} in a job that may write needs an entry`, () => {
        const hits = failsWith(credFailures(beforeInstall(step(env))), "credential not listed");
        assert.match(hits[0].message, /job token/);
      });
    }

    it("another property of github is no job token", () => {
      passes(credFailures(beforeInstall(step("T: ${{ github.sha }}-${{ github.event.token }}"))));
    });

    for (const action of ["actions/checkout", "actions/setup-node", "Actions/Setup-Node"]) {
      it(`${action} takes the job token by default, so a new one needs an entry`, () => {
        const text = `      - uses: ${action}@0000000000000000000000000000000000000000\n        with:\n          persist-credentials: false\n`;
        const hits = failsWith(credFailures(beforeInstall(text)), "credential not listed");
        assert.match(hits[0].message, /step 5, actions\/(checkout|setup-node)/);
      });
    }

    it("another action before the install, in a job that may write, fails", () => {
      const text = "      - uses: actions/github-script@0000000000000000000000000000000000000000\n";
      failsWith(credFailures(beforeInstall(text)), "action may take the token");
      const local = "      - uses: ./.github/actions/local\n";
      failsWith(credFailures(beforeInstall(local)), "action may take the token");
    });

    it("another action before the install, in a read-only job, passes", () => {
      const readOnly = {
        ...credEdit("      contents: read\n      issues: write\n", "      contents: read\n"),
      };
      const text = readOnly[CRED_PATH].replace(
        "      - name: Install the CLI\n",
        "      - uses: actions/github-script@0000000000000000000000000000000000000000\n      - name: Install the CLI\n",
      );
      passes(
        credFailures({ [CRED_PATH]: text }, [
          credEntry("Gate", [["secret GATE_TOKEN", "env.GATE_TOKEN"]]),
        ]),
      );
    });
  });

  describe("write-capable", () => {
    const jobPerms = "    permissions:\n      contents: read\n      issues: write\n";
    const workflowPerms = "permissions:\n  contents: read\njobs:";
    const readOnlyList = [credEntry("Gate", [["secret GATE_TOKEN", "env.GATE_TOKEN"]])];
    const withPerms = (job, workflow) => ({
      [CRED_PATH]: CRED.replace(jobPerms, job).replace(workflowPerms, workflow),
    });
    for (const [name, job, workflow, write] of [
      ["permissions in the job", jobPerms, workflowPerms, true],
      ["the job at write-all", "    permissions: write-all\n", workflowPerms, true],
      ["the job read-only", "    permissions:\n      contents: read\n", workflowPerms, false],
      ["the job at read-all", "    permissions: read-all\n", workflowPerms, false],
      [
        "the job with none, the workflow's with a write",
        "",
        "permissions:\n  issues: write\njobs:",
        true,
      ],
      ["the job with none, the workflow's at write-all", "", "permissions: write-all\njobs:", true],
      ["the job with none, the workflow's read-only", "", workflowPerms, false],
      ["permissions set nowhere", "", "jobs:", true],
      [
        "the job's permissions an expression",
        "    permissions: ${{ inputs.perms }}\n",
        workflowPerms,
        true,
      ],
    ]) {
      it(`${name}: the token ${write ? "needs" : "needs no"} entry`, () => {
        const changes = withPerms(job, workflow);
        if (write) passes(credFailures(changes));
        else passes(credFailures(changes, readOnlyList));
        const other = write ? readOnlyList : CRED_LIST;
        failsWith(
          credFailures(changes, other),
          write ? "credential not listed" : "credential entry stale",
        );
      });
    }
  });

  describe("checkouts before the region's step", () => {
    for (const [name, from, to] of [
      [
        "keeps its credentials",
        "          persist-credentials: false\n",
        "          persist-credentials: true\n",
      ],
      ["sets no persist-credentials", "        with:\n          persist-credentials: false\n", ""],
      [
        "sets it by an expression",
        "          persist-credentials: false\n",
        "          persist-credentials: ${{ inputs.keep }}\n",
      ],
    ]) {
      it(`a checkout that ${name} fails`, () => {
        failsWith(credFailures(credEdit(from, to)), "checkout keeps credentials");
      });
    }
  });

  describe("runs of the CLI", () => {
    it("a run of the CLI moved above the install fails", () => {
      const run = beforeInstall(
        '      - name: Early run\n        env:\n          AGENT_KIT: ${{ steps.cli.outputs.bin }}\n        run: |\n          "$AGENT_KIT" doctor\n',
      );
      failsWith(credFailures(run), "run before the install", "run unbound");
    });

    it("a listed run that comes before its region's step fails", () => {
      const inventory = credInventory();
      inventory.sites.at(-1).runs = ["launch", "status"];
      const files = tree({
        [CRED_PATH]: CRED.replace(
          "        run: gh issue comment 1 --body started\n",
          '        run: |\n          "${{ steps.cli.outputs.bin }}" --version\n',
        ),
      });
      const failures = verify(files, inventory, { credentialList: CRED_LIST }).failures;
      assert.ok(
        failures.some((f) => f.reason === "run before the install"),
        failures.map(formatFailure).join("\n"),
      );
    });
  });

  describe("the list, by step and by credential", () => {
    it("a new earlier step with a secret fails, naming the step and the secret", () => {
      const hits = failsWith(
        credFailures(
          beforeInstall(
            "      - name: New\n        env:\n          X: ${{ secrets.OTHER }}\n        run: true\n",
          ),
        ),
        "credential not listed",
      );
      assert.equal(hits.length, 1);
      assert.match(hits[0].message, /`New` of job work .*secret OTHER","env\.X/);
    });

    it("a listed step that gains a second secret fails", () => {
      const changes = credEdit(
        "          GATE_TOKEN: ${{ secrets.GATE_TOKEN }}\n",
        "          GATE_TOKEN: ${{ secrets.GATE_TOKEN }}\n          MORE: ${{ secrets.MORE }}\n",
      );
      failsWith(credFailures(changes), "credential entry stale");
    });

    it("a listed step that gains the job token, in a job that may write, fails", () => {
      const changes = credEdit(
        '        run: test -n "$GATE_TOKEN"\n',
        '        run: test -n "$GATE_TOKEN${{ github.token }}"\n',
      );
      failsWith(credFailures(changes), "credential entry stale");
    });

    for (const [name, from, to] of [
      [
        "to another env name",
        "          GATE_TOKEN: ${{ secrets.GATE_TOKEN }}\n",
        "          GATE: ${{ secrets.GATE_TOKEN }}\n",
      ],
      [
        "into run",
        "        env:\n          GATE_TOKEN: ${{ secrets.GATE_TOKEN }}\n          HAS_KEY: ${{ secrets.ANTHROPIC_API_KEY != '' }}\n        run: test -n \"$GATE_TOKEN\"\n",
        '        run: test -n "${{ secrets.GATE_TOKEN }}"\n',
      ],
      [
        "from env into with",
        "        env:\n          GH_TOKEN: ${{ github.token }}\n        run: gh issue comment 1 --body started\n",
        "        uses: ./.github/actions/comment\n        with:\n          token: ${{ github.token }}\n",
      ],
    ]) {
      it(`a listed credential that moves ${name} fails`, () => {
        const failures = credFailures(credEdit(from, to));
        assert.ok(
          failures.some((f) => f.reason === "credential entry stale"),
          failures.map(formatFailure).join("\n"),
        );
        assert.ok(
          failures.every((f) =>
            ["credential entry stale", "action may take the token"].includes(f.reason),
          ),
        );
      });
    }

    it("a listed secret written in another case fails, as the entry records it as written", () => {
      const changes = credEdit(
        "          GATE_TOKEN: ${{ secrets.GATE_TOKEN }}\n",
        "          GATE_TOKEN: ${{ secrets.gate_token }}\n",
      );
      failsWith(credFailures(changes), "credential entry stale");
    });

    it("an entry that matches no step fails", () => {
      failsWith(
        credFailures({}, [...CRED_LIST, credEntry("Gone", [["secret GONE", "env.GONE"]])]),
        "credential entry stale",
      );
    });

    it("an entry that names another secret fails", () => {
      const list = CRED_LIST.map((e) =>
        e.step === "Gate" ? credEntry("Gate", [["secret OTHER", "env.GATE_TOKEN"]]) : e,
      );
      failsWith(credFailures({}, list), "credential entry stale");
    });

    it("an entry that names the same step twice fails", () => {
      failsWith(credFailures({}, [...CRED_LIST, CRED_LIST[2]]), "credential entry stale");
    });

    it("a step after the region's step needs no entry", () => {
      const list = CRED_LIST.filter((e) => e.step !== "status");
      const changes = credEdit(
        "        id: status\n        env:\n          GH_TOKEN: ${{ github.token }}\n",
        "        id: status\n",
      );
      passes(credFailures(changes, list));
    });
  });

  describe("each earlier step has a name of its own", () => {
    it("a second step with a listed step's name and another credential fails", () => {
      failsWith(
        credFailures(
          beforeInstall(
            "      - name: Gate\n        env:\n          GH_TOKEN: ${{ github.token }}\n        run: gh pr list\n",
          ),
        ),
        "step name repeated",
        "credential entry stale",
      );
    });

    it("a second step with a listed step's name and the same credentials fails", () => {
      failsWith(
        credFailures(
          beforeInstall(
            '      - name: Gate\n        env:\n          GATE_TOKEN: ${{ secrets.GATE_TOKEN }}\n        run: curl -H "$GATE_TOKEN" x\n',
          ),
        ),
        "step name repeated",
      );
    });

    it("two steps with one name and no credential fail", () => {
      const plain = "      - name: Plain\n        run: 'true'\n";
      failsWith(credFailures(beforeInstall(plain + plain)), "step name repeated");
    });

    it("an id and a name that are the same key fail", () => {
      failsWith(
        credFailures(beforeInstall("      - name: status\n        run: 'true'\n")),
        "step name repeated",
      );
    });

    it("one name before the region's step and again after it passes", () => {
      passes(
        credFailures(
          credEdit(
            "      - name: Run it\n",
            "      - name: Gate\n        run: 'true'\n      - name: Run it\n",
          ),
        ),
      );
    });
  });

  describe("forms the suite cannot read fail", () => {
    for (const [name, from, to] of [
      [
        "a YAML anchor and alias",
        "        env:\n          GH_TOKEN: ${{ github.token }}\n",
        "        env: &shared\n          GH_TOKEN: ${{ github.token }}\n",
      ],
      [
        "an alias as a step",
        "      - uses: actions/setup-node@0000000000000000000000000000000000000000\n",
        "      - *step\n",
      ],
      ["a merge key", "        id: status\n", "        id: status\n        <<: *base\n"],
      [
        "a tag",
        "        run: gh issue comment 1 --body started\n",
        "        run: !shell gh issue comment 1\n",
      ],
    ]) {
      it(name, () => {
        const failures = credFailures(credEdit(from, to));
        assert.ok(
          failures.some((f) => f.reason === "credential unreadable"),
          failures.map(formatFailure).join("\n"),
        );
      });
    }

    it("a step written as a flow mapping", () => {
      const failures = credFailures(
        beforeInstall("      - { name: New, env: { X: '${{ secrets.OTHER }}' }, run: 'true' }\n"),
      );
      assert.ok(
        failures.some((f) => f.reason === "credential unreadable"),
        failures.map(formatFailure).join("\n"),
      );
    });

    // Each value here is one the workflow reader drops or keeps unread, while
    // the runner reads a secret from it.
    for (const [name, step] of [
      [
        "a plain value over two lines",
        "        env:\n          X: foo\n            ${{ secrets.OTHER }}\n",
      ],
      [
        "a value on the line after its key",
        "        env:\n          X:\n            ${{ secrets.OTHER }}\n",
      ],
      [
        "a double-quoted value over two lines",
        '        env:\n          X: "foo\n            ${{ secrets.OTHER }}"\n',
      ],
      [
        "a flow mapping over several lines",
        '        env: {\n          X: "${{ secrets.OTHER }}"\n          }\n',
      ],
      ["an explicit key", '        ? env\n        : { X: "${{ secrets.OTHER }}" }\n'],
      [
        "a second env key",
        "        env:\n          X: ${{ secrets.OTHER }}\n        env:\n          Y: b\n",
      ],
      ["a plain run over two lines", "        run: echo\n          ${{ secrets.OTHER }}\n"],
      [
        "a plain with value over two lines",
        "        with:\n          token: x\n            ${{ secrets.OTHER }}\n",
      ],
      [
        "a \\u escape for the dollar sign",
        '        env:\n          X: "\\u0024{{ secrets.OTHER }}"\n',
      ],
      [
        "a \\u escape inside the expression",
        '        env:\n          X: "${{ secr\\u0065ts.OTHER }}"\n',
      ],
      ["a \\x escape", '        env:\n          X: "\\x24{{ secrets.OTHER }}"\n'],
      ["an expression in a key", "        env:\n          ${{ secrets.OTHER }}: x\n"],
      ["a \\U escape", '        env:\n          X: "\\U00000024{{ secrets.OTHER }}"\n'],
    ]) {
      it(`a value the reader cannot read: ${name}`, () => {
        const run = /^ {8}run:/m.test(step) ? "" : "        run: 'true'\n";
        failsWith(
          credFailures(beforeInstall(`      - name: New\n${step}${run}`)),
          "credential unreadable",
        );
      });
    }

    it("an expression in a comment is not counted, one in a block scalar is", () => {
      passes(
        credFailures(
          credEdit(
            "        run: gh issue comment 1 --body started\n",
            "        # ${{ secrets.OTHER }}\n        run: |\n          # $" +
              "{{ github.sha }} and '#' and \\u0024\n          gh issue comment 1 --body 'a #b' # #\n",
          ),
        ),
      );
    });

    it("escapes that stand for no other character pass, and \\u outside double quotes", () => {
      passes(
        credFailures(
          beforeInstall(
            `      - name: New\n        env:\n          A: "a\\"b\\\\c\\n"\n          B: 'C:\\u0024'\n          C: C:\\users\n        run: 'true'\n`,
          ),
        ),
      );
    });

    it("an anchor inside a block scalar is text, not YAML", () => {
      passes(
        credFailures(
          credEdit(
            "        run: gh issue comment 1 --body started\n",
            "        run: |\n          gh issue comment 1 --body '*started*' &\n",
          ),
        ),
      );
    });
  });
});

describe("rule 5: the record jobs stay isolated", () => {
  it("the fixture record job passes", () => {
    passes(verify(tree()).failures);
  });

  for (const [name, from, to, others = []] of [
    [
      "a checkout",
      "    steps:\n      - name: Install",
      "    steps:\n      - uses: actions/checkout@0000000000000000000000000000000000000000\n        with:\n          persist-credentials: false\n      - name: Install",
      ["profile differs"],
    ],
    [
      "another permission",
      "      statuses: read\n",
      "      statuses: read\n      contents: read\n",
    ],
    ["a write in place of read", "      statuses: read\n", "      statuses: write\n"],
    ["no permissions of its own", "    permissions:\n      statuses: read\n", ""],
    ["no continue-on-error on the install step", "        continue-on-error: true\n", ""],
    [
      "an earlier use of the records token",
      "    steps:\n      - name: Install",
      "    steps:\n      - name: Early\n        env:\n          T: ${{ secrets.AGENT_KIT_RECORDS_TOKEN }}\n        run: true\n      - name: Install",
      ["credential not listed"],
    ],
    [
      "the records token twice in its step",
      "        run: |\n          node",
      "        run: |\n          echo ${{ secrets.AGENT_KIT_RECORDS_TOKEN }}\n          node",
    ],
    [
      "the records token under another name",
      "          AGENT_KIT_RECORDS_TOKEN: ${{ secrets.AGENT_KIT_RECORDS_TOKEN }}\n",
      "          TOKEN: ${{ secrets.AGENT_KIT_RECORDS_TOKEN }}\n",
    ],
    [
      "the records token by toJSON(secrets)",
      "          AGENT_KIT_RECORDS_TOKEN: ${{ secrets.AGENT_KIT_RECORDS_TOKEN }}\n",
      "          AGENT_KIT_RECORDS_TOKEN: ${{ fromJSON(toJSON(secrets)).AGENT_KIT_RECORDS_TOKEN }}\n",
    ],
    [
      "no Write the Run Record step",
      "      - name: Write the Run Record\n",
      "      - name: Write it\n",
      ["run unbound"],
    ],
  ]) {
    it(`${name} fails`, () => {
      const failures = verify(tree(recEdit(from, to))).failures;
      failsWith(failures, "record not isolated", ...others);
      assert.ok(
        failures
          .filter((f) => f.reason === "record not isolated")
          .every((f) => f.file === ".github/workflows/rec.yml"),
      );
    });
  }

  it("a reference that names no single secret, in a later step, fails", () => {
    const changes = `${RECORD}      - name: After\n        env:\n          ALL: \${{ toJSON(secrets) }}\n        run: true\n`;
    failsWith(
      verify(tree({ ".github/workflows/rec.yml": changes })).failures,
      "record not isolated",
    );
  });

  it("a job token used earlier in a record job is read-only, so the isolation is what fails", () => {
    const changes = recEdit(
      "    steps:\n      - name: Install",
      "    steps:\n      - name: Early\n        env:\n          T: ${{ github.token }}\n        run: true\n      - name: Install",
    );
    passes(verify(tree(changes)).failures);
    const write = recEdit("      statuses: read\n", "      statuses: write\n")[
      ".github/workflows/rec.yml"
    ].replace(
      "    steps:\n      - name: Install",
      "    steps:\n      - name: Early\n        env:\n          T: ${{ github.token }}\n        run: true\n      - name: Install",
    );
    failsWith(
      verify(tree({ ".github/workflows/rec.yml": write })).failures,
      "record not isolated",
      "credential not listed",
    );
  });
});

const PUB_PATH = ".github/workflows/pub-reusable.yml";
const PUB = `name: pub
on:
  workflow_call:
permissions:
  contents: read
jobs:
  publish:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@0000000000000000000000000000000000000000
        with:
          persist-credentials: false
          ref: \${{ github.event.repository.default_branch }}
      - name: Trusted commit
        id: trusted
        run: echo "sha=$(git rev-parse --verify HEAD)" >> "$GITHUB_OUTPUT"
      - name: Install the CLI
        id: cli
        env:
          TRUSTED_SHA: \${{ steps.trusted.outputs.sha }}
        shell: bash
        run: |
          set -euo pipefail
          prefix="$RUNNER_TEMP/agent-kit-cli"
          # generated:cli-resolver:pub-cli
          cd "$RUNNER_TEMP"
          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \\
            "@mnaimfaizy/agent-kit@${V}"
          # /generated:cli-resolver:pub-cli
          echo "bin=$prefix/bin/agent-kit" >> "$GITHUB_OUTPUT"
          "$prefix/bin/agent-kit" --version
      - name: Mint the reporting token
        id: app
        env:
          APP_KEY: \${{ secrets.REPORTING_APP_KEY }}
        run: ./mint.sh
      - name: Publish
        id: publish
        env:
          AGENT_KIT: \${{ steps.cli.outputs.bin }}
          AGENT_KIT_REPORTING_TOKEN: \${{ steps.app.outputs.token }}
          AGENT_KIT_TRANSFER_IDENTITIES: \${{ secrets.TRANSFER_IDENTITIES }}
        run: |
          "$AGENT_KIT" security publish --policy-file "$RUNNER_TEMP/policy.json"
`;

function pubInventory(profile = "confidential publisher") {
  const inventory = baseInventory();
  inventory.sites.push({
    key: { file: PUB_PATH, job: "publish", step: "cli" },
    profile,
    condition: {},
    forms: [{ form: "registry-pin", matches: 1, resolver: "pub-cli" }],
    runs: ["publish"],
    exception: "none",
    reason: "its one identity form is on the resolver",
  });
  return inventory;
}
const pubFailures = (text = PUB, profile) =>
  verify(tree({ [PUB_PATH]: text }), pubInventory(profile)).failures;
const pubEdit = (from, to) => {
  assert.equal(PUB.split(from).length, 2, `the fixture holds \`${from}\` once`);
  return PUB.replace(from, to);
};

describe("rule 6: a confidential publisher job", () => {
  it("the fixture job keeps the six rules and passes", () => {
    passes(pubFailures());
  });

  for (const [rule, name, text, others = []] of [
    // A job that runs another command is not a confidential publisher, so its site's profile differs too.
    [
      1,
      "another command",
      pubEdit("security publish --policy", "security audit --policy"),
      ["profile differs"],
    ],
    [
      1,
      "two runs",
      pubEdit(
        '          "$AGENT_KIT" security publish',
        '          "$AGENT_KIT" security publish a\n          "$AGENT_KIT" security publish',
      ),
    ],
    [
      2,
      "a checkout that keeps its credentials",
      pubEdit("persist-credentials: false", "persist-credentials: true"),
      ["checkout keeps credentials"],
    ],
    [
      3,
      "no TRUSTED_SHA in the install step",
      pubEdit("          TRUSTED_SHA: ${{ steps.trusted.outputs.sha }}\n", "          OTHER: x\n"),
    ],
    [
      4,
      "a job with a write permission",
      pubEdit(
        "    permissions:\n      contents: read\n    steps:",
        "    permissions:\n      issues: write\n    steps:",
      ),
      ["credential not listed"],
    ],
    [
      5,
      "GH_TOKEN in the publish step",
      pubEdit("          AGENT_KIT: ${{", "          GH_TOKEN: x\n          AGENT_KIT: ${{"),
    ],
    [
      6,
      "always() on the publish step",
      pubEdit("        id: publish\n", "        id: publish\n        if: always()\n"),
    ],
    [
      6,
      "continue-on-error on the job",
      pubEdit(
        "    runs-on: ubuntu-latest\n",
        "    runs-on: ubuntu-latest\n    continue-on-error: true\n",
      ),
    ],
  ]) {
    it(`fails rule ${rule}: ${name}`, () => {
      failsWith(pubFailures(text), `publisher job rule ${rule}`, ...others);
    });
  }

  it("a job that runs security publish is a confidential publisher, tested first", () => {
    const failures = failsWith(pubFailures(PUB, "execution"), "profile differs");
    assert.match(
      failures[0].message,
      /the rules work out confidential publisher: its job runs security publish/,
    );
  });

  it("a confidential publisher with a write permission is not read as a publisher", () => {
    const text = pubEdit(
      "    permissions:\n      contents: read\n    steps:",
      "    permissions:\n      id-token: write\n    steps:",
    );
    failsWith(pubFailures(text), "publisher job rule 4", "credential not listed");
  });
});

describe("rule 6 at this tree", () => {
  it("one site and one workflow job have the profile confidential publisher", () => {
    const inventory = JSON.parse(readFileSync(join(ROOT, INVENTORY), "utf8"));
    assert.deepEqual(
      inventory.sites.filter((s) => s.profile === "confidential publisher").map((s) => s.key),
      [{ file: KIT_VERSION.file, job: "publish", step: "cli" }],
    );
    const jobs = [];
    for (const f of trackedFiles()) {
      if (!/^(?:\.github|examples)\/.*\.ya?ml$/.test(f.path)) continue;
      let parsed;
      try {
        parsed = parseYamlSubset(f.text);
      } catch {
        jobs.push(`${f.path} cannot be read`);
        continue;
      }
      for (const [id, job] of Object.entries(isMapping(parsed?.jobs) ? parsed.jobs : {})) {
        if (stepsOf(job).some((st) => SECURITY_PUBLISH.test(String(st?.run ?? "")))) {
          jobs.push(`${f.path} ${id}`);
        }
      }
    }
    assert.deepEqual(jobs, [`${KIT_VERSION.file} publish`]);
  });

  it("a copy of this tree with a second publication job passes while it keeps rule 6, and fails once it breaks it", () => {
    const real = JSON.parse(readFileSync(join(ROOT, INVENTORY), "utf8"));
    const packageVersion = JSON.parse(readFileSync(join(ROOT, "cli/package.json"), "utf8")).version;
    const site = pubInventory().sites.at(-1);
    const inventory = { ...real, sites: [...real.sites, site] };
    const job = PUB.replaceAll(V, packageVersion);
    const run = (text) =>
      check({
        files: [...trackedFiles(), { path: PUB_PATH, text }],
        inventory,
        packageVersion,
      }).failures;
    assert.deepEqual(run(job).map(formatFailure), []);
    const broken = job.replace(
      "        id: publish\n",
      "        id: publish\n        if: always()\n",
    );
    assert.notEqual(broken, job);
    assert.deepEqual([...new Set(run(broken).map((f) => f.reason))], ["publisher job rule 6"]);
  });
});

describe("rule 5 at this tree", () => {
  it("finds each listed step by itself: 20 in five jobs", () => {
    const counts = {};
    for (const e of CREDENTIAL_LIST) counts[e.job] = (counts[e.job] ?? 0) + 1;
    assert.deepEqual(counts, {
      "recovery-plan": 2,
      plan: 4,
      review: 6,
      deep_scan: 1,
      security_audit: 7,
    });
    const inventory = JSON.parse(readFileSync(join(ROOT, INVENTORY), "utf8"));
    const packageVersion = JSON.parse(readFileSync(join(ROOT, "cli/package.json"), "utf8")).version;
    const { failures } = check({
      files: trackedFiles(),
      inventory,
      packageVersion,
      credentialList: [],
    });
    const found = failures.filter((f) => f.reason === "credential not listed");
    assert.equal(found.length, CREDENTIAL_LIST.length);
    assert.deepEqual(
      failures.filter((f) => f.reason !== "credential not listed").map(formatFailure),
      [],
    );
  });
});

// Only the one workflow and its entries: the whole tree is read once, above.
describe("the approved install and its checks, on copies of their workflow", () => {
  const FILE = KIT_VERSION.file;
  const files = trackedFiles().filter((f) => [FILE, "cli/package.json"].includes(f.path));
  const real = () => {
    const inventory = JSON.parse(readFileSync(join(ROOT, INVENTORY), "utf8"));
    for (const [list, of] of [
      ["sites", (s) => s.key.file],
      ["notSites", (s) => s.file],
    ]) {
      inventory[list] = inventory[list].filter((s) => files.some((f) => f.path === of(s)));
    }
    return inventory;
  };
  const packageVersion = JSON.parse(readFileSync(join(ROOT, "cli/package.json"), "utf8")).version;
  const TEXT = files.find((f) => f.path === FILE).text;
  const checkRegion = (job, end) => `security-confidential-${job}-${end}`;
  const marker = (name, close = "") => `          # ${close}generated:cli-resolver:${name}\n`;
  /** The reasons for the workflow's text and the inventory, each once. */
  const reasonsOf = (text, inventory = real()) => {
    const { failures } = check({
      files: files.map((f) => (f.path === FILE ? { path: FILE, text } : f)),
      inventory,
      packageVersion,
      version: packageVersion,
      credentialList: CREDENTIAL_LIST.filter((c) => c.file === FILE),
    });
    return [...new Set(failures.filter((f) => f.file === FILE).map((f) => f.reason))].sort();
  };
  const inRegion = (name, from, to) => {
    const start = TEXT.indexOf(marker(name));
    const end = TEXT.indexOf(marker(name, "/"));
    const body = TEXT.slice(start, end);
    assert.equal(body.split(from).length, 2, from);
    return TEXT.slice(0, start) + body.replace(from, () => to) + TEXT.slice(end);
  };
  const JOBS = ["audit", "publish"];
  const ENDS = ["before", "after"];

  it("pass as they are", () => assert.deepEqual(reasonsOf(TEXT), []));

  const PIN_LINE = `pinned="@mnaimfaizy/agent-kit@${packageVersion}"`;
  const PACK_LINE =
    'npm pack --ignore-scripts --silent --pack-destination "$RUNNER_TEMP/package-archive" "$pinned" > /dev/null || refuse fetch';
  it("the form is its two lines, whole", () => {
    for (const line of [PIN_LINE, PACK_LINE]) {
      assert.deepEqual(
        readLine(line, { workflow: true, shell: true }).forms,
        [APPROVED_FETCH],
        line,
      );
    }
    for (const [line, from, to] of [
      [PIN_LINE, packageVersion, "latest"],
      [PIN_LINE, `@${packageVersion}`, ""],
      [PIN_LINE, 'pinned="', 'pinned="x '],
      [PIN_LINE, "pinned=", "other="],
      [PIN_LINE, "pinned=", "export pinned="],
      [PIN_LINE, '"@', "'@"],
      [PIN_LINE, /$/, "; true"],
      [PACK_LINE, " --ignore-scripts", ""],
      [PACK_LINE, " --silent", ""],
      [PACK_LINE, "package-archive", "package-check"],
      [PACK_LINE, '"$pinned"', '"@mnaimfaizy/agent-kit@latest"'],
      [PACK_LINE, '"$pinned"', '"$other"'],
      [PACK_LINE, " || refuse fetch", ""],
      [PACK_LINE, "refuse fetch", "true"],
      [PACK_LINE, "npm pack", "npm  pack"],
      [PACK_LINE, "npm pack", "npm install"],
      [PACK_LINE, /^/, "sudo "],
    ]) {
      const near = line.replace(from, () => to);
      assert.notEqual(near, line);
      assert.ok(
        !readLine(near, { workflow: true, shell: true }).forms.includes(APPROVED_FETCH),
        near,
      );
    }
  });

  it("a near miss of either line fails in each install", () => {
    for (const job of JOBS) {
      const name = checkRegion(job, "cli");
      for (const [from, to] of [
        [PIN_LINE, PIN_LINE.replace(packageVersion, "latest")],
        [PIN_LINE, PIN_LINE.replace(packageVersion, "0.0.1")],
        [PACK_LINE, PACK_LINE.replace(" --ignore-scripts", "")],
        [PACK_LINE, `${PACK_LINE}\n          ${PACK_LINE}`],
        [PACK_LINE, "true"],
      ]) {
        assert.ok(reasonsOf(inRegion(name, from, to)).includes("resolver broken"), to);
      }
    }
  });

  for (const job of JOBS) {
    for (const end of ENDS) {
      const name = checkRegion(job, end);
      const step = (inventory) =>
        inventory.checks.find((c) => c.key.job === job && c.key.step === end);
      const open = marker(name);
      const env = "        env:\n          TRUSTED_SHA: ${{ github.sha }}\n";
      const inStep = (from, to) => {
        const at = TEXT.lastIndexOf(`        id: ${end}\n`, TEXT.indexOf(open));
        const close = TEXT.indexOf(marker(name, "/")) + marker(name, "/").length;
        const part = TEXT.slice(at, close);
        assert.equal(part.split(from).length, 2, from);
        return TEXT.slice(0, at) + part.replace(from, () => to) + TEXT.slice(close);
      };

      it(`${name}: another text fails, and an install in it is then an unlisted one`, () => {
        for (const text of [
          inRegion(name, "rm -rf", "rm -r"),
          inRegion(name, "          shift 2\n", ""),
          TEXT.replace(marker(name, "/"), `          true\n${marker(name, "/")}`),
          TEXT.replace(
            marker(name, "/"),
            `          npm install -g @mnaimfaizy/agent-kit\n${marker(name, "/")}`,
          ),
        ]) {
          const reasons = reasonsOf(text);
          assert.ok(reasons.includes("resolver broken"), reasons.join());
          if (text.includes("npm install -g @mnaim")) assert.ok(reasons.length > 1);
        }
      });

      it(`${name}: a run of the CLI beside the region fails`, () => {
        const close = marker(name, "/");
        const text = TEXT.replace(close, `${close}          agent-kit doctor\n`);
        assert.notDeepEqual(reasonsOf(text), []);
      });

      it(`${name}: a secret, a job token or a value not read fails`, () => {
        for (const value of [
          "${{ secrets.anthropic_api_key }}",
          "${{ github.token }}",
          "${{ secrets[inputs.name] }}",
        ]) {
          assert.deepEqual(
            reasonsOf(inStep(env, `${env}          KEY: ${value}\n`)).filter(
              (r) => !r.startsWith("publisher job rule"),
            ),
            ["credential in a check"],
          );
        }
      });

      it(`${name}: its entry gone, twice, for another step or of another form fails`, () => {
        for (const [change, reason] of [
          [(i) => i.checks.splice(i.checks.indexOf(step(i)), 1), "check broken"],
          [(i) => i.checks.push(structuredClone(step(i))), "check broken"],
          [(i) => (step(i).resolver = checkRegion(job, "cli")), "check broken"],
          [(i) => (step(i).resolver = "not-there"), "resolver broken"],
          [(i) => (step(i).key.step = "not-there"), "stale entry"],
          [(i) => (step(i).key.step = "age"), "resolver broken"],
          [(i) => (step(i).more = 1), "stale entry"],
          [
            (i) =>
              (i.sites.find((s) => s.key.file === FILE && s.key.job === job).key.job = "result"),
            "check broken",
          ],
        ]) {
          const inventory = real();
          change(inventory);
          const reasons = reasonsOf(TEXT, inventory);
          assert.ok(reasons.includes(reason), `${reason}: ${reasons.join()}`);
        }
      });
    }

    it(`${job}: a check with another condition or place, or alone, fails`, () => {
      const [first, last] = ENDS.map((end) => checkRegion(job, end));
      const stepOf = (name) => {
        const start = TEXT.lastIndexOf("      - name: ", TEXT.indexOf(marker(name)));
        const line = name.endsWith("-after")
          ? '          echo "checked=true" >> "$GITHUB_OUTPUT"\n'
          : "";
        const close = marker(name, "/") + line;
        return TEXT.slice(start, TEXT.indexOf(close) + close.length);
      };
      const always = "        if: ${{ always() }}\n";
      const [one, two] = [stepOf(first), stepOf(last)];
      assert.equal(two.split(always).length, 2);
      for (const text of [
        TEXT.replace(one, () => one.replace("        env:\n", () => `${always}        env:\n`)),
        TEXT.replace(two, () => two.replace(always, "")),
        TEXT.replace(two, () => two.replace("always()", "success()")),
        TEXT.replace(two, () => `${two}\n      - name: More\n        run: "true"\n`),
      ]) {
        assert.notEqual(text, TEXT);
        assert.ok(reasonsOf(text).includes("check broken"));
      }
      const inventory = real();
      inventory.checks = inventory.checks.filter((c) => c.resolver !== first);
      assert.ok(
        reasonsOf(
          TEXT.replace(one, () => ""),
          inventory,
        ).includes("check broken"),
      );
    });

    it(`${job}: a check that stands before the install fails`, () => {
      const blocks = TEXT.split(/(?=^ {6}- )/m);
      const at = (name) => blocks.findIndex((b) => b.includes(marker(name)));
      const [moved] = blocks.splice(at(checkRegion(job, "before")), 1);
      blocks.splice(at(checkRegion(job, "cli")), 0, moved);
      assert.ok(reasonsOf(blocks.join("")).includes("check broken"));
    });
  }
});
