// A separate file, not a `createGithubTracker` method: the committed sweep bundle is built from
// that module, so adding to it would change a live installation's sweep before anyone opts in.

/**
 * Opens one issue for a recurring CI failure, unless an open issue already carries `marker`.
 * `gh(args, input)` returns `{ status, stdout, stderr }`, as the tracker's does.
 * @returns {{ number: number, created: boolean }}
 */
export function openRecurrenceIssue({ gh, repo }, { marker, title, body, labels = [] }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new Error(`repository must be owner/name, got ${repo}`);
  if (typeof marker !== "string" || marker === "")
    throw new Error("marker must be a non-empty string");
  const run = (args, input) => {
    const result = gh(args, input);
    if (result.status !== 0)
      throw new Error(
        `gh ${args.slice(0, 3).join(" ")} failed: ${String(result.stderr).trim().slice(0, 300)}`,
      );
    return JSON.parse(result.stdout || "null");
  };
  const open = (
    run(["api", `repos/${repo}/issues?state=open&per_page=100`, "--paginate", "--slurp"]) ?? []
  ).flat();
  const found = open.find(
    (i) => !i.pull_request && typeof i.body === "string" && i.body.includes(marker),
  );
  if (found) return { number: found.number, created: false };
  const created = run(
    ["api", "-X", "POST", `repos/${repo}/issues`, "--input", "-"],
    JSON.stringify({ title, body, labels }),
  );
  return { number: created.number, created: true };
}
