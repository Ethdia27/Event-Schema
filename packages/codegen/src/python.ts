import type { Constraints } from '@eventschema/core';
import { constantCase, Scope, snakeCase } from './names.js';
import {
  type Declaration,
  dependencyOrder,
  type EnumDeclaration,
  type ObjectDeclaration,
  type TypeUse,
} from './plan.js';
import type { CodegenTarget, TargetContext } from './types.js';
import { is64Bit } from './typescript.js';

const KEYWORDS = new Set(
  (
    'False None True and as assert async await break class continue def del elif else except finally for from global if import in is ' +
    'lambda nonlocal not or pass raise return try while with yield match case type ' +
    // Attributes of BaseModel, names used in annotations, and prefixes that Pydantic reserves.
    'copy dict json schema construct validate parse_obj parse_raw parse_file from_orm update_forward_refs fields ' +
    'str int float bool list bytes'
  ).split(' '),
);
const text = (value: string): string => JSON.stringify(value);

const ONE_OF = [
  '',
  '',
  'def _one_of(*allowed: Any) -> Callable[[Any], Any]:',
  '    def check(value: Any) -> Any:',
  '        if not any(value == item and isinstance(value, bool) == isinstance(item, bool) for item in allowed):',
  '            raise ValueError(f"must be one of {allowed}")',
  '        return value',
  '',
  '    return check',
];

interface State {
  imports: Set<string>;
  typing: Set<string>;
  usesNotNull: boolean;
  usesOneOf: boolean;
  recursive: Set<string>;
  note: TargetContext['note'];
}

