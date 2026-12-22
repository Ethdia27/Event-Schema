import { consumeEvents, publishEvent } from '@eventschema/rabbitmq';
import amqp, { type ChannelModel, type ConfirmChannel } from 'amqplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMessaging, uniqueName, until } from '../../../../tests/support/messaging.js';

const URL = process.env.TEST_AMQP_URL;

describe.runIf(URL)('RabbitMQ', () => {
  let connection: ChannelModel;
  let channel: ConfirmChannel;
  const exchange = uniqueName('shop');
  const [queue, dead] = [uniqueName('billing'), uniqueName('dead')];

  beforeAll(async () => {
    connection = await amqp.connect(URL!);
    channel = await connection.createConfirmChannel();
    await channel.assertExchange(exchange, 'topic', { autoDelete: true });
    await channel.assertQueue(dead, { exclusive: true });
    await channel.assertQueue(queue, { exclusive: true, deadLetterExchange: '', deadLetterRoutingKey: dead });
    await channel.bindQueue(queue, exchange, '#');
  });
  afterAll(() => connection?.close());

  it('confirms, delivers, retries and dead-letters', async () => {
    const world = await createMessaging();
    const sender = world.make();
    await publishEvent(channel, sender.guard, {
      exchange,
      routingKey: 'order.created',
      event: 'order.created',
      payload: { order_id: 'a', total: 1 },
      id: 'm-1',
      options: { headers: { trace: 'x' }, persistent: true },
    });
    await publishEvent(channel, sender.guard, {
      exchange,
      routingKey: 'payments',
      event: 'shop/payment.captured',
      payload: { id: 'p', cents: 5 },
    });
    await expect(
      publishEvent(channel, sender.guard, {
        exchange,
        routingKey: 'x',
        event: 'order.created',
        payload: { total: 1 },
      }),
    ).rejects.toThrow(/order_id is required/);
    const plain = await connection.createChannel();
    expect(
      await publishEvent(plain, sender.guard, {
        exchange,
        routingKey: 'shipments',
        event: 'shipment.sent',
        payload: { id: 's' },
      }),
    ).toBe(true);
    plain.publish(exchange, 'order.created', Buffer.from('{"order_id":1}'));

    const receiver = world.make({ consuming: 'reject', sources: { 'order.created': 'order.created' } });
    const seen: unknown[] = [];
    const errors: string[] = [];
    let attempts = 0;
    const consumer = await connection.createChannel();
    const { consumerTag } = await consumeEvents(
      consumer,
      queue,
      receiver.guard,
      ({ event, version, payload }, { properties }) => {
        seen.push([event, version, payload, properties.messageId, properties.headers?.trace]);
      },
      { onFailure: 'dead-letter', onError: (error) => errors.push((error as Error).message) },
    );
    await until(() => seen.length === 3 && errors.length === 1);
    expect(seen).toEqual(
      expect.arrayContaining([
        ['order.created', 2, { order_id: 'a', total: 1 }, 'm-1', 'x'],
        ['shop/payment.captured', 1, { id: 'p', cents: 5 }, undefined, undefined],
        ['shipment.sent', 1, expect.objectContaining({ id: 's' }), undefined, undefined],
      ]),
    );
    expect(errors[0]).toMatch(/order_id must be string/);
    await consumer.cancel(consumerTag);

    // The refused message is in the dead-letter queue, and a failing handler gets its message again.
    const letters: unknown[] = [];
    await consumeEvents(
      consumer,
      dead,
      world.make({ sources: { [dead]: 'order.created' } }).guard,
      (event) => {
        if (++attempts < 3) throw new Error('not yet');
        letters.push(event.payload);
      },
      { onFailure: 'requeue' },
    );
    await until(() => letters.length === 1);
    expect([letters, attempts]).toEqual([[{ order_id: 1 }], 3]);
    expect((await consumer.checkQueue(queue)).messageCount).toBe(0);
    expect(await sender.usage()).toEqual([
      'producer order.created@2 1/0',
      'producer shipment.sent@1 1/0',
      'producer shop/payment.captured@1 1/0',
    ]);
    expect(await receiver.usage()).toEqual(
      expect.arrayContaining(['consumer order.created@2 1/0', 'consumer order.created@? 1/1']),
    );
  });
});
