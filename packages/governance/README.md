# @eventschema/governance

Evaluates policies for schemas, versions, deprecations and dependencies. Eleven kinds are built in, and you can add your own.

```ts
import { GovernanceEngine } from '@eventschema/governance';

const engine = new GovernanceEngine();
for (const { id, description } of engine.listPolicyTypes()) console.log(id, description);
```

[Documentation](https://github.com/Ethdia27/Event-Schema/blob/main/apps/docs/guide/governance.md) · part of [EventSchema](https://github.com/Ethdia27/Event-Schema) · MIT
