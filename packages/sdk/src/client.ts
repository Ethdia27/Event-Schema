import { EventSchemaError } from '@eventschema/core';
import {
  type BatchResult,
  type CachingOptions,
  CachingResolver,
  EventValidator,
  type EventValidatorOptions,
  type SchemaRef,
  type SchemaResolver,
  toResolvedSchema,
  type ValidationResult,
  type ValidationSettings,
} from '@eventschema/validation';
import { HttpClient, type HttpOptions } from './http.js';
import { Events, Organisations, Schemas, Services } from './resources.js';
import { UsageReporter, type UsageReporterOptions } from './usage.js';

export interface ValidatorOptions
  extends Omit<EventValidatorOptions, 'resolver'>,
    Pick<CachingOptions, 'ttlMs' | 'staleMs'> {
  /** Sends counts of the results to the registry, without payloads. Defaults to true. */
  reportResults?: boolean;
  reportIntervalMs?: number;
  onReportError?: (error: Error) => void;
}

/**
 * Client for an EventSchema registry.
 *
 * ```ts
 * const client = new EventSchemaClient({ baseUrl, apiKey });
 * const validator = client.validator();
 * const result = await validator.validate({ event: 'order.created' }, payload);
 * ```
 */
export class EventSchemaClient {
  readonly schemas: Schemas;
  readonly events: Events;
  readonly services: Services;
  readonly organisation: Organisations;
  readonly #http: HttpClient;

  constructor(options: HttpOptions) {
    this.#http = new HttpClient(options);
    this.schemas = new Schemas(this.#http);
    this.events = new Events(this.#http);
    this.services = new Services(this.#http);
    this.organisation = new Organisations(this.#http);
  }

  /** Client configured by `EVENTSCHEMA_URL` and `EVENTSCHEMA_API_KEY`. */
  static fromEnvironment(
    options: Partial<HttpOptions> = {},
    env: NodeJS.ProcessEnv = process.env,
  ): EventSchemaClient {
    const { EVENTSCHEMA_URL: baseUrl, EVENTSCHEMA_API_KEY: apiKey } = env;
    if (!(options.baseUrl ?? baseUrl) || !(options.apiKey ?? apiKey)) {
      throw new EventSchemaError('INVALID_INPUT', 'EVENTSCHEMA_URL and EVENTSCHEMA_API_KEY must be set');
    }
    return new EventSchemaClient({ baseUrl: baseUrl!, apiKey: apiKey!, ...options });
  }

  /** Validates in the registry. Prefer `validator()` for anything that runs per message. */
  validate(
    schema: string,
    payload: unknown,
    options: { version?: number | 'latest'; settings?: Partial<ValidationSettings> } = {},
  ): Promise<ValidationResult> {
    return this.#http.request('POST', `/schemas/${encodeURIComponent(schema)}/validate`, {
      body: { payload, ...options },
      isRepeatable: true,
    });
  }

  validateBatch(
    items: ReadonlyArray<{ event: string; version?: number | 'latest'; payload: unknown }>,
    settings?: Partial<ValidationSettings>,
  ): Promise<BatchResult> {
    return this.#http.request('POST', '/validate', { body: { items, settings } });
  }

  /** Looks schemas up in the registry. Schemas that do not exist resolve to null. */
  resolver(): SchemaResolver {
    return {
      resolve: async ({ id, event, version = 'latest' }: SchemaRef) => {
        const name = id ?? event;
        if (!name) return null;
        try {
          const found = await this.schemas.version(name, version);
          const { state } = found.version;
          return state === 'published' || state === 'deprecated'
            ? toResolvedSchema(found.schema, found.version)
            : null;
        } catch (error) {
          if (EventSchemaError.is(error, 'UNKNOWN_SCHEMA') || EventSchemaError.is(error, 'VERSION_NOT_FOUND'))
            return null;
          // A name that cannot be an event name cannot have a schema either.
          if (EventSchemaError.is(error, 'INVALID_INPUT') && event) return null;
          throw error;
        }
      },
    };
  }

  /**
   * Validates inside this process. Schemas are fetched once and refreshed in the background of later calls,
   * and those already seen keep working while the registry is unreachable.
   */
  validator(options: ValidatorOptions = {}): RemoteValidator {
    return new RemoteValidator(this, options);
  }

  /** Counts produced and consumed messages of a service, and reports the counts regularly. */
  usage(options: UsageReporterOptions): UsageReporter {
    return new UsageReporter((report) => this.services.reportUsage(report), options);
  }
}

/** An `EventValidator` that gets its schemas from a registry, and tells it how validation went. */
export class RemoteValidator extends EventValidator {
  readonly #client: EventSchemaClient;
  readonly #timer: NodeJS.Timeout | undefined;
  readonly #onError: ((error: Error) => void) | undefined;

  constructor(client: EventSchemaClient, options: ValidatorOptions = {}) {
    const {
      reportResults = true,
      reportIntervalMs = 60_000,
      onReportError,
      ttlMs,
      staleMs,
      ...rest
    } = options;
    super({
      ...rest,
      resolver: new CachingResolver(client.resolver(), {
        ...(ttlMs === undefined ? {} : { ttlMs }),
        ...(staleMs === undefined ? {} : { staleMs }),
      }),
    });
    this.#client = client;
    this.#onError = onReportError;
    if (reportResults) {
      this.#timer = setInterval(() => void this.report(), reportIntervalMs);
      this.#timer.unref();
    }
  }

  /** Loads schemas ahead of time, so that the first message does not wait. Returns those that are missing. */
  async preload(refs: readonly SchemaRef[]): Promise<SchemaRef[]> {
    const found = await Promise.all(refs.map((ref) => this.resolve(ref)));
    return refs.filter((_, index) => found[index] === null);
  }

  /** Sends the counts since the last report. Counts that cannot be sent are given up. */
  async report(): Promise<void> {
    const items = this.statistics.drain().schemas.flatMap(({ schemaId, version, outcomes }) =>
      Object.entries(outcomes).map(([outcome, count]) => ({
        schemaId,
        version,
        outcome: outcome as keyof typeof outcomes,
        count,
      })),
    );
    if (items.length === 0) return;
    try {
      for (let start = 0; start < items.length; start += 1000)
        await this.#client.organisation.recordValidations(items.slice(start, start + 1000));
    } catch (error) {
      this.#onError?.(error as Error);
    }
  }

  /** Sends the last counts and stops the timer. */
  async close(): Promise<void> {
    if (!this.#timer) return;
    clearInterval(this.#timer);
    await this.report();
  }
}
