#!/usr/bin/env node
// Writes the ledger of comments someone reviewed and kept. `add` records one
// from the working tree; `prune` drops entries whose comment is gone.
// Exit 0 done, 2 on a config or usage problem.

import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

import { readComments } from "./comments.mjs";
import { fingerprint } from "./detect.mjs";
import { openRepo, readSetup } from "./repo.mjs";

const USAGE = `usage: ledger.mjs add <path>:<line> --reason <text> [--by <name>] [--repo <dir>]
       ledger.mjs prune [--repo <dir>]`;

function save(repo, ledgerPath, entries) {
  const full = resolve(repo.root, ledgerPath);
  const inside = relative(repo.root, full);
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    throw new Error(`the ledger ${ledgerPath} is outside the repository`);
  if (lstatSync(full, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(`the ledger ${ledgerPath} is a link, so it is not written`);
  const text = repo.read(ledgerPath);
  const file = { ...(text === null ? {} : JSON.parse(text)), entries };
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, `${JSON.stringify(file, null, 2)}\n`);
}

function gitName(repo) {
  try {
    return repo.git("config", "user.name").trim();
  } catch {
    return "";
  }
}

function add(repo, target, { reason, by }) {
  const written = /^(.+):([1-9]\d*)$/.exec(target ?? "");
  if (!written || !reason?.trim()) throw new Error(USAGE);
  const path = written[1].replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  const line = Number(written[2]);
  const { config, entries } = readSetup(repo);
  const who = (by ?? gitName(repo)).trim();
  if (!who) throw new Error("git has no user.name here, so pass --by <name>");
  const text = repo.read(path);
  if (text === null) throw new Error(`${path} is not a file in the repository`);
  const found = readComments(path, text).filter((c) => c.start <= line && line <= c.end);
  if (!found.length) throw new Error(`${path}:${line} holds no comment`);

  const next = [...entries];
  const at = new Date().toISOString().slice(0, 10);
  for (const comment of found) {
    const entry = {
      path,
      fingerprint: fingerprint(comment.text),
      reason: reason.trim(),
      by: who,
      at,
    };
    const held = next.findIndex(
      (other) => other.path === path && other.fingerprint === entry.fingerprint,
    );
    if (held === -1) next.push(entry);
    else next[held] = entry;
    console.log(`comment-audit: kept ${path}:${comment.start} {${entry.fingerprint}}`);
  }
  save(repo, config.ledger, next);
}

function prune(repo) {
  const { config, entries } = readSetup(repo);
  const prints = new Map();
  const printsIn = (path) => {
    if (!prints.has(path)) {
      const comments = readComments(path, repo.read(path) ?? "");
      prints.set(path, new Set(comments.map((comment) => fingerprint(comment.text))));
    }
    return prints.get(path);
  };
  const kept = entries.filter((entry) => printsIn(entry.path).has(entry.fingerprint));
  for (const entry of entries.filter((e) => !kept.includes(e)))
    console.log(`comment-audit: dropped ${entry.path} {${entry.fingerprint}}`);
  const dropped = entries.length - kept.length;
  if (dropped) save(repo, config.ledger, kept);
  console.log(`comment-audit: dropped ${dropped}, kept ${kept.length}`);
}

function main(argv) {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        reason: { type: "string" },
        by: { type: "string" },
        repo: { type: "string", default: "." },
      },
    });
    const [command, target, ...rest] = positionals;
    if (command === "add" && !rest.length) add(openRepo(values.repo), target, values);
    else if (command === "prune" && target === undefined) prune(openRepo(values.repo));
    else throw new Error(USAGE);
    return 0;
  } catch (error) {
    console.error(`comment-audit: ${error.stderr?.trim() || error.message}`);
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
