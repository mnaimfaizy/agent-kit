// `agent-kit upgrade --tag vY`: move a Consumer from the tag its pins name to
// vY. It replaces each Kit-owned path whole (delete, then copy from vY),
// deletes paths only the old tag listed, rewrites the `@ref` of every
// Agent-kit `uses:` pin, prints the examples/ diff for the Consumer to apply
// by hand, and then runs doctor's file, pin and contract checks.
// Plan first, then write: every file is read from the tag and every refusal
// is checked before anything on disk changes, so a refusal never leaves a
// half-upgraded checkout. It writes only local files.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PinRewriteError, readWorkflows, rewriteKitPins } from "./callers.mjs";
import { checkPins } from "./checks/pins.mjs";
import { fileAndPinChecks, printFileAndPinChecks } from "./doctor.mjs";
import { firstLine } from "./exec.mjs";
import { hasFactory } from "./factory/doctor/index.mjs";
import { factoryNotes, withCliPins } from "./factory/upgrade/index.mjs";
import { openKitRepo, PreManifestTagError, serverFromEnv } from "./kit-tag.mjs";
import {
  applyPlan,
  checkDeletable,
  checkLocalPath,
  checkNoLinks,
  kitFileWrites,
  listed,
  planLinks,
  printLinkPlan,
  Refusal,
  reportRefusal,
  stageFileModes,
  uncommittedChanges,
} from "./local-writes.mjs";
import { caseCollisions } from "./safe-paths.mjs";
import { lstatOrNull } from "./local-tree.mjs";
import { pickedOnDisk } from "./skill-links.mjs";
import { compareTags } from "./tags.mjs";

const BOM = "\ufeff";
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** A workflow file's text, or a Refusal when it is not UTF-8 (rewriting it would corrupt it). */
function readWorkflowText(root, path) {
  // The Consumer's own file, rewritten in place: any name it has is fine.
  checkNoLinks(root, path);
  const raw = readFileSync(join(root, path));
  try {
    // TextDecoder drops a leading byte-order mark: keep it, so it is written back.
    const hasBom = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
    return (hasBom ? BOM : "") + utf8.decode(raw);
  } catch {
    throw new Refusal(`${path} is not valid UTF-8, so its pins cannot be rewritten safely.`);
  }
}

/**
 * Work out everything upgrade would do, reading every file it would write,
 * and throw Refusal for anything that stops it. Touches nothing on disk.
 */
export function planUpgrade({
  runner,
  root,
  oldSnap,
  newSnap,
  files,
  force,
  pinnedTag,
  skillsFor,
}) {
  const newPaths = newSnap.kitOwnedPaths;
  const removed = oldSnap.kitOwnedPaths.filter((p) => !newPaths.includes(p));
  for (const snap of [newSnap, oldSnap]) {
    const clash = caseCollisions(snap.kitOwnedPaths);
    if (clash.length) {
      throw new Refusal(
        `${snap.tag}'s kit-owned-paths.txt lists paths that differ only in case: ${clash[0].join(" and ")}.`,
      );
    }
  }

  // A path the new tag adds is Kit-owned only from now on: whatever is there
  // already (a skill of the Consumer's own in .agents/skills/, say) is not
  // the kit's to delete without --force.
  const claimed = newPaths.filter(
    (p) =>
      !oldSnap.kitOwnedPaths.includes(p) && lstatOrNull(join(root, p.replace(/\/$/, ""))) !== null,
  );
  if (claimed.length && !force) {
    throw new Refusal(
      `${newSnap.tag} makes ${claimed.length} path(s) Kit-owned that already exist here and are ` +
        `not Kit-owned at ${oldSnap.tag}. Move or rename them, or run again with --force to replace them.`,
      listed(claimed),
    );
  }

  // Every path is deleted first; the new tag's paths are then copied fresh.
  const deletes = [...newPaths, ...removed].map((p) => p.replace(/\/$/, ""));
  for (const rel of deletes) checkDeletable(root, rel);
  const writes = kitFileWrites(newSnap);
  for (const w of writes) checkLocalPath(root, w.path, { deleted: deletes });

  // The skill links (ADR 0052). Without --skills-for, a Harness keeps its
  // links when its folder holds any Agent-kit skill now: a link, or the copy
  // a format 2 tag made in .claude/skills/, which is deleted above.
  const skillNames = (snap) => [
    ...(snap.skills ?? []),
    ...snap.kitOwnedPaths.map((p) => /^\.claude\/skills\/([^/]+)\/$/.exec(p)?.[1]).filter(Boolean),
  ];
  const picked =
    skillsFor ?? pickedOnDisk(root, [...new Set([...skillNames(oldSnap), ...skillNames(newSnap)])]);
  const linkPlan = planLinks({
    runner,
    root,
    skills: newSnap.skills ?? [],
    skillsFor: picked,
    // A skill the new tag drops loses its links with its canonical folder.
    dropped: skillNames(oldSnap),
    deleted: deletes,
    force,
  });
  if (linkPlan.conflicts.length) {
    throw new Refusal(
      `${linkPlan.conflicts.length} skill link(s) would replace something that is not a link. ` +
        `Move it, or run again with --force to replace it.`,
      listed(linkPlan.conflicts),
    );
  }
  deletes.push(...linkPlan.deletes);

  const pinEditsSoFar = [];
  if (pinnedTag !== newSnap.tag) {
    for (const file of files) {
      if (file.pins.length === 0) continue;
      const text = readWorkflowText(root, file.path);
      let rewritten;
      try {
        rewritten = rewriteKitPins(text, newSnap.tag);
      } catch (err) {
        if (err instanceof PinRewriteError) throw new Refusal(`${file.path}: ${err.message}`);
        throw err;
      }
      pinEditsSoFar.push({
        path: file.path,
        count: rewritten.count,
        bytes: Buffer.from(rewritten.text, "utf8"),
      });
    }
  }

  // A Factory's Callers also pin the CLI they install: move that pin to the tag's version.
  let cliPins = [];
  let pinEdits = pinEditsSoFar;
  const factory = hasFactory(root);
  if (factory) {
    ({ edits: pinEdits, cli: cliPins } = withCliPins({
      files,
      edits: pinEditsSoFar,
      readText: (path) => readWorkflowText(root, path),
      newTag: newSnap.tag,
    }));
  }

  const { changed: dirty, ignored } = uncommittedChanges({
    runner,
    root,
    paths: [...deletes, ...linkPlan.unlinks],
  });
  if (dirty.length && !force) {
    throw new Refusal(
      `${dirty.length} file(s) in the paths upgrade would replace or delete have uncommitted changes. ` +
        `Commit or stash them, or run again with --force to discard them.`,
      listed(dirty),
    );
  }

  return {
    deletes,
    removed,
    writes,
    pinEdits,
    cliPins,
    factory,
    dirty,
    ignored,
    links: linkPlan.links,
    unlinks: linkPlan.unlinks,
    skillsFor: picked,
  };
}

