import type { DependencyRole } from '@eventschema/core';
import type { UsageItem, UsageReceipt, UsageReport } from '@eventschema/registry';

export interface UsageReporterOptions {
  service: string;
  environment: string;
  application?: string;
  /** How often counts are sent. Defaults to 30 seconds. */
  flushIntervalMs?: number;
  /** Called when counts could not be sent, or the registry did not accept some. */
  onError?: (error: Error) => void;
  now?: () => number;
}

export interface UsageEvent {
  event: string;
  role: DependencyRole;
  /** Leave out if the message did not say which version it uses. */
  version?: number | null;
  count?: number;
  /** How many of them could not be processed. */
  errors?: number;
}

const MINUTE = 60_000;
/** Distinct combinations of event, role, version and minute kept while the registry is away. */
const MAX_PENDING = 10_000;
const MAX_ITEMS = 500;

/**
 * Counts messages and sends the counts in the background. Only names, versions and numbers leave the
 * process, never payloads. If a request times out its counts are sent again, so that a count can end up too
 * high after a failure; it shows activity and is not meant for billing.
 */
export class UsageReporter {
  readonly #send: (report: UsageReport) => Promise<UsageReceipt>;
  readonly #options: UsageReporterOptions;
  readonly #pending = new Map<string, UsageItem & { errorCount: number }>();
  readonly #timer: NodeJS.Timeout;
  #running: Promise<void> | undefined;

  constructor(send: (report: UsageReport) => Promise<UsageReceipt>, options: UsageReporterOptions) {
    this.#send = send;
    this.#options = options;
    this.#timer = setInterval(() => void this.flush(), options.flushIntervalMs ?? 30_000);
    this.#timer.unref();
  }

  produced(event: string, version?: number | null, count = 1): void {
    this.record({ event, role: 'producer', version: version ?? null, count });
  }

  consumed(event: string, version?: number | null, count = 1): void {
    this.record({ event, role: 'consumer', version: version ?? null, count });
  }

  record({ event, role, version = null, count = 1, errors = 0 }: UsageEvent): void {
    const minute = Math.floor((this.#options.now ?? Date.now)() / MINUTE) * MINUTE;
    this.#add({
      event,
      role,
      version,
      messageCount: count,
      errorCount: errors,
      at: new Date(minute).toISOString(),
    });
  }

  #add(item: UsageItem & { errorCount: number }): void {
    const key = `${item.event}|${item.role}|${item.version}|${item.at}`;
    const known = this.#pending.get(key);
    if (known) {
      known.messageCount += item.messageCount;
      known.errorCount += item.errorCount;
      return;
    }
    if (this.#pending.size >= MAX_PENDING) {
      this.#pending.delete(this.#pending.keys().next().value!);
      this.#options.onError?.(
        new Error('Usage counts were dropped, because the registry has been unreachable for too long'),
      );
    }
    this.#pending.set(key, { ...item });
  }

  /** Sends everything collected so far. Never throws; failures go to `onError` and are tried again later. */
  flush(): Promise<void> {
    this.#running ??= this.#flush().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #flush(): Promise<void> {
    const { service, environment, application, onError } = this.#options;
    const items = [...this.#pending.values()];
    this.#pending.clear();
    for (let start = 0; start < items.length; start += MAX_ITEMS) {
      try {
        const { rejected } = await this.#send({
          service,
          environment,
          ...(application ? { application } : {}),
          items: items.slice(start, start + MAX_ITEMS),
        });
        const first = rejected[0];
        if (first)
          onError?.(
            new Error(`The registry did not accept ${rejected.length} usage counts: ${first.reason}`),
          );
      } catch (error) {
        // What is left goes back into the queue, and is merged with what arrived in the meantime.
        for (const item of items.slice(start)) this.#add(item);
        onError?.(error as Error);
        return;
      }
    }
  }

  /** Sends what is left and stops. Call it before the process exits. */
  async close(): Promise<void> {
    clearInterval(this.#timer);
    await this.flush();
    if (this.#pending.size > 0) await this.flush();
  }
}
