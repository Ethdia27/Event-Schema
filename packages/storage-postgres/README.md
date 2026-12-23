# @eventschema/storage-postgres

Stores a registry in PostgreSQL 15 or later. Row-level security keeps organisations apart, so connect with a role that is not a superuser.

```ts
import { Registry } from '@eventschema/registry';
import { connectPostgres, migratePostgres } from '@eventschema/storage-postgres';

const connectionString = process.env.DATABASE_URL!;
await migratePostgres({ connectionString });
const registry = new Registry({ store: connectPostgres({ connectionString }) });
console.log(registry.engines.formats.list().map((format) => format.id));
```

[Documentation](https://github.com/Ethdia27/Event-Schema/blob/main/apps/docs/operations/deployment.md) · part of [EventSchema](https://github.com/Ethdia27/Event-Schema) · MIT
