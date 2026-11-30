// The JSON Schema keywords the Custom harness schema uses, and no others: the
// CLI has no dependencies. `doctor` validates against the pinned tag's schema,
// so a keyword this version does not know throws and never passes unseen.
// `errorMessage` replaces what a failing subschema says.

const KNOWN = new Set([
  "$schema",
  "title",
  "description",
  "errorMessage",
  "type",
  "enum",
  "pattern",
  "maxLength",
  "minItems",
  "items",
  "properties",
  "required",
  "additionalProperties",
  "propertyNames",
  "anyOf",
  "not",
]);

const typeOf = (value) => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);

const at = (path, key) => (path === "" ? key : `${path}.${key}`);

/**
 * Why `value` does not match `schema`, one line per problem, each naming where.
 * @param {object} schema
 * @param {unknown} value
 * @param {string} [path]
 * @returns {string[]}
 */
export function problems(schema, value, path = "") {
  const unknown = Object.keys(schema).find((keyword) => !KNOWN.has(keyword));
  if (unknown !== undefined) {
    throw new Error(`the Custom harness schema uses ${unknown}, which this version cannot check`);
  }
  const where = path === "" ? "the file" : path;
  const own = (said) => [`${where}: ${schema.errorMessage ?? said}`];
  if (schema.not !== undefined && problems(schema.not, value, path).length === 0) {
    return own("is not allowed");
  }
  if (schema.type !== undefined && typeOf(value) !== schema.type) {
    return own(`must be of type ${schema.type}`);
  }
  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    return own(`must be one of ${schema.enum.join(", ")}`);
  }
  if (schema.anyOf !== undefined && !schema.anyOf.some((s) => !problems(s, value, path).length)) {
    return own("matches none of the forms it may take");
  }
  const found = [];
  if (typeof value === "string") {
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      return own(`is longer than ${schema.maxLength} characters`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) {
      return own(`must match ${schema.pattern}`);
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return own(`needs at least ${schema.minItems} item(s)`);
    }
    if (schema.items !== undefined) {
      value.forEach((item, i) => found.push(...problems(schema.items, item, `${path}[${i}]`)));
    }
  }
  if (typeOf(value) === "object") {
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(value, name)) found.push(`${where}: the ${name} key is missing`);
    }
    for (const [key, item] of Object.entries(value)) {
      if (schema.propertyNames !== undefined) {
        found.push(...problems(schema.propertyNames, key, at(path, key)));
      }
      if (Object.hasOwn(schema.properties ?? {}, key)) {
        found.push(...problems(schema.properties[key], item, at(path, key)));
      } else if (schema.additionalProperties === false) {
        found.push(`${where}: unknown key ${JSON.stringify(key)}`);
      } else if (schema.additionalProperties !== undefined) {
        found.push(...problems(schema.additionalProperties, item, at(path, key)));
      }
    }
  }
  return found;
}
