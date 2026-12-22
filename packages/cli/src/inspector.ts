import { EventSchemaError, summariseFields } from '@eventschema/core';
import type { Inspection } from '@eventschema/registry';
import { createFormatRegistry } from '@eventschema/schema-engine';

/** Reads a schema file without a registry. */
export function inspectSource(source: string, file: string): Inspection {
  const formats = createFormatRegistry();
  const adapter = formats.detect(source, file);
  if (!adapter)
    throw new EventSchemaError('INVALID_INPUT', `The schema format of ${file} could not be recognised`);
  const entries = formats.listEntries(adapter.id, source);
  const { schema, fingerprint } = formats.parse(adapter.id, source, entries[0]?.options);
  return {
    format: adapter.id,
    name: schema.name ?? null,
    description: schema.description ?? null,
    fingerprint,
    fields: summariseFields(schema),
    diagnostics: schema.diagnostics,
    entries,
  };
}
