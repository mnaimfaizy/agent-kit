// Reads the repository's comment audit config and ledger. A missing key takes
// its default, every rule defaults to off, and a bad value is a named problem
// with its line, never a silent default.

import { posix } from "node:path";

import { nodeOf, parseJson, parseYaml } from "./parse.mjs";

/** The first file present is the config. */
export const CONFIG_FILES = [
  "comment-audit.config.yml",
  "comment-audit.config.yaml",
  "comment-audit.config.json",
];

export const DEFAULT_MAX_LINES = 8;
export const DEFAULT_LEDGER = "comment-audit.ledger.json";
export const DEFAULT_MAX_TICKETS = 5;

const SCOPES = ["header", "doc", "inline", "any"];
const SEVERITIES = ["off", "warn", "fail"];
const BUILTIN = {
  references: SEVERITIES,
  history: SEVERITIES,
  "header-length": SEVERITIES,
  divider: SEVERITIES,
  // A judgment call, so it can never fail a build.
  "restates-name": ["off", "warn"],
};

/**
 * @typedef {{builtin: Record<string, {severity: string, max_lines?: number}>,
 *   custom: {name: string, regex: RegExp, scope: string, message: string,
 *   severity: string}[]}} Rules
 * @typedef {{exclude: string[], ledger: string, max_tickets_per_run: number,
 *   rules: Rules}} Config
 */

const either = (list) => `${list.slice(0, -1).join(", ")} or ${list.at(-1)}`;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Words matched whole, in any case, across line breaks. */
function wordRegex(list) {
  const alternatives = list.map((words) => words.trim().split(/\s+/).map(escape).join("\\s+"));
  return new RegExp(`(?<![A-Za-z0-9_])(?:${alternatives.join("|")})(?![A-Za-z0-9_])`, "gi");
}

function validate(root) {
  const problems = [];
  const bad = (node, message) => problems.push(`line ${node.line}: ${message}`);
  const empty = (node) => node === undefined || node.value === null;

  /** The mapping under a node, with unknown keys reported; empty when absent. */
  function mapping(node, name, keys) {
    if (empty(node)) return new Map();
    if (!(node.value instanceof Map)) {
      bad(node, `${name ? `\`${name}\`` : "the config"} must be a mapping`);
      return new Map();
    }
    for (const [key, child] of node.value)
      if (!keys.includes(key)) bad(child, `unknown key \`${name ? `${name}.` : ""}${key}\``);
    return node.value;
  }

  function list(node, name) {
    if (empty(node)) return [];
    if (Array.isArray(node.value)) return node.value;
    bad(node, `\`${name}\` must be a list`);
    return [];
  }

  function string(node, name, fallback) {
    if (empty(node)) return fallback;
    if (typeof node.value === "string" && node.value !== "") return node.value;
    bad(node, `\`${name}\` must be a non-empty string`);
    return fallback;
  }

  function choice(node, name, allowed, fallback) {
    if (empty(node)) return fallback;
    if (allowed.includes(node.value)) return node.value;
    bad(node, `\`${name}\` must be ${either(allowed)}`);
    return fallback;
  }

  function count(node, name, fallback) {
    if (empty(node)) return fallback;
    if (/^[1-9]\d*$/.test(String(node.value))) return Number(node.value);
    bad(node, `\`${name}\` must be a whole number above 0`);
    return fallback;
  }

  // In the form git lists paths, which is how the gate looks the ledger up.
  function ledgerPath(node) {
    const written = string(node, "ledger", DEFAULT_LEDGER).replaceAll("\\", "/");
    const path = posix.normalize(written);
    if (!/^(?:\/|[A-Za-z]:|\.\.(?:\/|$))/.test(path)) return path;
    bad(node, "`ledger` points outside the repository; give a path from its root");
    return DEFAULT_LEDGER;
  }

  function pattern(node, name) {
    if (Array.isArray(node.value)) {
      const words = node.value.map((item) => item.value);
      if (words.length && words.every((word) => typeof word === "string" && word.trim()))
        return wordRegex(words);
    } else if (typeof node.value === "string" && node.value.trim()) {
      const written = /^\/(.+)\/([imsu]*)$/.exec(node.value);
      if (!written && !node.value.startsWith("/")) return wordRegex([node.value]);
      if (!written) {
        bad(node, `\`${name}\` starts with / but is not /expression/ with flags from imsu`);
        return null;
      }
      try {
        return new RegExp(written[1], [...new Set(`${written[2]}gm`)].join(""));
      } catch (error) {
        bad(node, `\`${name}\` is not a valid regular expression: ${error.message}`);
        return null;
      }
    }
    bad(node, `\`${name}\` must be words or a /regular expression/`);
    return null;
  }

  const keys = ["exclude", "ledger", "max_tickets_per_run", "rules", "custom_rules"];
  const top = mapping(root, "", keys);

  const exclude = list(top.get("exclude"), "exclude").map((node) => string(node, "exclude", ""));
  const ledger = ledgerPath(top.get("ledger"));
  const maxTickets = count(
    top.get("max_tickets_per_run"),
    "max_tickets_per_run",
    DEFAULT_MAX_TICKETS,
  );

  const builtinNodes = mapping(top.get("rules"), "rules", Object.keys(BUILTIN));
  const builtin = {};
  for (const [name, severities] of Object.entries(BUILTIN)) {
    const at = `rules.${name}`;
    const capped = name === "header-length";
    const keys = capped ? ["severity", "max_lines"] : ["severity"];
    const settings = mapping(builtinNodes.get(name), at, keys);
    builtin[name] = {
      severity: choice(settings.get("severity"), `${at}.severity`, severities, "off"),
      ...(capped && {
        max_lines: count(settings.get("max_lines"), `${at}.max_lines`, DEFAULT_MAX_LINES),
      }),
    };
  }

  const custom = [];
  list(top.get("custom_rules"), "custom_rules").forEach((node, index) => {
    const at = `custom_rules[${index}]`;
    const keys = ["name", "pattern", "scope", "message", "severity"];
    const rule = mapping(node, at, keys);
    const missing = ["name", "pattern"].filter((key) => empty(rule.get(key)));
    if (missing.length) return bad(node, `\`${at}\` needs \`${missing.join("` and `")}\``);
    const name = string(rule.get("name"), `${at}.name`, "");
    const regex = pattern(rule.get("pattern"), `${at}.pattern`);
    const scope = choice(rule.get("scope"), `${at}.scope`, SCOPES, "any");
    const severity = choice(rule.get("severity"), `${at}.severity`, SEVERITIES, "warn");
    const message = string(rule.get("message"), `${at}.message`, `matches the "${name}" rule`);
    if (regex) custom.push({ name, regex, scope, severity, message });
  });

  const config = { exclude, ledger, max_tickets_per_run: maxTickets, rules: { builtin, custom } };
  return { config, problems };
}

