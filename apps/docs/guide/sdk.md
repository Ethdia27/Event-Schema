# TypeScript SDK

`@eventschema/sdk` works in Node.js 22 and later. `@eventschema/sdk/browser` leaves out the parts that need
Node.js.

```ts
import { EventSchemaClient } from '@eventschema/sdk';

const client = new EventSchemaClient({
  baseUrl: 'https://schemas.example.com',
  apiKey: process.env.EVENTSCHEMA_API_KEY!,
});
```

`EventSchemaClient.fromEnvironment()` reads `EVENTSCHEMA_URL` and `EVENTSCHEMA_API_KEY`.

## Validate in your process

<!-- import type { EventSchemaClient } from '@eventschema/sdk'; declare const client: EventSchemaClient; declare const payload: unknown; -->

```ts
const validator = client.validator();
await validator.preload([{ event: 'order.created', version: 2 }]);

const result = await validator.validate({ event: 'order.created', version: 2 }, payload);
if (!result.valid) console.error(result.message, result.errors);

await validator.close();
```

- Schemas are fetched once and refreshed in the background. If the registry is away, those that were seen
  before keep working.
- Counts of the results go to the registry, without payloads. `reportResults: false` turns that off.
- `validateBytes` decodes Avro and Protobuf before it validates.

## Register schemas

<!-- import type { EventSchemaClient } from '@eventschema/sdk'; declare const client: EventSchemaClient; -->

```ts
import { readFile } from 'node:fs/promises';

const { schema, version, created } = await client.schemas.register({
  event: 'commerce/order.created',
  source: await readFile('schemas/order.created.json', 'utf8'),
  owner: 'checkout',
  changelog: 'Add currency',
});
console.log(`${schema.name} v${version.version}`, created ? 'is new' : 'was registered before');
```

`client.schemas.propose()` takes the same input and only tells what would happen.

## Report usage

Reports turn assumptions about who uses an event into evidence. The
[messaging integrations](../integrations/index.md) do this for you.

<!-- import type { EventSchemaClient } from '@eventschema/sdk'; declare const client: EventSchemaClient; -->

```ts
const usage = client.usage({ service: 'billing', environment: 'production' });
usage.consumed('order.created', 2);
usage.record({ event: 'order.created', role: 'consumer', version: 2, errors: 1 });

process.once('SIGTERM', () => void usage.close());
```

Counts are collected for 30 seconds and sent in the background. A failure never reaches your code; pass
`onError` to hear about it. After a timeout, counts may be sent twice, so do not use them for billing.

## Ask about the architecture

<!-- import type { EventSchemaClient } from '@eventschema/sdk'; declare const client: EventSchemaClient; declare const proposed: string; -->

```ts
const consumers = await client.events.consumers('order.created', { environment: 'production' });
for (const { service, evidence } of consumers) console.log(service.name, evidence);

const report = await client.events.impact('order.created', { source: proposed });
console.log(report.status, report.summary);

const { outdatedServices, eventsWithoutConsumers } = await client.services.insights();
console.log(outdatedServices.total, eventsWithoutConsumers.total);
```

## Errors

Every method throws an `EventSchemaError`. Its `code` is stable, `message` is for people, and `hint` says what to
do. `details` holds the reports of refused changes.

<!-- import type { EventSchemaClient } from '@eventschema/sdk'; declare const client: EventSchemaClient; declare const input: Parameters<typeof client.schemas.register>[0]; -->

```ts
import { EventSchemaError } from '@eventschema/sdk';

try {
  await client.schemas.register(input);
} catch (error) {
  if (!EventSchemaError.is(error, 'COMPATIBILITY_VIOLATION')) throw error;
  console.error(error.message, error.details);
}
```

Requests that are safe to repeat are repeated twice after network errors, timeouts and responses such as 503.

## Lists

Lists come in pages. `paginate` walks through all of them:

<!-- import type { EventSchemaClient } from '@eventschema/sdk'; declare const client: EventSchemaClient; -->

```ts
import { paginate } from '@eventschema/sdk';

for await (const schema of paginate((page) => client.schemas.list({ ...page, tag: 'core' })))
  console.log(schema.namespace, schema.name, schema.latestVersion);
```
