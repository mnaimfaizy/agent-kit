// The Plan header check (spec #500, Contracts; ADR 0034): a pure function from
// what the planner wrote to either a clean header or a list of refusals. It
// does no IO, so the trusted step and the tests call the same code. The
// contract suite is scripts/factory-check-plan-header.test.mjs over the
// fixtures in scripts/fixtures/factory/plan-header/.
//
// The planner writes the header as JSON in one fenced `agent-kit-plan` block
// of its result. Every object refuses a key it does not name, and the two keys
// only the trusted step may add (`risk_raised_by`, `superseded_by`) are
// refused from the planner like any other unknown key. Free text is capped and
// neutralised: it is untrusted, and it cannot ping anyone or pose as a marker.
//
// Later checks sit beside this file as `checks/<name>.mjs`: a function over
// plain data, returning `{ ok, ... }`, with no IO.

export const PLAN_VERSION = 1;
export const RISKS = Object.freeze(["low", "medium", "high"]);
export const SIZES = Object.freeze(["s", "m", "l"]);
export const CHECKS = Object.freeze(["unit", "integration", "e2e", "manual"]);

/** The most each kind of text holds, in characters. Past it, the text is cut. */
export const TEXT_CAPS = Object.freeze({
  risk_reason: 500,
  qa: 500,
  path: 200,
  criterion: 400,
  how: 500,
  question: 500,
  option: 200,
  recommendation: 300,
  evidence: 1000,
  title: 200,
  summary: 1000,
});

/** The most entries each list holds. Past it, the header is refused. */
export const LIST_CAPS = Object.freeze({
  allowed_paths: 100,
  test_plan: 100,
  questions: 10,
  options: 6,
  split: 10,
  blocked_by: 10,
});

const ELLIPSIS = "…";
// Any control character but a tab and a line feed.
const CONTROL = /[\0-\x08\x0b-\x1f\x7f]/g;
const HAS_CONTROL = /[\0-\x08\x0b-\x1f\x7f]/;

/**
 * Agent text made safe to publish: control characters out, no mention that can
 * ping anyone (a zero-width space after the `@`), no HTML comment that could
 * pose as a marker, no image or HTML tag that renders, cut at `cap` characters.
 * GitHub fetches an image's URL for whoever views the page, outside any
 * sandbox. Each publisher of agent text keeps these rules in its own file;
 * scripts/agent-text.test.mjs holds every copy equal.
 */
export function untrustedText(text, cap) {
  const clean = String(text)
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL, "")
    .replace(/@(?=[A-Za-z0-9])/g, "@​")
    .replace(/<!--/g, "&lt;!--")
    .replace(/!(?=\[)/g, "!​")
    .replace(/<(?=[A-Za-z/!?])/g, "<​")
    .trim();
  return clean.length > cap ? `${clean.slice(0, cap - 1).trimEnd()}${ELLIPSIS}` : clean;
}

/** The fewest sub-issues a Spec plan proposes. */
export const SPEC_SPLIT_MIN = 2;

const ACCEPTANCE_HEADING = /^#{1,6}[ \t]+acceptance criteria[ \t]*$/im;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Normal form of a criterion's text, so a copied checkbox line still matches,
 * and so does one that untrustedText gave a zero-width space.
 */
export const criterionKey = (text) =>
  String(text)
    .replace(/​/g, "")
    .replace(/^\s*(?:[-*+]\s*)?(?:\[[ xX]\]\s*)?/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/**
 * The acceptance criteria of an issue body: the checklist items under its
 * `Acceptance criteria` heading, up to the next heading.
 * @returns {string[]}
 */
export function acceptanceCriteria(body) {
  const lines = String(body ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s+acceptance criteria\s*$/i.test(l.trim()));
  if (start === -1) return [];
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line.trim())) break;
    const item = /^\s*[-*+]\s+\[[ xX]\]\s+(.+?)\s*$/.exec(line);
    if (item) out.push(item[1]);
  }
  return out;
}

