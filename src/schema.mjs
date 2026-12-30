// A small JSON Schema checker for the schemas askflow publishes (schemas/*.json). It covers only the keywords
// those schemas use: type (one or a list), enum, const, required, properties, additionalProperties: false,
// items, minItems, maxItems, minLength, maxLength, pattern, minimum and anyOf. No dependencies, so a program
// that reads askflow's output can trust the same rules askflow itself applies.
import { readFileSync } from "node:fs";

const SCHEMAS = new URL("../schemas/", import.meta.url);
export const loadSchema = (name) => JSON.parse(readFileSync(new URL(`${name}.schema.json`, SCHEMAS), "utf8"));

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
const fits = (v, t) => typeOf(v) === t || (t === "number" && typeOf(v) === "integer");

// → a list of problems, each «<path>: <what>»; empty when the value matches.
export const validate = (schema, value, path = "$") => {
  const out = [];
  if (schema.anyOf) {
    const tries = schema.anyOf.map((s) => validate(s, value, path));
    if (!tries.some((t) => !t.length)) out.push(...(tries.sort((a, b) => a.length - b.length)[0] ?? [`${path}: matches none of the allowed shapes`]));
    return out;
  }
  if (schema.type) {
    const types = [].concat(schema.type);
    if (!types.some((t) => fits(value, t))) return [`${path}: should be ${types.join(" or ")}, is ${typeOf(value)}`];
  }
  if ("const" in schema && value !== schema.const) out.push(`${path}: should be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) out.push(`${path}: should be one of ${schema.enum.map((x) => JSON.stringify(x)).join(", ")}`);
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) out.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) out.push(`${path}: longer than ${schema.maxLength}`);
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) out.push(`${path}: does not match ${schema.pattern}`);
  }
  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum) out.push(`${path}: below ${schema.minimum}`);
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) out.push(`${path}: fewer than ${schema.minItems} item(s)`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) out.push(`${path}: more than ${schema.maxItems} item(s)`);
    if (schema.items) value.forEach((v, i) => out.push(...validate(schema.items, v, `${path}[${i}]`)));
  }
  if (typeOf(value) === "object") {
    for (const k of schema.required ?? []) if (!(k in value)) out.push(`${path}: «${k}» is missing`);
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties?.[k]) out.push(...validate(schema.properties[k], v, `${path}.${k}`));
      else if (schema.additionalProperties === false) out.push(`${path}: «${k}» is not allowed`);
      else if (typeof schema.additionalProperties === "object") out.push(...validate(schema.additionalProperties, v, `${path}.${k}`));
    }
  }
  return out;
};
