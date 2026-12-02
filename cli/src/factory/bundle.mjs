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

/** Every bundle this Kit-owned folder holds: an entry, the file it makes, and what runs it. */
export const BUNDLES = Object.freeze([
  {
    entry: ENTRY,
    path: BUNDLE_PATH,
    runBy: "the factory-dispatcher workflow: node .github/agent-factory/sweep.mjs",
  },
  {
    entry: "cli/src/factory/plan/publish-main.mjs",
    path: ".github/agent-factory/plan-publish.mjs",
    runBy:
      "agent-plan-reusable.yml's publish job, when its factory input is on: node .github/agent-factory/plan-publish.mjs",
  },
]);

const IMPORT = /^import\s+(?:([\s\S]*?)\s+from\s+)?"([^"]+)";[ \t]*\n/gm;
const DECLARATION =
  /^(?:export\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;

/** The modules to join, dependencies first. `read(path)` returns a repo-relative file's text. */
export function moduleOrder(entry, read) {
  const order = [];
  const seen = new Set();
  const visit = (path, via) => {
    if (seen.has(path)) return;
    seen.add(path);
    const text = read(path);
    if (text === null) throw new Error(`bundle: ${path} (imported by ${via}) does not exist`);
    for (const m of text.matchAll(IMPORT)) {
      const spec = m[2];
      if (spec.startsWith("."))
        visit(
          relative(".", join(dirname(path), spec))
            .split("\\")
            .join("/"),
          path,
        );
    }
    order.push(path);
  };
  visit(entry, "the entry");
  return order;
}

/** The bundle text for `entry`. */
export function buildBundle({
  entry = ENTRY,
  read,
  runBy = "the factory-dispatcher workflow: node .github/agent-factory/sweep.mjs",
  name = "the Factory sweep",
}) {
  const order = moduleOrder(entry, read);
  const hoisted = new Map(); // node: module -> Set of named imports, or null for a side-effect import
  const declared = new Map(); // top-level name -> module
  const parts = [];
  for (const path of order) {
    let text = read(path);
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
    text = text
      .replace(/^export\s+/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/^\n+/, "")
      .trimEnd();
    parts.push(`// ---- ${path}\n${text}\n`);
  }
  const imports = [...hoisted]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([spec, names]) => `import { ${[...names].sort().join(", ")} } from ${JSON.stringify(spec)};`,
    )
    .join("\n");
  return [
    `// Kit-owned: ${name}, bundled. Generated by cli/src/factory/bundle.mjs from`,
    `// ${order.join(", ")}.`,
    "// Never edit this file: `agent-kit upgrade` replaces .github/agent-factory/ whole.",
    `// Run by ${runBy}`,
    "",
    imports,
    "",
    parts.join("\n"),
  ].join("\n");
}

/** The sweep's bundle built from this checkout's files. */
export function buildFromCheckout(root = REPO_ROOT) {
  return buildOne(BUNDLES[0], root);
}

const readFrom = (root) => (path) =>
  existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null;

/** One bundle of BUNDLES built from this checkout's files. */
export function buildOne(bundle, root = REPO_ROOT) {
  return buildBundle({
    entry: bundle.entry,
    read: readFrom(root),
    runBy: bundle.runBy,
    name:
      bundle.entry === ENTRY
        ? "the Factory sweep"
        : `the Factory's ${bundle.path
            .split("/")
            .pop()
            .replace(/\.mjs$/, "")} step`,
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  for (const bundle of BUNDLES) {
    const text = buildOne(bundle);
    const target = join(REPO_ROOT, bundle.path);
    if (check) {
      const current = existsSync(target) ? readFileSync(target, "utf8") : "";
      if (current !== text) {
        process.stderr.write(`${bundle.path} is stale: run node cli/src/factory/bundle.mjs\n`);
        process.exitCode = 1;
      }
    } else {
      writeFileSync(target, text);
      process.stdout.write(`wrote ${bundle.path}\n`);
    }
  }
}