/** Models for Pydantic 2, which check payloads as they read them. */
export const python: CodegenTarget = {
  id: 'python',
  label: 'Python models (Pydantic 2)',
  generate({ plan, header, note }: TargetContext) {
    const { ordered, recursive } = dependencyOrder(plan);
    const state: State = {
      imports: new Set(),
      typing: new Set(),
      usesNotNull: false,
      usesOneOf: false,
      recursive,
      note,
    };
    const bodies = ordered.map((d) => declarationText(d, state));
    if (state.usesOneOf) {
      state.imports.add('BeforeValidator');
      state.typing.add('Annotated').add('Any').add('Callable');
    }
    if (state.usesNotNull) {
      state.imports.add('AfterValidator');
      state.typing.add('Annotated').add('Any');
    }
    const usesEnum = bodies.some((b) => b.includes('(str, Enum)'));
    const usesTypeAlias = bodies.some((b) => /TypeAliasType\(/.test(b));
    const lines = [
      ...header.map((line) => `# ${line}`.trimEnd()),
      '',
      'from __future__ import annotations',
      '',
      ...(usesEnum ? ['from enum import Enum'] : []),
      ...(state.typing.size > 0 ? [`from typing import ${[...state.typing].sort().join(', ')}`] : []),
      ...(usesEnum || state.typing.size > 0 ? [''] : []),
      ...(state.imports.size > 0 ? [`from pydantic import ${[...state.imports].sort().join(', ')}`] : []),
      ...(usesTypeAlias ? ['from typing_extensions import TypeAliasType'] : []),
      ...(state.usesOneOf ? ONE_OF : []),
      ...(state.usesNotNull
        ? [
            '',
            '',
            'def _not_null(value: Any) -> Any:',
            '    """Optional fields may be left out, but not set to null."""',
            '    if value is None:',
            '        raise ValueError("must not be null")',
            '    return value',
          ]
        : []),
    ];
    return [
      {
        path: `${snakeCase(plan.root)}.py`,
        content: `${lines.join('\n').replace(/\n+$/, '')}\n\n\n${bodies.join('\n\n')}`,
      },
    ];
  },
};

function docstring(lines: readonly string[], indent = '    '): string {
  if (lines.length === 0) return '';
  const safe = lines.map((line) => line.replaceAll('\\', '\\\\').replaceAll('"', '\\"'));
  if (safe.length === 1) return `${indent}"""${safe[0]}"""\n`;
  return `${indent}"""${safe[0]}\n${safe
    .slice(1)
    .map((line) => `${indent}${line}`.trimEnd())
    .join('\n')}\n${indent}"""\n`;
}

const comments = (lines: readonly string[]): string => lines.map((line) => `# ${line}\n`).join('');

function declarationText(declaration: Declaration, state: State): string {
  const { name, doc } = declaration;
  switch (declaration.kind) {
    case 'object':
      return objectText(declaration, state);
    case 'enum':
      return enumText(declaration, state);
    case 'union':
      return aliasText(name, doc, unionText(declaration.variants, state), state);
    case 'alias':
      return aliasText(name, doc, typeText(declaration.type, state), state);
  }
}

/** Plain aliases are evaluated at once; recursive ones need a type that resolves later. */
function aliasText(name: string, doc: string[], type: string, state: State): string {
  if (state.recursive.has(name)) return `${comments(doc)}${name} = TypeAliasType("${name}", ${text(type)})\n`;
  return `${comments(doc)}${name} = ${type}\n`;
}

function enumText({ name, doc, values, open }: EnumDeclaration, state: State): string {
  if (values.length === 0) {
    state.typing.add('Any');
    return `${comments(doc)}${name} = Any\n`;
  }
  if (!values.every((v) => typeof v.value === 'string')) {
    // In Python 1 == True, so a plain Literal would accept the one for the other.
    state.usesOneOf = true;
    const items = values
      .map((v) => (typeof v.value === 'boolean' ? (v.value ? 'True' : 'False') : JSON.stringify(v.value)))
      .join(', ');
    const literal = values.every((v) => typeof v.value !== 'number' || Number.isInteger(v.value));
    state.typing.add(literal ? 'Literal' : 'Any');
    return `${comments(doc)}${name} = Annotated[${literal ? `Literal[${items}]` : 'Any'}, BeforeValidator(_one_of(${items}))]\n`;
  }
  const scope = new Scope();
  const body = values.map((v) => {
    const member = scope.claim(constantCase(String(v.value)), new Set(['NONE', 'NAME', 'VALUE']));
    return `${v.doc.map((line) => `    # ${line}\n`).join('')}    ${member} = ${text(String(v.value))}\n`;
  });
  const known = open ? `${name}Known` : name;
  const text_ = `class ${known}(str, Enum):\n${docstring(doc)}${doc.length > 0 ? '\n' : ''}${body.join('')}`;
  if (!open) return text_;
  state.typing.add('Union');
  return `${text_}\n\n# Values that are not listed must be tolerated.\n${name} = Union[${known}, str, int]\n`;
}

function objectText(declaration: ObjectDeclaration, state: State): string {
  const { name, doc, fields, additional } = declaration;
  state.imports.add('BaseModel').add('ConfigDict');
  const scope = new Scope();
  const members = fields.map((field) => {
    let base = snakeCase(field.name).replace(/^_+/, '');
    if (/^[0-9]/.test(base) || base === '') base = `field_${base}`;
    if (base.startsWith('model_')) base = `${base}_`;
    const attribute = scope.claim(base, KEYWORDS);
    let type = typeText(field.type, state);
    const options: string[] = [];
    if (!field.required) {
      if (!field.type.nullable) {
        state.usesNotNull = true;
        state.typing.add('Optional');
        type = `Annotated[Optional[${type}], AfterValidator(_not_null)]`;
      }
      options.push('default=None');
    }
    if (attribute !== field.name) options.push(`alias=${text(field.name)}`);
    if (field.doc.length > 0) options.push(`description=${text(field.doc.join('\n'))}`);
    if (field.deprecated) options.push('deprecated=True');
    if (options.length === 0) return `    ${attribute}: ${type}\n`;
    if (options.length === 1 && options[0] === 'default=None') return `    ${attribute}: ${type} = None\n`;
    state.imports.add('Field');
    return `    ${attribute}: ${type} = Field(${options.join(', ')})\n`;
  });
  if (typeof additional === 'object') {
    members.push(`    __pydantic_extra__: dict[str, ${typeText(additional, state)}]\n`);
  }
  const config = `    model_config = ConfigDict(extra="${additional === false ? 'forbid' : 'allow'}", populate_by_name=True, regex_engine="python-re")\n`;
  return `class ${name}(BaseModel):\n${docstring(doc)}${doc.length > 0 ? '\n' : ''}${config}${members.length > 0 ? '\n' : ''}${members.join('')}`;
}

function unionText(variants: readonly TypeUse[], state: State): string {
  if (variants.length === 1) return typeText(variants[0]!, state);
  state.typing.add('Union');
  return `Union[${variants.map((v) => typeText(v, state)).join(', ')}]`;
}

function typeText(type: TypeUse, state: State): string {
  const base = baseText(type, state);
  if (!type.nullable || base === 'Any' || base === 'None') return base;
  state.typing.add('Optional');
  return `Optional[${base}]`;
}

function baseText(type: TypeUse, state: State): string {
  switch (type.kind) {
    case 'named':
      return type.name;
    case 'null':
      return 'None';
    case 'map':
      return `dict[str, ${typeText(type.values, state)}]`;
    case 'array': {
      const { minItems, maxItems } = type.constraints;
      if (type.prefix.length > 0) state.note('Tuples are lists of any values in Python.');
      state.typing.add('Any');
      const list = type.prefix.length > 0 ? 'list[Any]' : `list[${typeText(type.items, state)}]`;
      return annotate(
        list,
        [
          minItems === undefined ? '' : `min_length=${minItems}`,
          maxItems === undefined ? '' : `max_length=${maxItems}`,
        ],
        state,
      );
    }
    case 'scalar':
      return scalarText(type, state);
  }
}

function annotate(type: string, options: string[], state: State): string {
  const used = options.filter(Boolean);
  if (used.length === 0) return type;
  state.imports.add('Field');
  state.typing.add('Annotated');
  return `Annotated[${type}, Field(${used.join(', ')})]`;
}

const number = (value: number): string => String(value).replace('+', '');

function scalarText(type: Extract<TypeUse, { kind: 'scalar' }>, state: State): string {
  const c: Constraints = type.constraints;
  const strict = (name: string): string => {
    state.imports.add(name);
    return name;
  };
  switch (type.scalar) {
    case 'string':
    case 'bytes':
      if (c.format) state.note(`Strings with the format "${c.format}" are not checked.`);
      return annotate(
        strict('StrictStr'),
        [
          c.minLength === undefined ? '' : `min_length=${c.minLength}`,
          c.maxLength === undefined ? '' : `max_length=${c.maxLength}`,
          c.pattern === undefined ? '' : `pattern=${text(c.pattern)}`,
        ],
        state,
      );
    case 'boolean':
      return strict('StrictBool');
    case 'integer':
    case 'number': {
      if (is64Bit(type.native)) {
        // 64-bit integers are strings in Protobuf JSON, since many readers would round them as numbers.
        state.imports.add('PlainSerializer');
        state.typing.add('Annotated');
        return 'Annotated[int, PlainSerializer(str, when_used="json")]';
      }
      return annotate(
        strict(type.scalar === 'integer' ? 'StrictInt' : 'StrictFloat'),
        [
          c.lower ? `${c.lower.exclusive ? 'gt' : 'ge'}=${number(c.lower.value)}` : '',
          c.upper ? `${c.upper.exclusive ? 'lt' : 'le'}=${number(c.upper.value)}` : '',
          c.multipleOf === undefined ? '' : `multiple_of=${number(c.multipleOf)}`,
        ],
        state,
      );
    }
    case 'any':
      state.typing.add('Any');
      return 'Any';
    case 'never':
      state.typing.add('Never');
      return 'Never';
  }
}
