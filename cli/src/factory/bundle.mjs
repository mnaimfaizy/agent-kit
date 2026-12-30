// Builds the Kit-owned bundle, `.github/agent-factory/sweep.mjs` (ADR 0043): the
// sweep's modules joined into one file, so the Workflow engine's dispatcher runs
// it from the Consumer's checkout with `node` and nothing else. It is a plain
// concatenation, not a bundler: no dependency and no build tool. It follows
// each module's relative imports from the entry, orders the modules so each
// comes after what it imports, drops those imports and the `export` keywords,
// and hoists the `node:` imports. It refuses what it cannot join safely: an
// aliased or non-relative, non-`node:` import, `export {}` and `export default`,
// and two modules that declare the same top-level name.
//
//   node cli/src/factory/bundle.mjs            write the bundle
//   node cli/src/factory/bundle.mjs --check    exit 1 if the bundle is stale
//
// scripts/factory-bundle.test.mjs holds the committed bundle equal to this
// output.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "../../..");
export const ENTRY = "cli/src/factory/sweep/actions-main.mjs";
export const BUNDLE_PATH = ".github/agent-factory/sweep.mjs";
/** The normal path's publisher imports this one: the same evaluator, summary and triage modules, with the entry's exports kept. */
export const RUNTIME_ENTRY = "cli/src/plan/runtime-entry.mjs";
export const RUNTIME_BUNDLE_PATH = ".github/agent-runtime/plan-evaluate.mjs";

/**
 * The modules joined in a scope of their own with what they import, because names there clash with
 * the rest. Only the module's one export comes out, and a module needed on both sides is refused.
 */
export const SCOPED = Object.freeze(["cli/src/factory/sweep/delivery-policy.mjs"]);

