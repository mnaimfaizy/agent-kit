#!/usr/bin/env node
// Maintainer tooling: writes and checks every Resolver region, the marked part
// of a workflow step's script that carries the CLI's identity, from one
// identity per run: the pin in cli/package.json, or an admitted Candidate
// manifest's snapshot. No workflow runs it; its output is committed. Commands,
// the order and the refusals are in docs/design/cli-resolver.md.
// See ADR 0076

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import { manifestProblem, serialise } from "./candidate-manifest.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = dirname(dirname(SCRIPT));
const ADMISSION_SCHEMA = JSON.parse(
  readFileSync(new URL("./candidate-admission.schema.json", import.meta.url), "utf8"),
);

const INVENTORY = "scripts/cli-install-sites.json";
const PACKAGE_FILE = "cli/package.json";
const PACKAGE = "@mnaimfaizy/agent-kit";
// Copies of `PIN_VERSION` and `LOGIN` in scripts/cli-install-sites.static.test.mjs;
// scripts/cli-resolver.static.test.mjs holds them equal.
const PIN_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+\.\d+)?$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const CANDIDATE_DIR = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const MAX_FILE = 32 * 1024 * 1024;
// Never `os.tmpdir()`: it reads TMPDIR, and the resolver reads no environment
// variable but PATH.
const TEMP_ROOT = "/tmp";

/** The verifier and the files it loads, at their repository paths. */
export const VERIFIER_FILES = [
  "scripts/verify-cli-package.mjs",
  "scripts/cli-package-expected.schema.json",
  "scripts/candidate-manifest.mjs",
  "scripts/candidate-manifest.schema.json",
  "cli/src/harness/custom/schema.mjs",
];
const BLOB_PLACEHOLDERS = [
  "blob_verifier",
  "blob_expected_schema",
  "blob_builder",
  "blob_manifest_schema",
  "blob_schema_checker",
];

const MARKER = /^( *)# (\/?)generated:cli-resolver:([a-z]+(?:-[a-z]+)*)$/;
// Anything that looks like a marker is read as one, so a mistyped marker is
// refused rather than left as an ordinary comment.
const MARKER_LIKE = /generated\s*:\s*cli[-_ ]?resolver/i;
const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;

// Reads the approval set out of the trusted commit and judges it, before any
// file of it runs. One text for the install and the check, so that the two
// cannot differ. It leaves the shell in the folder that holds the set, with
// `refuse` and `expected_sha256` set. Each form is the one in
// scripts/release-approval.mjs, and the time pattern a copy that a test holds
// equal.
const APPROVED_SET = String.raw`          refuse() { echo "refused: approved-release: $1" >&2; exit 1; }
          git --no-replace-objects cat-file -e "$TRUSTED_SHA^{commit}" 2>/dev/null || refuse commit
          listed="$(git --no-replace-objects ls-tree -r --full-tree --format='%(objectmode) %(path)' "$TRUSTED_SHA" -- .github/agent-kit/approved-release 2>/dev/null)" || refuse commit
          [ -n "$listed" ] || refuse absent
          set -- approval.json expected.json verifier/cli/src/harness/custom/schema.mjs \
            verifier/scripts/candidate-manifest.mjs verifier/scripts/candidate-manifest.schema.json \
            verifier/scripts/cli-package-expected.schema.json verifier/scripts/verify-cli-package.mjs
          [ "$(printf '%s\n' "$listed" | sed 's/^100755 /100644 /')" = "$(printf '100644 .github/agent-kit/approved-release/%s\n' "$@")" ] || refuse set-files
          for file in "$@"; do
            mkdir -p -- "$(dirname -- "$RUNNER_TEMP/package-check/$file")"
            git --no-replace-objects cat-file blob "$TRUSTED_SHA:.github/agent-kit/approved-release/$file" 2>/dev/null > "$RUNNER_TEMP/package-check/$file" || refuse "set-files: $file"
          done
          cd "$RUNNER_TEMP/package-check"
          # The approval is written again from the values that may differ. Any
          # other key, value or byte in the file then makes the two differ.
          jq -ejcsS '
            def form(f): type == "string" and test("\\A(?:" + f + ")\\z");
            def commit: form("[0-9a-f]{40}|[0-9a-f]{64}");
            def digest: form("[0-9a-f]{64}");
            def time: type == "string" and test("^(?:20[0-9]{2}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12][0-9]|3[01])|(?:0[469]|11)-(?:0[1-9]|[12][0-9]|30)|02-(?:0[1-9]|1[0-9]|2[0-8]))|20(?:0[048]|[2468][048]|[13579][26])-02-29)T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z(?![^!]|!)");
            [ "cli/src/harness/custom/schema.mjs", "scripts/candidate-manifest.mjs",
              "scripts/candidate-manifest.schema.json", "scripts/cli-package-expected.schema.json",
              "scripts/verify-cli-package.mjs" ] as $paths
            | select(length == 1) | .[0]
            | select(.product.name | type == "string")
            | select(.product.version | form("[0-9]+[.][0-9]+[.][0-9]+(?:-[0-9A-Za-z-]+[.][0-9]+)?"))
            | select(.release_commit | commit)
            | select(.expected_sha256 | digest)
            | select(.publication_record_sha256 | digest)
            | select(.verifier.commit | commit)
            | select(.verifier.files | length == 5 and all(.[]; .sha256 | digest))
            | select(.approver | form("[A-Za-z0-9][A-Za-z0-9-]{0,38}"))
            | select(.state | IN("approved", "withdrawn"))
            | select((.signature == null and .expires == null and .use == null)
                or ((.signature | form("[A-Za-z0-9+/]{265}[AQgw]=="))
                  and (.expires | time) and (.use | IN("test", "general"))))
            | {
                version: 1, kind: "release-approval",
                product: { name: .product.name, version: .product.version },
                release_commit, expected_sha256, publication_record_sha256,
                verifier: {
                  commit: .verifier.commit,
                  files: [ range(5) as $i | { path: $paths[$i], sha256: .verifier.files[$i].sha256 } ]
                },
                approver, state, signature, expires, use
              }' approval.json 2>/dev/null | cmp -s - approval.json || refuse approval
          jq -e '.state == "approved"' approval.json > /dev/null || refuse withdrawn
          jq -e '.release_commit != .verifier.commit' approval.json > /dev/null || refuse verifier-commit
          expected_sha256="$(jq -er .expected_sha256 approval.json)" || refuse approval
          echo "$expected_sha256  expected.json" | sha256sum --check --strict --status || refuse "digest: expected.json"
          jq -es --slurpfile approval approval.json '
            $approval[0] as $approved
            | length == 1 and (.[0] | .kind == "release"
              and .repository.commit == $approved.release_commit
              and .product.name == $approved.product.name
              and .product.version == $approved.product.version
              and .tag == "v" + $approved.product.version)' expected.json > /dev/null 2>&1 || refuse expected-identity
          shift 2
          for file in "$@"; do
            sum="$(jq -er --arg file "$file" '.verifier.files[] | select("verifier/" + .path == $file) | .sha256' approval.json)" || refuse "digest: $file"
            echo "$sum  $file" | sha256sum --check --strict --status || refuse "digest: $file"
          done
`;

