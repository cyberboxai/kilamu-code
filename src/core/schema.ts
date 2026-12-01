import { readFileSync } from 'node:fs';

/**
 * Validator for the JSON Schema subset Kilamu's own schemas use (schemas/*.schema.json): type, required,
 * properties, additionalProperties, items, enum, string length, numeric range, minItems. Zero dependencies.
 */
export type Schema = {
  type?: string | string[];
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
  items?: Schema;
  enum?: unknown[];
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  minimum?: number;
  maximum?: number;
};

/** Returns error strings; empty means valid. */
export function validateAgainst(value: unknown, schema: Schema, at = '$'): string[] {
  const errs: string[] = [];
  const isObj = typeof value === 'object' && value !== null && !Array.isArray(value);
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = types.some((t) =>
      (t === 'object' && isObj) || (t === 'array' && Array.isArray(value)) || (t === 'string' && typeof value === 'string') ||
      (t === 'integer' && Number.isInteger(value)) || (t === 'number' && typeof value === 'number' && Number.isFinite(value)) ||
      (t === 'boolean' && typeof value === 'boolean') || (t === 'null' && value === null));
    if (!ok) return [`${at}: expected ${types.join(' or ')}`];
  }
  if (schema.enum && !schema.enum.includes(value)) errs.push(`${at}: not one of ${schema.enum.join(', ')}`);
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errs.push(`${at}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errs.push(`${at}: longer than ${schema.maxLength}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${at}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${at}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errs.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.items) value.forEach((v, i) => errs.push(...validateAgainst(v, schema.items!, `${at}[${i}]`)));
  }
  if (isObj) {
    const o = value as Record<string, unknown>;
    for (const k of schema.required ?? []) if (!(k in o)) errs.push(`${at}.${k}: required`);
    for (const [k, v] of Object.entries(o)) {
      const sub = schema.properties?.[k];
      if (sub) errs.push(...validateAgainst(v, sub, `${at}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${at}.${k}: not allowed`);
    }
  }
  return errs;
}

/** Load one of the plugin's schemas by file name. */
export function loadSchema(name: string): Schema {
  return JSON.parse(readFileSync(new URL(`../../schemas/${name}`, import.meta.url), 'utf8')) as Schema;
}
