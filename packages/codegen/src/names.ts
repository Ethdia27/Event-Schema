/** Splits an identifier of any style into lower-case words. */
export function words(input: string): string[] {
  return input
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

const capitalise = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** ASCII-only identifiers keep generated code portable between languages and file systems. */
function identifier(text: string, prefix: string): string {
  const clean = text.normalize('NFKD').replace(/[^A-Za-z0-9_]/g, '');
  if (clean === '') return prefix;
  return /^[0-9]/.test(clean) ? `${prefix}${clean}` : clean;
}

export const pascalCase = (input: string): string =>
  identifier(words(input).map(capitalise).join(''), 'Type');

export const camelCase = (input: string): string => {
  const [first = '', ...rest] = words(input);
  return identifier(first + rest.map(capitalise).join(''), 'field');
};

export const snakeCase = (input: string): string => identifier(words(input).join('_'), 'field_');
export const constantCase = (input: string): string =>
  identifier(words(input).join('_').toUpperCase(), 'VALUE_');

const INITIALISMS = new Set([
  'api',
  'html',
  'http',
  'https',
  'id',
  'ip',
  'json',
  'sku',
  'sql',
  'uri',
  'url',
  'uuid',
  'xml',
]);
/** Go writes initialisms in capitals: `OrderID`. */
export const goName = (input: string): string =>
  identifier(
    words(input)
      .map((w) => (INITIALISMS.has(w) ? w.toUpperCase() : capitalise(w)))
      .join(''),
    'X',
  );

/** Hands out unique names in one scope. The first caller gets the plain name. */
export class Scope {
  readonly #used: Set<string>;

  constructor(reserved: Iterable<string> = []) {
    this.#used = new Set(reserved);
  }

  /** `asIdentifier` turns a reserved word into a usable name; clashes between ordinary names get a number. */
  claim(
    name: string,
    reserved?: ReadonlySet<string>,
    asIdentifier: (name: string) => string = (n) => `${n}_`,
  ): string {
    const base = reserved?.has(name) ? asIdentifier(name) : name;
    let candidate = base;
    for (let i = 2; this.#used.has(candidate); i++) candidate = `${base}${i}`;
    this.#used.add(candidate);
    return candidate;
  }
}