/**
 * Each template: the region's lines at the marker's indentation, the identity
 * mode it renders, and how many times each placeholder occurs. `pin` and
 * `candidate` are an execution site's; `records` is the pin of an operational
 * records step; `release` installs only what an approval set names, and
 * `release-check` and `candidate-check` check what is installed; `held` is
 * what every region an admission does not name holds in approved snapshot mode.
 */
export const TEMPLATES = {
  pin: {
    name: "pin",
    mode: "pin",
    indent: 10,
    counts: { name: 1, version: 1 },
    text: String.raw`          cd "$RUNNER_TEMP"
          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \
            "{{name}}@{{version}}"
`,
  },
  candidate: {
    name: "candidate",
    mode: "candidate",
    indent: 10,
    counts: {
      candidate: 7,
      manifest_sha256: 1,
      blob_verifier: 2,
      blob_expected_schema: 2,
      blob_builder: 2,
      blob_manifest_schema: 2,
      blob_schema_checker: 2,
    },
    text: String.raw`          manifest="$RUNNER_TEMP/package-manifest"
          tarball="$RUNNER_TEMP/package-archive"
          verifier="$RUNNER_TEMP/package-verifier"
          mkdir -m 755 "$prefix" "$manifest" "$tarball" "$verifier"
          mkdir -p "$verifier/scripts" "$verifier/cli/src/harness/custom"
          test "$(git rev-parse --verify --quiet "$TRUSTED_SHA:{{candidate}}/verifier/scripts/verify-cli-package.mjs")" = "{{blob_verifier}}" || exit 1
          git cat-file blob "{{blob_verifier}}" > "$verifier/scripts/verify-cli-package.mjs"
          test "$(git rev-parse --verify --quiet "$TRUSTED_SHA:{{candidate}}/verifier/scripts/cli-package-expected.schema.json")" = "{{blob_expected_schema}}" || exit 1
          git cat-file blob "{{blob_expected_schema}}" > "$verifier/scripts/cli-package-expected.schema.json"
          test "$(git rev-parse --verify --quiet "$TRUSTED_SHA:{{candidate}}/verifier/scripts/candidate-manifest.mjs")" = "{{blob_builder}}" || exit 1
          git cat-file blob "{{blob_builder}}" > "$verifier/scripts/candidate-manifest.mjs"
          test "$(git rev-parse --verify --quiet "$TRUSTED_SHA:{{candidate}}/verifier/scripts/candidate-manifest.schema.json")" = "{{blob_manifest_schema}}" || exit 1
          git cat-file blob "{{blob_manifest_schema}}" > "$verifier/scripts/candidate-manifest.schema.json"
          test "$(git rev-parse --verify --quiet "$TRUSTED_SHA:{{candidate}}/verifier/cli/src/harness/custom/schema.mjs")" = "{{blob_schema_checker}}" || exit 1
          git cat-file blob "{{blob_schema_checker}}" > "$verifier/cli/src/harness/custom/schema.mjs"
          git cat-file blob "$TRUSTED_SHA:{{candidate}}/manifest.json" > "$manifest/manifest.json"
          git cat-file blob "$TRUSTED_SHA:{{candidate}}/cli.tgz" > "$tarball/cli.tgz"
          cd "$RUNNER_TEMP"
          node "$verifier/scripts/verify-cli-package.mjs" install --expected "$manifest/manifest.json" \
            --expected-sha256 "{{manifest_sha256}}" --archive "$tarball/cli.tgz" --prefix "$prefix"
`,
  },
  // The `record` job has no checkout and installs into its own folder.
  records: {
    name: "records",
    mode: "pin",
    indent: 10,
    counts: { name: 1, version: 1 },
    text: String.raw`          npm install --global --prefix "$RUNNER_TEMP/kit" --ignore-scripts --no-audit --no-fund \
            "{{name}}@{{version}}"
`,
  },
  release: {
    name: "release",
    mode: "pin",
    indent: 10,
    counts: { name: 1, version: 1 },
    text: String.raw`          pinned="{{name}}@{{version}}"
          mkdir -m 755 "$prefix"
          mkdir -m 700 "$RUNNER_TEMP/package-check" "$RUNNER_TEMP/package-archive"
${APPROVED_SET}          jq -e --arg pinned "$pinned" '"\(.product.name)@\(.product.version)" == $pinned' approval.json > /dev/null || refuse pin
          # Outside the checkout, whose .npmrc could name another registry.
          cd "$RUNNER_TEMP"
          npm pack --ignore-scripts --silent --pack-destination "$RUNNER_TEMP/package-archive" "$pinned" > /dev/null || refuse fetch
          # Two paths, or none, name no file.
          fetched="$(find "$RUNNER_TEMP/package-archive" -mindepth 1)"
          [ -f "$fetched" ] || refuse fetch
          node "$RUNNER_TEMP/package-check/verifier/scripts/verify-cli-package.mjs" install \
            --expected "$RUNNER_TEMP/package-check/expected.json" --expected-sha256 "$expected_sha256" \
            --archive "$fetched" --prefix "$prefix"
`,
  },
  "release-check": {
    name: "release-check",
    mode: "pin",
    indent: 10,
    counts: {},
    text: String.raw`          rm -rf -- "$RUNNER_TEMP/package-check"
          mkdir -m 700 "$RUNNER_TEMP/package-check"
${APPROVED_SET}          cd "$RUNNER_TEMP"
          node "$RUNNER_TEMP/package-check/verifier/scripts/verify-cli-package.mjs" check \
            --expected "$RUNNER_TEMP/package-check/expected.json" --expected-sha256 "$expected_sha256" \
            --prefix "$RUNNER_TEMP/agent-kit-cli"
`,
  },
  "candidate-check": {
    name: "candidate-check",
    mode: "candidate",
    indent: 10,
    counts: {
      candidate: 6,
      manifest_sha256: 1,
      blob_verifier: 2,
      blob_expected_schema: 2,
      blob_builder: 2,
      blob_manifest_schema: 2,
      blob_schema_checker: 2,
    },
    text: String.raw`          verifier="$RUNNER_TEMP/package-check/verifier"
          rm -rf -- "$RUNNER_TEMP/package-check"
          mkdir -m 700 "$RUNNER_TEMP/package-check"
          mkdir -p "$verifier/scripts" "$verifier/cli/src/harness/custom"
          test "$(git --no-replace-objects rev-parse --verify --quiet "$TRUSTED_SHA:{{candidate}}/verifier/scripts/verify-cli-package.mjs")" = "{{blob_verifier}}" || exit 1
          git --no-replace-objects cat-file blob "{{blob_verifier}}" > "$verifier/scripts/verify-cli-package.mjs"
          test "$(git --no-replace-objects rev-parse --verify --quiet "$TRUSTED_SHA:{{candidate}}/verifier/scripts/cli-package-expected.schema.json")" = "{{blob_expected_schema}}" || exit 1
          git --no-replace-objects cat-file blob "{{blob_expected_schema}}" > "$verifier/scripts/cli-package-expected.schema.json"
          test "$(git --no-replace-objects rev-parse --verify --quiet "$TRUSTED_SHA:{{candidate}}/verifier/scripts/candidate-manifest.mjs")" = "{{blob_builder}}" || exit 1
          git --no-replace-objects cat-file blob "{{blob_builder}}" > "$verifier/scripts/candidate-manifest.mjs"
          test "$(git --no-replace-objects rev-parse --verify --quiet "$TRUSTED_SHA:{{candidate}}/verifier/scripts/candidate-manifest.schema.json")" = "{{blob_manifest_schema}}" || exit 1
          git --no-replace-objects cat-file blob "{{blob_manifest_schema}}" > "$verifier/scripts/candidate-manifest.schema.json"
          test "$(git --no-replace-objects rev-parse --verify --quiet "$TRUSTED_SHA:{{candidate}}/verifier/cli/src/harness/custom/schema.mjs")" = "{{blob_schema_checker}}" || exit 1
          git --no-replace-objects cat-file blob "{{blob_schema_checker}}" > "$verifier/cli/src/harness/custom/schema.mjs"
          git --no-replace-objects cat-file blob "$TRUSTED_SHA:{{candidate}}/manifest.json" > "$RUNNER_TEMP/package-check/manifest.json"
          cd "$RUNNER_TEMP"
          node "$RUNNER_TEMP/package-check/verifier/scripts/verify-cli-package.mjs" check \
            --expected "$RUNNER_TEMP/package-check/manifest.json" --expected-sha256 "{{manifest_sha256}}" \
            --prefix "$RUNNER_TEMP/agent-kit-cli"
`,
  },
  held: {
    name: "held",
    mode: "held",
    indent: 10,
    counts: { region: 1 },
    text: String.raw`          echo "refused: region-held: {{region}}" >&2
          exit 1
`,
  },
};

