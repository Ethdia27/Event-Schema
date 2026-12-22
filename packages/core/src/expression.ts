import { EventSchemaError } from './errors.js';
import { deepEqual, isPlainObject, type JsonValue } from './json.js';

/**
 * A small, side-effect-free condition language, stored as JSON. Governance policies and custom payload
 * rules use it, which lets organisations define checks without running their code on our servers.
 */
export type Expression =
  | { all: Expression[] }
  | { any: Expression[] }
  | { not: Expression }
  | { if: Expression; then: Expression; else?: Expression }
  /** True when every element at `each` satisfies the inner expression. Paths inside are relative. */
  | { each: string; satisfies: Expression }
  | Comparison;

export interface Comparison {
  /** Dot path into the subject. Empty string or `$` is the subject itself. */
  path: string;
  op: Operator;
  value?: JsonValue;
  /** Compare with the value at another path instead of a literal. */
  ref?: string;
}

export const OPERATORS = [
  'exists',
  'absent',
  'empty',
  'notEmpty',
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'notIn',
  'matches',
  'startsWith',
  'endsWith',
  'contains',
  'minLength',
  'maxLength',
  'type',
] as const;
export type Operator = (typeof OPERATORS)[number];

export interface RegExpLike {
  test(input: string): boolean;
}
/** Swappable so that servers can use a linear-time engine for untrusted patterns. */
export type RegExpFactory = (pattern: string) => RegExpLike;

const defaultRegExp: RegExpFactory = (pattern) => new RegExp(pattern, 'u');
const MAX_DEPTH = 32;

export function getPath(subject: unknown, path: string): unknown {
  if (path === '' || path === '$') return subject;
  let current: unknown = subject;
  for (const segment of path.replace(/^\$\./, '').split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    if (Array.isArray(current)) {
      if (segment === 'length') {
        current = current.length;
        continue;
      }
      const index = Number(segment);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
    } else {
      if (!Object.hasOwn(current, segment)) return undefined;
      current = (current as Record<string, unknown>)[segment];
    }
  }
  return current;
}

/**
 * Evaluates an expression. A comparison against a missing value is false, except for `absent`, `empty`,
 * `neq` and `notIn`.
 */
export function evaluate(expr: Expression, subject: unknown, regExp: RegExpFactory = defaultRegExp): boolean {
  if ('all' in expr) return expr.all.every((e) => evaluate(e, subject, regExp));
  if ('any' in expr) return expr.any.some((e) => evaluate(e, subject, regExp));
  if ('not' in expr) return !evaluate(expr.not, subject, regExp);
  if ('if' in expr) {
    if (evaluate(expr.if, subject, regExp)) return evaluate(expr.then, subject, regExp);
    return expr.else ? evaluate(expr.else, subject, regExp) : true;
  }
  if ('each' in expr) {
    const items = getPath(subject, expr.each);
    if (items === undefined || items === null) return true;
    const list = Array.isArray(items) ? items : typeof items === 'object' ? Object.values(items) : [items];
    return list.every((item) => evaluate(expr.satisfies, item, regExp));
  }
  return compare(expr, subject, regExp);
}

