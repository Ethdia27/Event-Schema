import type {
  PutEventsCommandInput,
  PutEventsCommandOutput,
  PutEventsRequestEntry,
} from '@aws-sdk/client-eventbridge';
import {
  type EncodedEvent,
  EVENT_HEADER,
  type MessageGuard,
  type OutgoingEvent,
  type ReceivedEvent,
  VERSION_HEADER,
} from '@eventschema/messaging';

export interface BridgeEvent extends OutgoingEvent {
  /** `source` of the event, such as `com.example.checkout`. */
  source: string;
  /** The event name by default. */
  detailType?: string;
  eventBusName?: string;
  resources?: string[];
  time?: Date;
}

export interface BridgeOptions {
  /**
   * EventBridge messages have no headers. By default, `detail` is therefore `{ metadata, data }`, and the
   * version is in the metadata. With `plain`, `detail` is the payload alone, and consumers validate against
   * the latest version.
   */
  envelope?: 'metadata' | 'plain';
}

/** Builds an entry for `PutEvents`. EventBridge carries JSON only, whatever the format of the schema. */
export async function toEntry(
  guard: MessageGuard,
  event: BridgeEvent,
  options: BridgeOptions = {},
): Promise<{ entry: PutEventsRequestEntry; encoded: EncodedEvent }> {
  const { source, detailType = event.event, eventBusName, resources, time, ...outgoing } = event;
  const encoded = await guard.encode(detailType, outgoing);
  const { payload } = outgoing;
  const metadata = {
    event: encoded.event,
    version: encoded.version,
    ...(event.id === undefined ? {} : { id: event.id }),
  };
  return {
    encoded,
    entry: {
      Source: source,
      DetailType: detailType,
      Detail: JSON.stringify(options.envelope === 'plain' ? payload : { metadata, data: payload }),
      ...(eventBusName ? { EventBusName: eventBusName } : {}),
      ...(resources ? { Resources: resources } : {}),
      ...(time ? { Time: time } : {}),
    },
  };
}

/** Some entries were not accepted. The others were, so send only `failed` again. */
export class PartialFailureError extends Error {
  readonly failed: Array<{ event: BridgeEvent; code: string; message: string }>;
  constructor(failed: PartialFailureError['failed'], total: number) {
    super(
      `EventBridge did not accept ${failed.length} of ${total} events: ${failed[0]?.code} ${failed[0]?.message}`,
    );
    this.name = 'PartialFailureError';
    this.failed = failed;
  }
}

/** PutEvents takes at most this many entries. */
const BATCH = 10;

/**
 * Sends events in batches. `put` is `(input) => client.send(new PutEventsCommand(input))`. If an event is
 * invalid, none is sent.
 */
export async function putEvents(
  put: (input: PutEventsCommandInput) => Promise<PutEventsCommandOutput>,
  guard: MessageGuard,
  events: readonly BridgeEvent[],
  options: BridgeOptions = {},
): Promise<string[]> {
  const prepared = [];
  for (const event of events) prepared.push({ event, ...(await toEntry(guard, event, options)) });
  const ids: string[] = [];
  const failed: PartialFailureError['failed'] = [];
  for (let start = 0; start < prepared.length; start += BATCH) {
    const batch = prepared.slice(start, start + BATCH);
    const { Entries = [] } = await put({ Entries: batch.map(({ entry }) => entry) });
    const accepted = [];
    for (const [index, item] of batch.entries()) {
      const { EventId, ErrorCode, ErrorMessage } = Entries[index] ?? {};
      if (EventId && !ErrorCode) {
        ids.push(EventId);
        accepted.push(item.encoded);
      } else failed.push({ event: item.event, code: ErrorCode ?? 'Unknown', message: ErrorMessage ?? '' });
    }
    guard.sent(accepted);
  }
  if (failed.length > 0) throw new PartialFailureError(failed, events.length);
  return ids;
}

/** An event as targets such as Lambda and SQS receive it. */
export interface DeliveredEvent {
  id?: string;
  source: string;
  'detail-type': string;
  time?: string;
  detail: unknown;
}

/** Creates a handler for delivered events, for example for Lambda. */
export function bridgeHandler<T = unknown, R = void, E extends DeliveredEvent = DeliveredEvent>(
  guard: MessageGuard,
  handler: (event: ReceivedEvent<T>, delivered: E) => R | Promise<R>,
): (delivered: E) => Promise<R> {
  return (delivered) => {
    const { detail } = delivered;
    const envelope = readEnvelope(detail);
    return guard.handle<T, R>(
      {
        source: delivered['detail-type'],
        headers: envelope?.headers ?? {},
        body: envelope ? envelope.data : detail,
      },
      (event) =>
        handler(
          {
            ...event,
            metadata: {
              ...(delivered.id ? { id: delivered.id } : {}),
              source: delivered.source,
              ...(delivered.time ? { time: delivered.time } : {}),
              ...event.metadata,
            },
          },
          delivered,
        ),
    );
  };
}

function readEnvelope(detail: unknown): { headers: Record<string, string>; data: unknown } | null {
  if (typeof detail !== 'object' || detail === null || !('metadata' in detail) || !('data' in detail))
    return null;
  const { metadata, data } = detail as { metadata: unknown; data: unknown };
  if (typeof metadata !== 'object' || metadata === null) return null;
  const { event, version } = metadata as { event?: unknown; version?: unknown };
  if (typeof event !== 'string') return null;
  return {
    headers: {
      [EVENT_HEADER]: event,
      ...(typeof version === 'number' ? { [VERSION_HEADER]: String(version) } : {}),
    },
    data,
  };
}
