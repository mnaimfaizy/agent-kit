// The raw-folder upload (#523, ADR 0021): a collected run folder goes to the S3
// raw-folder Sink only when `--upload-raw` was given at engine start, only to a bucket
// that answers a signed request and refuses an unsigned listing, and only after the
// bucket's own lifecycle has an enabled rule that expires all of `raw/`. The security
// Stage never uploads. Text files only (a bundle or other binary is named and left on
// the machine); a link is never followed. Objects are created, never overwritten, at
// `raw/<host>/<owner>/<repo>/<login>/<run id>/<path>`, every segment lowercased.

import { join } from "node:path";

import { rawExpiry } from "./s3.mjs";

const SEGMENT = /^[a-z0-9][a-z0-9._-]*$/;

/** The raw prefix of one run, or null when a segment is not plain. */
export function rawPrefixOf({ repo, login, runId }) {
  const segments = [...String(repo).split("/"), login, runId].map((s) => String(s).toLowerCase());
  return segments.length === 5 && segments.every((s) => SEGMENT.test(s))
    ? `raw/${segments.join("/")}/`
    : null;
}

/** Every regular file under `dir` as `{path, text}`, plus the links and binaries it skipped. */
export function readFolder({ fs, dir }) {
  const files = [];
  const links = [];
  const binary = [];
  const walk = (at, rel) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const path = `${rel}${entry.name}`;
      if (entry.isSymbolicLink()) links.push(path);
      else if (entry.isDirectory()) walk(join(at, entry.name), `${path}/`);
      else if (entry.isFile()) {
        const bytes = fs.readFileSync(join(at, entry.name));
        const text = Buffer.from(bytes).toString("utf8");
        if (Buffer.from(text, "utf8").equals(Buffer.from(bytes))) files.push({ path, text });
        else binary.push(path);
      }
    }
  };
  walk(dir, "");
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, links, binary };
}

/**
 * Uploads one collected run folder. Never throws; the result says what happened and holds
 * no key. Nothing is put until the privacy and lifecycle checks have passed.
 *
 * @returns {Promise<{status: "uploaded" | "skipped" | "refused", detail?: string, files?: number}>}
 */
export async function uploadRawFolder({ s3, fs, dir, repo, login, runId, stage, log = () => {} }) {
  if (stage === "security")
    return { status: "skipped", detail: "a security transcript never goes to the raw-folder Sink" };
  const prefix = rawPrefixOf({ repo, login, runId });
  if (prefix === null) return { status: "refused", detail: "the run's name is not plain" };
  let tree;
  try {
    tree = readFolder({ fs, dir });
  } catch {
    return { status: "refused", detail: "the run folder could not be read" };
  }
  const privacy = await s3.privacy();
  if (privacy.private !== true)
    return {
      status: "refused",
      detail:
        privacy.private === false
          ? "the bucket is not private"
          : "the bucket's privacy could not be read",
    };
  const lifecycle = await s3.lifecycle();
  if (lifecycle.status !== "found")
    return {
      status: "refused",
      detail:
        lifecycle.status === "missing"
          ? "the bucket has no lifecycle rule"
          : `the bucket's lifecycle could not be read (${lifecycle.detail})`,
    };
  if (rawExpiry(lifecycle.xml) === null)
    return { status: "refused", detail: "no enabled lifecycle rule expires raw/" };
  if (tree.binary.length)
    log(`raw upload: ${tree.binary.length} non-text file(s) stay on the machine`);
  if (tree.links.length) log(`raw upload: ${tree.links.length} link(s) were not followed`);
  let sent = 0;
  for (const file of tree.files) {
    const done = await s3.createOnly(`${prefix}${file.path}`, file.text);
    if (done.status === "error")
      return { status: "refused", detail: `a write failed (${done.detail})`, files: sent };
    if (done.status === "different")
      return { status: "refused", detail: "different bytes are already there", files: sent };
    sent += 1;
  }
  return { status: "uploaded", files: sent };
}
