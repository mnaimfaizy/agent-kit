---
status: accepted
---

# A release is qualified by an accepted record, and its publication is checked against it

[ADR 0075](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) lets a release enable Confidential delivery only as a preview, "for a bounded, authenticated qualification session tied to that exact release", and says that "general opt-in needs independent verification of the published release and human acceptance". No record said what a qualified release is: which evidence counts, what it is bound to, who authenticates it, or how the published package is compared with what was checked. Releases are prepared and cut as [Cutting releases](../cutting-releases.md) describes. No record yet names the archive's expected digest or contents, before or after publication, or the package identity each CLI install site should resolve for a candidate or a release.

This record states the requirements below, and leaves exact fields to code and schemas. Dormancy, preview and eligibility stay with ADR 0075, the release procedure with [Cutting releases](../cutting-releases.md), and what the package contains with [ADR 0001](0001-distribute-the-cli-via-npm.md). Accepting this record accepts those requirements only: nothing is built, no behaviour changes, and the items under "Open mechanisms (proposed)" stay open.

Decided in [Define permanent candidate qualification in one ADR](https://github.com/mnaimfaizy/agent-kit/issues/1133).

## 1. One owner

- **This record is the only place** that states what a candidate is, which package identity each CLI install site resolves, what qualifies a candidate and a release, and how a published release is compared with the qualified one.
- **ADR 0001 keeps the package's contents.** What the package contains, and its rule of no npm runtime dependencies, stay with [ADR 0001](0001-distribute-the-cli-via-npm.md).
- **One resolver.** In code, every install site's package identity is produced by one resolver. A site may carry the resolver's generated output, but no hand-written identity. This record requires that resolver but names no module.
- **A site not yet on the resolver** is a listed exception with an owner and an expiry. A release that relies on such a site is not qualified for it.

### Which releases the rules bind

The rules apply from the release this record ships in to every later release that a qualification session, a preview or general opt-in under [ADR 0075](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) relies on. Other releases are cut as today. A release cut without a Qualification record is never qualified afterwards; a preview needs a new release. This is the only place the scope is stated, and the other rules refer to "a release the rules bind".

## 2. A candidate

- **One manifest names it.** A candidate is named by one versioned **Candidate manifest**, bound to one reviewed full commit and tree. It names the CLI archive's digest and its expected extracted contents (paths, modes and file types), the Kit-owned paths and skills, the reusable workflows and Callers, the scripts they run, the Node version they run on, `.github/agent-runtime/`, each Harness image digest, and the inputs that built each of them. The Factory bundle of [ADR 0043](0043-the-factory-sweep-runs-from-a-kit-owned-bundle-and-its-github-setup-is-a-separate-command.md) is one of those Kit-owned paths.
- **An incomplete manifest is refused.** A manifest of an unknown version, or one that lacks a required component, is refused.
- **Someone else approves it.** A reviewer who did not build the manifest approves it, attributably. An approval can expire or be revoked; an expired or revoked approval refuses like a missing one.
- **A candidate qualifies no release.** A candidate is evidence about its own revision. It never qualifies a release by itself.

## 3. The release-prepared commit

- **One commit.** A release is qualified at one commit: the tip of `main` that contains its merged release-prep pull request, at which the cut will tag.
- **A hold on `main`.** For a release the rules bind, nothing else merges into `main` from qualification to the cut, for a bounded period. A merge in that period starts this rule again. This hold costs the maintainer time on every such release. **Amended 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** the hold begins when the release-prepared commit is made, and lasts until the cut, because a Qualification session may use that commit before its publication. An urgent fix waits as well. If something is merged, the release is prepared again, and the maintainer withdraws the sessions for the earlier commit.
- **Every difference is accounted for.** Every difference between the candidate and that commit is either a Prepare transformation, checked one by one, or another change, which is explained and whose affected evidence is repeated.
- **The tag is created at exactly that commit,** never at an ancestor or a later commit.
- **A moved `main` starts again.** If `main` moves, or a correction lands after qualification, a new linked record, a cumulative assessment and fresh acceptance are needed. Acceptance never carries over to another commit.

## 4. Repackaging and dependency exceptions

- **The CLI archive is packed again** from the release-prepared commit's `cli/`. Its contents may differ from the candidate's only by the differences point 3 accepts, such as the version. A change other than a Prepare transformation needs its affected package evidence repeated. An added or removed file that point 3 did not accept, a changed mode or file type, a dependency field, an install script, or a Kit-owned path bundled into the archive (an option ADR 0001 rejects) is refused.

Two further clauses of this point, on Harness images and on dependency exceptions, are held under [Open mechanisms (proposed)](#held-at-acceptance).

## 5. What qualifies an exact release, and who authenticates it

- **A Qualification record.** A **Qualification record** is bound to the release-prepared commit and tree, the tag name the cut will create, the digest and contents of the archive packed from that commit, each Harness image digest and each reusable workflow. It lists every required check with its result, its scope, its failed cases and its exceptions. A required check that is missing, skipped, empty or failed means the release is not qualified, even when the overall result is green.
- **Verified and accepted by people.** A reviewer who did not write the change verifies the record, and the maintainer accepts it, attributably, for that exact release. CI results, a provenance attestation, a registry entry, a Kill switch, a repository variable and a configuration value do not stand in for it.
- **What meets ADR 0075.** [ADR 0075 point 5](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#5-off-by-default)'s "tied to that exact release" is met only by an accepted Qualification record for that release, and its "independent verification of the published release" only by an accepted Publication record (point 7). How a qualification session is authorised and bounded stays with ADR 0075, as do the rules on dormancy, preview and eligibility. **Amended 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** a Qualification session may also be tied to the release before its publication, by the release-prepared commit and its approved Candidate manifest ([ADR 0075 point 5](0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#5-off-by-default)). It is evidence for the Qualification record and never stands in for it. For a published release a run does not read the two records themselves. The signed Release approval stands for both there, because it names the accepted Publication record, which is linked to the Qualification record. Nothing of this is built yet.

## 6. Bootstrap without self-verification

- **The verifier and the expected identity come from outside.** The verifier comes from outside the package and the revision under check. The expected identity comes from outside the package, and its approval from outside the revision. The verifier runs from the Git objects of a reviewed, protected revision that is named apart from the candidate, never from the installed package; a candidate that changes the verifier is checked by the earlier accepted verifier. The expected identity is the approved Candidate manifest (point 2) for a candidate, and the accepted Publication record for a published release. **Noted 2026-12-30 ([#1210](https://github.com/mnaimfaizy/agent-kit/issues/1210)):** the approval of a published release for confidential use is held by its Release approval, and the accepted Publication record is the evidence that it names ([design](../design/release-approval.md)). The confidential audit workflow reads that approval from the Consumer's trusted commit. **Noted 2026-12-31 ([#1210](https://github.com/mnaimfaizy/agent-kit/issues/1210)):** a check that a Consumer can add compares the copy in a pull request with the published approval before the merge ([design](../design/release-approval.md#the-check-before-a-merge)). No Consumer uses it, and no approval exists.
- **A digest from the archive's own place is not an expected identity.** A digest that comes from the same place as the archive (the registry's own metadata, a file beside the archive, or output of the package itself) is not an expected identity.
- **The order is fixed.** Fetch the archive and compare its digest. Install it into clean, isolated storage with install scripts off. Compare the installed contents, modes, file types, package root and command shim with the expected ones, and refuse any unexpected dependency. Only after that may any secret or write-capable token be reachable: a model key, a reporting credential, a publish or write token. A read-only job token used to fetch the trusted revision is not one. A missing or failed check refuses before any such secret or token is reachable. **Noted 2026-12-29 ([#1186](https://github.com/mnaimfaizy/agent-kit/issues/1186)):** the `publish` job of `security-confidential-reusable.yml` departs from this while the path is dormant. It installs by an ordinary pin, and there is no accepted Publication record to check that against. Its profile may not be qualified without the verifier's `check` before the first secret and after the call ([design](../design/workflow-publication.md#what-publish-does)). **Noted 2026-12-30 ([#1208](https://github.com/mnaimfaizy/agent-kit/issues/1208)):** the Orchestrate engine's confidential path departs from this too while it is dormant: nothing checks the installed package before the engine reads the model's key. Before any real use the check must stand before the first secret is read, for the model's key, the reporting App's key and the identities that open a report alike ([design](../design/local-publication.md)). **Noted 2026-12-30 ([#1210](https://github.com/mnaimfaizy/agent-kit/issues/1210)):** the departure of that `publish` job has ended; the Orchestrate engine's stays. Both jobs of the workflow that run the CLI install only what a Release approval at the trusted commit names, and run the verifier's `check` before the first secret of the use and after it ([design](../design/workflow-publication.md#the-checks-of-the-cli)). No approval exists, no Caller uses the workflow, and nothing is qualified by this. **Noted 2026-12-31 ([#1208](https://github.com/mnaimfaizy/agent-kit/issues/1208)):** the publisher's half of the Orchestrate engine's path is built, and departs from this as the engine's half does: `security publish-local` would read the App's key and the identities with no package check before them. It is dormant and refuses before it opens either. What #1210 built is for the workflow alone and says nothing about a host. The check must stand before the first secret on both accounts before any real use ([design](../design/local-publication.md#the-package-check-on-this-path)). **Noted 2026-12-31 ([#1235](https://github.com/mnaimfaizy/agent-kit/issues/1235)):** the Orchestrate engine's departure has ended as far as it is built. On a Linux host, the engine started by the host's tool runs that tool's `check` before the audit's process gets the model's key, and again after the audit (the engine holds the key already, from after the check at its start), and `publish-local` does so around each delivery ([design](../design/local-publication.md#the-package-check-on-this-path)). The path stays dormant, nothing has run on a real host, and nothing is qualified by this.
- **An install from Git objects.** An install from a revision's Git objects instead of the packed archive, as this repository's own `git archive` path does, stands for the archive only where its equivalence to the archive is shown.
- **The first verifier.** The first verifier revision is accepted by human review at a protected revision. It is never qualified by running on itself.

## 7. The published release against the qualified one

- **A Publication record.** After publication, a **Publication record**, linked to the Qualification record, holds the tag and the commit it points at, the published archive's digest, the comparison of its contents with the Qualification record, the provenance result and the ordinary installation result.
- **Fetched as a Consumer fetches it.** The published archive is fetched as a Consumer would fetch it. Its contents must match the qualified contents. Its digest must equal the qualified digest only where packing has been shown to be reproducible; otherwise both digests are recorded and the difference is explained.
- **Provenance and images.** The provenance attestation must name the `publish-cli.yml` run for that tag and commit. Each image a release names is pulled by the qualified digest.
- **Verified and accepted as point 5 says.** The Publication record is verified and accepted as point 5 says. Any other difference keeps the release from a preview and from general opt-in until a person explains it and accepts the explanation.
- **A published release is never changed;** a correction is a new release.

## 8. Refused sources and authority

- **An older tag source.** A candidate or a qualification never resolves the CLI, Kit-owned paths, workflows or images from an earlier tag or published version. It never falls back to the registry when the candidate's own archive is missing. A candidate reaches its own archive only through a substitution that the approved manifest or the qualification session names, which counts as an expected transformation. Editing a pin by hand is not one.
- **A self-verifying package.** A package's own code, metadata or checksum is never proof of its identity.
- **Implied publication authority.** A candidate, a Qualification record, a Publication record or a qualification session neither holds nor grants authority to push a tag, approve the `npm` environment, push an image, create a GitHub Release or turn on Confidential delivery. Each keeps its existing control. A publication implies no qualification. **Noted 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** a session or an approval admits runs only where the Consumer's policy already asks for Confidential delivery.

## 9. Shared workflow rules

This record adds no exception to the table of [ADR 0061](0061-rules-every-workflow-keeps-are-checked-once-from-one-table.md). Any exception that later work needs, such as an upload, an attestation, or an `id-token: write` grant outside `publish-cli.yml`, stays blocked until a separately authorised change records it in that table, by rule, file, step and reason. **Noted 2026-12-29 ([#1186](https://github.com/mnaimfaizy/agent-kit/issues/1186)):** that issue is such a change, for `id-token: write` in one job and two uploads of `security-confidential-reusable.yml`, as noted in ADR 0061.

## Open mechanisms (proposed)

These stay open. None is claimed as proven or decided.

- How a Qualification record is authenticated in transit, and how each engine and run checks it without a central service (ADR 0075, first open mechanism). **Noted 2026-12-30 ([#1210](https://github.com/mnaimfaizy/agent-kit/issues/1210)):** that issue proposes an answer for one case, how the approval of a published release reaches a workflow run. The approval's form and its tool exist, and the confidential audit workflow reads one from the Consumer's repository ([design](../design/release-approval.md)). No approval exists, no Caller uses that workflow, and no run on GitHub has read one. This mechanism and the others here stay open. **Noted 2026-12-31 ([#1210](https://github.com/mnaimfaizy/agent-kit/issues/1210)):** the last part of that proposal is built, a check before a merge that compares a Consumer's copy with the published approval. No Consumer uses it and it has not run on GitHub, so it closes no mechanism here. **Noted 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** see the note of the same issue at the first open mechanism of ADR 0075. This mechanism and the others here stay open.
- An independently trusted path to the published archive's digest. **Noted 2026-12-29 ([#1189](https://github.com/mnaimfaizy/agent-kit/issues/1189)):** that issue proposes an answer: equal contents, and a provenance statement that `gh` verifies ([design](../design/release-reconciliation.md#why-the-published-digest-can-be-trusted)). This mechanism and the others here stay open.
- Whether this repository's own `git archive` install can be shown equivalent to the packed archive.
- Whether packing is reproducible enough for the qualified digest to stand for the published one.
- How `init`, `upgrade` and `doctor` read Kit-owned paths for a candidate that has no tag yet. ADR 0001 keeps the tag as their source until a scoped amendment of it says otherwise.
- Whether each platform keeps credentials apart from installers, caches, audited checkouts and model execution. **Noted 2026-12-31 ([#1235](https://github.com/mnaimfaizy/agent-kit/issues/1235)):** for a Linux host with two accounts, a tool now checks the installed package from a place that only root can change, and only then reads the engine's secrets and starts the package ([design](../design/host-package.md)). Nothing calls it yet, it has not run on a real host, and there is no check around an audit or a delivery, so this mechanism and the others here stay open. **Noted 2026-12-31 ([#1235](https://github.com/mnaimfaizy/agent-kit/issues/1235)):** the checks around each audit and each delivery are built now ([design](../design/local-publication.md#the-package-check-on-this-path)). Nothing has run on a real host, and the other platforms and hosts are not covered, so this mechanism and the others here stay open.

### Held at acceptance

These two clauses of point 4 were held when this record was accepted, and stay open until [ADR 0029](0029-the-kit-publishes-one-image-per-harness-pinned-by-digest.md) and [ADR 0019](0019-the-npm-cli-runs-deep-scans.md) are decided. They keep their drafted wording here and are not accepted with the rest.

- **Harness images are promoted by digest.** A release carries the digests the candidate named, and no image is rebuilt for a release. A changed digest makes a new candidate. This record states this rule itself, and takes no authority from the proposed [ADR 0029](0029-the-kit-publishes-one-image-per-harness-pinned-by-digest.md).
- **No dependency exception of its own.** This record allows no dependency exception. An npm runtime dependency would first need ADR 0001 to change. An external tool the CLI runs, such as for authentication or encryption, is not a package dependency: each is qualified on its own, by version and identity. Which command may run it is the process allowlist's question (the proposed [ADR 0019](0019-the-npm-cli-runs-deep-scans.md)); this record takes no authority from it and authorises no new tool.

## What stays as it is

- The release procedure in [Cutting releases](../cutting-releases.md) and [Releases](../releases.md), its scripts, `publish-cli.yml`, `harness-images.yml`, every install step and every test.
- The clauses of ADR 0001 and ADR 0075, each of which gains a dated note linking here. The whole of ADR 0061, ADR 0043, and of the proposed ADR 0019, [ADR 0028](0028-a-security-stage-runs-only-on-a-harness-with-a-recorded-run.md), ADR 0029, [ADR 0030](0030-harness-facts-are-published-per-tag-as-data.md) and [ADR 0031](0031-adapters-are-proven-against-a-stub-model-in-the-real-sandbox.md), which stay proposed.
- The meaning of every existing glossary term. Release line and Harness image are unchanged.

## Considered Options

- **Count green CI and a provenance attestation as qualification.** Rejected: neither says which evidence was required or what was missing, skipped or empty, and neither is attributable to a person who accepted the exact release (point 5).
- **Qualify the candidate's commit and tag it.** Rejected: the cut tags the release-prepared commit, which differs from the candidate by Prepare's changes, so evidence about the candidate is not evidence about the tagged commit (point 3).
- **Rebuild Harness images for each release.** Not decided here: it goes with the clause on Harness images [held at acceptance](#held-at-acceptance). The drafted reason against it is that a rebuilt image is not the image the candidate's evidence was about.
- **Let the package report its own identity.** Rejected: a package that is wrong can report anything, so its own code, metadata or checksum proves nothing (points 6 and 8).

## Consequences

- **Every release the rules bind holds `main`.** Nothing else merges from qualification to the cut, which costs the maintainer time on each such release. **Amended 2027-01-01 ([#1245](https://github.com/mnaimfaizy/agent-kit/issues/1245)):** the hold begins with the release-prepared commit, and so lasts longer.
- **A preview needs a new release.** A release cut without a Qualification record is never qualified afterwards.
- **Two records per release, each accepted by a person.** The Qualification record and the Publication record are each verified by a reviewer who did not write the change and accepted by the maintainer.
- **Install sites move to one resolver.** Until a site does, it is a listed exception, and a release that relies on it is not qualified for it.
