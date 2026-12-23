# @eventschema/compatibility

Compares schema versions and evaluates compatibility policies. Every verdict comes with a reason. What cannot be proven is `unknown`.

```ts
import { CompatibilityEngine } from '@eventschema/compatibility';
import { createFormatRegistry } from '@eventschema/schema-engine';

const formats = createFormatRegistry();
const parse = (source: string) => formats.parse('json-schema', source).schema;
const { backward, forward, changes } = new CompatibilityEngine().compare(
  parse('{"type": "object"}'),
  parse('{"type": "object", "required": ["id"]}'),
);
console.log(backward, forward, changes);
```

[Documentation](https://github.com/Ethdia27/Event-Schema/blob/main/apps/docs/guide/compatibility.md) · part of [EventSchema](https://github.com/Ethdia27/Event-Schema) · MIT
