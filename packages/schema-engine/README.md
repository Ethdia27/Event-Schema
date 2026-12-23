# @eventschema/schema-engine

Parses JSON Schema, Avro, Protobuf, AsyncAPI and CloudEvents into one model, and creates validators and codecs for payloads.

```ts
import { createFormatRegistry } from '@eventschema/schema-engine';

const formats = createFormatRegistry();
const parsed = formats.parse('avro', '{"type": "record", "name": "Order", "fields": [{"name": "id", "type": "string"}]}');
console.log(parsed.schema.root.kind);
```

[Documentation](https://github.com/Ethdia27/Event-Schema/blob/main/apps/docs/guide/embedding.md) · part of [EventSchema](https://github.com/Ethdia27/Event-Schema) · MIT
