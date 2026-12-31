// The Confidential delivery publisher as the child of `security publish-local`:
// the real one, at a stage that lets it go on, over a stand-in for GitHub whose
// records outlive a killed process, and a stand-in for age. It finds the
// made-up computer beside its working folder, as it gets nothing else.

import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createPublisher, PUBLISH_OPTIONS } from "../cli/src/security/publisher.mjs";
import { fakeSpawn } from "./audit-transfer-fakes.mjs";
import { fakeApi } from "./confidential-destination-fakes.mjs";
import { DESTINATION, OWNER, PUBLISHER } from "./reporting-eligibility-fixtures.mjs";

const RECORDS = "github.json";
const TRANSFER_SIZE = 1_048_576;
const isMain = process.argv[1] === fileURLToPath(import.meta.url);

function saved(api) {
  const files = [...api.branches].map(([branch, held]) => [
    branch,
    [...held].map(([path, file]) => [path, { ...file, bytes: file.bytes.toString("base64") }]),
  ]);
  const { issues, log, forbidden } = api;
  return JSON.stringify({ files, issues, log, forbidden });
}

/** The stand-in for GitHub as the last request left it. */
export function githubOf(root) {
  const api = fakeApi({ id: DESTINATION, owner: OWNER, publisher: PUBLISHER });
  const path = join(root, RECORDS);
  if (!existsSync(path)) return api;
  const { files, ...rest } = JSON.parse(readFileSync(path, "utf8"));
  api.branches = new Map(
    files.map(([branch, held]) => [
      branch,
      new Map(
        held.map(([name, file]) => [name, { ...file, bytes: Buffer.from(file.bytes, "base64") }]),
      ),
    ]),
  );
  return Object.assign(api, rest);
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Two publishers can ask at once, so each request has the records for itself. */
async function answered(root, req) {
  const lock = join(root, "github.lock");
  const end = Date.now() + 20_000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      // One that was killed with it leaves it there.
      if (error.code !== "EEXIST" || Date.now() > end) throw error;
      await pause();
    }
  }
  try {
    const api = githubOf(root);
    const answer = await api.request(req);
    writeFileSync(join(root, `${RECORDS}.new`), saved(api));
    renameSync(join(root, `${RECORDS}.new`), join(root, RECORDS));
    return answer;
  } finally {
    rmdirSync(lock);
  }
}

/** The first publisher that finds the file `hold` waits there for the file `go`. */
async function holdHere(root) {
  try {
    renameSync(join(root, "hold"), join(root, "held"));
  } catch {
    return;
  }
  const end = Date.now() + 60_000;
  while (!existsSync(join(root, "go")) && Date.now() < end) await pause();
}

/** Opens what a suite sealed: a line with the digest of the identity, then the text. */
function openAs(args, stdin) {
  if (args[0] !== "-d") return { status: 1 };
  const [identity, ...text] = readFileSync(args[3], "utf8").split("\n");
  const given = createHash("sha256").update(stdin.toString("utf8").trimEnd()).digest("hex");
  if (given !== identity) return { status: 1 };
  const plain = Buffer.alloc(TRANSFER_SIZE, 0x20);
  plain.write(text.join("\n"));
  return { status: 0, stdout: plain };
}

async function run() {
  const root = dirname(process.cwd());
  const note = (value) =>
    appendFileSync(join(root, "publishers.jsonl"), `${JSON.stringify(value)}\n`);
  note({ pid: process.pid, args: process.argv.slice(2), env: Object.keys(process.env).sort() });
  const live = () => {
    const desk = readFileSync(join(root, "desk.jsonl"), "utf8").trimEnd().split("\n");
    const ended = desk.map((line) => JSON.parse(line).revoked);
    return desk.flatMap((line) => JSON.parse(line).token ?? []).filter((t) => !ended.includes(t));
  };
  const publisher = createPublisher({
    stage: { kind: "preview", version: "0.0.0-test" },
    env: process.env,
    now: () => Number(readFileSync(join(root, "clock"), "utf8")),
    seams: { qualify: () => ({ ok: true }), spawnAsync: fakeSpawn(openAs).spawnAsync },
    async fetch(href, init) {
      const url = new URL(href);
      if (url.origin !== "https://api.github.com") {
        note({ unexpected: href });
        throw new Error("no such address");
      }
      if (!live().includes(init.headers.Authorization.replace("Bearer ", ""))) {
        return new Response("{}", { status: 401 });
      }
      if (init.method !== "GET") await holdHere(root);
      const answer = await answered(root, {
        method: init.method,
        path: `${url.pathname}${url.search}`,
        ...(init.body === undefined ? {} : { body: JSON.parse(init.body) }),
      }).catch((error) => {
        // The publisher would keep it to itself, as an answer that did not come.
        note({ unexpected: `the stand-in for GitHub: ${error.message}` });
        throw error;
      });
      return new Response(answer.body === null ? null : JSON.stringify(answer.body), {
        status: answer.status,
        headers: answer.headers,
      });
    },
  });
  const options = parseArgs({
    args: process.argv.slice(3),
    options: PUBLISH_OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  const { exit } = await publisher.run(options, {
    stdout: (line) => process.stdout.write(`${line}\n`),
  });
  note({ pid: process.pid, exit });
  process.exitCode = exit;
}

if (isMain) await run();
