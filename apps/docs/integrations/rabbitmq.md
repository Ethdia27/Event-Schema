# RabbitMQ

For [amqplib](https://amqp-node.github.io/amqplib/). The [guard](./index.md#the-guard) is set up as described
there. The exchange and the queue must exist.

<!-- import type { MessageGuard } from '@eventschema/messaging'; declare const guard: MessageGuard; -->

```ts
import { consumeEvents, publishEvent } from '@eventschema/rabbitmq';
import { connect } from 'amqplib';

const connection = await connect('amqp://localhost');

const outgoing = await connection.createConfirmChannel();
await publishEvent(outgoing, guard, {
  exchange: 'commerce',
  routingKey: 'order.created',
  event: 'order.created',
  payload: { order_id: 'A-1', total_cents: 1200 },
});

const incoming = await connection.createChannel();
await consumeEvents(
  incoming,
  'billing',
  guard,
  async ({ event, payload, isValid }) => {
    if (isValid) console.log(event, payload);
  },
  { onFailure: 'dead-letter' },
);
```

- On a confirm channel, `publishEvent` waits until the broker has the message.
- Messages are acknowledged after the handler has finished.
- `onFailure` has no default, because both choices can hurt. `dead-letter` **loses the message if the queue has no
  dead-letter exchange**. `requeue` brings it back at once, so use a queue with a delivery limit.
