# EventSchema

**Know what a change to an event breaks, before you make it.**

EventSchema is an infrastructure that developers and engineering teams can use to define, register, validate, version, compare and govern events flowing between applications and distributed systems.

It is open source. It stores every version of a schema, explains what a change means for old and new consumers, and
knows which services are affected.

![The graph in the dashboard: the services of a web shop and the events that flow between them, with one failing connection in red](./apps/docs/images/architecture.png)

```text
$ eventschema check schemas/order.created.json
✗ order.created v2 would be rejected
✗ Not compatible with version 1 under BACKWARD: 1 breaking change.

  CRITICAL  total_cents  Type changed from integer to string
    backward incompatible, forward incompatible
    New consumers reading existing data: The reader expects string, but the writer sends integer.
    Existing consumers reading new data: The reader expects integer, but the writer sends string.
    → Add a new field with the new type and deprecate the old one.
```

- **Formats:** JSON Schema, Avro, Protobuf, AsyncAPI and CloudEvents, each [judged by its own rules](./apps/docs/reference/compatibility-rules.md).
- **Compatibility:** seven policies, both directions, a reason for every verdict, and "unknown" when nothing can be proven.
- **Impact:** which services break, in which field, and in what order to upgrade.
- **Evidence:** who _said_ that they use an event, and who was _seen_ using it, never mixed up.
- **Governance:** naming, ownership, reviews of breaking changes, rules of your own.
- **Tools:** command line, GitHub Action, TypeScript SDK, REST API, dashboard, and types for TypeScript, Zod, Python, Go and Java.
- **Messaging:** Kafka, RabbitMQ, NATS, EventBridge and Pub/Sub.

> [!NOTE]
> Version 0.1.0 is new, and nobody has used it in production yet. [Status](./apps/docs/architecture/status.md) says
> what works, how it was tested, and what is missing.

## Try it

You need Node.js 22 or later and pnpm 10. The packages are not on npm yet.

```bash
git clone https://github.com/Ethdia27/Event-Schema.git
```

```bash
cd Event-Schema && pnpm install && pnpm build:packages
```

```bash
alias eventschema="node $PWD/packages/cli/dist/bin.js"
```

Then follow [Getting started](./apps/docs/guide/getting-started.md): one JSON file in your repository is enough, and
nothing has to run. For a server with a dashboard, see [Running a server](./apps/docs/operations/deployment.md); with
Docker it takes three commands.

## Use the engines alone

The core is a set of libraries that need no server, database or network:

```ts
import { CompatibilityEngine } from '@eventschema/compatibility';
import { createFormatRegistry } from '@eventschema/schema-engine';

const formats = createFormatRegistry();
const parse = (source: object) => formats.parse('avro', JSON.stringify(source)).schema;

const { backward, forward, changes } = new CompatibilityEngine().compare(
  parse({ type: 'record', name: 'Order', fields: [{ name: 'total', type: 'int' }] }),
  parse({ type: 'record', name: 'Order', fields: [{ name: 'total', type: 'long' }] }),
);
console.log(backward, forward, changes[0]?.explanation);
```

## Compatible does not mean safe

A schema check compares structure. It does not notice that `amount` is now in cents, or that an event is sent at
another moment. EventSchema says so in every report and never calls a change safe.
[What it cannot see, and what you can do](./apps/docs/guide/behaviour.md).

## Documentation

|              |                                                                                                                                                                                                              |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Learn        | [Getting started](./apps/docs/guide/getting-started.md) · [Versions](./apps/docs/guide/registry.md) · [Compatibility](./apps/docs/guide/compatibility.md) · [Services and impact](./apps/docs/guide/architecture-intelligence.md) · [Governance](./apps/docs/guide/governance.md) |
| Use          | [Command line](./apps/docs/guide/command-line.md) · [GitHub Action](./apps/docs/guide/github-action.md) · [SDK](./apps/docs/guide/sdk.md) · [REST API](./apps/docs/guide/rest-api.md) · [Integrations](./apps/docs/integrations/index.md) · [Code generation](./apps/docs/guide/code-generation.md) |
| Operate      | [Server](./apps/docs/operations/deployment.md) · [Configuration](./apps/docs/reference/configuration.md) · [Security](./apps/docs/operations/security.md) · [Backup](./apps/docs/operations/backup.md) · [Performance](./apps/docs/operations/performance.md) |
| Look inside  | [Architecture](./apps/docs/architecture/overview.md) · [Status](./apps/docs/architecture/status.md) · [Example shop](./examples/ecommerce/README.md) |

## Contributing

[CONTRIBUTING.md](./CONTRIBUTING.md) explains the set-up and the tests. Please report security problems as described in
[SECURITY.md](./SECURITY.md), and not in an issue.

## Licence

[MIT](./LICENSE). The licences of everything bundled into the dashboard are in `licences.md` of its build.
