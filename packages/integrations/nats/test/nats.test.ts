import { consumeEvents, publishEvent } from '@eventschema/nats';
import { AckPolicy, jetstream, jetstreamManager } from '@nats-io/jetstream';
import { connect, type NatsConnection } from '@nats-io/transport-node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMessaging, uniqueName, until } from '../../../../tests/support/messaging.js';

const URL = process.env.TEST_NATS_URL;

describe.runIf(URL)('NATS', () => {
  let connection: NatsConnection;
  beforeAll(async () => {
    connection = await connect({ servers: URL! });
  });
  afterAll(() => connection?.close());

  it('publishes and subscribes', async () => {
    const world = await createMessaging();
    const { guard, usage } = world.make();
    const subject = uniqueName('orders');
    const subscription = connection.subscribe(subject, { max: 3 });
    const seen: unknown[] = [];
    const errors: string[] = [];
    const done = consumeEvents(
      subscription,
      guard,
      ({ event, version, payload }) => {
        if (event === 'shipment.sent') throw new Error('failed');
        seen.push([event, version, payload]);
      },
      { onError: (error) => errors.push((error as Error).message) },
    );
    await publishEvent(connection, guard, {
      subject,
      event: 'order.created',
      version: 1,
      payload: { order_id: 'a', total: 1 },
    });
    await publishEvent(connection, guard, { subject, event: 'shipment.sent', payload: { id: 's' } });
    await publishEvent(connection, guard, {
      subject,
      event: 'shop/payment.captured',
      payload: { id: 'p', cents: 3 },
    });
    await done;
    expect(seen).toEqual([
      ['order.created', 1, { order_id: 'a', total: 1 }],
      ['shop/payment.captured', 1, { id: 'p', cents: 3 }],
    ]);
    expect(errors).toEqual(['failed']);
    expect(await usage()).toContain('consumer shipment.sent@1 1/1');
  });

  it('acknowledges and retries with JetStream', async () => {
    const world = await createMessaging();
    const { guard, usage } = world.make();
    const [stream, subject] = [uniqueName('ORDERS'), uniqueName('js')];
    const manager = await jetstreamManager(connection);
    await manager.streams.add({ name: stream, subjects: [subject] });
    await manager.consumers.add(stream, { durable_name: 'billing', ack_policy: AckPolicy.Explicit });
    const client = jetstream(connection);
    const answer = await publishEvent(client, guard, {
      subject,
      event: 'order.created',
      payload: { order_id: 'a', total: 1 },
    });
    expect(answer).toMatchObject({ stream, seq: 1 });
    const consumer = await client.consumers.get(stream, 'billing');
    const messages = await consumer.consume();
    let attempts = 0;
    const done = consumeEvents(messages, guard, () => {
      if (++attempts < 3) throw new Error('not yet');
    });
    await until(() => attempts === 3);
    await expect.poll(async () => (await consumer.info()).num_ack_pending).toBe(0);
    await messages.close();
    await done;
    await manager.streams.delete(stream);
    expect(await usage()).toEqual(['consumer order.created@2 3/2', 'producer order.created@2 1/0']);
  });
});
