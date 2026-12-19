import { parse } from '../vendor/acorn.mjs';
import { SPEC_SCHEMA } from './schema.js';
import { isMatchPattern } from './matches.js';
import { wrapJs } from './script.js';

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

// Covers the JSON Schema keywords SPEC_SCHEMA uses.
export function checkSchema(value, schema, path = 'reply') {
  const got = typeOf(value);
  if (got !== schema.type) return [`${path} must be ${schema.type}, got ${got}`];
  const errors = [];
  if (got === 'object') {
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) errors.push(`${path}.${key} is missing`);
    for (const [key, v] of Object.entries(value)) {
      const child = Object.hasOwn(schema.properties, key) ? schema.properties[key] : null;
      if (child) errors.push(...checkSchema(v, child, `${path}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${key} is not an allowed field`);
    }
  } else if (got === 'array') {
    if (value.length < (schema.minItems ?? 0)) errors.push(`${path} needs at least ${schema.minItems} item(s)`);
    if (value.length > (schema.maxItems ?? Infinity)) errors.push(`${path} allows at most ${schema.maxItems} items`);
    value.forEach((v, i) => errors.push(...checkSchema(v, schema.items, `${path}[${i}]`)));
  } else if (got === 'string') {
    if (value.length < (schema.minLength ?? 0)) errors.push(`${path} must be at least ${schema.minLength} characters`);
    if (value.length > (schema.maxLength ?? Infinity)) errors.push(`${path} must be at most ${schema.maxLength} characters, got ${value.length}`);
  }
  return errors;
}

// Returns { ok, jsonOk, value, errors }. jsonOk = parses and fits the schema;
// ok additionally means the match patterns and code are usable.
export function validateReply(text, { truncated = false } = {}) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) {
    const why = truncated ? 'The reply was cut off at the output limit. Write shorter code.' : `Not valid JSON: ${e.message}`;
    return { ok: false, jsonOk: false, value: null, errors: [why] };
  }
  const errors = checkSchema(value, SPEC_SCHEMA);
  if (errors.length) return { ok: false, jsonOk: false, value, errors };

  for (const m of value.matches) {
    if (!isMatchPattern(m)) errors.push(`matches: "${m}" is not a valid Chrome match pattern (example: https://example.com/*)`);
  }
  if (!value.css.trim() && !value.js.trim()) errors.push('css and js are both empty, so nothing would happen');
  if (value.js.trim()) {
    try {
      parse(wrapJs(value.js), { ecmaVersion: 'latest', sourceType: 'script' });
    } catch (e) {
      errors.push(`js has a syntax error: ${e.message}`);
    }
  }
  return { ok: !errors.length, jsonOk: true, value, errors };
}

// Things worth pointing out before someone runs generated code.
const FLAGS = [
  [/\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/, 'Can send or load data over the network'],
  [/\bdocument\s*\.\s*cookie\b/, 'Reads or writes cookies'],
  [/\b(localStorage|sessionStorage|indexedDB)\b/, "Uses the site's saved data"],
  [/\beval\s*\(|\bnew\s+Function\b|createElement\(\s*['"`]script/, 'Runs extra code it builds or loads itself'],
  [/type\s*=\s*\\?["']?password|\.value\b/, 'Reads what you type into fields'],
];
export const riskFlags = (spec) => FLAGS.filter(([rx]) => rx.test(spec.js)).map(([, label]) => label);
