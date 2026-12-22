import {
  assertExpression,
  EventSchemaError,
  type Expression,
  evaluate,
  type JsonObject,
  type JsonValue,
  listFields,
} from '@eventschema/core';
import {
  type EvaluationContext,
  type Finding,
  GOVERNANCE_STAGES,
  type GovernanceStage,
  type PolicyType,
} from './types.js';

const invalid = (message: string): never => {
  throw new EventSchemaError('INVALID_INPUT', `Policy configuration: ${message}`);
};

function read<T extends JsonValue>(
  config: JsonObject,
  key: string,
  check: (v: JsonValue) => v is T,
  expected: string,
  fallback?: T,
): T {
  const value = config[key];
  if (value === undefined && fallback !== undefined) return fallback;
  if (value === undefined || !check(value)) return invalid(`"${key}" must be ${expected}`);
  return value;
}
const isString = (v: JsonValue): v is string => typeof v === 'string' && v !== '';
const isBoolean = (v: JsonValue): v is boolean => typeof v === 'boolean';
const isCount = (v: JsonValue): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isStrings = (v: JsonValue): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string');
const isRatio = (v: JsonValue): v is number => typeof v === 'number' && v >= 0 && v <= 1;

const REGISTRATION: GovernanceStage[] = ['schema.register', 'schema.update', 'version.submit'];
const define = <C>(type: PolicyType<C>): PolicyType<C> => type;

const STYLES: Record<string, { pattern: RegExp; example: string }> = {
  'dot.case': { pattern: /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/, example: 'order.created' },
  'dot.snake_case': { pattern: /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/, example: 'order.line_added' },
  snake_case: { pattern: /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/, example: 'order_id' },
  camelCase: { pattern: /^[a-z][a-zA-Z0-9]*$/, example: 'orderId' },
  PascalCase: { pattern: /^[A-Z][a-zA-Z0-9]*$/, example: 'OrderCreated' },
  'kebab-case': { pattern: /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, example: 'order-created' },
};

const requireOwner = define({
  id: 'require_owner',
  title: 'Owner required',
  description: 'Every event must have an owner.',
  stages: REGISTRATION,
  example: {},
  parseConfig: () => ({}),
  evaluate: (_config, { schema }) =>
    schema.owner?.trim()
      ? []
      : [
          {
            message: `${schema.name} has no owner.`,
            path: 'owner',
            remediation: 'Set "owner" to the team that answers for this event.',
          },
        ],
});

const requireDescription = define({
  id: 'require_description',
  title: 'Description required',
  description: 'Every schema must have a description of at least `minLength` characters.',
  stages: REGISTRATION,
  example: { minLength: 20 },
  parseConfig: (config) => ({ minLength: read(config, 'minLength', isCount, 'a whole number', 1) }),
  evaluate({ minLength }, { schema }) {
    const length = schema.description.trim().length;
    if (length >= minLength) return [];
    return [
      {
        message:
          length === 0
            ? `${schema.name} has no description.`
            : `The description of ${schema.name} has ${length} characters; at least ${minLength} are required.`,
        path: 'description',
        remediation: 'Describe when the event is emitted and what it means.',
      },
    ];
  },
});

const naming = define({
  id: 'naming_convention',
  title: 'Naming convention',
  description: 'Names must follow a `style` or match a `pattern`. `target` is event, namespace or field.',
  stages: ['schema.register', 'version.submit'],
  example: { target: 'event', style: 'dot.case' },
  parseConfig(config, { regExp }) {
    const target = read(config, 'target', isString, 'event, namespace or field', 'event');
    if (!['event', 'namespace', 'field'].includes(target))
      invalid('"target" must be event, namespace or field');
    if ((config.style === undefined) === (config.pattern === undefined))
      invalid('set either "style" or "pattern"');
    if (config.style !== undefined) {
      const style = STYLES[String(config.style)];
      if (!style) return invalid(`"style" must be one of ${Object.keys(STYLES).join(', ')}`);
      return {
        target,
        matcher: style.pattern,
        label: `${String(config.style)}, for example ${style.example}`,
      };
    }
    const pattern = read(config, 'pattern', isString, 'a regular expression');
    try {
      return { target, matcher: regExp(pattern), label: `the pattern ${pattern}` };
    } catch (error) {
      return invalid(`"pattern" is not a valid regular expression: ${(error as Error).message}`);
    }
  },
  evaluate({ target, matcher, label }, { schema, model }) {
    if (target !== 'field') {
      const name = target === 'event' ? schema.name : schema.namespace;
      if (matcher.test(name)) return [];
      return [
        {
          message: `The ${target} name "${name}" does not follow ${label}.`,
          path: target === 'event' ? 'name' : 'namespace',
          remediation: `Rename it to follow ${label}.`,
        },
      ];
    }
    const offending = model ? listFields(model).filter(({ field }) => !matcher.test(field.name)) : [];
    return offending.map(({ path, field }) => ({
      message: `The field name "${field.name}" does not follow ${label}.`,
      path,
      remediation:
        'Rename the field before the version is published. Renaming it later is a breaking change.',
    }));
  },
});

