import type { Constraints } from '@eventschema/core';
import { type Declaration, dependencyOrder, type TypeUse } from './plan.js';
import type { CodegenTarget, TargetContext } from './types.js';
import { declarationText, is64Bit, kebab, slashHeader } from './typescript.js';

const literal = (value: unknown): string => JSON.stringify(value);
const FORMATS: Record<string, string> = {
  'date-time': 'z.iso.datetime({ offset: true })',
  date: 'z.iso.date()',
  email: 'z.email()',
  uuid: 'z.guid()',
};

/** TypeScript types together with Zod 4 schemas that accept the same payloads. */
export const zod: CodegenTarget = {
  id: 'zod',
  label: 'TypeScript validation schemas (Zod 4)',
  generate({ plan, header, note }: TargetContext) {
    const { ordered, recursive } = dependencyOrder(plan);
    const schemas = ordered.map((declaration) => {
      const body = declarationSchema(declaration, note);
      const { name } = declaration;
      return recursive.has(name)
        ? `export const ${name}Schema: z.ZodType<${name}> = z.lazy(() => ${body});\n`
        : `export const ${name}Schema = ${body} satisfies z.ZodType<${name}>;\n`;
    });
    const content = `${slashHeader(header)}import { z } from 'zod';\n\n${plan.declarations.map(declarationText).join('\n')}\n${schemas.join('\n')}`;
    return [{ path: `${kebab(plan.root)}.schema.ts`, content }];
  },
};

type Note = TargetContext['note'];

function declarationSchema(declaration: Declaration, note: Note): string {
  switch (declaration.kind) {
    case 'object': {
      const fields = declaration.fields.map(
        (f) => `  ${literal(f.name)}: ${typeSchema(f.type, note)}${f.required ? '' : '.optional()'},\n`,
      );
      const { additional } = declaration;
      if (typeof additional === 'object')
        return `z.object({\n${fields.join('')}}).catchall(${typeSchema(additional, note)})`;
      return `z.${additional ? 'looseObject' : 'strictObject'}({\n${fields.join('')}})`;
    }
    case 'enum': {
      const values = declaration.values.map((v) => v.value);
      if (declaration.open) return `z.union([z.string(), z.int()])`;
      if (values.length === 0) return 'z.never()';
      return values.every((v) => typeof v === 'string')
        ? `z.enum([${values.map((v) => literal(v)).join(', ')}])`
        : `z.literal([${values.map((v) => literal(v)).join(', ')}])`;
    }
    case 'union':
      return `z.union([\n${declaration.variants.map((v) => `  ${typeSchema(v, note)},\n`).join('')}])`;
    case 'alias':
      return typeSchema(declaration.type, note);
  }
}

function typeSchema(type: TypeUse, note: Note): string {
  const base = baseSchema(type, note);
  return type.nullable && base !== 'z.unknown()' && base !== 'z.null()' ? `${base}.nullable()` : base;
}

function baseSchema(type: TypeUse, note: Note): string {
  switch (type.kind) {
    case 'named':
      return `${type.name}Schema`;
    case 'null':
      return 'z.null()';
    case 'map':
      return `z.record(${type.keys.kind === 'scalar' && type.keys.scalar === 'string' ? stringSchema(type.keys.constraints, note) : 'z.string()'}, ${typeSchema(type.values, note)})`;
    case 'array': {
      const { minItems, maxItems } = type.constraints;
      const limits = `${minItems === undefined ? '' : `.min(${minItems})`}${maxItems === undefined ? '' : `.max(${maxItems})`}`;
      if (type.prefix.length === 0) return `z.array(${typeSchema(type.items, note)})${limits}`;
      const items = type.prefix.map(
        (item, i) => `${typeSchema(item, note)}${i < (minItems ?? 0) ? '' : '.optional()'}`,
      );
      if (maxItems !== undefined) note('The maximum length of tuples is not enforced.');
      const closed = type.items.kind === 'scalar' && type.items.scalar === 'never';
      return `z.tuple([${items.join(', ')}]${closed ? '' : `, ${typeSchema(type.items, note)}`})`;
    }
    case 'scalar':
      return scalarSchema(type, note);
  }
}

function scalarSchema(type: Extract<TypeUse, { kind: 'scalar' }>, note: Note): string {
  const { constraints: c } = type;
  switch (type.scalar) {
    case 'string':
      return stringSchema(c, note);
    case 'bytes':
      return 'z.string()';
    case 'boolean':
      return 'z.boolean()';
    case 'any':
      return 'z.unknown()';
    case 'never':
      return 'z.never()';
    default: {
      if (is64Bit(type.native)) return 'z.union([z.int(), z.string().regex(/^-?\\d+$/)])';
      let text = type.scalar === 'integer' ? 'z.int()' : 'z.number()';
      if (c.lower) text += `.${c.lower.exclusive ? 'gt' : 'gte'}(${c.lower.value})`;
      if (c.upper) text += `.${c.upper.exclusive ? 'lt' : 'lte'}(${c.upper.value})`;
      if (c.multipleOf !== undefined) text += `.multipleOf(${c.multipleOf})`;
      return text;
    }
  }
}

function stringSchema(c: Constraints, note: Note): string {
  const format = c.format === undefined ? undefined : FORMATS[c.format];
  if (c.format !== undefined && !format) note(`Strings with the format "${c.format}" are not checked.`);
  let text = format ?? 'z.string()';
  // Zod counts UTF-16 units; schemas count characters. They differ only beyond the basic plane.
  if (c.minLength !== undefined) text += `.min(${c.minLength})`;
  if (c.maxLength !== undefined) text += `.max(${c.maxLength})`;
  if (c.pattern !== undefined) text += `.regex(new RegExp(${literal(c.pattern)}, 'u'))`;
  return text;
}