function compare(expr: Comparison, subject: unknown, regExp: RegExpFactory): boolean {
  const actual = getPath(subject, expr.path);
  const expected = expr.ref === undefined ? expr.value : getPath(subject, expr.ref);
  switch (expr.op) {
    case 'exists':
      return actual !== undefined && actual !== null;
    case 'absent':
      return actual === undefined || actual === null;
    case 'empty':
      return isEmpty(actual);
    case 'notEmpty':
      return !isEmpty(actual);
    case 'eq':
      return actual !== undefined && deepEqual(actual, expected);
    case 'neq':
      return !deepEqual(actual, expected);
    case 'gt':
      return ordered(actual, expected, (c) => c > 0);
    case 'gte':
      return ordered(actual, expected, (c) => c >= 0);
    case 'lt':
      return ordered(actual, expected, (c) => c < 0);
    case 'lte':
      return ordered(actual, expected, (c) => c <= 0);
    case 'in':
      return Array.isArray(expected) && expected.some((e) => deepEqual(e, actual));
    case 'notIn':
      return !(Array.isArray(expected) && expected.some((e) => deepEqual(e, actual)));
    case 'matches':
      return typeof actual === 'string' && typeof expected === 'string' && regExp(expected).test(actual);
    case 'startsWith':
      return typeof actual === 'string' && typeof expected === 'string' && actual.startsWith(expected);
    case 'endsWith':
      return typeof actual === 'string' && typeof expected === 'string' && actual.endsWith(expected);
    case 'contains':
      if (typeof actual === 'string') return typeof expected === 'string' && actual.includes(expected);
      return Array.isArray(actual) && actual.some((item) => deepEqual(item, expected));
    case 'minLength':
      return typeof expected === 'number' && lengthOf(actual) >= expected;
    case 'maxLength':
      return typeof expected === 'number' && actual !== undefined && lengthOf(actual) <= expected;
    case 'type':
      return jsonType(actual) === expected || (expected === 'number' && jsonType(actual) === 'integer');
  }
}

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return isPlainObject(value) && Object.keys(value).length === 0;
}

function lengthOf(value: unknown): number {
  if (typeof value === 'string') return [...value].length;
  if (Array.isArray(value)) return value.length;
  if (isPlainObject(value)) return Object.keys(value).length;
  return -1;
}

function ordered(a: unknown, b: unknown, accept: (comparison: number) => boolean): boolean {
  if (typeof a === 'number' && typeof b === 'number') return accept(a - b);
  if (typeof a === 'string' && typeof b === 'string') return accept(a < b ? -1 : a > b ? 1 : 0);
  return false;
}

export function jsonType(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** Checks the structure of an untrusted expression, including that its patterns compile. */
export function assertExpression(
  value: unknown,
  regExp: RegExpFactory = defaultRegExp,
  at = 'expression',
  depth = 0,
): asserts value is Expression {
  const fail = (message: string): never => {
    throw new EventSchemaError('INVALID_INPUT', `${at}: ${message}`);
  };
  if (depth > MAX_DEPTH) fail(`nested deeper than ${MAX_DEPTH} levels`);
  if (!isPlainObject(value)) return fail('must be an object');
  for (const key of ['all', 'any'] as const) {
    if (key in value) {
      const list = value[key];
      if (!Array.isArray(list) || list.length === 0) return fail(`"${key}" must be a non-empty array`);
      list.forEach((e, i) => {
        assertExpression(e, regExp, `${at}.${key}[${i}]`, depth + 1);
      });
      return;
    }
  }
  if ('not' in value) return assertExpression(value.not, regExp, `${at}.not`, depth + 1);
  if ('if' in value) {
    assertExpression(value.if, regExp, `${at}.if`, depth + 1);
    assertExpression(value.then, regExp, `${at}.then`, depth + 1);
    if (value.else !== undefined) assertExpression(value.else, regExp, `${at}.else`, depth + 1);
    return;
  }
  if ('each' in value) {
    if (typeof value.each !== 'string') return fail('"each" must be a path');
    return assertExpression(value.satisfies, regExp, `${at}.satisfies`, depth + 1);
  }
  if (typeof value.path !== 'string') return fail('needs a "path", or one of all, any, not, if, each');
  if (!OPERATORS.includes(value.op as Operator)) {
    return fail(`unknown operator ${JSON.stringify(value.op)}; expected one of ${OPERATORS.join(', ')}`);
  }
  if (value.op === 'matches' && typeof value.value === 'string') {
    try {
      regExp(value.value);
    } catch (error) {
      fail(`invalid pattern: ${(error as Error).message}`);
    }
  }
}
