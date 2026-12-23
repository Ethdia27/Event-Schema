# @eventschema/codegen

Generates types for TypeScript, Zod, Python, Go and Java from schemas of any format.

```ts
import { CodeGenerator } from '@eventschema/codegen';

for (const { id, label } of new CodeGenerator().targets()) console.log(id, label);
```

[Documentation](https://github.com/Ethdia27/Event-Schema/blob/main/apps/docs/guide/code-generation.md) · part of [EventSchema](https://github.com/Ethdia27/Event-Schema) · MIT
