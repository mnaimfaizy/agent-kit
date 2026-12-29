// Writing one Response record with an Approved operator account's own login,
// only after every check, and reading it back. The skill runs it only through
// response-source.mjs, and it has met only a fake API. The rules are in
// docs/design/response-records.md.

import { checkedComment, destinationRepo, readWith } from "./response-destination.mjs";
import {
  HEX64,
  checkThroughC4,
  everyPage,
  isObject,
  positive,
  read,
  readRecord,
  readSettings,
  recordBody,
  requestOf,
  send,
  sha256,
} from "./response-records.mjs";
import { key, tableB } from "./response-rebuild.mjs";

const RECORDED = Object.freeze({ outcome: "recorded" });
const REFUSED = Object.freeze({ outcome: "refused" });
const UNCONFIRMED = Object.freeze({ outcome: "unconfirmed" });
const COMMENT_CREATED = 201;

// The reader and integration checks `check()` makes in
// cli/src/security/confidential-destination.mjs: no one but the owner can
// read the destination, and nothing is wired to it.
const READERS = [
  async (request, repo, owner) => {
    const listed = await everyPage(request, `/repos/${repo}/collaborators?affiliation=all`);
    return listed.every((c) => positive(c.id) && c.id === owner);
  },
  async (request, repo) => (await everyPage(request, `/repos/${repo}/invitations`)).length === 0,
  async (request, repo) => (await everyPage(request, `/repos/${repo}/keys`)).length === 0,
  async (request, repo) => (await everyPage(request, `/repos/${repo}/hooks`)).length === 0,
  async (request, repo) => {
    const { body } = await read(request, `/repos/${repo}/actions/permissions`);
    return isObject(body) && body.enabled === false;
  },
];

async function account(request, settings) {
  const answer = await send(request, "GET", "/user");
  if (answer === null || answer.status !== 200 || !isObject(answer.body)) return null;
  const { id } = answer.body;
  const approved = settings.operators.some((op) => op.account === id);
  return positive(id) && approved && id !== settings.publisher ? id : null;
}

// Step 4: the record is for this source, the issue is a report that holds
// its first occurrence, and table B gives every occurrence it covers to its
// concept.
function holdsFirst(destination, issue, marker, settings) {
  if (marker.scope.source !== settings.source) return false;
  const reports = destination.issues.filter((i) => i.result === "report");
  if (!reports.some((r) => r.number === issue)) return false;
  const byKey = new Map(tableB(reports, new Set()).occurrences.map((o) => [key(o), o]));
  const covered = marker.scope.occurrences.map((o) => byKey.get(key(o)));
  if (covered.some((o) => o === undefined || o.concept !== marker.scope.concept)) return false;
  const first = [...covered].sort((a, b) => a.time - b.time || a.issue - b.issue)[0];
  return first.issue === issue;
}

const passes = (comment, settings, writer, id) =>
  comment.author === writer &&
  readRecord(comment.body)?.marker.id === id &&
  checkThroughC4(comment, settings).result === null;

/**
 * Writes `record` as one comment on Report issue `issue` with `api`, the
 * operator's own login, when its body's SHA-256 is `approved`. It answers
 * `recorded`, `refused` or `unconfirmed`, and sends at most one write: a
 * comment create, after every check.
 * @param {{ api: { request: Function }, settings: object, issue: number, record: object, approved: string }} options
 * @returns {Promise<{ outcome: "recorded" | "refused" | "unconfirmed" }>}
 */
export async function submitRecord(options) {
  const { api, settings: given, issue, record, approved } = isObject(options) ? options : {};
  const request = requestOf(api);
  const settings = readSettings(given);
  if (!positive(issue) || typeof approved !== "string" || !HEX64.test(approved)) {
    throw new TypeError("the submission is not one the response scripts take");
  }
  let body;
  try {
    body = recordBody(record);
  } catch {
    return REFUSED;
  }
  if (sha256(body) !== approved) return REFUSED;
  const { marker } = readRecord(body);
  let name;
  let writer;
  try {
    writer = await account(request, settings);
    if (writer === null) return REFUSED;
    ({ name } = await destinationRepo(request, settings));
    for (const reader of READERS) {
      if (!(await reader(request, name, settings.owner))) return REFUSED;
    }
    const destination = await readWith(request, settings);
    if (!holdsFirst(destination, issue, marker, settings)) return REFUSED;
    const copies = destination.comments.filter((c) => c.issue === issue);
    if (copies.some((c) => passes(c, settings, writer, marker.id))) return RECORDED;
  } catch {
    return REFUSED;
  }
  const answer = await send(request, "POST", `/repos/${name}/issues/${issue}/comments`, { body });
  if (answer === null || answer.status !== COMMENT_CREATED || !positive(answer.body?.id)) {
    return UNCONFIRMED;
  }
  try {
    return (await readBack(request, settings, name, issue, answer.body.id, body, writer))
      ? RECORDED
      : UNCONFIRMED;
  } catch {
    return UNCONFIRMED;
  }
}

// A fresh read of the comment and of every page of the issue's comments, never
// the create's own answer.
async function readBack(request, settings, name, issue, id, body, writer) {
  const one = await read(request, `/repos/${name}/issues/comments/${id}`);
  if (!isObject(one.body)) return false;
  const single = checkedComment(one.body, name, issue);
  const listed = (await everyPage(request, `/repos/${name}/issues/${issue}/comments`))
    .map((c) => checkedComment(c, name, issue))
    .filter((c) => c.id === id);
  if (listed.length !== 1) return false;
  const [copy] = listed;
  const id0 = readRecord(body).marker.id;
  return [single, copy].every(
    (c) =>
      c.id === id &&
      c.body === body &&
      c.created === single.created &&
      c.updated === single.updated &&
      passes(c, settings, writer, id0),
  );
}
