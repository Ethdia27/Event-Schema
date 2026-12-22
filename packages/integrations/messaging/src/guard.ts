import { randomUUID } from 'node:crypto';
import { type EventMetadata, EventSchemaError, errorMessage } from '@eventschema/core';
import type { UsageReporter } from '@eventschema/sdk';
import type { EventValidator, ResolvedSchema, SchemaRef, ValidationResult } from '@eventschema/validation';
import {
  EVENT_HEADER,
  type EventIdentity,
  type IncomingMessage,
  identifyByHeaders,
  identifyCloudEvent,
  VERSION_HEADER,
} from './identity.js';

/** What a guard found out about a message that somebody may have to look at. */
export interface MessageIssue {
  direction: 'outgoing' | 'incoming';
  /** Topic, routing key, subject or detail type. */
  source: string;
  event: string | null;
  version: number | null;
  /**
   * An outcome of validation, or `unidentified` when nothing says which event the message is, or `unverified`
   * when the registry could not be reached.
   */
  kind: ValidationResult['outcome'] | 'unidentified' | 'unverified';
  message: string;
  result: ValidationResult | null;
}

export interface MessageGuardOptions {
  /** From `client.validator()` of the SDK, or any `EventValidator`. */
  validator: EventValidator;
  /** From `client.usage()`. Without it, nothing is reported. */
  usage?: UsageReporter;
  /** Events by topic, routing key, subject or detail type, for messages that do not name their event. */
  sources?: Readonly<Record<string, string>>;
  /** Your own way to recognise events. Comes before everything else; return null to go on. */
  identify?: (message: IncomingMessage) => EventIdentity | null;
  /**
   * Versions that this service was built for. Messages with a version that cannot be read with it are reported
   * as `compatibility_violation`.
   */
  readerVersions?: Readonly<Record<string, number>>;
  /** `reject` (default) refuses to send invalid events. `warn` sends them and reports the issue. */
  producing?: 'reject' | 'warn';
  /**
   * `warn` (default) hands every message to the handler, which can look at `isValid`. `reject` throws an
   * `InvalidEventError` instead, so that the retry or dead-letter rules of the broker apply.
   */
  consuming?: 'warn' | 'reject';
  onIssue?: (issue: MessageIssue) => void;
  /** Also writes CloudEvents attributes into the headers. */
  cloudEvents?: {
    /** The `source` attribute, such as `/services/checkout`. */
    source: string;
    /** Address of the registry. With it, `dataschema` points to the version that was used. */
    registryUrl?: string;
  };
}

export interface OutgoingEvent {
  event: string;
  /** The latest version by default. */
  version?: number;
  payload: unknown;
  /** Identifies this occurrence. Generated for CloudEvents if left out. */
  id?: string;
}

export interface EncodedEvent {
  event: string;
  /** Null if the event was sent without a schema. */
  version: number | null;
  body: Uint8Array;
  headers: Record<string, string>;
  contentType: string;
  /** The result for the payload. Null if it could not be validated and `producing` is `warn`. */
  result: ValidationResult | null;
}

export interface ReceivedEvent<T = unknown> {
  /** Null when nothing says which event this is. */
  event: string | null;
  version: number | null;
  /** The decoded payload. Undefined if the bytes could not be decoded. */
  payload: T;
  isValid: boolean;
  /** Null when the message could not be validated. */
  result: ValidationResult | null;
  metadata: EventMetadata;
  source: string;
}

export class InvalidEventError extends Error {
  readonly issue: MessageIssue;
  readonly result: ValidationResult | null;

  constructor(issue: MessageIssue) {
    const fields = issue.result?.errors.slice(0, 3).map((e) => `${e.path || '(root)'} ${e.message}`) ?? [];
    super(fields.length > 0 ? `${issue.message} ${fields.join('; ')}` : issue.message);
    this.name = 'InvalidEventError';
    this.issue = issue;
    this.result = issue.result;
  }
}

