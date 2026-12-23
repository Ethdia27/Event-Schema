import { goName, Scope, snakeCase } from './names.js';
import type { Declaration, EnumDeclaration, ObjectDeclaration, TypePlan, TypeUse } from './plan.js';
import type { CodegenTarget, TargetContext } from './types.js';
import { is64Bit } from './typescript.js';

interface State {
  plan: TypePlan;
  /** Every identifier at package level. */
  scope: Scope;
  imports: Set<string>;
  /** Names of the types for 64-bit integers of Protobuf, by signedness. */
  wide: { signed?: string; unsigned?: string };
  note: TargetContext['note'];
}

const isAny = (type: TypeUse): boolean => type.kind === 'scalar' && type.scalar === 'any';
const quote = (value: string): string => JSON.stringify(value.toWellFormed());

/** Structs for `encoding/json`. */
export const go: CodegenTarget = {
  id: 'go',
  label: 'Go structs',
  generate({ plan, header, options, note }: TargetContext) {
    const state: State = {
      plan,
      scope: new Scope(plan.declarations.map((d) => d.name)),
      imports: new Set(),
      wide: {},
      note,
    };
    const bodies = plan.declarations.map((d) => declarationText(d, state));
    if (state.wide.signed) bodies.push(wideInteger(state.wide.signed, 'int64', state));
    if (state.wide.unsigned) bodies.push(wideInteger(state.wide.unsigned, 'uint64', state));
    const names = [...state.imports].sort().map((name) => JSON.stringify(name));
    const imports =
      names.length === 0
        ? []
        : names.length === 1
          ? [`import ${names[0]}`, '']
          : ['import (', ...names.map((n) => `\t${n}`), ')', ''];
    const content = [
      ...header.map((line) => `// ${line}`.trimEnd()),
      '',
      `package ${options.package ?? 'events'}`,
      '',
      ...imports,
      bodies.join('\n'),
    ].join('\n');
    return [{ path: `${snakeCase(plan.root)}.go`, content }];
  },
};

