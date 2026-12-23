import { CompatibilityEngine } from '@eventschema/compatibility';
import { GovernanceEngine, type GovernanceSubject, type PolicyDefinition } from '@eventschema/governance';
import { createFormatRegistry } from '@eventschema/schema-engine';
import { describe, expect, it } from 'vitest';

const engine = new GovernanceEngine({ now: () => new Date('2026-01-01T00:00:00Z') });
const formats = createFormatRegistry();
const model = (properties: Record<string, unknown>, required: string[] = []) =>
  formats.parse('json-schema', JSON.stringify({ type: 'object', properties, required })).schema;
const policy = (type: string, config = {}, extra: Partial<PolicyDefinition> = {}): PolicyDefinition => ({
  id: `pol_${type}`,
  name: type,
  description: '',
  type,
  config,
  enforcement: 'block',
  namespaces: [],
  ...extra,
});
const subject = (extra: Partial<GovernanceSubject> = {}): GovernanceSubject => ({
  stage: 'version.submit',
  schema: {
    namespace: 'commerce',
    name: 'order.created',
    format: 'json-schema',
    description: 'An order was placed.',
    owner: 'team-orders',
    tags: ['pii'],
    metadata: { domain: 'sales' },
    compatibilityPolicy: 'BACKWARD',
  },
  ...extra,
});
const bare = subject({
  schema: { ...subject().schema, name: 'OrderCreated', description: '', owner: null, metadata: {} },
});
const messages = (p: PolicyDefinition, s: GovernanceSubject) =>
  engine.evaluate([p], s).violations.map((v) => v.message);

describe('built-in policies', () => {
  it.each([
    ['require_owner', {}, /no owner/],
    ['require_description', { minLength: 10 }, /no description/],
    ['naming_convention', { style: 'dot.case' }, /does not follow dot\.case/],
    ['naming_convention', { pattern: '^order' }, /does not follow the pattern/],
    ['required_metadata', { keys: ['domain'] }, /"domain" is missing/],
    ['allowed_formats', { formats: ['avro'] }, /not allowed/],
  ])('%s %j', (type, config, message) => {
    const at = type === 'allowed_formats' ? { ...bare, stage: 'schema.register' as const } : bare;
    expect(messages(policy(type, config), at)).toEqual([expect.stringMatching(message)]);
    if (type !== 'allowed_formats') expect(messages(policy(type, config), subject())).toEqual([]);
  });

  it('checks field names and documentation', () => {
    const s = subject({
      model: model({
        orderId: { type: 'string', description: 'Id' },
        Bad_Name: { type: 'object', properties: { x: {} } },
      }),
    });
    expect(
      engine
        .evaluate([policy('naming_convention', { target: 'field', style: 'camelCase' })], s)
        .violations.map((v) => v.path),
    ).toEqual(['Bad_Name']);
    expect(messages(policy('field_documentation', { minCoverage: 0.5 }), s)).toEqual([
      expect.stringContaining('33% of fields'),
    ]);
    expect(messages(policy('required_fields', { fields: ['orderId', 'at'] }), s)).toEqual([
      expect.stringContaining('optional'),
      expect.stringContaining('does not declare "at"'),
    ]);
  });

  it('sends breaking changes to approval', () => {
    const [before, after] = [model({ a: { type: 'string' } }), model({ a: { type: 'integer' } })];
    const compatibility = new CompatibilityEngine().check({
      policy: 'FULL',
      candidate: after,
      history: [{ version: 1, schema: before }],
    });
    const result = engine.evaluate(
      [policy('breaking_changes', {}, { enforcement: 'require_approval' })],
      subject({ compatibility }),
    );
    expect(result).toMatchObject({ allowed: true, requiresApproval: true });
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]!.remediation).toContain('Add a new field');
  });

  it('requires a deprecation plan with enough notice', () => {
    const deprecation = {
      message: '',
      migrationPlan: null,
      replacementVersion: null,
      sunsetAt: '2026-01-10T00:00:00Z',
    };
    const strict = policy('deprecation_plan', { requireReplacement: true, minNoticeDays: 30 });
    expect(messages(strict, subject({ stage: 'version.deprecate', deprecation }))).toEqual([
      expect.stringContaining('no migration plan'),
      expect.stringContaining('no replacement'),
      expect.stringContaining('9 days of notice'),
    ]);
    const good = {
      message: '',
      migrationPlan: 'Use v2',
      replacementVersion: 2,
      sunsetAt: '2026-06-01T00:00:00Z',
    };
    expect(messages(strict, subject({ stage: 'version.deprecate', deprecation: good }))).toEqual([]);
  });

  it('keeps production away from prohibited versions', () => {
    const dependency = {
      service: 'billing',
      role: 'consumer',
      environment: 'live',
      environmentKind: 'production',
      version: 1,
      versionState: 'deprecated',
    } as const;
    const p = policy('prohibited_versions', { versions: { 'order.created': [3] } });
    const at = (extra: Partial<NonNullable<GovernanceSubject['dependency']>>) =>
      messages(p, subject({ stage: 'dependency.declare', dependency: { ...dependency, ...extra } }));
    expect(at({})).toEqual([expect.stringContaining('may not use order.created version 1')]);
    expect(at({ version: 3, versionState: 'published' })).toEqual([expect.stringContaining('prohibited')]);
    expect(at({ environmentKind: 'staging' })).toEqual([]);
    expect(at({ version: 2, versionState: 'published' })).toEqual([]);
  });
});

