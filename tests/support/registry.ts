import type { Role } from '@eventschema/core';
import { MemoryStore, Registry, type RegistryStore, type ScopedRegistry } from '@eventschema/registry';

export interface TestRegistry extends ScopedRegistry {
  registry: Registry;
  organisationId: string;
  as(role: Role, name?: string): ScopedRegistry;
  /** Moves the clock forward. */
  advance(hours: number): void;
}

export async function createTestRegistry(
  options: { store?: RegistryStore; slug?: string } = {},
): Promise<TestRegistry> {
  let time = Date.parse('2026-03-01T10:15:00.000Z');
  const registry = new Registry({ store: options.store ?? new MemoryStore(), now: () => new Date(time) });
  const { id: organisationId } = await registry.createOrganisation({ slug: options.slug ?? 'acme' });
  const as = (role: Role, name: string = role) =>
    registry.for({ organisationId, role, actor: { type: 'user', id: `usr_${name}`, name } });
  return {
    ...as('admin'),
    registry,
    organisationId,
    as,
    advance: (hours) => {
      time += hours * 3_600_000;
    },
  };
}

/** A JSON Schema for an object. Names that end in `?` are optional. */
export function objectSchema(fields: Record<string, string | object>): string {
  const names = Object.keys(fields);
  return JSON.stringify({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: Object.fromEntries(
      names.map((n) => [n.replace('?', ''), typeof fields[n] === 'string' ? { type: fields[n] } : fields[n]]),
    ),
    required: names.filter((n) => !n.endsWith('?')),
  });
}
