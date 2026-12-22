import type { ParseLimits } from './adapter.js';
import { asyncApiAdapter } from './formats/asyncapi.js';
import { avroAdapter } from './formats/avro.js';
import { cloudEventsAdapter } from './formats/cloudevents.js';
import { jsonSchemaAdapter } from './formats/json-schema.js';
import { protobufAdapter } from './formats/protobuf.js';
import { FormatRegistry } from './registry.js';

export * from './adapter.js';
export { joinPath, preview } from './documents.js';
export { asyncApiAdapter } from './formats/asyncapi.js';
export { avroAdapter } from './formats/avro.js';
export { cloudEventsAdapter } from './formats/cloudevents.js';
export { DRAFTS, jsonSchemaAdapter } from './formats/json-schema.js';
export { protobufAdapter } from './formats/protobuf.js';
export { FormatRegistry } from './registry.js';
export { findUnknownFields, payloadNames } from './unknown-fields.js';

/** A registry with every built-in format. Register further adapters on the result. */
export function createFormatRegistry(limits?: Partial<ParseLimits>): FormatRegistry {
  return new FormatRegistry(
    [jsonSchemaAdapter, avroAdapter, protobufAdapter, asyncApiAdapter, cloudEventsAdapter],
    limits,
  );
}
