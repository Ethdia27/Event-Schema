import { isAvroBytes } from './go.js';
import { camelCase, constantCase, Scope } from './names.js';
import type { Declaration, EnumDeclaration, ObjectDeclaration, TypeUse } from './plan.js';
import type { CodegenTarget, TargetContext } from './types.js';
import { is64Bit } from './typescript.js';

const RESERVED = new Set(
  (
    'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float ' +
    'for goto if implements import instanceof int interface long native new package private protected public return short static ' +
    'strictfp super switch synchronized this throw throws transient try void volatile while true false null _ var yield record sealed permits ' +
    // Methods of Object, which record components must not be named after.
    'clone finalize getClass hashCode notify notifyAll toString wait'
  ).split(' '),
);
const quote = (value: string): string => JSON.stringify(value.toWellFormed());

interface State {
  imports: Set<string>;
  note: TargetContext['note'];
}

/** Records for Jackson 2.15 or later, nested in the record of the event. */
export const java: CodegenTarget = {
  id: 'java',
  label: 'Java records (Jackson)',
  generate({ plan, header, options, note }: TargetContext) {
    const state: State = { imports: new Set(), note };
    const [root, ...others] = plan.declarations;
    const nested = others.map((d) => indent(declarationText(d, state, []))).join('\n');
    const body = declarationText(root!, state, nested ? [nested] : []);
    const imports = [...state.imports].sort().map((name) => `import ${name};`);
    const content = [
      ...header.map((line) => `// ${line}`.trimEnd()),
      `package ${options.package ?? 'events'};`,
      '',
      ...imports,
      ...(imports.length > 0 ? [''] : []),
      body,
    ].join('\n');
    return [{ path: `${plan.root}.java`, content }];
  },
};

const indent = (text: string): string =>
  text
    .split('\n')
    .map((line) => (line ? `  ${line}` : line))
    .join('\n');

function javadoc(lines: readonly string[], pad = ''): string {
  if (lines.length === 0) return '';
  // Java reads unicode escapes even inside comments, so backslashes before "u" are doubled.
  const safe = lines.map((line) =>
    line
      .replaceAll('*/', '*&#47;')
      .replace(/\\+u/g, (m) => (m.length % 2 === 0 ? `\\${m}` : m))
      .replaceAll('@', '&#64;'),
  );
  if (safe.length === 1) return `${pad}/** ${safe[0]} */\n`;
  return `${pad}/**\n${safe.map((line) => `${pad} * ${line}`.trimEnd()).join('\n')}\n${pad} */\n`;
}

function jackson(state: State, name: string): void {
  state.imports.add(`com.fasterxml.jackson.${name}`);
}

function declarationText(declaration: Declaration, state: State, members: string[]): string {
  const doc = javadoc(declaration.doc) + (declaration.deprecated ? '@Deprecated\n' : '');
  switch (declaration.kind) {
    case 'object':
      return doc + recordText(declaration, state, members);
    case 'enum':
      return doc + enumText(declaration, state, members);
    case 'union':
      return doc + unionText(declaration.name, declaration.variants, state, members);
    case 'alias':
      return doc + wrapperText(declaration.name, typeText(declaration.type, state), state, members);
  }
}

const block = (members: string[]): string => (members.length > 0 ? ` {\n${members.join('\n')}}\n` : ' {}\n');

function recordText(
  { name, fields, additional }: ObjectDeclaration,
  state: State,
  members: string[],
): string {
  if (typeof additional === 'object')
    state.note(`Java: further properties of ${name} are ignored when decoding.`);
  if (fields.length > 254) state.note(`Java: ${name} has more fields than a record can have.`);
  let annotation = '';
  if (additional !== false) {
    jackson(state, 'annotation.JsonIgnoreProperties');
    annotation = '@JsonIgnoreProperties(ignoreUnknown = true)\n';
  }
  const scope = new Scope();
  const components = fields.map((field) => {
    jackson(state, 'annotation.JsonProperty');
    const parts = [
      `@JsonProperty(${field.required ? `value = ${quote(field.name)}, required = true` : quote(field.name)})`,
    ];
    if (!field.required) {
      jackson(state, 'annotation.JsonInclude');
      parts.push('@JsonInclude(JsonInclude.Include.NON_NULL)');
    }
    const content =
      field.type.kind === 'array'
        ? field.type.items
        : field.type.kind === 'map'
          ? field.type.values
          : field.type;
    if (content.kind === 'scalar' && is64Bit(content.native)) {
      // 64-bit integers are strings in Protobuf JSON, since many readers would round them as numbers.
      jackson(state, 'databind.annotation.JsonSerialize');
      jackson(state, 'databind.ser.std.ToStringSerializer');
      parts.push(
        `@JsonSerialize(${content === field.type ? 'using' : 'contentUsing'} = ToStringSerializer.class)`,
      );
    }
    if (field.deprecated) parts.push('@Deprecated');
    parts.push(typeText(field.type, state), scope.claim(camelCase(field.name), RESERVED));
    return `${javadoc(field.doc, '    ')}    ${parts.join(' ')}`;
  });
  return `${annotation}public record ${name}(${components.length > 0 ? `\n${components.join(',\n')}\n` : ''})${block(members)}`;
}

