# NATS and JetStream

For the [NATS client](https://github.com/nats-io/nats.js) version 3. The [guard](./index.md#the-guard) is set up as
described there.

<!-- import type { MessageGuard } from '@eventschema/messaging'; declare const guard: MessageGuard; -->

```ts
import { consumeEvents, publishEvent } from '@eventschema/nats';
import { jetstream } from '@nats-io/jetstream';
import { connect } from '@nats-io/transport-node';

const connection = await connect({ servers: 'localhost:4222' });
const stream = jetstream(connection);

await publishEvent(stream, guard, {
  subject: 'orders.created',
  event: 'order.created',
  payload: { order_id: 'A-1', total_cents: 1200 },
});

const consumer = await stream.consumers.get('ORDERS', 'billing');
await consumeEvents(
  await consumer.consume(),
  guard,
  async ({ event, payload, isValid }) => {
    if (isValid) console.log(event, payload);
  },
  { retryDelayMs: 5000 },
);
```

- Pass the connection instead of the JetStream client to use core NATS, and a subscription instead of the consumer.
- JetStream messages are acknowledged after the handler has finished, and delivered again if it fails.
- Core NATS has no acknowledgement. An error in the handler ends the subscription unless you pass `onError`.
