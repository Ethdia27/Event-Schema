import { eachEvent, sendEvents } from '@eventschema/kafka';
import { type Admin, type Consumer, Kafka, logLevel, Partitioners, type Producer } from 'kafkajs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMessaging, uniqueName, until } from '../../../../tests/support/messaging.js';

const BROKERS = process.env.TEST_KAFKA_BROKERS;

describe.runIf(BROKERS)('Kafka', () => {
  const kafka = new Kafka({
    brokers: (BROKERS ?? 'none:1').split(','),
    logLevel: logLevel.NOTHING,
    retry: { initialRetryTime: 50, retries: 8 },
  });
  const topic = uniqueName('orders');
  let admin: Admin;
  let producer: Producer;
  const consumers: Consumer[] = [];

  beforeAll(async () => {
    admin = kafka.admin();
    producer = kafka.producer({ createPartitioner: Partitioners.DefaultPartitioner });
    await Promise.all([admin.connect(), producer.connect()]);
    await admin.createTopics({ topics: [{ topic, numPartitions: 1 }], waitForLeaders: true });
  });
  afterAll(async () => {
    await Promise.all(consumers.map((c) => c.disconnect()));
    await admin.deleteTopics({ topics: [topic] });
    await Promise.all([admin.disconnect(), producer.disconnect()]);
  });
  const subscribe = async (
    handler: Parameters<typeof eachEvent>[1],
    guard: Parameters<typeof eachEvent>[0],
  ): Promise<void> => {
    const consumer = kafka.consumer({
      groupId: uniqueName('group'),
      sessionTimeout: 6000,
      retry: { initialRetryTime: 20, retries: 5 },
    });
    consumers.push(consumer);
    await consumer.connect();
    await consumer.subscribe({ topic, fromBeginning: true });
    await consumer.run({ eachMessage: eachEvent(guard, handler) });
  };

  it('carries events of every format, with version and usage', async () => {
    const world = await createMessaging();
    const sender = world.make({ cloudEvents: { source: '/checkout' } });
    await sendEvents(producer, sender.guard, {
      topic,
      events: [
        {
          event: 'order.created',
          version: 1,
          payload: { order_id: 'a', total: 1 },
          key: 'a',
          headers: { trace: 'x' },
        },
        { event: 'shop/payment.captured', payload: { id: 'p', cents: 99 }, key: 'a' },
        { event: 'shipment.sent', payload: { id: 's', parcels: ['1'] }, key: 'a' },
      ],
    });
    // An invalid event stops the whole call before anything is sent.
    await expect(
      sendEvents(producer, sender.guard, {
        topic,
        events: [
          { event: 'order.created', payload: { order_id: 'b', total: 1 } },
          { event: 'order.created', payload: {} },
        ],
      }),
    ).rejects.toThrow(/does not match/);
    // Written by somebody who does not use this library.
    await producer.send({
      topic,
      messages: [
        { key: 'z', value: null },
        { key: 'z', value: '{"order_id":7}' },
      ],
    });

    const receiver = world.make({ sources: { [topic]: 'order.created' } });
    const seen: unknown[] = [];
    let attempts = 0;
    await subscribe(({ event, version, isValid, payload, metadata }, { message }) => {
      if (event === 'shipment.sent' && ++attempts < 3) throw new Error('try again');
      seen.push([event, version, isValid, payload, metadata.source, message.headers?.trace?.toString()]);
    }, receiver.guard);
    await until(() => seen.length >= 5);
    expect(seen).toEqual([
      ['order.created', 1, true, { order_id: 'a', total: 1 }, '/checkout', 'x'],
      ['shop/payment.captured', 1, true, { id: 'p', cents: 99 }, '/checkout', undefined],
      ['shipment.sent', 1, true, { id: 's', parcels: ['1'] }, '/checkout', undefined],
      [null, null, true, null, undefined, undefined],
      ['order.created', 2, false, { order_id: 7 }, undefined, undefined],
    ]);
    expect(await sender.usage()).toEqual([
      'producer order.created@1 1/0',
      'producer shipment.sent@1 1/0',
      'producer shop/payment.captured@1 1/0',
    ]);
    expect(await receiver.usage()).toEqual([
      'consumer order.created@1 1/0',
      'consumer order.created@2 1/0',
      'consumer shipment.sent@1 3/2',
      'consumer shop/payment.captured@1 1/0',
    ]);
  });
});
