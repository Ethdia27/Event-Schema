import type { MessageGuard, OutgoingEvent, ReceivedEvent } from '@eventschema/messaging';
import type { Message, Topic } from '@google-cloud/pubsub';

export interface PubSubEvent extends OutgoingEvent {
  orderingKey?: string;
  attributes?: Record<string, string>;
}

/** Publishes an event and returns the id that Pub/Sub gives it. */
export async function publishEvent(
  topic: Pick<Topic, 'name' | 'publishMessage'>,
  guard: MessageGuard,
  { orderingKey, attributes, ...event }: PubSubEvent,
): Promise<string> {
  const encoded = await guard.encode(shortName(topic.name), event);
  const id = await topic.publishMessage({
    data: Buffer.from(encoded.body),
    attributes: { ...attributes, ...encoded.headers, 'content-type': encoded.contentType },
    ...(orderingKey === undefined ? {} : { orderingKey }),
  });
  guard.sent([encoded]);
  return id;
}

export interface HandlerOptions {
  /** Name to look up in `sources` of the guard, since messages do not say which topic they come from. */
  source: string;
  onError?: (error: unknown, message: Message) => void;
}

/**
 * Creates a listener for `subscription.on('message', …)`. Messages are acknowledged after their handler has
 * finished. If it fails they are returned, and Pub/Sub delivers them again by the rules of the subscription.
 */
export function eventListener<T = unknown>(
  guard: MessageGuard,
  handler: (event: ReceivedEvent<T>, message: Message) => unknown,
  { source, onError }: HandlerOptions,
): (message: Message) => Promise<void> {
  return async (message) => {
    try {
      await guard.handle<T, unknown>({ source, headers: message.attributes, body: message.data }, (event) =>
        handler(event, message),
      );
      message.ack();
    } catch (error) {
      message.nack();
      onError?.(error, message);
    }
  };
}

const shortName = (name: string): string => name.slice(name.lastIndexOf('/') + 1);
