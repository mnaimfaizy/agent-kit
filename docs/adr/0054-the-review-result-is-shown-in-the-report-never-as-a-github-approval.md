---
status: accepted
---

# The Review result is shown in the report, never as a GitHub approval, and severity is a kit-written mark on the thread

A person reading a Review report could not tell whether the pull request was fit to merge: the pass/fail lived only in a hidden header, written only in factory mode, and nothing on the page said which Findings counted against it. Every Review report now opens with its **Review result** (`pass` or `fail`, for one head) in words a reader knows ("Changes requested", "No blocking findings"), says what happens next, and tags each entry `blocking` or `nit`. The reviewer never submits a GitHub pull request review. This amends the Review bullet of [ADR 0035](0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md).

- **Every report carries the result.** The strict header `<!-- agent-kit-review v=1 result=… head=… blocking=… -->` is written on every Review report, not only with `--factory`. Factory mode changes only the "what happens next" line and whether a Stage check is written.
- **Severity is a field, recorded on the thread.** Each result entry, new or existing, carries `severity: "blocking" | "nit"`. The trusted step writes it on the thread as a visible label and a hidden `<!-- agent-kit-severity=… -->` mark, trusted only in a comment by the review's own identity, as Verdicts are. Agent text is neutralised, so it cannot forge one.
- **The latest mark wins.** A re-review that changes an existing entry's severity makes the kit reply on the thread with the new mark; the original comment is never edited. Only the reviewer changes severity, never the Review responder.
- **Old threads keep the old rule.** A thread with no mark is a Nit when its first line starts `nit:`, otherwise blocking. Briefs no longer ask for the prefix.
- **Silence on any Verdict is agreement.** A thread with a Verdict (`fixed`, `addressed` or `declined`) and no reply from the reviewer after it does not count, as the brief's re-review rule 3 says. ADR 0035 said this only of `declined`. Since the Review responder resolves only a `fixed` thread, an agreed `addressed` one would otherwise hold "Changes requested" on every later review until a person resolved it. Amended by [ADR 0057](0057-in-the-factory-a-failed-review-is-answered-in-its-pull-request-and-a-declined-blocking-finding-holds.md): in Factory mode a Blocking thread whose latest Verdict is `declined` keeps counting until a person with write access replies on it or resolves it.
- **A listed thread counts only through an entry.** The reviewer's re-review rules make every thread its brief listed whose finding still stands an entry. One the head fixed, or whose Verdict it accepts, gets no entry. So a listed thread no entry names is settled and does not count; otherwise a fixed thread with no answer from the Review responder, which never comes on a pull request without the Handoff, would hold "Changes requested" until a person resolved it.
- **The headline adds up.** It counts this result's Blocking entries and the unresolved threads opened after the brief was built (unless their Verdict was left silent), which the kit lists under "Still open from earlier reviews". In factory mode it also counts each Ruling in the pull request body that does not hold, which the publish step reads itself. A Ruling has no thread, so `## Rulings not held` is the one part of the report that is not an index of threads, an exception to [ADR 0011](0011-every-review-finding-is-a-thread.md); the headline says that the Review responder cannot clear one and that the Chief of Staff must make it again with evidence GitHub shows. The report and `factory/review` read the same count, so they never disagree.

## Considered Options

- **Submit a GitHub review (APPROVE / REQUEST_CHANGES).** Rejected. An APPROVE counts toward branch protection's required approvals, so a bot would fill a slot meant for a person; `github-actions` may approve only if a repository setting allows it; on the Orchestrate engine the token is the user's own and GitHub refuses a self-approval; and the merge gate reads Stage checks, never reviews ([ADR 0041](0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md)). REQUEST_CHANGES alone was rejected too: it leaves a stale block a person must dismiss.
- **Keep the `nit:` body prefix as the only severity source.** Rejected: it depends on the reviewer's prose, and outside the factory no brief asked for it, so every ordinary Finding read as blocking.
- **Three levels (`blocking`, `should-fix`, `nit`).** Rejected for now: the result is pass/fail and the Review responder works every Finding alike, so nothing would act on a middle level.
- **Reuse the word Verdict or "approval".** Rejected: **Verdict** answers one thread, and the result is not a GitHub approval.

## Consequences

- The Stage result contract changes: an entry without `severity` is invalid. Fixtures and the result validator move with it.
- An ordinary (non-factory) review can now show "Changes requested" where it showed only a list; its brief gains the severity rule.
- This covers the Review report the kit writes, on the Launcher path. On `claude-code-action` the reviewer writes its own report and posts its own threads, so it carries no kit-written result or severity mark.
