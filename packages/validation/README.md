# @eventschema/validation

Validates payloads against registered schema versions: single ones, batches and streams, with rules of your own and statistics.

```ts
import { EventValidator, type SchemaResolver } from '@eventschema/validation';

declare const resolver: SchemaResolver;
const validator = new EventValidator({ resolver, strictness: 'strict' });
const result = await validator.validate({ event: 'order.created', version: 2 }, { id: 'A-1' });
console.log(result.outcome, result.errors);
```

[Documentation](https://github.com/Ethdia27/Event-Schema/blob/main/apps/docs/guide/validation.md) · part of [EventSchema](https://github.com/Ethdia27/Event-Schema) · MIT