/**
 * Each profile's templates, read from its site's `profile` in the inventory:
 * `pin` for ordinary pin mode, `candidate` for a region an admission names.
 * A profile with no `candidate` can only be held in approved snapshot mode,
 * and a profile not listed here has no region (row 15).
 */
export const PROFILE_TEMPLATES = {
  execution: { pin: TEMPLATES.pin, candidate: TEMPLATES.candidate },
  // Its snapshot text reads Git objects at TRUSTED_SHA, and the job has no checkout.
  "operational records": { pin: TEMPLATES.records, candidate: null },
  "confidential publisher": { pin: TEMPLATES.pin, candidate: TEMPLATES.candidate },
};

/** The inventory's form of a site that installs only what an approval set names. */
export const APPROVED_FETCH = "approved-fetch";
const APPROVED_TEMPLATES = {
  install: { pin: TEMPLATES.release, candidate: TEMPLATES.candidate },
  check: { pin: TEMPLATES["release-check"], candidate: TEMPLATES["candidate-check"] },
};

/**
 * The templates of an install site, from its profile and the form of its line,
 * or those of a check region in that site's job. Null when it has none: a
 * check has a text only beside an install of an approved package.
 * @param {string} profile
 * @param {string} form
 * @param {boolean} [check]
 */
export function templatesOf(profile, form, check = false) {
  // A key of the object's prototype is no profile.
  if (typeof profile !== "string" || !Object.hasOwn(PROFILE_TEMPLATES, profile)) return null;
  const ordinary = PROFILE_TEMPLATES[profile];
  if (form !== APPROVED_FETCH) return check ? null : ordinary;
  if (ordinary.candidate === null) return null;
  return check ? APPROVED_TEMPLATES.check : APPROVED_TEMPLATES.install;
}

