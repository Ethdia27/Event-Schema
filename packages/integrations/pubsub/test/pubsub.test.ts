import { eventListener, publishEvent } from '@eventschema/pubsub';
import { PubSub } from '@google-cloud/pubsub';
import { describe, expect, it } from 'vitest';
import { createMessaging, uniqueName, until } from '../../../../tests/support/messaging.js';

const HOST = process.env.TEST_PUBSUB_HOST;

describe.runIf(HOST)('Pub/Sub', () => {
  it('publishes, acknowledges and gives failed messages back', async () => {
    const pubsub = new PubSub({ projectId: 'test', apiEndpoint: HOST!, emulatorMode: true });
    const name = uniqueName('orders');
    const [topic] = await pubsub.createTopic(name);
    const [subscription] = await topic.createSubscription(`${name}-billing`, { ackDeadlineSeconds: 10 });
    const world = await createMessaging();
    const { guard, usage } = world.make({ sources: { [name]: 'order.created' } });
    const seen: unknown[] = [];
    const errors: unknown[] = [];
    let attempts = 0;
    subscription.on(
      'message',
      eventListener(
        guard,
        ({ event, version, isValid, payload }, message) => {
          if (event === 'shipment.sent' && ++attempts < 2) throw new Error('not yet');
          seen.push([event, version, isValid, payload, message.attributes.team]);
        },
        { source: name, onError: (error) => errors.push((error as Error).message) },
      ),
    );
    expect(
      await publishEvent(topic, guard, {
        event: 'order.created',
        version: 1,
        payload: { order_id: 'a', total: 1 },
        attributes: { team: 'x' },
      }),
    ).toEqual(expect.any(String));
    await publishEvent(topic, guard, { event: 'shipment.sent', payload: { id: 's' } });
    await topic.publishMessage({ json: { order_id: 3 } });
    await until(() => seen.length === 3);
    expect(seen).toEqual(
      expect.arrayContaining([
        ['order.created', 1, true, { order_id: 'a', total: 1 }, 'x'],
        ['shipment.sent', 1, true, expect.objectContaining({ id: 's' }), undefined],
        ['order.created', 2, false, { order_id: 3 }, undefined],
      ]),
    );
    expect(errors).toEqual(['not yet']);
    await subscription.close();
    await subscription.delete();
    await topic.delete();
    await pubsub.close();
    expect(await usage()).toContain('consumer shipment.sent@1 2/1');
  });
});