const comment = (lines: readonly string[], indent = ''): string =>
  lines.map((line) => `${`${indent}// ${line}`.trimEnd()}\n`).join('');

function docFor(declaration: Declaration, fallback?: string): string {
  const lines =
    declaration.doc.length > 0
      ? [`${declaration.name}: ${declaration.doc[0]}`, ...declaration.doc.slice(1)]
      : fallback
        ? [fallback]
        : [];
  return comment([
    ...lines,
    ...(declaration.deprecated ? ['', 'Deprecated: marked as deprecated in the schema.'] : []),
  ]);
}

function declarationText(declaration: Declaration, state: State): string {
  switch (declaration.kind) {
    case 'object':
      return structText(declaration, state);
    case 'enum':
      return enumText(declaration, state);
    case 'union':
      return unionText(declaration.name, declaration.variants, docFor(declaration), state);
    case 'alias':
      return `${docFor(declaration)}type ${declaration.name} ${typeText(declaration.type, state)}\n`;
  }
}

/** 64-bit integers are strings in Protobuf JSON, since many readers would round them as numbers. */
function wideInteger(name: string, type: 'int64' | 'uint64', state: State): string {
  state.imports.add('strconv').add('strings');
  const suffix = type === 'int64' ? 'Int' : 'Uint';
  return `// ${name} is written as a JSON string, and read from strings and numbers.
type ${name} ${type}

// MarshalJSON implements json.Marshaler.
func (n ${name}) MarshalJSON() ([]byte, error) {
	return strconv.AppendQuote(nil, strconv.Format${suffix}(${type}(n), 10)), nil
}

// UnmarshalJSON implements json.Unmarshaler.
func (n *${name}) UnmarshalJSON(data []byte) error {
	if string(data) == "null" {
		return nil
	}
	v, err := strconv.Parse${suffix}(strings.Trim(string(data), "\\""), 10, 64)
	*n = ${name}(v)
	return err
}
`;
}

function structText(declaration: ObjectDeclaration, state: State): string {
  const { name, fields, additional } = declaration;
  if (typeof additional === 'object')
    state.note(`Go: further properties of ${name} are ignored when decoding.`);
  if (fields.length === 0) return `${docFor(declaration)}type ${name} struct{}\n`;
  const scope = new Scope();
  const rows = fields.flatMap((field) => {
    if (!/^[\p{L}\p{N}!#$%&()*+\-./:;<=>?@[\]^_{|}~ ]+$/u.test(field.name)) {
      state.note(
        `Go: encoding/json cannot express the property name ${JSON.stringify(field.name)}, so the field is left out.`,
      );
      return [];
    }
    const list = field.type.kind === 'array' || field.type.kind === 'map';
    if (list && field.required && !field.type.nullable)
      state.note('Go: set required lists and maps to a non-nil value, since nil is encoded as null.');
    if (!field.required && field.type.nullable && !isAny(field.type))
      state.note('Go: an optional field that is null is left out when encoding.');
    let type = typeText(field.type, state);
    const isPointer = type.startsWith('*');
    if (!field.required && !isPointer && !list && type !== 'any') type = `*${type}`;
    else if (!isPointer && !list && field.type.kind === 'named' && embeds(state.plan, field.type.name, name))
      type = `*${type}`;
    const tag = `${field.name === '-' ? '-,' : field.name}${field.required ? '' : list ? ',omitzero' : ',omitempty'}`;
    return [
      {
        doc: [
          ...field.doc,
          ...(field.deprecated ? ['', 'Deprecated: marked as deprecated in the schema.'] : []),
        ],
        name: scope.claim(goName(field.name)),
        type,
        tag: `\`json:"${tag}"\``,
      },
    ];
  });
  return `${docFor(declaration)}type ${name} struct {\n${align(rows)}}\n`;
}

/** Lines up names and types the way gofmt does: in runs that no comment interrupts. */
function align(rows: Array<{ doc: string[]; name: string; type: string; tag: string }>): string {
  let out = '';
  for (let start = 0; start < rows.length; ) {
    let end = start + 1;
    while (end < rows.length && rows[end]!.doc.length === 0) end++;
    const run = rows.slice(start, end);
    const nameWidth = Math.max(...run.map((r) => r.name.length));
    const typeWidth = Math.max(...run.map((r) => r.type.length));
    for (const row of run)
      out += `${comment(row.doc, '\t')}\t${row.name.padEnd(nameWidth)} ${row.type.padEnd(typeWidth)} ${row.tag}\n`;
    start = end;
  }
  return out;
}

/** True when a struct would contain itself by value, which Go does not allow. */
function embeds(plan: TypePlan, from: string, to: string): boolean {
  const byName = new Map(plan.declarations.map((d) => [d.name, d]));
  const seen = new Set<string>();
  const visit = (name: string): boolean => {
    if (name === to) return true;
    if (seen.has(name)) return false;
    seen.add(name);
    const declaration = byName.get(name);
    const direct =
      declaration?.kind === 'object'
        ? declaration.fields.filter((f) => f.required && !f.type.nullable).map((f) => f.type)
        : declaration?.kind === 'alias'
          ? [declaration.type]
          : [];
    return direct.some((type) => type.kind === 'named' && !type.nullable && visit(type.name));
  };
  return visit(from);
}

function enumText(declaration: EnumDeclaration, state: State): string {
  const { name, values } = declaration;
  const strings = values.every((v) => typeof v.value === 'string');
  const integers = values.every((v) => Number.isSafeInteger(v.value));
  if (values.length === 0 || (!strings && !integers)) return `${docFor(declaration)}type ${name} = any\n`;
  const constants = values.map((v) => ({
    name: state.scope.claim(`${name}${goName(String(v.value).replace(/^-/, 'minus '))}`),
    value: typeof v.value === 'string' ? quote(v.value) : String(v.value),
    doc: v.doc,
  }));
  let body = '';
  for (let start = 0; start < constants.length; ) {
    let end = start + 1;
    while (end < constants.length && constants[end]!.doc.length === 0) end++;
    const run = constants.slice(start, end);
    const width = Math.max(...run.map((c) => c.name.length));
    for (const c of run) body += `${comment(c.doc, '\t')}\t${c.name.padEnd(width)} ${name} = ${c.value}\n`;
    start = end;
  }
  return `${docFor(declaration)}type ${name} ${strings ? 'string' : 'int64'}\n\nconst (\n${body})\n`;
}

function unionText(name: string, variants: readonly TypeUse[], doc: string, state: State): string {
  state.imports.add('encoding/json');
  const seen = new Set<string>();
  const cases = variants.flatMap((variant) => {
    const type = typeText({ ...variant, nullable: false } as TypeUse, state);
    if (seen.has(type)) return [];
    seen.add(type);
    return [
      {
        type,
        label: goName(
          type
            .replace(/^\[\]/, 'list of ')
            .replace(/^map\[string\]/, 'map of ')
            .replace('json.', ''),
        ),
      },
    ];
  });
  const methods = cases.map(
    ({ type, label }) => `
// As${label} decodes the value as ${type}. It does not check that the value is meant to be one.
func (u ${name}) As${label}() (${type}, error) {
	var v ${type}
	err := json.Unmarshal(u.value, &v)
	return v, err
}

// ${name}From${label} wraps a value.
func ${name}From${label}(v ${type}) (${name}, error) {
	data, err := json.Marshal(v)
	return ${name}{value: data}, err
}
`,
  );
  return `${doc}${doc ? '//\n' : ''}// ${name} holds one of: ${cases.map((c) => c.type).join(', ')}.
type ${name} struct {
	value json.RawMessage
}

// MarshalJSON implements json.Marshaler.
func (u ${name}) MarshalJSON() ([]byte, error) {
	if u.value == nil {
		return []byte("null"), nil
	}
	return u.value, nil
}

// UnmarshalJSON implements json.Unmarshaler.
func (u *${name}) UnmarshalJSON(data []byte) error {
	u.value = append(json.RawMessage(nil), data...)
	return nil
}
${methods.join('')}`;
}

function typeText(type: TypeUse, state: State): string {
  const base = baseText(type, state);
  return type.nullable && base !== 'any' && type.kind !== 'array' && type.kind !== 'map' ? `*${base}` : base;
}

function baseText(type: TypeUse, state: State): string {
  switch (type.kind) {
    case 'named':
      return type.name;
    case 'null':
      return 'any';
    case 'map':
      return `map[string]${typeText(type.values, state)}`;
    case 'array':
      if (type.prefix.length > 0) state.note('Go: tuples are slices of any values.');
      return type.prefix.length > 0 ? '[]any' : `[]${typeText(type.items, state)}`;
    case 'scalar':
      switch (type.scalar) {
        case 'string':
          return 'string';
        case 'boolean':
          return 'bool';
        case 'number':
          return type.native === 'float' ? 'float32' : 'float64';
        case 'integer':
          if (is64Bit(type.native)) {
            const kind = /^u|^fixed/.test(type.native ?? '') ? 'unsigned' : 'signed';
            state.wide[kind] ??= state.scope.claim(
              `${state.plan.root}${kind === 'signed' ? 'Int64' : 'Uint64'}`,
            );
            return state.wide[kind];
          }
          if (type.native === 'uint32' || type.native === 'fixed32') return 'uint32';
          return ['int', 'int32', 'sint32', 'sfixed32'].includes(type.native ?? '') ? 'int32' : 'int64';
        case 'bytes':
          return isAvroBytes(type.native) ? 'string' : '[]byte';
        default:
          return 'any';
      }
  }
}

/** Avro JSON writes bytes as text with one character per byte, Protobuf as base64. */
export const isAvroBytes = (native: string | undefined): boolean =>
  native === 'fixed' || native === 'avro-bytes';