function globRegex(glob) {
  const source = glob.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (token) => {
    if (token === "**/") return "(?:.*/)?";
    if (token === "**") return ".*";
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    return `\\${token}`;
  });
  return new RegExp(`^${source}$`);
}

export function excluder({ exclude }) {
  const patterns = exclude.map(globRegex);
  return (path) => patterns.some((pattern) => pattern.test(path));
}

/** The rules of a config held as a plain object. Throws on a bad one. */
export function rulesFrom(object) {
  const { config, problems } = validate(nodeOf(object));
  if (problems.length) throw new Error(problems.join("\n"));
  return config.rules;
}

/**
 * Find and read the config.
 *
 * @param {(path: string) => string | null} read a repository file, or null when
 *   it is not there
 * @returns {{path: string | null, config: Config, problems: string[]}} `path` is
 *   null when there is no config file, and then every rule is off
 */
export function readConfig(read) {
  for (const path of CONFIG_FILES) {
    const text = read(path);
    if (text === null) continue;
    const parsed = (path.endsWith(".json") ? parseJson : parseYaml)(text);
    const checked = validate(parsed.node ?? nodeOf({}));
    return { path, config: checked.config, problems: [...parsed.problems, ...checked.problems] };
  }
  return { path: null, config: validate(nodeOf({})).config, problems: [] };
}

/**
 * Read the ledger: `{"entries": [{"path", "fingerprint", "reason", "by", "at"}]}`.
 *
 * @param {string} path the config's `ledger`
 * @param {(path: string) => string | null} read
 * @returns {{entries: {path: string, fingerprint: string}[], problems: string[]}}
 */
export function readLedger(path, read) {
  const text = read(path);
  if (text === null) return { entries: [], problems: [] };
  const broken = (why) => ({ entries: [], problems: [`${path}: ${why}`] });
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return broken(`not valid JSON: ${error.message}`);
  }
  const entries = parsed?.entries;
  const complete = (entry) =>
    typeof entry?.path === "string" && typeof entry.fingerprint === "string";
  if (!Array.isArray(entries) || !entries.every(complete))
    return broken("expected `entries`, each with a `path` and a `fingerprint`");
  return { entries, problems: [] };
}