const requiredMetadata = define({
  id: 'required_metadata',
  title: 'Schema metadata required',
  description: 'The schema record must have all metadata keys in `keys`.',
  stages: REGISTRATION,
  example: { keys: ['cost_center'] },
  parseConfig: (config) => ({ keys: read(config, 'keys', isStrings, 'a list of metadata keys') }),
  evaluate: ({ keys }, { schema }) =>
    keys
      .filter(
        (key) =>
          schema.metadata[key] === undefined || schema.metadata[key] === null || schema.metadata[key] === '',
      )
      .map((key) => ({
        message: `The metadata key "${key}" is missing.`,
        path: `metadata.${key}`,
        remediation: `Add "${key}" to the metadata of the schema.`,
      })),
});

const requiredFields = define({
  id: 'required_fields',
  title: 'Payload fields required',
  description:
    'The payload must declare every field in `fields` as required, for example an event id or a timestamp.',
  stages: ['version.submit'],
  example: { fields: ['event_id'] },
  parseConfig: (config) => ({ fields: read(config, 'fields', isStrings, 'a list of field paths') }),
  evaluate({ fields }, { model }) {
    if (!model) return [];
    const known = new Map(listFields(model).map((entry) => [entry.path, entry]));
    return fields.flatMap((path): Finding[] => {
      const entry = known.get(path);
      if (!entry)
        return [
          {
            message: `The payload does not declare "${path}".`,
            path,
            remediation: `Add the field "${path}".`,
          },
        ];
      // Protobuf 3 has no required fields, so presence of the declaration is all that can be asked for.
      if (entry.field.required || model.dialect === 'protobuf') return [];
      return [{ message: `The field "${path}" is optional.`, path, remediation: `Make "${path}" required.` }];
    });
  },
});

const breakingChanges = define({
  id: 'breaking_changes',
  title: 'Breaking changes',
  description:
    'Versions that do not satisfy the compatibility policy of the schema need attention. Usually enforced with `require_approval`.',
  stages: ['version.submit'],
  example: {},
  parseConfig: () => ({}),
  evaluate(_config, { compatibility }) {
    if (!compatibility || compatibility.compatible) return [];
    const seen = new Set<string>();
    return compatibility.violations
      .filter((v) => !seen.has(v.changeId) && seen.add(v.changeId))
      .map((v) => ({
        message: `${v.verdict === 'unknown' ? 'Unproven' : 'Breaking'} change against version ${v.against} at ${v.path || 'the root'}: ${v.reason}`,
        path: v.path,
        remediation:
          compatibility.changes.find((c) => c.id === v.changeId)?.recommendation ??
          'Review the compatibility report.',
      }));
  },
});

const deprecationPlan = define({
  id: 'deprecation_plan',
  title: 'Deprecation plan',
  description:
    'A deprecated version needs a migration plan and, optionally, a replacement version and a minimum notice period in days.',
  stages: ['version.deprecate'],
  example: { requireReplacement: true, minNoticeDays: 30 },
  parseConfig: (config) => ({
    requireReplacement: read(config, 'requireReplacement', isBoolean, 'true or false', false),
    minNoticeDays: read(config, 'minNoticeDays', isCount, 'a whole number', 0),
  }),
  evaluate({ requireReplacement, minNoticeDays }, { deprecation }, { now }) {
    if (!deprecation) return [];
    const findings: Finding[] = [];
    if (!deprecation.migrationPlan?.trim()) {
      findings.push({
        message: 'The deprecation has no migration plan.',
        path: 'migrationPlan',
        remediation: 'Explain how consumers move to the replacement.',
      });
    }
    if (requireReplacement && deprecation.replacementVersion === null) {
      findings.push({
        message: 'The deprecation names no replacement version.',
        path: 'replacementVersion',
        remediation: 'Name the version consumers should use.',
      });
    }
    if (minNoticeDays > 0) {
      const notice = deprecation.sunsetAt
        ? (Date.parse(deprecation.sunsetAt) - now.getTime()) / 86_400_000
        : null;
      if (notice === null || notice < minNoticeDays) {
        findings.push({
          message:
            notice === null
              ? 'The deprecation has no sunset date.'
              : `The sunset date gives ${Math.max(0, Math.floor(notice))} days of notice; ${minNoticeDays} are required.`,
          path: 'sunsetAt',
          remediation: `Choose a sunset date at least ${minNoticeDays} days ahead.`,
        });
      }
    }
    return findings;
  },
});