const CONTENT_TYPES: Record<string, string> = { avro: 'application/avro', protobuf: 'application/protobuf' };
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Checks events on their way to and from a broker. It never changes topics, queues or subscriptions, and it
 * never drops a message by itself.
 */
export class MessageGuard {
  readonly #options: MessageGuardOptions;
  readonly #warned = new Set<string>();

  constructor(options: MessageGuardOptions) {
    this.#options = options;
  }

  /** Validates an event and encodes it the way its schema format does. `prefix` belongs to CloudEvents headers. */
  async encode(
    source: string,
    { event, version, payload, id }: OutgoingEvent,
    prefix = 'ce-',
  ): Promise<EncodedEvent> {
    const { validator, cloudEvents } = this.#options;
    const mustPass = (this.#options.producing ?? 'reject') === 'reject';
    const ref: SchemaRef = { event, ...(version === undefined ? {} : { version }) };
    let schema: ResolvedSchema | null = null;
    let result: ValidationResult | null = null;
    try {
      schema = await validator.resolve(ref);
      // The version is fixed here, in case a new one is published before the next line.
      result = await validator.validate(schema ? { id: schema.id, version: schema.version } : ref, payload);
      this.#examine(
        'outgoing',
        source,
        result,
        { event, version: schema?.version ?? version ?? null },
        mustPass,
      );
    } catch (error) {
      if (mustPass || !(error instanceof EventSchemaError)) throw error;
      this.#report({
        direction: 'outgoing',
        source,
        event,
        version: version ?? null,
        kind: 'unverified',
        message: errorMessage(error),
        result: null,
      });
    }
    const body = schema ? validator.encode(schema, payload) : encoder.encode(JSON.stringify(payload));
    const contentType = (schema && CONTENT_TYPES[schema.format]) ?? 'application/json';
    const headers: Record<string, string> = {
      [EVENT_HEADER]: event,
      ...(schema ? { [VERSION_HEADER]: String(schema.version) } : {}),
    };
    if (cloudEvents) {
      const { registryUrl } = cloudEvents;
      Object.assign(headers, {
        [`${prefix}specversion`]: '1.0',
        [`${prefix}id`]: id ?? randomUUID(),
        [`${prefix}type`]: event,
        [`${prefix}source`]: cloudEvents.source,
        [`${prefix}time`]: new Date().toISOString(),
        ...(schema && registryUrl
          ? {
              [`${prefix}dataschema`]: `${registryUrl.replace(/\/+$/, '')}/v1/schemas/${encodeURIComponent(event)}/versions/${schema.version}`,
            }
          : {}),
      });
    }
    return { event, version: schema?.version ?? null, body, headers, contentType, result };
  }

  /** Counts events that the broker has accepted. */
  sent(events: ReadonlyArray<Pick<EncodedEvent, 'event' | 'version'>>): void {
    for (const { event, version } of events) this.#options.usage?.produced(event, version);
  }

  /** Recognises, decodes and validates a message. */
  async decode<T = unknown>(message: IncomingMessage): Promise<ReceivedEvent<T>> {
    const mustPass = this.#options.consuming === 'reject';
    const { validator, readerVersions } = this.#options;
    const identity = this.#identify(message);
    const received = {
      event: null,
      version: null,
      isValid: false,
      result: null,
      metadata: identity?.metadata ?? { attributes: {} },
      source: message.source,
    };
    if (!identity) {
      const issue: MessageIssue = {
        direction: 'incoming',
        source: message.source,
        event: null,
        version: null,
        kind: 'unidentified',
        message: `Nothing says which event a message from ${message.source} is.`,
        result: null,
      };
      this.#report(issue, message.source);
      if (mustPass) throw new InvalidEventError(issue);
      return { ...received, payload: parseJson(message.body) as T };
    }
    const { event, version } = identity;
    const body = identity.hasOwnPayload ? identity.payload : message.body;
    const ref: SchemaRef = { event, ...(version === undefined ? {} : { version }) };
    const readerVersion = readerVersions?.[event];
    const settings = readerVersion === undefined ? {} : { readerVersion };
    try {
      const { result, payload } =
        body instanceof Uint8Array
          ? await validator.validateBytes(ref, body, settings)
          : { result: await validator.validate(ref, body, settings), payload: body };
      const found = { event, version: result.schema?.version ?? version ?? null };
      this.#examine('incoming', message.source, result, found, mustPass);
      // Bytes of an unknown event may still be JSON.
      return {
        ...received,
        ...found,
        isValid: result.valid,
        result,
        payload: (result.schema ? payload : parseJson(body)) as T,
      };
    } catch (error) {
      if (mustPass || !(error instanceof EventSchemaError)) throw error;
      this.#report({
        direction: 'incoming',
        source: message.source,
        event,
        version: version ?? null,
        kind: 'unverified',
        message: errorMessage(error),
        result: null,
      });
      return { ...received, event, version: version ?? null, payload: parseJson(body) as T };
    }
  }

  /**
   * Decodes a message, calls the handler, and counts the message as consumed. A message whose handler fails
   * is counted as an error, once per attempt.
   */
  async handle<T = unknown, R = void>(
    message: IncomingMessage,
    handler: (event: ReceivedEvent<T>) => R | Promise<R>,
  ): Promise<R> {
    let received: ReceivedEvent<T> | undefined;
    let isDone = false;
    try {
      received = await this.decode<T>(message);
      const value = await handler(received);
      isDone = true;
      return value;
    } finally {
      const identity = received ?? this.#identify(message);
      if (identity?.event)
        this.#options.usage?.record({
          event: identity.event,
          role: 'consumer',
          version: identity.version ?? null,
          errors: isDone ? 0 : 1,
        });
    }
  }

  #identify(message: IncomingMessage): EventIdentity | null {
    const own = this.#options.identify?.(message);
    if (own) return own;
    const byHeaders = identifyByHeaders(message.headers);
    if (byHeaders) return byHeaders;
    const contentType = Object.entries(message.headers).find(
      ([name]) => name.toLowerCase() === 'content-type',
    )?.[1];
    if (contentType?.startsWith('application/cloudevents+json') || !(message.body instanceof Uint8Array)) {
      const structured = identifyCloudEvent(
        message.body instanceof Uint8Array ? parseJson(message.body) : message.body,
      );
      if (structured) return structured;
    }
    const { sources } = this.#options;
    return sources && Object.hasOwn(sources, message.source) ? { event: sources[message.source]! } : null;
  }

  #examine(
    direction: MessageIssue['direction'],
    source: string,
    result: ValidationResult,
    found: { event: string; version: number | null },
    mustPass: boolean,
  ): void {
    const issue: MessageIssue = {
      direction,
      source,
      ...found,
      kind: result.outcome,
      message: result.message,
      result,
    };
    if (!result.valid) {
      this.#report(issue);
      if (mustPass) throw new InvalidEventError(issue);
      return;
    }
    // Warnings concern the version rather than the single message, so once is enough.
    for (const warning of result.warnings) {
      const kind = warning.code === 'deprecated_schema' ? 'deprecated_schema' : result.outcome;
      this.#report(
        { ...issue, kind, message: warning.message },
        `${direction}|${source}|${found.event}|${found.version}|${warning.code}|${warning.path}`,
      );
    }
  }

  /** With a key, only the first issue with it is reported. */
  #report(issue: MessageIssue, key?: string): void {
    if (key !== undefined) {
      if (this.#warned.has(key)) return;
      if (this.#warned.size < 10_000) this.#warned.add(key);
    }
    this.#options.onIssue?.(issue);
  }
}

function parseJson(body: unknown): unknown {
  if (!(body instanceof Uint8Array)) return body;
  try {
    return JSON.parse(decoder.decode(body));
  } catch {
    return undefined;
  }
}
