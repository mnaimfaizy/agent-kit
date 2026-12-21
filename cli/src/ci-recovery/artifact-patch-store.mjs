// The patch store on GitHub Actions artifacts; `put` prepares a file and every GitHub call goes
// through the injected runner. Why there is no upload is in docs/security-model.md.
import { randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const PATCH_FILE = "patch.diff";
export const MANIFEST_FILE = "prepared.json";
const DAY_MS = 24 * 60 * 60 * 1000;
// GitHub's largest `retention-days`; a repository or organisation may set a lower cap.
export const MAX_RETENTION_DAYS = 90;
const MAX_REF_LENGTH = 200;
const REPO_PATTERN = "[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+";
const RUN_PATTERN = "[0-9]{1,15}";
const REPO = new RegExp(`^${REPO_PATTERN}$`);
const RUN_ID = new RegExp(`^${RUN_PATTERN}$`);
const REF = new RegExp(
  `^gha-artifact:(${REPO_PATTERN})/(${RUN_PATTERN})/(ci-patch-([0-9]{1,16})-[0-9a-f]{16})$`,
);
// The most `get` reads into memory, so `put` refuses a larger patch it could never fetch back.
const MAX_PATCH_BYTES = 8 * 1024 * 1024;

/** A fixed code, because a gh error can hold a URL with a token. */
export class ArtifactPatchStoreError extends Error {
  constructor(code) {
    super(code);
    this.name = "ArtifactPatchStoreError";
    this.code = code;
  }
}

/** The run, artifact name and expiry a reference names, or null when it is not one of ours. */
export function parsePatchRef(ref) {
  const m = typeof ref === "string" ? REF.exec(ref) : null;
  if (!m || ref.length > MAX_REF_LENGTH) return null;
  return { repo: m[1], runId: m[2], name: m[3], expiresMs: Number(m[4]) };
}

/** Whole days an artifact must be kept to outlast `expiresMs`, with one day over for upload delay. */
export function retentionDaysFor(expiresMs, now) {
  return Math.max(1, Math.ceil((expiresMs - now) / DAY_MS) + 1);
}

/**
 * @param {{ repo: string, runId: number | string, dir: string, runner: (cmd: string, args: string[], opts: object) => { status: number | null, stdout: string, stderr: string }, now?: () => number, nonce?: () => string, tmpRoot?: string, report?: (event: { code: string, ref: string }) => void }} io
 *   `dir` is where `put` writes the file the upload step uploads; `runId` is the run that uploads.
 */
export function artifactPatchStore(io) {
  const { repo, runner, dir } = io;
  const runId = String(io.runId);
  if (typeof repo !== "string" || !REPO.test(repo)) throw new Error("not a repository");
  if (!RUN_ID.test(runId)) throw new Error("not a run id");
  if (typeof runner !== "function" || typeof dir !== "string" || dir === "")
    throw new Error("an artifact patch store needs a runner and a directory");
  const now = io.now ?? Date.now;
  const nonce = io.nonce ?? (() => randomBytes(8).toString("hex"));
  const tmpRoot = io.tmpRoot ?? tmpdir();
  const failures = [];
  // What `put` prepared, for the upload step: the name, file and retention of each artifact.
  const prepared = [];
  const gh = (args) => runner("gh", args, {});

  const fail = (code, ref) => {
    failures.push({ code, ref });
    try {
      io.report?.({ code, ref });
    } catch {
      // A reporter that throws must not turn a best-effort delete into a failure.
    }
  };

  // The artifacts a run holds under one name, or a throw when GitHub cannot be asked.
  function artifactsNamed(parsed) {
    const listed = gh([
      "api",
      `repos/${parsed.repo}/actions/runs/${parsed.runId}/artifacts?name=${parsed.name}&per_page=100`,
    ]);
    if (listed.status !== 0) throw new ArtifactPatchStoreError("patch-store-unreachable");
    let body;
    try {
      body = JSON.parse(listed.stdout);
    } catch {
      throw new ArtifactPatchStoreError("patch-store-unreadable");
    }
    if (!Array.isArray(body?.artifacts))
      throw new ArtifactPatchStoreError("patch-store-unreadable");
    return body.artifacts.filter((a) => a?.name === parsed.name && Number.isSafeInteger(a.id));
  }

  return {
    failures,
    prepared,
    /**
     * Write the patch where the upload step reads it and name the artifact it must upload. The
     * answer carries the upload step's inputs; nothing is on GitHub until that step has run.
     */
    async put({ patch, expiresMs }) {
      await Promise.resolve();
      if (typeof patch !== "string") throw new Error("not a patch");
      if (Buffer.byteLength(patch, "utf8") > MAX_PATCH_BYTES) throw new Error("patch too large");
      if (!Number.isSafeInteger(expiresMs) || expiresMs < 0) throw new Error("not an expiry");
      const retentionDays = retentionDaysFor(expiresMs, now());
      if (retentionDays > MAX_RETENTION_DAYS) throw new Error("retention too long");
      const name = `ci-patch-${expiresMs}-${nonce()}`;
      const ref = `gha-artifact:${repo}/${runId}/${name}`;
      if (parsePatchRef(ref) === null) throw new Error("not a reference");
      const folder = join(dir, name);
      const path = join(folder, PATCH_FILE);
      mkdirSync(folder, { recursive: true });
      try {
        writeFileSync(path, patch, { flag: "wx" });
      } catch (error) {
        rmSync(folder, { recursive: true, force: true });
        throw error;
      }
      const placed = { ref, artifactName: name, path, retentionDays };
      prepared.push(placed);
      // The upload step is a separate process, so it reads the same list from disk.
      writeFileSync(join(dir, MANIFEST_FILE), JSON.stringify(prepared), "utf8");
      return placed;
    },

    /** The patch and the earlier of its two expiries, or null when it is not on GitHub. */
    async get(ref) {
      await Promise.resolve();
      const parsed = parsePatchRef(ref);
      if (parsed === null || parsed.repo !== repo) return null;
      const live = artifactsNamed(parsed).filter((a) => a.expired !== true);
      if (live.length === 0) return null;
      const limits = [parsed.expiresMs, ...live.map((a) => Date.parse(a.expires_at))].filter(
        Number.isFinite,
      );
      const work = mkdtempSync(join(tmpRoot, "agent-kit-patch-"));
      try {
        const got = gh([
          "run",
          "download",
          parsed.runId,
          "-R",
          parsed.repo,
          "-n",
          parsed.name,
          "-D",
          work,
        ]);
        if (got.status !== 0) throw new ArtifactPatchStoreError("patch-store-unreachable");
        const files = readdirSync(work);
        if (files.length !== 1 || files[0] !== PATCH_FILE) return null;
        // A link or a directory under the name is not a patch, and a link would read elsewhere.
        const file = lstatSync(join(work, PATCH_FILE));
        if (!file.isFile() || file.size > MAX_PATCH_BYTES) return null;
        return {
          patch: readFileSync(join(work, PATCH_FILE), "utf8"),
          expiresMs: Math.min(...limits),
        };
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },

    /** Best effort: it never throws, and a failure is reported with a fixed code and kept. */
    async delete(ref) {
      await Promise.resolve();
      const parsed = parsePatchRef(ref);
      if (parsed === null || parsed.repo !== repo)
        return fail("patch-ref-invalid", String(ref).slice(0, 80));
      // A patch still waiting for its upload step must not be uploaded after its delete.
      if (parsed.runId === runId) {
        try {
          rmSync(join(dir, parsed.name), { recursive: true, force: true });
          const at = prepared.findIndex((p) => p.ref === ref);
          if (at >= 0) {
            prepared.splice(at, 1);
            writeFileSync(join(dir, MANIFEST_FILE), JSON.stringify(prepared), "utf8");
          }
        } catch {
          fail("patch-delete-failed", ref);
        }
      }
      let artifacts;
      try {
        artifacts = artifactsNamed(parsed);
      } catch (error) {
        return fail(error.code ?? "patch-store-unreachable", ref);
      }
      for (const artifact of artifacts) {
        const gone = gh(["api", "-X", "DELETE", `repos/${repo}/actions/artifacts/${artifact.id}`]);
        // An artifact that expired between the list and the delete is already gone.
        if (gone.status !== 0 && !/HTTP 404/.test(gone.stderr ?? ""))
          fail("patch-delete-failed", ref);
      }
    },
  };
}
