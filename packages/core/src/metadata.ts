import { getPath } from './expression.js';
import { isPlainObject } from './json.js';

/** Transport-independent description of an event occurrence. All fields are optional by design. */
export interface EventMetadata {
  id?: string;
  type?: string;
  source?: string;
  subject?: string;
  time?: string;
  schemaRef?: string;
  contentType?: string;
  correlationId?: string;
  traceId?: string;
  attributes: Record<string, unknown>;
}

export const METADATA_FIELDS = [
  'id',
  'type',
  'source',
  'subject',
  'time',
  'schemaRef',
  'contentType',
  'correlationId',
  'traceId',
] as const;
export type MetadataField = (typeof METADATA_FIELDS)[number];

/**
 * Describes where an organisation puts event metadata. CloudEvents is one convention among others and is
 * never assumed.
 */
export interface MetadataConvention {
  name: string;
  extract(event: unknown): { metadata: EventMetadata; payload: unknown };
}

const CLOUDEVENTS_CORE = new Set([
  'specversion',
  'id',
  'type',
  'source',
  'subject',
  'time',
  'dataschema',
  'datacontenttype',
  'data',
  'data_base64',
  'correlationid',
  'traceparent',
]);

/** CloudEvents 1.0, JSON structured mode. */
export const cloudEventsConvention: MetadataConvention = {
  name: 'cloudevents',
  extract(event) {
    if (!isPlainObject(event)) return { metadata: { attributes: {} }, payload: event };
    const metadata: EventMetadata = { attributes: {} };
    const set = (key: MetadataField, value: unknown): void => {
      if (typeof value === 'string') metadata[key] = value;
    };
    set('id', event.id);
    set('type', event.type);
    set('source', event.source);
    set('subject', event.subject);
    set('time', event.time);
    set('schemaRef', event.dataschema);
    set('contentType', event.datacontenttype);
    set('correlationId', event.correlationid);
    set('traceId', traceIdFromParent(event.traceparent));
    for (const [key, value] of Object.entries(event)) {
      if (!CLOUDEVENTS_CORE.has(key)) metadata.attributes[key] = value;
    }
    const payload =
      typeof event.data_base64 === 'string' ? Buffer.from(event.data_base64, 'base64') : event.data;
    return { metadata, payload };
  },
};

/** Extracts the trace id from a W3C `traceparent` header. */
export function traceIdFromParent(traceparent: unknown): string | undefined {
  if (typeof traceparent !== 'string') return undefined;
  return /^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}/.exec(traceparent)?.[1];
}

export interface ConventionMapping {
  name: string;
  /** Dot paths into the event for each metadata field, e.g. `{ id: 'header.eventId' }`. */
  fields: Partial<Record<MetadataField, string>>;
  /** Dot path of the payload. Omit it when the whole event is the payload. */
  payload?: string;
  /** Dot path of an object whose entries become custom attributes. */
  attributes?: string;
}

/** Builds a convention from a declarative mapping, for organisations with their own envelope. */
export function createConvention(mapping: ConventionMapping): MetadataConvention {
  return {
    name: mapping.name,
    extract(event) {
      const metadata: EventMetadata = { attributes: {} };
      for (const key of METADATA_FIELDS) {
        const path = mapping.fields[key];
        const value = path === undefined ? undefined : getPath(event, path);
        if (typeof value === 'string' || typeof value === 'number') metadata[key] = String(value);
      }
      const attributes = mapping.attributes === undefined ? undefined : getPath(event, mapping.attributes);
      if (isPlainObject(attributes)) metadata.attributes = { ...attributes };
      return { metadata, payload: mapping.payload === undefined ? event : getPath(event, mapping.payload) };
    },
  };
}