it('offers a working example for every policy type', () => {
  for (const { id, example } of engine.listPolicyTypes())
    expect(() => engine.assertValid({ type: id, config: example }), id).not.toThrow();
});

describe('custom policies', () => {
  it('evaluate expressions over the schema and its fields', () => {
    const p = policy('custom', {
      message: 'Events tagged pii must not contain an email address.',
      expression: {
        if: { path: 'schema.tags', op: 'contains', value: 'pii' },
        then: { each: 'fields', satisfies: { path: 'name', op: 'neq', value: 'email' } },
      },
    });
    expect(messages(p, subject({ model: model({ id: {}, email: {} }) }))).toEqual([
      'Events tagged pii must not contain an email address.',
    ]);
    expect(messages(p, subject({ model: model({ id: {} }) }))).toEqual([]);
  });

  it('can be implemented in code', () => {
    const extended = new GovernanceEngine().registerPolicyType({
      id: 'no_drafts',
      title: '',
      description: 'No drafts',
      stages: ['version.submit'],
      example: {},
      parseConfig: () => null,
      evaluate: (_c, s) =>
        s.version?.changelog.includes('draft') ? [{ message: 'draft', remediation: 'finish it' }] : [],
    });
    const result = extended.evaluate(
      [policy('no_drafts')],
      subject({ version: { number: 2, changelog: 'draft' } }),
    );
    expect(result.violations).toMatchObject([{ explanation: 'No drafts', remediation: 'finish it' }]);
  });
});

describe('evaluation', () => {
  it('respects enforcement, scope and stage', () => {
    const owner = (extra: Partial<PolicyDefinition>) =>
      engine.evaluate([policy('require_owner', {}, extra)], bare);
    expect(owner({})).toMatchObject({ allowed: false });
    expect(owner({ enforcement: 'warn' })).toMatchObject({
      allowed: true,
      violations: [{ enforcement: 'warn' }],
    });
    expect(owner({ enforcement: 'off' }).evaluated).toEqual([]);
    expect(owner({ namespaces: ['pay*'] }).evaluated).toEqual([]);
    expect(owner({ namespaces: ['com*'] }).evaluated).toEqual(['require_owner']);
    expect(
      engine.evaluate([policy('require_owner')], { ...bare, stage: 'version.deprecate' }).evaluated,
    ).toEqual([]);
  });

  it.each([
    ['nope', {}, /Unknown policy type/],
    ['naming_convention', {}, /either "style" or "pattern"/],
    ['naming_convention', { style: 'SHOUT' }, /must be one of/],
    ['naming_convention', { pattern: '(' }, /not a valid regular expression/],
    ['required_metadata', { keys: [] }, /list of metadata keys/],
    ['field_documentation', { minCoverage: 2 }, /from 0 to 1/],
    ['custom', { message: 'x', expression: { path: 'a', op: 'nope' } }, /unknown operator/],
    ['custom', { message: 'x', expression: { path: 'a', op: 'exists' }, stages: ['nope'] }, /unknown stage/],
    ['prohibited_versions', { versions: [1] }, /must map event names/],
  ])('refuses to save %s with %j', (type, config, message) => {
    expect(() => engine.assertValid({ type, config })).toThrow(message);
  });
});