const IMPORT = /^import\s+(?:([\s\S]*?)\s+from\s+)?"([^"]+)";[ \t]*\n/gm;
const DECLARATION =
  /^(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;
const EXPORTED = /^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;
// How a module reads its schema when it loads. The bundle has no file beside it, so the schema is
// written in its place.
const SCHEMA_FILE =
  /JSON\.parse\(\s*readFileSync\(\s*new URL\(\s*"([^"]+\.schema\.json)",\s*import\.meta\.url,?\s*\),\s*"utf8",?\s*\),?\s*\)/g;

const beside = (path, spec) =>
  relative(".", join(dirname(path), spec))
    .split("\\")
    .join("/");

/**
 * The modules to join, dependencies first. `read(path)` returns a repo-relative file's text. What a
 * module of `scoped` imports is not followed.
 */
export function moduleOrder(entry, read, scoped = []) {
  const order = [];
  const seen = new Set();
  const visit = (path, via) => {
    if (seen.has(path)) return;
    seen.add(path);
    const text = read(path);
    if (text === null) throw new Error(`bundle: ${path} (imported by ${via}) does not exist`);
    if (path === entry || !scoped.includes(path)) {
      for (const m of text.matchAll(IMPORT)) {
        const spec = m[2];
        if (spec.startsWith(".")) visit(beside(path, spec), path);
      }
    }
    order.push(path);
  };
  visit(entry, "the entry");
  return order;
}

/** The bundle text for `entry`; with `runtime`, the entry's own exports stay, for a module that imports the file. */
export function buildBundle({ entry = ENTRY, read, runtime = false, scoped = SCOPED }) {
  const outer = moduleOrder(entry, read, scoped);
  const hoisted = new Map(); // node: module -> Set of named imports, or null for a side-effect import
  const joined = new Set(outer);
  const order = [];

  const partOf = (path, declared) => {
    let text = read(path).replace(SCHEMA_FILE, (_, spec) => {
      const schema = read(beside(path, spec));
      if (schema === null) throw new Error(`bundle: ${path} reads ${spec}, which does not exist`);
      return JSON.stringify(JSON.parse(schema));
    });
    if (text.includes("import.meta")) {
      throw new Error(`bundle: ${path} uses import.meta, which the bundle has no file for`);
    }
    for (const m of text.matchAll(IMPORT)) {
      const [, clause, spec] = m;
      if (spec.startsWith(".")) {
        if (clause && /\bas\b|\*/.test(clause)) {
          throw new Error(
            `bundle: ${path} imports ${spec} with an alias or a namespace, which cannot be joined`,
          );
        }
      } else if (spec.startsWith("node:")) {
        const names = hoisted.get(spec) ?? new Set();
        const named = /^\{([\s\S]*)\}$/.exec((clause ?? "").trim());
        if (!named) throw new Error(`bundle: ${path} imports ${spec} other than by name`);
        for (const n of named[1]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)) {
          if (/\bas\b/.test(n)) throw new Error(`bundle: ${path} aliases an import from ${spec}`);
          names.add(n);
        }
        hoisted.set(spec, names);
      } else {
        throw new Error(
          `bundle: ${path} imports ${JSON.stringify(spec)}: only relative and node: imports are allowed`,
        );
      }
    }
    text = text.replace(IMPORT, "");
    if (/^export\s+(?:default|\*|\{)/m.test(text)) {
      throw new Error(
        `bundle: ${path} uses export default, export * or export {}; name each export`,
      );
    }
    for (const m of text.matchAll(DECLARATION)) {
      if (declared.has(m[1])) {
        throw new Error(`bundle: ${path} and ${declared.get(m[1])} both declare ${m[1]}`);
      }
      declared.set(m[1], path);
    }
    // The runtime bundle's entry keeps its exports, for the module that imports the file.
    if (!(runtime && path === entry)) text = text.replace(/^export\s+/gm, "");
    text = text
      .replace(/\n{3,}/g, "\n\n")
      .replace(/^\n+/, "")
      .trimEnd();
    order.push(path);
    return `// ---- ${path}\n${text}\n`;
  };

  const scopes = [];
  const scopeOf = (path) => {
    const names = [...read(path).matchAll(EXPORTED)].map((m) => m[1]);
    if (names.length !== 1) throw new Error(`bundle: ${path} must have exactly one export`);
    const modules = moduleOrder(path, read);
    for (const module of modules.slice(0, -1)) {
      if (joined.has(module)) {
        throw new Error(`bundle: ${module} is needed both inside and outside the scope of ${path}`);
      }
      joined.add(module);
    }
    const declared = new Map();
    const inside = modules.map((module) => partOf(module, declared));
    scopes.push(declared);
    return {
      name: names[0],
      text: [
        `// ---- a scope of its own: ${path} and what it imports`,
        // The formatter would indent the scope, and with it the text differs from the build.
        "// prettier-ignore",
        `const { ${names[0]} } = (() => {`,
        ...inside,
        `return { ${names[0]} };`,
        "})();",
        "",
      ].join("\n"),
    };
  };

  const declared = new Map(); // top-level name -> module
  const parts = outer.map((path) => {
    if (path === entry || !scoped.includes(path)) return partOf(path, declared);
    const { name, text } = scopeOf(path);
    if (declared.has(name)) {
      throw new Error(`bundle: ${path} and ${declared.get(name)} both declare ${name}`);
    }
    declared.set(name, path);
    return text;
  });
  // Outside a scope Node refuses this clash when it loads the file; inside, the import would be hidden.
  for (const names of hoisted.values()) {
    for (const [name, path] of scopes.flatMap((scope) => [...scope])) {
      if (names.has(name)) throw new Error(`bundle: ${path} declares ${name}, a node: import`);
    }
  }
  const imports = [...hoisted]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([spec, names]) => `import { ${[...names].sort().join(", ")} } from ${JSON.stringify(spec)};`,
    )
    .join("\n");
  const banner = runtime
    ? [
        "// Kit-owned: the plan evaluator, summary and triage modules, bundled for the plan publisher.",
        "// Generated by cli/src/factory/bundle.mjs from",
        `// ${order.join(", ")}.`,
        "// Never edit this file: `agent-kit upgrade` replaces .github/agent-runtime/ whole.",
        "// Imported by .github/agent-runtime/plan-comment.mjs.",
      ]
    : [
        "// Kit-owned: the Factory sweep, bundled. Generated by cli/src/factory/bundle.mjs from",
        `// ${order.join(", ")}.`,
        "// Never edit this file: `agent-kit upgrade` replaces .github/agent-factory/ whole.",
        "// Run by the factory-dispatcher workflow: node .github/agent-factory/sweep.mjs",
      ];
  return [...banner, "", ...(imports ? [imports, ""] : []), parts.join("\n")].join("\n");
}

/** The bundle built from this checkout's files. */
export function buildFromCheckout(root = REPO_ROOT, { entry = ENTRY, runtime = false } = {}) {
  return buildBundle({
    entry,
    runtime,
    read: (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null),
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const targets = [
    { path: BUNDLE_PATH, text: buildFromCheckout() },
    {
      path: RUNTIME_BUNDLE_PATH,
      text: buildFromCheckout(REPO_ROOT, { entry: RUNTIME_ENTRY, runtime: true }),
    },
  ];
  for (const { path, text } of targets) {
    const target = join(REPO_ROOT, path);
    if (process.argv.includes("--check")) {
      const current = existsSync(target) ? readFileSync(target, "utf8") : "";
      if (current !== text) {
        process.stderr.write(`${path} is stale: run node cli/src/factory/bundle.mjs\n`);
        process.exitCode = 1;
      }
    } else {
      writeFileSync(target, text);
      process.stdout.write(`wrote ${path}\n`);
    }
  }
}
