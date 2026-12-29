// Goes through a job of the confidential audit workflow as GitHub does: its
// condition, each step's condition and environment, and the job's outputs,
// from the workflow's own text. What a step does is its caller's. The reader
// of expressions knows the few forms the workflow uses and throws on any
// other, so a new one cannot pass unread.

import assert from "node:assert/strict";

const TOKEN =
  /\s*(?:('(?:[^']|'')*')|(\|\||&&|==|!=|[()])|([A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*))/y;

function parse(text) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (text.slice(TOKEN.lastIndex).trim() !== "") {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(text);
    if (m === null) throw new Error(`an expression with a form not known: ${text.slice(at)}`);
    tokens.push({ literal: m[1], sign: m[2], name: m[3] });
  }
  let i = 0;
  const take = (sign) => tokens[i]?.sign === sign && Boolean((i += 1));
  const need = (ok) => {
    if (!ok) throw new Error(`an expression with a form not known: ${text}`);
  };
  const value = () => {
    const token = tokens[i];
    need(token !== undefined);
    i += 1;
    if (token.literal !== undefined) {
      return { literal: token.literal.slice(1, -1).replaceAll("''", "'") };
    }
    need(token.name !== undefined);
    if (!take("(")) return { name: token.name };
    need(take(")") && ["always", "success"].includes(token.name));
    return { call: token.name };
  };
  const compared = () => {
    const left = value();
    for (const sign of ["==", "!="]) if (take(sign)) return { sign, left, right: value() };
    return left;
  };
  const chain = (sign, inner) => () => {
    let left = inner();
    while (take(sign)) left = { sign, left, right: inner() };
    return left;
  };
  const tree = chain("||", chain("&&", compared))();
  need(i === tokens.length);
  return tree;
}

const trees = new Map();
const treeOf = (text) => {
  if (!trees.has(text)) trees.set(text, parse(text));
  return trees.get(text);
};
const calls = (tree) =>
  tree.call !== undefined || (tree.sign !== undefined && (calls(tree.left) || calls(tree.right)));

function valueOf(tree, context) {
  if (tree.literal !== undefined) return tree.literal;
  if (tree.call === "always") return true;
  if (tree.call === "success") return context.success;
  if (tree.name !== undefined) {
    return tree.name.split(".").reduce((from, key) => {
      if (typeof from !== "object" || !Object.hasOwn(from, key)) {
        throw new Error(`nothing is known of ${tree.name}`);
      }
      return from[key];
    }, context);
  }
  const left = valueOf(tree.left, context);
  if (tree.sign === "||") return left ? left : valueOf(tree.right, context);
  if (tree.sign === "&&") return left ? valueOf(tree.right, context) : left;
  const right = valueOf(tree.right, context);
  // GitHub compares two texts without their case, and others by rules of its own.
  assert.ok(typeof left === "string" && typeof right === "string", "two texts are compared");
  return (left.toLowerCase() === right.toLowerCase()) === (tree.sign === "==");
}

/** The value of one expression, without its braces, over `context`. */
export const evaluate = (text, context) => valueOf(treeOf(text), context);

const WHOLE = /^\$\{\{((?:(?!\}\}).)*)\}\}$/s;

/** Whether a job or a step with the condition `text` runs: without a status function, only on success. */
export function holds(text, context) {
  if (text === undefined) return context.success;
  const inner = WHOLE.exec(text)?.[1];
  if (inner === undefined) throw new Error("a condition stands whole in its braces");
  return (calls(treeOf(inner)) || context.success) && Boolean(evaluate(inner, context));
}

const filled = (text, context) =>
  String(text).replace(/\$\{\{((?:(?!\}\}).)*)\}\}/gs, (_, e) => String(evaluate(e, context)));
const filledAll = (map = {}, context) =>
  Object.fromEntries(Object.entries(map).map(([k, v]) => [k, filled(v, context)]));

/** The needs of a job, from each needed job's result and outputs; a declared output not given is empty. */
export function needsOf(workflow, id, ended) {
  const names = String(workflow.jobs[id].needs).match(/[a-z]+/g);
  return Object.fromEntries(
    names.map((name) => {
      const declared = Object.keys(workflow.jobs[name].outputs ?? {});
      const { result, outputs = {} } = ended[name];
      assert.ok(Object.keys(outputs).every((k) => declared.includes(k)));
      return [name, { result, outputs: { ...blank(declared), ...outputs } }];
    }),
  );
}
const blank = (names) => Object.fromEntries(names.map((n) => [n, ""]));

/**
 * One job. `outputsOf` names the outputs each step's id can give. `act(step,
 * { env, given })` says what a step does: its `outcome`, `outputs` and `log`.
 * The answer has the job's result and outputs, and in `trace` all that a log
 * can show of each step. In a `cancelled` job no step has `success()`.
 */
export function runJob(workflow, id, { context, outputsOf, act, cancelled = false }) {
  const job = workflow.jobs[id];
  const needs = Object.values(context.needs);
  const at = {
    ...context,
    success: needs.every((n) => n.result === "success"),
    steps: Object.fromEntries(
      Object.entries(outputsOf).map(([step, names]) => [step, { outputs: blank(names) }]),
    ),
  };
  if (!holds(job.if, at)) return { result: "skipped", outputs: {}, trace: [] };
  at.success = !cancelled;
  let result = "success";
  const trace = [];
  for (const step of job.steps) {
    if (!holds(step.if, at)) {
      trace.push({ name: step.name, if: step.if, outcome: "skipped" });
      continue;
    }
    const env = filledAll(step.env, at);
    const given = filledAll(step.with, at);
    const { outcome = "success", outputs = {}, log = "" } = act(step, { env, given });
    for (const [name, value] of Object.entries(outputs)) {
      assert.ok(outputsOf[step.id]?.includes(name), `${step.name} gives no output ${name}`);
      at.steps[step.id].outputs[name] = value;
    }
    trace.push({ name: step.name, if: step.if, env, given, outcome, outputs, log });
    if (outcome !== "success" && step["continue-on-error"] !== "true") {
      result = outcome;
      at.success = false;
    }
  }
  return { result, outputs: filledAll(job.outputs, at), trace };
}