const prohibitedVersions = define({
  id: 'prohibited_versions',
  title: 'Prohibited versions',
  description:
    'Services in environments of the given kinds must not use versions in the given states or listed under `versions`.',
  stages: ['dependency.declare'],
  example: { environmentKinds: ['production'], states: ['deprecated'] },
  parseConfig(config) {
    const versions = config.versions ?? {};
    const valid =
      typeof versions === 'object' &&
      versions !== null &&
      !Array.isArray(versions) &&
      Object.values(versions).every((v) => Array.isArray(v) && v.every((n) => typeof n === 'number'));
    if (!valid) invalid('"versions" must map event names to lists of version numbers');
    return {
      environmentKinds: read(config, 'environmentKinds', isStrings, 'a list of environment kinds', [
        'production',
      ]),
      states: read(config, 'states', isStrings, 'a list of version states', ['deprecated']),
      versions: versions as Record<string, number[]>,
    };
  },
  evaluate({ environmentKinds, states, versions }, { schema, dependency }) {
    if (!dependency || dependency.version === null || !environmentKinds.includes(dependency.environmentKind))
      return [];
    const listed = versions[schema.name]?.includes(dependency.version) ?? false;
    const state = dependency.versionState;
    if (!listed && !(state && states.includes(state))) return [];
    return [
      {
        message: `${dependency.service} may not use ${schema.name} version ${dependency.version} in ${dependency.environment}: the version is ${listed ? 'prohibited' : state}.`,
        path: 'version',
        remediation: 'Move the service to a published version.',
      },
    ];
  },
});

const fieldDocumentation = define({
  id: 'field_documentation',
  title: 'Field documentation',
  description: 'At least the share `minCoverage` of all fields must have a description.',
  stages: ['version.submit'],
  example: { minCoverage: 0.8 },
  parseConfig: (config) => ({ minCoverage: read(config, 'minCoverage', isRatio, 'a number from 0 to 1', 1) }),
  evaluate({ minCoverage }, { model }) {
    const fields = model ? listFields(model) : [];
    const missing = fields.filter(({ field, node }) => !field.description && !node.description);
    const coverage = fields.length === 0 ? 1 : 1 - missing.length / fields.length;
    if (coverage >= minCoverage) return [];
    const names = missing
      .slice(0, 5)
      .map((f) => f.path)
      .join(', ');
    return [
      {
        message: `${Math.floor(coverage * 100)}% of fields are described; ${Math.ceil(minCoverage * 100)}% are required. Missing: ${names}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}.`,
        remediation: 'Describe the listed fields in the schema.',
      },
    ];
  },
});

const allowedFormats = define({
  id: 'allowed_formats',
  title: 'Allowed formats',
  description: 'Schemas must use one of the formats in `formats`.',
  stages: ['schema.register'],
  example: { formats: ['json-schema', 'avro'] },
  parseConfig: (config) => ({ formats: read(config, 'formats', isStrings, 'a list of formats') }),
  evaluate: ({ formats }, { schema }) =>
    formats.includes(schema.format)
      ? []
      : [
          {
            message: `The format ${schema.format} is not allowed.`,
            path: 'format',
            remediation: `Use one of: ${formats.join(', ')}.`,
          },
        ],
});

const custom = define({
  id: 'custom',
  title: 'Custom rule',
  description:
    'An expression over the subject (`schema`, `version`, `fields`, `compatibility`, `deprecation`, `dependency`) that must hold.',
  stages: GOVERNANCE_STAGES,
  example: {
    message: 'Core events must use FULL_TRANSITIVE compatibility.',
    expression: {
      any: [
        { not: { path: 'schema.tags', op: 'contains', value: 'core' } },
        { path: 'schema.compatibilityPolicy', op: 'eq', value: 'FULL_TRANSITIVE' },
      ],
    },
  },
  parseConfig(
    config,
    { regExp },
  ): { expression: Expression; message: string; remediation: string; path?: string; stages: string[] } {
    assertExpression(config.expression, regExp, 'Policy configuration: expression');
    const stages = read(config, 'stages', isStrings, 'a list of stages', [...REGISTRATION] as string[]);
    const unknownStage = stages.find((s) => !GOVERNANCE_STAGES.includes(s as GovernanceStage));
    if (unknownStage) invalid(`unknown stage "${unknownStage}"; use ${GOVERNANCE_STAGES.join(', ')}`);
    return {
      expression: config.expression,
      message: read(config, 'message', isString, 'the text shown when the rule is violated'),
      remediation: read(
        config,
        'remediation',
        isString,
        'a text',
        'Change the schema so that the rule holds.',
      ),
      ...(typeof config.path === 'string' ? { path: config.path } : {}),
      stages,
    };
  },
  evaluate({ expression, message, remediation, path, stages }, subject, { regExp }) {
    if (!stages.includes(subject.stage)) return [];
    const { model, ...rest } = subject;
    const fields = model
      ? listFields(model).map(({ path: p, field, node }) => ({
          path: p,
          name: field.name,
          type: node.kind,
          nativeType: node.native ?? node.kind,
          required: field.required,
          nullable: node.nullable ?? false,
          description: field.description ?? '',
          deprecated: field.deprecated ?? false,
        }))
      : [];
    return evaluate(expression, { ...rest, fields }, regExp)
      ? []
      : [{ message, remediation, ...(path ? { path } : {}) }];
  },
});

export const BUILT_IN_POLICIES: ReadonlyArray<PolicyType<never>> = [
  requireOwner,
  requireDescription,
  naming,
  requiredMetadata,
  requiredFields,
  breakingChanges,
  deprecationPlan,
  prohibitedVersions,
  fieldDocumentation,
  allowedFormats,
  custom,
] as unknown as ReadonlyArray<PolicyType<never>>;

export type { EvaluationContext };