// One run each, so an admission names a whole group or none of it (row 16):
// the verify job checks the branch the launch job makes, and a check asks
// whether the package its job installed is still the same.
const TOGETHER = [
  ["implement-launch-cli", "implement-verify-cli"],
  [
    "security-confidential-audit-cli",
    "security-confidential-audit-before",
    "security-confidential-audit-after",
    "security-confidential-publish-cli",
    "security-confidential-publish-before",
    "security-confidential-publish-after",
  ],
];

export class Refusal extends Error {
  constructor(reason, detail) {
    super(`refused: ${reason}: ${detail}`);
    this.reason = reason;
    this.detail = detail;
  }
}

const refuse = (reason, detail) => {
  throw new Refusal(reason, detail);
};

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const byCodePoint = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const utf8 = new TextDecoder("utf-8", { fatal: true });
const indentOf = (line) => line.length - line.trimStart().length;

function placeholderValues(identity) {
  if (identity?.mode === "held") return { region: identity.region };
  if (identity?.mode === "pin") return { name: identity.name, version: identity.version };
  if (identity?.mode === "candidate") {
    const values = { candidate: identity.candidate, manifest_sha256: identity.manifest_sha256 };
    VERIFIER_FILES.forEach((path, i) => {
      values[BLOB_PLACEHOLDERS[i]] = identity.verifier_blobs?.[path];
    });
    return values;
  }
  return null;
}