/** Collects refusals as one list, so a header is refused with every reason at once. */
function reader(errors) {
  const fail = (path, message) => errors.push(`${path}: ${message}`);
  const exact = (obj, path, required, optional = []) => {
    const allowed = new Set([...required, ...optional]);
    for (const key of Object.keys(obj)) {
      if (!allowed.has(key)) fail(path, `unknown key \`${key}\``);
    }
    for (const key of required) {
      if (!(key in obj)) fail(path, `missing key \`${key}\``);
    }
  };
  const text = (value, path, kind) => {
    if (typeof value !== "string" || value.trim() === "") {
      fail(path, "must be a non-empty string");
      return "";
    }
    return untrustedText(value, TEXT_CAPS[kind]);
  };
  const list = (value, path, kind, { min = 0 } = {}) => {
    if (!Array.isArray(value)) {
      fail(path, "must be a list");
      return [];
    }
    if (value.length < min) fail(path, "must not be empty");
    if (value.length > LIST_CAPS[kind]) fail(path, `holds more than ${LIST_CAPS[kind]} entries`);
    return value.slice(0, LIST_CAPS[kind]);
  };
  const oneOf = (value, path, options) => {
    if (!options.includes(value)) fail(path, `must be one of ${options.join(", ")}`);
    return value;
  };
  return { fail, exact, text, list, oneOf };
}

/** A path the build may change: relative, inside the repository, no backslash or control character. */
function checkPath(raw, path, r) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") {
    r.fail(path, "must be a non-empty string");
    return "";
  }
  if (
    value.startsWith("/") ||
    value.includes("\\") ||
    /^[A-Za-z]:/.test(value) ||
    value.split("/").includes("..") ||
    HAS_CONTROL.test(value)
  ) {
    r.fail(path, "must be a relative path inside the repository, with no `..`");
    return "";
  }
  if (value.length > TEXT_CAPS.path) {
    r.fail(path, `is longer than ${TEXT_CAPS.path} characters`);
    return "";
  }
  return value;
}

/**
 * @param {unknown} value what the planner wrote
 * @param {{ criteria?: string[], trusted?: boolean }} [options] `criteria`: the issue's acceptance
 *   criteria, each needing a test plan entry. `trusted`: the header is one the trusted step
 *   published, which may also carry the two keys only it adds (`risk_raised_by`, `superseded_by`).
 *   `specPlan`: the plan is a Spec plan, which must split and so carries a `split` of at least two
 *   entries, each with an `## Acceptance criteria` section in its summary.
 * @returns {{ ok: true, header: object } | { ok: false, errors: string[] }}
 */
