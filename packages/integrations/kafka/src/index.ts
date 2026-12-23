import type { MessageGuard, OutgoingEvent, ReceivedEvent } from '@eventschema/messaging';
import type {
  EachMessageHandler,
  EachMessagePayload,
  IHeaders,
  Producer,
  ProducerRecord,
  RecordMetadata,
} from 'kafkajs';

export interface KafkaEvent extends OutgoingEvent {
  key?: string | Buffer | null;
  partition?: number;
  timestamp?: string;
  headers?: IHeaders;
}

export interface SendEvents extends Pick<ProducerRecord, 'acks' | 'timeout' | 'compression'> {
  topic: string;
  events: readonly KafkaEvent[];
}

/** Sends events with a KafkaJS producer. If one of them is refused, none is sent. */
export async function sendEvents(
  producer: Pick<Producer, 'send'>,
  guard: MessageGuard,
  { topic, events, ...options }: SendEvents,
): Promise<RecordMetadata[]> {
  const encoded = [];
  for (const event of events) encoded.push(await guard.encode(topic, event, 'ce_'));
  const metadata = await producer.send({
    ...options,
    topic,
    messages: encoded.map(({ body, headers, contentType }, index) => {
      const { key = null, partition, timestamp, headers: own } = events[index]!;
      return {
        key,
        value: Buffer.from(body),
        headers: { ...own, 'content-type': contentType, ...headers },
        ...(partition === undefined ? {} : { partition }),
        ...(timestamp === undefined ? {} : { timestamp }),
      };
    }),
  });
  guard.sent(encoded);
  return metadata;
}

/** Everything KafkaJS passes to a handler, for access to the partition, the offset and `heartbeat`. */
export type KafkaContext = EachMessagePayload;

/**
 * Creates an `eachMessage` handler. Errors of the handler reach KafkaJS, which tries the message again.
 * Messages without a value (tombstones) are passed on with the payload null, and are not validated.
 */
export function eachEvent<T = unknown>(
  guard: MessageGuard,
  handler: (event: ReceivedEvent<T>, context: KafkaContext) => unknown,
): EachMessageHandler {
  return async (context) => {
    const { topic, message } = context;
    const headers = flatten(message.headers);
    if (message.value === null) {
      await handler(
        {
          event: headers['eventschema-event'] ?? null,
          version: null,
          payload: null as T,
          isValid: true,
          result: null,
          metadata: { attributes: {} },
          source: topic,
        },
        context,
      );
      return;
    }
    await guard.handle<T, unknown>({ source: topic, headers, body: message.value }, (event) =>
      handler(event, context),
    );
  };
}

function flatten(headers: IHeaders | undefined): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(headers ?? {}).map(([name, value]) => [
      name,
      (Array.isArray(value) ? value[0] : value)?.toString(),
    ]),
  );
}
