import { snakeCase } from './names.js';
import type { Declaration, PlannedField, TypeUse } from './plan.js';
import type { CodegenTarget, TargetContext } from './types.js';

export const kebab = (name: string): string => snakeCase(name).replaceAll('_', '-');

export function blockComment(lines: readonly string[], indent = ''): string {
  if (lines.length === 0) return '';
  const safe = lines.map((line) => line.replaceAll('*/', '*\\/'));
  if (safe.length === 1) return `${indent}/** ${safe[0]} */\n`;
  return `${indent}/**\n${safe.map((line) => `${indent} * ${line}`.trimEnd()).join('\n')}\n${indent} */\n`;
}

const withDeprecation = (item: { doc: string[]; deprecated: boolean }): string[] => [
  ...item.doc,
  ...(item.deprecated ? ['@deprecated'] : []),
];

const propertyName = (name: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);

export function typeText(type: TypeUse): string {
  const base = baseText(type);
  return type.nullable && base !== 'unknown' && base !== 'null' ? `${base} | null` : base;
}

function baseText(type: TypeUse): string {
  const nested = (inner: TypeUse): string => {
    const text = typeText(inner);
    return text.includes(' | ') ? `(${text})` : text;
  };
  switch (type.kind) {
    case 'named':
      return type.name;
    case 'null':
      return 'null';
    case 'map':
      return `Record<string, ${typeText(type.values)}>`;
    case 'array': {
      if (type.prefix.length === 0) return `${nested(type.items)}[]`;
      const { minItems = 0 } = type.constraints;
      const items = type.prefix.map((item, i) => (i < minItems ? typeText(item) : `${nested(item)}?`));
      const closed = type.items.kind === 'scalar' && type.items.scalar === 'never';
      return `[${[...items, ...(closed ? [] : [`...${nested(type.items)}[]`])].join(', ')}]`;
    }
    case 'scalar':
      switch (type.scalar) {
        case 'integer':
          // The JSON mapping of Protobuf writes 64-bit integers as strings, and accepts both.
          return is64Bit(type.native) ? '(string | number)' : 'number';
        case 'bytes':
          return 'string';
        case 'any':
          return 'unknown';
        default:
          return type.scalar;
      }
  }
}

export const is64Bit = (native: string | undefined): boolean =>
  /^(s|u|s?fixed|sfixed)?(int)?64$/.test(native ?? '');

export function declarationText(declaration: Declaration): string {
  const doc = blockComment(withDeprecation(declaration));
  const { name } = declaration;
  switch (declaration.kind) {
    case 'object': {
      const fields = declaration.fields.map(
        (f: PlannedField) =>
          `${blockComment(withDeprecation(f), '  ')}  ${propertyName(f.name)}${f.required ? '' : '?'}: ${typeText(f.type)};\n`,
      );
      if (typeof declaration.additional === 'object') {
        fields.push(
          `${blockComment([`Further properties have the type ${typeText(declaration.additional)}.`], '  ')}  [key: string]: unknown;\n`,
        );
      }
      if (fields.length === 0)
        return `${doc}export type ${name} = Record<string, ${declaration.additional === false ? 'never' : 'unknown'}>;\n`;
      return `${doc}export interface ${name} {\n${fields.join('')}}\n`;
    }
    case 'enum': {
      const values = declaration.values.map((v) => JSON.stringify(v.value));
      // `string & {}` keeps completion for the known values while accepting others.
      if (declaration.open) values.push('(string & {})', 'number');
      return `${doc}export type ${name} =${alternatives(values)};\n`;
    }
    case 'union':
      return `${doc}export type ${name} =${alternatives(declaration.variants.map(typeText))};\n`;
    case 'alias':
      return `${doc}export type ${name} = ${typeText(declaration.type)};\n`;
  }
}

const alternatives = (types: string[]): string =>
  types.length > 1 ? types.map((t) => `\n  | ${t}`).join('') : ` ${types[0] ?? 'never'}`;

export const slashHeader = (header: readonly string[]): string =>
  `${header.map((line) => `// ${line}`.trimEnd()).join('\n')}\n\n`;

export const typescript: CodegenTarget = {
  id: 'typescript',
  label: 'TypeScript interfaces',
  generate({ plan, header }: TargetContext) {
    return [
      {
        path: `${kebab(plan.root)}.ts`,
        content: slashHeader(header) + plan.declarations.map(declarationText).join('\n'),
      },
    ];
  },
};