// What a template's output may not hold: each could reach past the step's
// script, into the job's keys, its secrets or its outputs, or forge a marker.
const TEMPLATE_RULES = [
  ["tab", (line) => line.includes("\t")],
  ["expression", (line) => line.includes("${{")],
  ["secrets", (line) => line.includes("secrets.")],
  ["GITHUB_ENV", (line) => line.includes("GITHUB_ENV")],
  ["GITHUB_PATH", (line) => line.includes("GITHUB_PATH")],
  ["GITHUB_OUTPUT", (line) => line.includes("GITHUB_OUTPUT")],
  ["GITHUB_STATE", (line) => line.includes("GITHUB_STATE")],
  ["workflow command", (line) => /^(?:::|echo "::)/.test(line.trimStart())],
  ["marker", (line) => MARKER_LIKE.test(line)],
];

function checkLines(text, indent, where) {
  if (!text.endsWith("\n") || text.includes("\r") || text.includes("\uFEFF")) {
    refuse("template-invalid", `${where}: line ends`);
  }
  for (const line of text.slice(0, -1).split("\n")) {
    if (!line.startsWith(" ".repeat(indent)) || line.trim() === "") {
      refuse("template-invalid", `${where}: indentation`);
    }
    for (const [rule, breaks] of TEMPLATE_RULES) {
      if (breaks(line)) refuse("template-invalid", `${where}: ${rule}`);
    }
  }
}

/**
 * A region's text: `template` with each placeholder replaced by the
 * identity's value. Throws a Refusal `template-invalid` when a placeholder's
 * count differs from the one the template declares or the output breaks a
 * template rule.
 * @param {{ mode: string, indent: number, counts: Record<string, number>, text: string }} template
 * @param {object} identity
 */
export function render(template, identity) {
  const where = `${template?.name ?? template?.mode ?? "unknown"} template`;
  const values = placeholderValues(identity);
  if (values === null || template?.mode !== identity.mode) refuse("template-invalid", where);
  if (typeof template.text !== "string" || !Number.isInteger(template.indent)) {
    refuse("template-invalid", where);
  }
  const counts = {};
  for (const m of template.text.matchAll(PLACEHOLDER)) counts[m[1]] = (counts[m[1]] ?? 0) + 1;
  const declared = template.counts ?? {};
  for (const name of new Set([...Object.keys(counts), ...Object.keys(declared)])) {
    if (counts[name] !== declared[name] || typeof values[name] !== "string") {
      refuse("template-invalid", `${where}: placeholder ${name}`);
    }
  }
  const out = template.text.replace(PLACEHOLDER, (_, name) => values[name]);
  if (/\{\{|\}\}/.test(out)) refuse("template-invalid", `${where}: placeholder`);
  checkLines(out, template.indent, where);
  return out;
}

const isCandidateDir = (dir) => CANDIDATE_DIR.test(dir) && !dir.split("/").includes("..");

const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
const VALUE_FORMS = {
  candidate: "[A-Za-z0-9._/-]+",
  manifest_sha256: "[0-9a-f]{64}",
  ...Object.fromEntries(BLOB_PLACEHOLDERS.map((name) => [name, "[0-9a-f]{40}|[0-9a-f]{64}"])),
};

// The candidate's check with any admitted values, the same one wherever a
// placeholder repeats.
const CANDIDATE_CHECK = (() => {
  const { text } = TEMPLATES["candidate-check"];
  const seen = new Set();
  let source = "";
  let at = 0;
  for (const m of text.matchAll(PLACEHOLDER)) {
    source += escaped(text.slice(at, m.index));
    source += seen.has(m[1]) ? `\\k<${m[1]}>` : `(?<${m[1]}>${VALUE_FORMS[m[1]]})`;
    seen.add(m[1]);
    at = m.index + m[0].length;
  }
  return new RegExp(`^${source}${escaped(text.slice(at))}$`);
})();

/**
 * Whether `body` is one of the texts that the resolver writes into the check
 * region `region`: the check of an approved release, that of a candidate, or
 * the region held.
 * @param {string} region
 * @param {string} body the lines between the markers, with their indentation
 */
export function isCheckText(region, body) {
  if (body === render(TEMPLATES["release-check"], { mode: "pin" })) return true;
  if (body === render(TEMPLATES.held, { mode: "held", region })) return true;
  const found = CANDIDATE_CHECK.exec(body);
  return found !== null && isCandidateDir(found.groups.candidate);
}

/**
 * The Resolver regions of one file, in order. Throws a Refusal
 * `region-markers` for a malformed, nested, unclosed or unopened marker, a
 * name used twice, or a CR or byte-order mark in a file that holds a marker.
 * @param {string} path
 * @param {string} text
 */
export function regionsOf(path, text) {
  if (!MARKER_LIKE.test(text)) return [];
  if (text.includes("\r") || text.includes("\uFEFF")) refuse("region-markers", path);
  const lines = text.split("\n");
  const regions = [];
  let open = null;
  lines.forEach((line, i) => {
    if (!MARKER_LIKE.test(line)) return;
    const m = MARKER.exec(line);
    if (!m) refuse("region-markers", `${path}:${i + 1}`);
    const [, spaces, slash, name] = m;
    if (slash === "") {
      if (open) refuse("region-markers", `${path}:${i + 1}`);
      if (regions.some((r) => r.name === name)) refuse("region-markers", name);
      open = { name, file: path, open: i, indent: spaces.length };
      return;
    }
    if (!open || open.name !== name) refuse("region-markers", `${path}:${i + 1}`);
    regions.push({
      ...open,
      close: i,
      closeIndent: spaces.length,
      body: lines
        .slice(open.open + 1, i)
        .map((l) => `${l}\n`)
        .join(""),
    });
    open = null;
  });
  if (open) refuse("region-markers", open.name);
  return regions;
}

/**
 * `text` with the lines between each named region's markers replaced by its
 * rendered text; every byte outside the markers stays.
 * @param {string} text
 * @param {Record<string, string>} regions rendered text by region name
 */
export function rewrite(text, regions) {
  const found = regionsOf("text", text);
  const lines = text.split("\n");
  const out = [];
  let at = 0;
  for (const r of found) {
    if (!Object.hasOwn(regions, r.name)) continue;
    checkLines(regions[r.name], r.indent, r.name);
    out.push(...lines.slice(at, r.open + 1), ...regions[r.name].slice(0, -1).split("\n"));
    at = r.close;
  }
  out.push(...lines.slice(at));
  return out.join("\n");
}

/**
 * The ordinary pin identity from the text of cli/package.json.
 * @param {string | null} text
 */
export function pinIdentity(text) {
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    refuse("pin-source", PACKAGE_FILE);
  }
  if (!isObject(pkg)) refuse("pin-source", PACKAGE_FILE);
  if (pkg.name !== PACKAGE) refuse("pin-source", `${PACKAGE_FILE}: name`);
  if (typeof pkg.version !== "string" || !PIN_VERSION.test(pkg.version)) {
    refuse("pin-source", `${PACKAGE_FILE}: version`);
  }
  return { mode: "pin", name: pkg.name, version: pkg.version };
}

const OPTIONS = ["candidate", "admission", "admission-sha256"];

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command !== "generate" && command !== "check") refuse("usage", "command");
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const match = /^--([a-z0-9-]+)(?:=(.*))?$/s.exec(rest[i]);
    const name = match?.[1];
    if (!match || !OPTIONS.includes(name)) refuse("usage", "option");
    if (Object.hasOwn(options, name)) refuse("usage", `--${name}`);
    let value = match[2];
    if (value === undefined) {
      if (i + 1 >= rest.length) refuse("usage", `--${name}`);
      value = rest[++i];
    }
    if (value === "") refuse("usage", `--${name}`);
    options[name] = value;
  }
  const given = (name) => Object.hasOwn(options, name);
  if ((given("admission") || given("admission-sha256")) && !given("candidate")) {
    refuse("usage", "--candidate");
  }
  if (given("admission") !== given("admission-sha256")) {
    refuse("usage", given("admission") ? "--admission-sha256" : "--admission");
  }
  if (given("candidate")) {
    if (!isCandidateDir(options.candidate)) refuse("usage", "--candidate");
  }
  return { command, options };
}

// Absolute entries alone, as the verifier searches.
const SEARCH = (process.env.PATH ?? "").split(delimiter).filter((folder) => isAbsolute(folder));
const SEARCH_PATH = SEARCH.join(delimiter);
const childEnv = (home) => ({ PATH: SEARCH_PATH, HOME: home, NODE_V8_COVERAGE: undefined });

