# Kafka

For [KafkaJS](https://kafka.js.org). The [guard](./index.md#the-guard) is set up as described there.

<!-- import type { MessageGuard } from '@eventschema/messaging'; declare const guard: MessageGuard; -->

```ts
import { eachEvent, sendEvents } from '@eventschema/kafka';
import { Kafka } from 'kafkajs';

const kafka = new Kafka({ clientId: 'checkout', brokers: ['localhost:9092'] });

const producer = kafka.producer();
await producer.connect();
await sendEvents(producer, guard, {
  topic: 'orders',
  events: [{ event: 'order.created', key: 'A-1', payload: { order_id: 'A-1', total_cents: 1200 } }],
});

const consumer = kafka.consumer({ groupId: 'billing' });
await consumer.connect();
await consumer.subscribe({ topic: 'orders' });
await consumer.run({
  eachMessage: eachEvent<{ order_id: string }>(guard, async ({ event, version, payload, isValid }) => {
    if (!isValid) return;
    console.log(event, version, payload.order_id);
  }),
});
```

- If one of the events is refused, none of the batch is sent.
- An error in the handler reaches KafkaJS, which tries the message again and does not commit its offset.
- Messages without a value (tombstones) arrive with the payload `null` and are not validated.
- Kafka has no dead-letter topic of its own. With `consuming: 'reject'`, an invalid message blocks its partition
  until you deal with it, so catch `InvalidEventError` if you want to move such messages elsewhere.
- `eachBatch` is not supported.