export function checkPlanHeader(value, { criteria = [], trusted = false, specPlan = false } = {}) {
  const errors = [];
  if (!isObject(value)) return { ok: false, errors: ["header: must be an object"] };
  const r = reader(errors);
  const h = value;
  r.exact(
    h,
    "header",
    ["plan_version", "risk", "risk_reason", "allowed_paths", "size", "qa", "test_plan"],
    trusted ? ["questions", "split", "risk_raised_by", "superseded_by"] : ["questions", "split"],
  );
  if (h.plan_version !== PLAN_VERSION) r.fail("plan_version", `must be ${PLAN_VERSION}`);
  const header = { plan_version: PLAN_VERSION };
  if ("risk" in h) header.risk = r.oneOf(h.risk, "risk", RISKS);
  if ("risk_reason" in h) header.risk_reason = r.text(h.risk_reason, "risk_reason", "risk_reason");
  if ("allowed_paths" in h) {
    const paths = r.list(h.allowed_paths, "allowed_paths", "allowed_paths", { min: 1 });
    header.allowed_paths = paths.map((p, i) => checkPath(p, `allowed_paths[${i}]`, r));
  }
  if ("size" in h) header.size = r.oneOf(h.size, "size", SIZES);
  if ("qa" in h) header.qa = r.text(h.qa, "qa", "qa");

  if ("test_plan" in h) {
    const entries = r.list(h.test_plan, "test_plan", "test_plan");
    header.test_plan = entries.map((entry, i) => {
      const at = `test_plan[${i}]`;
      if (!isObject(entry)) {
        r.fail(at, "must be an object");
        return {};
      }
      r.exact(entry, at, ["criterion", "check", "how"]);
      return {
        criterion: r.text(entry.criterion, `${at}.criterion`, "criterion"),
        check: r.oneOf(entry.check, `${at}.check`, CHECKS),
        how: r.text(entry.how, `${at}.how`, "how"),
      };
    });
    const covered = new Set(header.test_plan.map((e) => criterionKey(e.criterion ?? "")));
    for (const criterion of criteria) {
      if (!covered.has(criterionKey(criterion))) {
        r.fail(
          "test_plan",
          `has no entry for the acceptance criterion "${untrustedText(criterion, 80)}"`,
        );
      }
    }
  }

  if ("questions" in h) {
    const entries = r.list(h.questions, "questions", "questions");
    header.questions = entries.map((entry, i) => {
      const at = `questions[${i}]`;
      if (!isObject(entry)) {
        r.fail(at, "must be an object");
        return {};
      }
      r.exact(entry, at, ["question", "options", "recommendation", "evidence"]);
      const options = r.list(entry.options, `${at}.options`, "options", { min: 2 });
      return {
        question: r.text(entry.question, `${at}.question`, "question"),
        options: options.map((o, j) => r.text(o, `${at}.options[${j}]`, "option")),
        recommendation: r.text(entry.recommendation, `${at}.recommendation`, "recommendation"),
        evidence: r.text(entry.evidence, `${at}.evidence`, "evidence"),
      };
    });
  }

  if ("split" in h) {
    const entries = r.list(h.split, "split", "split");
    const split = entries.map((entry, i) => {
      const at = `split[${i}]`;
      if (!isObject(entry)) {
        r.fail(at, "must be an object");
        return {};
      }
      r.exact(entry, at, ["title", "summary", "allowed_paths", "blocked_by"]);
      const paths = r.list(entry.allowed_paths, `${at}.allowed_paths`, "allowed_paths", { min: 1 });
      const blockedBy = r.list(entry.blocked_by, `${at}.blocked_by`, "blocked_by");
      return {
        title: r.text(entry.title, `${at}.title`, "title"),
        summary: r.text(entry.summary, `${at}.summary`, "summary"),
        allowed_paths: paths.map((p, j) => checkPath(p, `${at}.allowed_paths[${j}]`, r)),
        blocked_by: blockedBy.map((b, j) => r.text(b, `${at}.blocked_by[${j}]`, "title")),
      };
    });
    // `blocked_by` names sibling children by title: a child does not exist yet to be named by number.
    const titles = new Set(split.map((s) => s.title));
    split.forEach((s, i) => {
      for (const b of s.blocked_by ?? []) {
        if (!titles.has(b))
          r.fail(`split[${i}].blocked_by`, `names no sibling titled "${untrustedText(b, 80)}"`);
        if (b === s.title) r.fail(`split[${i}].blocked_by`, "names itself");
      }
    });
    header.split = split;
    if (specPlan) {
      if (split.length < SPEC_SPLIT_MIN) {
        r.fail("split", `must hold at least ${SPEC_SPLIT_MIN} entries in a Spec plan`);
      }
      split.forEach((s, i) => {
        if (!ACCEPTANCE_HEADING.test(s.summary ?? "")) {
          r.fail(
            `split[${i}].summary`,
            "must hold an `## Acceptance criteria` section in a Spec plan",
          );
        }
      });
    }
  } else if (specPlan) {
    r.fail("split", "is missing: a Spec plan must split the issue and never build it");
  }

  if (trusted && "risk_raised_by" in h) {
    const ids = r.list(h.risk_raised_by, "risk_raised_by", "blocked_by");
    header.risk_raised_by = ids.map((id, i) => r.text(id, `risk_raised_by[${i}]`, "title"));
  }
  if (trusted && "superseded_by" in h) {
    if (!Number.isInteger(h.superseded_by) || h.superseded_by < 2) {
      r.fail("superseded_by", "must be a plan number above 1");
    } else {
      header.superseded_by = h.superseded_by;
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, header };
}

const FENCE = /^```agent-kit-plan[ \t]*\n([\s\S]*?)\n```[ \t]*$/gm;

/**
 * The header block of a plan's text: exactly one fenced `agent-kit-plan` block
 * holding JSON. `rest` is the text without the block, the prose.
 * @returns {{ ok: true, data: unknown, prose: string } | { ok: false, error: string }}
 */
export function parseHeaderBlock(planText) {
  const text = String(planText ?? "").replace(/\r\n?/g, "\n");
  const blocks = [...text.matchAll(FENCE)];
  if (blocks.length === 0) return { ok: false, error: "the plan has no `agent-kit-plan` block" };
  if (blocks.length > 1)
    return { ok: false, error: "the plan has more than one `agent-kit-plan` block" };
  let data;
  try {
    data = JSON.parse(blocks[0][1]);
  } catch {
    return { ok: false, error: "the `agent-kit-plan` block is not valid JSON" };
  }
  const block = blocks[0];
  const prose = `${text.slice(0, block.index)}${text.slice(block.index + block[0].length)}`
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { ok: true, data, prose };
}