function enumText(declaration: EnumDeclaration, state: State, members: string[]): string {
  const { name, values, open } = declaration;
  const strings = values.every((v) => typeof v.value === 'string');
  const integers = values.every((v) => Number.isSafeInteger(v.value));
  if (values.length === 0 || (!strings && !integers) || open) {
    // Java enums reject unknown values and hold one type, so these keep the plain value.
    if (open)
      state.note(
        `Java: ${name} is wrapped as plain JSON, because readers must accept values that are not listed.`,
      );
    jackson(state, 'databind.JsonNode');
    const list = values.map((v) => JSON.stringify(v.value)).join(', ');
    return javadoc([`One of: ${list || 'none'}.`]) + wrapperText(name, 'JsonNode', state, members);
  }
  jackson(state, 'annotation.JsonCreator');
  jackson(state, 'annotation.JsonValue');
  const type = strings ? 'String' : 'long';
  const scope = new Scope();
  const constants = values.map(
    (v) =>
      `${javadoc(v.doc, '  ')}  ${scope.claim(constantCase(String(v.value).replace(/^-/, 'minus ')))}(${typeof v.value === 'string' ? quote(v.value) : `${v.value}L`})`,
  );
  return `public enum ${name} {
${constants.join(',\n')};

  private final ${type} value;

  ${name}(${type} value) {
    this.value = value;
  }

  @JsonValue
  public ${type} value() {
    return value;
  }

  @JsonCreator
  public static ${name} of(${type} value) {
    for (${name} candidate : values()) {
      if (${strings ? 'candidate.value.equals(value)' : 'candidate.value == value'}) {
        return candidate;
      }
    }
    throw new IllegalArgumentException("Unknown ${name}: " + value);
  }
${members.length > 0 ? `\n${members.join('\n')}` : ''}}
`;
}

/** A record around a single JSON value that is not an object. */
function wrapperText(name: string, type: string, state: State, members: string[]): string {
  jackson(state, 'annotation.JsonCreator');
  jackson(state, 'annotation.JsonValue');
  const creator = `  @JsonCreator(mode = JsonCreator.Mode.DELEGATING)\n  public ${name} {}\n`;
  return `public record ${name}(@JsonValue ${type} value)${block([creator, ...members])}`;
}

function unionText(name: string, variants: readonly TypeUse[], state: State, members: string[]): string {
  for (const type of ['databind.JsonNode', 'databind.ObjectMapper', 'core.JsonProcessingException'])
    jackson(state, type);
  const seen = new Set<string>();
  const accessors = variants.flatMap((variant) => {
    const type = typeText(variant, state);
    if (seen.has(type)) return [];
    seen.add(type);
    const label = type
      .replace(/[^A-Za-z0-9]+/g, ' ')
      .trim()
      .split(' ')
      .join('Of')
      .replace(/^byte$/, 'Bytes');
    const target = /[<[]/.test(type)
      ? `mapper.getTypeFactory().constructType(new TypeReference<${type}>() {})`
      : `${type}.class`;
    if (target.startsWith('mapper')) jackson(state, 'core.type.TypeReference');
    const read = target.startsWith('mapper')
      ? `mapper.readerFor(new TypeReference<${type}>() {}).readValue(value)`
      : `mapper.treeToValue(value, ${target})`;
    if (target.startsWith('mapper')) state.imports.add('java.io.IOException');
    return [
      `  /** Reads the value as ${type.replaceAll('<', '&lt;')}. Does not check that it is meant to be one. */\n` +
        `  public ${type} as${label}(ObjectMapper mapper) throws ${target.startsWith('mapper') ? 'IOException' : 'JsonProcessingException'} {\n    return ${read};\n  }\n`,
    ];
  });
  if (accessors.every((a) => a.includes('IOException')))
    state.imports.delete('com.fasterxml.jackson.core.JsonProcessingException');
  const from = `  /** Wraps one of the variants. */\n  public static ${name} of(Object value, ObjectMapper mapper) {\n    return new ${name}(mapper.valueToTree(value));\n  }\n`;
  return wrapperText(name, 'JsonNode', state, [from, ...accessors, ...members]);
}

function typeText(type: TypeUse, state: State): string {
  switch (type.kind) {
    case 'named':
      return type.name;
    case 'null':
      jackson(state, 'databind.JsonNode');
      return 'JsonNode';
    case 'map':
      state.imports.add('java.util.Map');
      return `Map<String, ${typeText(type.values, state)}>`;
    case 'array':
      state.imports.add('java.util.List');
      if (type.prefix.length > 0) {
        state.note('Java: tuples are lists of JSON values.');
        jackson(state, 'databind.JsonNode');
        return 'List<JsonNode>';
      }
      return `List<${typeText(type.items, state)}>`;
    case 'scalar':
      switch (type.scalar) {
        case 'string':
          return 'String';
        case 'boolean':
          return 'Boolean';
        case 'number':
          return type.native === 'float' ? 'Float' : 'Double';
        case 'integer':
          if (type.native === 'uint64' || type.native === 'fixed64') {
            state.imports.add('java.math.BigInteger');
            return 'BigInteger';
          }
          return ['int', 'int32', 'sint32', 'sfixed32'].includes(type.native ?? '') ? 'Integer' : 'Long';
        case 'bytes':
          return isAvroBytes(type.native) ? 'String' : 'byte[]';
        default:
          jackson(state, 'databind.JsonNode');
          return 'JsonNode';
      }
  }
}
