import { type EventMetadata, isPlainObject, parseEventRef, traceIdFromParent } from '@eventschema/core';

/** A message as it came from a broker, in the terms that all of them share. */
export interface IncomingMessage {
  /** Topic, routing key, subject or detail type. */
  source: string;
  headers: Readonly<Record<string, string | undefined>>;
  /** The bytes, or the value if the transport has decoded it already. */
  body: unknown;
}

export interface EventIdentity {
  event: string;
  version?: number;
  metadata?: EventMetadata;
  /** Set when the payload is only a part of the message. */
  payload?: unknown;
  hasOwnPayload?: boolean;
}

export const EVENT_HEADER = 'eventschema-event';
export const VERSION_HEADER = 'eventschema-version';
/** Prefixes that CloudEvents bindings and common libraries use for attributes in headers. */
const CE_PREFIXES = ['ce_', 'ce-', 'cloudevents:', 'cloudevents_'];

const toVersion = (text: string | undefined): number | undefined =>
  text !== undefined && /^[1-9]\d{0,8}$/.test(text) ? Number(text) : undefined;

function isEventRef(text: string): boolean {
  try {
    parseEventRef(text);
    return true;
  } catch {
    return false;
  }
}

/** Reads `…/schemas/<event>/versions/<version>`, the form that this package writes into `dataschema`. */
export function parseSchemaUri(uri: string | undefined): { event: string; version: number } | null {
  const match = uri === undefined ? null : /\/schemas\/([^/?#]+)\/versions\/([1-9]\d{0,8})$/.exec(uri);
  if (!match) return null;
  try {
    const event = decodeURIComponent(match[1]!);
    return isEventRef(event) ? { event, version: Number(match[2]) } : null;
  } catch {
    return null;
  }
}

const make = (
  event: string,
  version: number | undefined,
  rest: Partial<EventIdentity> = {},
): EventIdentity => ({ event, ...(version === undefined ? {} : { version }), ...rest });

/** Finds out from headers which event a message is. Never guesses from the payload. */
export function identifyByHeaders(headers: IncomingMessage['headers']): EventIdentity | null {
  const lower: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(headers)) lower[name.toLowerCase()] = value;
  const attributes = cloudEventAttributes(lower);
  const event = lower[EVENT_HEADER];
  const metadata = attributes ? toMetadata(attributes) : undefined;
  if (event !== undefined && isEventRef(event))
    return make(event, toVersion(lower[VERSION_HEADER]), metadata ? { metadata } : {});
  return attributes ? fromCloudEvent(attributes, metadata!) : null;
}

/** Reads a CloudEvent in structured mode, where the message body is the whole event. */
export function identifyCloudEvent(value: unknown): EventIdentity | null {
  if (!isPlainObject(value) || typeof value.specversion !== 'string') return null;
  const attributes = Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[0] !== 'data_base64',
    ),
  );
  const identity = fromCloudEvent(attributes, toMetadata(attributes));
  if (!identity) return null;
  const payload =
    typeof value.data_base64 === 'string'
      ? new Uint8Array(Buffer.from(value.data_base64, 'base64'))
      : value.data;
  return { ...identity, payload, hasOwnPayload: true };
}

function cloudEventAttributes(headers: Record<string, string | undefined>): Record<string, string> | null {
  const prefix = CE_PREFIXES.find((p) => headers[`${p}specversion`] !== undefined);
  if (!prefix) return null;
  const attributes: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers))
    if (name.startsWith(prefix) && value !== undefined) attributes[name.slice(prefix.length)] = value;
  return attributes;
}

function fromCloudEvent(attributes: Record<string, string>, metadata: EventMetadata): EventIdentity | null {
  const schema = parseSchemaUri(attributes.dataschema);
  if (schema) return { ...schema, metadata };
  const { type } = attributes;
  return type !== undefined && isEventRef(type) ? { event: type, metadata } : null;
}

const KNOWN = new Set([
  'specversion',
  'id',
  'type',
  'source',
  'subject',
  'time',
  'dataschema',
  'datacontenttype',
  'correlationid',
  'traceparent',
  'data',
]);

function toMetadata(attributes: Record<string, string>): EventMetadata {
  const metadata: EventMetadata = {
    attributes: Object.fromEntries(Object.entries(attributes).filter(([name]) => !KNOWN.has(name))),
  };
  const { id, type, source, subject, time, dataschema, datacontenttype, correlationid, traceparent } =
    attributes;
  const fields = {
    id,
    type,
    source,
    subject,
    time,
    schemaRef: dataschema,
    contentType: datacontenttype,
    correlationId: correlationid,
    traceId: traceIdFromParent(traceparent),
  };
  return Object.assign(
    metadata,
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
  );
}