/**
 * @param {{
 *   cwd: string,
 *   runner: import("./exec.mjs").Runner,
 *   tag: string,
 *   from?: string,   // the tag being left, when the pins already name `tag`
 *   skillsFor?: string[], // Harnesses whose own skill folder links the skills (ADR 0052)
 *   force?: boolean,
 *   yes?: boolean,
 *   confirm?: ((question: string) => Promise<boolean>) | null,
 *   out: (text: string) => void,
 *   openRepo?: typeof openKitRepo,
 *   env?: NodeJS.ProcessEnv,
 * }} opts
 * @returns {Promise<number>} exit code
 */
export async function runUpgrade({
  cwd,
  runner,
  tag: newTag,
  from,
  force = false,
  yes = false,
  confirm = null,
  out,
  openRepo = openKitRepo,
  env = process.env,
  skillsFor,
}) {
  const refuse = (err) => reportRefusal(out, err);

  const top = runner("git", ["-C", cwd, "rev-parse", "--show-toplevel"]);
  if (top.status !== 0) return refuse(new Refusal(`${cwd} is not a git repository.`));
  const root = top.stdout.trim();

  let workflows;
  try {
    workflows = readWorkflows(root);
  } catch (err) {
    return refuse(new Refusal(firstLine(err?.message ?? err)));
  }
  const pins = checkPins(workflows.files);
  if (!pins.tag) {
    return refuse(
      new Refusal(
        `upgrade needs every Agent-kit uses: pin to name the same Release-line tag: ${pins.result.summary}`,
        pins.result.details,
      ),
    );
  }
  const pinnedTag = pins.tag;
  if (from !== undefined && pinnedTag !== from && pinnedTag !== newTag) {
    return refuse(
      new Refusal(
        `The pins name ${pinnedTag}, which is neither --from ${from} nor --tag ${newTag}.`,
      ),
    );
  }
  const oldTag = from ?? pinnedTag;
  out(`Upgrading ${pins.repo} from ${oldTag} to ${newTag} in ${root}.`);
  if (compareTags(newTag, oldTag) < 0) out(`Note: ${newTag} is older than ${oldTag}.`);

  let kit;
  try {
    kit = openRepo({ runner, repo: pins.repo, serverUrl: serverFromEnv(env) });
  } catch (err) {
    return refuse(err);
  }
  try {
    let oldSnap;
    let newSnap;
    let plan;
    try {
      oldSnap = kit.fetchTag(oldTag, { forDeletion: true });
      newSnap = newTag === oldTag ? oldSnap : kit.fetchTag(newTag, { forDeletion: true });
      plan = planUpgrade({
        runner,
        root,
        oldSnap,
        newSnap,
        files: workflows.files,
        force,
        pinnedTag,
        skillsFor,
      });
    } catch (err) {
      // PreManifestTagError gives the same message doctor prints.
      if (err instanceof Refusal || err instanceof PreManifestTagError) return refuse(err);
      return refuse(new Refusal(firstLine(err?.message ?? err)));
    }

    out("");
    out(`Replace (delete, then copy from ${newTag}):`);
    for (const p of newSnap.kitOwnedPaths) {
      const n = plan.writes.filter((w) => w.path.startsWith(p)).length;
      out(`  ${p} (${n} file${n === 1 ? "" : "s"})`);
    }
    if (plan.removed.length) {
      out(`Delete (no longer in ${newTag}'s kit-owned-paths.txt):`);
      for (const p of plan.removed) out(`  ${p}`);
    }
    printLinkPlan(out, plan, { fromDisk: skillsFor === undefined });
    const usesEdits = plan.pinEdits.filter((e) => !e.cliOnly);
    if (usesEdits.length) {
      out(`Rewrite uses: pins to @${newTag}:`);
      for (const e of usesEdits) out(`  ${e.path} (${e.count} pin${e.count === 1 ? "" : "s"})`);
    } else {
      out(`The uses: pins already name ${newTag}.`);
    }
    if (plan.cliPins.length) {
      out(`Rewrite the CLI pins of the Factory Callers to @${newTag.slice(1)}:`);
      for (const e of plan.cliPins) out(`  ${e.path} (${e.count} pin${e.count === 1 ? "" : "s"})`);
    }
    if (plan.dirty.length) {
      out(`--force: discarding uncommitted changes in ${plan.dirty.length} file(s):`);
      for (const d of listed(plan.dirty)) out(`  ${d}`);
    }
    if (plan.ignored.length) {
      out(`Also deleted: ${plan.ignored.length} ignored file(s) or folder(s) in those paths:`);
      for (const d of listed(plan.ignored)) out(`  ${d}`);
    }
    out("");

    if (!yes) {
      if (!confirm) {
        out("Not run: there is no terminal to confirm in. Run again with --yes to go ahead.");
        return 2;
      }
      if (!(await confirm("Go ahead? [y/N] "))) {
        out("Stopped. Nothing was changed.");
        return 1;
      }
    }

    try {
      applyPlan(root, {
        deletes: plan.deletes,
        unlinks: plan.unlinks,
        writes: plan.writes,
        rewrites: plan.pinEdits,
        links: plan.links,
      });
    } catch (err) {
      if (err instanceof Refusal) return refuse(err);
      out(`FAILED  upgrade stopped part-way: ${firstLine(err?.message ?? err)}`);
      out("      See `git status`; restore with `git checkout -- .` and `git clean` as needed.");
      return 1;
    }
    out(
      `Copied ${plan.writes.length} file(s) from ${newTag}` +
        (plan.links.length ? `, wrote ${plan.links.length} skill link(s)` : "") +
        (plan.pinEdits.length ? ` and rewrote ${plan.pinEdits.length} workflow file(s).` : "."),
    );
    const note = stageFileModes({ runner, root, writes: plan.writes });
    if (note) out(note);

    out("");
    if (oldTag === newTag) {
      out(
        `The pins already named ${newTag}, so there is no examples/ diff to show, and no path ` +
          `only an older tag listed was deleted. If they were bumped from an older tag (by ` +
          `Dependabot, say), run again with --from <that tag> to get both.`,
      );
    } else {
      let diff = "";
      try {
        diff = kit.diff(oldSnap, newSnap, "examples/");
      } catch (err) {
        out(`Could not diff examples/: ${firstLine(err?.message ?? err)}`);
      }
      if (diff.trim()) {
        out(
          `examples/ changed between ${oldTag} and ${newTag}. Your Callers are yours: ` +
            `apply what you need by hand.`,
        );
        // eslint-disable-next-line no-control-regex
        if (/[\u0000-\u0009\u000b-\u001f]/.test(diff)) {
          out(
            "(Control characters, tabs and carriage returns included, are shown escaped as \\uXXXX.)",
          );
        }
        out(diff.replace(/\n$/, ""));
      } else {
        out(`examples/ did not change between ${oldTag} and ${newTag}.`);
      }
    }

    // The Factory is the Consumer's: say what upgrade left alone.
    // Judged before the writes, from the Consumer's own Factory files, as the plan was.
    const { factory } = plan;
    if (factory) {
      out("");
      for (const line of factoryNotes({ newTag })) out(line);
    }

    // The same file and pin checks as `doctor --ci`, against the tag already fetched, and the
    // Factory's file checks when the checkout has a Factory.
    out("");
    const failed = printFileAndPinChecks(
      out,
      fileAndPinChecks({ runner, root, snap: newSnap, factory }),
    );
    out("");
    // The old tag is still fetchable, so the same command in the other direction is the rollback.
    if (oldTag !== newTag) {
      out(
        `To roll back, run \`agent-kit upgrade --tag ${oldTag}\`: it restores the Kit-owned paths and every pin ` +
          `from ${oldTag}. Your own files (policy, risk rules, config) are never changed by either direction.`,
      );
      out("");
    }
    out(
      failed
        ? "Result: a check failed (exit 1)."
        : "Result: done. Review `git status` and `git diff`, then commit the pins and the Kit-owned paths together.",
    );
    return failed ? 1 : 0;
  } finally {
    kit.cleanup();
  }
}
