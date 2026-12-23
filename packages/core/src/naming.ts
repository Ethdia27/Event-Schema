import { EventSchemaError } from './errors.js';

export const DEFAULT_NAMESPACE = 'default';

const EVENT_NAME = /^[A-Za-z][A-Za-z0-9]*(?:[._:-][A-Za-z0-9]+)*$/;
const SLUG = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;

/** An event reference as users type it: `order.created` or `commerce/order.created`. */
export interface EventRef {
  namespace?: string;
  name: string;
}

export function parseEventRef(input: string): EventRef {
  const slash = input.lastIndexOf('/');
  const name = slash === -1 ? input : input.slice(slash + 1);
  const namespace = slash === -1 ? undefined : input.slice(0, slash);
  assertEventName(name);
  if (namespace !== undefined) assertSlug(namespace, 'Namespace');
  return namespace === undefined ? { name } : { namespace, name };
}

export function formatEventRef(ref: { namespace: string; name: string }): string {
  return ref.namespace === DEFAULT_NAMESPACE ? ref.name : `${ref.namespace}/${ref.name}`;
}

export function assertEventName(name: string): void {
  if (name.length > 200 || !EVENT_NAME.test(name)) {
    throw new EventSchemaError('INVALID_INPUT', `"${name}" is not a valid event name`, {
      hint: 'Use letters, digits and single separators (. _ : -), for example order.created.',
    });
  }
}

export function assertSlug(value: string, label: string): void {
  if (value.length > 120 || !SLUG.test(value)) {
    throw new EventSchemaError('INVALID_INPUT', `${label} "${value}" is not valid`, {
      hint: 'Use lowercase letters, digits and single separators (. _ -).',
    });
  }
}

/** Matches names against patterns in which `*` stands for any text. */
export function matchesName(patterns: readonly string[] | undefined, name: string): boolean {
  if (!patterns || patterns.length === 0) return true;
  return patterns.some((pattern) => {
    const parts = pattern.split('*');
    if (parts.length === 1) return pattern === name;
    const [first, last] = [parts[0]!, parts.at(-1)!];
    if (name.length < first.length + last.length || !name.startsWith(first) || !name.endsWith(last))
      return false;
    let at = first.length;
    for (const part of parts.slice(1, -1)) {
      const found = name.indexOf(part, at);
      if (found === -1) return false;
      at = found + part.length;
    }
    return at <= name.length - last.length;
  });
}
