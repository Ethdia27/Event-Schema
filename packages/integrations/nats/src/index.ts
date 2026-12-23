import type { MessageGuard, OutgoingEvent, ReceivedEvent } from '@eventschema/messaging';
import { headers as createHeaders, type Msg, type MsgHdrs } from '@nats-io/nats-core';

/** A message of a subscription, or one from JetStream. */
export type NatsMessage = Pick<Msg, 'subject' | 'data' | 'headers'>;
/** A message from JetStream, which wants to know how processing went. */
interface AckMessage extends NatsMessage {
  ack(): void;
  nak(millis?: number): void;
}
/** A NATS connection, or a JetStream client. */
export interface NatsPublisher<R> {
  publish(subject: string, data?: Uint8Array, options?: { headers?: MsgHdrs }): R;
}

export interface NatsEvent extends OutgoingEvent {
  subject: string;
}

/**
 * Publishes with a NATS connection, or with a JetStream client to wait until the stream has the message.
 */
export async function publishEvent<R>(
  publisher: NatsPublisher<R>,
  guard: MessageGuard,
  { subject, ...event }: NatsEvent,
): Promise<Awaited<R>> {
  const encoded = await guard.encode(subject, event);
  const headers = createHeaders();
  for (const [name, value] of Object.entries({ ...encoded.headers, 'content-type': encoded.contentType }))
    headers.set(name, value);
  const answer = await publisher.publish(subject, encoded.body, { headers });
  guard.sent([encoded]);
  return answer;
}

export interface ConsumeOptions {
  /** Called when a handler fails or a message is refused. By default, core NATS subscriptions end with the error. */
  onError?: (error: unknown, message: NatsMessage) => void;
  /** How long JetStream waits before it delivers a failed message again. */
  retryDelayMs?: number;
}

/**
 * Handles the messages of a subscription or a JetStream consumer, one after another, until it ends.
 * JetStream messages are acknowledged after their handler has finished, and delivered again if it fails.
 */
export async function consumeEvents<T = unknown, M extends NatsMessage = NatsMessage>(
  messages: AsyncIterable<M>,
  guard: MessageGuard,
  handler: (event: ReceivedEvent<T>, message: M) => unknown,
  { onError, retryDelayMs }: ConsumeOptions = {},
): Promise<void> {
  for await (const message of messages) {
    const isAcked = 'ack' in message && typeof message.ack === 'function';
    try {
      await guard.handle<T, unknown>(
        { source: message.subject, headers: flatten(message.headers), body: message.data },
        (event) => handler(event, message),
      );
      if (isAcked) (message as unknown as AckMessage).ack();
    } catch (error) {
      if (isAcked) (message as unknown as AckMessage).nak(retryDelayMs);
      else if (!onError) throw error;
      onError?.(error, message);
    }
  }
}

function flatten(headers: MsgHdrs | undefined): Record<string, string | undefined> {
  return Object.fromEntries((headers?.keys() ?? []).map((name) => [name, headers!.get(name)]));
}
