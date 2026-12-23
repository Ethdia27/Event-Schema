import type { MessageGuard, OutgoingEvent, ReceivedEvent } from '@eventschema/messaging';
import type { Channel, ConfirmChannel, ConsumeMessage, Options, Replies } from 'amqplib';

export interface RabbitEvent extends OutgoingEvent {
  /** Empty for the default exchange. */
  exchange: string;
  routingKey: string;
  options?: Options.Publish;
}

/**
 * Publishes an event. On a confirm channel, waits until the broker has taken the message. Otherwise returns
 * false when the channel asks to wait for its `drain` event, as `channel.publish` does.
 */
export async function publishEvent(
  channel: Channel | ConfirmChannel,
  guard: MessageGuard,
  { exchange, routingKey, options, ...event }: RabbitEvent,
): Promise<boolean> {
  const encoded = await guard.encode(routingKey || exchange, event);
  const content = Buffer.from(encoded.body);
  const properties: Options.Publish = {
    contentType: encoded.contentType,
    type: encoded.event,
    ...(event.id === undefined ? {} : { messageId: event.id }),
    ...options,
    headers: { ...options?.headers, ...encoded.headers },
  };
  let isReady = true;
  if ('waitForConfirms' in channel) {
    await new Promise<void>((resolve, reject) => {
      isReady = channel.publish(exchange, routingKey, content, properties, (error: Error | null) =>
        error ? reject(error) : resolve(),
      );
    });
  } else isReady = channel.publish(exchange, routingKey, content, properties);
  guard.sent([encoded]);
  return isReady;
}

export interface ConsumeOptions {
  /**
   * What happens to a message whose handler fails, or that is refused.
   * - `requeue` puts it back. It comes again at once, so use a queue with a delivery limit.
   * - `dead-letter` gives it to the dead-letter exchange of the queue. **Without one, RabbitMQ deletes it.**
   */
  onFailure: 'requeue' | 'dead-letter';
  onError?: (error: unknown, message: ConsumeMessage) => void;
  /** Called when the broker ends the consumer, for example because the queue was deleted. */
  onCancel?: () => void;
  consume?: Options.Consume;
}

/** Consumes a queue that exists already. Messages are acknowledged after their handler has finished. */
export function consumeEvents<T = unknown>(
  channel: Channel,
  queue: string,
  guard: MessageGuard,
  handler: (event: ReceivedEvent<T>, message: ConsumeMessage) => unknown,
  { onFailure, onError, onCancel, consume }: ConsumeOptions,
): Promise<Replies.Consume> {
  const isManual = consume?.noAck !== true;
  return channel.consume(
    queue,
    async (message) => {
      if (message === null) {
        onCancel?.();
        return;
      }
      const { fields, properties, content } = message;
      try {
        const headers = {
          ...flatten(properties.headers),
          ...(typeof properties.contentType === 'string' ? { 'content-type': properties.contentType } : {}),
        };
        await guard.handle<T, unknown>(
          { source: fields.routingKey || fields.exchange, headers, body: content },
          (event) => handler(event, message),
        );
        if (isManual) channel.ack(message);
      } catch (error) {
        onError?.(error, message);
        if (isManual) channel.nack(message, false, onFailure === 'requeue');
      }
    },
    consume,
  );
}

function flatten(headers: Record<string, unknown> | undefined): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(headers ?? {}).flatMap(([name, value]) =>
      typeof value === 'string' || typeof value === 'number'
        ? [[name, String(value)]]
        : Buffer.isBuffer(value)
          ? [[name, value.toString()]]
          : [],
    ),
  );
}
