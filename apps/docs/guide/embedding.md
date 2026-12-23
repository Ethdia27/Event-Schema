# Using the engines on their own

The engines are plain libraries without a server, database or network. Each does one thing:

| Package                        | Does                                                        |
| ------------------------------ | ----------------------------------------------------------- |
| `@eventschema/schema-engine`   | Parses schemas of all formats into one model                |
| `@eventschema/compatibility`   | Compares versions and evaluates policies                    |
| `@eventschema/validation`      | Validates payloads                                          |
| `@eventschema/governance`      | Evaluates governance policies                               |
| `@eventschema/graph`           | Answers questions about services and events                 |
| `@eventschema/impact-analysis` | Predicts whom a change affects                              |
| `@eventschema/codegen`         | Generates types                                             |
| `@eventschema/registry`        | Combines them all with a store: memory, a file, or your own |

## Compare two schemas

```ts
import { CompatibilityEngine } from '@eventschema/compatibility';
import { createFormatRegistry } from '@eventschema/schema-engine';

const formats = createFormatRegistry();
const parse = (source: object) => formats.parse('json-schema', JSON.stringify(source)).schema;

const report = new CompatibilityEngine().check({
  policy: 'BACKWARD',
  history: [{ version: 1, schema: parse({ type: 'object', properties: { id: { type: 'string' } } }) }],
  candidate: parse({ type: 'object', properties: { id: { type: 'integer' } } }),
});
console.log(report.status, report.violations);
```

## Run a registry inside your process

```ts
import { FileStore, Registry } from '@eventschema/registry';

const registry = new Registry({ store: await FileStore.open('registry.json') });
const organisation = await registry.createOrganisation({ slug: 'acme' });
const { schemas } = registry.for({
  organisationId: organisation.id,
  role: 'admin',
  actor: { type: 'system', id: 'setup', name: 'Setup' },
});
await schemas.register({ event: 'order.created', source: '{"type": "object"}' });
```

## Extend it

Every engine has a method to add to it: `FormatRegistry.register` for formats, `CompatibilityEngine.registerDialect` for
rules, `GovernanceEngine.registerPolicyType` for kinds of policies and `CodeGenerator.register` for languages. The
[architecture](../architecture/overview.md#extension-points) lists the interfaces.

```ts
import { GovernanceEngine } from '@eventschema/governance';
import { MemoryStore, Registry } from '@eventschema/registry';

const governance = new GovernanceEngine().registerPolicyType({
  id: 'no_test_events',
  title: 'No test events',
  description: 'Names must not begin with "test".',
  stages: ['schema.register'],
  example: {},
  parseConfig: () => ({}),
  evaluate: (_config, { schema }) =>
    schema.name.startsWith('test')
      ? [{ message: `${schema.name} is a test event.`, remediation: 'Register it in another organisation.' }]
      : [],
});
const registry = new Registry({ store: new MemoryStore(), governance });
```
