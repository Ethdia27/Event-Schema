import { parseArgs } from 'node:util';
import { ROLES, type Role } from '@eventschema/core';
import { Registry } from '@eventschema/registry';
import { connectPostgres, migratePostgres } from '@eventschema/storage-postgres';
import { loadConfig } from './config.js';

const USAGE = `Usage: node dist/admin.js <command>

  migrate                                       Bring the database up to date
  create-organisation <slug> [--name <name>]    Create an organisation and print its first admin key
  create-key <slug> [--name <name>] [--role <role>]
                                                Print a new key, for example after losing the last one
  list-organisations                            List organisations

Set DATABASE_URL, or DATABASE_URL_FILE, to reach the database.
`;

/** Tasks for the operator of the server. They need access to the database, not an API key. */
async function main(args: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { name: { type: 'string' }, role: { type: 'string' } },
  });
  const [command, slug] = positionals;
  if (!command || !['migrate', 'create-organisation', 'create-key', 'list-organisations'].includes(command)) {
    process.stderr.write(USAGE);
    return 2;
  }
  const config = loadConfig();
  const connection = {
    connectionString: config.DATABASE_URL,
    ...(config.DATABASE_SSL ? { ssl: { rejectUnauthorized: true } } : {}),
  };
  if (command === 'migrate') {
    await migratePostgres(connection);
    process.stdout.write('The database is up to date.\n');
    return 0;
  }
  const store = connectPostgres({ ...connection, maxConnections: 1 });
  try {
    const registry = new Registry({ store });
    if (command === 'list-organisations') {
      for (const org of await store.system.listOrganisations())
        process.stdout.write(`${org.slug}\t${org.name}\t${org.id}\n`);
      return 0;
    }
    if (!slug) throw new Error('Name the organisation');
    if (command === 'create-organisation') {
      const { id } = await registry.createOrganisation({
        slug,
        ...(values.name ? { name: values.name } : {}),
      });
      process.stdout.write(`${await registry.bootstrapKey(id)}\n`);
      return 0;
    }
    const organisation = await store.system.findOrganisation(slug);
    if (!organisation) throw new Error(`There is no organisation "${slug}"`);
    const role = (values.role ?? 'admin') as Role;
    if (!ROLES.includes(role)) throw new Error(`Unknown role "${role}". Roles: ${ROLES.join(', ')}`);
    process.stdout.write(
      `${await registry.bootstrapKey(organisation.id, values.name ?? 'operator', role)}\n`,
    );
    return 0;
  } finally {
    await store.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