function onPath(name) {
  for (const folder of SEARCH) {
    const candidate = join(folder, name);
    try {
      const info = statSync(candidate);
      if (info.isFile() && (info.mode & 0o111) !== 0) return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

function gitRunner(home) {
  const gitPath = onPath("git");
  return (args, input) => {
    if (gitPath === null) return { ok: false, status: null, stdout: "" };
    const run = spawnSync(
      gitPath,
      ["--no-replace-objects", "-c", "core.fsmonitor=false", ...args],
      {
        cwd: ROOT,
        env: childEnv(home),
        input,
        maxBuffer: 256 * 1024 * 1024,
      },
    );
    return {
      ok: run.status === 0 && !run.error,
      status: run.error ? null : run.status,
      stdout: run.stdout?.toString("utf8") ?? "",
    };
  };
}

function readRegular(path) {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > MAX_FILE) return null;
    return readFileSync(path);
  } catch {
    return null;
  }
}

function realMoment(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(text);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const at = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(at);
  const same =
    back.getUTCFullYear() === y &&
    back.getUTCMonth() === mo - 1 &&
    back.getUTCDate() === d &&
    back.getUTCHours() === h &&
    back.getUTCMinutes() === mi &&
    back.getUTCSeconds() === s;
  return same ? at : null;
}

// Rows 3 to 7: the admission file alone, before any snapshot file is read.
function readAdmission(options) {
  if (!Object.hasOwn(options, "admission")) refuse("admission-absent", "--admission");
  const bytes = readRegular(resolve(options.admission));
  if (bytes === null) refuse("admission-absent", "--admission");
  const digest = options["admission-sha256"];
  if (!/^[0-9a-f]{64}$/.test(digest) || sha256(bytes) !== digest) {
    refuse("admission-digest", "--admission-sha256");
  }
  let value;
  try {
    value = JSON.parse(utf8.decode(bytes));
  } catch {
    refuse("admission-invalid", "--admission");
  }
  if (!isObject(value)) refuse("admission-invalid", "--admission");
  if (problems(ADMISSION_SCHEMA, value).length > 0) refuse("admission-invalid", "schema");
  if (!serialise(value).equals(bytes)) refuse("admission-invalid", "canonical bytes");
  const expires = realMoment(value.expires);
  if (expires === null) refuse("admission-invalid", "expires");
  if (!LOGIN.test(value.approver)) refuse("admission-invalid", "approver");
  const sorted = [...value.regions].sort(byCodePoint);
  if (new Set(sorted).size !== sorted.length || sorted.some((r, i) => r !== value.regions[i])) {
    refuse("admission-invalid", "regions");
  }
  if (value.state === "revoked") refuse("admission-revoked", "state");
  // The clock's one read.
  if (expires <= Date.now()) refuse("admission-stale", "expires");
  return value;
}

function realFolders(root, rel) {
  let at = root;
  for (const part of rel.split("/")) {
    at = join(at, part);
    try {
      if (!lstatSync(at).isDirectory()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

// Rows 8 to 11: the snapshot folder against the admission and the repository.
function readSnapshot(dir, admission, git) {
  const base = join(ROOT, dir);
  const inFolders = (rel) => realFolders(ROOT, dirname(join(dir, rel)));
  const file = (rel) => (inFolders(rel) ? readRegular(join(base, rel)) : null);
  const manifestBytes = file("manifest.json");
  if (manifestBytes === null) refuse("snapshot", `${dir}/manifest.json`);
  // Its presence alone: the verifier is what reads and compares the archive.
  let archive = false;
  try {
    archive = inFolders("cli.tgz") && lstatSync(join(base, "cli.tgz")).isFile();
  } catch {
    // Missing.
  }
  if (!archive) refuse("snapshot", `${dir}/cli.tgz`);
  const copies = VERIFIER_FILES.map((path) => {
    const bytes = file(`verifier/${path}`);
    if (bytes === null) refuse("snapshot", `${dir}/verifier/${path}`);
    return bytes;
  });
  const commit = admission.verifier_commit;
  const type = git(["cat-file", "-t", commit]);
  const named = git(["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]);
  if (!type.ok || type.stdout.trim() !== "commit" || named.stdout.trim() !== commit) {
    refuse("snapshot", "verifier_commit");
  }
  const blobs = {};
  VERIFIER_FILES.forEach((path, i) => {
    const at = git(["rev-parse", "--verify", "--quiet", `${commit}:${path}`]);
    const id = at.stdout.trim();
    const kind = at.ok ? git(["cat-file", "-t", id]) : null;
    const copy = git(["hash-object", "--no-filters", "-t", "blob", "--stdin"], copies[i]);
    if (!kind?.ok || kind.stdout.trim() !== "blob" || !copy.ok || copy.stdout.trim() !== id) {
      refuse("snapshot", `${dir}/verifier/${path}`);
    }
    blobs[path] = id;
  });
  const manifestSha = sha256(manifestBytes);
  if (manifestSha !== admission.manifest_sha256) refuse("admission-mismatch", manifestSha);
  let manifest;
  try {
    manifest = JSON.parse(utf8.decode(manifestBytes));
    if (!isObject(manifest) || !serialise(manifest).equals(manifestBytes)) throw new Error();
  } catch {
    refuse("manifest-invalid", `${dir}/manifest.json`);
  }
  const problem = manifestProblem(manifest);
  if (problem !== null || manifest.version !== 1) {
    refuse("manifest-invalid", problem ?? "version");
  }
  const candidate = manifest.subject.repository.commit;
  const shallow = git(["rev-parse", "--is-shallow-repository"]);
  if (!shallow.ok || shallow.stdout.trim() !== "false") refuse("self-verification", "shallow");
  // `--no-replace-objects` leaves a grafts file in force, and a graft can make
  // any commit an ancestor of the candidate.
  const grafts = git(["rev-parse", "--git-path", "info/grafts"]);
  if (!grafts.ok || grafts.stdout.trim() === "") refuse("self-verification", "grafts");
  try {
    lstatSync(resolve(ROOT, grafts.stdout.trim()));
    refuse("self-verification", "grafts");
  } catch (e) {
    if (e instanceof Refusal || e?.code !== "ENOENT") refuse("self-verification", "grafts");
  }
  const kind = git(["cat-file", "-t", candidate]);
  if (!kind.ok || kind.stdout.trim() !== "commit") refuse("self-verification", candidate);
  if (candidate === commit) refuse("self-verification", candidate);
  if (!git(["merge-base", "--is-ancestor", commit, candidate]).ok) {
    refuse("self-verification", candidate);
  }
  return {
    mode: "candidate",
    manifest_sha256: manifestSha,
    verifier_commit: commit,
    verifier_blobs: blobs,
    candidate: dir,
  };
}

function trackedWorkflows(git) {
  const listed = git(["ls-files", "-z"]);
  if (!listed.ok) refuse("region-markers", "git ls-files");
  return listed.stdout
    .split("\0")
    .filter((path) => /\.ya?ml$/i.test(path))
    .map((path) => {
      const bytes = readRegular(join(ROOT, path));
      return { path, text: bytes === null ? "" : bytes.toString("utf8") };
    });
}

/** Each region that the inventory names, with what gives it its templates. */
function inventoryRegions(text) {
  let inventory;
  try {
    inventory = JSON.parse(text);
  } catch {
    refuse("region-inventory", INVENTORY);
  }
  const out = new Map();
  for (const site of Array.isArray(inventory?.sites) ? inventory.sites : []) {
    for (const form of Array.isArray(site?.forms) ? site.forms : []) {
      if (!Object.hasOwn(form ?? {}, "resolver")) continue;
      const name = form.resolver;
      if (typeof name !== "string" || out.has(name) || !isObject(site.key)) {
        refuse("region-inventory", INVENTORY);
      }
      out.set(name, { key: site.key, profile: site.profile, form: form.form, check: false });
    }
  }
  const installs = [...out.values()];
  const checks = inventory?.checks ?? [];
  if (!Array.isArray(checks)) refuse("region-inventory", INVENTORY);
  for (const entry of checks) {
    const { key, resolver: name } = isObject(entry) ? entry : {};
    if (typeof name !== "string" || out.has(name) || !isObject(key)) {
      refuse("region-inventory", INVENTORY);
    }
    const own = installs.filter((site) => site.key.file === key.file && site.key.job === key.job);
    const { profile, form } = own.length === 1 ? own[0] : {};
    out.set(name, { key, profile, form, check: true });
  }
  return out;
}

// Which step's `run` block scalar each line of a workflow sits in, with the
// block's own indentation; yaml-subset.mjs gives no line numbers.
function scriptBlocks(lines) {
  const out = [];
  let inJobs = false;
  let job = null;
  let jobIndent = null;
  let stepsIndent = null;
  let itemIndent = null;
  let step = -1;
  let stepKeyIndent = null;
  let block = null;
  let blocks = 0;
  lines.forEach((raw, i) => {
    const ind = indentOf(raw);
    if (block) {
      if (raw.trim() === "" || ind > block.keyIndent) {
        if (raw.trim() !== "") block.indent ??= ind;
        out[i] = block.run ? block : null;
        return;
      }
      block = null;
    }
    out[i] = null;
    if (raw.trim() === "" || raw.trimStart().startsWith("#")) return;
    if (ind === 0) {
      inJobs = /^jobs:\s*(#.*)?$/.test(raw);
      job = null;
      jobIndent = null;
      stepsIndent = null;
      step = -1;
      return;
    }
    if (!inJobs) return;
    jobIndent ??= ind;
    if (ind === jobIndent) {
      job = /^\s*("[^"]*"|'[^']*'|[^:\s]+)\s*:/.exec(raw)?.[1]?.replace(/^["']|["']$/g, "") ?? "";
      stepsIndent = null;
      step = -1;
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
        stepKeyIndent = keyIndent;
        content = rest;
      }
    }
    if (stepsIndent === null && /^steps:\s*(#.*)?$/.test(content)) {
      stepsIndent = ind;
      itemIndent = null;
      step = -1;
    }
    const key = /^([\w-]+):\s*(.*)$/.exec(content);
    if (key && /^[|>][-+0-9]*\s*(#.*)?$/.test(key[2])) {
      block = {
        id: ++blocks,
        keyIndent,
        indent: null,
        job,
        step: step >= 0 ? step : null,
        // The step's own `run` key alone, never one nested under another key.
        run: key[1] === "run" && step >= 0 && keyIndent === stepKeyIndent,
      };
    }
  });
  return out;
}

function stepIndex(parsed, key) {
  const steps = parsed?.jobs?.[key.job]?.steps;
  if (!Array.isArray(steps)) return -1;
  let i = steps.findIndex((s) => isObject(s) && s.id === key.step);
  if (i < 0) i = steps.findIndex((s) => isObject(s) && s.id === undefined && s.name === key.step);
  return i;
}

// Rows 14 and 17: where each region sits, and what its job holds around it.
function placeRegion(region, key, files) {
  const text = files.get(region.file);
  if (key.file !== region.file) refuse("region-misplaced", region.name);
  let parsed;
  try {
    parsed = parseYamlSubset(text);
  } catch {
    refuse("region-misplaced", region.name);
  }
  const index = stepIndex(parsed, key);
  const blocks = scriptBlocks(text.split("\n"));
  const a = blocks[region.open];
  const b = blocks[region.close];
  if (
    index < 0 ||
    !a ||
    a !== b ||
    a.job !== key.job ||
    a.step !== index ||
    a.indent !== region.indent ||
    region.closeIndent !== region.indent
  ) {
    refuse("region-misplaced", region.name);
  }
  // The parse must agree that both markers are in the step's own script.
  const script = parsed.jobs[key.job].steps[index].run;
  const lines = typeof script === "string" ? script.split("\n").map((l) => l.trim()) : [];
  for (const marker of [
    `# generated:cli-resolver:${region.name}`,
    `# /generated:cli-resolver:${region.name}`,
  ]) {
    if (!lines.includes(marker)) refuse("region-misplaced", region.name);
  }
  return { parsed, index };
}

// Two sites set TRUSTED_SHA in the job's `env`, not the step's.
function checkTrustedCheckout(region, key, { parsed, index }) {
  const job = parsed.jobs[key.job];
  const checkout = job.steps
    .slice(0, index)
    .some((s) => isObject(s) && /^actions\/checkout@/.test(String(s.uses ?? "")));
  const sets = (env) => isObject(env) && Object.hasOwn(env, "TRUSTED_SHA");
  if (!checkout || !(sets(job.steps[index].env) || sets(job.env))) {
    refuse("no-trusted-checkout", region.name);
  }
}

// Row 15.
const profileOf = (region, { profile, form, check }) =>
  templatesOf(profile, form, check) ?? refuse("region-profile", region.name);

// Row 16: an admission names only regions with snapshot text, and each group
// of TOGETHER whole.
function checkScope(admission, profiles) {
  for (const name of admission.regions) {
    if (!profiles.has(name) || profiles.get(name).candidate === null) {
      refuse("admission-scope", name);
    }
  }
  for (const group of TOGETHER) {
    const missing = group.filter((name) => !admission.regions.includes(name));
    if (missing.length > 0 && missing.length < group.length) refuse("admission-scope", missing[0]);
  }
}

/** Every region and each file as `generate` would leave it. Writes nothing. */
function renderRegions(options, git) {
  let identity;
  let admission = null;
  if (Object.hasOwn(options, "candidate")) {
    admission = readAdmission(options);
    identity = readSnapshot(options.candidate, admission, git);
  } else {
    const bytes = readRegular(join(ROOT, PACKAGE_FILE));
    identity = pinIdentity(bytes === null ? null : bytes.toString("utf8"));
  }

  const workflows = trackedWorkflows(git);
  const files = new Map(workflows.map((f) => [f.path, f.text]));
  const regions = workflows.flatMap((f) => regionsOf(f.path, f.text));
  const seen = new Set();
  for (const r of regions) {
    if (seen.has(r.name)) refuse("region-markers", r.name);
    seen.add(r.name);
  }

  const inventoryBytes = readRegular(join(ROOT, INVENTORY));
  if (inventoryBytes === null) refuse("region-inventory", INVENTORY);
  const named = inventoryRegions(inventoryBytes.toString("utf8"));
  for (const name of named.keys()) if (!seen.has(name)) refuse("region-inventory", name);
  for (const r of regions) if (!named.has(r.name)) refuse("region-inventory", r.name);

  const places = regions.map((r) => placeRegion(r, named.get(r.name).key, files));
  const profiles = new Map(regions.map((r) => [r.name, profileOf(r, named.get(r.name))]));
  // In approved snapshot mode a region the admission does not name is held:
  // it installs nothing and never falls back to the pin.
  const held = (r) => admission !== null && !admission.regions.includes(r.name);
  if (admission !== null) {
    checkScope(admission, profiles);
    regions.forEach((r, i) => {
      if (!held(r)) checkTrustedCheckout(r, named.get(r.name).key, places[i]);
    });
  }

  const rendered = Object.fromEntries(
    regions.map((r) => {
      if (held(r)) return [r.name, render(TEMPLATES.held, { mode: "held", region: r.name })];
      const templates = profiles.get(r.name);
      return [r.name, render(admission === null ? templates.pin : templates.candidate, identity)];
    }),
  );
  const changes = [];
  for (const path of new Set(regions.map((r) => r.file))) {
    const before = files.get(path);
    const after = rewrite(before, rendered);
    changes.push({ path, before, after });
  }
  const drifted = regions.filter((r) => r.body !== rendered[r.name]).map((r) => r.name);
  return { regions, changes, drifted, held, manifestSha256: identity.manifest_sha256 };
}

function run({ command, options }, git) {
  const { regions, changes, drifted, held } = renderRegions(options, git);
  const line = (r, result) => `${r.name}: ${result}${held(r) ? " (held)" : ""}`;

  if (command === "check") {
    if (drifted.length > 0) refuse("region-drift", drifted.join(", "));
    return regions.map((r) => line(r, "ok"));
  }
  for (const { path, before, after } of changes) {
    if (after !== before) writeFileSync(join(ROOT, path), after);
  }
  return regions.map((r) => line(r, drifted.includes(r.name) ? "written" : "unchanged"));
}

/**
 * Runs `generate` or `check` at the repository holding this script.
 * @param {string[]} argv
 * @returns {string[]} one result line per region
 */
export function execute(argv) {
  const args = parseArgs(argv);
  return withGit((git) => run(args, git));
}

/**
 * The text of each file that holds a region, as `generate` would write it for
 * these options, and the digest of the manifest that it read for them. It
 * writes nothing.
 * @param {string[]} argv the options of `check`, without the command
 * @returns {{ changes: { path: string, before: string, after: string }[], manifestSha256?: string }}
 */
export function renderedFiles(argv) {
  const { options } = parseArgs(["check", ...argv]);
  return withGit((git) => {
    const { changes, manifestSha256 } = renderRegions(options, git);
    return { changes, manifestSha256 };
  });
}

function withGit(use) {
  const temp = mkdtempSync(join(TEMP_ROOT, `cli-resolver-${process.pid}-`));
  try {
    const home = join(temp, "home");
    mkdirSync(home);
    return use(gitRunner(home));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === SCRIPT) {
  try {
    for (const line of execute(process.argv.slice(2))) console.log(line);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    console.error(e.message);
    process.exitCode = 1;
  }
}
