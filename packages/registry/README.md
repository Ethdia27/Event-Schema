# @eventschema/registry

Everything a schema registry does, as a library: registration, versions, approval, services, usage and audit. Stores in memory or in a file, or in PostgreSQL with `@eventschema/storage-postgres`.

```ts
import { FileStore, Registry } from '@eventschema/registry';

const registry = new Registry({ store: await FileStore.open('registry.json') });
const { id } = await registry.createOrganisation({ slug: 'acme' });
console.log(id);
```

[Documentation](https://github.com/Ethdia27/Event-Schema/blob/main/apps/docs/guide/embedding.md) · part of [EventSchema](https://github.com/Ethdia27/Event-Schema) · MIT
