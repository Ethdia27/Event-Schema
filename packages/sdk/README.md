# @eventschema/sdk

Client for an EventSchema server: register and retrieve schemas, validate events inside your process, report usage, and ask who is affected by a change.

```ts
import { EventSchemaClient } from '@eventschema/sdk';

const client = EventSchemaClient.fromEnvironment();
const validator = client.validator();
const result = await validator.validate({ event: 'order.created' }, { order_id: 'A-1' });
console.log(result.valid, result.errors);
```

[Documentation](https://github.com/Ethdia27/Event-Schema/blob/main/apps/docs/guide/sdk.md) · part of [EventSchema](https://github.com/Ethdia27/Event-Schema) · MIT
